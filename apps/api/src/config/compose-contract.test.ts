import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { parse } from 'yaml';

interface ComposeService {
  restart?: string;
  ports?: string[];
  volumes?: string[];
  networks?: string[] | Record<string, unknown>;
  environment?: Record<string, unknown>;
  healthcheck?: unknown;
  privileged?: boolean;
  network_mode?: string;
  security_opt?: string[];
  cap_drop?: string[];
  profiles?: string[];
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const compose = parse(readFileSync(resolve(root, 'docker-compose.yml'), 'utf8'), { merge: true }) as {
  name: string;
  services: Record<string, ComposeService>;
};
const services = Object.entries(compose.services);

test('the project name is fixed, so data is found again after the folder is renamed', () => {
  assert.equal(compose.name, 'vcloudrunner');
});

test('only one service publishes ports, on this computer by default, and it never joins other networks', () => {
  // With several networks, Docker Desktop leads ports through any of them after a restart.
  assert.deepEqual(compose.services.edge?.networks, ['platform']);
  for (const [name, service] of services) {
    for (const port of service.ports ?? []) {
      assert.equal(name, 'edge', `${name} must not publish ports`);
      assert.match(port, /^(127\.0\.0\.1:|\$\{VCR_NETWORK_BIND:-127\.0\.0\.1\}:)/);
    }
  }
});

test('only the worker can reach Docker, and nothing runs privileged', () => {
  for (const [name, service] of services) {
    const hasSocket = (service.volumes ?? []).some((volume) => volume.includes('docker.sock'));
    assert.equal(hasSocket, name === 'worker', name);
    assert.notEqual(service.privileged, true);
    assert.equal(service.network_mode, undefined);
  }
});

test('nothing has more rights than it needs, except the one that controls Docker', () => {
  for (const [name, service] of services.filter(([item]) => item !== 'worker')) {
    assert.deepEqual(service.security_opt, ['no-new-privileges:true'], name);
    assert.deepEqual(service.cap_drop, ['ALL'], name);
  }
});

test('every service comes back after a restart and reports its health', () => {
  for (const [name, service] of services) {
    assert.equal(service.restart, 'unless-stopped', name);
    if (!service.profiles) {
      assert.ok(service.healthcheck, `${name} needs a health check`);
    }
  }
});

test('hosted applications use another database server than the platform', () => {
  const environment = compose.services.api?.environment ?? {};
  assert.match(String(environment.DATABASE_URL), /@postgres:5432/);
  assert.match(String(environment.MANAGED_POSTGRES_ADMIN_URL), /@apps-postgres:5432/);
});
