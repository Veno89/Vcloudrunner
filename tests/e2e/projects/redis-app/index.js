import { createServer } from 'node:http';
import { Redis } from 'ioredis';

const redis = new Redis(process.env.REDIS_URL);

createServer(async (request, response) => {
  if (request.url === '/add') await redis.incr('visits');
  response.end(String(await redis.get('visits') ?? 0));
}).listen(process.env.PORT);
