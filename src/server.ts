import Fastify from 'fastify';
import { readFileSync } from 'node:fs';
import { parse, toSafeNumberOrThrow } from 'lossless-json';
import type { Db } from './db.js';
import { registerRoutes } from './routes.js';
import { WalletError } from './wallet.js';
import { walletErrorResponse } from './errors.js';

export function buildApp(db: Db) {
  const app = Fastify({
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
  });

  // Prevent JSON rounding a fractional amount into an integer before validation.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_, body, done) => {
    try {
      const json = body.toString();
      done(null, json.trim() === '' ? {} : parse(json, null, token => toSafeNumberOrThrow(token)));
    } catch {
      done(new WalletError('VALIDATION_ERROR', 'Invalid JSON or unsafe number.'));
    }
  });

  app.setErrorHandler((error: Error & { code?: string; statusCode?: number }, request, reply) => {
    if (error instanceof WalletError) {
      const { status, body } = walletErrorResponse(error);
      return reply.code(status).send(body);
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

  app.setNotFoundHandler((_, reply) => {
    return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Route not found.' } });
  });

  app.get('/', async (_, reply) => reply.type('text/html; charset=utf-8').send(
    readFileSync(new URL('../public/index.html', import.meta.url))
  ));
  app.get('/app.css', async (_, reply) => reply.type('text/css; charset=utf-8').send(
    readFileSync(new URL('../public/app.css', import.meta.url))
  ));
  app.get('/app.js', async (_, reply) => reply.type('text/javascript; charset=utf-8').send(
    readFileSync(new URL('../public/app.js', import.meta.url))
  ));

  registerRoutes(app, db);
  return app;
}
