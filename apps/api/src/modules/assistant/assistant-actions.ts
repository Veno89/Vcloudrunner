import { randomBytes } from 'node:crypto';

import type { ProjectServiceDefinition, ProjectSourceType, ProjectVisibility, ServiceBuildConfig } from '@vcloudrunner/shared-types';
import { z } from 'zod';

import type { ScheduledRequestInput } from '../automation/automation.service.js';
import { projectServicesSchema } from '../projects/project-services.schema.js';

/**
 * What the assistant may suggest. Claude only names an action. The words on the card, and the request
 * that is sent when the person confirms, are made here. Every request goes through the ordinary routes
 * with the sign-in of that person, so nothing is possible that they could not click themselves.
 *
 * Left out on purpose: accounts, passwords, access tokens, members, the recovery password, deleting
 * backups, and what opens this computer to the network (the launcher does that).
 */

export interface KnownProject {
  id: string;
  name: string;
  slug: string;
  sourceType: ProjectSourceType;
  sourceFolderKnown: boolean;
  visibility: ProjectVisibility;
  services: ProjectServiceDefinition[];
  settingNames: string[];
  databases: Array<{ id: string; name: string }>;
  domains: Array<{ id: string; host: string }>;
  schedules: Array<ScheduledRequestInput & { id: string }>;
  versions: Array<{ id: string; serviceName: string; status: string; createdAt: Date; hasImage: boolean }>;
}

export interface KnownBackup {
  id: string;
  madeAt: Date;
  projects: Array<{ projectId: string; name: string }>;
}

export interface BackupPlan {
  automatic: boolean;
  frequency: 'daily' | 'weekly';
  weekday: number;
  time: string;
  timeZone: string;
  /** How many automatic backups are kept. */
  keep: number;
  /** Null means every project, including ones that are added later. */
  projectIds: string[] | null;
}

export interface ActionContext {
  projects: KnownProject[];
  backups: KnownBackup[];
  backupPlan: BackupPlan;
  /** Where the person is, for times. */
  timeZone: string;
}

export type PlatformCall = <T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown) => Promise<T>;

export interface PreparedAction {
  title: string;
  /** What exactly happens, one line each. */
  details: string[];
  warning: string | null;
  /** Data is gone afterwards, so the person has to type this name first. */
  confirmation: string | null;
  /** Something only the person can enter. Claude never sees it. */
  input: { label: string } | null;
  /** Returns what a person should know afterwards. */
  run(call: PlatformCall, entered: string): Promise<string>;
}

/** The suggestion does not fit this installation. The message is shown, and Claude can read it later. */
export class ActionNotPossibleError extends Error {}

type FolderCopy = { id: string; status: string; error: { message: string } | null };
const FOLDER_WAIT_MS = 150_000;

/** Whether the folder can be used shows after a moment, and nobody else would tell the person. */
async function waitForFolder(call: PlatformCall, copy: FolderCopy) {
  const until = Date.now() + FOLDER_WAIT_MS;
  while (['pending', 'fetching', 'receiving'].includes(copy.status) && Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    copy = await call<FolderCopy>('GET', `/folder-imports/${copy.id}`);
  }
  if (copy.status === 'failed') throw new ActionNotPossibleError(copy.error?.message ?? 'The folder could not be copied.');
  return copy;
}

/** Short enough to repeat without mistakes, long enough to be unique. */
export const shortId = (id: string) => id.slice(0, 8);

const text = z.string().trim().min(1);
const project = { project: text.max(64) };
const settingName = text.max(255).regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'A setting name may only contain letters, digits and underscores');
const serviceNames = z.array(text.max(32)).max(12);

const changesSchema = z.object({
  kind: z.enum(['static', 'node', 'python', 'dockerfile']),
  role: z.enum(['public', 'internal', 'worker']),
  folder: text,
  runtimeVersion: text,
  packageManager: z.enum(['npm', 'pnpm', 'yarn', 'bun']),
  installCommand: text,
  buildCommand: text,
  startCommand: text,
  releaseCommand: text,
  outputDirectory: text,
  dockerfilePath: text,
  healthCheckPath: text,
  systemPackages: z.array(text),
  port: z.number(),
  memoryMb: z.number(),
  processors: z.number(),
  keepFolder: text,
  /** Goes back to what Vcloudrunner chooses by itself. */
  reset: z.array(z.enum(['runtimeVersion', 'packageManager', 'installCommand', 'buildCommand', 'startCommand', 'releaseCommand', 'outputDirectory', 'dockerfilePath', 'healthCheckPath', 'systemPackages']))
}).partial();
type ServiceChanges = z.infer<typeof changesSchema>;

const scheduleSchema = z.object({
  path: text,
  method: z.enum(['GET', 'POST']),
  secretSetting: settingName,
  everyMinutes: z.number().int(),
  time: text,
  weekday: z.number().int().min(0).max(6),
  enabled: z.boolean()
}).partial();

const actionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('deploy'), ...project, clean: z.boolean().default(false) }),
  z.object({ type: z.literal('start'), ...project, service: text.optional() }),
  z.object({ type: z.literal('stop'), ...project, service: text.optional() }),
  z.object({ type: z.literal('restart'), ...project, service: text.optional() }),
  z.object({ type: z.literal('cancel-deployment'), ...project }),
  z.object({ type: z.literal('roll-back'), ...project, version: text.min(8) }),
  z.object({ type: z.literal('save-setting'), ...project, name: settingName, value: z.string().max(5_000).optional(), valueFrom: z.enum(['text', 'person', 'random']) }),
  z.object({ type: z.literal('remove-setting'), ...project, name: settingName }),
  z.object({ type: z.literal('configure'), ...project, service: text.optional(), changes: changesSchema }),
  z.object({ type: z.literal('add-service'), ...project, service: text.max(32), changes: changesSchema }),
  z.object({ type: z.literal('rename-project'), ...project, name: text.max(64) }),
  z.object({ type: z.literal('set-visibility'), ...project, visibility: z.enum(['local', 'network', 'public']) }),
  z.object({ type: z.literal('add-domain'), ...project, host: text.max(253) }),
  z.object({ type: z.literal('remove-domain'), ...project, host: text.max(253) }),
  z.object({ type: z.literal('set-local-https'), ...project, enabled: z.boolean() }),
  z.object({ type: z.literal('set-auto-deploy'), ...project, enabled: z.boolean() }),
  z.object({ type: z.literal('create-database'), ...project, name: text.max(48), services: serviceNames.optional() }),
  z.object({ type: z.literal('link-database'), ...project, name: text, services: serviceNames }),
  z.object({ type: z.literal('change-database-password'), ...project, name: text }),
  z.object({ type: z.literal('delete-database'), ...project, name: text }),
  z.object({ type: z.literal('add-redis'), ...project }),
  z.object({ type: z.literal('save-schedule'), ...project, name: text.max(64), schedule: scheduleSchema }),
  z.object({ type: z.literal('run-schedule'), ...project, name: text }),
  z.object({ type: z.literal('remove-schedule'), ...project, name: text }),
  z.object({ type: z.literal('delete-project'), ...project, deleteFiles: z.boolean().default(false) }),
  z.object({ type: z.literal('create-project'), name: text.max(64), repository: text.optional(), branch: text.optional(), image: text.optional(), changes: changesSchema.default({}) }),
  z.object({ type: z.literal('create-backup'), projects: z.array(text).optional() }),
  z.object({
    type: z.literal('set-backup-plan'), enabled: z.boolean(), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 03:00').optional(),
    weekday: z.number().int().min(0).max(6).optional(), keep: z.number().int().min(1).max(90).optional(), projects: z.array(text).optional()
  }),
  z.object({ type: z.literal('restore-backup'), backup: text.min(8), ...project, name: text.max(64) }),
  z.object({ type: z.literal('clean-up-storage') }),
  z.object({ type: z.literal('set-notifications'), enabled: z.boolean() })
]);
type ActionInput = z.infer<typeof actionSchema>;

export const ACTION_TYPES = actionSchema.options.map((option) => option.shape.type.value);

const VISIBILITY = { local: 'this computer only', network: 'every device in the home network', public: 'everybody on the internet' } as const;
const ROLES = {
  public: { kind: 'web', exposure: 'public' }, internal: { kind: 'web', exposure: 'internal' }, worker: { kind: 'worker', exposure: 'internal' }
} as const;
const ROLE_NAMES = { public: 'web page with an address', internal: 'only for other services of this project', worker: 'background worker' } as const;
const BUILD_LABELS = {
  kind: 'Type', runtimeVersion: 'Runtime version', packageManager: 'Package manager', installCommand: 'Install command', buildCommand: 'Build command',
  startCommand: 'Start command', releaseCommand: 'Command before the start', outputDirectory: 'Output folder', dockerfilePath: 'Dockerfile',
  healthCheckPath: 'Health check path', systemPackages: 'System packages'
} as const satisfies Partial<Record<keyof ServiceBuildConfig, string>>;

const NEW_SERVICE: Omit<ProjectServiceDefinition, 'name' | 'exposure'> = { kind: 'web', sourceRoot: '.', runtime: { containerPort: 3000, memoryMb: 512, cpuMillicores: 1000 } };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
/** What takes the place of a secret in everything that is sent to Claude. */
const HIDDEN = '••••••';
const NEXT_UPDATE = 'It applies from the next update on.';

const same = (left: string, right: string) => left.toLowerCase() === right.toLowerCase();
const show = (value: unknown) => value === undefined || value === '' ? 'automatic' : Array.isArray(value) ? value.join(' ') || 'none' : String(value);

function find<T>(items: T[], matches: (item: T) => boolean, what: string): T {
  const item = items.find(matches);
  if (!item) throw new ActionNotPossibleError(`${what} does not exist.`);
  return item;
}

function requireServices(known: KnownProject, names: string[] | undefined) {
  return (names ?? []).map((name) => find(known.services, (service) => same(service.name, name), `The service "${name}" in ${known.name}`).name);
}

/** Applies changes to one service, and describes each of them with the value before. */
export function changeService(service: ProjectServiceDefinition, changes: ServiceChanges): { service: ProjectServiceDefinition; details: string[] } {
  const details: string[] = [];
  const note = (label: string, before: unknown, after: unknown) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) details.push(`${label}: ${show(before)} → ${show(after)}`);
  };
  const next: ProjectServiceDefinition = { ...service };

  if (changes.role) {
    const before = service.kind === 'worker' ? 'worker' : service.exposure;
    Object.assign(next, ROLES[changes.role]);
    note('Role', ROLE_NAMES[before], ROLE_NAMES[changes.role]);
  }
  if (changes.folder) {
    next.sourceRoot = changes.folder.replace(/^(\.?\/)+|\/+$/g, '') || '.';
    note('Folder in the project', service.sourceRoot, next.sourceRoot);
  }

  const buildChanges = Object.entries(BUILD_LABELS).filter(([key]) => changes[key as keyof typeof BUILD_LABELS] !== undefined || changes.reset?.includes(key as never));
  if (buildChanges.length > 0) {
    if (!service.build && !changes.kind) {
      throw new ActionNotPossibleError(`"${service.name}" runs a finished image. Nothing is built, so it has no build settings.`);
    }
    const build = { ...service.build, kind: changes.kind ?? service.build!.kind } as Record<string, unknown>;
    for (const [key, label] of buildChanges) {
      if (changes.reset?.includes(key as never)) delete build[key];
      else build[key] = changes[key as keyof typeof BUILD_LABELS];
      note(label, service.build?.[key as keyof ServiceBuildConfig], build[key]);
    }
    next.build = build as unknown as ServiceBuildConfig;
  }

  const runtime = { ...service.runtime };
  if (changes.port !== undefined) runtime.containerPort = changes.port;
  if (changes.memoryMb !== undefined) runtime.memoryMb = changes.memoryMb;
  if (changes.processors !== undefined) runtime.cpuMillicores = Math.round(changes.processors * 1000);
  note('Port', service.runtime?.containerPort, runtime.containerPort);
  note('Memory limit in MB', service.runtime?.memoryMb, runtime.memoryMb);
  note('Processor limit in thousandths', service.runtime?.cpuMillicores, runtime.cpuMillicores);
  if (Object.keys(runtime).length > 0) next.runtime = runtime;

  if (changes.keepFolder && !service.volumes?.some((volume) => volume.mountPath === changes.keepFolder)) {
    const taken = new Set(service.volumes?.map((volume) => volume.name));
    const base = changes.keepFolder.split('/').at(-1)!.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30) || 'files';
    let name = base;
    for (let number = 2; taken.has(name); number += 1) name = `${base}-${number}`;
    next.volumes = [...(service.volumes ?? []), { name, mountPath: changes.keepFolder }];
    details.push(`Folder to keep: ${changes.keepFolder}`);
  }
  return { service: next, details };
}

function checkServices(services: ProjectServiceDefinition[]) {
  const checked = projectServicesSchema.safeParse(services);
  if (!checked.success) throw new ActionNotPossibleError(checked.error.issues[0]?.message ?? 'This configuration is not valid.');
}

type Draft = Pick<PreparedAction, 'title' | 'run'> & Partial<PreparedAction>;

function describeTime(schedule: Pick<ScheduledRequestInput, 'intervalMinutes' | 'frequency' | 'weekday' | 'time' | 'timeZone'>) {
  if (schedule.intervalMinutes) return `Every ${schedule.intervalMinutes} minutes`;
  return `${schedule.frequency === 'weekly' ? `Every ${WEEKDAYS[schedule.weekday]}` : 'Every day'} at ${schedule.time} (${schedule.timeZone})`;
}

function draftAction(action: ActionInput, context: ActionContext): Draft {
  const requireProject = (key: string) => find(context.projects, (item) => item.slug === key.toLowerCase() || same(item.name, key), `The project "${key}"`);

  switch (action.type) {
    case 'clean-up-storage':
      return {
        title: 'Free disk space', details: ['Removes old versions and copies that nothing uses any more. Docker keeps its build cache: Settings, Disk space shows how to empty it.'],
        run: async (call) => {
          const removed = await call<{ versions: number }>('POST', '/platform/storage/cleanup');
          return `${removed.versions} old versions were removed.`;
        }
      };
    case 'set-notifications':
      return {
        title: `Switch notifications ${action.enabled ? 'on' : 'off'}`,
        run: async (call) => {
          await call('PUT', '/platform/notifications', { enabled: action.enabled });
          return `Notifications are ${action.enabled ? 'on' : 'off'}.`;
        }
      };
    case 'create-backup': {
      const chosen = action.projects?.map(requireProject);
      return {
        title: 'Create a backup', details: [chosen?.length ? `Projects: ${chosen.map((item) => item.name).join(', ')}` : 'All projects'],
        run: async (call) => {
          await call('POST', '/backups', { projectIds: chosen?.length ? chosen.map((item) => item.id) : null });
          return 'The backup has started. Backups in the menu shows when it is done.';
        }
      };
    }
    case 'set-backup-plan': {
      const now = context.backupPlan;
      const chosen = action.projects?.map(requireProject);
      const plan: BackupPlan = {
        automatic: action.enabled, keep: action.keep ?? now.keep, projectIds: chosen ? (chosen.length > 0 ? chosen.map((item) => item.id) : null) : now.projectIds,
        // A time without a day means every day.
        frequency: action.weekday !== undefined ? 'weekly' : action.time !== undefined ? 'daily' : now.frequency,
        weekday: action.weekday ?? now.weekday, time: action.time ?? now.time, timeZone: action.time === undefined ? now.timeZone : context.timeZone
      };
      const names = plan.projectIds?.map((id) => context.projects.find((item) => item.id === id)?.name ?? 'a deleted project');
      return {
        title: plan.automatic ? 'Make backups automatically' : 'Stop making backups automatically',
        ...(plan.automatic ? {
          details: [describeTime({ ...plan, intervalMinutes: null }), names ? `Projects: ${names.join(', ')}` : 'All projects, also new ones', `Keeps the newest ${plan.keep}`],
          warning: plan.keep < now.keep ? `Until now, ${now.keep} were kept. Older automatic backups are deleted.` : null
        } : {}),
        run: async (call) => {
          await call('PUT', '/backups/settings', plan);
          return plan.automatic ? 'Automatic backups are on. Backups in the menu shows them, and whether a copy on another drive and a recovery password are set.' : 'Automatic backups are off.';
        }
      };
    }
    case 'restore-backup': {
      const backup = find(context.backups, (item) => item.id.startsWith(action.backup.toLowerCase()), `The backup "${action.backup}"`);
      const content = find(backup.projects, (item) => same(item.name, action.project) || context.projects.some((known) => known.id === item.projectId && known.slug === action.project.toLowerCase()), `"${action.project}" in this backup`);
      return {
        title: `Restore ${content.name} from a backup`,
        details: [`Backup of ${backup.madeAt.toISOString().slice(0, 16).replace('T', ' ')} UTC`, `Creates a new project "${action.name}". The existing one is not changed.`],
        run: async (call) => {
          await call('POST', `/backups/${backup.id}/restore`, { projectId: content.projectId, name: action.name });
          return 'Restoring has started. Backups in the menu shows when it is done.';
        }
      };
    }
    case 'create-project': {
      if (Boolean(action.repository) === Boolean(action.image)) throw new ActionNotPossibleError('A new project needs either a Git address or a Docker image. For a folder, use "New project".');
      if (action.repository && !action.changes.kind) throw new ActionNotPossibleError('It is not known yet what kind of project this is.');
      const { service, details } = changeService({ ...NEW_SERVICE, name: 'app', exposure: 'public' }, action.changes);
      checkServices([service]);
      return {
        title: `Create the project ${action.name}`,
        details: [action.repository ? `From Git: ${action.repository}, branch ${action.branch ?? 'main'}` : `From the Docker image ${action.image}`, ...details],
        warning: 'This downloads and runs software from the internet on this computer. Only continue if you trust the source.',
        run: async (call) => {
          await call('POST', '/launch', {
            name: action.name, services: [service],
            source: action.repository ? { type: 'git', repositoryUrl: action.repository, branch: action.branch ?? 'main' } : { type: 'image', image: action.image }
          });
          return `${action.name} was created and its first deployment has started.`;
        }
      };
    }
  }

  const known = requireProject(action.project);
  const at = `/projects/${known.id}`;
  const database = (name: string) => find(known.databases, (item) => same(item.name, name), `The database "${name}" in ${known.name}`);
  const schedule = (name: string) => known.schedules.find((item) => same(item.name, name));

  switch (action.type) {
    case 'deploy': {
      const fromFolder = known.sourceType === 'folder';
      return {
        title: `Update ${known.name}`,
        details: [
          fromFolder ? 'Gets new changes from the online repository of the folder, if it has one. Then copies the folder, builds it and starts the new version.' : known.sourceType === 'git' ? 'Builds the newest commit and starts it.' : 'Downloads the image again and starts it.',
          ...(action.clean ? ['Builds everything from the beginning, which takes longer.'] : []),
          ...(fromFolder && !known.sourceFolderKnown ? ['A window asks you for the project folder first.'] : [])
        ],
        run: async (call) => {
          if (fromFolder) {
            const copy = await waitForFolder(call, await call<FolderCopy>('POST', '/folder-imports', { projectId: known.id, noCache: action.clean }));
            if (copy.status === 'unchanged') return `${known.name} is already up to date. The running version has the same files and settings, so nothing was built.`;
          } else await call('POST', `${at}/deployments/all`, { noCache: action.clean });
          return `The update of ${known.name} has started. If it fails, the version that runs now stays.`;
        }
      };
    }
    case 'start':
    case 'stop':
    case 'restart': {
      const [serviceName] = action.service ? requireServices(known, [action.service]) : [];
      const target = serviceName && known.services.length > 1 ? `${serviceName} of ${known.name}` : known.name;
      return {
        title: `${{ start: 'Start', stop: 'Stop', restart: 'Restart' }[action.type]} ${target}`,
        ...(action.type === 'stop' ? { warning: 'It cannot be opened until it is started again.' } : {}),
        run: async (call) => {
          await call('POST', `${at}/control`, { action: action.type, ...(serviceName ? { serviceName } : {}) });
          return `${target} was ${{ start: 'started', stop: 'stopped', restart: 'restarted' }[action.type]}.`;
        }
      };
    }
    case 'cancel-deployment':
      return {
        title: `Cancel the running deployment of ${known.name}`,
        run: async (call) => {
          const active = (await call<Array<{ id: string; status: string }>>('GET', `${at}/deployments`)).filter((item) => item.status === 'queued' || item.status === 'building');
          if (active.length === 0) return 'No deployment was running any more.';
          for (const { id } of active) await call('POST', `${at}/deployments/${id}/cancel`);
          return 'The deployment was cancelled.';
        }
      };
    case 'roll-back': {
      const version = find(known.versions, (item) => item.id.startsWith(action.version.toLowerCase()), `The version "${action.version}" of ${known.name}`);
      if (version.status !== 'superseded' || !version.hasImage) throw new ActionNotPossibleError('This version is not stored any more, or it is not an earlier version.');
      return {
        title: `Go back to an earlier version of ${known.name}`,
        details: [`Version of ${version.createdAt.toISOString().slice(0, 16).replace('T', ' ')} UTC${known.services.length > 1 ? `, service ${version.serviceName}` : ''}`],
        warning: 'Only the program goes back. Databases and stored files stay as they are now.',
        run: async (call) => {
          await call('POST', `${at}/deployments/${version.id}/rollback`);
          return 'The earlier version is being started.';
        }
      };
    }
    case 'save-setting': {
      const exists = known.settingNames.includes(action.name);
      const { valueFrom, value } = action;
      if (valueFrom === 'text' && value === undefined) throw new ActionNotPossibleError(`The value for ${action.name} is missing.`);
      return {
        title: `${exists ? 'Change' : 'Add'} the setting ${action.name} of ${known.name}`,
        details: [valueFrom === 'text' ? `New value: ${value || '(empty)'}` : valueFrom === 'random' ? 'New value: a random secret, made on this computer' : 'You enter the value below. Claude does not see it.', NEXT_UPDATE],
        ...(exists ? { warning: 'The present value is replaced and cannot be brought back.' } : {}),
        input: valueFrom === 'person' ? { label: `Value for ${action.name}` } : null,
        run: async (call, entered) => {
          await call('PUT', `${at}/environment-variables`, { key: action.name, value: valueFrom === 'person' ? entered : valueFrom === 'random' ? randomBytes(32).toString('hex') : value });
          return `${action.name} was saved. ${NEXT_UPDATE}`;
        }
      };
    }
    case 'remove-setting': {
      const name = find(known.settingNames, (item) => item === action.name, `The setting ${action.name} in ${known.name}`);
      return {
        title: `Remove the setting ${name} from ${known.name}`, details: [NEXT_UPDATE], confirmation: name, warning: 'Its value is deleted and cannot be brought back.',
        run: async (call) => {
          await call('DELETE', `${at}/environment-variables/${encodeURIComponent(name)}`);
          return `${name} was removed. ${NEXT_UPDATE}`;
        }
      };
    }
    case 'configure': {
      const target = action.service
        ? find(known.services, (service) => same(service.name, action.service!), `The service "${action.service}" in ${known.name}`)
        : known.services.find((service) => !service.image) ?? known.services[0]!;
      const { service, details } = changeService(target, action.changes);
      if (details.length === 0) throw new ActionNotPossibleError('The configuration already has these values.');
      checkServices(known.services.map((item) => (item === target ? service : item)));
      return {
        title: `Change the configuration of ${known.services.length > 1 ? `${target.name} in ` : ''}${known.name}`, details: [...details, NEXT_UPDATE],
        run: async (call) => {
          // Somebody may have changed it since the suggestion was made. Only what is on the card may happen.
          const { services } = await call<{ services: ProjectServiceDefinition[] }>('GET', at);
          const current = services.find((item) => item.name === target.name);
          if (!current || changeService(current, action.changes).details.join('\n') !== details.join('\n')) {
            throw new ActionNotPossibleError('The configuration was changed in the meantime. Ask again.');
          }
          await call('PATCH', at, { services: services.map((item) => (item === current ? changeService(current, action.changes).service : item)) });
          return `The configuration was saved. ${NEXT_UPDATE}`;
        }
      };
    }
    case 'add-service': {
      if (!action.changes.kind) throw new ActionNotPossibleError('It is missing what kind of program the new service is.');
      const { service, details } = changeService({ ...NEW_SERVICE, name: action.service, exposure: 'internal' }, action.changes);
      checkServices([...known.services, service]);
      return {
        title: `Add the service ${service.name} to ${known.name}`, details: [...details, NEXT_UPDATE],
        run: async (call) => {
          const { services } = await call<{ services: ProjectServiceDefinition[] }>('GET', at);
          await call('PATCH', at, { services: [...services, service] });
          return `The service was added. ${NEXT_UPDATE}`;
        }
      };
    }
    case 'rename-project':
      return {
        title: `Rename ${known.name} to ${action.name}`, details: ['Its address stays the same.'],
        run: async (call) => {
          await call('PATCH', at, { name: action.name });
          return `The project is called ${action.name} now.`;
        }
      };
    case 'set-visibility':
      return {
        title: action.visibility === 'local' ? `Let only this computer open ${known.name}` : `Let ${VISIBILITY[action.visibility]} open ${known.name}`, details: [`Until now: ${VISIBILITY[known.visibility]}`],
        ...(action.visibility === 'local' || action.visibility === known.visibility ? {} : { warning: `Afterwards, ${VISIBILITY[action.visibility]} can open this application. Make sure it asks for a password if it contains anything private.` }),
        run: async (call) => {
          await call('PUT', `${at}/visibility`, { visibility: action.visibility });
          return `${known.name} can be opened by ${VISIBILITY[action.visibility]} now.`;
        }
      };
    case 'add-domain':
      return {
        title: `Add the address ${action.host} to ${known.name}`,
        run: async (call) => {
          await call('POST', `${at}/domains`, { host: action.host });
          return `${action.host} was added. "Access" of the project shows whether it works.`;
        }
      };
    case 'remove-domain': {
      const domain = find(known.domains, (item) => same(item.host, action.host), `The address ${action.host} in ${known.name}`);
      return {
        title: `Remove the address ${domain.host} from ${known.name}`, warning: 'The application cannot be opened there any more.',
        run: async (call) => {
          await call('DELETE', `${at}/domains/${domain.id}`);
          return `${domain.host} was removed.`;
        }
      };
    }
    case 'set-local-https':
      return {
        title: `${action.enabled ? 'Use' : 'Stop using'} a secure address (https) for ${known.name} on this computer`, details: ['Settings that contain the address are changed as well.'],
        run: async (call) => {
          const { address } = await call<{ address: string }>('PUT', `${at}/local-https`, { enabled: action.enabled });
          return `The address is ${address} now.`;
        }
      };
    case 'set-auto-deploy':
      if (known.sourceType !== 'git') throw new ActionNotPossibleError('Only projects from Git can update by themselves.');
      return {
        title: `${action.enabled ? 'Deploy' : 'Stop deploying'} new commits of ${known.name} by itself`,
        run: async (call) => {
          await call('PUT', `${at}/auto-deploy`, { enabled: action.enabled });
          return `Automatic updates are ${action.enabled ? 'on' : 'off'}.`;
        }
      };
    case 'create-database': {
      const links = action.services ? requireServices(known, action.services) : known.services.filter((service) => !service.image).map((service) => service.name);
      return {
        title: `Create the PostgreSQL database ${action.name} for ${known.name}`, details: [`Used by: ${links.join(', ') || 'no service yet'}`, NEXT_UPDATE],
        run: async (call) => {
          await call('POST', `${at}/databases`, { name: action.name, serviceNames: links });
          return `The database ${action.name} is being created. ${NEXT_UPDATE}`;
        }
      };
    }
    case 'link-database': {
      const { id, name } = database(action.name);
      const links = requireServices(known, action.services);
      return {
        title: `Choose which services use the database ${name}`, details: [`Used by: ${links.join(', ') || 'no service'}`, NEXT_UPDATE],
        run: async (call) => {
          await call('PUT', `${at}/databases/${id}/service-links`, { serviceNames: links });
          return `Saved. ${NEXT_UPDATE}`;
        }
      };
    }
    case 'change-database-password': {
      const { id, name } = database(action.name);
      return {
        title: `Give the database ${name} of ${known.name} a new password`, warning: 'Running applications lose their connection until they are updated.',
        run: async (call) => {
          await call('POST', `${at}/databases/${id}/rotate-credentials`);
          return `The password was changed. Update ${known.name} now, so it uses the new one.`;
        }
      };
    }
    case 'delete-database': {
      const { id, name } = database(action.name);
      return {
        title: `Delete the database ${name} of ${known.name}`, confirmation: name, warning: 'Everything stored in it is lost. Create a backup first if you may need it.',
        run: async (call) => {
          await call('DELETE', `${at}/databases/${id}`);
          return `The database ${name} was deleted.`;
        }
      };
    }
    case 'add-redis':
      return {
        title: `Add Redis to ${known.name}`, details: ['Stores its address in the setting REDIS_URL and updates the project.'],
        run: async (call) => {
          await call('POST', `${at}/redis`, {});
          return 'Redis is being added.';
        }
      };
    case 'save-schedule': {
      const existing = schedule(action.name);
      const { everyMinutes, time, weekday, ...rest } = action.schedule;
      const timing = everyMinutes !== undefined ? { intervalMinutes: everyMinutes, frequency: null, time: null }
        : time !== undefined ? { intervalMinutes: null, frequency: weekday === undefined ? 'daily' as const : 'weekly' as const, time, timeZone: context.timeZone }
          : {};
      const input: ScheduledRequestInput = {
        path: '', method: 'GET', secretSetting: null, intervalMinutes: null, frequency: null, weekday: weekday ?? existing?.weekday ?? 1, time: null, timeZone: context.timeZone, enabled: true,
        ...(existing ? { path: existing.path, method: existing.method, secretSetting: existing.secretSetting, intervalMinutes: existing.intervalMinutes, frequency: existing.frequency, time: existing.time, timeZone: existing.timeZone, enabled: existing.enabled } : {}),
        ...rest, ...timing, name: existing?.name ?? action.name
      };
      if (!input.path) throw new ActionNotPossibleError('The address that should be opened is missing.');
      if (!input.intervalMinutes && !input.time) throw new ActionNotPossibleError('It is missing when the task should run.');
      return {
        title: `${existing ? 'Change' : 'Add'} the scheduled task ${input.name} of ${known.name}`,
        details: [`${input.method} ${input.path}`, describeTime(input), ...(input.secretSetting ? [`Sends the value of ${input.secretSetting} as the secret`] : []), ...(input.enabled ? [] : ['Switched off'])],
        run: async (call) => {
          await call(existing ? 'PUT' : 'POST', `${at}/schedules${existing ? `/${existing.id}` : ''}`, input);
          return `The task ${input.name} was saved.`;
        }
      };
    }
    case 'run-schedule':
    case 'remove-schedule': {
      const existing = schedule(action.name);
      if (!existing) throw new ActionNotPossibleError(`The scheduled task "${action.name}" in ${known.name} does not exist.`);
      if (action.type === 'remove-schedule') {
        return {
          title: `Delete the scheduled task ${existing.name} of ${known.name}`, details: [`${existing.method} ${existing.path}`, describeTime(existing)],
          run: async (call) => {
            await call('DELETE', `${at}/schedules/${existing.id}`);
            return `The task ${existing.name} was deleted.`;
          }
        };
      }
      return {
        title: `Run the scheduled task ${existing.name} of ${known.name} now`, details: [`${existing.method} ${existing.path}`],
        run: async (call) => {
          const { lastStatus, lastError } = await call<{ lastStatus: number | null; lastError: string | null }>('POST', `${at}/schedules/${existing.id}/run`);
          if (lastError) throw new ActionNotPossibleError(lastError);
          return `The application answered with ${lastStatus}.`;
        }
      };
    }
    case 'delete-project':
      return {
        title: `Delete the project ${known.name}`, confirmation: known.name,
        details: [
          'Removes the application, its versions and its settings.',
          ...(known.databases.length > 0 ? [`Deletes its databases with everything in them: ${known.databases.map((item) => item.name).join(', ')}`] : []),
          ...(known.services.some((service) => service.volumes?.length) ? [action.deleteFiles ? 'Deletes the files the application stored.' : 'Keeps the files the application stored.'] : []),
          'The original project folder is not touched.'
        ],
        warning: 'This cannot be undone. Create a backup first if you may need the data.',
        run: async (call) => {
          await call('DELETE', `${at}?deleteData=${action.deleteFiles}`);
          return `${known.name} was deleted.`;
        }
      };
  }
}

/** Claude fills in fields that do not belong to an action with null. */
function withoutEmpty(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutEmpty);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== null && item !== undefined).map(([key, item]) => [key, withoutEmpty(item)]));
}

/** Throws ActionNotPossibleError when the suggestion does not fit what exists. */
export function prepareAction(suggestion: unknown, context: ActionContext): PreparedAction {
  if (JSON.stringify(suggestion)?.includes(HIDDEN)) {
    throw new ActionNotPossibleError('The suggestion contains a secret that was hidden from Claude, so it would store dots instead.');
  }
  const parsed = actionSchema.safeParse(withoutEmpty(suggestion));
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new ActionNotPossibleError(`The suggestion was not complete${issue ? ` (${issue.path.join('.') || 'type'}: ${issue.message})` : ''}.`);
  }
  return { details: [], warning: null, confirmation: null, input: null, ...draftAction(parsed.data, context) };
}
