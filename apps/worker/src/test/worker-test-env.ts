process.env.NODE_ENV = 'test';
process.env.ENCRYPTION_KEY = '12345678901234567890123456789012';
process.env.REDIS_URL = 'redis://localhost:6379';
process.env.DATABASE_URL = 'postgres://postgres:postgres@localhost:5432/vcloudrunner';
process.env.DEPLOYMENT_LOG_MAX_ROWS_PER_DEPLOYMENT = '2000';
process.env.DEPLOYMENT_LOG_RETENTION_DAYS = '14';
