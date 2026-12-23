import { appendFile, readFile } from 'node:fs/promises';
import express from 'express';

const kept = '/app/storage/uploads/notes.txt';
const app = express();
app.get('/', async (_request, response) => response.type('text').send(await readFile(kept, 'utf8').catch(() => '')));
app.get('/write', async (_request, response) => {
  await appendFile(kept, 'x');
  response.send('ok');
});
app.listen(process.env.PORT);
