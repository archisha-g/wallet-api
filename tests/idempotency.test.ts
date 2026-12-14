import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { openDb } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { setup } from './helpers.js';

async function fixture(t: TestContext) {
  const { app, db, path, create, deposit } = setup(t);
  const { id: from } = await create();
  const { id: to } = await create();
  assert.equal((await deposit(from, 100)).statusCode, 200);

  function post(url: string, payload: object, key?: string) {
    return app.inject({
      method: 'POST', url, payload,
      headers: key === undefined ? {} : { 'Idempotency-Key': key },
    });
  }
  function send(amount: number, key?: string) {
    return post('/transfers', { from, to, amount }, key);
  }
  function balances() {
    const balance = db.prepare<[string], { balance: number }>('SELECT balance FROM accounts WHERE id = ?');
    return [balance.get(from)?.balance, balance.get(to)?.balance];
  }
  return { db, path, from, to, post, send, balances, deposit };
}

for (const key of ['', 'k'.repeat(256)]) {
  test(`rejects a ${key.length}-character key before database access on both routes`, async t => {
    const { db, from, send, post, balances } = await fixture(t);
    const transaction = t.mock.method(db, 'transaction');
    const prepare = t.mock.method(db, 'prepare');
    const responses = [
      await post('/accounts/' + from + '/deposits', { amount: 10 }, key),
      await send(10, key),
    ];
    for (const response of responses) {
      assert.equal(response.statusCode, 400);
      assert.equal(response.json().error.code, 'VALIDATION_ERROR');
    }
    assert.equal(transaction.mock.callCount(), 0);
    assert.equal(prepare.mock.callCount(), 0);
    assert.deepEqual(db.prepare('SELECT * FROM idempotency_keys').all(), []);
    assert.deepEqual(balances(), [100, 0]);
  });
}

test('a 255-character key is accepted and replays the original response', async t => {
  const { send, balances } = await fixture(t);
  const key = 'k'.repeat(255);
  const first = await send(10, key);
  assert.equal(first.statusCode, 200);
  assert.equal((await send(10, key)).body, first.body);
  assert.deepEqual(balances(), [90, 10]);
});

test('a retry with reordered fields replays the original transfer exactly once', async t => {
  const { db, from, to, send, post, balances } = await fixture(t);
  const first = await send(40, 'payment');
  assert.equal(first.statusCode, 200);
  const retry = await post('/transfers', { amount: 40, to, from }, 'payment');
  assert.equal(retry.statusCode, first.statusCode);
  assert.equal(retry.body, first.body);
  assert.deepEqual(balances(), [60, 40]);
  assert.deepEqual(db.prepare("SELECT amount FROM ledger_entries WHERE kind = 'transfer'").all(),
    [{ amount: 40 }]);

  const canonical = JSON.stringify({ body: { amount: 40, from, to }, params: {} });
  assert.deepEqual(db.prepare('SELECT request_hash FROM idempotency_keys').get(), {
    request_hash: createHash('sha256').update(canonical).digest('hex'),
  });
});

test('a changed amount produces a conflict and preserves the first response', async t => {
  const { send, balances } = await fixture(t);
  const first = await send(40, 'payment');
  const conflict = await send(41, 'payment');
  assert.equal(conflict.statusCode, 422);
  assert.equal(conflict.json().error.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.ok(conflict.json().error.message);
  assert.equal((await send(40, 'payment')).body, first.body);
  assert.deepEqual(balances(), [60, 40]);
});

test('insufficient funds stays refused after a top-up, while a fresh key succeeds', async t => {
  const { send, balances, deposit, from } = await fixture(t);
  const refused = await send(101, 'first');
  assert.equal(refused.statusCode, 422);
  assert.equal(refused.json().error.code, 'INSUFFICIENT_FUNDS');
  assert.equal((await deposit(from, 1)).statusCode, 200);
  const retry = await send(101, 'first');
  assert.equal(retry.statusCode, 422);
  assert.equal(retry.body, refused.body);
  assert.deepEqual(balances(), [101, 0]);
  assert.equal((await send(101, 'second')).statusCode, 200);
  assert.deepEqual(balances(), [0, 101]);
});

test('without a key both requests move money', async t => {
  const { db, send, balances } = await fixture(t);
  assert.equal((await send(40)).statusCode, 200);
  assert.equal((await send(40)).statusCode, 200);
  assert.deepEqual(balances(), [20, 80]);
  assert.deepEqual(db.prepare('SELECT * FROM idempotency_keys').all(), []);
});

test('deposit keys include path parameters and are independent of transfer keys', async t => {
  const { from, to, send, post, balances } = await fixture(t);
  const url = '/accounts/' + from + '/deposits';
  const first = await post(url, { amount: 10 }, 'shared');
  assert.equal(first.statusCode, 200);
  assert.equal((await send(20, 'shared')).statusCode, 200);
  const retry = await post(url, { amount: 10 }, 'shared');
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.body, first.body);
  const conflict = await post('/accounts/' + to + '/deposits', { amount: 10 }, 'shared');
  assert.equal(conflict.statusCode, 422);
  assert.equal(conflict.json().error.code, 'IDEMPOTENCY_KEY_REUSED');
  assert.deepEqual(balances(), [90, 20]);
});

test('neither schema nor service validation consumes a key', async t => {
  const { from, post, send, db } = await fixture(t);
  assert.equal((await send(0, 'correctable')).statusCode, 400);
  const same = await post('/transfers', { from, to: from, amount: 1 }, 'correctable');
  assert.equal(same.statusCode, 400);
  assert.deepEqual(db.prepare('SELECT * FROM idempotency_keys').all(), []);
  assert.equal((await send(1, 'correctable')).statusCode, 200);
});

test('failure to save a response rolls back the movement and ledger entry', async t => {
  const { db, send, balances } = await fixture(t);
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON idempotency_keys BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await send(40, 'payment')).statusCode, 500);
  assert.deepEqual(balances(), [100, 0]);
  assert.deepEqual(db.prepare("SELECT * FROM ledger_entries WHERE kind = 'transfer'").all(), []);
  db.exec('DROP TRIGGER fail');
  assert.equal((await send(40, 'payment')).statusCode, 200);
  assert.deepEqual(balances(), [60, 40]);
});

test('a separate connection can replay a deposit from the database', async t => {
  const { from, path, post, balances } = await fixture(t);
  const url = '/accounts/' + from + '/deposits';
  const first = await post(url, { amount: 10 }, 'deposit');
  assert.equal(first.statusCode, 200);
  const other = openDb(path);
  const app = buildApp(other);
  try {
    const retry = await app.inject({
      method: 'POST', url, payload: { amount: 10 }, headers: { 'idempotency-key': 'deposit' },
    });
    assert.equal(retry.statusCode, 200);
    assert.equal(retry.body, first.body);
    assert.deepEqual(balances(), [110, 0]);
  } finally {
    await app.close();
    other.close();
  }
});
