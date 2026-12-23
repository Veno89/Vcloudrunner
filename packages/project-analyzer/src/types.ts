import type { ProjectServiceKind, ServiceBuildConfig, ServiceVolume } from '@vcloudrunner/shared-types';

/** Read access to a project. The analyzer never runs project code. */
export interface ProjectFiles {
  /** File paths relative to the project folder, with forward slashes. */
  paths: readonly string[];
  read(path: string): Promise<string | null>;
}

export type Confidence = 'high' | 'medium' | 'low';

/** One way to run (a part of) the project. */
export interface ServiceCandidate {
  id: string;
  /** Suggested service name: lowercase letters, digits and dashes. */
  name: string;
  /** What a person recognises, such as "Next.js website". */
  label: string;
  /** Folder of the service, `.` for the project folder itself. */
  root: string;
  kind: ProjectServiceKind;
  build: ServiceBuildConfig;
  port: number;
  volumes: ServiceVolume[];
  usesWebSockets: boolean;
  confidence: Confidence;
  /** Plain-English reasons for this suggestion. */
  reasons: string[];
}

export type EnvSuggestion =
  | 'database-url'
  | 'redis-url'
  | 'generate-secret'
  | 'app-url'
  | 'app-host';

export interface EnvVariableHint {
  key: string;
  required: boolean;
  /** Example value from the project, never a real secret. */
  example?: string;
  description?: string;
  suggestion?: EnvSuggestion;
  /** Copied into the finished website, so changing it needs a rebuild and everyone can read it. */
  buildTime: boolean;
}

export interface AnalysisNotice {
  code: string;
  level: 'info' | 'warning';
  title: string;
  detail: string;
}

export interface ScheduledJobHint {
  name: string;
  schedule: string;
  path?: string;
}

export interface ComposeServiceHint {
  name: string;
  image?: string;
  build: boolean;
  role: 'postgres' | 'redis' | 'application' | 'other';
}

export type AnalysisReadiness = 'ready' | 'needs-configuration' | 'needs-choice' | 'unsupported';

export interface ProjectAnalysis {
  suggestedName: string;
  candidates: ServiceCandidate[];
  /** Ids of the candidates that should be deployed together by default. */
  recommended: string[];
  /** True when several candidates are plausible alternatives and a person should pick. */
  needsChoice: boolean;
  database: { required: boolean; reason: string; envKey: string; verifyTls: boolean } | null;
  redis: { required: boolean; reason: string; envKey: string } | null;
  env: EnvVariableHint[];
  schedules: ScheduledJobHint[];
  composeServices: ComposeServiceHint[];
  /** The project refuses plain HTTP, so its local address has to use HTTPS. */
  requiresHttps: boolean;
  notices: AnalysisNotice[];
  readiness: AnalysisReadiness;
}
