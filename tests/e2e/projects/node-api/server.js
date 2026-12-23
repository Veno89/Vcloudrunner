import express from 'express';

const app = express();
app.get('/', (_request, response) => response.json({ version: 1, user: process.getuid() }));
app.get('/crash', () => process.exit(1));
const server = app.listen(process.env.PORT);

process.on('SIGTERM', () => {
  console.log('stopping cleanly');
  server.close(() => process.exit(0));
});
console.log(`listening, password is ${process.env.API_PASSWORD}`);
