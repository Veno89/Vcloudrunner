import assert from 'node:assert/strict';
import test from 'node:test';

import { createRegularCheck } from './regular-check.js';

test('applications are repaired first, and nothing after that can fail the check', async () => {
  const events: string[] = [];
  const check = createRegularCheck({
    keepOutOfHome: async () => { events.push('wall'); throw new Error('nft'); },
    reconcile: async () => { events.push('applications'); return { started: 1 }; },
    renewDatabaseCertificate: async () => { events.push('certificate'); throw new Error('no space left on device'); },
    housekeeping: [async () => { throw new Error('disk'); }, async () => { events.push('cleaned up'); }],
    logger: { info() {}, warn: (message, metadata) => { events.push(`${message}: ${String(metadata?.message)}`); } }
  });

  assert.deepEqual(await check(), { started: 1 });
  assert.deepEqual(events, [
    'wall', 'keeping applications out of the home network failed: nft', 'applications', 'certificate',
    'renewing the certificate of the application database server failed: no space left on device',
    'cleaned up', 'housekeeping failed: disk'
  ]);
});
