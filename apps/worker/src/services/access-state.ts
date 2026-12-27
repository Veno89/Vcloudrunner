import type Docker from 'dockerode';
import type { AccessState } from '@vcloudrunner/shared-types';

import { env } from '../config/env.js';
import type { ContainerRuntimeManager } from './runtime/container-runtime-manager.js';

const LOOPBACK = /^(127\.|::1$|localhost$)/;

/** Tells what is really open right now, by looking at the running services instead of settings. */
export class AccessStateReader {
  constructor(
    private readonly docker: Docker,
    private readonly runtime: Pick<ContainerRuntimeManager, 'findContainerByLabels'>,
    private readonly wallStands: () => boolean | null = () => null,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  private find(service: string) {
    return this.runtime.findContainerByLabels({ 'com.docker.compose.project': env.PLATFORM_COMPOSE_PROJECT, 'com.docker.compose.service': service });
  }

  async read(): Promise<AccessState> {
    const [homeNetwork, tunnel] = await Promise.all([this.isHomeNetworkOpen(), this.readTunnel()]);
    return { homeNetwork, tunnel, wall: this.wallStands() };
  }

  private async isHomeNetworkOpen() {
    const id = await this.find('edge');
    const details = id ? await this.docker.getContainer(id).inspect().catch(() => null) : null;
    return Object.entries(details?.HostConfig.PortBindings as Record<string, Array<{ HostIp?: string }> | null> ?? {})
      .some(([port, bindings]) => /^81\d\d\/tcp$/.test(port) && (bindings ?? []).some((binding) => !LOOPBACK.test(binding.HostIp ?? '')));
  }

  private async readTunnel(): Promise<AccessState['tunnel']> {
    if (!await this.find('cloudflared')) {
      return 'off';
    }
    try {
      const response = await this.fetchFn('http://cloudflared:2000/ready', { signal: AbortSignal.timeout(2_000) });
      const { readyConnections = 0 } = await response.json() as { readyConnections?: number };
      return readyConnections > 0 ? 'connected' : 'connecting';
    } catch {
      return 'connecting';
    }
  }
}
