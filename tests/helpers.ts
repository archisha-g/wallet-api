import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { openDb } from '../src/db.js';
import { buildApp } from '../src/server.js';

export function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'wallet-'));
  const path = join(dir, 'data', 'test.db');
  const db = openDb(path);
  const app = buildApp(db);
  t.after(async () => {
    await app.close();
    if (db.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  async function create() {
    const response = await app.inject({ method: 'POST', url: '/accounts' });
    assert.equal(response.statusCode, 201);
    return response.json<{ id: string; balance: number }>();
  }
  function deposit(id: string, amount: unknown) {
    return app.inject({ method: 'POST', url: '/accounts/' + id + '/deposits', payload: { amount } });
  }
  return { app, db, path, create, deposit };
}
