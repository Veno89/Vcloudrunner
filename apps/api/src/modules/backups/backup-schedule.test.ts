import assert from 'node:assert/strict';
import test from 'node:test';

import { isBackupDue, nextRun, previousRun, type BackupSchedule } from './backup-schedule.js';

const daily: BackupSchedule = { frequency: 'daily', weekday: 0, time: '03:00', timeZone: 'Europe/Stockholm' };
const at = (value: string) => Date.parse(value);
const iso = (value: number) => new Date(value).toISOString();

test('times are local, in winter and in summer', () => {
  assert.equal(iso(previousRun(daily, at('2026-01-15T12:00:00Z'))), '2026-01-15T02:00:00.000Z');
  assert.equal(iso(previousRun(daily, at('2026-07-15T12:00:00Z'))), '2026-07-15T01:00:00.000Z');
  assert.equal(iso(nextRun(daily, at('2026-07-15T12:00:00Z'))), '2026-07-16T01:00:00.000Z');
  // The night in which clocks move from 02:00 to 03:00.
  assert.equal(iso(nextRun(daily, at('2026-03-28T12:00:00Z'))), '2026-03-29T01:00:00.000Z');
  assert.equal(iso(nextRun({ ...daily, timeZone: 'America/Los_Angeles' }, at('2026-01-15T12:00:00Z'))), '2026-01-16T11:00:00.000Z');
});

test('weekly backups happen on their day', () => {
  const weekly: BackupSchedule = { ...daily, frequency: 'weekly', weekday: 1 };
  assert.equal(iso(previousRun(weekly, at('2026-01-15T12:00:00Z'))), '2026-01-12T02:00:00.000Z');
  assert.equal(iso(nextRun(weekly, at('2026-01-15T12:00:00Z'))), '2026-01-19T02:00:00.000Z');
  assert.equal(iso(previousRun(weekly, at('2026-01-12T01:00:00Z'))), '2026-01-05T02:00:00.000Z');
});

test('a missed backup is caught up, once', () => {
  const now = at('2026-01-15T18:00:00Z');
  const due = (attempts: Array<{ at: number; succeeded: boolean }>, enabledAt = 0) => isBackupDue({ schedule: daily, enabledAt, attempts, now });
  assert.equal(due([]), true);
  assert.equal(due([{ at: at('2026-01-14T02:00:00Z'), succeeded: true }]), true);
  assert.equal(due([{ at: at('2026-01-15T08:00:00Z'), succeeded: true }]), false);
  // Switching it on in the afternoon does not start one immediately.
  assert.equal(due([], at('2026-01-15T17:00:00Z')), false);
});

test('failures are tried again, but not forever', () => {
  const now = at('2026-01-15T18:00:00Z');
  const failed = (...times: string[]) => isBackupDue({ schedule: daily, enabledAt: 0, now, attempts: times.map((time) => ({ at: at(`2026-01-15T${time}:00Z`), succeeded: false })) });
  assert.equal(failed('17:30'), false);
  assert.equal(failed('16:30'), true);
  assert.equal(failed('02:00', '03:00', '04:00'), false);
});
