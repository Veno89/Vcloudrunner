import assert from 'node:assert/strict';
import { once } from 'node:events';
import { connect, createServer, type Server, type Socket } from 'node:net';
import test from 'node:test';

import { createEdge, portOf } from './edge.js';

async function listen(server: Server, port = 0) {
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return portOf(server);
}

async function readAll(socket: Socket) {
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
}

test('passes large answers on completely, also after the visitor has finished sending', async () => {
  const body = Buffer.alloc(5_000_000, 7);
  // Reads by events: `for await` closes the whole connection at the end, before the answer.
  const target = createServer({ allowHalfOpen: true }, (socket) => {
    const question: Buffer[] = [];
    socket.on('data', (chunk) => question.push(chunk)).on('end', () => socket.end(Buffer.concat([...question, body])));
  });
  const edge = createEdge({ host: '127.0.0.1', targetPort: await listen(target), patienceMs: 0 });
  const visitor = connect({ port: await listen(edge), host: '127.0.0.1', allowHalfOpen: true });
  visitor.end('hello');
  // A slow visitor starts to read after the other side has finished.
  await new Promise((done) => setTimeout(done, 300));
  const answer = await readAll(visitor);
  assert.equal(answer.length, body.length + 5);
  assert.equal(answer.subarray(0, 5).toString(), 'hello');
  edge.close();
  target.close();
});

test('visitors wait while the proxy restarts', async () => {
  const placeholder = createServer();
  const port = await listen(placeholder);
  placeholder.close();
  await once(placeholder, 'close');

  const edge = createEdge({ host: '127.0.0.1', targetPort: port, patienceMs: 5_000 });
  const visitor = connect({ port: await listen(edge), host: '127.0.0.1' });
  visitor.write('hello');
  await new Promise((done) => setTimeout(done, 400));
  const target = createServer((socket) => socket.once('data', (data) => socket.end(`late ${String(data)}`)));
  await listen(target, port);
  assert.equal((await readAll(visitor)).toString(), 'late hello');
  edge.close();
  target.close();
});

test('a port that no application uses is closed at once, and a lost connection ends on both sides', async () => {
  const placeholder = createServer();
  const port = await listen(placeholder);
  placeholder.close();
  await once(placeholder, 'close');
  const unused = createEdge({ host: '127.0.0.1', targetPort: port, patienceMs: 0 });
  const refused = connect({ port: await listen(unused), host: '127.0.0.1' }).on('error', () => undefined);
  await once(refused, 'close');
  unused.close();

  let accepted: Socket | undefined;
  const target = createServer((socket) => { accepted = socket.on('error', () => undefined); });
  const edge = createEdge({ host: '127.0.0.1', targetPort: await listen(target), patienceMs: 0 });
  const visitor = connect({ port: await listen(edge), host: '127.0.0.1' });
  await once(target, 'connection');
  visitor.destroy();
  await once(accepted!, 'close');
  edge.close();
  target.close();
});

test('a guarded port lets nobody through while it is closed or nobody answers', async () => {
  const target = createServer((socket) => socket.end('hello')).listen(0, '127.0.0.1');
  await once(target, 'listening');
  let answer: () => Promise<boolean> = async () => true;
  const edge = createEdge({ host: '127.0.0.1', targetPort: portOf(target), patienceMs: 0, isOpen: () => answer() }).listen(0, '127.0.0.1');
  await once(edge, 'listening');
  const visit = async () => {
    const socket = connect(portOf(edge), '127.0.0.1');
    let text = '';
    socket.on('data', (part) => { text += part; }).on('error', () => undefined);
    await once(socket, 'close');
    return text;
  };
  try {
    assert.equal(await visit(), 'hello');
    answer = async () => false;
    assert.equal(await visit(), '');
    answer = async () => { throw new Error('the platform is starting'); };
    assert.equal(await visit(), '');
  } finally {
    edge.close();
    target.close();
  }
});
