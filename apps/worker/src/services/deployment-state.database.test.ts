import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { createTestDatabase } from '../test/database.js';

await import('../test/worker-test-env.js');
const { DeploymentStateRepository } = await import('./deployment-state.repository.js');

let database: Awaited<ReturnType<typeof createTestDatabase>>;
let repository: InstanceType<typeof DeploymentStateRepository>;
let owner: string;

before(async () => {
  database = await createTestDatabase();
  repository = new DeploymentStateRepository(database.pool);
  owner = await database.insert('users', { email: 'owner@example.com', name: 'Owner' });
});
after(() => database.close());

const addProject = (slug: string, services: string[]) => database.insert('projects', {
  user_id: owner, name: slug, slug, services: JSON.stringify(services.map((name) => ({ name, kind: 'web', exposure: 'public', sourceRoot: '.' })))
});
const deploy = async (projectId: string, serviceName: string, status: string, imageTag: string | null = null) => {
  const id = await database.insert('deployments', { project_id: projectId, service_name: serviceName, status, image_tag: imageTag });
  if (status === 'running') {
    await database.insert('containers', { deployment_id: id, container_id: `c-${id}`, image: 'x', internal_port: 3000 });
  }
  return id;
};
const statesOf = async (projectId: string) => (await database.query('select service_name, status, image_tag from deployments where project_id = $1 order by created_at, id', [projectId])).rows
  .map((row) => `${row.service_name} ${row.status} ${row.image_tag ?? '-'}`).sort();

test('a new version becomes the current one, and the address leads to it', async () => {
  const project = await addProject('shop', ['app']);
  const old = await deploy(project, 'app', 'running', 'image-1');
  const next = await deploy(project, 'app', 'building');
  assert.equal(await repository.getStatus(next), 'building');

  await repository.markRunning({ deploymentId: next, containerId: 'c-new', imageTag: 'image-2', internalPort: 8080, runtimeUrl: 'http://shop.localhost', projectId: project, projectSlug: 'shop', routeHosts: ['shop.localhost'] });

  assert.deepEqual([await repository.getStatus(old), await repository.getStatus(next)], ['superseded', 'running']);
  const route = (await repository.listAppRoutes()).find((item) => item.projectId === project);
  assert.deepEqual([route?.localHosts, route?.upstream], [['shop.localhost'], 'c-new:8080']);
  assert.equal(await repository.getStatus('00000000-0000-4000-8000-000000000009'), null);
});

test('services that the configuration no longer has are retired, and only those', async () => {
  const project = await addProject('blog', ['web', 'jobs']);
  const other = await addProject('other', ['app']);
  await deploy(project, 'web', 'running', 'web-2');
  await deploy(project, 'web', 'superseded', 'web-1');
  await deploy(project, 'app', 'running', 'app-2');
  await deploy(project, 'app', 'superseded', 'app-1');
  await deploy(project, 'app', 'failed');
  await deploy(project, 'mails', 'building', 'mails-1');
  await deploy(other, 'app', 'running', 'other-1');

  assert.deepEqual(await repository.retireRemovedServices(project), ['app']);
  assert.deepEqual(await statesOf(project), ['app failed -', 'app superseded -', 'app superseded -', 'mails building mails-1', 'web running web-2', 'web superseded web-1']);
  assert.deepEqual(await statesOf(other), ['app running other-1']);
  // Nothing is left to do the next time.
  assert.deepEqual(await repository.retireRemovedServices(project), []);
});

test('a project without a list of services keeps running', async () => {
  const project = await addProject('empty', []);
  await deploy(project, 'app', 'running', 'x');
  assert.deepEqual(await repository.retireRemovedServices(project), []);
});

test('the messages of the last three replaced versions are kept for each service', async () => {
  const project = await addProject('talkative', ['app', 'other']);
  const ids: string[] = [];
  for (let index = 0; index < 5; index += 1) ids.push(await deploy(project, 'app', 'superseded'));
  await repository.saveLogs(await deploy(project, 'other', 'superseded'), 'other');
  for (const [index, id] of ids.entries()) {
    await repository.saveLogs(id, `log ${index}`);
    await database.query("update saved_logs set saved_at = now() - ($2::int * interval '1 minute') where deployment_id = $1", [id, 10 - index]);
  }
  await repository.saveLogs(ids[4]!, 'log 4 again');
  assert.deepEqual((await database.query('select content from saved_logs order by content')).rows.map((row) => row.content), ['log 2', 'log 3', 'log 4 again', 'other']);
});
