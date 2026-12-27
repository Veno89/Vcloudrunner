import { describe, expect, it } from 'vitest';

import { explainFailure } from './failure-help';

describe('failure explanations', () => {
  it.each([
    ['DEPLOYMENT_BUILD_FAILED', 'npm error `npm ci` can only install packages when your package.json and package-lock.json are in sync.', /out of date/],
    ['DEPLOYMENT_BUILD_FAILED', 'npm error gyp ERR! find Python', /compiled/],
    ['DEPLOYMENT_BUILD_FAILED', "Module not found: Can't resolve './Header'", /missing/],
    ['DEPLOYMENT_BUILD_FAILED', 'src/a.ts(1,2): error TS2322', /code contains an error/],
    ['DEPLOYMENT_NOT_READY', 'connect ECONNREFUSED 127.0.0.1:5432', /database/],
    ['DEPLOYMENT_NOT_READY', 'Error: JWT_SECRET is required', /setting is missing/],
    ['DEPLOYMENT_NOT_READY', 'Error: connect EHOSTUNREACH 192.168.1.10:5432 - Local (10.213.4.3:51234)', /device in your home/],
    ['DEPLOYMENT_OUT_OF_MEMORY', '', /more memory/],
    ['SOMETHING_NEW', 'odd', /failed/]
  ])('%s: %s', (code, message, title) => {
    const help = explainFailure(code, message);
    expect(help.title).toMatch(title);
    expect(help.steps.length).toBeGreaterThan(0);
    expect(help.actions.length).toBeGreaterThan(0);
  });

  it('also looks at the output of the application', () => {
    expect(explainFailure('DEPLOYMENT_NOT_READY', 'exit code 1', 'relation "User" does not exist').title).toMatch(/no tables/);
  });
});
