import assert from 'node:assert/strict';
import test from 'node:test';

import { createTestDatabase } from '../../test/database.js';
import { ProjectDatabasesRepository } from './project-databases.repository.js';

test('the answer to a change names the services that use the database now', async () => {
  const database = await createTestDatabase();
  try {
    const { id: projectId } = await database.addProject((await database.addUser()).id);
    const repository = new ProjectDatabasesRepository(database.db);

    const created = await repository.create({
      projectId, engine: 'postgres', name: 'main', status: 'ready', statusDetail: '',
      databaseName: 'db_main', username: 'user_main', encryptedPassword: 'sealed', serviceNames: ['app']
    });
    assert.deepEqual(created.serviceNames, ['app']);

    const changed = await repository.replaceServiceLinks({ projectId, databaseId: created.id, serviceNames: ['worker', 'api'] });
    assert.deepEqual(changed?.serviceNames, ['api', 'worker']);
    assert.deepEqual((await repository.listByProject(projectId))[0]?.serviceNames, ['api', 'worker']);
    assert.equal(await repository.replaceServiceLinks({ projectId, databaseId: '00000000-0000-4000-8000-000000000009', serviceNames: [] }), null);
  } finally {
    await database.close();
  }
});
