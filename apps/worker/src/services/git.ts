import { env } from '../config/env.js';
import type { ProcessRunner } from './process-runner.js';

/** Credentials travel in the environment: command lines are visible to other processes. */
export function gitEnvironment(repositoryUrl: string, accessToken: string | undefined): Record<string, string> {
  const token = accessToken || env.GITHUB_TOKEN;
  return {
    GIT_TERMINAL_PROMPT: '0',
    GIT_LFS_SKIP_SMUDGE: '1',
    GIT_ALLOW_PROTOCOL: 'https:http:ssh:git',
    ...(token && repositoryUrl.startsWith('https://github.com/')
      ? {
          GIT_CONFIG_COUNT: '1',
          GIT_CONFIG_KEY_0: 'http.https://github.com/.extraheader',
          GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}`
        }
      : {})
  };
}

/** The newest commit of a branch, without downloading anything. Null when the branch does not exist. */
export async function readBranchHead(run: ProcessRunner, input: { repositoryUrl: string; branch: string; accessToken?: string }): Promise<string | null> {
  const lines: string[] = [];
  await run('git', ['ls-remote', '--', input.repositoryUrl, `refs/heads/${input.branch}`], {
    env: gitEnvironment(input.repositoryUrl, input.accessToken),
    signal: AbortSignal.timeout(30_000),
    onLine: (line) => lines.push(line)
  });
  return lines.map((line) => /^([0-9a-f]{40,64})\s/.exec(line)?.[1]).find(Boolean) ?? null;
}
