import { randomInt } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { openDb } from '../src/db.js';
import { transfer, WalletError } from '../src/wallet.js';

const { path, ids, attempts }: { path: string; ids: string[]; attempts: number } = workerData;
const db = openDb(path);
const port = parentPort!;

port.once('message', () => {
  let succeeded = 0;
  let refused = 0;
  try {
    for (let i = 0; i < attempts; i++) {
      const from = randomInt(ids.length);
      const to = (from + randomInt(1, ids.length)) % ids.length;
      try {
        transfer(db, ids[from], ids[to], randomInt(1, 5001));
        succeeded++;
      } catch (error) {
        if (!(error instanceof WalletError) || error.code !== 'INSUFFICIENT_FUNDS') throw error;
        refused++;
      }
    }
  } finally {
    db.close();
  }
  port.postMessage({ succeeded, refused });
});
port.postMessage('ready');
