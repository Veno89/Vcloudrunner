import { request } from 'node:http';

import { deriveInternalToken } from '@vcloudrunner/shared-types/sealed';
import { and, asc, desc, eq, lte } from 'drizzle-orm';

import { env } from '../../config/env.js';
import type { DbClient } from '../../db/client.js';
import { deployments, projects, scheduledRequests } from '../../db/schema.js';
import { AutomationNotPossibleError, DomainError, ProjectNotFoundError, ScheduledRequestNotFoundError } from '../../server/domain-errors.js';
import type { WorkerRuntime } from '../../services/worker-runtime.client.js';
import { nextRun } from '../backups/backup-schedule.js';
import type { DeploymentsService } from '../deployments/deployments.service.js';
import type { EnvironmentService } from '../environment/environment.service.js';

const SCHEDULE_TICK_MS = 20_000;
const GIT_TICK_MS = 2 * 60_000;
const REQUEST_TIMEOUT_MS = 5 * 60_000;

export interface ScheduledRequestInput {
  name: string;
  path: string;
  method: 'GET' | 'POST';
  /** Name of a setting whose value is sent as a bearer token. The value itself is never copied. */
  secretSetting: string | null;
  intervalMinutes: number | null;
  frequency: 'daily' | 'weekly' | null;
  weekday: number;
  time: string | null;
  timeZone: string;
  enabled: boolean;
}

type ScheduledRequestRow = typeof scheduledRequests.$inferSelect;

export function nextRequestAt(input: Pick<ScheduledRequestInput, 'intervalMinutes' | 'frequency' | 'weekday' | 'time' | 'timeZone' | 'enabled'>, now: number): Date | null {
  if (!input.enabled) return null;
  if (input.intervalMinutes) return new Date(now + input.intervalMinutes * 60_000);
  return input.frequency && input.time ? new Date(nextRun({ frequency: input.frequency, weekday: input.weekday, time: input.time, timeZone: input.timeZone }, now)) : null;
}

/** Sends a request to an application through a listener of the proxy that only this service may use. */
function sendToApplication(input: { host: string; path: string; method: string; bearer: string | null }): Promise<{ status: number; text: string }> {
  return new Promise((resolve, reject) => {
    const outgoing = request(env.APPS_INTERNAL_URL, {
      method: input.method, path: input.path, timeout: REQUEST_TIMEOUT_MS,
      headers: {
        host: input.host, 'user-agent': 'vcloudrunner-schedule', 'x-vcloudrunner-internal': deriveInternalToken(env.ENCRYPTION_KEY, 'application-request'),
        ...(input.bearer ? { authorization: `Bearer ${input.bearer}` } : {}), ...(input.method === 'POST' ? { 'content-length': '0' } : {})
      }
    }, (response) => {
      let text = '';
      response.setEncoding('utf8');
      response.on('data', (chunk: string) => { if (text.length < 500) text += chunk; });
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text: text.slice(0, 500) }));
      response.on('error', reject);
    });
    outgoing.on('timeout', () => outgoing.destroy(new Error('No answer within 5 minutes')));
    outgoing.on('error', reject);
    outgoing.end();
  });
}

interface AutomationDependencies {
  deploymentsService: Pick<DeploymentsService, 'deployAllServices' | 'rollbackToDeployment'>;
  environmentService: Pick<EnvironmentService, 'list'>;
  runtime: Pick<WorkerRuntime, 'readGitHead'>;
  githubTokens: { getInstallationForProject(installationId: number | null): Promise<string | null> };
  logger: { warn(details: Record<string, unknown>, message: string): void };
  send?: typeof sendToApplication;
  now?: () => number;
}

/** Things that happen without anybody clicking: scheduled requests and updates from Git. */
export class AutomationService {
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly running = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly db: DbClient, private readonly dependencies: AutomationDependencies) {
    this.now = dependencies.now ?? Date.now;
  }

  start() {
    const repeat = (work: () => Promise<void>, every: number) => {
      const timer = setInterval(() => {
        work().catch((error: unknown) => this.dependencies.logger.warn({ error }, 'automation could not run'));
      }, every);
      timer.unref();
      this.timers.push(timer);
    };
    repeat(() => this.runDueRequests(), SCHEDULE_TICK_MS);
    repeat(() => this.deployNewCommits(), GIT_TICK_MS);
    repeat(() => this.restoreMissingApplications(), SCHEDULE_TICK_MS);
  }

  stop() {
    this.timers.forEach(clearInterval);
  }

  /**
   * Brings applications back whose containers were removed from outside, for example by
   * uninstalling and installing again. The stored version is started, so nothing is built. If that
   * fails, the new deployment carries another reason and is not repeated.
   */
  async restoreMissingApplications() {
    const newest = await this.db.selectDistinctOn([deployments.projectId, deployments.serviceName], {
      id: deployments.id, projectId: deployments.projectId, status: deployments.status, errorCode: deployments.errorCode, imageTag: deployments.imageTag
    }).from(deployments).orderBy(deployments.projectId, deployments.serviceName, desc(deployments.createdAt));
    for (const row of newest) {
      if (row.status === 'failed' && row.errorCode === 'CONTAINER_MISSING' && row.imageTag) {
        await this.dependencies.deploymentsService.rollbackToDeployment({ projectId: row.projectId, deploymentId: row.id, correlationId: `restore-${row.id}` })
          .catch((error: unknown) => this.dependencies.logger.warn({ error, deploymentId: row.id }, 'a missing application could not be brought back'));
      }
    }
  }

  // ---- Scheduled requests ----

  list(projectId: string) {
    return this.db.select().from(scheduledRequests).where(eq(scheduledRequests.projectId, projectId)).orderBy(asc(scheduledRequests.createdAt));
  }

  async create(projectId: string, input: ScheduledRequestInput) {
    const [row] = await this.db.insert(scheduledRequests).values({ projectId, ...input, nextRunAt: nextRequestAt(input, this.now()) }).returning();
    return row!;
  }

  async update(projectId: string, id: string, input: ScheduledRequestInput) {
    const [row] = await this.db.update(scheduledRequests).set({ ...input, nextRunAt: nextRequestAt(input, this.now()) })
      .where(and(eq(scheduledRequests.id, id), eq(scheduledRequests.projectId, projectId))).returning();
    if (!row) throw new ScheduledRequestNotFoundError();
    return row;
  }

  async remove(projectId: string, id: string) {
    const removed = await this.db.delete(scheduledRequests).where(and(eq(scheduledRequests.id, id), eq(scheduledRequests.projectId, projectId))).returning({ id: scheduledRequests.id });
    if (removed.length === 0) throw new ScheduledRequestNotFoundError();
  }

  async runNow(projectId: string, id: string) {
    const row = await this.db.query.scheduledRequests.findFirst({ where: and(eq(scheduledRequests.id, id), eq(scheduledRequests.projectId, projectId)) });
    if (!row) throw new ScheduledRequestNotFoundError();
    await this.perform(row);
    return (await this.db.query.scheduledRequests.findFirst({ where: eq(scheduledRequests.id, id) }))!;
  }

  /** After the computer was off, a missed request is sent once, not once for every missed time. */
  async runDueRequests() {
    const due = await this.db.select().from(scheduledRequests).where(and(eq(scheduledRequests.enabled, true), lte(scheduledRequests.nextRunAt, new Date(this.now()))));
    for (const row of due) {
      // Planned first, so a restart in the middle cannot send the same request twice.
      await this.db.update(scheduledRequests).set({ nextRunAt: nextRequestAt(row as ScheduledRequestInput, this.now()) }).where(eq(scheduledRequests.id, row.id));
      if (!this.running.has(row.id)) {
        void this.perform(row).catch((error: unknown) => this.dependencies.logger.warn({ error, scheduleId: row.id }, 'scheduled request could not be recorded'));
      }
    }
  }

  private async perform(row: ScheduledRequestRow) {
    this.running.add(row.id);
    let lastStatus: number | null = null;
    let lastError: string | null = null;
    try {
      const project = await this.db.query.projects.findFirst({ where: eq(projects.id, row.projectId) });
      if (!project) return;
      const bearer = row.secretSetting ? (await this.dependencies.environmentService.list(row.projectId)).find((setting) => setting.key === row.secretSetting)?.value ?? null : null;
      if (row.secretSetting && !bearer) throw new Error(`The setting ${row.secretSetting} does not exist or is empty`);
      const answer = await (this.dependencies.send ?? sendToApplication)({ host: `${project.slug}.${env.PLATFORM_DOMAIN}`, path: row.path, method: row.method, bearer });
      lastStatus = answer.status;
      lastError = answer.status < 400 ? null : answer.status === 503 && /is not running/.test(answer.text) ? 'The application was not running' : `The application answered with error ${answer.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    } finally {
      this.running.delete(row.id);
      await this.db.update(scheduledRequests).set({ lastRunAt: new Date(this.now()), lastStatus, lastError }).where(eq(scheduledRequests.id, row.id));
    }
  }

  // ---- Updates from Git ----

  async setAutoDeploy(projectId: string, enabled: boolean) {
    const project = await this.db.query.projects.findFirst({ where: eq(projects.id, projectId) });
    if (!project) throw new ProjectNotFoundError();
    if (project.sourceType !== 'git' || !project.gitRepositoryUrl) throw new AutomationNotPossibleError('Only projects from a Git repository can update by themselves.');
    // Starts from the current commit, so switching it on does not deploy anything by itself.
    const commit = enabled ? await this.readHead(project) : null;
    await this.db.update(projects).set({ autoDeploy: enabled, autoDeployCommit: commit, autoDeployError: null, autoDeployCheckedAt: enabled ? new Date(this.now()) : null }).where(eq(projects.id, projectId));
  }

  private async readHead(project: typeof projects.$inferSelect) {
    const commit = await this.dependencies.runtime.readGitHead({
      repositoryUrl: project.gitRepositoryUrl!, branch: project.defaultBranch,
      accessToken: await this.dependencies.githubTokens.getInstallationForProject(project.githubInstallationId) ?? undefined
    });
    if (!commit) throw new AutomationNotPossibleError(`The branch ${project.defaultBranch} does not exist.`);
    return commit;
  }

  /** The computer asks for changes. Nothing on the internet has to be able to reach it. */
  async deployNewCommits() {
    for (const project of await this.db.select().from(projects).where(and(eq(projects.autoDeploy, true), eq(projects.sourceType, 'git')))) {
      let values: Partial<typeof projects.$inferInsert>;
      try {
        const commit = await this.readHead(project);
        values = { autoDeployError: null };
        if (commit !== project.autoDeployCommit) {
          const results = await this.dependencies.deploymentsService.deployAllServices({ projectId: project.id, correlationId: `auto-${commit.slice(0, 12)}` });
          // While another deployment runs, the commit stays unseen and is tried again next time.
          if (results.some((result) => result.status === 'created')) values.autoDeployCommit = commit;
        }
      } catch (error) {
        values = { autoDeployError: error instanceof DomainError ? error.message : 'The repository could not be checked.' };
      }
      await this.db.update(projects).set({ ...values, autoDeployCheckedAt: new Date(this.now()) }).where(eq(projects.id, project.id));
    }
  }
}
