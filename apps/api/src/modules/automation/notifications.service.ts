import { randomBytes, randomUUID } from 'node:crypto';

import { and, eq, gt, isNotNull, or } from 'drizzle-orm';

import type { DbClient } from '../../db/client.js';
import { backups, deployments, platformSettings, projects, scheduledRequests } from '../../db/schema.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import { findOverdueFixes } from '../platform/update-check.service.js';
import type { HostAgentService } from '../sources/host-agent.service.js';

const SETTINGS_KEY = 'notifications';
const HOUR_MS = 60 * 60_000;
const REPEAT_AFTER_MS = 6 * HOUR_MS;
const WEEK_MS = 7 * 24 * HOUR_MS;
const SEND_TIMEOUT_MS = 10_000;
/** The internet may be gone for a while. Older news than this helps nobody. */
const MAX_ATTEMPTS = 60;
const CRASHES_PER_HOUR = 3;
const LOW_DISK_BYTES = 5 * 1024 ** 3;

export const NOTIFICATION_EVENTS = ['deployments', 'applications', 'backups', 'automation', 'disk', 'updates'] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];

export interface NotificationSettings {
  /** On this computer, through the folder helper. */
  enabled: boolean;
  /** A channel of ntfy. Everybody who knows its name can read it, so the name is a secret. */
  phone: { enabled: boolean; server: string; topic: string };
  /** An address that receives every message, for example of a Discord channel. */
  webhook: string | null;
  events: NotificationEvent[];
}

interface Message {
  title: string;
  text: string;
}

type Send = (url: string, body: unknown) => Promise<void>;

async function post(url: string, body: unknown) {
  const answer = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(SEND_TIMEOUT_MS), redirect: 'error' });
  if (!answer.ok) throw new Error(`answered with error ${answer.status}`);
}

/** Reports problems on this computer and, if wanted, on the phone, because nobody looks at a dashboard all day. */
export class NotificationsService {
  private lastCheck: number;
  private readonly shown = new Map<string, number>();
  private restarting = new Set<string>();
  private readonly restarts = new Map<string, Array<{ at: number; count: number }>>();
  private waiting: Array<{ url: string; body: unknown; attempts: number }> = [];

  constructor(
    private readonly db: DbClient,
    private readonly agent: Pick<HostAgentService, 'enqueue' | 'isConnected' | 'getHostMetrics'>,
    private readonly runtime: Pick<WorkerRuntime, 'getOverview'>,
    private readonly logger: { warn(details: Record<string, unknown>, message: string): void },
    private readonly now: () => number = Date.now,
    private readonly send: Send = post
  ) {
    this.lastCheck = now();
  }

  // ---- Settings ----

  async readSettings(): Promise<NotificationSettings> {
    const row = await this.db.query.platformSettings.findFirst({ where: eq(platformSettings.key, SETTINGS_KEY) });
    const saved = (row?.value ?? {}) as Partial<NotificationSettings>;
    return {
      enabled: saved.enabled ?? true,
      phone: saved.phone ?? { enabled: false, server: 'https://ntfy.sh', topic: '' },
      webhook: saved.webhook ?? null,
      events: saved.events ?? [...NOTIFICATION_EVENTS]
    };
  }

  async updateSettings(change: { enabled?: boolean; phone?: { enabled: boolean; server?: string; newTopic?: boolean }; webhook?: string | null; events?: NotificationEvent[] }) {
    const current = await this.readSettings();
    const next: NotificationSettings = {
      enabled: change.enabled ?? current.enabled,
      phone: change.phone ? {
        enabled: change.phone.enabled,
        server: (change.phone.server ?? current.phone.server).replace(/\/+$/, ''),
        // Nobody can guess it, so nobody else can read along.
        topic: current.phone.topic === '' || change.phone.newTopic ? `vcloudrunner-${randomBytes(12).toString('hex')}` : current.phone.topic
      } : current.phone,
      webhook: change.webhook === undefined ? current.webhook : change.webhook,
      events: change.events ?? current.events
    };
    await this.db.insert(platformSettings).values({ key: SETTINGS_KEY, value: next as unknown as Record<string, unknown> })
      .onConflictDoUpdate({ target: platformSettings.key, set: { value: next as unknown as Record<string, unknown>, updatedAt: new Date() } });
    return next;
  }

  // ---- Sending ----

  private targets(settings: NotificationSettings, { title, text }: Message): Array<{ name: string; url: string; body: unknown }> {
    return [
      ...(settings.phone.enabled ? [{ name: 'Your phone', url: settings.phone.server, body: { topic: settings.phone.topic, title, message: text, tags: ['warning'] } }] : []),
      ...(settings.webhook ? [{
        name: 'The webhook', url: settings.webhook,
        body: /^https:\/\/(\w+\.)?discord(app)?\.com\//.test(settings.webhook)
          ? { content: `**${title}**\n${text}`.slice(0, 1_900), allowed_mentions: { parse: [] } }
          : { title, text, source: 'Vcloudrunner', at: new Date(this.now()).toISOString() }
      }] : [])
    ];
  }

  private showOnComputer({ title, text }: Message) {
    this.agent.enqueue({ id: randomUUID(), kind: 'notify', folderId: null, fields: { title: title.slice(0, 60), text: text.slice(0, 200) } });
  }

  /** Sends an example everywhere and says where it did not arrive. */
  async test(): Promise<{ problems: string[] }> {
    const settings = await this.readSettings();
    const message = { title: 'Vcloudrunner', text: 'This is a test. Problems are reported here from now on.' };
    const problems: string[] = [];
    if (settings.enabled) {
      if (this.agent.isConnected()) this.showOnComputer(message);
      else problems.push('This computer: the folder helper is not running.');
    }
    for (const { name, url, body } of this.targets(settings, message)) {
      await this.send(url, body).catch((error: unknown) => problems.push(`${name}: ${error instanceof Error ? error.message : String(error)}`));
    }
    return { problems };
  }

  /** The same problem is only reported again after some hours. */
  private async report(settings: NotificationSettings, event: NotificationEvent, key: string, title: string, text: string, repeatAfterMs = REPEAT_AFTER_MS) {
    if (!settings.events.includes(event) || this.now() - (this.shown.get(key) ?? 0) < repeatAfterMs) return;
    this.shown.set(key, this.now());
    if (settings.enabled && this.agent.isConnected()) this.showOnComputer({ title, text });
    this.waiting.push(...this.targets(settings, { title, text }).map(({ url, body }) => ({ url, body, attempts: 0 })));
  }

  private async deliver() {
    const now = this.waiting;
    this.waiting = [];
    for (const item of now) {
      try {
        await this.send(item.url, item.body);
      } catch (error) {
        // The address can be a secret, so it is not written down.
        if (item.attempts === 0) this.logger.warn({ message: error instanceof Error ? error.message : String(error) }, 'a notification could not be sent yet');
        if (item.attempts + 1 < MAX_ATTEMPTS) this.waiting.push({ ...item, attempts: item.attempts + 1 });
      }
    }
  }

  // ---- Looking for problems ----

  /** Called once a minute, right after the applications were checked. */
  async tick(answering: ReadonlyMap<string, boolean> = new Map()) {
    const settings = await this.readSettings();
    // Without anywhere to report to, the time stands still, so nothing is lost in between.
    if (!settings.phone.enabled && !settings.webhook && !this.agent.isConnected()) return;
    const since = new Date(this.lastCheck);
    this.lastCheck = this.now();

    const failed = await this.db.select({ id: deployments.id, name: projects.name }).from(deployments).innerJoin(projects, eq(projects.id, deployments.projectId))
      .where(and(eq(deployments.status, 'failed'), gt(deployments.finishedAt, since)));
    for (const row of failed) await this.report(settings, 'deployments', `deployment ${row.id}`, `${row.name}: the update failed`, 'Open the application in Vcloudrunner to see the reason.');

    const broken = await this.db.select().from(backups).where(or(and(eq(backups.status, 'failed'), gt(backups.finishedAt, since)), and(eq(backups.copyStatus, 'failed'), gt(backups.copyAttemptedAt, since))));
    for (const row of broken) {
      if (row.status === 'failed') await this.report(settings, 'backups', 'backup', 'The backup failed', row.errorMessage ?? 'Open Backups in Vcloudrunner to see the reason.');
      else await this.report(settings, 'backups', 'backup copy', 'The backup was not copied', row.copyError ?? 'The backup folder is not available.');
    }

    const missed = await this.db.select({ id: scheduledRequests.id, task: scheduledRequests.name, error: scheduledRequests.lastError, name: projects.name }).from(scheduledRequests)
      .innerJoin(projects, eq(projects.id, scheduledRequests.projectId)).where(and(isNotNull(scheduledRequests.lastError), gt(scheduledRequests.lastRunAt, since)));
    for (const row of missed) await this.report(settings, 'automation', `schedule ${row.id}`, `${row.name}: "${row.task}" did not work`, row.error ?? '');
    const unreachable = await this.db.select({ id: projects.id, name: projects.name, error: projects.autoDeployError }).from(projects).where(and(eq(projects.autoDeploy, true), isNotNull(projects.autoDeployError)));
    for (const row of unreachable) await this.report(settings, 'automation', `git ${row.id}`, `${row.name}: new commits cannot be loaded`, row.error ?? '');

    const free = this.agent.getHostMetrics()?.diskFreeBytes;
    if (free !== undefined && free < LOW_DISK_BYTES) await this.report(settings, 'disk', 'disk', 'The disk is nearly full', `${(free / 1024 ** 3).toFixed(1)} GB are left. Updates and backups will fail soon.`);

    if (findOverdueFixes(this.agent.getHostMetrics(), this.now())) await this.report(settings, 'updates', 'updates', 'Security fixes may be waiting', 'Vcloudrunner was not updated for more than 30 days. Choose Update under "More actions" in the Start menu.', WEEK_MS);

    await this.checkApplications(settings, answering);
    await this.deliver();
  }

  private async checkApplications(settings: NotificationSettings, answering: ReadonlyMap<string, boolean>) {
    const overview = await this.runtime.getOverview().catch(() => null);
    const names = new Map<string, string>();
    const nameOf = async (id: string) => {
      if (!names.has(id)) names.set(id, (await this.db.query.projects.findFirst({ where: eq(projects.id, id), columns: { name: true } }))?.name ?? 'An application');
      return names.get(id)!;
    };

    // Seen twice in a row, so one restart after a crash stays quiet.
    const restarting = new Set((overview?.apps ?? []).filter((app) => app.state === 'restarting' && app.restartCount >= 3).map((app) => app.projectId));
    for (const id of restarting) {
      if (this.restarting.has(id)) await this.report(settings, 'applications', `restarting ${id}`, `${await nameOf(id)} keeps stopping`, 'It starts again and again. Its log shows the reason.');
    }
    this.restarting = restarting;

    // Crashes with a pause in between never look like that, but are just as wrong.
    for (const app of overview?.apps ?? []) {
      const seen = [...(this.restarts.get(app.deploymentId) ?? []).filter((entry) => this.now() - entry.at <= HOUR_MS), { at: this.now(), count: app.restartCount }];
      this.restarts.set(app.deploymentId, seen);
      const crashes = app.restartCount - Math.min(...seen.map((entry) => entry.count));
      if (crashes >= CRASHES_PER_HOUR && !restarting.has(app.projectId)) {
        await this.report(settings, 'applications', `crashes ${app.projectId}`, `${await nameOf(app.projectId)} stopped ${crashes} times within an hour`, 'It was started again each time. Its log shows the reason.');
      }
    }
    const known = new Set((overview?.apps ?? []).map((app) => app.deploymentId));
    if (overview) for (const id of this.restarts.keys()) if (!known.has(id)) this.restarts.delete(id);

    for (const [id, answers] of answering) {
      if (!answers && !restarting.has(id)) await this.report(settings, 'applications', `silent ${id}`, `${await nameOf(id)} does not answer`, 'It is running, but its page does not open. A restart often helps.');
    }
  }
}
