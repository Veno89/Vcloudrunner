/**
 * Accepts every connection from this computer and the home network and passes it on to the proxy.
 *
 * The proxy itself belongs to the network of every project. After a restart, Docker Desktop leads
 * published ports through any one of these networks. The proxy then takes a person for a hosted
 * application and refuses, and deleting that one project would cut off every address. This program
 * is only connected to the network of the platform, so its ports always lead to the same place.
 */
import { createServer, connect, type AddressInfo, type Server, type Socket } from 'node:net';
import { pathToFileURL } from 'node:url';

/** Dashboard, applications, applications over HTTPS: the proxy always listens on these. */
const PROXY_PORTS = [8000, 8080, 8443];
/** One home-network application each. Nothing listens until an application is opened up. */
const NETWORK_PORTS = Array.from({ length: 30 }, (_value, index) => 8100 + index);
/** Database programs on this computer. Closed until a person opens it in the dashboard, and then for some hours. */
const DATABASE_PORT = 5433;
const RETRY_EVERY_MS = 250;
/** For visitors that never close their side after the proxy has closed its own. */
const CLOSE_AFTER_MS = 60_000;

export interface EdgeOptions {
  host: string;
  targetPort: number;
  /** How long a visitor waits while the proxy restarts, instead of seeing an error. */
  patienceMs: number;
  /** Asked for every connection. Without it, everybody on this port is let through. */
  isOpen?: () => Promise<boolean>;
}

export function createEdge({ host, targetPort, patienceMs, isOpen }: EdgeOptions): Server {
  return createServer({ allowHalfOpen: true, pauseOnConnect: true, noDelay: true, keepAlive: true }, (visitor) => {
    const giveUpAt = Date.now() + patienceMs;
    let target: Socket | undefined;
    let retry: NodeJS.Timeout | undefined;

    const attempt = () => {
      let connected = false;
      const next = target = connect({ host, port: targetPort, allowHalfOpen: true, noDelay: true, keepAlive: true });
      next.once('connect', () => {
        connected = true;
        visitor.pipe(next).pipe(visitor);
      });
      next.on('error', () => {
        if (!connected && !visitor.destroyed && Date.now() < giveUpAt) {
          retry = setTimeout(attempt, RETRY_EVERY_MS);
        } else {
          visitor.destroy();
        }
      });
      // The rest of the answer may still be on its way to a slow visitor, so nothing is cut off here.
      next.on('end', () => visitor.setTimeout(CLOSE_AFTER_MS, () => visitor.destroy()));
    };

    visitor.on('error', () => visitor.destroy());
    visitor.on('close', () => {
      clearTimeout(retry);
      target?.destroy();
    });
    if (!isOpen) {
      attempt();
      return;
    }
    isOpen().then((open) => { if (open && !visitor.destroyed) attempt(); else visitor.destroy(); }, () => visitor.destroy());
  });
}

export function portOf(server: Server) {
  return (server.address() as AddressInfo).port;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const servers = [...PROXY_PORTS, ...NETWORK_PORTS].map((port) =>
    createEdge({ host: 'caddy', targetPort: port, patienceMs: PROXY_PORTS.includes(port) ? 15_000 : 0 }).listen(port, '0.0.0.0'));
  servers.push(createEdge({
    host: 'apps-postgres', targetPort: 5432, patienceMs: 0,
    isOpen: async () => (await (await fetch('http://api:4000/edge/v1/database', { signal: AbortSignal.timeout(5_000) })).json() as { open?: boolean }).open === true
  }).listen(DATABASE_PORT, '0.0.0.0'));
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    process.on(signal, () => {
      for (const server of servers) server.close();
      process.exit(0);
    });
  }
}
