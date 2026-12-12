import 'dotenv/config';
import { openDatabase, initSchema } from './db/index.js';
import { createApp } from './app.js';
import { createLogger } from './lib/logger.js';

const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret?.trim()) {
  console.error(
    'SESSION_SECRET is not set. Copy .env.example to .env and set a long random secret, then run npm start again.',
  );
  process.exit(1);
}

const port = Number(process.env.PORT) || 3000;
const dbPath = process.env.DATABASE_PATH || './data/sre-alert-hub.db';
const nodeEnv = process.env.NODE_ENV || 'development';
// Set COOKIE_SECURE=true when the app is served over HTTPS (behind a proxy).
const secureCookie = process.env.COOKIE_SECURE === 'true';
const PRUNE_INTERVAL_MS = 60 * 60 * 1000;

const logger = createLogger();
const db = openDatabase(dbPath);
initSchema(db);

const app = createApp({
  db,
  sessionSecret,
  logger,
  secureCookie,
});

// M4-2: delete expired session rows hourly; get() still drops an expired row
// lazily when its id is presented. unref() lets the process exit normally.
const pruneTimer = setInterval(() => {
  try {
    const removed = app.locals.sessionStore.pruneExpired();
    if (removed) logger.info({ removed }, 'pruned expired sessions');
  } catch (error) {
    logger.error({ err: error }, 'session prune failed');
  }
}, PRUNE_INTERVAL_MS);
pruneTimer.unref();

const server = app.listen(port, () => {
  logger.info({ port, dbPath, env: nodeEnv, secureCookie }, 'server listening');
});

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  clearInterval(pruneTimer);
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
