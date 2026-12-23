import { describe, expect, it } from 'vitest';

import { describeCheck, describeContents } from './backups';

const item = (name: string, databases = 0, files = 0) => ({ projectId: name, name, databases, files, source: true });

describe('backup descriptions', () => {
  it('names a few projects and counts many', () => {
    expect(describeContents([item('Shop', 1), item('Blog', 0, 2)])).toBe('Shop, Blog, 1 database, 2 folders with files');
    expect(describeContents(['a', 'b', 'c', 'd'].map((name) => item(name)))).toBe('4 projects');
  });

  it('says what a check has proven', () => {
    expect(describeCheck(null)).toBe('Not checked yet');
    expect(describeCheck({ databases: [{ databaseName: 'x', tables: 12 }], files: 1 })).toBe('1 database with 12 tables restored as a test, 1 file read');
    expect(describeCheck({ databases: [], files: 0 })).toBe('The file is complete and readable');
  });
});
