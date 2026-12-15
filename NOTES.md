# Wallet API implementation plan

this was codex's first plan, with my pushback. the build changed in the ways below; the readme describes what shipped.

## What changed during the build

- The API uses `amount` and `balance`. Both still represent integer paise.
- `GET /accounts/:id` returns the account ID and balance.
- Tests live in several files under `tests/`, with shared setup in `tests/helpers.ts`.
- The concurrency test uses four worker threads, each with its own connection to the same SQLite file.
- Transfers check that both accounts exist before the conditional debit. This is safe because `BEGIN IMMEDIATE` acquires the write transaction before the existence check. The debit itself still checks the available balance.
- Deposits and transfers now support optional idempotency keys. The service stores the response in the same transaction as the movement so a retry can replay it.


Build a small TypeScript service on Node 20+ with Fastify and better-sqlite3. Run directly with tsx. Prioritize correct transfers, persistent balances and a verifiable ledger within about an hour.

## Pushback

- Replace the preliminary account reads with one conditional debit and require `changes === 1` inside an immediate transaction. The write itself decides whether funds are available.
- Add an explicit nonnegative balance check and record every deposit and transfer in the same transaction. This protects balances and keeps the audit trail consistent with them.
- Use one error envelope and four client error codes. Clients can reliably distinguish invalid input, self-transfers, missing accounts and insufficient funds.
- Configure WAL and a 5,000 ms busy timeout on every connection. Independent writers get the same contention behavior, including in tests.

## Layout

| Path | Responsibility |
| --- | --- |
| src/db.ts | Create the parent directory, open and configure each connection, initialize the schema without resetting data |
| src/wallet.ts | Functions with an explicit database dependency, domain validation, transactions and domain errors, independent of HTTP |
| src/routes.ts | Parse and validate requests, call wallet functions and map errors to HTTP |
| src/server.ts | Export `buildApp(db)` to register Fastify routes without listening |
| src/index.ts | Read configuration, open the database, listen and close resources on shutdown |
| test/helpers.ts | Create and clean up a fresh temporary database file per test |
| test/wallet.test.ts | Exercise the API with node:test and Fastify app.inject |
| test/concurrency.test.ts and test/worker.ts | Coordinate independent worker threads and database connections |
| package.json, package-lock.json, tsconfig.json | Pin compatible dependencies, enable strict TypeScript and define scripts |
| README.md, NOTES.md, .gitignore | Run instructions, design decisions and exclusions for dependencies, secrets and SQLite files |

## Storage

Use `DB_PATH`, defaulting to `./data/wallet.db`. On every connection, including test workers, set `busy_timeout = 5000`, `journal_mode = WAL`, `foreign_keys = ON` and `synchronous = FULL`. Use STRICT tables and UTC timestamps. All columns are required except ledger_entries.from_account.

| Table | Column | Type and rules |
| --- | --- | --- |
| accounts | id | TEXT primary key, generated UUID |
| accounts | balance | INTEGER default 0, `CHECK (balance >= 0)`, maximum 9007199254740991 |
| accounts | created_at | TEXT, UTC creation time |
| ledger_entries | id | INTEGER primary key |
| ledger_entries | kind | TEXT, constrained to deposit or transfer |
| ledger_entries | from_account | Nullable TEXT foreign key to accounts.id |
| ledger_entries | to_account | TEXT foreign key to accounts.id |
| ledger_entries | amount | INTEGER, `CHECK (amount > 0)`, maximum 9007199254740991 |
| ledger_entries | created_at | TEXT, UTC creation time |

Constrain deposits to a null source and transfers to a non-null source distinct from their destination. Append one row per successful movement. Opening a zero-balance account creates no ledger entry.

## HTTP contract

All monetary values are integer paise. In the examples, A and B stand for UUIDs. A starts at zero and B is a separate empty account.

| Method and path | JSON request | Successful JSON response |
| --- | --- | --- |
| POST /accounts | Empty body or `{}` | 201 `{"id":"A","balancePaise":0}` |
| POST /accounts/:id/deposits | `{"amountPaise":10000}` | 200 `{"id":"A","balancePaise":10000}` |
| POST /transfers | `{"fromAccountId":"A","toAccountId":"B","amountPaise":3000}` | 200 `{"from":{"id":"A","balancePaise":7000},"to":{"id":"B","balancePaise":3000},"amountPaise":3000}` |
| GET /accounts/:id/balance | None | 200 `{"id":"A","balancePaise":7000}` |

Disable body type coercion. Validate amounts from losslessly parsed JSON numbers before conversion so rounding cannot disguise a fraction or an unsafe integer. Reject missing values, strings, booleans, null, fractions, zero, negatives and values above Number.MAX_SAFE_INTEGER. Recheck positive safe integers in the service. Validate and normalize UUIDs before comparing them.

Every error uses `{"error":{"code":"INSUFFICIENT_FUNDS","message":"Insufficient balance for this transfer."}}` with the applicable code and message.

| HTTP status | Code | Condition |
| --- | --- | --- |
| 400 | VALIDATION_ERROR | Malformed input, invalid ID or amount, or a credit that would exceed the safe balance limit |
| 400 | SAME_ACCOUNT | Sender and recipient are identical |
| 404 | ACCOUNT_NOT_FOUND | An account required by the operation is missing |
| 422 | INSUFFICIENT_FUNDS | Existing sender cannot cover the transfer |

Use the same envelope for infrastructure failures. A lock timeout is a server availability failure (503), never evidence of insufficient funds. Keep internal database details out of responses. The four specified codes cover client errors. Server error codes remain unspecified.

## Transfer and deposit guarantees

1. Validate the request and reject self-transfers before touching balances.
2. Run a synchronous better-sqlite3 transaction with `.immediate()`. The first account operation is exactly one debit statement, `UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?`. Bind amount, sender ID and the same amount. There is no preliminary balance or existence read.
3. Require `changes === 1`. On zero changes, check sender existence inside the transaction solely to distinguish ACCOUNT_NOT_FOUND from INSUFFICIENT_FUNDS. Throw to roll back. A failed debit ends the operation before the recipient is checked.
4. Credit the recipient with one conditional increment restricted to the requested ID and a balance at most MAX_SAFE_INTEGER minus the amount. Require exactly one changed row. If none changed, check existence to distinguish ACCOUNT_NOT_FOUND from VALIDATION_ERROR for overflow. Throwing rolls back the debit.
5. Insert one transfer ledger entry and read both resulting balances inside the transaction. Return success only after commit. Any failure, including a ledger insert failure, rolls back the entire operation. Keep all work synchronous.
6. For deposits, run the same guarded credit and a deposit ledger insert with a null source in one immediate transaction. Return the resulting balance after commit.

SQLite permits one writer at a time on the same local database file. An immediate transaction acquires the write transaction before the debit. A competing connection waits up to the configured timeout or fails busy. Once admitted, its conditional debit evaluates the latest committed balance. WAL allows readers to continue while a writer is active. The balance check constraint independently rejects a negative result.

For two competing transfers of 8,000 from a balance of 10,000, the first commit leaves 2,000. The next debit changes zero rows. With both writers admitted, exactly one transfer succeeds and one ledger entry is recorded. The three accounts still total 10,000.

## Verification

Use node:test through tsx and app.inject without opening ports. Give each test a fresh temporary file. Close apps and connections before removing the temporary directory.

- Verify account creation, deposit, balance lookup, successful transfer and an exact-balance transfer. Check ledger fields and counts.
- Refuse an overdraft with 422 and verify both balances and the ledger are unchanged. Cover missing sender, missing recipient, self-transfer and invalid amounts.
- Force recipient overflow and a ledger insert failure independently. Verify complete rollback after the debit in both cases.
- Reopen the same file within a test and verify balances and ledger history survive.
- Start two worker threads with separate connections and Fastify instances sharing one test file. Synchronize their start and assert the competing-transfer outcome above. Treat timeouts as test failures.
- If time permits, run repeated opposing transfers and check nonnegative balances, successful movement counts and conservation using BigInt totals.

## Delivery and trade-offs

Budget 10 minutes for setup and schema, 15 for wallet operations, 10 for HTTP, 18 for tests and 7 for verification and documentation. Defer idempotency until the required behavior passes. Without it, retrying a committed request can move money twice.

Document `npm ci` for setup, `npm start` for one-command startup, `npm test` and `npm run typecheck`. Verify a clean install, startup, tests and type checking. Review tracked files for secrets, employer code and generated database files before public submission.
