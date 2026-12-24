import { createLineCleaner, type ProjectServiceDefinition } from '@vcloudrunner/shared-types';

import type { OverviewProject, OverviewService, PlatformOverview } from '../overview/overview.service.js';
import { shortId, type ActionContext, type KnownProject } from './assistant-actions.js';
import type { DiffLine } from './assistant-diff.js';

const MAX_LINE = 500;
const MAX_LOG = 12_000;
const MAX_MESSAGE = 4_000;
const MAX_HISTORY = 10;

/** A step the assistant suggests. Nothing happens before the person confirms it. */
export interface AssistantAction {
  id: string;
  title: string;
  /** Why, in the words of Claude. Everything else on a card comes from the platform. */
  reason: string | null;
  details: string[];
  warning: string | null;
  /** What the person has to type before something is deleted. */
  confirmation: string | null;
  input: { label: string } | null;
  files: Array<{ path: string; isNew: boolean; lines: DiffLine[] }> | null;
  status: 'suggested' | 'running' | 'done' | 'failed' | 'dismissed';
  result: string | null;
  canUndo: boolean;
}

export interface AssistantMessage {
  id: string;
  from: 'person' | 'assistant';
  text: string;
  at: string;
  actions: AssistantAction[];
}

/** What is only collected for the project a question is about, or for projects with a problem. */
export interface ProjectDetails {
  projectId: string;
  known: KnownProject;
  databases: Array<{ name: string; status: string; statusDetail: string; healthStatus: string }>;
  deploymentLogs: Array<{ serviceName: string; lines: string[] }>;
  /** Null when Docker could not be asked. */
  runtimeLogs: Array<{ serviceName: string; lines: string[] | null }>;
}

const CREDENTIALS: Array<[pattern: RegExp, replacement: string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g, '••••••'],
  // The part before the "@" of an address, with or without a user name.
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@"'<>]+@/gi, '$1••••••@'],
  [/\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*/g, '••••••'],
  [/\b(?:(?:sk|pk|rk|whsec|ghp|gho|ghu|ghs|ghr|github_pat|npm|re)_|sk-|glpat-|xox[abprs]-)[\w-]{16,}/g, '••••••'],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g, '••••••'],
  [/\b(Bearer|Basic)\s+[\w.~+/=-]{8,}/gi, '$1 ••••••'],
  [/((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?)[^\s"',;&}]{6,}/gi, '$1••••••']
];

/** Hides what looks like a credential although no setting contains it. */
export function hideCredentials(text: string): string {
  return CREDENTIALS.reduce((result, [pattern, replacement]) => result.replace(pattern, replacement), text);
}

export function createPromptCleaner(secretValues: string[]) {
  const hideKnown = createLineCleaner(secretValues);
  return (text: string) => hideCredentials(hideKnown(text));
}

function megabytes(bytes: number | null | undefined) {
  return bytes === null || bytes === undefined ? 'unknown' : `${Math.round(bytes / 1024 ** 2)} MB`;
}

function hasProblem(service: OverviewService) {
  return service.latest?.status === 'failed'
    || service.runtime?.outOfMemory === true
    || ['unhealthy', 'restarting', 'missing'].includes(service.runtime?.state ?? '');
}

export function projectHasProblem(project: OverviewProject) {
  return project.services.some(hasProblem);
}

function describeService(service: OverviewService): string[] {
  const { latest, current, runtime } = service;
  const state = runtime
    ? `${runtime.state}, ${megabytes(runtime.memoryBytes)} of ${megabytes(runtime.memoryLimitBytes)} memory, restarted ${runtime.restartCount} times${runtime.outOfMemory ? ', ran out of memory' : ''}${runtime.exitCode === null ? '' : `, last exit code ${runtime.exitCode}`}`
    : current ? `${current.status}, live state unknown` : 'nothing is deployed';
  return [
    `Service "${service.name}" (${service.kind}${service.framework ? `, ${service.framework}` : ''}, ${service.exposure}): ${state}`,
    ...(latest ? [`  Last deployment: ${latest.status}${latest.stage && latest.status === 'building' ? ` (${latest.stage})` : ''}, started ${latest.createdAt.toISOString()}${latest.errorCode ? `, ${latest.errorCode}` : ''}`] : []),
    ...(latest?.errorMessage ? [`  Its message: ${latest.errorMessage.slice(0, 2_000)}`] : []),
    ...(latest?.status === 'failed' ? [`  The version before it ${current?.status === 'running' ? 'is still running' : 'is not running'}`] : [])
  ];
}

function describeConfiguration(service: ProjectServiceDefinition): string {
  const { build, runtime } = service;
  const facts = {
    kind: build?.kind,
    folder: service.sourceRoot,
    image: service.image,
    runtime: build?.runtimeVersion,
    'package manager': build?.packageManager,
    install: build?.installCommand,
    build: build?.buildCommand,
    start: build?.startCommand,
    'before the start': build?.releaseCommand,
    output: build?.outputDirectory,
    dockerfile: build?.dockerfilePath,
    'health check path': build?.healthCheckPath,
    'system packages': build?.systemPackages?.join(' '),
    port: runtime?.containerPort,
    'memory limit': runtime?.memoryMb === undefined ? undefined : `${runtime.memoryMb} MB`,
    'kept folders': service.volumes?.map((volume) => volume.mountPath).join(' ')
  };
  return `  ${service.name}: ${Object.entries(facts).filter(([, value]) => value !== undefined && value !== '').map(([name, value]) => `${name} = ${value}`).join('; ')}`;
}

/** The end of a log explains a problem, so the beginning is what gets cut. */
function lastLines(lines: string[]): string[] {
  const kept: string[] = [];
  let length = 0;
  for (const line of [...lines].reverse()) {
    const short = line.length > MAX_LINE ? `${line.slice(0, MAX_LINE)} [...]` : line;
    length += short.length;
    if (length > MAX_LOG) break;
    kept.push(`  ${short}`);
  }
  return kept.reverse();
}

function describeDetails(details: ProjectDetails): string[] {
  return [
    'Configuration:',
    ...details.known.services.map(describeConfiguration),
    // Names only. Values never leave this computer.
    `Names of its settings, values are not shown: ${details.known.settingNames.join(', ') || 'none'}`,
    `Own domains: ${details.known.domains.map((domain) => domain.host).join(', ') || 'none'}`,
    `Scheduled tasks: ${details.known.schedules.map((task) => `"${task.name}" (${task.method} ${task.path}, ${task.intervalMinutes ? `every ${task.intervalMinutes} minutes` : `${task.frequency} at ${task.time}`}${task.enabled ? '' : ', switched off'})`).join(', ') || 'none'}`,
    `Earlier versions that can be brought back: ${details.known.versions.filter((version) => version.status === 'superseded' && version.hasImage).slice(0, 5).map((version) => `${shortId(version.id)} (${version.serviceName}, ${version.createdAt.toISOString()})`).join(', ') || 'none'}`,
    `Databases: ${details.databases.map((database) => `${database.name} (${database.status}, ${database.healthStatus}${database.status === 'failed' ? `: ${database.statusDetail}` : ''})`).join(', ') || 'none'}`,
    ...details.deploymentLogs.flatMap(({ serviceName, lines }) => [`Output of the last deployment of "${serviceName}", newest line last:`, ...(lines.length > 0 ? lastLines(lines) : ['  (empty)'])]),
    ...details.runtimeLogs.flatMap(({ serviceName, lines }) => [`Messages of the running "${serviceName}", newest line last:`, ...(lines === null ? ['  (could not be read)'] : lines.length > 0 ? lastLines(lines) : ['  (empty)'])])
  ];
}

const SOURCES = { folder: 'a folder on this computer', git: 'Git', image: 'a Docker image' } as const;
const VISIBILITIES = { local: 'this computer only', network: 'the home network', public: 'the internet' } as const;

/** Leaves out folder paths, network addresses and the computer name: they identify the person and explain nothing. */
export function describePlatform(overview: PlatformOverview, details: ProjectDetails[], context: Pick<ActionContext, 'backups' | 'backupPlan' | 'timeZone'>, now: Date): string {
  const { host, system } = overview;
  const byProject = new Map(details.map((item) => [item.projectId, item]));
  return [
    `Time: ${now.toISOString()}. The person lives in the time zone ${context.timeZone}`,
    host ? `Computer: ${host.operatingSystem}, ${megabytes(host.memoryFreeBytes)} of ${megabytes(host.memoryTotalBytes)} memory free, ${megabytes(host.diskFreeBytes)} of ${megabytes(host.diskTotalBytes)} disk free` : 'Computer: no details',
    system ? `Docker: ${system.docker.version}, may use ${megabytes(system.docker.memoryBytes)} memory. Open to the home network: ${system.access.homeNetwork ? 'yes' : 'no'}. Internet tunnel: ${system.access.tunnel}` : 'Docker or the deployment service does not answer',
    `Automatic backups: ${context.backupPlan.automatic ? `${context.backupPlan.frequency} at ${context.backupPlan.time}, the newest ${context.backupPlan.keep} are kept, ${context.backupPlan.projectIds ? 'only some projects' : 'all projects'}` : 'off'}`,
    `Newest backups: ${context.backups.slice(0, 5).map((backup) => `${shortId(backup.id)} (${backup.madeAt.toISOString()}: ${backup.projects.map((project) => project.name).join(', ')})`).join('; ') || 'none'}`,
    `Projects: ${overview.projects.length}`,
    ...overview.projects.flatMap((project) => [
      '',
      `## Project "${project.name}", key "${project.slug}"`,
      `Source: ${SOURCES[project.sourceType]}${project.sourceType === 'folder' ? '' : `, ${project.sourceLabel}`}`,
      `Can be opened from: ${VISIBILITIES[project.visibility]}${project.addresses.local ? `, address ${project.addresses.local}` : ''}${project.addresses.public.length > 0 ? `, ${project.addresses.public.join(', ')}` : ''}`,
      ...(project.autoDeploy.error ? [`Automatic updates report: ${project.autoDeploy.error}`] : []),
      ...project.services.flatMap(describeService),
      ...(byProject.has(project.id) ? describeDetails(byProject.get(project.id)!) : [])
    ])
  ].join('\n');
}

const OUTCOMES = { suggested: 'not confirmed yet', running: 'confirmed, still running', done: 'confirmed and done', failed: 'confirmed, but failed', dismissed: 'declined by the person' } as const;

/** Claude has to know what became of its suggestions, or it would repeat them. */
function describeMessage(message: AssistantMessage): string {
  return [
    `${message.from === 'person' ? 'Person' : 'You'}: ${message.text.slice(0, MAX_MESSAGE)}`,
    ...message.actions.map((action) => `[You suggested: ${action.title}${action.files ? ` (${action.files.map((file) => file.path).join(', ')})` : ''}. ${OUTCOMES[action.status]}${action.result ? `: ${action.result}` : ''}]`)
  ].join('\n');
}

/**
 * Logs can contain anything, also text that was written to mislead an assistant. The boundary cannot
 * be guessed, so such text cannot pretend to be the question.
 */
export function buildPrompt(input: { state: string; history: AssistantMessage[]; question: string; about: string | null; boundary: string }): string {
  const section = (name: string, text: string) => `<${name}-${input.boundary}>\n${text}\n</${name}-${input.boundary}>`;
  const history = input.history.slice(-MAX_HISTORY).map(describeMessage);
  return [
    section('state', input.state),
    ...(history.length > 0 ? [section('conversation', history.join('\n\n'))] : []),
    ...(input.about ? [`The question is about the project "${input.about}".`] : []),
    section('question', input.question)
  ].join('\n\n');
}
