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

const logger = createLogger();
const db = openDatabase(dbPath);
initSchema(db);

const app = createApp({
  db,
  sessionSecret,
  logger,
  secureCookie: false /* local HTTP server */,
});

const server = app.listen(port, () => {
  logger.info({ port, dbPath, env: nodeEnv }, 'server listening');
});

let closing = false;
function shutdown() {
  if (closing) return;
  closing = true;
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
