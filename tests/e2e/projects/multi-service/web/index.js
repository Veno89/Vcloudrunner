import Fastify from 'fastify';

const app = Fastify();
app.get('/', async () => ({ fromApi: await (await fetch(process.env.API_ADDRESS)).text() }));
await app.listen({ host: '0.0.0.0', port: Number(process.env.PORT) });
