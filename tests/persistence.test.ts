import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb } from '../src/db.js';
import { buildApp } from '../src/server.js';
import { setup } from './helpers.js';

test('a new app reads the deposited balance after the database is closed and reopened', async t => {
  const { app, db, path, create, deposit } = setup(t);
  const { id } = await create();
  const funded = await deposit(id, 12345);
  assert.equal(funded.statusCode, 200);
  assert.deepEqual(funded.json(), { id, balance: 12345 });
  await app.close();
  db.close();

  const reopened = openDb(path);
  const restarted = buildApp(reopened);
  try {
    const read = await restarted.inject({ method: 'GET', url: '/accounts/' + id });
    assert.equal(read.statusCode, 200);
    assert.deepEqual(read.json(), funded.json());
  } finally {
    await restarted.close();
    reopened.close();
  }
});
