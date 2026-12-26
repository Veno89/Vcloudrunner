import type { HealthCheckConfig, RestartPolicyName, ServiceVolume } from '@vcloudrunner/shared-types';

export interface RuntimeNetworkSummary {
  id: string;
  name: string;
  subnets: string[];
  containerIds: string[];
}

export interface ManagedContainerSummary {
  id: string;
  name: string;
  state: string;
  projectId: string;
  serviceName: string;
  deploymentId: string;
}

export interface ContainerDetails {
  id: string;
  name: string;
  running: boolean;
  restarting: boolean;
  exitCode: number | null;
  outOfMemory: boolean;
  restartCount: number;
  startedAt: string | null;
  /** Result of the container's own health check, when it has one. */
  health: 'none' | 'starting' | 'healthy' | 'unhealthy';
  memoryLimitBytes: number | null;
}

export interface StartContainerInput {
  name: string;
  imageTag: string;
  env: Record<string, string>;
  labels: Record<string, string>;
  networkName: string;
  networkAliases?: string[];
  containerPort: number;
  memoryMb: number;
  cpuMillicores: number;
  volumes?: Array<ServiceVolume & { volumeName: string }>;
  /** Written into the container before it starts. */
  files?: Array<{ path: string; content: string }>;
  /** True for images this platform generated: they never need root or extra privileges. */
  hardened: boolean;
  command?: string[];
  healthCheck?: HealthCheckConfig;
  restartPolicy?: RestartPolicyName;
}

export interface ContainerFile {
  name: string;
  content: string;
  mode: number;
  userId?: number;
}

export interface ContainerExecResult {
  exitCode: number;
  output: string;
}

export interface ContainerRuntimeManager {
  listNetworks(): Promise<RuntimeNetworkSummary[]>;
  createNetwork(input: { name: string; subnet?: string; labels: Record<string, string> }): Promise<void>;
  removeNetwork(name: string): Promise<void>;
  connectToNetwork(networkName: string, containerId: string, aliases?: string[]): Promise<void>;
  disconnectFromNetwork(networkName: string, containerId: string): Promise<void>;
  findContainerByLabels(labels: Record<string, string>): Promise<string | null>;
  listManagedContainers(filter?: { projectId?: string; serviceName?: string }): Promise<ManagedContainerSummary[]>;
  inspectContainer(containerId: string): Promise<ContainerDetails | null>;
  /** Why a container stopped before Docker restarted it, which its current state no longer tells. */
  readLastStop(containerId: string, sinceMs: number): Promise<Pick<ContainerDetails, 'exitCode' | 'outOfMemory'>>;
  createVolume(name: string, labels: Record<string, string>): Promise<void>;
  startContainer(input: StartContainerInput): Promise<{ containerId: string }>;
  startExistingContainer(containerId: string): Promise<void>;
  restartContainer(containerId: string, timeoutSeconds: number): Promise<void>;
  stopContainer(containerId: string, timeoutSeconds?: number): Promise<void>;
  removeContainer(containerId: string): Promise<void>;
  unpauseContainer(containerId: string): Promise<void>;
  /** Runs a command. With `until`, the call returns as soon as the output matches. */
  exec(containerId: string, command: string[], timeoutMs: number, until?: RegExp): Promise<ContainerExecResult>;
  putFiles(containerId: string, directory: string, files: ContainerFile[]): Promise<void>;
  readLogs(containerId: string, options: { tail: number; since?: number }): Promise<string>;
}
