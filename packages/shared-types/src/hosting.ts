/** Where the code of a deployment comes from. */
export type ProjectSourceType = 'folder' | 'git' | 'image';

export type DeploymentSource =
  | { type: 'folder'; snapshotId: string }
  | { type: 'git'; repositoryUrl: string; branch: string; commitSha?: string }
  | { type: 'image'; image: string }
  /** An image this platform already built, used by rollback. Nothing is rebuilt. */
  | { type: 'built-image'; imageTag: string; fromDeploymentId: string; /** The same version with other settings, so for example a new database has to be prepared. */ prepare?: boolean };

/** Who can open an application. */
export type ProjectVisibility = 'local' | 'network' | 'public';

export const PROJECT_VISIBILITIES: readonly ProjectVisibility[] = ['local', 'network', 'public'];

/** Steps of a running deployment, in the order a person sees them. */
export type DeploymentStage =
  | 'preparing'
  | 'installing'
  | 'building'
  | 'starting'
  | 'checking'
  | 'ready';

export const DEPLOYMENT_STAGES: readonly DeploymentStage[] = [
  'preparing',
  'installing',
  'building',
  'starting',
  'checking',
  'ready'
];

export type PackageManager = 'npm' | 'pnpm' | 'yarn' | 'bun';

/**
 * How a service is turned into an image.
 * - `static`: build (optional) and serve files
 * - `node`: build (optional) and run a Node.js process
 * - `python`: install requirements and run a Python process
 * - `dockerfile`: use the project's own Dockerfile
 */
export type ServiceBuildKind = 'static' | 'node' | 'python' | 'dockerfile';

export interface ServiceBuildConfig {
  kind: ServiceBuildKind;
  /** Human-readable framework name, such as "Next.js". */
  framework?: string;
  runtimeVersion?: string;
  packageManager?: PackageManager;
  packageManagerVersion?: string;
  installCommand?: string;
  buildCommand?: string;
  startCommand?: string;
  /** Runs once in the new container before the app starts, for example database migrations. */
  releaseCommand?: string;
  /** Folder with the finished files of a static site, relative to the service folder. */
  outputDirectory?: string;
  /** Serve index.html for unknown paths (single-page apps). */
  spaFallback?: boolean;
  /** Dockerfile path relative to the project root. */
  dockerfilePath?: string;
  /** Build stage to use when the Dockerfile has several. */
  dockerfileTarget?: string;
  /** Build with the whole project available, for workspaces that share packages. */
  useProjectRoot?: boolean;
  /** Path that must answer successfully before a new version is used. */
  healthCheckPath?: string;
  /** Extra Debian packages the runtime needs. */
  systemPackages?: string[];
}

export interface ServiceVolume {
  name: string;
  mountPath: string;
}

/** Live state of one container, reported by the worker. */
export type ContainerRunState = 'running' | 'starting' | 'unhealthy' | 'restarting' | 'stopped' | 'missing';

export interface RuntimeAppState {
  deploymentId: string;
  projectId: string;
  serviceName: string;
  state: ContainerRunState;
  restartCount: number;
  startedAt: string | null;
  exitCode: number | null;
  outOfMemory: boolean;
  cpuPercent: number | null;
  memoryBytes: number | null;
  memoryLimitBytes: number | null;
}

/** Which doors to other devices are really open at the moment. */
export interface AccessState {
  homeNetwork: boolean;
  tunnel: 'off' | 'connecting' | 'connected';
  /** Whether applications are kept away from devices at home. Null while it is not known. */
  wall: boolean | null;
}

/** The proxy answers here with a value that proves that a domain leads to this installation. */
export const DOMAIN_CHECK_PATH = '/.well-known/vcloudrunner-check';
export type DomainCheckResult = 'works' | 'no-address' | 'no-answer' | 'no-certificate' | 'tunnel-down' | 'elsewhere';

export interface RuntimeSystemState {
  docker: {
    version: string;
    cpus: number;
    memoryBytes: number;
    operatingSystem: string;
  };
  /** Totals for this platform's hosted applications only. */
  apps: {
    cpuPercent: number;
    memoryBytes: number;
  };
  /** Free and total space of the filesystem that holds Docker's data. */
  disk: {
    totalBytes: number;
    freeBytes: number;
  } | null;
  access: AccessState;
  sampledAt: string;
}

export interface RuntimeOverview {
  system: RuntimeSystemState;
  apps: RuntimeAppState[];
}

/** What uses the disk. Everything except the build cache belongs to this platform. */
export interface StorageUsage {
  /** Stored versions of applications, without what they share with each other. */
  versions: { count: number; bytes: number };
  /** The part of `versions` that nothing refers to any more. */
  leftovers: { count: number; bytes: number };
  platformBytes: number;
  databaseBytes: number;
  sourceCopyBytes: number;
  backupBytes: number;
  buildCacheBytes: number;
  files: Array<{
    volume: string;
    projectId: string;
    projectName: string | null;
    service: string;
    bytes: number;
    createdAt: string | null;
    /** False for files that were kept when their project was deleted. */
    projectExists: boolean;
  }>;
}

/** Resource use of the computer itself, reported by the folder helper. */
export interface HostMetrics {
  computerName: string;
  operatingSystem: string;
  cpuPercent: number | null;
  memoryTotalBytes: number;
  memoryFreeBytes: number;
  diskTotalBytes: number;
  diskFreeBytes: number;
  lanAddresses: string[];
  /** The version of Vcloudrunner in the program folder. Empty when it is not known. */
  programVersion?: string | null;
  /** A version that the person went back from. */
  skippedVersion?: string | null;
  /** The day when databases, proxy and tunnel were last renewed, such as 2026-12-27. */
  programsCheckedAt?: string | null;
}

export const DOCKER_LABELS = {
  managed: 'vcloudrunner.managed',
  role: 'vcloudrunner.role',
  projectId: 'vcloudrunner.project-id',
  projectName: 'vcloudrunner.project-name',
  service: 'vcloudrunner.service',
  deploymentId: 'vcloudrunner.deployment-id'
} as const;

/** Settings that become part of a finished website, by the rules of the usual frameworks. */
export const PUBLIC_SETTING = /^(NEXT_PUBLIC_|VITE_|REACT_APP_|PUBLIC_|NUXT_PUBLIC_)/;

/** What it takes until the running version uses everything that was changed in the dashboard. */
export type WaitingChanges = 'none' | 'restart' | 'rebuild';

/** Where the page is that asks for the password in front of an application. No application uses this address. */
export const ACCESS_PAGE_PATH = '/.vcloudrunner/sign-in';

/** Applications of the same computer share their cookies, so each one has its own name. */
export function accessCookieName(projectId: string) {
  return `vcloudrunner_access_${projectId.slice(0, 8)}`;
}
