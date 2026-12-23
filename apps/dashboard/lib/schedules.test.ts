import { describe, expect, it } from 'vitest';

import { describeSchedule } from './schedules';

describe('describeSchedule', () => {
  it('says when something runs', () => {
    expect(describeSchedule({ intervalMinutes: 60, frequency: null, weekday: 0, time: null })).toBe('Every hour');
    expect(describeSchedule({ intervalMinutes: 7, frequency: null, weekday: 0, time: null })).toBe('Every 7 minutes');
    expect(describeSchedule({ intervalMinutes: null, frequency: 'daily', weekday: 0, time: '03:00' })).toBe('Every day at 03:00');
    expect(describeSchedule({ intervalMinutes: null, frequency: 'weekly', weekday: 1, time: '08:30' })).toBe('Every Monday at 08:30');
  });
});
