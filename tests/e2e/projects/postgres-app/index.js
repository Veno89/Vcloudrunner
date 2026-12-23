import { createServer } from 'node:http';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
await pool.query('create table if not exists visits (id serial primary key)');

createServer(async (request, response) => {
  if (request.url === '/add') await pool.query('insert into visits default values');
  const { rows } = await pool.query('select count(*)::int as visits, (select ssl from pg_stat_ssl where pid = pg_backend_pid()) as ssl from visits');
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(rows[0]));
}).listen(process.env.PORT);
