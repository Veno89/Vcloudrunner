import { describe, expect, it } from 'vitest';

import { getProjectStatus, getServiceStatus, hasFailedUpdate, needsAttention } from './app-state';
import type { DeploymentSummary, HostedProject, HostedService } from './hosting';

const deployment = (status: DeploymentSummary['status'], id = 'd1', createdAt = '2026-01-01T00:00:00Z'): DeploymentSummary => ({
  id, status, stage: null, createdAt, startedAt: null, finishedAt: null, errorCode: null, errorMessage: null, canRollBack: false
});
const service = (values: Partial<HostedService>): HostedService => ({
  name: 'app', kind: 'web', exposure: 'public', framework: null, current: null, latest: null, runtime: null, ...values
});
const runtime = (state: string) => ({ state }) as HostedService['runtime'];

describe('service status', () => {
  const running = deployment('running');

  it.each([
    ['not deployed yet', service({}), 'Not deployed'],
    ['first deployment', service({ latest: deployment('building') }), 'Building'],
    ['first deployment failed', service({ latest: deployment('failed') }), 'Deployment failed'],
    ['running', service({ current: running, latest: running, runtime: runtime('running') }), 'Running'],
    ['updating', service({ current: running, latest: deployment('building', 'd2'), runtime: runtime('running') }), 'Updating'],
    ['stopped on purpose', service({ current: deployment('stopped'), latest: deployment('stopped'), runtime: runtime('stopped') }), 'Stopped'],
    ['crashing', service({ current: running, latest: running, runtime: runtime('restarting') }), 'Unhealthy'],
    ['gone', service({ current: running, latest: running, runtime: runtime('stopped') }), 'Offline'],
    ['Docker silent', service({ current: running, latest: running }), 'Unknown']
  ])('%s', (_name, input, label) => {
    expect(getServiceStatus(input).label).toBe(label);
  });

  it('a failed update keeps showing the version that still runs', () => {
    const input = service({ current: running, latest: deployment('failed', 'd2', '2026-01-02T00:00:00Z'), runtime: runtime('running') });
    expect(getServiceStatus(input).key).toBe('running');
    expect(hasFailedUpdate(input)).toBe(true);
    expect(needsAttention({ services: [input] } as HostedProject)).toBe(true);
  });
});

it('the most important service decides the status of a project', () => {
  const ok = service({ current: deployment('running'), runtime: runtime('running') });
  const bad = service({ name: 'jobs', current: deployment('running'), runtime: runtime('missing') });
  expect(getProjectStatus({ services: [ok, bad] }).key).toBe('offline');
  expect(getProjectStatus({ services: [ok, service({ current: deployment('stopped') })] }).key).toBe('running');
});
