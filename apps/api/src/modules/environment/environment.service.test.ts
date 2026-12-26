import assert from 'node:assert/strict';
import test from 'node:test';

import { createTestDatabase } from '../../test/database.js';
import { EnvironmentService } from './environment.service.js';

test('exported settings are the same after importing them again', async () => {
  const database = await createTestDatabase();
  try {
    const { id: userId } = await database.addUser();
    const from = await database.addProject(userId, 'from');
    const to = await database.addProject(userId, 'to');
    const settings = new EnvironmentService(database.db);
    const values = { PORT: '3000', KEY: '-----BEGIN KEY-----\nabc=\n-----END KEY-----\n', FOLDER: 'C:\\new "folder"', EMPTY: '', NOTE: 'a # b' };
    for (const [key, value] of Object.entries(values)) {
      await settings.upsert(from.id, key, value);
    }

    assert.deepEqual(await settings.importFromEnvFile(to.id, await settings.exportAsEnvFile(from.id)), { imported: 5, skipped: 0 });
    assert.deepEqual(Object.fromEntries((await settings.list(to.id)).map(({ key, value }) => [key, value])), values);

    // As people write it. The value that is there already is replaced.
    assert.deepEqual(await settings.importFromEnvFile(to.id, '# Web\nPORT=4000 # changed\nexport TOKEN = abc\n# OFF=1\nnonsense\n'), { imported: 2, skipped: 1 });
    const { PORT, TOKEN, OFF } = Object.fromEntries((await settings.list(to.id)).map(({ key, value }) => [key, value]));
    assert.deepEqual([PORT, TOKEN, OFF], ['4000', 'abc', undefined]);
  } finally {
    await database.close();
  }
});
