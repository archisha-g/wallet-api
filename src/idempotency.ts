import { createHash } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from './db.js';
import { walletErrorResponse } from './errors.js';
import { WalletError } from './wallet.js';

type StoredResponse = { request_hash: string; status_code: number; response_body: string };

function requestHash({ params, body }: FastifyRequest) {
  const canonical = JSON.stringify({ params, body }, (_, value) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
  });
  return createHash('sha256').update(canonical).digest('hex');
}

export function withIdempotency(
  db: Db, request: FastifyRequest, reply: FastifyReply, operation: () => object
) {
  const key = request.headers['idempotency-key'];
  if (key === undefined) return operation();
  if (typeof key !== 'string' || key.length === 0 || key.length > 255) {
    throw new WalletError('VALIDATION_ERROR', 'Idempotency-Key must be 1 to 255 characters long.');
  }

  const endpoint = request.method + ' ' + request.routeOptions.url;
  const hash = requestHash(request);
  const result = db.transaction(() => {
    const stored = db.prepare<[string, string], StoredResponse>(`
      SELECT request_hash, status_code, response_body
      FROM idempotency_keys WHERE key = ? AND endpoint = ?
    `).get(key, endpoint);

    if (stored) {
      if (stored.request_hash !== hash) {
        return { status: 422, body: { error: {
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'This key was already used for a different request.',
        } } };
      }
      return { status: stored.status_code, body: JSON.parse(stored.response_body) };
    }

    // Nested wallet transactions use savepoints. A refusal rolls back the
    // movement while the outer transaction can still record its response.
    let response;
    try {
      response = { status: 200, body: operation() };
    } catch (error) {
      if (!(error instanceof WalletError)) throw error;
      response = walletErrorResponse(error);
      if (response.status === 400) throw error;
    }

    db.prepare(`
      INSERT INTO idempotency_keys (key, endpoint, request_hash, status_code, response_body)
      VALUES (?, ?, ?, ?, ?)
    `).run(key, endpoint, hash, response.status, JSON.stringify(response.body));
    return response;
  }).immediate();

  return reply.code(result.status).send(result.body);
}
