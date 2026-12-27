import express from 'express';

const app = express();
app.get('/', (_request, response) => response.json({ version: 1, user: process.getuid() }));
app.get('/crash', () => process.exit(1));

// For the isolation test: what can this application reach?
app.get('/probe', async (request, response) => {
  try {
    const answer = await fetch(request.query.url, { headers: { host: request.query.host ?? 'localhost' }, signal: AbortSignal.timeout(3_000) });
    response.send(String(answer.status));
  } catch (error) {
    response.send(error.cause?.code ?? error.name);
  }
});

app.get('/who', (request, response) => response.json({ address: request.headers['x-forwarded-for'], name: request.headers['x-forwarded-host'], scheme: request.headers['x-forwarded-proto'] }));

let scheduled = 'nothing yet';
app.all('/api/cron', (request, response) => {
  if (request.headers.authorization !== `Bearer ${process.env.CRON_SECRET}`) return response.status(401).end();
  scheduled = `${request.method} ${request.headers['x-forwarded-proto']} ${request.headers['x-vcloudrunner-internal'] ?? 'clean'}`;
  return response.send('done');
});
app.get('/scheduled', (_request, response) => response.send(scheduled));

const server = app.listen(process.env.PORT);

process.on('SIGTERM', () => {
  console.log('stopping cleanly');
  server.close(() => process.exit(0));
});
console.log(`listening, password is ${process.env.API_PASSWORD}`);
