import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { Worker } from 'node:worker_threads';
import { getAccount } from '../src/wallet.js';
import { setup } from './helpers.js';

test('50 simultaneous HTTP requests can spend the starting balance only once', async t => {
  const { app, create, deposit } = setup(t);
  const { id: from } = await create();
  const { id: to } = await create();
  assert.equal((await deposit(from, 1000)).statusCode, 200);

  const responses = await Promise.all(Array.from({ length: 50 }, () =>
    app.inject({ method: 'POST', url: '/transfers', payload: { from, to, amount: 100 } })
  ));
  assert.equal(responses.filter(r => r.statusCode === 200).length, 10);
  const refused = responses.filter(r => r.statusCode === 422);
  assert.equal(refused.length, 40);
  for (const response of refused) {
    assert.equal(response.json().error.code, 'INSUFFICIENT_FUNDS');
  }
  for (const [id, balance] of [[from, 0], [to, 1000]] as const) {
    const read = await app.inject({ method: 'GET', url: '/accounts/' + id });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), { id, balance });
  }
});

test('four independent writers conserve money and reconcile every account', async t => {
  const { db, path, create, deposit } = setup(t);
  const ids: string[] = [];
  for (let i = 0; i < 5; i++) {
    const { id } = await create();
    assert.equal((await deposit(id, 10_000)).statusCode, 200);
    ids.push(id);
  }

  const workers = Array.from({ length: 4 }, () =>
    new Worker(new URL('./transfer-worker.ts', import.meta.url), {
      execArgv: ['--import', 'tsx/esm'],
      workerData: { path, ids, attempts: 250 },
    })
  );
  let successes = 0;
  try {
    // Start together only after all four SQLite connections are open.
    await Promise.all(workers.map(worker => once(worker, 'message')));
    const results = await Promise.all(workers.map(async worker => {
      const result = once(worker, 'message');
      worker.postMessage('start');
      const [counts] = await result;
      return counts as { succeeded: number; refused: number };
    }));
    for (const { succeeded, refused } of results) {
      assert.equal(succeeded + refused, 250);
      successes += succeeded;
    }
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
  }

  assert.ok(successes > 0 && successes < 1000);
  assert.equal(db.prepare("SELECT COUNT(*) FROM ledger_entries WHERE kind = 'transfer'").pluck().get(), successes);
  const net = db.prepare(`
    SELECT SUM(CASE WHEN to_account = @id THEN amount ELSE -amount END)
    FROM ledger_entries WHERE to_account = @id OR from_account = @id
  `).pluck();
  let total = 0;
  for (const id of ids) {
    const { balance } = getAccount(db, id);
    assert.ok(balance >= 0, 'Negative balance for ' + id);
    assert.equal(balance, net.get({ id }), 'Ledger mismatch for ' + id);
    total += balance;
  }
  assert.equal(total, 50_000);
});
