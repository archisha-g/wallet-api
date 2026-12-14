import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';

type Account = { id: string; balance: number };

export class WalletError extends Error {
  constructor(readonly code: 'ACCOUNT_NOT_FOUND' | 'VALIDATION_ERROR', message: string) {
    super(message);
  }
}

export function createAccount(db: Db): Account {
  const id = 'acc_' + randomUUID();
  db.prepare('INSERT INTO accounts (id) VALUES (?)').run(id);
  return { id, balance: 0 };
}

export function getAccount(db: Db, id: string): Account {
  const account = db.prepare<[string], Account>(
    'SELECT id, balance FROM accounts WHERE id = ?'
  ).get(id);
  if (!account) throw new WalletError('ACCOUNT_NOT_FOUND', 'Account not found.');
  return account;
}

export function deposit(db: Db, id: string, amount: number): Account {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new WalletError('VALIDATION_ERROR', 'Amount must be a positive safe integer.');
  }

  return db.transaction(() => {
    const result = db.prepare(`
      UPDATE accounts SET balance = balance + ?
      WHERE id = ? AND balance <= ?
    `).run(amount, id, Number.MAX_SAFE_INTEGER - amount);

    if (result.changes !== 1) {
      getAccount(db, id); // Throws for a missing account, leaving only overflow.
      throw new WalletError('VALIDATION_ERROR', 'Deposit exceeds the balance limit.');
    }

    db.prepare(`
      INSERT INTO ledger_entries (kind, to_account, amount) VALUES ('deposit', ?, ?)
    `).run(id, amount);
    return getAccount(db, id);
  }).immediate();
}
