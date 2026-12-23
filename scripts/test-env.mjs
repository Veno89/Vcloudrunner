// Baseline environment for unit tests, loaded with --import before any app module.
// Values are placeholders: unit tests must never talk to a real database or queue.
const defaults = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://postgres:postgres@localhost:5432/vcloudrunner_test',
  REDIS_URL: 'redis://localhost:6379',
  ENCRYPTION_KEY: '12345678901234567890123456789012'
};

for (const [key, value] of Object.entries(defaults)) {
  process.env[key] ??= value;
}
