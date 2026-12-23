export interface ScheduledRequest {
  id: string;
  name: string;
  path: string;
  method: 'GET' | 'POST';
  secretSetting: string | null;
  intervalMinutes: number | null;
  frequency: 'daily' | 'weekly' | null;
  weekday: number;
  time: string | null;
  timeZone: string;
  enabled: boolean;
  nextRunAt: string | null;
  lastRunAt: string | null;
  lastStatus: number | null;
  lastError: string | null;
}

export type ScheduledRequestInput = Omit<ScheduledRequest, 'id' | 'nextRunAt' | 'lastRunAt' | 'lastStatus' | 'lastError'>;

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const INTERVALS: Array<[minutes: number, label: string]> = [[1, 'Every minute'], [5, 'Every 5 minutes'], [15, 'Every 15 minutes'], [30, 'Every 30 minutes'], [60, 'Every hour'], [360, 'Every 6 hours']];

export function describeSchedule(schedule: Pick<ScheduledRequest, 'intervalMinutes' | 'frequency' | 'weekday' | 'time'>): string {
  if (schedule.intervalMinutes) {
    return INTERVALS.find(([minutes]) => minutes === schedule.intervalMinutes)?.[1] ?? `Every ${schedule.intervalMinutes} minutes`;
  }
  return schedule.frequency === 'weekly' ? `Every ${WEEKDAYS[schedule.weekday]} at ${schedule.time}` : `Every day at ${schedule.time}`;
}
