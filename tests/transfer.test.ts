import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setup } from './helpers.js';

async function pair(t: TestContext, initial: number) {
  const { app, db, create, deposit } = setup(t);
  const { id: from } = await create();
  const { id: to } = await create();
  assert.equal((await deposit(from, initial)).statusCode, 200);

  function send(amount: unknown, sender = from, receiver = to) {
    return app.inject({
      method: 'POST', url: '/transfers', payload: { from: sender, to: receiver, amount },
    });
  }
  async function balances() {
    return Promise.all([from, to].map(async id => {
      const response = await app.inject({ method: 'GET', url: '/accounts/' + id });
      assert.equal(response.statusCode, 200);
      return response.json().balance;
    }));
  }
  const ledger = () => db.prepare('SELECT * FROM ledger_entries ORDER BY id').all();
  return { from, to, db, deposit, send, balances, ledger };
}

test('transfers 400 of 1000 and returns the matching ledger ID', async t => {
  const { from, to, db, send, balances } = await pair(t, 1000);
  const response = await send(400);
  assert.equal(response.statusCode, 200);
  const { transferId } = response.json();
  assert.ok(Number.isSafeInteger(transferId));
  assert.deepEqual(response.json(), {
    transferId, from: { id: from, balance: 600 }, to: { id: to, balance: 400 },
  });
  assert.deepEqual(await balances(), [600, 400]);
  assert.deepEqual(db.prepare(`
    SELECT id, from_account, to_account, amount FROM ledger_entries WHERE kind = 'transfer'
  `).all(), [{ id: transferId, from_account: from, to_account: to, amount: 400 }]);
});

test('refuses 101 of 100 without changing either balance or the ledger', async t => {
  const { send, balances, ledger } = await pair(t, 100);
  const before = ledger();
  const response = await send(101);
  assert.equal(response.statusCode, 422);
  assert.equal(response.json().error.code, 'INSUFFICIENT_FUNDS');
  assert.ok(response.json().error.message);
  assert.deepEqual(await balances(), [100, 0]);
  assert.deepEqual(ledger(), before);
});

test('rejects a transfer to the same account', async t => {
  const { from, send } = await pair(t, 100);
  const response = await send(10, from, from);
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, 'SAME_ACCOUNT');
});

test('checks both accounts before deciding whether funds are sufficient', async t => {
  const { from, to, send, balances } = await pair(t, 100);
  for (const response of [await send(1, 'missing', to), await send(101, from, 'missing')]) {
    assert.equal(response.statusCode, 404);
    assert.equal(response.json().error.code, 'ACCOUNT_NOT_FOUND');
  }
  assert.deepEqual(await balances(), [100, 0]);
});

test('sending the entire balance leaves zero', async t => {
  const { send, balances } = await pair(t, 100);
  assert.equal((await send(100)).statusCode, 200);
  assert.deepEqual(await balances(), [0, 100]);
});

test('invalid transfer amounts cannot move money', async t => {
  const { send, balances } = await pair(t, 100);
  for (const amount of [0, -1, 1.5, '10', Number.MAX_SAFE_INTEGER + 1]) {
    const response = await send(amount);
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, 'VALIDATION_ERROR');
  }
  assert.deepEqual(await balances(), [100, 0]);
});

test('receiver overflow rolls back the debit', async t => {
  const { send, to, deposit, balances, ledger } = await pair(t, 100);
  assert.equal((await deposit(to, Number.MAX_SAFE_INTEGER)).statusCode, 200);
  const before = ledger();
  assert.equal((await send(1)).statusCode, 400);
  assert.deepEqual(await balances(), [100, Number.MAX_SAFE_INTEGER]);
  assert.deepEqual(ledger(), before);
});

test('a failed ledger write rolls back both updates', async t => {
  const { send, db, balances, ledger } = await pair(t, 100);
  const before = ledger();
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON ledger_entries BEGIN SELECT RAISE(ABORT, 'test'); END");
  assert.equal((await send(50)).statusCode, 500);
  assert.deepEqual(await balances(), [100, 0]);
  assert.deepEqual(ledger(), before);
});
