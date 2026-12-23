import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';

import type { ProjectFiles } from './types.js';

const MAX_READ_BYTES = 512 * 1024;
const MAX_FILES = 50_000;
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', '.next', '.venv', 'venv', '__pycache__']);

export function mapProjectFiles(files: Record<string, string>): ProjectFiles {
  return {
    paths: Object.keys(files),
    async read(path) {
      return files[path] ?? null;
    }
  };
}

/** Lists a project folder on disk. Symbolic links are ignored, so nothing outside is ever read. */
export async function readProjectDirectory(directory: string): Promise<ProjectFiles> {
  const paths: string[] = [];
  const pending = [''];

  while (pending.length > 0 && paths.length < MAX_FILES) {
    const current = pending.shift()!;
    for (const entry of await readdir(join(directory, current), { withFileTypes: true })) {
      const path = current ? `${current}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRECTORIES.has(entry.name)) {
          pending.push(path);
        }
      } else if (entry.isFile()) {
        paths.push(path);
      }
    }
  }

  const known = new Set(paths);
  return {
    paths,
    async read(path) {
      if (!known.has(path)) {
        return null;
      }
      const content = await readFile(join(directory, ...path.split('/')));
      return content.length > MAX_READ_BYTES ? null : content.toString('utf8');
    }
  };
}
