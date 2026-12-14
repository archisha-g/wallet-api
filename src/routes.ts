import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import { withIdempotency } from './idempotency.js';
import { createAccount, deposit, getAccount, transfer } from './wallet.js';

type AccountParams = { Params: { id: string } };

const amount = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const accountId = { type: 'string', minLength: 1 };
const depositBody = {
  type: 'object',
  required: ['amount'],
  additionalProperties: false,
  properties: { amount },
};

const transferBody = {
  type: 'object',
  required: ['from', 'to', 'amount'],
  additionalProperties: false,
  properties: { from: accountId, to: accountId, amount },
};

export function registerRoutes(app: FastifyInstance, db: Db) {
  app.post('/accounts', async (_, reply) => reply.code(201).send(createAccount(db)));

  app.get<AccountParams>('/accounts/:id', async request =>
    getAccount(db, request.params.id)
  );

  app.post<AccountParams & { Body: { amount: number } }>(
    '/accounts/:id/deposits',
    { schema: { body: depositBody } },
    async (request, reply) => withIdempotency(db, request, reply, () =>
      deposit(db, request.params.id, request.body.amount)
    )
  );

  app.post<{ Body: { from: string; to: string; amount: number } }>(
    '/transfers',
    { schema: { body: transferBody } },
    async (request, reply) => withIdempotency(db, request, reply, () =>
      transfer(db, request.body.from, request.body.to, request.body.amount)
    )
  );
}
