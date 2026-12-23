import type { EnvVariableHint, ProjectAnalysis, ServiceCandidate } from '@vcloudrunner/project-analyzer';
import type { ProjectServiceDefinition } from '@vcloudrunner/shared-types';

import type { FolderImport, LaunchSetting } from './hosting';

export type SettingChoice = LaunchSetting['from'] | 'database' | 'redis' | 'skip';

/** What is created together with the project. */
export interface NewServers {
  createDatabase: boolean;
  createRedis: boolean;
}

/** The address comes from a server that is created with the project. */
export function comesFromServer(setting: Pick<PlannedSetting, 'choice'>, servers: NewServers) {
  return (setting.choice === 'database' && servers.createDatabase) || (setting.choice === 'redis' && servers.createRedis);
}

export interface PlannedSetting {
  key: string;
  required: boolean;
  description?: string;
  example?: string;
  buildTime: boolean;
  /** Where the value can come from, best first. */
  choices: SettingChoice[];
  choice: SettingChoice;
  value: string;
}

export interface ResourcePreset {
  id: 'light' | 'standard' | 'performance';
  label: string;
  memoryMb: number;
  cpuMillicores: number;
}

/** Sizes that leave room for Windows. The largest one follows the memory Docker may use. */
export function resourcePresets(dockerMemoryBytes: number | null): ResourcePreset[] {
  const dockerMb = (dockerMemoryBytes ?? 8 * 1024 ** 3) / 1024 ** 2;
  const performance = Math.max(1024, Math.min(4096, Math.floor(dockerMb / 4 / 256) * 256));
  return [
    { id: 'light', label: 'Lightweight', memoryMb: 256, cpuMillicores: 500 },
    { id: 'standard', label: 'Standard', memoryMb: 512, cpuMillicores: 1000 },
    { id: 'performance', label: 'Performance', memoryMb: performance, cpuMillicores: 2000 }
  ];
}

export function suggestedPreset(candidate: Pick<ServiceCandidate, 'build' | 'usesWebSockets'>): ResourcePreset['id'] {
  if (candidate.build.kind === 'static') {
    return 'light';
  }
  return candidate.usesWebSockets ? 'performance' : 'standard';
}

function planSetting(hint: EnvVariableHint, folderKeys: Map<string, boolean>, analysis: Pick<ProjectAnalysis, 'database' | 'redis'> | null): PlannedSetting {
  const inFolder = folderKeys.has(hint.key);
  const pointsHere = folderKeys.get(hint.key) === true;
  const usesDatabase = analysis?.database?.envKey === hint.key;
  const usesRedis = analysis?.redis?.envKey === hint.key;
  const choices: SettingChoice[] = [
    ...(usesDatabase ? ['database' as const] : []),
    ...(usesRedis ? ['redis' as const] : []),
    ...(inFolder && !pointsHere ? ['folder' as const] : []),
    ...(hint.suggestion === 'generate-secret' ? ['generated' as const] : []),
    ...(hint.suggestion === 'app-url' ? ['app-url' as const] : []),
    'value',
    ...(inFolder && pointsHere ? ['folder' as const] : []),
    ...(hint.required ? [] : ['skip' as const])
  ];
  // An address of this computer is wrong inside a container, but the new address is known.
  const preferred = hint.suggestion === 'app-url' && !(inFolder && !pointsHere) ? 'app-url' : choices[0]!;

  return {
    key: hint.key,
    required: hint.required,
    ...(hint.description ? { description: hint.description } : {}),
    ...(hint.example ? { example: hint.example } : {}),
    buildTime: hint.buildTime,
    choices,
    choice: hint.required || inFolder ? preferred : 'skip',
    value: ''
  };
}

/** Combines what the project asks for with what its own settings file already contains. */
export function planSettings(source: Pick<FolderImport, 'analysis' | 'folderSettings'>): PlannedSetting[] {
  const analysis = source.analysis;
  const folderKeys = new Map(source.folderSettings.map((setting) => [setting.key, setting.pointsToThisComputer]));
  const hints = analysis?.env ?? [];
  const known = new Set(hints.map((hint) => hint.key));
  const extra: EnvVariableHint[] = source.folderSettings
    .filter((setting) => !known.has(setting.key) && !['PORT', 'HOST', 'HOSTNAME', 'NODE_ENV'].includes(setting.key))
    .map((setting) => ({ key: setting.key, required: false, buildTime: /^(NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_)/.test(setting.key) }));

  return [...hints, ...extra].map((hint) => {
    const planned = planSetting(hint, folderKeys, analysis);
    // Values that only make sense on the developer's computer are left out until somebody decides.
    return !hint.required && folderKeys.get(hint.key) === true && planned.choice === 'value' ? { ...planned, choice: 'skip' as const } : planned;
  });
}

export function toLaunchSettings(settings: PlannedSetting[], servers: NewServers): LaunchSetting[] {
  return settings.flatMap((setting): LaunchSetting[] => {
    switch (setting.choice) {
      case 'skip': return [];
      case 'database':
      case 'redis': return comesFromServer(setting, servers) ? [] : setting.value ? [{ key: setting.key, from: 'value', value: setting.value }] : [];
      case 'value': return setting.value || setting.required ? [{ key: setting.key, from: 'value', value: setting.value }] : [];
      default: return [{ key: setting.key, from: setting.choice }];
    }
  });
}

export function missingSettings(settings: PlannedSetting[], servers: NewServers): string[] {
  return settings
    .filter((setting) => setting.required && !setting.value && (setting.choice === 'value' || (['database', 'redis'].includes(setting.choice) && !comesFromServer(setting, servers))))
    .map((setting) => setting.key);
}

/** The first web application gets the address. Everything else stays private. */
export function toServices(candidates: ServiceCandidate[], resources: Record<string, { memoryMb: number; cpuMillicores: number }>): ProjectServiceDefinition[] {
  const publicId = candidates.find((candidate) => candidate.kind === 'web' && candidate.build.kind === 'static')?.id
    ?? candidates.find((candidate) => candidate.kind === 'web')?.id;

  return candidates.map((candidate) => ({
    name: candidate.name,
    kind: candidate.kind,
    sourceRoot: candidate.root,
    exposure: candidate.id === publicId ? 'public' : 'internal',
    build: candidate.build,
    runtime: { containerPort: candidate.port, ...resources[candidate.id] },
    ...(candidate.volumes.length > 0 ? { volumes: candidate.volumes } : {})
  }));
}
