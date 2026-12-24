import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { VersionRetention } = await import('./version-retention.js');

test('deleting a project removes built and downloaded images, and nothing of other projects', async () => {
  const removed: string[] = [];
  const filters: unknown[] = [];
  const service = new VersionRetention(
    { listProjectImages: async (projectId: string) => (projectId === 'shop' ? ['vcloudrunner/shop:built', 'vcloudrunner/shop:downloaded'] : ['vcloudrunner/other:1']) } as never,
    { removeImage: async (tag) => { removed.push(tag); } },
    { listManagedContainers: async () => [] } as never,
    { remove: async () => undefined } as never,
    { listImages: async (options: unknown) => { filters.push(options); return [{ RepoTags: ['vcloudrunner/shop:built'] }, { RepoTags: null }]; } } as never
  );

  await service.removeProject('shop', { deleteData: false });
  assert.deepEqual(removed, ['vcloudrunner/shop:built', 'vcloudrunner/shop:downloaded']);
  assert.deepEqual(filters, [{ filters: { label: ['vcloudrunner.managed=true', 'vcloudrunner.project-id=shop'] } }]);
});
