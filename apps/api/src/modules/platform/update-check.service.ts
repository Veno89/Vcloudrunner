import type { HostMetrics } from '@vcloudrunner/shared-types';

const REPOSITORY = 'https://api.github.com/repos/Veno89/Vcloudrunner';
const FIRST_AFTER_MS = 5 * 60_000;
const EVERY_MS = 24 * 60 * 60_000;
const TIMEOUT_MS = 15_000;

const REMIND_AFTER_DAYS = 30;

/**
 * The day of the last look for security fixes, when it is too long ago. Database, proxy and tunnel are programs of
 * others, and their fixes only arrive with "Update", also when Vcloudrunner itself has nothing new.
 */
export function findOverdueFixes(host: Pick<HostMetrics, 'programsCheckedAt'> | null, now = Date.now()): string | null {
  const checkedAt = host?.programsCheckedAt;
  return checkedAt && now - Date.parse(checkedAt) > REMIND_AFTER_DAYS * 24 * 60 * 60_000 ? checkedAt : null;
}

export interface NewVersion {
  id: string;
  title: string;
  date: string;
}

/**
 * Asks GitHub once a day whether there is a newer version. Only one that passed its tests counts, the same
 * rule that the launcher has. Nothing about this computer is sent, and nothing is installed.
 */
export class UpdateCheckService {
  private timer: NodeJS.Timeout | null = null;
  private newest: NewVersion | null = null;

  constructor(
    private readonly logger: { warn(details: Record<string, unknown>, message: string): void },
    private readonly load: (path: string) => Promise<unknown> = async (path) => {
      const answer = await fetch(`${REPOSITORY}${path}`, { headers: { 'user-agent': 'Vcloudrunner-update', accept: 'application/vnd.github+json' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!answer.ok) throw new Error(`GitHub answered with error ${answer.status}`);
      return answer.json();
    }
  ) {}

  start() {
    const plan = (delay: number) => {
      this.timer = setTimeout(() => {
        plan(EVERY_MS);
        this.check().catch((error: unknown) => this.logger.warn({ message: error instanceof Error ? error.message : String(error) }, 'new versions could not be checked'));
      }, delay);
      this.timer.unref();
    };
    plan(FIRST_AFTER_MS);
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
  }

  async check() {
    const commit = await this.load('/commits/main') as { sha?: string; commit?: { message?: string; committer?: { date?: string } } };
    if (!/^[0-9a-f]{40}$/.test(commit.sha ?? '')) return;
    const { check_runs: all = [] } = await this.load(`/commits/${commit.sha}/check-runs`) as { check_runs?: Array<{ name?: string; status: string; conclusion: string | null }> };
    // The weekly search for security holes says nothing about whether a version works.
    const runs = all.filter((run) => !run.name?.startsWith('security'));
    const passed = runs.length > 0 && runs.every((run) => run.status === 'completed' && ['success', 'skipped', 'neutral'].includes(run.conclusion ?? ''));
    if (passed) this.newest = { id: commit.sha!, title: (commit.commit?.message ?? '').split('\n')[0]!.slice(0, 200), date: (commit.commit?.committer?.date ?? '').slice(0, 10) };
  }

  /** Null when the installed version is the newest one, or is not known. */
  findNewer(host: Pick<HostMetrics, 'programVersion' | 'skippedVersion'> | null): NewVersion | null {
    return this.newest && host?.programVersion && ![host.programVersion, host.skippedVersion].includes(this.newest.id) ? this.newest : null;
  }
}
