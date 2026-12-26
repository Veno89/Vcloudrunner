import { getPrimaryProjectService, normalizeProjectServices } from '@vcloudrunner/shared-types';
import { inArray } from 'drizzle-orm';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { projects } from '../../db/schema.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import { sendToApplication } from './application-request.js';

const CHECK_EVERY_MS = 60_000;
const TIMEOUT_MS = 10_000;
const FAILURES_UNTIL_SILENT = 3;
/** Large applications need a while after a start. */
const LEAVE_ALONE_MS = 2 * 60_000;

/**
 * Opens the page of every running application once a minute. A program can hang without ending, and Docker
 * calls that "running". One slow answer means nothing, three in a row do.
 */
export class AnswerCheckService {
  private timer: NodeJS.Timeout | null = null;
  private readonly failures = new Map<string, number>();

  constructor(
    private readonly db: DbClient,
    private readonly runtime: Pick<WorkerRuntime, 'getOverview'>,
    private readonly logger: { warn(details: Record<string, unknown>, message: string): void },
    /** Told about the result after each round. */
    private readonly afterCheck: (answering: ReadonlyMap<string, boolean>) => Promise<void> = async () => undefined,
    private readonly send: typeof sendToApplication = sendToApplication,
    private readonly now: () => number = Date.now
  ) {}

  start() {
    this.timer = setInterval(() => {
      this.check().catch((error: unknown) => this.logger.warn({ error }, 'applications could not be checked'));
    }, CHECK_EVERY_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Null while nothing is known about it. */
  isAnswering(projectId: string): boolean | null {
    const failures = this.failures.get(projectId);
    return failures === undefined ? null : failures < FAILURES_UNTIL_SILENT;
  }

  async check() {
    const overview = await this.runtime.getOverview().catch(() => null);
    const running = (overview?.apps ?? []).filter((app) => app.state === 'running' && app.startedAt !== null && this.now() - Date.parse(app.startedAt) > LEAVE_ALONE_MS);
    const ids = [...new Set(running.map((app) => app.projectId))];
    const rows = ids.length === 0 ? [] : await this.db.select({ id: projects.id, slug: projects.slug, services: projects.services }).from(projects).where(inArray(projects.id, ids));
    const checked = new Set<string>();

    await Promise.all(rows.map(async (project) => {
      const service = getPrimaryProjectService(normalizeProjectServices(project.services));
      if (service.kind !== 'web' || service.exposure !== 'public' || !running.some((app) => app.projectId === project.id && app.serviceName === service.name)) return;
      checked.add(project.id);
      const path = service.build?.healthCheckPath;
      const answers = await this.send({ host: `${project.slug}.${env.PLATFORM_DOMAIN}`, path: path ?? '/', method: 'GET', bearer: null, sender: 'vcloudrunner-check', timeoutMs: TIMEOUT_MS })
        .then(({ status }) => status < (path ? 400 : 500), () => false);
      this.failures.set(project.id, answers ? 0 : (this.failures.get(project.id) ?? 0) + 1);
    }));
    for (const id of this.failures.keys()) if (!checked.has(id)) this.failures.delete(id);

    await this.afterCheck(new Map([...this.failures].map(([id, failures]) => [id, failures < FAILURES_UNTIL_SILENT])));
  }
}
