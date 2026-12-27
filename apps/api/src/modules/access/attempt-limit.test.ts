import assert from 'node:assert/strict';
import test from 'node:test';

import { AttemptLimit, visitorOf } from './attempt-limit.js';

test('one visitor who guesses does not lock out another one', () => {
  let now = 0;
  const limit = new AttemptLimit(3, () => now);
  assert.deepEqual([1, 2, 3, 4].map(() => limit.allows('a')), [true, true, true, false]);
  assert.equal(limit.allows('b'), true);
  now = 59_999;
  assert.equal(limit.allows('a'), false);
  now = 60_000;
  assert.equal(limit.allows('a'), true);
});

test('a household counts as one visitor, however many addresses it has', () => {
  assert.equal(visitorOf('203.0.113.9'), '203.0.113.9');
  assert.equal(visitorOf('::ffff:203.0.113.9'), '203.0.113.9');
  assert.equal(visitorOf('2001:db8:1:2:aaaa::1'), visitorOf('2001:0DB8:1:2:bbbb:cccc:dddd:eeee'));
  assert.notEqual(visitorOf('2001:db8:1:2::1'), visitorOf('2001:db8:1:3::1'));
  assert.equal(visitorOf('2001:db8::1'), '2001:db8:0:0');
});
