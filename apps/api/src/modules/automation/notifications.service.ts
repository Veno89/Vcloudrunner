import { randomUUID } from 'node:crypto';

import { and, eq, gt, or } from 'drizzle-orm';

import type { DbClient } from '../../db/client.js';
import { backups, deployments, platformSettings, projects } from '../../db/schema.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import type { HostAgentService } from '../sources/host-agent.service.js';

const SETTINGS_KEY = 'notifications';
const TICK_MS = 60_000;
const REPEAT_AFTER_MS = 6 * 60 * 60_000;

/** Shows problems as Windows notifications, because nobody looks at a dashboard all day. */
export class NotificationsService {
  private timer: NodeJS.Timeout | null = null;
  private lastCheck: number;
  private readonly shown = new Map<string, number>();
  private restarting = new Set<string>();

  constructor(
    private readonly db: DbClient,
    private readonly agent: Pick<HostAgentService, 'enqueue' | 'isConnected'>,
    private readonly runtime: Pick<WorkerRuntime, 'getOverview'>,
    private readonly logger: { warn(details: Record<string, unknown>, message: string): void },
    private readonly now: () => number = Date.now
  ) {
    this.lastCheck = now();
  }

  start() {
    this.timer = setInterval(() => {
      this.tick().catch((error: unknown) => this.logger.warn({ error }, 'notifications could not be checked'));
    }, TICK_MS);
    this.timer.unref();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  async isEnabled() {
    const row = await this.db.query.platformSettings.findFirst({ where: eq(platformSettings.key, SETTINGS_KEY) });
    return (row?.value as { enabled?: boolean } | undefined)?.enabled ?? true;
  }

  async setEnabled(enabled: boolean) {
    await this.db.insert(platformSettings).values({ key: SETTINGS_KEY, value: { enabled } }).onConflictDoUpdate({ target: platformSettings.key, set: { value: { enabled }, updatedAt: new Date() } });
  }

  notify(key: string, title: string, text: string) {
    const last = this.shown.get(key) ?? 0;
    if (!this.agent.isConnected() || this.now() - last < REPEAT_AFTER_MS) return;
    this.shown.set(key, this.now());
    this.agent.enqueue({ id: randomUUID(), kind: 'notify', folderId: null, fields: { title: title.slice(0, 60), text: text.slice(0, 200) } });
  }

  async tick() {
    const since = new Date(this.lastCheck);
    if (!this.agent.isConnected()) return;
    this.lastCheck = this.now();
    if (!await this.isEnabled()) return;

    const failed = await this.db.select({ id: deployments.id, name: projects.name }).from(deployments).innerJoin(projects, eq(projects.id, deployments.projectId))
      .where(and(eq(deployments.status, 'failed'), gt(deployments.finishedAt, since)));
    for (const row of failed) this.notify(`deployment ${row.id}`, `${row.name}: the update failed`, 'Open the project in Vcloudrunner to see the reason.');

    const broken = await this.db.select().from(backups).where(or(and(eq(backups.status, 'failed'), gt(backups.finishedAt, since)), and(eq(backups.copyStatus, 'failed'), gt(backups.copyAttemptedAt, since))));
    for (const row of broken) {
      if (row.status === 'failed') this.notify('backup', 'The backup failed', row.errorMessage ?? 'Open Backups in Vcloudrunner to see the reason.');
      else this.notify('backup copy', 'The backup was not copied', row.copyError ?? 'The backup folder is not available.');
    }

    // Seen twice in a row, so one restart after a crash stays quiet.
    const overview = await this.runtime.getOverview().catch(() => null);
    const restarting = new Set((overview?.apps ?? []).filter((app) => app.state === 'restarting' && app.restartCount >= 3).map((app) => app.projectId));
    for (const projectId of restarting) {
      if (this.restarting.has(projectId)) {
        const project = await this.db.query.projects.findFirst({ where: eq(projects.id, projectId) });
        if (project) this.notify(`restarting ${projectId}`, `${project.name} keeps stopping`, 'It starts again and again. Its log shows the reason.');
      }
    }
    this.restarting = restarting;
  }
}
