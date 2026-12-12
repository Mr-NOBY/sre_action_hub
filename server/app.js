import express from 'express';
import session from 'express-session';
import helmet from 'helmet';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { createLogger } from './lib/logger.js';
import { sendError } from './lib/errors.js';
import { requestLogger } from './middleware/request-id.js';
import { attachUser } from './middleware/auth.js';
import { SqliteSessionStore } from './db/session-store.js';
import { createHealthRouter } from './routes/health.js';
import { createAuthRouter } from './routes/auth.js';
import { createServicesRouter } from './routes/services.js';
import { createIncidentsRouter } from './routes/incidents.js';

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

export function createApp({
  db,
  sessionSecret,
  logger = createLogger(),
  now = () => new Date(),
  loginRateLimit,
  secureCookie = false,
} = {}) {
  const app = express();

  app.use(requestLogger(logger));

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          imgSrc: ["'self'", 'data:'],
        },
      },
    }),
  );

  app.use(express.json({ limit: '64kb' }));
  app.use((error, req, res, next) => {
    if (
      error?.type === 'entity.parse.failed' ||
      (error instanceof SyntaxError && 'body' in error)
    ) {
      return sendError(res, 400, 'validation_failed', 'Invalid JSON request body.');
    }
    return next(error);
  });

  // Health check runs before the session store so it still reports (503)
  // when the database is unavailable.
  app.use(createHealthRouter(db));

  app.use(
    session({
      store: new SqliteSessionStore({ db }),
      name: 'sre.sid',
      secret: sessionSecret,
      resave: false,
      saveUninitialized: false,
      cookie: {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookie,
        maxAge: 86_400_000,
      },
    }),
  );

  app.use(attachUser(db));

  app.use(createAuthRouter(db, { loginRateLimit }));
  app.use(createServicesRouter(db));
  app.use(createIncidentsRouter(db, { now }));

  app.use('/api', (req, res) => sendError(res, 404, 'not_found', 'No such endpoint.'));

  app.use(express.static(publicDir));

  app.use((req, res) => sendError(res, 404, 'not_found', 'No such endpoint.'));

  app.use((error, req, res, _next) => {
    logger.error?.(error, 'unhandled error');
    if (res.headersSent) return;
    return sendError(res, 500, 'internal_error', 'Something went wrong on our side.');
  });

  return app;
}
