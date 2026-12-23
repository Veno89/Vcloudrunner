import type { PlatformOverview } from './hosting';
import { formatBytes } from './format';

const GB = 1024 ** 3;
const MB = 1024 ** 2;

export type CapacitySource = Pick<PlatformOverview, 'host' | 'system'> & { committedBytes: number };

export interface CapacityWarning {
  id: 'too-large' | 'memory' | 'host-memory' | 'disk';
  level: 'warning' | 'error';
  title: string;
  detail: string;
}

/** What the running applications may use at most, which is not what they use right now. */
export function readCapacity(overview: PlatformOverview): CapacitySource {
  const committedBytes = overview.projects
    .flatMap((project) => project.services)
    .filter((service) => service.current?.status === 'running')
    .reduce((sum, service) => sum + (service.runtime?.memoryLimitBytes ?? 0), 0);
  return { host: overview.host, system: overview.system, committedBytes };
}

/** Tells before a deployment what could go wrong on this computer, in the words of the person. */
export function checkCapacity(capacity: CapacitySource, plannedMemoryMb: number[]): CapacityWarning[] {
  const { host, system, committedBytes } = capacity;
  const warnings: CapacityWarning[] = [];
  const planned = plannedMemoryMb.reduce((sum, value) => sum + value, 0) * MB;
  const largest = Math.max(0, ...plannedMemoryMb) * MB;
  const available = system?.docker.memoryBytes ?? null;

  if (available !== null && largest > available) {
    warnings.push({
      id: 'too-large', level: 'error', title: 'The memory limit is higher than what Docker may use',
      detail: `Docker may use ${formatBytes(available)} on this computer. Choose a lower limit under Advanced.`
    });
  } else if (available !== null && (system?.apps.memoryBytes ?? 0) + planned > available * 0.85) {
    warnings.push({
      id: 'memory', level: 'warning', title: 'Memory may become tight',
      detail: `Your applications use ${formatBytes(system?.apps.memoryBytes ?? 0)} now, and this one may use up to ${formatBytes(planned)}. Docker may use ${formatBytes(available)} in total. Stop an application you do not need, or choose a lower limit.`
    });
  } else if (available !== null && committedBytes + planned > available * 1.5) {
    warnings.push({
      id: 'memory', level: 'warning', title: 'The applications together may need more memory than there is',
      detail: `That is only a problem when many are busy at the same time. Their limits add up to ${formatBytes(committedBytes + planned)} of ${formatBytes(available)}.`
    });
  }

  if (host && host.memoryFreeBytes < 1.5 * GB) {
    warnings.push({
      id: 'host-memory', level: 'warning', title: `Only ${formatBytes(host.memoryFreeBytes)} of memory are free on this computer`,
      detail: 'Building needs memory too. Close programs you do not need during the deployment.'
    });
  }

  const freeDisk = Math.min(host?.diskFreeBytes ?? Infinity, system?.disk?.freeBytes ?? Infinity);
  if (freeDisk < 10 * GB) {
    warnings.push({
      id: 'disk', level: freeDisk < 3 * GB ? 'error' : 'warning', title: `Only ${formatBytes(freeDisk)} of disk space are free`,
      detail: 'A deployment often needs several GB for a while. Settings, then Disk space, shows what can be removed.'
    });
  }

  return warnings;
}
