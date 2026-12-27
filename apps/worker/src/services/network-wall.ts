import { DOCKER_LABELS } from '@vcloudrunner/shared-types';
import type Docker from 'dockerode';

import { env } from '../config/env.js';
import { logger } from '../logger/logger.js';
import { PROJECT_SUBNETS, projectNetworkName, isProjectNetwork } from './app-networks.js';
import type { ContainerRuntimeManager, RuntimeNetworkSummary } from './runtime/container-runtime-manager.js';
import { decodeMultiplexed } from './runtime/docker-container-runtime-manager.js';

const TABLE = 'inet vcloudrunner';
/** Everything that is not the internet: home networks, networks of providers, this computer, other containers. */
const NOT_INTERNET = ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16', '198.18.0.0/15', '224.0.0.0/3'];
const SUBNET = /^\d{1,3}(\.\d{1,3}){3}\/\d{1,2}$/;

/**
 * The rules for the network of Docker. An application may answer whoever opened it, reach the services of its
 * own project, and the internet. Docker already separates projects from each other, so that is not repeated here.
 */
export function renderWall(input: { applications: string[]; open: string[] }): string {
  const set = (name: string, subnets: string[]) => `  set ${name} { type ipv4_addr; flags interval; auto-merge;${subnets.length > 0 ? ` elements = { ${subnets.join(', ')} }` : ''} }`;
  // Docker's own rules follow after these. "accept" only means that this wall has no objection.
  // Answers may always leave. Connections that an application opened itself are checked with every packet, so
  // those that are open already end when a person takes the permission back.
  const checks = (own: string[]) => ['ct direction reply accept', 'ip saddr != @applications accept', 'ip saddr @open accept', ...own];
  // An open connection ends at once. A new one fails with a message that says why, instead of waiting.
  const refuse = (condition: string) => [`${condition}ct state established meta l4proto tcp reject with tcp reset`, `${condition}reject with icmpx type admin-prohibited`];
  const chain = (hook: string, own: string[]) => [`  chain ${hook} {`, `    type filter hook ${hook} priority -10; policy accept;`, ...checks(own).map((rule) => `    ${rule}`), '  }'];
  return [
    // Replaces the table in one step, also when there is none yet. There is no moment without rules.
    `add table ${TABLE}`, `delete table ${TABLE}`, `table ${TABLE} {`,
    set('applications', input.applications), set('open', input.open), set('not_internet', NOT_INTERNET),
    ...chain('forward', ['ip daddr @applications accept', ...refuse('ip daddr @not_internet ')]),
    ...chain('input', refuse('')),
    '}', ''
  ].join('\n');
}

/**
 * Keeps applications away from other devices at home and from programs on this computer, unless a person allowed
 * it for a project. Somebody who breaks into an application would otherwise stand in the middle of the home network.
 *
 * The rules live in the network of Docker itself, which only a short-lived helper with this one right can reach.
 * They stay there until Docker is restarted, and then this service starts again as well.
 */
export class NetworkWall {
  private applied: string | null = null;
  private failed = false;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly runtime: Pick<ContainerRuntimeManager, 'listNetworks'>,
    private readonly listProjectsThatReachHome: () => Promise<string[]>,
    private readonly apply: (rules: string) => Promise<void>
  ) {}

  /** Null until it was tried for the first time. */
  get stands(): boolean | null {
    return this.failed ? false : this.applied === null ? null : true;
  }

  /** Cheap when nothing changed. One at a time, so that an older state can never overwrite a newer one. */
  keepCurrent(): Promise<void> {
    const next = this.queue.then(async () => {
      try {
        const rules = await this.render();
        if (rules !== this.applied) {
          await this.apply(rules);
          this.applied = rules;
          logger.info('applications are kept out of the home network');
        }
        this.failed = false;
      } catch (error) {
        this.failed = true;
        throw error;
      }
    });
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async render() {
    const networks = (await this.runtime.listNetworks()).filter((network) => isProjectNetwork(network.name));
    const subnetsOf = (items: RuntimeNetworkSummary[]) => items.flatMap((network) => network.subnets).filter((subnet) => SUBNET.test(subnet)).sort();
    let open: string[] = [];
    try {
      const allowed = new Set((await this.listProjectsThatReachHome()).map(projectNetworkName));
      open = subnetsOf(networks.filter((network) => allowed.has(network.name)));
    } catch (error) {
      // The database starts at the same time. A closed wall is the safe state until it answers.
      if (this.applied !== null) throw error;
      logger.warn('the exceptions for the home network could not be read yet', { message: error instanceof Error ? error.message : String(error) });
    }
    // The whole range counts from the start, so a new project is never outside for a moment.
    return renderWall({ applications: [PROJECT_SUBNETS, ...subnetsOf(networks).filter((subnet) => !subnet.startsWith(PROJECT_SUBNETS.replace('0.0/16', '')))], open });
  }
}

/** Runs `nft` in the network of Docker, with the right to change rules there and nothing else. */
export function applyWithHelper(docker: Docker, runtime: Pick<ContainerRuntimeManager, 'findContainerByLabels'>) {
  return async (rules: string) => {
    const own = await runtime.findContainerByLabels({ 'com.docker.compose.project': env.PLATFORM_COMPOSE_PROJECT, 'com.docker.compose.service': 'worker' });
    if (!own) {
      throw new Error('The deployment service could not find its own image.');
    }
    const { Image: image } = await docker.getContainer(own).inspect();
    const container = await docker.createContainer({
      Image: image,
      Entrypoint: [],
      Cmd: ['sh', '-c', 'printf %s "$RULES" | nft -f -'],
      Env: [`RULES=${rules}`],
      Labels: { [DOCKER_LABELS.role]: 'wall-helper' },
      HostConfig: {
        NetworkMode: 'host', CapDrop: ['ALL'], CapAdd: ['NET_ADMIN'], SecurityOpt: ['no-new-privileges:true'],
        ReadonlyRootfs: true, Memory: 64 * 1024 * 1024, PidsLimit: 16
      }
    });
    try {
      await container.start();
      const { StatusCode: exitCode } = await container.wait() as { StatusCode: number };
      if (exitCode !== 0) {
        const output = decodeMultiplexed(Buffer.from(await container.logs({ stdout: true, stderr: true }) as unknown as Buffer));
        throw new Error(`The rules for the network were refused: ${output.trim().slice(0, 500)}`);
      }
    } finally {
      await container.remove({ force: true }).catch(() => undefined);
    }
  };
}
