// Unit tests for the SQLite data layer: schema constraints, the seed script
// and the express-session store. All run against in-memory databases.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import bcrypt from 'bcrypt';
import { openDatabase, initSchema } from '../../server/db/index.js';
import { seedDatabase } from '../../server/db/seed.js';
import { SqliteSessionStore } from '../../server/db/session-store.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const PASSWORD = 'correct horse battery staple';

function freshDb() {
  const db = openDatabase(':memory:');
  initSchema(db);
  return db;
}

async function seededDb() {
  const db = freshDb();
  await seedDatabase(db, { password: PASSWORD, now: NOW, bcryptRounds: 4 });
  return db;
}

const count = (db, table) => db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;

function storeCall(store, method, ...args) {
  return new Promise((resolve, reject) => {
    store[method](...args, (error, value) => (error ? reject(error) : resolve(value)));
  });
}

describe('schema constraints', () => {
  test('rejects an invalid severity and an invalid status', async () => {
    const db = await seededDb();
    const insert = db.prepare(
      `INSERT INTO incidents (service_slug, severity, title, impact, status, started_at,
         created_at, updated_at, reporter_id)
       VALUES ('cdn-edge', ?, 'A valid title here', 'Some impact text here ok.', ?, 
         '2026-12-10T11:00:00.000Z', '2026-12-10T11:00:00.000Z', '2026-12-10T11:00:00.000Z', 1)`,
    );
    assert.throws(() => insert.run('SEV9', 'Triggered'), /CHECK|constraint/i);
    assert.throws(() => insert.run('SEV1', 'Closed'), /CHECK|constraint/i);
    db.close();
  });

  test('rejects an invalid user role and an invalid event type', async () => {
    const db = await seededDb();
    const insertUser = db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role)
       VALUES ('mallory', 'Mallory', 'hash', 'admin')`,
    );
    assert.throws(() => insertUser.run(), /CHECK|constraint/i);

    const insertEvent = db.prepare(
      `INSERT INTO incident_events (incident_id, actor_id, type, created_at)
       VALUES (1, 1, 'commented', '2026-12-10T11:00:00.000Z')`,
    );
    assert.throws(() => insertEvent.run(), /CHECK|constraint/i);
    db.close();
  });

  test('rejects invalid foreign keys and cascades incident deletion to events', async () => {
    const db = await seededDb();
    const badService = db.prepare(
      `INSERT INTO services (slug, name, team_slug) VALUES ('ghost-api', 'Ghost API', 'ghost-team')`,
    );
    assert.throws(() => badService.run(), /FOREIGN KEY/i);

    const badIncident = db.prepare(
      `INSERT INTO incidents (service_slug, severity, title, impact, status, started_at,
         created_at, updated_at, reporter_id)
       VALUES ('nope', 'SEV3', 'A valid title here', 'Some impact text here ok.', 'Triggered',
         '2026-12-10T11:00:00.000Z', '2026-12-10T11:00:00.000Z', '2026-12-10T11:00:00.000Z', 1)`,
    );
    assert.throws(() => badIncident.run(), /FOREIGN KEY/i);

    const badEvent = db.prepare(
      `INSERT INTO incident_events (incident_id, actor_id, type, created_at)
       VALUES (9999, 1, 'created', '2026-12-10T11:00:00.000Z')`,
    );
    assert.throws(() => badEvent.run(), /FOREIGN KEY/i);

    // Incident 1 has a created event plus three status changes.
    const eventsFor = (id) =>
      db.prepare('SELECT COUNT(*) AS n FROM incident_events WHERE incident_id = ?').get(id).n;
    assert.equal(eventsFor(1), 4);
    db.prepare('DELETE FROM incidents WHERE id = 1').run();
    assert.equal(eventsFor(1), 0);
    assert.equal(count(db, 'incidents'), 9);
    assert.ok(eventsFor(2) > 0);
    db.close();
  });
});

describe('seedDatabase', () => {
  test('populates 3 teams, 8 services, 6 users, 10 incidents and 28 timeline events', async () => {
    const db = await seededDb();
    assert.equal(count(db, 'teams'), 3);
    assert.equal(count(db, 'services'), 8);
    assert.equal(count(db, 'users'), 6);
    assert.equal(count(db, 'incidents'), 10);
    assert.equal(count(db, 'incident_events'), 28);

    assert.deepEqual(
      db
        .prepare('SELECT id, username FROM users ORDER BY id')
        .all()
        .map((u) => u.id),
      [1, 2, 3, 4, 5, 6],
    );
    assert.deepEqual(
      db
        .prepare('SELECT id FROM incidents ORDER BY id')
        .all()
        .map((i) => i.id),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );

    const omar = db.prepare('SELECT role, team_slug FROM users WHERE username = ?').get('omar');
    assert.deepEqual({ ...omar }, { role: 'responder', team_slug: 'payments' });
    const sara = db.prepare('SELECT role, team_slug FROM users WHERE username = ?').get('sara');
    assert.deepEqual({ ...sara }, { role: 'reporter', team_slug: null });

    const last = db
      .prepare(
        'SELECT service_slug, severity, status, reporter_id, created_at FROM incidents WHERE id = 10',
      )
      .get();
    assert.deepEqual(
      { ...last },
      {
        service_slug: 'login-service',
        severity: 'SEV1',
        status: 'Triggered',
        reporter_id: 1,
        created_at: '2026-12-10T11:42:00.000Z',
      },
    );
    db.close();
  });

  test('stores ISO-8601 UTC timestamps ending in Z', async () => {
    const db = await seededDb();
    const rows = db
      .prepare(
        `SELECT started_at, created_at, updated_at, acknowledged_at, mitigated_at, resolved_at
         FROM incidents`,
      )
      .all();
    rows.push(...db.prepare('SELECT created_at FROM incident_events').all());
    assert.ok(rows.length > 0);
    for (const row of rows) {
      for (const value of Object.values(row)) {
        if (value === null) continue;
        assert.match(value, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        assert.equal(new Date(value).toISOString(), value);
      }
    }
    db.close();
  });

  test('stores bcrypt password hashes that verify (and reject wrong passwords)', async () => {
    const db = await seededDb();
    const hashes = db
      .prepare('SELECT password_hash FROM users')
      .all()
      .map((u) => u.password_hash);
    assert.equal(hashes.length, 6);
    for (const hash of hashes) {
      assert.match(hash, /^\$2[aby]\$/);
      assert.notEqual(hash, PASSWORD);
      assert.equal(await bcrypt.compare(PASSWORD, hash), true);
      assert.equal(await bcrypt.compare('not the password', hash), false);
    }
    db.close();
  });

  test('throws when the password is missing or empty', async () => {
    const db = freshDb();
    await assert.rejects(seedDatabase(db, {}), /password/i);
    await assert.rejects(seedDatabase(db, { password: '' }), /password/i);
    await assert.rejects(seedDatabase(db), /password/i);
    assert.equal(count(db, 'users'), 0);
    db.close();
  });

  test('reseeding clears previous data instead of duplicating it', async () => {
    const db = await seededDb();
    await seedDatabase(db, { password: PASSWORD, now: NOW, bcryptRounds: 4 });
    assert.equal(count(db, 'teams'), 3);
    assert.equal(count(db, 'users'), 6);
    assert.equal(count(db, 'incidents'), 10);
    assert.equal(count(db, 'incident_events'), 28);
    db.close();
  });
});

describe('SqliteSessionStore', () => {
  function freshStore(options = {}) {
    const db = freshDb();
    return { db, store: new SqliteSessionStore({ db, ...options }) };
  }

  const rowFor = (db, sid) =>
    db.prepare('SELECT sess, expired FROM sessions WHERE sid = ?').get(sid);

  test('set/get round-trips a session and get returns null for an unknown sid', async () => {
    const { db, store } = freshStore();
    const sess = { cookie: { maxAge: 60_000 }, userId: 4 };
    await storeCall(store, 'set', 'sid-1', sess);
    assert.deepEqual(await storeCall(store, 'get', 'sid-1'), sess);
    assert.equal(await storeCall(store, 'get', 'missing'), null);
    db.close();
  });

  test('set overwrites an existing sid instead of duplicating it', async () => {
    const { db, store } = freshStore();
    await storeCall(store, 'set', 'sid-1', { cookie: {}, userId: 1 });
    await storeCall(store, 'set', 'sid-1', { cookie: {}, userId: 2 });
    assert.equal(count(db, 'sessions'), 1);
    assert.equal((await storeCall(store, 'get', 'sid-1')).userId, 2);
    db.close();
  });

  test('destroy removes the session', async () => {
    const { db, store } = freshStore();
    await storeCall(store, 'set', 'sid-1', { cookie: {}, userId: 1 });
    await storeCall(store, 'destroy', 'sid-1');
    assert.equal(await storeCall(store, 'get', 'sid-1'), null);
    assert.equal(rowFor(db, 'sid-1'), undefined);
    db.close();
  });

  test('touch extends the expiry and updates the stored session', async () => {
    const { db, store } = freshStore();
    const soon = new Date(Date.now() + 60_000).toISOString();
    await storeCall(store, 'set', 'sid-1', { cookie: { expires: soon }, userId: 1 });
    const original = rowFor(db, 'sid-1').expired;

    const later = new Date(Date.now() + 3_600_000).toISOString();
    await storeCall(store, 'touch', 'sid-1', { cookie: { expires: later }, userId: 1 });
    const touched = rowFor(db, 'sid-1');
    assert.ok(touched.expired > original);
    assert.equal(new Date(touched.expired).toISOString(), later);
    assert.equal((await storeCall(store, 'get', 'sid-1')).cookie.expires, later);
    db.close();
  });

  test('get treats expired rows as missing and removes them', async () => {
    const { db, store } = freshStore();
    const past = new Date(Date.now() - 1_000).toISOString();
    await storeCall(store, 'set', 'sid-old', { cookie: { expires: past }, userId: 1 });
    assert.equal(await storeCall(store, 'get', 'sid-old'), null);
    assert.equal(rowFor(db, 'sid-old'), undefined);
    db.close();
  });

  test('pruneExpired deletes only expired rows and reports how many', async () => {
    const { db, store } = freshStore();
    const past = new Date(Date.now() - 1_000).toISOString();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    await storeCall(store, 'set', 'sid-dead', { cookie: { expires: past }, userId: 1 });
    await storeCall(store, 'set', 'sid-dead-2', { cookie: { expires: past }, userId: 2 });
    await storeCall(store, 'set', 'sid-live', { cookie: { expires: future }, userId: 3 });

    assert.equal(store.pruneExpired(), 2);
    assert.equal(count(db, 'sessions'), 1);
    assert.equal((await storeCall(store, 'get', 'sid-live')).userId, 3);

    // With an explicit "now" before the live row expires, nothing is pruned...
    assert.equal(store.pruneExpired(Date.now() - 3_600_000), 0);
    // ...and after it, the live row is pruned too.
    assert.equal(store.pruneExpired(Date.now() + 7_200_000), 1);
    assert.equal(count(db, 'sessions'), 0);
    db.close();
  });

  test('expiry falls back to cookie.maxAge, then to the store ttl', async () => {
    const { db, store } = freshStore({ ttlMs: 5_000 });
    const before = Date.now();
    await storeCall(store, 'set', 'sid-maxage', { cookie: { maxAge: 60_000 }, userId: 1 });
    await storeCall(store, 'set', 'sid-default', { cookie: {}, userId: 1 });
    const after = Date.now();

    const maxAgeRow = rowFor(db, 'sid-maxage');
    assert.ok(maxAgeRow.expired >= before + 60_000 && maxAgeRow.expired <= after + 60_000);
    const defaultRow = rowFor(db, 'sid-default');
    assert.ok(defaultRow.expired >= before + 5_000 && defaultRow.expired <= after + 5_000);
    db.close();
  });
});
