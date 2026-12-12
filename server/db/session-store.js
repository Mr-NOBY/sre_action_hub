import session from 'express-session';

const DEFAULT_TTL_MS = 86_400_000;

/**
 * Expiry (epoch milliseconds) for a session being stored: the cookie's own
 * `expires` if it has one, else `now + cookie.maxAge`, else `now + ttlMs`.
 */
function expiryFor(sess, ttlMs) {
  const expires = sess?.cookie?.expires;
  if (expires) {
    const ms = new Date(expires).getTime();
    if (Number.isFinite(ms)) return ms;
  }
  const maxAge = sess?.cookie?.maxAge;
  if (typeof maxAge === 'number' && Number.isFinite(maxAge)) {
    return Date.now() + maxAge;
  }
  return Date.now() + ttlMs;
}

/**
 * express-session store backed by the `sessions` table (see schema.sql):
 * `sid` is the session id, `sess` the JSON-serialised session, and
 * `expired` the epoch-millisecond expiry. All queries are parameterised.
 */
export class SqliteSessionStore extends session.Store {
  constructor({ db, ttlMs = DEFAULT_TTL_MS } = {}) {
    super();
    if (!db) {
      throw new Error('SqliteSessionStore requires a database: new SqliteSessionStore({ db })');
    }
    this.db = db;
    this.ttlMs = ttlMs;
    this.statements = {
      getBySid: db.prepare('SELECT sess, expired FROM sessions WHERE sid = ?'),
      upsert: db.prepare(
        `INSERT INTO sessions (sid, sess, expired) VALUES (?, ?, ?)
         ON CONFLICT(sid) DO UPDATE SET sess = excluded.sess, expired = excluded.expired`,
      ),
      touch: db.prepare('UPDATE sessions SET sess = ?, expired = ? WHERE sid = ?'),
      remove: db.prepare('DELETE FROM sessions WHERE sid = ?'),
      prune: db.prepare('DELETE FROM sessions WHERE expired <= ?'),
    };
  }

  get(sid, callback) {
    if (typeof callback !== 'function') {
      return new Promise((resolve, reject) => {
        this.get(sid, (error, sess) => (error ? reject(error) : resolve(sess)));
      });
    }
    try {
      const row = this.statements.getBySid.get(sid);
      if (!row) return callback(null, null);
      if (row.expired <= Date.now()) {
        this.statements.remove.run(sid);
        return callback(null, null);
      }
      try {
        return callback(null, JSON.parse(row.sess));
      } catch {
        // Corrupt row: treat it as missing rather than failing the request.
        this.statements.remove.run(sid);
        return callback(null, null);
      }
    } catch (error) {
      return callback(error);
    }
  }

  set(sid, sess, callback) {
    if (typeof callback !== 'function') {
      return new Promise((resolve, reject) => {
        this.set(sid, sess, (error) => (error ? reject(error) : resolve()));
      });
    }
    try {
      const expired = expiryFor(sess, this.ttlMs);
      this.statements.upsert.run(sid, JSON.stringify(sess ?? {}), expired);
      return callback(null);
    } catch (error) {
      return callback(error);
    }
  }

  destroy(sid, callback) {
    if (typeof callback !== 'function') {
      return new Promise((resolve, reject) => {
        this.destroy(sid, (error) => (error ? reject(error) : resolve()));
      });
    }
    try {
      this.statements.remove.run(sid);
      return callback(null);
    } catch (error) {
      return callback(error);
    }
  }

  touch(sid, sess, callback) {
    if (typeof callback !== 'function') {
      return new Promise((resolve, reject) => {
        this.touch(sid, sess, (error) => (error ? reject(error) : resolve()));
      });
    }
    try {
      const expired = expiryFor(sess, this.ttlMs);
      this.statements.touch.run(JSON.stringify(sess ?? {}), expired, sid);
      return callback(null);
    } catch (error) {
      return callback(error);
    }
  }

  /** Deletes every expired session row. Returns how many were removed. */
  pruneExpired(nowMs = Date.now()) {
    return this.statements.prune.run(nowMs).changes;
  }
}
