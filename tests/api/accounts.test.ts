import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../../src/db.js';
import { setup } from '../helpers.js';

test('an unknown route uses the shared 404 envelope', async t => {
  const { app } = setup(t);
  const response = await app.inject({ method: 'GET', url: '/unknown' });
  assert.equal(response.statusCode, 404);
  assert.deepEqual(response.json(), {
    error: { code: 'NOT_FOUND', message: 'Route not found.' },
  });
});

test('new accounts start at zero', async t => {
  const { create } = setup(t);
  const account = await create();
  assert.match(account.id, /^acc_[0-9a-f-]{36}$/);
  assert.deepEqual(account, { id: account.id, balance: 0 });
});

test('creates an account when the JSON content type has an empty body', async t => {
  const { app } = setup(t);
  const response = await app.inject({
    method: 'POST', url: '/accounts', headers: { 'content-type': 'application/json' },
  });
  assert.equal(response.statusCode, 201);
  assert.equal(response.json().balance, 0);
});

test('an empty JSON deposit body is rejected without changing the balance', async t => {
  const { app, create, db } = setup(t);
  const { id } = await create();
  const response = await app.inject({
    method: 'POST', url: `/accounts/${id}/deposits`,
    headers: { 'content-type': 'application/json' },
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, 'VALIDATION_ERROR');
  assert.deepEqual(db.prepare('SELECT balance FROM accounts WHERE id = ?').get(id), { balance: 0 });
});

test('deposits accumulate and persist with matching ledger entries', async t => {
  const { create, deposit, db, app, path } = setup(t);
  const { id } = await create();
  await deposit(id, 20);
  const response = await deposit(id, 100);
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), { id, balance: 120 });
  const read = await app.inject({ method: 'GET', url: '/accounts/' + id });
  assert.equal(read.statusCode, 200);
  assert.deepEqual(read.json(), response.json());
  db.close();
  const reopened = openDb(path);
  try {
    assert.equal(reopened.pragma('journal_mode', { simple: true }), 'wal');
    assert.equal(reopened.pragma('busy_timeout', { simple: true }), 5000);
    assert.deepEqual(reopened.prepare('SELECT balance FROM accounts').get(), { balance: 120 });
    assert.deepEqual(reopened.prepare(
      'SELECT kind, from_account, to_account, amount FROM ledger_entries ORDER BY id'
    ).all(), [20, 100].map(amount => ({ kind: 'deposit', from_account: null, to_account: id, amount })));
  } finally {
    reopened.close();
  }
});

for (const amount of [0, -5, 10.5, '100', true, null, Number.MAX_SAFE_INTEGER + 1]) {
  test('rejects amount ' + JSON.stringify(amount), async t => {
    const { create, deposit, db } = setup(t);
    const { id } = await create();
    const response = await deposit(id, amount);
    assert.equal(response.statusCode, 400);
    assert.equal(response.json().error.code, 'VALIDATION_ERROR');
    assert.ok(response.json().error.message);
    assert.deepEqual(db.prepare('SELECT balance FROM accounts').get(), { balance: 0 });
    assert.deepEqual(db.prepare('SELECT * FROM ledger_entries').all(), []);
  });
}

test('rejects fractions that would round to an integer', async t => {
  const { app, create } = setup(t);
  const { id } = await create();
  const response = await app.inject({
    method: 'POST', url: '/accounts/' + id + '/deposits',
    headers: { 'content-type': 'application/json' }, payload: '{"amount":1.00000000000000001}',
  });
  assert.equal(response.statusCode, 400);
  assert.equal(response.json().error.code, 'VALIDATION_ERROR');
});

test('unknown accounts return 404 on read and deposit', async t => {
  const { app, deposit } = setup(t);
  const read = await app.inject({ method: 'GET', url: '/accounts/acc_unknown' });
  for (const response of [read, await deposit('acc_unknown', 1)]) {
    assert.equal(response.statusCode, 404);
    assert.deepEqual(response.json(), {
      error: { code: 'ACCOUNT_NOT_FOUND', message: 'Account not found.' },
    });
  }
});

test('rejects balance overflow without a second ledger row', async t => {
  const { create, deposit, db } = setup(t);
  const { id } = await create();
  assert.equal((await deposit(id, Number.MAX_SAFE_INTEGER)).statusCode, 200);
  assert.equal((await deposit(id, 1)).statusCode, 400);
  assert.deepEqual(db.prepare('SELECT amount FROM ledger_entries').all(), [{ amount: Number.MAX_SAFE_INTEGER }]);
});

test('ledger failure rolls back the balance update', async t => {
  const { create, deposit, db } = setup(t);
  const { id } = await create();
  db.exec("CREATE TRIGGER fail BEFORE INSERT ON ledger_entries BEGIN SELECT RAISE(ABORT, 'test'); END");
  const response = await deposit(id, 100);
  assert.equal(response.statusCode, 500);
  assert.deepEqual(db.prepare('SELECT balance FROM accounts').get(), { balance: 0 });
});
