import { parseEnvText } from '@vcloudrunner/project-analyzer';
import ignore, { type Ignore } from 'ignore';

const EXAMPLE_ENV = /^\.?env\.(example|sample|template|dist|defaults)$|^\.env\.local\.example$|^example\.env$/i;
const ENV_FILE = /^\.env(\..+)?$|^\.envrc$/i;
/** Later files override earlier ones, as in most frameworks. */
const IMPORTED_ENV_FILES = ['.env', '.env.production', '.env.local', '.env.production.local'];
const PRIVATE_FILE = /^(id_(rsa|dsa|ecdsa|ed25519)|\.netrc|\.pgpass|\.git-credentials|credentials\.json|service-account.*\.json)$|\.(pem|pfx|p12|key|keystore|jks|kdbx|ppk)$/i;
const NEVER_NEEDED = new Set(['node_modules', '.git', '.hg', '.svn', '.next', '.nuxt', '.turbo', '.cache', '.venv', 'venv', '__pycache__', '.idea', '.vs']);
const NEVER_NEEDED_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const MAX_ENV_BYTES = 256 * 1024;

export type FileDecision = 'keep' | 'ignored' | 'private' | 'environment';

/**
 * Decides which files of a project folder become part of a deployment. Secrets are kept out of
 * the copy even when a project does not ignore them.
 */
export class SnapshotFilter {
  private readonly rules = new Map<string, Ignore>();
  private readonly environment = new Map<string, Record<string, string>>();
  readonly counts = { ignored: 0, private: 0 };
  readonly privateFiles: string[] = [];

  addIgnoreFile(path: string, content: string) {
    const directory = path.includes('/') ? path.slice(0, path.lastIndexOf('/') + 1) : '';
    this.rules.set(directory, ignore().add(content));
  }

  decide(path: string): FileDecision {
    const parts = path.split('/');
    const name = parts.at(-1)!;

    if (parts.slice(0, -1).some((part) => NEVER_NEEDED.has(part)) || NEVER_NEEDED_FILES.has(name)) {
      this.counts.ignored += 1;
      return 'ignored';
    }
    if (ENV_FILE.test(name) && !EXAMPLE_ENV.test(name)) {
      return 'environment';
    }
    if (PRIVATE_FILE.test(name)) {
      return this.withhold(path);
    }
    if (this.isIgnored(path)) {
      this.counts.ignored += 1;
      return 'ignored';
    }
    return 'keep';
  }

  withhold(path: string): 'private' {
    this.counts.private += 1;
    if (this.privateFiles.length < 20) {
      this.privateFiles.push(path);
    }
    return 'private';
  }

  /** Values from the project's own settings files, offered during review and never stored in the copy. */
  addEnvironmentFile(path: string, content: Buffer) {
    this.withhold(path);
    const name = path.split('/').at(-1)!;
    if (!IMPORTED_ENV_FILES.includes(name) || content.length > MAX_ENV_BYTES) {
      return;
    }
    this.environment.set(path, Object.fromEntries(
      parseEnvText(content.toString('utf8')).filter((entry) => !entry.commented).map((entry) => [entry.key, entry.value])
    ));
  }

  environmentValues(): Record<string, string> {
    const order = (path: string) => IMPORTED_ENV_FILES.indexOf(path.split('/').at(-1)!) - (path.includes('/') ? 10 : 0);
    return Object.assign({}, ...[...this.environment.entries()].sort(([left], [right]) => order(left) - order(right)).map(([, values]) => values));
  }

  private isIgnored(path: string): boolean {
    let ignored = false;
    const parts = path.split('/');

    // Rules closer to the file win, exactly as in Git.
    for (let depth = 0; depth < parts.length; depth += 1) {
      const directory = depth === 0 ? '' : `${parts.slice(0, depth).join('/')}/`;
      const result = this.rules.get(directory)?.test(path.slice(directory.length));
      if (result?.ignored) {
        ignored = true;
      } else if (result?.unignored) {
        ignored = false;
      }
    }

    return ignored;
  }
}

/** Files the analyzer may want to read. Everything else is only known by its path. */
export function isAnalysisFile(path: string) {
  const name = path.split('/').at(-1)!;
  return path.split('/').length <= 6 && (
    /^(package\.json|pnpm-workspace\.yaml|\.nvmrc|\.node-version|dockerfile|(docker-)?compose\.ya?ml|vercel\.json|netlify\.toml|requirements\.txt|pyproject\.toml|schema\.prisma)$/i.test(name)
    || EXAMPLE_ENV.test(name)
    || /^(next|vite|nuxt|astro|svelte)\.config\.[cm]?[jt]s$/.test(name)
    || /^(server|index|main|app)\.[cm]?[jt]s$/.test(name)
    || /^netlify\/functions\//.test(path)
    // Where projects usually check their own settings and connections.
    || /^(env|config|db|database|middleware|proxy)\.[cm]?[jt]s$/.test(name)
  );
}
