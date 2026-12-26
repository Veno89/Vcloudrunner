import { describe, expect, it } from 'vitest';

import { readCron } from './cron';

describe('readCron', () => {
  it('understands the usual schedules', () => {
    expect(readCron('*/15 * * * *')).toMatchObject({ intervalMinutes: 15 });
    expect(readCron('* * * * *')).toMatchObject({ intervalMinutes: 1 });
    expect(readCron('7 * * * *')).toMatchObject({ intervalMinutes: 60 });
    expect(readCron('0 */6 * * *')).toMatchObject({ intervalMinutes: 360 });
    expect(readCron('5 8 * * *')).toMatchObject({ frequency: 'daily', time: '08:05', intervalMinutes: null });
    expect(readCron('30 22 * * SUN')).toMatchObject({ frequency: 'weekly', weekday: 0, time: '22:30' });
    expect(readCron('30 22 * * 7')).toMatchObject({ weekday: 0 });
  });

  it('leaves the others to a person', () => {
    for (const text of ['0 8 1 * *', '0 8 * * 1-5', '*/25 * * * *', '0 8,20 * * *', '99 8 * * *', '@daily', '', '0 0 8 * * *']) expect(readCron(text)).toBeNull();
  });
});
