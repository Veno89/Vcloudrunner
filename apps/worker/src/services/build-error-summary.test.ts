import assert from 'node:assert/strict';
import test from 'node:test';

import { summarizeBuildError } from './build-error-summary.js';

test('prefers the stated cause over the error that wraps it', () => {
  const summary = summarizeBuildError([
    '#12 48.1 ✓ Compiled successfully in 24.8s',
    '#12 53.9 Error: Failed to collect configuration for /api/media/upload',
    '#12 53.9     at ignore-listed frames {',
    '#12 53.9   [cause]: Error: Production environment is invalid:',
    '#12 53.9   - DATABASE_URL uses sslmode=disable; production requires sslmode=verify-full',
    '#12 53.9       at <unknown> (src/lib/env.ts:351:11)',
    '#12 ERROR: process "/bin/sh" did not complete successfully: exit code: 1',
    '------',
    ' > [app 9/11] RUN build.sh:',
    'ERROR: failed to build: failed to solve'
  ]);
  assert.match(summary, /^Error: Production environment is invalid:\n\s*- DATABASE_URL uses sslmode=disable/);
  assert.doesNotMatch(summary, /at <unknown>|ignore-listed/);
});

test('finds the first real error of common tools', () => {
  assert.match(summarizeBuildError(['#9 1.0 added 10 packages', '#9 2.0 src/a.ts(3,1): error TS2322: Type string', '#9 2.1 Found 1 error.']), /^src\/a\.ts\(3,1\): error TS2322/);
  assert.match(summarizeBuildError(['#9 1.0 npm warn deprecated x@1: not supported', '#9 1.5 npm error code EUSAGE', '#9 1.5 npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.']), /^npm error `npm ci` can only install/);
});

test('falls back to the last lines', () => {
  assert.equal(summarizeBuildError(['#1 one', '#1 two', '#1 three', '#1 four']), 'two\nthree\nfour');
});
