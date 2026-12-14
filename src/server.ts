import Fastify from 'fastify';
import { parse, toSafeNumberOrThrow } from 'lossless-json';
import type { Db } from './db.js';
import { registerRoutes } from './routes.js';
import { WalletError } from './wallet.js';

export function buildApp(db: Db) {
  const app = Fastify({
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  // Prevent JSON rounding a fractional amount into an integer before validation.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_, body, done) => {
    try {
      done(null, parse(body.toString(), null, token => toSafeNumberOrThrow(token)));
    } catch {
      done(new WalletError('VALIDATION_ERROR', 'Invalid JSON or unsafe number.'));
    }
  });

  app.setErrorHandler((error: Error & { code?: string; statusCode?: number }, request, reply) => {
    if (error instanceof WalletError) {
      const status = {
        VALIDATION_ERROR: 400,
        SAME_ACCOUNT: 400,
        ACCOUNT_NOT_FOUND: 404,
        INSUFFICIENT_FUNDS: 422,
      }[error.code];
      return reply.code(status).send({ error: { code: error.code, message: error.message } });
    }
    if (error.statusCode && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.code(error.statusCode).send({
        error: { code: 'VALIDATION_ERROR', message: error.message },
      });
    }
    request.log.error(error);
    if (error.code === 'SQLITE_BUSY') {
      return reply.code(503).send({ error: { code: 'DATABASE_BUSY', message: 'Database busy.' } });
    }
    return reply.code(500).send({
      error: { code: 'INTERNAL_ERROR', message: 'Unexpected server error.' },
    });
  });

  registerRoutes(app, db);
  return app;
}
