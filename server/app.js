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

const BODY_ERRORS = {
  'entity.too.large': {
    status: 413,
    code: 'payload_too_large',
    message: 'The request body is larger than the 64kb limit.',
  },
  'charset.unsupported': {
    status: 415,
    code: 'unsupported_media_type',
    message: 'Send the request body as UTF-8 JSON.',
  },
  'encoding.unsupported': {
    status: 415,
    code: 'unsupported_media_type',
    message: 'This request body encoding is not supported.',
  },
  'request.aborted': {
    status: 400,
    code: 'request_aborted',
    message: 'The request body was not received completely.',
  },
};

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
    // Every other body-parser rejection is the client's fault and carries its
    // own 4xx status: 413 (over the 64kb limit), 415 (unsupported charset or
    // content encoding), 400 (aborted request). Without this they reached the
    // generic handler below and were reported as 500 (defects M4-4, M4-5).
    const known = BODY_ERRORS[error?.type];
    if (known) {
      return sendError(res, error.status ?? known.status, known.code, known.message);
    }
    return next(error);
  });

  // Health check runs before the session store so it still reports (503)
  // when the database is unavailable.
  app.use(createHealthRouter(db));

  // Behind an HTTPS proxy, trust its X-Forwarded-Proto so Express knows the
  // request was secure and will send the Secure cookie (defect M4-3).
  if (secureCookie) app.set('trust proxy', 1);

  const sessionStore = new SqliteSessionStore({ db });
  app.locals.sessionStore = sessionStore; // server/index.js prunes it (M4-2)

  app.use(
    session({
      store: sessionStore,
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
    // Carry the request id so the stack trace can be found from the
    // "Reference:" id the user sees, not only the access line (defect M4-6).
    logger.error?.({ err: error, requestId: res.locals.requestId }, 'unhandled error');
    if (res.headersSent) return;
    return sendError(res, 500, 'internal_error', 'Something went wrong on our side.');
  });

  return app;
}
