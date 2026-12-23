import assert from 'node:assert/strict';
import test from 'node:test';

await import('../test/worker-test-env.js');
const { gitEnvironment, readBranchHead } = await import('./git.js');

test('access tokens are only sent to GitHub, and never on the command line', async () => {
  assert.match(gitEnvironment('https://github.com/a/b', 'tok').GIT_CONFIG_VALUE_0!, /^Authorization: Basic /);
  assert.equal(gitEnvironment('https://github.com.evil.example/a/b', 'tok').GIT_CONFIG_VALUE_0, undefined);
  assert.equal(gitEnvironment('https://git.example.com/a', 'tok').GIT_CONFIG_VALUE_0, undefined);
  let args: string[] = [];
  await readBranchHead(async (_command, list) => { args = list; }, { repositoryUrl: 'https://github.com/a/b', branch: 'main', accessToken: 'tok' });
  assert.deepEqual(args, ['ls-remote', '--', 'https://github.com/a/b', 'refs/heads/main']);
});

test('the newest commit of a branch is read', async () => {
  const commit = 'a'.repeat(40);
  const head = (line: string) => readBranchHead(async (_command, _args, options) => { options?.onLine?.(line); }, { repositoryUrl: 'https://x', branch: 'main' });
  assert.equal(await head(`${commit}\trefs/heads/main`), commit);
  assert.equal(await head('warning: something'), null);
});
