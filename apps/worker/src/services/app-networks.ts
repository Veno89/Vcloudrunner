import { DOCKER_LABELS } from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import { logger } from '../logger/logger.js';
import type { ContainerRuntimeManager, RuntimeNetworkSummary } from './runtime/container-runtime-manager.js';

const SUBNET_PREFIX = '10.213';
/** Every network of a project is a part of this range. */
export const PROJECT_SUBNETS = `${SUBNET_PREFIX}.0.0/16`;
const SUBNET_ATTEMPTS = 8;
const REMOVE_ATTEMPTS = 5;
const NETWORK_PREFIX = 'vcloudrunner-project-';

/** What Docker says at one moment, so that a check of many projects asks only once. */
export interface NetworkState {
  networks: RuntimeNetworkSummary[];
  containers: Map<string, string | null>;
}

/** Name under which hosted applications reach the application database server. */
export const APP_DATABASE_HOST = 'vcloudrunner-database';

/**
 * Docker sends a container's traffic, and its published ports, through the network whose name
 * comes first in the alphabet. These names must sort after `vcloudrunner-platform`: otherwise
 * attaching the proxy to a new project interrupts every address for a few seconds.
 */
export function projectNetworkName(projectId: string) {
  return `${NETWORK_PREFIX}${projectId.slice(0, 13)}`;
}

export function isProjectNetwork(name: string) {
  return name.startsWith(NETWORK_PREFIX);
}

/**
 * Gives every project its own network, so hosted applications can reach neither each other nor the
 * platform. Only the proxy and the application database server are attached to it.
 */
export class AppNetworks {
  constructor(
    private readonly runtime: ContainerRuntimeManager,
    /** Databases created by early versions still live on the platform's own server. */
    private readonly usesPlatformDatabase: (projectId: string) => Promise<boolean> = async () => false
  ) {}

  private platformContainer(service: string) {
    return this.runtime.findContainerByLabels({
      'com.docker.compose.project': env.PLATFORM_COMPOSE_PROJECT,
      'com.docker.compose.service': service
    });
  }

  async findProxyContainer(): Promise<string | null> {
    return this.platformContainer('caddy');
  }

  findDatabaseContainer(): Promise<string | null> {
    return this.platformContainer('apps-postgres');
  }

  async readState(): Promise<NetworkState> {
    return { networks: await this.runtime.listNetworks(), containers: new Map() };
  }

  async ensure(projectId: string, state?: NetworkState): Promise<string> {
    const name = projectNetworkName(projectId);
    const known = state ?? await this.readState();
    let network = known.networks.find((item) => item.name === name);

    if (!network) {
      await this.create(name, projectId, new Set(known.networks.flatMap((item) => item.subnets)));
      known.networks = await this.runtime.listNetworks();
      network = known.networks.find((item) => item.name === name);
    }

    const members: Array<[service: string, aliases: string[]]> = [['caddy', []], ['apps-postgres', [APP_DATABASE_HOST]]];
    if (await this.usesPlatformDatabase(projectId)) {
      members.push(['postgres', ['postgres']]);
    }
    for (const [service, aliases] of members) {
      const containerId = known.containers.has(service) ? known.containers.get(service) : await this.platformContainer(service);
      known.containers.set(service, containerId ?? null);
      if (containerId && !network?.containerIds.includes(containerId)) {
        await this.runtime.connectToNetwork(name, containerId, aliases);
      }
    }

    return name;
  }

  remove(projectId: string): Promise<void> {
    return this.removeByName(projectNetworkName(projectId));
  }

  async listProjectNetworks(): Promise<string[]> {
    return (await this.runtime.listNetworks()).map((network) => network.name).filter(isProjectNetwork);
  }

  async removeByName(name: string): Promise<void> {
    for (let attempt = 1; ; attempt += 1) {
      const network = (await this.runtime.listNetworks()).find((item) => item.name === name);
      if (!network) {
        return;
      }

      for (const containerId of network.containerIds) {
        await this.runtime.disconnectFromNetwork(name, containerId);
      }
      try {
        await this.runtime.removeNetwork(name);
        return;
      } catch (error) {
        // The regular check of all projects may have attached the proxy again in between.
        if (attempt >= REMOVE_ATTEMPTS || !/active endpoints/i.test(error instanceof Error ? error.message : '')) {
          throw error;
        }
      }
    }
  }

  private async create(name: string, projectId: string, usedSubnets: Set<string>) {
    const labels = { [DOCKER_LABELS.projectId]: projectId };
    let attempts = 0;

    // Docker's default pools allow roughly 30 networks. Small explicit ones avoid that limit.
    for (let index = 0; index < 256 && attempts < SUBNET_ATTEMPTS; index += 1) {
      const subnet = `${SUBNET_PREFIX}.${index}.0/24`;
      if (usedSubnets.has(subnet)) {
        continue;
      }

      attempts += 1;
      try {
        await this.runtime.createNetwork({ name, subnet, labels });
        return;
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/already exists/i.test(message)) {
          return;
        }
        if (!/overlap/i.test(message)) {
          throw error;
        }
      }
    }

    logger.warn('no free application subnet found; using a Docker default network range', { name });
    await this.runtime.createNetwork({ name, labels });
  }
}
