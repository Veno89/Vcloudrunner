import { randomBytes, randomUUID } from 'node:crypto';

import { normalizeProjectServices, secretValuesOf } from '@vcloudrunner/shared-types';
import { z } from 'zod';

import { AssistantActionNotPossibleError, AssistantBusyError, AssistantTaskNotFoundError, AssistantUnavailableError, DomainError, ProjectNotFoundError } from '../../server/domain-errors.js';
import type { AutomationService } from '../automation/automation.service.js';
import type { BackupsService } from '../backups/backups.service.js';
import type { DeploymentsService } from '../deployments/deployments.service.js';
import type { EnvironmentService } from '../environment/environment.service.js';
import type { LogsService } from '../logs/logs.service.js';
import type { OverviewProject, OverviewServiceReader } from '../overview/overview.service.js';
import type { ProjectDatabasesService } from '../project-databases/project-databases.service.js';
import type { ProjectsService } from '../projects/projects.service.js';
import type { HostAgentService } from '../sources/host-agent.service.js';
import { ActionNotPossibleError, prepareAction, type ActionContext, type KnownProject, type PlatformCall, type PreparedAction } from './assistant-actions.js';
import { diffLines } from './assistant-diff.js';
import { buildPrompt, createPromptCleaner, describePlatform, projectHasProblem, type AssistantAction, type AssistantMessage, type ProjectDetails } from './assistant-prompt.js';

/** Longer than the folder helper lets Claude Code work, so its own explanation arrives first. */
const ANSWER_TIMEOUT_MS = 4 * 60_000;
const CODE_ANSWER_TIMEOUT_MS = 17 * 60_000;
/** Changing a few files takes a moment. The helper may be busy with a folder window before. */
const FILES_TIMEOUT_MS = 90_000;
const LOG_LINES = 100;
/** Without a chosen project, only projects with a problem are described in detail. */
const MAX_DETAILED_PROJECTS = 3;
const MAX_MESSAGES = 40;
const MAX_ANSWER = 20_000;
const MAX_ACTIONS = 12;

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
  /** What Claude changed in its copy of the project folder. The folder itself is unchanged. */
  files?: Array<{ path: string; before: string | null; after: string }>;
  /** What it wanted to change, but must not, such as files with passwords. */
  refusedFiles?: string[];
  code?: string;
  message?: string;
}

export interface AssistantQuestion {
  userId: string;
  question: string;
  projectId?: string;
  /** Lets Claude read a copy of the project folder, and suggest changes to it. */
  includeCode?: boolean;
  timeZone?: string;
}

interface AssistantDependencies {
  agent: Pick<HostAgentService, 'enqueue' | 'remove' | 'isConnected'>;
  overview: Pick<OverviewServiceReader, 'read'>;
  projectsService: Pick<ProjectsService, 'getProjectById' | 'listProjectDomains'>;
  environmentService: Pick<EnvironmentService, 'list'>;
  databasesService: Pick<ProjectDatabasesService, 'listProjectDatabases'>;
  logsService: Pick<LogsService, 'list'>;
  deploymentsService: Pick<DeploymentsService, 'readRuntimeLogs' | 'listDeployments'>;
  automation: Pick<AutomationService, 'list'>;
  backups: Pick<BackupsService, 'read'>;
  logger: { warn(details: Record<string, unknown>, message: string): void };
}

interface PendingAnswer {
  id: string;
  until: number;
  /** Null while it is being prepared. */
  prompt: string | null;
  context: ActionContext | null;
  /** The project whose code Claude may read. */
  codeOf: { name: string; folder: string } | null;
}

/** Changes to files are made by the folder helper, everything else by a request to the platform. */
type ActionWork = { kind: 'request'; prepared: PreparedAction } | { kind: 'files'; answerId: string };

const claudeOutputSchema = z.object({
  type: z.literal('result'),
  subtype: z.string().optional(),
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.object({
    answer: z.string(),
    codeChanges: z.string().nullish(),
    actions: z.array(z.unknown()).nullish()
  }).optional(),
  api_error_status: z.number().nullish()
});

const NO_ANSWER = { code: 'NO_ANSWER', message: 'Claude Code gave no answer. Try again.' };

export interface ClaudeAnswer {
  answer: string;
  codeChanges: string | null;
  actions: unknown[];
}

/** Turns the output of Claude Code into an answer, or into a problem that a person can act on. */
export function readClaudeOutput(output: string): ClaudeAnswer | { error: { code: string; message: string } } {
  let parsed: z.infer<typeof claudeOutputSchema>;
  try {
    parsed = claudeOutputSchema.parse(JSON.parse(output));
  } catch {
    return { error: NO_ANSWER };
  }

  if (parsed.subtype === 'error_max_turns') {
    return { error: { code: 'TOO_MANY_STEPS', message: 'Claude needed more steps than one question may take. Ask for a smaller part of it.' } };
  }
  const { structured_output: structured } = parsed;
  const text = (structured?.answer ?? parsed.result)?.trim() ?? '';
  if (!parsed.is_error) {
    return text ? { answer: text.slice(0, MAX_ANSWER), codeChanges: structured?.codeChanges ?? null, actions: structured?.actions ?? [] } : { error: NO_ANSWER };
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
 * is signed in with the owner's own plan. Claude can suggest steps, but it cannot do any of them:
 * a suggestion is turned into a card here, and only the click of the person runs it. For code, it
 * works in a copy of the project folder, and the folder helper keeps the difference until then.
 *
 * There is one conversation, because only the owner may use it. It lives in memory: it contains
 * parts of logs, and nobody expects to find it again later.
 */
export class AssistantService {
  private messages: AssistantMessage[] = [];
  private error: AssistantConversation['error'] = null;
  private pending: PendingAnswer | null = null;
  private readonly work = new Map<string, ActionWork>();
  /** Files that are being changed right now, by the id of the task for the folder helper. */
  private readonly fileTasks = new Map<string, { action: AssistantAction; undo: boolean; until: number }>();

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

  async ask(input: AssistantQuestion): Promise<AssistantConversation> {
    this.giveUpWhenLate();
    if (this.pending) {
      throw new AssistantBusyError();
    }
    if (!this.dependencies.agent.isConnected()) {
      throw new AssistantUnavailableError('The folder helper is not running. Start Vcloudrunner from its shortcut, then try again.');
    }

    // Reserved before anything is loaded, so two clicks cannot start two answers.
    const pending: PendingAnswer = { id: randomUUID(), until: this.now() + ANSWER_TIMEOUT_MS, prompt: null, context: null, codeOf: null };
    this.pending = pending;
    this.error = null;
    // A question that was never answered is asked again, or replaced by a better one.
    if (this.messages.at(-1)?.from === 'person') {
      this.messages = this.messages.slice(0, -1);
    }
    const history = this.messages;
    this.addMessage('person', input.question);

    try {
      const { prompt, context, code } = await this.preparePrompt(input, history);
      if (this.pending !== pending) {
        return this.read();
      }
      Object.assign(pending, { prompt, context, codeOf: code, until: this.now() + (code ? CODE_ANSWER_TIMEOUT_MS : ANSWER_TIMEOUT_MS) });
      this.dependencies.agent.enqueue({ id: pending.id, kind: 'ask-assistant', folderId: code?.folderId ?? null });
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
    for (const taskId of this.fileTasks.keys()) {
      this.dependencies.agent.remove(taskId);
    }
    this.pending = null;
    this.error = null;
    this.messages = [];
    this.work.clear();
    this.fileTasks.clear();
  }

  /** The person confirmed a step. Steps run one after the other, because later ones often need earlier ones. */
  async runAction(id: string, call: PlatformCall, entered = ''): Promise<AssistantConversation> {
    const { action, work } = this.requireAction(id, 'suggested', 'failed');
    if (action.input && entered === '') {
      throw new AssistantActionNotPossibleError('Enter the value first.');
    }
    if (work.kind === 'files') {
      return this.changeFiles(action, work.answerId, false);
    }

    action.status = 'running';
    action.result = null;
    try {
      action.result = await work.prepared.run(call, entered);
      action.status = 'done';
    } catch (error) {
      action.status = 'failed';
      action.result = error instanceof ActionNotPossibleError || error instanceof DomainError ? error.message : 'Something unexpected happened. Try again.';
      this.dependencies.logger.warn({ error }, 'a step of the assistant failed');
    }
    return this.read();
  }

  dismissAction(id: string): AssistantConversation {
    this.requireAction(id, 'suggested', 'failed').action.status = 'dismissed';
    return this.read();
  }

  undoAction(id: string): AssistantConversation {
    const { action, work } = this.requireAction(id, 'done');
    if (work.kind !== 'files' || !action.canUndo) {
      throw new AssistantActionNotPossibleError('This step cannot be undone here.');
    }
    return this.changeFiles(action, work.answerId, true);
  }

  private requireAction(id: string, ...statuses: Array<AssistantAction['status']>) {
    this.giveUpWhenLate();
    const actions = this.messages.flatMap((message) => message.actions);
    const action = actions.find((item) => item.id === id);
    const work = this.work.get(id);
    if (!action || !work || !statuses.includes(action.status)) {
      throw new AssistantActionNotPossibleError();
    }
    if (actions.some((item) => item.status === 'running')) {
      throw new AssistantActionNotPossibleError('Another step is still running. Wait until it is done.');
    }
    return { action, work };
  }

  private changeFiles(action: AssistantAction, answerId: string, undo: boolean) {
    if (!this.dependencies.agent.isConnected()) {
      throw new AssistantUnavailableError('The folder helper is not running. Start Vcloudrunner from its shortcut, then try again.');
    }
    const id = randomUUID();
    this.fileTasks.set(id, { action, undo, until: this.now() + FILES_TIMEOUT_MS });
    action.status = 'running';
    action.result = null;
    this.dependencies.agent.enqueue({ id, kind: undo ? 'undo-changes' : 'apply-changes', folderId: null, fields: { change: answerId } });
    return this.read();
  }

  /** The folder helper changed the files, or explains why it did not. */
  helperChangedFiles(taskId: string, result: Pick<AssistantHelperResult, 'status' | 'message'>) {
    const task = this.fileTasks.get(taskId);
    if (!task) {
      return;
    }
    this.fileTasks.delete(taskId);
    const { action, undo } = task;
    const worked = result.status === 'done';
    // After undoing, the same change can be made again. When undoing fails, the change is still there.
    action.status = worked ? (undo ? 'suggested' : 'done') : (undo ? 'done' : 'failed');
    action.canUndo = worked ? !undo : undo;
    action.result = worked
      ? undo ? 'The files are as they were before.' : 'The files in your project folder were changed. They are used from the next update on.'
      : result.message ?? 'The files could not be changed.';
  }

  /** Asked by the folder helper while Claude works, so a question that was stopped costs nothing more. */
  isWanted(taskId: string): boolean {
    this.giveUpWhenLate();
    return this.pending?.id === taskId;
  }

  helperReads(taskId: string): string {
    if (this.pending?.id !== taskId || this.pending.prompt === null) {
      throw new AssistantTaskNotFoundError();
    }
    return this.pending.prompt;
  }

  helperFinished(taskId: string, result: AssistantHelperResult) {
    // The conversation may have been cleared in the meantime.
    const { pending } = this;
    if (!pending || pending.id !== taskId) {
      return;
    }
    this.pending = null;

    if (result.status === 'failed') {
      this.error = { code: result.code ?? 'CLAUDE_FAILED', message: result.message ?? NO_ANSWER.message };
      return;
    }
    const outcome = readClaudeOutput(result.output ?? '');
    if ('answer' in outcome) {
      this.addMessage('assistant', outcome.answer, [
        // First, because updating the project only makes sense afterwards.
        ...(result.files?.length && pending.codeOf ? [this.suggestFiles(taskId, pending.codeOf, result, outcome.codeChanges)] : []),
        ...outcome.actions.slice(0, MAX_ACTIONS).map((suggestion) => this.suggest(suggestion, pending.context!))
      ]);
      return;
    }
    this.error = outcome.error;
    this.dependencies.logger.warn({ code: outcome.error.code }, 'the assistant could not answer');
  }

  private suggest(suggestion: unknown, context: ActionContext): AssistantAction {
    const reason = z.object({ reason: z.string() }).safeParse(suggestion).data?.reason.trim().slice(0, 500) || null;
    const base = { id: randomUUID(), reason, files: null, result: null, canUndo: false };
    try {
      const prepared = prepareAction(suggestion, context);
      this.work.set(base.id, { kind: 'request', prepared });
      return { ...base, title: prepared.title, details: prepared.details, warning: prepared.warning, confirmation: prepared.confirmation, input: prepared.input, status: 'suggested' };
    } catch (error) {
      if (!(error instanceof ActionNotPossibleError)) throw error;
      // Shown anyway: the answer may refer to it. Without work, it cannot be confirmed.
      return { ...base, title: 'A suggested step is not possible', details: [], warning: null, confirmation: null, input: null, status: 'dismissed', result: error.message };
    }
  }

  private suggestFiles(answerId: string, project: { name: string; folder: string }, { files = [], refusedFiles = [] }: AssistantHelperResult, reason: string | null): AssistantAction {
    const id = randomUUID();
    this.work.set(id, { kind: 'files', answerId });
    return {
      id, title: `Change ${files.length === 1 ? 'one file' : `${files.length} files`} of ${project.name}`, reason: reason?.trim().slice(0, 1_000) || null,
      details: [`In your project folder: ${project.folder}`],
      warning: refusedFiles.length > 0 ? `Claude also wanted to change files that it may not change: ${refusedFiles.join(', ')}. Without them, this may not work.` : null, confirmation: null, input: null,
      files: files.map(({ path, before, after }) => ({ path, isNew: before === null, lines: diffLines(before ?? '', after) })),
      status: 'suggested', result: null, canUndo: false
    };
  }

  private giveUpWhenLate() {
    for (const [taskId, { undo, until }] of this.fileTasks) {
      if (this.now() > until) {
        this.dependencies.agent.remove(taskId);
        this.helperChangedFiles(taskId, { status: 'failed', message: `The folder helper did not answer, so it is not certain whether the files were ${undo ? 'changed back' : 'changed'}. Look at the project folder before you try again.` });
      }
    }
    if (this.pending && this.now() > this.pending.until) {
      this.dependencies.agent.remove(this.pending.id);
      this.pending = null;
      this.error = { code: 'TIMED_OUT', message: 'No answer arrived in time. If this happens again, restart Vcloudrunner from the Start menu.' };
    }
  }

  private addMessage(from: AssistantMessage['from'], text: string, actions: AssistantAction[] = []) {
    this.messages = [...this.messages, { id: randomUUID(), from, text, at: new Date(this.now()).toISOString(), actions }].slice(-MAX_MESSAGES);
  }

  private async preparePrompt(input: AssistantQuestion, history: AssistantMessage[]) {
    const [overview, { backups, settings }] = await Promise.all([this.dependencies.overview.read(input.userId), this.dependencies.backups.read()]);
    const chosen = input.projectId ? overview.projects.find((project) => project.id === input.projectId) : undefined;
    if (input.projectId && !chosen) {
      throw new ProjectNotFoundError();
    }

    // A project that is mentioned by name matters as much as one with a problem.
    const mentioned = (project: OverviewProject) => input.question.toLowerCase().includes(project.name.toLowerCase());
    const detailed = chosen ? [chosen]
      : [...overview.projects.filter(mentioned), ...overview.projects.filter((project) => !mentioned(project) && projectHasProblem(project))].slice(0, MAX_DETAILED_PROJECTS);
    // Every project counts: a log of one may contain the password of another.
    const known = await this.loadProjects(overview.projects);
    const details = await Promise.all(detailed.map((project) => this.loadDetails(project, known.get(project.id)!)));
    const context: ActionContext = {
      projects: [...known.values()].map((project) => project.known),
      backups: backups.filter((backup) => backup.status === 'ready').map((backup) => ({ id: backup.id, madeAt: backup.madeAt, projects: backup.contents })),
      backupPlan: {
        automatic: settings.automatic, frequency: settings.frequency, weekday: settings.weekday, time: settings.time, timeZone: settings.timeZone, keep: settings.keep, projectIds: settings.projectIds
      },
      timeZone: input.timeZone ?? 'UTC'
    };
    const folderId = chosen && input.includeCode ? known.get(chosen.id)!.folderId : null;

    const clean = createPromptCleaner([...known.values()].flatMap((project) => project.secrets));
    return {
      context,
      code: chosen && folderId ? { name: chosen.name, folder: chosen.sourceLabel, folderId } : null,
      // Cleaned as a whole and last, so no part can be forgotten. That includes the question.
      prompt: clean(buildPrompt({
        state: describePlatform(overview, details, context, new Date(this.now())),
        history,
        question: input.question,
        about: chosen?.name ?? null,
        boundary: randomBytes(6).toString('hex')
      }))
    };
  }

  private async loadProjects(projects: OverviewProject[]) {
    try {
      return new Map(await Promise.all(projects.map(async (project) => {
        const { environmentService, databasesService, projectsService, automation, deploymentsService } = this.dependencies;
        const [settings, databases, row, domains, schedules, versions] = await Promise.all([
          environmentService.list(project.id),
          databasesService.listProjectDatabases(project.id),
          projectsService.getProjectById(project.id),
          projectsService.listProjectDomains(project.id),
          automation.list(project.id),
          deploymentsService.listDeployments(project.id)
        ]);
        const secrets = [
          ...secretValuesOf(Object.fromEntries(settings.map((setting) => [setting.key, setting.value]))),
          ...databases.flatMap((database) => [database.password, encodeURIComponent(database.password)])
        ];
        const known: KnownProject = {
          id: project.id, name: project.name, slug: project.slug, sourceType: project.sourceType, sourceFolderKnown: project.sourceFolderKnown, visibility: project.visibility,
          services: normalizeProjectServices(row?.services),
          settingNames: settings.map((setting) => setting.key),
          databases: databases.map(({ id, name }) => ({ id, name })),
          domains: domains.map(({ id, host }) => ({ id, host })),
          schedules,
          versions: versions.map(({ id, serviceName, status, createdAt, imageTag }) => ({ id, serviceName, status, createdAt, hasImage: imageTag !== null }))
        };
        return [project.id, { secrets, known, databases, folderId: project.sourceType === 'folder' ? row?.sourceFolderId ?? null : null }] as const;
      })));
    } catch (error) {
      this.dependencies.logger.warn({ error }, 'the projects could not be loaded for the assistant');
      throw new AssistantUnavailableError('The secrets of your projects could not be read, so they cannot be removed from the logs. Nothing was sent. Try again.');
    }
  }

  private async loadDetails(project: OverviewProject, { known, databases }: { known: KnownProject; databases: ProjectDetails['databases'] }): Promise<ProjectDetails> {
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
    return { projectId: project.id, known, databases, deploymentLogs, runtimeLogs };
  }
}
