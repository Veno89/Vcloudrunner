import { request } from 'node:http';

import { deriveInternalToken } from '@vcloudrunner/shared-types/sealed';

import { env } from '../../config/env.js';
import { renderCaddyConfig, upstreamFor, type AppRoute } from './caddy-config.js';
import type { ActivatingVersion, IngressManager } from './ingress-manager.js';

const ADMIN_TIMEOUT_MS = 10_000;

export interface CaddyAdminResponse {
  status: number;
  body: string;
}

export type CaddyAdminRequest = (method: string, path: string, body?: string) => Promise<CaddyAdminResponse>;

export const requestCaddyAdmin: CaddyAdminRequest = (method, path, body) =>
  new Promise((resolve, reject) => {
    const outgoing = request({
      socketPath: env.CADDY_ADMIN_SOCKET,
      method,
      path,
      timeout: ADMIN_TIMEOUT_MS,
      headers: {
        Host: '127.0.0.1',
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {})
      }
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        body: Buffer.concat(chunks).toString('utf8')
      }));
      response.on('error', reject);
    });

    outgoing.on('timeout', () => outgoing.destroy(new Error('Caddy did not answer in time')));
    outgoing.on('error', reject);
    outgoing.end(body);
  });

export class CaddyIngressManager implements IngressManager {
  private queue: Promise<void> = Promise.resolve();
  private loadedId: string | null = null;

  constructor(
    private readonly loadApps: () => Promise<AppRoute[]>,
    private readonly admin: CaddyAdminRequest = requestCaddyAdmin
  ) {}

  syncRoutes(activating?: ActivatingVersion): Promise<void> {
    // One at a time, so that an older state can never overwrite a newer one.
    const next = this.queue.then(() => this.apply(activating));
    this.queue = next.catch(() => undefined);
    return next;
  }

  /**
   * True when the proxy runs without the configuration it was given, which happens when its
   * container was restarted or created again. Cheap enough to ask every few seconds.
   */
  async hasLostRoutes(): Promise<boolean> {
    if (!this.loadedId) {
      return false;
    }
    const answer = await this.admin('GET', `/id/${this.loadedId}/@id`).catch(() => null);
    return answer !== null && answer.status !== 200;
  }

  private async apply(activating?: ActivatingVersion) {
    const apps = await this.loadApps();
    const { config, id } = renderCaddyConfig({
      apps: activating
        ? apps.map((app) => (app.projectId === activating.projectId ? { ...app, upstream: upstreamFor(activating.containerId, activating.port) } : app))
        : apps,
      adminSocket: env.CADDY_ADMIN_SOCKET,
      dashboardUpstream: env.DASHBOARD_UPSTREAM,
      apiUpstream: env.API_UPSTREAM,
      platformDomain: env.PLATFORM_DOMAIN,
      domainCheckToken: deriveInternalToken(env.ENCRYPTION_KEY, 'domain-check').slice(0, 32),
      internalToken: deriveInternalToken(env.ENCRYPTION_KEY, 'application-request'),
      httpPort: env.APPS_PUBLIC_PORT,
      httpsPort: env.APPS_PUBLIC_HTTPS_PORT
    });

    const current = await this.admin('GET', `/id/${id}/@id`);
    if (current.status === 200) {
      this.loadedId = id;
      return;
    }

    const response = await this.admin('POST', '/load', JSON.stringify(config));
    if (response.status !== 200) {
      throw new Error(`CADDY_CONFIG_REJECTED: ${response.status} ${response.body.slice(0, 500)}`);
    }
    this.loadedId = id;
  }
}
