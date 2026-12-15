import { openDb } from './db.js';
import { buildApp } from './server.js';

const db = openDb(process.env.DB_PATH ?? './data/wallet.db');
const app = buildApp(db);
app.addHook('onClose', async () => db.close());

try {
  const address = await app.listen({
    port: Number(process.env.PORT ?? 3000),
    host: process.env.HOST ?? '0.0.0.0',
  });
  console.log('Wallet API listening at', address);
  process.once('SIGINT', () => app.close());
  process.once('SIGTERM', () => app.close());
} catch (error) {
  await app.close();
  throw error;
}
