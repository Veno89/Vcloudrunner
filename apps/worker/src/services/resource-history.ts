const INTERVAL_MS = 5 * 60_000;
const KEEP_DAYS = 14;

interface ProjectSample {
  projectId: string;
  cpuPercent: number | null;
  memoryBytes: number;
}

/** Remembers how much each project uses, so growth over days becomes visible. */
export class ResourceHistory {
  private lastSampleAt = 0;

  constructor(
    private readonly sample: () => Promise<ProjectSample[]>,
    private readonly store: (samples: ProjectSample[], keepDays: number) => Promise<void>,
    private readonly now: () => number = Date.now
  ) {}

  async recordIfDue() {
    if (this.now() - this.lastSampleAt < INTERVAL_MS) {
      return;
    }
    this.lastSampleAt = this.now();
    await this.store(await this.sample(), KEEP_DAYS);
  }
}
