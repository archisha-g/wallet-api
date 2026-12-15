import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const baseUrl = process.argv[2];
if (!baseUrl) {
  console.error('usage: node scripts/smoke.mjs <base-url>');
  process.exit(2);
}

const base = new URL(baseUrl);

async function request(path, { method = 'GET', body, key } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;
  const response = await fetch(new URL(path, base), {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return {
    status: response.status,
    contentType: response.headers.get('content-type') || '',
    text: await response.text(),
  };
}

function json(result) {
  try { return JSON.parse(result.text); }
  catch { throw new Error(`expected JSON response, got: ${result.text.slice(0, 240)}`); }
}

function expectStatus(result, status, label) {
  assert.equal(result.status, status, `${label}: unexpected status; body=${result.text}`);
}

try {
  const page = await request('/');
  expectStatus(page, 200, 'home page');
  assert.match(page.contentType, /^text\/html\b/i);

  const script = await request('/app.js');
  expectStatus(script, 200, 'app.js');
  assert.match(script.contentType, /^(text|application)\/(javascript|ecmascript)\b/i);

  const style = await request('/app.css');
  expectStatus(style, 200, 'app.css');
  assert.match(style.contentType, /^text\/css\b/i);
  console.log('ok static frontend: /, /app.js, /app.css');

  const firstAccountResponse = await request('/accounts', { method: 'POST' });
  expectStatus(firstAccountResponse, 201, 'create first account');
  const firstAccount = json(firstAccountResponse);
  assert.equal(firstAccount.balance, 0);

  const secondAccountResponse = await request('/accounts', { method: 'POST' });
  expectStatus(secondAccountResponse, 201, 'create second account');
  const secondAccount = json(secondAccountResponse);
  assert.equal(secondAccount.balance, 0);

  const depositKey = `smoke-${randomUUID()}-deposit`;
  const deposit = await request(`/accounts/${encodeURIComponent(firstAccount.id)}/deposits`, {
    method: 'POST', body: { amount: 1000 }, key: depositKey,
  });
  expectStatus(deposit, 200, 'deposit');
  assert.deepEqual(json(deposit), { id: firstAccount.id, balance: 1000 });

  const retry = await request(`/accounts/${encodeURIComponent(firstAccount.id)}/deposits`, {
    method: 'POST', body: { amount: 1000 }, key: depositKey,
  });
  expectStatus(retry, 200, 'deposit retry');
  assert.equal(retry.text, deposit.text, 'idempotent retry must return the original response body');
  const retriedBalance = await request(`/accounts/${encodeURIComponent(firstAccount.id)}?smoke=1`);
  expectStatus(retriedBalance, 200, 'balance after deposit retry');
  assert.equal(json(retriedBalance).balance, 1000, 'deposit retry must not move money twice');
  console.log('ok deposit idempotency: retry replays the same body and balance');

  const transfer = await request('/transfers', {
    method: 'POST',
    body: { from: firstAccount.id, to: secondAccount.id, amount: 400 },
    key: `smoke-${randomUUID()}-transfer`,
  });
  expectStatus(transfer, 200, 'transfer');
  const transferResult = json(transfer);
  assert.equal(transferResult.from.balance, 600);
  assert.equal(transferResult.to.balance, 400);
  assert.ok(Number.isSafeInteger(transferResult.transferId));

  const refused = await request('/transfers', {
    method: 'POST',
    body: { from: firstAccount.id, to: secondAccount.id, amount: 5000 },
    key: `smoke-${randomUUID()}-refused`,
  });
  expectStatus(refused, 422, 'insufficient-funds transfer');
  assert.equal(json(refused).error.code, 'INSUFFICIENT_FUNDS');

  const finalFirst = await request(`/accounts/${encodeURIComponent(firstAccount.id)}?smoke=1`);
  expectStatus(finalFirst, 200, 'final first account');
  assert.deepEqual(json(finalFirst), { id: firstAccount.id, balance: 600 });
  const finalSecond = await request(`/accounts/${encodeURIComponent(secondAccount.id)}?smoke=1`);
  expectStatus(finalSecond, 200, 'final second account');
  assert.deepEqual(json(finalSecond), { id: secondAccount.id, balance: 400 });
  console.log('ok transfers: 400 succeeds, 5000 is refused, balances remain 600/400');
  console.log('smoke passed');
} catch (error) {
  console.error('smoke failed:', error.message);
  process.exitCode = 1;
}
