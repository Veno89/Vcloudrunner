import assert from 'node:assert/strict';
import test from 'node:test';

const { backupFileName, findSpareCopies, rewriteAddresses } = await import('./backups.service.js');
const { describeTask } = await import('../sources/host-agent.service.js');

test('settings of a restored copy point to the copy', () => {
  const rewrite = (value: string) => rewriteAddresses(value, { slug: 'shop', address: 'http://shop.localhost' }, { slug: 'shop-2', address: 'http://shop-2.localhost' });
  assert.equal(rewrite('http://shop.localhost/callback'), 'http://shop-2.localhost/callback');
  assert.equal(rewrite('shop.localhost'), 'shop-2.localhost');
  assert.equal(rewrite('http://svc-shop-api:3000/'), 'http://svc-shop-2-api:3000/');
  assert.equal(rewrite('https://www.example.com/shop'), 'https://www.example.com/shop');
});

test('backup files have names that sort by time and that the folder helper accepts', () => {
  const name = backupFileName({ id: '0a1b2c3d-1111-4111-8111-111111111111', madeAt: new Date('2026-03-04T05:06:07.890Z') });
  assert.equal(name, 'vcloudrunner-20260304-050607-0a1b2c3d.vcrbackup');
  assert.match(name, /^vcloudrunner-\d{8}-\d{6}-[0-9a-f]{8}\.vcrbackup$/);
});

test('a full drive gives up old automatic copies, but never the newest copy or one made by hand', () => {
  const name = (day: number) => `vcloudrunner-202601${String(day).padStart(2, '0')}-030000-0000000${day}.vcrbackup`;
  const known = new Map([[name(2), { trigger: 'manual' as const }], [name(3), { trigger: 'scheduled' as const }], [name(4), { trigger: 'scheduled' as const }]]);
  // The first one was already deleted here. The newest stays although it is an automatic one.
  assert.deepEqual(findSpareCopies([name(4), name(2), name(1), name(3)], known), [name(1), name(3)]);
  assert.deepEqual(findSpareCopies([name(4)], known), []);
  assert.deepEqual(findSpareCopies([], known), []);
});

test('work for the folder helper cannot smuggle in further lines', () => {
  assert.equal(describeTask({ id: '1', folderId: null }), 'id=1\nfolderId=\n');
  assert.equal(describeTask({ id: '1', folderId: 'f', kind: 'save-backup', fields: { name: 'a\nremove=b' } }), 'id=1\nfolderId=f\nkind=save-backup\nname=a remove=b\n');
});
