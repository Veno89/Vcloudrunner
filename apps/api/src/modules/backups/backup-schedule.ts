export interface BackupSchedule {
  frequency: 'daily' | 'weekly';
  /** 0 is Sunday. Only used for weekly backups. */
  weekday: number;
  /** Local time as HH:MM. */
  time: string;
  timeZone: string;
}

const DAY_MS = 24 * 60 * 60_000;

function localParts(at: number, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric'
  }).formatToParts(at).map((part) => [part.type, Number(part.value)])) as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;
  return { ...parts, asUtc: Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) };
}

/** The moment a clock on the wall shows this time. Works across daylight saving changes. */
function toInstant(wallClockAsUtc: number, timeZone: string) {
  let instant = wallClockAsUtc;
  for (let round = 0; round < 2; round += 1) {
    instant = wallClockAsUtc - (localParts(instant, timeZone).asUtc - Math.floor(instant / 1000) * 1000);
  }
  return instant;
}

function occurrences(schedule: BackupSchedule, now: number, days: number[]) {
  const [hour, minute] = schedule.time.split(':').map(Number) as [number, number];
  const today = localParts(now, schedule.timeZone);
  return days
    .map((offset) => new Date(Date.UTC(today.year, today.month - 1, today.day, hour, minute) + offset * DAY_MS))
    .filter((day) => schedule.frequency === 'daily' || day.getUTCDay() === schedule.weekday)
    .map((day) => toInstant(day.getTime(), schedule.timeZone));
}

/** When a backup should have been made most recently. */
export function previousRun(schedule: BackupSchedule, now: number): number {
  return Math.max(...occurrences(schedule, now, [0, -1, -2, -3, -4, -5, -6, -7]).filter((at) => at <= now));
}

export function nextRun(schedule: BackupSchedule, now: number): number {
  return Math.min(...occurrences(schedule, now, [0, 1, 2, 3, 4, 5, 6, 7]).filter((at) => at > now));
}

const RETRY_AFTER_MS = 60 * 60_000;
const MAX_ATTEMPTS = 3;

/**
 * A computer at home is often off at the planned time, so a missed backup is made as soon as
 * possible. After a failure it is tried twice more, with an hour in between.
 */
export function isBackupDue(input: {
  schedule: BackupSchedule;
  enabledAt: number;
  attempts: Array<{ at: number; succeeded: boolean }>;
  now: number;
}): boolean {
  const planned = previousRun(input.schedule, input.now);
  if (planned < input.enabledAt) {
    return false;
  }
  const attempts = input.attempts.filter((attempt) => attempt.at >= planned);
  if (attempts.some((attempt) => attempt.succeeded) || attempts.length >= MAX_ATTEMPTS) {
    return false;
  }
  return attempts.every((attempt) => input.now - attempt.at >= RETRY_AFTER_MS);
}
