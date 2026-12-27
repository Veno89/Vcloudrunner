import { describe, expect, it } from 'vitest';

import { checkCapacity, type CapacitySource } from './capacity';

const GB = 1024 ** 3;

function capacity(input: { docker?: number; used?: number; committed?: number; free?: number; disk?: number } = {}): CapacitySource {
  return {
    committedBytes: input.committed ?? 0,
    host: { computerName: 'PC', operatingSystem: 'Windows 11', cpuPercent: 5, memoryTotalBytes: 32 * GB, memoryFreeBytes: input.free ?? 12 * GB, diskTotalBytes: 500 * GB, diskFreeBytes: input.disk ?? 200 * GB, lanAddresses: [] },
    system: { docker: { version: '29', cpus: 8, memoryBytes: input.docker ?? 16 * GB, operatingSystem: '' }, apps: { cpuPercent: 0, memoryBytes: input.used ?? GB }, disk: { totalBytes: 1000 * GB, freeBytes: 900 * GB }, access: { homeNetwork: false, tunnel: 'off', wall: true }, sampledAt: '' }
  };
}

const ids = (source: CapacitySource, planned: number[]) => checkCapacity(source, planned).map((warning) => `${warning.id}/${warning.level}`);

describe('checkCapacity', () => {
  it('says nothing when there is enough room', () => {
    expect(ids(capacity(), [512])).toEqual([]);
  });

  it('refuses a limit above what Docker may use', () => {
    expect(ids(capacity({ docker: GB }), [2048])).toEqual(['too-large/error']);
  });

  it('warns about measured use before it warns about added-up limits', () => {
    expect(ids(capacity({ used: 14 * GB }), [1024])).toEqual(['memory/warning']);
    expect(checkCapacity(capacity({ committed: 24 * GB }), [1024])[0]!.title).toMatch(/together/);
  });

  it('uses the smaller of both disks and reports low host memory', () => {
    expect(ids(capacity({ free: GB, disk: 8 * GB }), [512])).toEqual(['host-memory/warning', 'disk/warning']);
    expect(ids(capacity({ disk: GB }), [512])).toEqual(['disk/error']);
  });

  it('works while Docker or the helper is not reachable', () => {
    expect(ids({ host: null, system: null, committedBytes: 0 }, [512])).toEqual([]);
  });
});
