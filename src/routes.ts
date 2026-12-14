import type { FastifyInstance } from 'fastify';
import type { Db } from './db.js';
import { createAccount, deposit, getAccount } from './wallet.js';

type AccountParams = { Params: { id: string } };

const depositBody = {
  type: 'object',
  required: ['amount'],
  additionalProperties: false,
  properties: {
    amount: { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER },
  },
};

export function registerRoutes(app: FastifyInstance, db: Db) {
  app.post('/accounts', async (_, reply) => reply.code(201).send(createAccount(db)));

  app.get<AccountParams>('/accounts/:id', async request =>
    getAccount(db, request.params.id)
  );

  app.post<AccountParams & { Body: { amount: number } }>(
    '/accounts/:id/deposits',
    { schema: { body: depositBody } },
    async request => deposit(db, request.params.id, request.body.amount)
  );
}
