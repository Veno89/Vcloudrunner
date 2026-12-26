import assert from 'node:assert/strict';
import test from 'node:test';

import { formatEnvValue, parseEnvText, readEnvText } from './env-file.js';

const read = (text: string) => Object.fromEntries(parseEnvText(text).filter((entry) => !entry.commented).map((entry) => [entry.key, entry.value]));

test('settings files are read as other programs read them', () => {
  assert.deepEqual(read([
    'PORT=3000 # web', 'NAME = Shop ', 'export TOKEN=abc', 'EMPTY=', 'ONLY_COMMENT= # nothing', 'COLOR=#ffaa00', 'URL=http://x/#top',
    'QUOTED="a # b" # note', "SINGLE='a\\nb'", 'LINES="a\\nb"', 'SAID="She said \\"hi\\""', 'BROKEN="never closed', 'AFTER=1'
  ].join('\r\n')), {
    PORT: '3000', NAME: 'Shop', TOKEN: 'abc', EMPTY: '', ONLY_COMMENT: '', COLOR: '#ffaa00', URL: 'http://x/#top',
    QUOTED: 'a # b', SINGLE: 'a\\nb', LINES: 'a\nb', SAID: 'She said "hi"', BROKEN: '"never closed', AFTER: '1'
  });
});

test('a key with several lines stays complete', () => {
  const key = '-----BEGIN PRIVATE KEY-----\nMIIE+/=\nabc=def\n-----END PRIVATE KEY-----\n';
  assert.deepEqual(read(`BEFORE=1\nKEY="${key}"\nAFTER=2`), { BEFORE: '1', KEY: key, AFTER: '2' });
});

test('lines that are no settings are counted', () => {
  assert.equal(readEnvText('# comment\n\nA=1\nthis is no setting\n1B=2').unreadable, 2);
});

test('every value survives being written and read again', () => {
  const values = ['simple', '', ' spaces ', 'a#b', 'a # b', 'a"b', "it's", '`x`', `"'\``, 'C:\\new\\temp', 'end\\', 'line1\nline2\n', 'a\r\nb', `mix "'\` \\n \n#`, 'postgres://u:p%40@h/db?x=1&y=2', '$HOME'];
  for (const value of values) {
    const text = `BEFORE=1\nKEY=${formatEnvValue(value)}\nAFTER=2`;
    assert.deepEqual(read(text), { BEFORE: '1', KEY: value, AFTER: '2' }, JSON.stringify(value));
  }
});
