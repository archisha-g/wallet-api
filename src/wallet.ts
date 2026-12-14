import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';

type Account = { id: string; balance: number };

export class WalletError extends Error {
  constructor(
    readonly code: 'ACCOUNT_NOT_FOUND' | 'VALIDATION_ERROR' | 'SAME_ACCOUNT' | 'INSUFFICIENT_FUNDS',
    message: string
  ) {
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

function validateAmount(amount: number) {
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new WalletError('VALIDATION_ERROR', 'Amount must be a positive safe integer.');
  }
}

function credit(db: Db, id: string, amount: number) {
  const result = db.prepare(`
    UPDATE accounts SET balance = balance + ?
    WHERE id = ? AND balance <= ?
  `).run(amount, id, Number.MAX_SAFE_INTEGER - amount);

  if (result.changes !== 1) {
    getAccount(db, id); // Throws for a missing account, leaving only overflow.
    throw new WalletError('VALIDATION_ERROR', 'Credit exceeds the balance limit.');
  }
}

export function deposit(db: Db, id: string, amount: number): Account {
  validateAmount(amount);
  return db.transaction(() => {
    credit(db, id, amount);
    db.prepare(`
      INSERT INTO ledger_entries (kind, to_account, amount) VALUES ('deposit', ?, ?)
    `).run(id, amount);
    return getAccount(db, id);
  }).immediate();
}

export function transfer(db: Db, from: string, to: string, amount: number) {
  validateAmount(amount);
  return db.transaction(() => {
    if (from === to) {
      throw new WalletError('SAME_ACCOUNT', 'Sender and receiver must be different.');
    }
    const accounts = db.prepare('SELECT id FROM accounts WHERE id IN (?, ?)').all(from, to);
    if (accounts.length !== 2) {
      throw new WalletError('ACCOUNT_NOT_FOUND', 'Account not found.');
    }

    const debit = db.prepare(`
      UPDATE accounts SET balance = balance - ? WHERE id = ? AND balance >= ?
    `).run(amount, from, amount);
    if (debit.changes !== 1) {
      throw new WalletError('INSUFFICIENT_FUNDS', 'Insufficient balance for this transfer.');
    }

    credit(db, to, amount);
    const entry = db.prepare(`
      INSERT INTO ledger_entries (kind, from_account, to_account, amount)
      VALUES ('transfer', ?, ?, ?)
    `).run(from, to, amount);
    return {
      transferId: entry.lastInsertRowid,
      from: getAccount(db, from),
      to: getAccount(db, to),
    };
  }).immediate();
}
