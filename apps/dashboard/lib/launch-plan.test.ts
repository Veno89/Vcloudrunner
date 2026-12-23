import type { ServiceCandidate } from '@vcloudrunner/project-analyzer';
import { describe, expect, it } from 'vitest';

import { missingSettings, planSettings, resourcePresets, toLaunchSettings, toServices } from './launch-plan';

const hint = (key: string, values: object = {}) => ({ key, required: true, buildTime: false, ...values });
const analysis = (env: object[], database: object | null = { required: true, reason: '', envKey: 'DATABASE_URL' }) => ({ env, database, redis: { required: true, reason: '', envKey: 'REDIS_URL' } }) as never;

describe('settings of a new project', () => {
  const settings = planSettings({
    analysis: analysis([
      hint('DATABASE_URL', { suggestion: 'database-url' }),
      hint('JWT_SECRET', { suggestion: 'generate-secret' }),
      hint('APP_URL', { suggestion: 'app-url' }),
      hint('SMTP_HOST'),
      hint('PAYMENT_KEY'),
      hint('AI_MODEL', { required: false })
    ]),
    folderSettings: [
      { key: 'DATABASE_URL', pointsToThisComputer: true }, { key: 'APP_URL', pointsToThisComputer: true },
      { key: 'SMTP_HOST', pointsToThisComputer: false }, { key: 'EXTRA', pointsToThisComputer: false }, { key: 'LOCAL_PROXY', pointsToThisComputer: true }
    ]
  });
  const choice = Object.fromEntries(settings.map((setting) => [setting.key, setting.choice]));

  it('fills in everything that can be known', () => {
    expect(choice).toEqual({
      DATABASE_URL: 'database', JWT_SECRET: 'generated', APP_URL: 'app-url', SMTP_HOST: 'folder',
      PAYMENT_KEY: 'value', AI_MODEL: 'skip', EXTRA: 'folder', LOCAL_PROXY: 'skip'
    });
    expect(missingSettings(settings, { createDatabase: true, createRedis: false })).toEqual(['PAYMENT_KEY']);
    expect(missingSettings(settings, { createDatabase: false, createRedis: false })).toEqual(['DATABASE_URL', 'PAYMENT_KEY']);
  });

  it('never sends values of the settings file from the browser', () => {
    expect(toLaunchSettings(settings, { createDatabase: true, createRedis: false })).toEqual([
      { key: 'JWT_SECRET', from: 'generated' }, { key: 'APP_URL', from: 'app-url' }, { key: 'SMTP_HOST', from: 'folder' },
      { key: 'PAYMENT_KEY', from: 'value', value: '' }, { key: 'EXTRA', from: 'folder' }
    ]);
  });
});

it('only one service is reachable from outside, and a web page comes first', () => {
  const candidate = (id: string, kind: 'web' | 'worker', build: 'node' | 'static') => ({ id, name: id, root: '.', kind, port: 3000, volumes: [], build: { kind: build } }) as unknown as ServiceCandidate;
  const services = toServices([candidate('jobs', 'worker', 'node'), candidate('server', 'web', 'node'), candidate('client', 'web', 'static')], {});
  expect(services.map((service) => [service.name, service.exposure])).toEqual([['jobs', 'internal'], ['server', 'internal'], ['client', 'public']]);
});

it('presets leave room for other programs', () => {
  expect(resourcePresets(4 * 1024 ** 3).at(-1)?.memoryMb).toBe(1024);
  expect(resourcePresets(32 * 1024 ** 3).at(-1)?.memoryMb).toBe(4096);
});

it('Redis is filled in when a server is created, and asked for otherwise', () => {
  const settings = planSettings({ analysis: analysis([hint('REDIS_URL')], null), folderSettings: [] });
  expect(settings[0]!.choice).toBe('redis');
  expect(missingSettings(settings, { createDatabase: false, createRedis: true })).toEqual([]);
  expect(toLaunchSettings(settings, { createDatabase: false, createRedis: true })).toEqual([]);
  expect(missingSettings(settings, { createDatabase: false, createRedis: false })).toEqual(['REDIS_URL']);
});
