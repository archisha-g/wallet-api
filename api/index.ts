import type { IncomingMessage, ServerResponse } from 'node:http';
import { openDb } from '../src/db.js';
import { buildApp } from '../src/server.js';

let app: ReturnType<typeof buildApp> | undefined;

export default async function handler(request: IncomingMessage, response: ServerResponse) {
  if (!app) {
    const db = openDb(process.env.DB_PATH || '/tmp/wallet.db');
    app = buildApp(db);
    app.addHook('onClose', async () => db.close());
  }

  await app.ready();
  const originalUrl = request.url || '/';
  request.url = originalUrl.replace(/^\/api(?=\/|\?|$)/, '') || '/';
  // Leave Vercel's lazy request.body helper untouched so Fastify can parse the raw request stream.
  app.server.emit('request', request, response);
}
