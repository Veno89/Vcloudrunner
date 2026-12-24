import assert from 'node:assert/strict';
import test from 'node:test';

import { diffLines, type DiffLine } from './assistant-diff.js';

const short = (lines: DiffLine[]) => lines.map((line) => `${{ same: ' ', added: '+', removed: '-', gap: '~' }[line.type]}${line.text}`);
const numbers = (count: number) => Array.from({ length: count }, (_, index) => String(index + 1));

test('changes are shown with a few lines around them', () => {
  const before = numbers(20).join('\n');
  const after = before.replace('\n10\n', '\nten\nand a half\n');
  assert.deepEqual(short(diffLines(before, after)), ['~', ' 7', ' 8', ' 9', '-10', '+ten', '+and a half', ' 11', ' 12', ' 13', '~']);
  assert.deepEqual(short(diffLines('', 'a\nb\n')), ['+a', '+b']);
  assert.deepEqual(short(diffLines('a\nb\nc\n', 'b\nc\nd\n')), ['-a', ' b', ' c', '+d']);
});

test('a change that lines do not show is named', () => {
  assert.deepEqual(short(diffLines('a\n', 'a')).at(-1), '+(only line endings change)');
  assert.deepEqual(short(diffLines('a\r\nb\r\n', 'a\nc\n')).at(-1), '+(the line endings of the whole file change as well)');
  assert.deepEqual(short(diffLines('a', 'a\u202Eb')), ['-a', '+a[U+202E]b']);
});

test('nothing is lost, also when a file is replaced completely', () => {
  for (const size of [50, 3_000]) {
    const before = numbers(size).map((line) => `old ${line}`);
    const after = numbers(size).map((line) => `new ${line}`);
    const lines = diffLines(before.join('\n'), after.join('\n'));
    assert.deepEqual(lines.filter((line) => line.type === 'removed').map((line) => line.text), before);
    assert.deepEqual(lines.filter((line) => line.type === 'added').map((line) => line.text), after);
  }
});
