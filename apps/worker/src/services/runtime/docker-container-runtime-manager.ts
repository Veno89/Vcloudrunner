import { posix } from 'node:path';
import { PassThrough } from 'node:stream';

import type Docker from 'dockerode';
import { DOCKER_LABELS } from '@vcloudrunner/shared-types';
import tar from 'tar-stream';

import type {
  ContainerDetails,
  ContainerExecResult,
  ContainerFile,
  ContainerRuntimeManager,
  ManagedContainerSummary,
  RuntimeNetworkSummary,
  StartContainerInput
} from './container-runtime-manager.js';

const MANAGED_FILTER = `${DOCKER_LABELS.managed}=true`;
const DEFAULT_STOP_TIMEOUT_SECONDS = 15;
const START_CHECK_SECONDS = 2;

function hasStatus(error: unknown, ...statusCodes: number[]) {
  const statusCode = (error as { statusCode?: unknown } | null)?.statusCode;
  return typeof statusCode === 'number' && statusCodes.includes(statusCode);
}

export function decodeMultiplexed(buffer: Buffer): string {
  const parts: Buffer[] = [];
  let offset = 0;

  while (offset + 8 <= buffer.length) {
    const streamType = buffer[offset]!;
    if (streamType > 2 || buffer[offset + 1] !== 0 || buffer[offset + 2] !== 0 || buffer[offset + 3] !== 0) {
      // Not multiplexed: the container has a terminal attached.
      return buffer.toString('utf8');
    }

    const size = buffer.readUInt32BE(offset + 4);
    parts.push(buffer.subarray(offset + 8, offset + 8 + size));
    offset += 8 + size;
  }

  return Buffer.concat(parts).toString('utf8');
}

export class DockerContainerRuntimeManager implements ContainerRuntimeManager {
  constructor(private readonly docker: Docker) {}

  async listNetworks(): Promise<RuntimeNetworkSummary[]> {
    const networks = await this.docker.listNetworks({ filters: { label: [MANAGED_FILTER] } });

    return Promise.all(networks.map(async (network) => {
      // Only an inspected network lists its containers.
      const details = await this.docker.getNetwork(network.Id).inspect() as {
        Containers?: Record<string, unknown>;
      };

      return {
        id: network.Id,
        name: network.Name,
        subnets: (network.IPAM?.Config ?? [])
          .map((entry) => entry.Subnet)
          .filter((subnet): subnet is string => typeof subnet === 'string'),
        containerIds: Object.keys(details.Containers ?? {})
      };
    }));
  }

  async createNetwork(input: { name: string; subnet?: string; labels: Record<string, string> }): Promise<void> {
    await this.docker.createNetwork({
      Name: input.name,
      Driver: 'bridge',
      // The wall to the home network only knows addresses of version 4.
      EnableIPv6: false,
      Labels: { [DOCKER_LABELS.managed]: 'true', ...input.labels },
      ...(input.subnet ? { IPAM: { Driver: 'default', Config: [{ Subnet: input.subnet }] } } : {})
    });
  }

  async removeNetwork(name: string): Promise<void> {
    try {
      await this.docker.getNetwork(name).remove();
    } catch (error) {
      if (!hasStatus(error, 404)) {
        throw error;
      }
    }
  }

  async connectToNetwork(networkName: string, containerId: string, aliases: string[] = []): Promise<void> {
    try {
      await this.docker.getNetwork(networkName).connect({
        Container: containerId,
        EndpointConfig: { Aliases: aliases }
      });
    } catch (error) {
      if (!/already exists|already attached/i.test(error instanceof Error ? error.message : '')) {
        throw error;
      }
    }
  }

  async disconnectFromNetwork(networkName: string, containerId: string): Promise<void> {
    try {
      await this.docker.getNetwork(networkName).disconnect({ Container: containerId, Force: true });
    } catch (error) {
      if (!hasStatus(error, 404) && !/not connected/i.test(error instanceof Error ? error.message : '')) {
        throw error;
      }
    }
  }

  async findContainerByLabels(labels: Record<string, string>): Promise<string | null> {
    const matches = await this.docker.listContainers({
      filters: { label: Object.entries(labels).map(([key, value]) => `${key}=${value}`) }
    });

    return matches[0]?.Id ?? null;
  }

  async listManagedContainers(
    filter: { projectId?: string; serviceName?: string } = {}
  ): Promise<ManagedContainerSummary[]> {
    const label = [MANAGED_FILTER, `${DOCKER_LABELS.role}=app`];
    if (filter.projectId) {
      label.push(`${DOCKER_LABELS.projectId}=${filter.projectId}`);
    }
    if (filter.serviceName) {
      label.push(`${DOCKER_LABELS.service}=${filter.serviceName}`);
    }

    const containers = await this.docker.listContainers({ all: true, filters: { label } });

    return containers.map((container) => ({
      id: container.Id,
      name: (container.Names[0] ?? '').replace(/^\//, ''),
      state: container.State,
      projectId: container.Labels[DOCKER_LABELS.projectId] ?? '',
      serviceName: container.Labels[DOCKER_LABELS.service] ?? '',
      deploymentId: container.Labels[DOCKER_LABELS.deploymentId] ?? ''
    }));
  }

  async inspectContainer(containerId: string): Promise<ContainerDetails | null> {
    try {
      const info = await this.docker.getContainer(containerId).inspect();
      const health = info.State.Health?.Status;

      return {
        id: info.Id,
        name: info.Name.replace(/^\//, ''),
        running: info.State.Running && !info.State.Restarting,
        restarting: info.State.Restarting,
        exitCode: info.State.Running ? null : info.State.ExitCode,
        outOfMemory: info.State.OOMKilled,
        restartCount: info.RestartCount,
        startedAt: info.State.StartedAt || null,
        health: health === 'healthy' || health === 'unhealthy' || health === 'starting' ? health : 'none',
        memoryLimitBytes: info.HostConfig.Memory || null
      };
    } catch (error) {
      if (hasStatus(error, 404)) {
        return null;
      }
      throw error;
    }
  }

  async readLastStop(containerId: string, sinceMs: number): Promise<Pick<ContainerDetails, 'exitCode' | 'outOfMemory'>> {
    // With an end in the past, Docker sends what it remembers and closes the connection.
    const stream = await this.docker.getEvents({
      since: Math.floor(sinceMs / 1_000), until: Date.now() / 1_000, filters: { container: [containerId], event: ['oom', 'die'] }
    });
    let text = '';
    for await (const chunk of stream) text += String(chunk);
    const events = text.split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line) as { Action?: string; Actor?: { Attributes?: Record<string, string> } });
    const exitCode = Number(events.filter((event) => event.Action === 'die').at(-1)?.Actor?.Attributes?.exitCode ?? NaN);
    return { exitCode: Number.isInteger(exitCode) ? exitCode : null, outOfMemory: events.some((event) => event.Action === 'oom') };
  }

  async createVolume(name: string, labels: Record<string, string>): Promise<void> {
    await this.docker.createVolume({ Name: name, Labels: { [DOCKER_LABELS.managed]: 'true', ...labels } });
  }

  async startContainer(input: StartContainerInput): Promise<{ containerId: string }> {
    const container = await this.docker.createContainer({
      name: input.name,
      Image: input.imageTag,
      ...(input.command ? { Cmd: input.command } : {}),
      Env: Object.entries(input.env).map(([key, value]) => `${key}=${value}`),
      Labels: input.labels,
      ExposedPorts: { [`${input.containerPort}/tcp`]: {} },
      NetworkingConfig: {
        EndpointsConfig: { [input.networkName]: { Aliases: input.networkAliases ?? [] } }
      },
      ...(input.healthCheck
        ? {
            Healthcheck: {
              Test: ['CMD-SHELL', input.healthCheck.command],
              Interval: input.healthCheck.intervalSeconds * 1_000_000_000,
              Timeout: input.healthCheck.timeoutSeconds * 1_000_000_000,
              Retries: input.healthCheck.retries,
              StartPeriod: input.healthCheck.startPeriodSeconds * 1_000_000_000,
              // Otherwise the first check, and with it the end of a deployment, would wait for a whole interval.
              StartInterval: Math.min(START_CHECK_SECONDS, input.healthCheck.intervalSeconds) * 1_000_000_000
            } as Docker.HealthConfig
          }
        : {}),
      HostConfig: {
        // No host ports: applications are only reachable through the platform's proxy.
        NetworkMode: input.networkName,
        Memory: input.memoryMb * 1024 * 1024,
        // Equal to the memory limit, so a leaking app is stopped instead of filling Docker's swap.
        MemorySwap: input.memoryMb * 1024 * 1024,
        NanoCpus: input.cpuMillicores * 1_000_000,
        PidsLimit: 512,
        Init: true,
        RestartPolicy: { Name: input.restartPolicy ?? 'unless-stopped' },
        SecurityOpt: ['no-new-privileges:true'],
        CapDrop: input.hardened ? ['ALL'] : ['NET_RAW', 'MKNOD', 'AUDIT_WRITE', 'SYS_CHROOT', 'SETFCAP'],
        LogConfig: { Type: 'json-file', Config: { 'max-size': '10m', 'max-file': '3' } },
        Mounts: (input.volumes ?? []).map((volume) => ({
          Type: 'volume' as const,
          Source: volume.volumeName,
          Target: volume.mountPath
        }))
      }
    });

    try {
      for (const file of input.files ?? []) {
        await this.putFiles(container.id, posix.dirname(file.path), [{ name: posix.basename(file.path), content: file.content, mode: 0o644 }]);
      }
      await container.start();
    } catch (error) {
      await container.remove({ force: true }).catch(() => undefined);
      throw error;
    }

    return { containerId: container.id };
  }

  async startExistingContainer(containerId: string): Promise<void> {
    try {
      await this.docker.getContainer(containerId).start();
    } catch (error) {
      if (!hasStatus(error, 304)) {
        throw error;
      }
    }
  }

  async unpauseContainer(containerId: string): Promise<void> {
    await this.docker.getContainer(containerId).unpause();
  }

  async restartContainer(containerId: string, timeoutSeconds: number): Promise<void> {
    await this.docker.getContainer(containerId).restart({ t: timeoutSeconds });
  }

  async stopContainer(containerId: string, timeoutSeconds = DEFAULT_STOP_TIMEOUT_SECONDS): Promise<void> {
    try {
      await this.docker.getContainer(containerId).stop({ t: timeoutSeconds });
    } catch (error) {
      if (!hasStatus(error, 304, 404)) {
        throw error;
      }
    }
  }

  async removeContainer(containerId: string): Promise<void> {
    try {
      // Named volumes are kept: `v` only removes anonymous ones.
      await this.docker.getContainer(containerId).remove({ force: true, v: true });
    } catch (error) {
      if (hasStatus(error, 409) && /already in progress/i.test(error instanceof Error ? error.message : '')) {
        await this.waitUntilRemoved(containerId);
      } else if (!hasStatus(error, 404)) {
        throw error;
      }
    }
  }

  private async waitUntilRemoved(containerId: string) {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      if (await this.inspectContainer(containerId) === null) {
        return;
      }
      await new Promise((done) => setTimeout(done, 250));
    }
    throw new Error(`Container ${containerId.slice(0, 12)} is still being removed`);
  }

  async exec(containerId: string, command: string[], timeoutMs: number, until?: RegExp): Promise<ContainerExecResult> {
    const exec = await this.docker.getContainer(containerId).exec({
      Cmd: command,
      AttachStdout: true,
      AttachStderr: true
    });
    const stream = await exec.start({ hijack: true, stdin: false });
    const output = new PassThrough();
    const chunks: Buffer[] = [];
    let matched: (() => void) | undefined;
    output.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      if (until?.test(Buffer.concat(chunks).toString('utf8'))) {
        matched?.();
      }
    });
    this.docker.modem.demuxStream(stream, output, output);

    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stream.destroy();
        reject(new Error(`command timed out after ${timeoutMs}ms`));
      }, timeoutMs);
      const finish = () => {
        clearTimeout(timer);
        resolve();
      };
      matched = () => {
        finish();
        stream.destroy();
      };
      stream.on('end', finish);
      stream.on('close', finish);
      stream.on('error', (error: Error) => {
        clearTimeout(timer);
        reject(error);
      });
    });

    const result = await exec.inspect();
    return { exitCode: result.ExitCode ?? -1, output: Buffer.concat(chunks).toString('utf8') };
  }

  async putFiles(containerId: string, directory: string, files: ContainerFile[]): Promise<void> {
    const archive = tar.pack();
    for (const file of files) {
      archive.entry({ name: file.name, mode: file.mode, uid: file.userId ?? 0, gid: file.userId ?? 0 }, file.content);
    }
    archive.finalize();
    await this.docker.getContainer(containerId).putArchive(archive, { path: directory });
  }

  async readLogs(containerId: string, options: { tail: number; since?: number }): Promise<string> {
    const raw = await this.docker.getContainer(containerId).logs({
      stdout: true,
      stderr: true,
      timestamps: true,
      follow: false,
      tail: options.tail,
      ...(options.since ? { since: options.since } : {})
    }) as unknown as Buffer;

    return decodeMultiplexed(Buffer.from(raw));
  }
}
