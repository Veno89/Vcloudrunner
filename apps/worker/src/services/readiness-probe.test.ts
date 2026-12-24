import assert from 'node:assert/strict';
import test from 'node:test';

import { ReadinessError, ReadinessProbe } from './readiness-probe.js';
import type { ContainerDetails } from './runtime/container-runtime-manager.js';

const running: ContainerDetails = {
  id: 'c1', name: 'app', running: true, restarting: false, exitCode: null, outOfMemory: false,
  restartCount: 0, startedAt: null, health: 'none', memoryLimitBytes: null
};

function createProbe(options: { answers?: string[]; details?: Array<Partial<ContainerDetails>>; lastStop?: { exitCode: number | null; outOfMemory: boolean } }) {
  let time = 0;
  const answers = [...(options.answers ?? [])];
  const details = [...(options.details ?? [])];
  const commands: string[][] = [];
  const probe = new ReadinessProbe(
    {
      inspectContainer: async () => ({ ...running, ...(details.length > 1 ? details.shift() : details[0]) }),
      readLastStop: async () => options.lastStop ?? Promise.reject(new Error('Docker does not remember')),
      exec: async (_id: string, command: string[]) => {
        commands.push(command);
        return { exitCode: 0, output: (answers.length > 1 ? answers.shift() : answers[0]) ?? '' };
      }
    } as never,
    { findProxyContainer: async () => 'proxy' },
    async (ms) => { time += ms; },
    () => time
  );
  return { probe, commands };
}

const input = { containerId: 'c1', containerName: 'app', port: 3000, timeoutMs: 10_000 };
const failure = (reason: string) => (error: unknown) => error instanceof ReadinessError && error.reason === reason;

test('waits until the application answers', async () => {
  const { probe, commands } = createProbe({ answers: ['', 'HTTP/1.1 503 Busy', 'HTTP/1.1 200 OK'] });
  await probe.waitUntilReady(input);
  assert.equal(commands.length, 3);
  assert.equal(commands[0]!.at(-1), 'http://app:3000/');
});

test('a page that does not exist still proves that the server answers', async () => {
  await createProbe({ answers: ['HTTP/1.1 404 Not Found'] }).probe.waitUntilReady(input);
  // WebSocket servers refuse ordinary requests this way.
  await createProbe({ answers: ['HTTP/1.1 426 Upgrade Required'] }).probe.waitUntilReady(input);
});

test('a chosen health path must succeed', async () => {
  await assert.rejects(createProbe({ answers: ['HTTP/1.1 404 Not Found'] }).probe.waitUntilReady({ ...input, path: '/health' }), failure('server-error'));
});

test('explains crashes, memory limits, silence and server errors', async () => {
  await assert.rejects(createProbe({ details: [{ running: false, exitCode: 1 }] }).probe.waitUntilReady(input), /exit code 1/);
  await assert.rejects(createProbe({ details: [{ restartCount: 1, outOfMemory: true }] }).probe.waitUntilReady(input), failure('out-of-memory'));
  await assert.rejects(createProbe({}).probe.waitUntilReady(input), /nothing answers on port 3000/);
  await assert.rejects(createProbe({ answers: ['HTTP/1.1 500 Error'] }).probe.waitUntilReady(input), /error 500/);
});

test('explains a crash although Docker has already restarted the application', async () => {
  const details = [{ restartCount: 1 }];
  await assert.rejects(createProbe({ details, lastStop: { exitCode: 137, outOfMemory: true } }).probe.waitUntilReady(input), failure('out-of-memory'));
  await assert.rejects(createProbe({ details, lastStop: { exitCode: 3, outOfMemory: false } }).probe.waitUntilReady(input), /exit code 3/);
  await assert.rejects(createProbe({ details }).probe.waitUntilReady(input), failure('exited'));
});

test('a background worker is ready once it keeps running', async () => {
  const { probe, commands } = createProbe({});
  await probe.waitUntilReady({ ...input, port: null });
  assert.equal(commands.length, 0);
});

test('waits for the health check of the container itself', async () => {
  await createProbe({ details: [{ health: 'starting' }, { health: 'healthy' }], answers: ['HTTP/1.1 200 OK'] }).probe.waitUntilReady(input);
  await assert.rejects(createProbe({ details: [{ health: 'unhealthy' }] }).probe.waitUntilReady(input), failure('unhealthy'));
});
