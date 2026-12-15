# Wallet API

A TypeScript and Fastify service for creating accounts, depositing integer paise and transferring money between accounts. SQLite stores the balances, ledger and retry responses.

## Run

From the repository root with Node.js 20+ and npm installed, run one command.

```sh
npm install && npm start
```

The server listens at `http://localhost:3000`. Open that address for the interactive wallet demo, or use the JSON API directly. Set `PORT` to change the port or `DB_PATH` to change the database file (default `./data/wallet.db`). The server creates the directory and tables on first use. There is no build step.

live demo: https://wallet-safe-ai.vercel.app (data resets when the server restarts)

## Deploy to Vercel

Import this repository into Vercel with the project root left at the repository root. Vercel serves the frontend files from `public/` and routes `/accounts`, `/transfers`, and their API requests through the Node.js function in `api/`. The browser uses the same origin for API calls, so no separate backend URL or CORS setup is needed.

The Vercel function uses `/tmp/wallet.db` so the SQLite demo can run in the serverless runtime. Vercel's function filesystem is temporary and separate across instances, so balances may reset after a cold start and concurrent requests routed to different instances do not share one database. Use a managed database and a shared transactional storage adapter before using this deployment for durable or production data. For a short-lived preview, no environment variables are required.

## Test

```sh
npm test
npm run typecheck
```

The first command runs the Node test runner through tsx. The second checks TypeScript without emitting files. Each test uses its own temporary SQLite file. HTTP tests use Fastify's `app.inject()`, so the server can stay stopped.

## API

The demo lets you create accounts, add deposits, and transfer funds. It keeps the account IDs you created in this browser so you can return after a refresh. For direct API use, run these examples in a second Bash terminal. The two account creation calls use Node to extract the returned IDs. New accounts start at zero.

```bash
base=http://localhost:3000
create_account() {
  curl -fsS -X POST "$base/accounts" |
    node -p "JSON.parse(require('node:fs').readFileSync(0, 'utf8')).id"
}
A=$(create_account)
B=$(create_account)
```

Deposit 1,000 paise into A, send 400 to B, then read both balances.

```bash
curl -sS "$base/accounts/$A/deposits" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: fund-$A" \
  -d '{"amount":1000}'

curl -sS "$base/transfers" \
  -H 'Content-Type: application/json' -H "Idempotency-Key: pay-$A" \
  -d "{\"from\":\"$A\",\"to\":\"$B\",\"amount\":400}"

curl -sS "$base/accounts/$A"
curl -sS "$base/accounts/$B"
```

A now has 600 paise and B has 400. Repeat the transfer with the same key to get the original response and leave both balances unchanged. Use a fresh key for a new payment. Without a key, each request runs independently. If supplied, `Idempotency-Key` must contain 1 to 255 characters.

| Route | Success | Response fields |
| --- | --- | --- |
| `POST /accounts` | 201 | `id`, `balance` |
| `GET /accounts/:id` | 200 | `id`, `balance` |
| `POST /accounts/:id/deposits` | 200 | `id`, `balance` |
| `POST /transfers` | 200 | `transferId` (ledger ID), `from` and `to` (each with `id` and `balance`) |

A transfer that exceeds the available balance returns HTTP 422.

```json
{"error":{"code":"INSUFFICIENT_FUNDS","message":"Insufficient balance for this transfer."}}
```

Other client errors use the same shape. Invalid amounts and self-transfers return 400, missing accounts return 404, and reusing a key with different input returns 422 (`IDEMPOTENCY_KEY_REUSED`).

## Design decisions

- **Integer paise.** Amounts must be positive safe integers. Lossless JSON parsing prevents a fraction from rounding into an integer before validation. The service also checks the amount and guards credits against exceeding `Number.MAX_SAFE_INTEGER`.
- **One writer at a time.** Each movement starts with `BEGIN IMMEDIATE` through better-sqlite3. SQLite acquires the write transaction before the account checks. Every connection uses WAL and a 5,000 ms busy timeout. Readers can continue while another connection writes. A writer that times out gets HTTP 503.
- **Conditional debit.** After checking that both account IDs exist, the service runs `UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?`. Exactly one row must change. Zero changes means insufficient funds. The database also enforces `CHECK (balance >= 0)`.
- **Ledger.** Each successful movement creates one ledger entry in the same transaction as the balance updates. A deposit has no source. A transfer records both accounts. A failed credit or ledger insert rolls back the movement. For each account, deposits plus incoming transfers minus outgoing transfers must equal its balance.
- **Idempotency.** Deposits and transfers accept an optional `Idempotency-Key`. The key is scoped to the HTTP method and route template. A SHA-256 hash covers the path parameters and body with sorted object keys. Lookup, movement and response storage share one immediate transaction. A matching retry replays the stored status and body, even if the balance has changed. A nested savepoint lets the service retain a refusal such as insufficient funds while rolling back the movement. HTTP 400 errors leave the key available for a corrected request.

## How I checked my work

The HTTP test starts 50 requests together with `Promise.all`. In a single process, the synchronous SQLite operations run one request at a time. The worker-thread test exercises real concurrency by starting four independent database connections together.

Run the smoke script against the server started by `npm start` or `npx vercel dev`:

```sh
node scripts/smoke.mjs http://localhost:3000
```

| Test file | What it checks |
| --- | --- |
| `tests/api/accounts.test.ts` | Accounts start at zero. Deposits accumulate. Invalid input, overflow and ledger failures leave balances and history intact. |
| `tests/transfer.test.ts` | Successful transfers update both balances and record one entry. Sending the full balance works. Overdrafts, missing accounts, self-transfers and failures during a credit or ledger insert are covered. |
| `tests/idempotency.test.ts` | Retries replay the original result, including a refusal after a top-up. Changed inputs conflict. Requests without a key run independently. A failure to save the response rolls back the movement. |
| `tests/concurrency.test.ts` (HTTP) | With 1,000 paise available, 50 requests for 100 yield exactly 10 successes and 40 insufficient-funds errors. The final balances are 0 and 1,000. |
| `tests/concurrency.test.ts` (workers) | Four threads open independent connections to one file. Each attempts 250 random transfers of 1 to 5,000 paise among five accounts funded with 10,000 each. The test checks the success count against the ledger, reconciles each balance, rules out negative balances and verifies a total of 50,000 paise. |
| `tests/persistence.test.ts` | After closing the app and database, a fresh app opens the same file and reads the deposited balance through the API. |

## What I'd change

I'd turn the ledger check in the concurrency test into a read-only reconciliation command. It would compare each stored balance with the sum of its ledger entries and report the account ID and difference in paise. Both reads need to share a SQLite snapshot. Otherwise, a transfer that commits between them could make a correct balance look wrong.

I'd test the command by changing one balance in a temporary database without writing a ledger entry. It should flag just that account and leave the data untouched for investigation.

## Where I stopped

The service runs locally against one SQLite file. It has no authentication or account ownership checks. Idempotency records have no expiry. The worker test exercises concurrent connections on one machine, and the restart test covers a clean shutdown.

The demo keeps a pending idempotency key per form so a resubmit after a failure doesn't double-charge.

The transfer response exposes the receiver's balance to the sender. Once accounts have owners, I'd omit that balance from the sender's receipt and let the receiver check it through their own authenticated account.

## Note on frty2

Suppose an inspector submits an Assure inspection from a phone. The server saves it, but the connection drops before the phone gets a receipt. When the inspector taps Submit again, did the first attempt count?

I'd have the app save a submission ID with the completed inspection before sending it. A retry with the same ID and answers would return the original receipt, including the original submission time. If the inspector changed an answer after submitting, the app would offer to record an amendment linked to that receipt. That keeps a network retry from creating a duplicate and gives a correction its own history.
