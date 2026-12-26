import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';

import { createApiLifecycle } from './bootstrap.js';

function createLogger() {
  return {
    infos: [] as unknown[][],
    errors: [] as unknown[][],
    info(...args: unknown[]) {
      this.infos.push(args);
    },
    error(...args: unknown[]) {
      this.errors.push(args);
    }
  };
}

test('start cleans up the app when listen fails', async () => {
  const logger = createLogger();
  const exitCodes: number[] = [];
  let closeCalls = 0;

  const lifecycle = createApiLifecycle({
    env: { HOST: '127.0.0.1', PORT: 4000 },
    buildServer: () => ({
      log: logger,
      async listen() {
        throw new Error('listen failed');
      },
      async close() {
        closeCalls += 1;
      }
    }),
    exit: (code) => {
      exitCodes.push(code);
    }
  });

  await lifecycle.start();

  assert.equal(closeCalls, 1);
  assert.deepEqual(exitCodes, [1]);
  assert.equal(logger.errors.length, 1);
  assert.equal(logger.errors[0][1], 'server failed to start');
});

test('start ends with an error when the server cannot be built', async () => {
  const logger = createLogger();
  const exitCodes: number[] = [];

  const lifecycle = createApiLifecycle({
    env: { HOST: '127.0.0.1', PORT: 4000 },
    buildServer: () => {
      throw new Error('build failed');
    },
    exit: (code) => {
      exitCodes.push(code);
    },
    logger
  });

  await lifecycle.start();

  assert.deepEqual(exitCodes, [1]);
});

test('shutdown shares one cleanup path across repeated signals', async () => {
  const logger = createLogger();
  const exitCodes: number[] = [];
  let closeCalls = 0;
  let releaseClose!: () => void;
  const closeWait = new Promise<void>((resolve) => {
    releaseClose = resolve;
  });

  const lifecycle = createApiLifecycle({
    env: { HOST: '127.0.0.1', PORT: 4000 },
    buildServer: () => ({
      log: logger,
      async listen() {
        return undefined;
      },
      async close() {
        closeCalls += 1;
        await closeWait;
      }
    }),
    exit: (code) => {
      exitCodes.push(code);
    }
  });

  await lifecycle.start();

  const firstShutdown = lifecycle.shutdown('SIGTERM');
  const secondShutdown = lifecycle.shutdown('SIGINT');

  releaseClose();
  await Promise.all([firstShutdown, secondShutdown]);

  assert.equal(closeCalls, 1);
  assert.deepEqual(exitCodes, [0]);
  assert.equal(logger.infos.length, 2);
  assert.equal(logger.infos[0][1], 'received shutdown signal, draining connections');
  assert.equal(logger.infos[1][0], 'server closed gracefully');
});
