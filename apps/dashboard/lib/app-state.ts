import type { DeploymentStage } from '@vcloudrunner/shared-types';

import type { HostedProject, HostedService } from './hosting';

export type AppStatusKey =
  | 'running' | 'starting' | 'building' | 'updating' | 'stopped'
  | 'not-deployed' | 'failed' | 'unhealthy' | 'silent' | 'offline' | 'unknown';

export type StatusTone = 'good' | 'busy' | 'idle' | 'warning' | 'bad';

export interface AppStatus {
  key: AppStatusKey;
  label: string;
  tone: StatusTone;
  /** One sentence for people who want to know what it means. */
  explanation: string;
}

const STATUSES: Record<AppStatusKey, Omit<AppStatus, 'key'>> = {
  running: { label: 'Running', tone: 'good', explanation: 'The application is running.' },
  starting: { label: 'Starting', tone: 'busy', explanation: 'The application is starting and does not answer yet.' },
  building: { label: 'Building', tone: 'busy', explanation: 'The first version is being prepared.' },
  updating: { label: 'Updating', tone: 'busy', explanation: 'A new version is being prepared. The current one keeps running until it is ready.' },
  stopped: { label: 'Stopped', tone: 'idle', explanation: 'You stopped this application. Start it whenever you need it.' },
  'not-deployed': { label: 'Not deployed', tone: 'idle', explanation: 'This application has not been deployed yet.' },
  failed: { label: 'Deployment failed', tone: 'bad', explanation: 'The deployment did not succeed, and no earlier version is running.' },
  unhealthy: { label: 'Unhealthy', tone: 'warning', explanation: 'The application keeps restarting or reports a problem.' },
  silent: { label: 'Not answering', tone: 'bad', explanation: 'The application is running, but its page does not open. A restart often helps.' },
  offline: { label: 'Offline', tone: 'bad', explanation: 'The application should be running, but it is not.' },
  unknown: { label: 'Unknown', tone: 'warning', explanation: 'Docker does not answer, so the state of the application is not known.' }
};

export function describeStatus(key: AppStatusKey): AppStatus {
  return { key, ...STATUSES[key] };
}

export function isInProgress(service: Pick<HostedService, 'latest'>) {
  return service.latest?.status === 'queued' || service.latest?.status === 'building';
}

/** True when an update failed while the previous version kept running. */
export function hasFailedUpdate(service: HostedService) {
  return Boolean(service.current && service.latest?.status === 'failed' && service.latest.id !== service.current.id
    && Date.parse(service.latest.createdAt) > Date.parse(service.current.createdAt));
}

export function getServiceStatus(service: HostedService): AppStatus {
  if (isInProgress(service)) {
    return describeStatus(service.current?.status === 'running' ? 'updating' : 'building');
  }
  if (!service.current) {
    return describeStatus(service.latest?.status === 'failed' ? 'failed' : 'not-deployed');
  }
  if (service.current.status === 'stopped') {
    return describeStatus('stopped');
  }

  switch (service.runtime?.state) {
    case 'running': return describeStatus('running');
    case 'starting': return describeStatus('starting');
    case 'unhealthy':
    case 'restarting': return describeStatus('unhealthy');
    case 'stopped':
    case 'missing': return describeStatus('offline');
    default: return describeStatus('unknown');
  }
}

/** The status that matters most decides how the whole project is shown. */
const PRIORITY: AppStatusKey[] = ['updating', 'building', 'failed', 'offline', 'unhealthy', 'starting', 'unknown', 'running', 'stopped', 'not-deployed'];

export function getProjectStatus(project: Pick<HostedProject, 'services' | 'answering'>): AppStatus {
  const keys = project.services.map((service) => getServiceStatus(service).key);
  const key = PRIORITY.find((candidate) => keys.includes(candidate)) ?? 'not-deployed';
  return describeStatus(key === 'running' && project.answering === false ? 'silent' : key);
}

export function needsAttention(project: HostedProject) {
  return ['failed', 'offline', 'unhealthy', 'silent'].includes(getProjectStatus(project).key) || project.services.some(hasFailedUpdate);
}

export const STAGE_LABELS: Record<DeploymentStage, string> = {
  preparing: 'Preparing files',
  installing: 'Installing dependencies',
  building: 'Building application',
  starting: 'Starting application',
  checking: 'Checking application health',
  ready: 'Ready'
};

/** The address to pass on: the one that works for everybody the project is open to. */
export function primaryAddress({ addresses, visibility }: Pick<HostedProject, 'addresses' | 'visibility'>) {
  return (visibility === 'public' ? addresses.public[0] : visibility === 'network' ? addresses.network[0] : null) ?? addresses.local;
}

export function describeAppType(project: Pick<HostedProject, 'services' | 'sourceType'>) {
  const names = [...new Set(project.services.map((service) => service.framework).filter((name): name is string => Boolean(name)))];
  if (names.length > 0) {
    return names.slice(0, 2).join(' and ');
  }
  return project.sourceType === 'image' ? 'Docker image' : project.services.every((service) => service.kind === 'worker') ? 'Background worker' : 'Web application';
}
