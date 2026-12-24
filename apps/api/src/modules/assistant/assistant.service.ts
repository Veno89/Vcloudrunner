import { randomBytes, randomUUID } from 'node:crypto';

import { normalizeProjectServices, secretValuesOf } from '@vcloudrunner/shared-types';
import { z } from 'zod';

import { AssistantBusyError, AssistantTaskNotFoundError, AssistantUnavailableError, ProjectNotFoundError } from '../../server/domain-errors.js';
import type { DeploymentsService } from '../deployments/deployments.service.js';
import type { EnvironmentService } from '../environment/environment.service.js';
import type { LogsService } from '../logs/logs.service.js';
import type { OverviewProject, OverviewServiceReader } from '../overview/overview.service.js';
import type { ProjectDatabasesService } from '../project-databases/project-databases.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { HostAgentService } from '../sources/host-agent.service.js';
import { buildPrompt, createPromptCleaner, describePlatform, projectHasProblem, type AssistantMessage, type ProjectDetails } from './assistant-prompt.js';

/** Longer than the folder helper lets Claude Code work, so its own explanation arrives first. */
const ANSWER_TIMEOUT_MS = 4 * 60_000;
const LOG_LINES = 100;
/** Without a chosen project, only projects with a problem are described in detail. */
const MAX_DETAILED_PROJECTS = 3;
const MAX_MESSAGES = 40;
const MAX_ANSWER = 20_000;

export interface AssistantConversation {
  helperConnected: boolean;
  answering: boolean;
  messages: AssistantMessage[];
  error: { code: string; message: string } | null;
}

export interface AssistantHelperResult {
  status: 'done' | 'failed';
  /** What Claude Code printed: one JSON object. */
  output?: string;
  code?: string;
  message?: string;
}

interface AssistantDependencies {
  agent: Pick<HostAgentService, 'enqueue' | 'remove' | 'isConnected'>;
  overview: Pick<OverviewServiceReader, 'read'>;
  projectsService: Pick<ProjectsService, 'getProjectById'>;
  environmentService: Pick<EnvironmentService, 'list'>;
  databasesService: Pick<ProjectDatabasesService, 'listProjectDatabases'>;
  logsService: Pick<LogsService, 'list'>;
  deploymentsService: Pick<DeploymentsService, 'readRuntimeLogs'>;
  logger: { warn(details: Record<string, unknown>, message: string): void };
}

interface PendingAnswer {
  id: string;
  since: number;
  /** Null while it is being prepared. */
  prompt: string | null;
}

const claudeOutputSchema = z.object({
  type: z.literal('result'),
  is_error: z.boolean(),
  result: z.string().optional(),
  api_error_status: z.number().nullish()
});

const NO_ANSWER = { code: 'NO_ANSWER', message: 'Claude Code gave no answer. Try again.' };

/** Turns the output of Claude Code into an answer, or into a problem that a person can act on. */
export function readClaudeOutput(output: string): { answer: string } | { error: { code: string; message: string } } {
  let parsed: z.infer<typeof claudeOutputSchema>;
  try {
    parsed = claudeOutputSchema.parse(JSON.parse(output));
  } catch {
    return { error: NO_ANSWER };
  }

  const text = parsed.result?.trim() ?? '';
  if (!parsed.is_error) {
    return text ? { answer: text.slice(0, MAX_ANSWER) } : { error: NO_ANSWER };
  }
  if (parsed.api_error_status === 429 || /\b(usage|session|weekly|5-hour|hour|rate|opus|sonnet) limit\b/i.test(text)) {
    return { error: { code: 'PLAN_LIMIT', message: `Your Claude plan has reached its limit for now. Claude says: ${text.slice(0, 300)}` } };
  }
  if (parsed.api_error_status === 401 || /authenticat|\blog(ged)? ?in\b|\bsign(ed)? ?in\b/i.test(text)) {
    return { error: { code: 'NOT_SIGNED_IN', message: 'Claude Code is not signed in on this computer.' } };
  }
  return { error: { code: 'CLAUDE_FAILED', message: text ? `Claude Code reports: ${text.slice(0, 300)}` : NO_ANSWER.message } };
}

/**
 * Answers questions about this installation with Claude Code, which runs on the computer itself and
 * is signed in with the owner's own plan. This service only prepares text. Claude gets no tools, so
 * an answer can be wrong, but it cannot change or read anything.
 *
 * There is one conversation, because only the owner may use it. It lives in memory: it contains
 * parts of logs, and nobody expects to find it again later.
 */
export class AssistantService {
  private messages: AssistantMessage[] = [];
  private error: AssistantConversation['error'] = null;
  private pending: PendingAnswer | null = null;

  constructor(private readonly dependencies: AssistantDependencies, private readonly now: () => number = Date.now) {}

  read(): AssistantConversation {
    this.giveUpWhenLate();
    return {
      helperConnected: this.dependencies.agent.isConnected(),
      answering: this.pending !== null,
      messages: this.messages,
      error: this.error
    };
  }

  async ask(input: { userId: string; question: string; projectId?: string }): Promise<AssistantConversation> {
    this.giveUpWhenLate();
    if (this.pending) {
      throw new AssistantBusyError();
    }
    if (!this.dependencies.agent.isConnected()) {
      throw new AssistantUnavailableError('The folder helper is not running. Start Vcloudrunner from its shortcut, then try again.');
    }

    // Reserved before anything is loaded, so two clicks cannot start two answers.
    const pending: PendingAnswer = { id: randomUUID(), since: this.now(), prompt: null };
    this.pending = pending;
    this.error = null;
    // A question that was never answered is asked again, or replaced by a better one.
    if (this.messages.at(-1)?.from === 'person') {
      this.messages = this.messages.slice(0, -1);
    }
    const history = this.messages;
    this.addMessage('person', input.question);

    try {
      const prompt = await this.preparePrompt(input, history);
      if (this.pending !== pending) {
        return this.read();
      }
      pending.prompt = prompt;
      this.dependencies.agent.enqueue({ id: pending.id, kind: 'ask-assistant', folderId: null });
    } catch (error) {
      if (this.pending === pending) {
        this.pending = null;
        this.messages = history;
      }
      throw error;
    }
    return this.read();
  }

  clear() {
    if (this.pending) {
      this.dependencies.agent.remove(this.pending.id);
    }
    this.pending = null;
    this.error = null;
    this.messages = [];
  }

  helperReads(taskId: string): string {
    if (this.pending?.id !== taskId || this.pending.prompt === null) {
      throw new AssistantTaskNotFoundError();
    }
    return this.pending.prompt;
  }

  helperFinished(taskId: string, result: AssistantHelperResult) {
    // The conversation may have been cleared in the meantime.
    if (this.pending?.id !== taskId) {
      return;
    }
    this.pending = null;

    if (result.status === 'failed') {
      this.error = { code: result.code ?? 'CLAUDE_FAILED', message: result.message ?? NO_ANSWER.message };
      return;
    }
    const outcome = readClaudeOutput(result.output ?? '');
    if ('answer' in outcome) {
      this.addMessage('assistant', outcome.answer);
      return;
    }
    this.error = outcome.error;
    this.dependencies.logger.warn({ code: outcome.error.code }, 'the assistant could not answer');
  }

  private giveUpWhenLate() {
    if (this.pending && this.now() - this.pending.since > ANSWER_TIMEOUT_MS) {
      this.dependencies.agent.remove(this.pending.id);
      this.pending = null;
      this.error = { code: 'TIMED_OUT', message: 'No answer arrived in time. If this happens again, restart Vcloudrunner from the Start menu.' };
    }
  }

  private addMessage(from: AssistantMessage['from'], text: string) {
    this.messages = [...this.messages, { id: randomUUID(), from, text, at: new Date(this.now()).toISOString() }].slice(-MAX_MESSAGES);
  }

  private async preparePrompt(input: { userId: string; question: string; projectId?: string }, history: AssistantMessage[]) {
    const overview = await this.dependencies.overview.read(input.userId);
    const chosen = input.projectId ? overview.projects.find((project) => project.id === input.projectId) : undefined;
    if (input.projectId && !chosen) {
      throw new ProjectNotFoundError();
    }

    const detailed = chosen ? [chosen] : overview.projects.filter(projectHasProblem).slice(0, MAX_DETAILED_PROJECTS);
    // Every project counts: a log of one may contain the password of another.
    const known = await this.loadSecrets(overview.projects);
    const details = await Promise.all(detailed.map((project) => this.loadDetails(project, known.get(project.id)!)));

    const clean = createPromptCleaner([...known.values()].flatMap((project) => project.secrets));
    // Cleaned as a whole and last, so no part can be forgotten. That includes the question.
    return clean(buildPrompt({
      state: describePlatform(overview, details, new Date(this.now())),
      history,
      question: input.question,
      about: chosen?.name ?? null,
      boundary: randomBytes(6).toString('hex')
    }));
  }

  private async loadSecrets(projects: OverviewProject[]) {
    try {
      return new Map(await Promise.all(projects.map(async (project) => {
        const [settings, databases] = await Promise.all([
          this.dependencies.environmentService.list(project.id),
          this.dependencies.databasesService.listProjectDatabases(project.id)
        ]);
        const secrets = [
          ...secretValuesOf(Object.fromEntries(settings.map((setting) => [setting.key, setting.value]))),
          ...databases.flatMap((database) => [database.password, encodeURIComponent(database.password)])
        ];
        return [project.id, { secrets, settingNames: settings.map((setting) => setting.key), databases }] as const;
      })));
    } catch (error) {
      this.dependencies.logger.warn({ error }, 'the secrets of the projects could not be loaded for the assistant');
      throw new AssistantUnavailableError('The secrets of your projects could not be read, so they cannot be removed from the logs. Nothing was sent. Try again.');
    }
  }

  private async loadDetails(
    project: OverviewProject,
    known: { settingNames: string[]; databases: ProjectDetails['databases'] }
  ): Promise<ProjectDetails> {
    const row = await this.dependencies.projectsService.getProjectById(project.id);
    const [deploymentLogs, runtimeLogs] = await Promise.all([
      Promise.all(project.services.filter((service) => service.latest).map(async (service) => ({
        serviceName: service.name,
        lines: (await this.dependencies.logsService.list(project.id, service.latest!.id, undefined, LOG_LINES, true)).map((line) => line.message)
      }))),
      Promise.all(project.services.filter((service) => service.current).map(async (service) => ({
        serviceName: service.name,
        // Docker may be the very thing that does not work.
        lines: await this.dependencies.deploymentsService.readRuntimeLogs({ projectId: project.id, serviceName: service.name, tail: LOG_LINES })
          .then((log) => log.lines.map((line) => `${line.timestamp.slice(0, 19)} ${line.message}`), () => null)
      })))
    ]);
    return { projectId: project.id, services: normalizeProjectServices(row?.services), settingNames: known.settingNames, databases: known.databases, deploymentLogs, runtimeLogs };
  }
}
