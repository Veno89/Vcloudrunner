import type { ScheduledRequestInput } from './schedules';

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const pad = (value: number) => String(value).padStart(2, '0');
const number = (text: string, max: number) => (/^\d{1,2}$/.test(text) && Number(text) <= max ? Number(text) : null);

/** Turns the cron text of another host into times that a person can read. Null for those that have no such form. */
export function readCron(text: string): Pick<ScheduledRequestInput, 'intervalMinutes' | 'frequency' | 'weekday' | 'time'> | null {
  const [minute, hour, day, month, weekday, more] = text.trim().toLowerCase().split(/\s+/);
  if (!minute || !hour || day !== '*' || month !== '*' || !weekday || more !== undefined) return null;
  const every = (minutes: number) => ({ intervalMinutes: minutes, frequency: null, weekday: 1, time: null });
  const step = /^\*\/(\d{1,2})$/;

  if (weekday === '*' && hour === '*') {
    if (minute === '*') return every(1);
    const minutes = Number(step.exec(minute)?.[1] ?? NaN);
    // Others would not run at even distances, for example every 25 minutes of an hour.
    return minutes > 0 && 60 % minutes === 0 ? every(minutes) : number(minute, 59) !== null ? every(60) : null;
  }
  const at = number(minute, 59);
  const hours = Number(step.exec(hour)?.[1] ?? NaN);
  if (weekday === '*' && at !== null && hours > 0 && 24 % hours === 0) return every(hours * 60);
  const clock = number(hour, 23);
  if (at === null || clock === null) return null;
  const time = `${pad(clock)}:${pad(at)}`;
  if (weekday === '*') return { intervalMinutes: null, frequency: 'daily', weekday: 1, time };
  const index = DAYS.includes(weekday) ? DAYS.indexOf(weekday) : number(weekday, 7);
  return index === null ? null : { intervalMinutes: null, frequency: 'weekly', weekday: index % 7, time };
}
