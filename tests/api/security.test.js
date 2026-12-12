// Security verification suite (node:test + supertest against createApp +
// SQLite). Verifies the controls documented in docs/security.md: Helmet
// headers, session cookie attributes and fixation defense, login rate
// limiting, SQL injection resistance, server-enforced RBAC/IDOR (D6),
// mass-assignment resistance, and secret/log hygiene. Evidence:
// evidence/security/m4-security-verification.txt (npm run capture:m4).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import request from 'supertest';
import { openDatabase, initSchema } from '../../server/db/index.js';
import { seedDatabase } from '../../server/db/seed.js';
import { createApp } from '../../server/app.js';
import { createLogger } from '../../server/lib/logger.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const PASSWORD = 'demo';
const SECRET = 'test-session-secret';
const TAMPERED = '2020-01-01T00:00:00.000Z';

const REPORT = {
  serviceSlug: 'cdn-edge',
  severity: 'SEV3',
  title: 'CDN images fail in Europe',
  impact: 'Product images return 503 for customers in Europe; pages load without pictures.',
  startedAt: '2026-12-10T11:40:00Z',
};

const EDIT = {
  serviceSlug: 'login-service',
  severity: 'SEV1',
  title: 'Login page still returns 502',
  impact: 'Every attempt to open the login page returns 502 Bad Gateway and no one can sign in.',
  startedAt: '2026-12-10T11:39:00Z',
};

function closeDb(db) {
  if (db?.open) db.close();
}

async function setup({ loginRateLimit, logger } = {}) {
  const db = openDatabase(':memory:');
  initSchema(db);
  await seedDatabase(db, { password: PASSWORD, now: NOW, bcryptRounds: 4 });
  const app = createApp({
    db,
    sessionSecret: SECRET,
    logger: logger ?? createLogger({ level: 'silent' }),
    now: () => NOW,
    loginRateLimit,
  });
  return { db, app };
}

async function signIn(app, username, password = PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ username, password });
  assert.equal(res.status, 200, `sign-in as ${username} should succeed`);
  return agent;
}

function cookiePairOf(res) {
  const pair = (res.headers['set-cookie'] ?? [])[0]?.split(';')[0] ?? '';
  return pair;
}

function tableCounts(db) {
  return {
    incidents: db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n,
    users: db.prepare('SELECT COUNT(*) AS n FROM users').get().n,
    events: db.prepare('SELECT COUNT(*) AS n FROM incident_events').get().n,
  };
}

// ---------------------------------------------------------------------------
// Helmet security headers
// ---------------------------------------------------------------------------

describe('Helmet security headers', () => {
  test('static page and API responses carry Helmet headers and no X-Powered-By', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));

    for (const path of ['/login.html', '/healthz', '/api/incidents']) {
      const res = await request(app).get(path);
      assert.ok(res.headers['content-security-policy'], `${path}: CSP present`);
      assert.match(res.headers['content-security-policy'], /default-src 'self'/, path);
      assert.match(res.headers['content-security-policy'], /object-src 'none'/, path);
      assert.match(res.headers['content-security-policy'], /img-src 'self' data:/, path);
      assert.equal(res.headers['x-content-type-options'], 'nosniff', path);
      assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN', path);
      assert.equal(res.headers['referrer-policy'], 'no-referrer', path);
      assert.equal(res.headers['x-powered-by'], undefined, `${path}: X-Powered-By disabled`);
    }
  });
});

// ---------------------------------------------------------------------------
// Session cookie attributes and fixation defense
// ---------------------------------------------------------------------------

describe('session cookie attributes and fixation defense', () => {
  test('login sets an sre.sid cookie with HttpOnly, SameSite=Lax and Path=/', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));

    const res = await request(app)
      .post('/api/auth/login')
      .send({ username: 'sara', password: PASSWORD });
    assert.equal(res.status, 200);
    const cookie = (res.headers['set-cookie'] ?? []).join('; ');
    assert.match(cookie, /^sre\.sid=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\//);
  });

  test('cookie is Secure only when secureCookie is on, behind an HTTPS proxy (defect M4-3)', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const local = await request(app)
      .post('/api/auth/login')
      .send({ username: 'sara', password: PASSWORD });
    assert.doesNotMatch((local.headers['set-cookie'] ?? []).join('; '), /Secure/);

    const secureApp = createApp({
      db,
      sessionSecret: SECRET,
      logger: createLogger({ level: 'silent' }),
      now: () => NOW,
      secureCookie: true,
    });
    const proxied = await request(secureApp)
      .post('/api/auth/login')
      .set('X-Forwarded-Proto', 'https')
      .send({ username: 'sara', password: PASSWORD });
    assert.equal(proxied.status, 200);
    assert.match((proxied.headers['set-cookie'] ?? []).join('; '), /Secure/);
  });

  test('the app exposes its session store so expired rows can be pruned (defect M4-2)', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    await request(app).post('/api/auth/login').send({ username: 'sara', password: PASSWORD });
    db.prepare('UPDATE sessions SET expired = ?').run(Date.now() - 1000);
    assert.equal(app.locals.sessionStore.pruneExpired(), 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 0);
  });

  test('repeated login rotates the session id and invalidates the old one', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));

    const first = await request(app)
      .post('/api/auth/login')
      .send({ username: 'sara', password: PASSWORD });
    assert.equal(first.status, 200);
    const pair1 = cookiePairOf(first);
    assert.match(pair1, /^sre\.sid=/);
    assert.equal((await request(app).get('/api/auth/me').set('Cookie', pair1)).status, 200);

    // Log in again while presenting the pre-existing session cookie: the
    // server must regenerate the session id (req.session.regenerate()).
    const second = await request(app)
      .post('/api/auth/login')
      .set('Cookie', pair1)
      .send({ username: 'sara', password: PASSWORD });
    assert.equal(second.status, 200);
    const pair2 = cookiePairOf(second);
    assert.match(pair2, /^sre\.sid=/);
    assert.notEqual(pair2, pair1, 'session id must rotate on login');

    const oldMe = await request(app).get('/api/auth/me').set('Cookie', pair1);
    assert.equal(oldMe.status, 401, 'the pre-login (old) sid is invalidated');
    assert.equal(oldMe.body.error.code, 'unauthenticated');

    const newMe = await request(app).get('/api/auth/me').set('Cookie', pair2);
    assert.equal(newMe.status, 200);
    assert.equal(newMe.body.user.username, 'sara');
  });

  test('a forged pre-existing sid is not adopted after login', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));

    const forged = 'sre.sid=forged-fixation-value';
    const res = await request(app)
      .post('/api/auth/login')
      .set('Cookie', forged)
      .send({ username: 'sara', password: PASSWORD });
    assert.equal(res.status, 200);
    const pair = cookiePairOf(res);
    assert.match(pair, /^sre\.sid=/);
    assert.ok(!pair.includes('forged-fixation-value'), 'server must not keep the forged sid');
    assert.equal((await request(app).get('/api/auth/me').set('Cookie', forged)).status, 401);
    assert.equal((await request(app).get('/api/auth/me').set('Cookie', pair)).status, 200);
  });
});

// ---------------------------------------------------------------------------
// Login rate limiting
// ---------------------------------------------------------------------------

describe('login rate limiting', () => {
  test('returns 429 rate_limited with requestId matching x-request-id once the limit is hit', async (t) => {
    const { db, app } = await setup({ loginRateLimit: { windowMs: 60_000, limit: 20 } });
    t.after(() => closeDb(db));

    const agent = request.agent(app);
    for (let i = 0; i < 20; i += 1) {
      const res = await agent
        .post('/api/auth/login')
        .send({ username: 'sara', password: 'wrong-password' });
      assert.equal(res.status, 401, `attempt ${i + 1}`);
      assert.equal(res.body.error.code, 'invalid_credentials');
    }

    const limited = await agent
      .post('/api/auth/login')
      .send({ username: 'sara', password: 'wrong-password' });
    assert.equal(limited.status, 429);
    assert.equal(limited.body.error.code, 'rate_limited');
    assert.equal(
      limited.body.error.message,
      'Too many sign-in attempts. Wait a minute and try again.',
    );
    assert.ok(limited.body.requestId);
    assert.equal(limited.headers['x-request-id'], limited.body.requestId);
  });
});

// ---------------------------------------------------------------------------
// SQL injection resistance
// ---------------------------------------------------------------------------

describe('SQL injection resistance', () => {
  test('q payloads match nothing and never alter the tables', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const before = tableCounts(db);

    for (const q of [
      "' OR '1'='1",
      "'; DROP TABLE incidents; --",
      "' UNION SELECT * FROM users --",
      "timeout' OR '1'='1' --",
    ]) {
      const res = await agent.get('/api/incidents').query({ q });
      assert.equal(res.status, 200, q);
      assert.equal(res.body.total, 0, q);
    }

    const after = await agent.get('/api/incidents');
    assert.equal(after.status, 200);
    assert.equal(after.body.total, 10);
    assert.deepEqual(tableCounts(db), before);
  });

  test('service, severity and status payloads are rejected as invalid_query', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const before = tableCounts(db);

    const cases = [
      [{ service: "payments-api' OR '1'='1" }, 'service'],
      [{ service: "'; DROP TABLE incidents; --" }, 'service'],
      [{ severity: "SEV1' OR '1'='1" }, 'severity'],
      [{ severity: "SEV1' UNION SELECT * FROM users --" }, 'severity'],
      [{ status: "Triggered' OR '1'='1" }, 'status'],
      [{ status: "open' OR status='Resolved" }, 'status'],
    ];
    for (const [query, field] of cases) {
      const res = await agent.get('/api/incidents').query(query);
      assert.equal(res.status, 400, JSON.stringify(query));
      assert.equal(res.body.error.code, 'invalid_query');
      assert.ok(res.body.error.fields[field], `expected fields.${field}`);
      assert.equal(res.headers['x-request-id'], res.body.requestId);
    }
    assert.deepEqual(tableCounts(db), before);
    assert.equal((await agent.get('/api/incidents')).body.total, 10);
  });

  test('incident id payloads are 404 not_found and never reach SQL as code', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const before = tableCounts(db);

    for (const id of [
      '10 OR 1=1',
      '10; DROP TABLE incidents; --',
      '10 UNION SELECT * FROM users',
      "10' OR '1'='1",
    ]) {
      const res = await agent.get(`/api/incidents/${encodeURIComponent(id)}`);
      assert.equal(res.status, 404, id);
      assert.equal(res.body.error.code, 'not_found');
    }
    assert.deepEqual(tableCounts(db), before);
    assert.equal((await agent.get('/api/incidents/10')).status, 200);
  });

  test('login username payloads never bypass authentication, even with the real password', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const before = tableCounts(db);

    for (const username of [
      "' OR '1'='1' --",
      "sara' --",
      "sara' OR '1'='1",
      "'; DROP TABLE users; --",
    ]) {
      const agent = request.agent(app);
      const res = await agent.post('/api/auth/login').send({ username, password: PASSWORD });
      assert.equal(res.status, 401, username);
      assert.equal(res.body.error.code, 'invalid_credentials');
      assert.equal((await agent.get('/api/auth/me')).status, 401, 'no session was established');
    }

    assert.deepEqual(tableCounts(db), before);
    const legit = await signIn(app, 'sara');
    assert.equal((await legit.get('/api/auth/me')).status, 200);
  });
});

// ---------------------------------------------------------------------------
// RBAC and IDOR enforcement (D6)
// ---------------------------------------------------------------------------

describe('RBAC and IDOR enforcement', () => {
  test('401 unauthenticated on protected incident endpoints without a session', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));

    const checks = [
      request(app).get('/api/incidents'),
      request(app).get('/api/incidents/10'),
      request(app)
        .patch('/api/incidents/10/status')
        .send({ status: 'Acknowledged', expectedStatus: 'Triggered' }),
      request(app).patch('/api/incidents/10').send(EDIT),
      request(app).delete('/api/incidents/10'),
    ];
    for (const pending of checks) {
      const res = await pending;
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, 'unauthenticated');
      assert.ok(res.body.requestId);
      assert.equal(res.headers['x-request-id'], res.body.requestId);
    }
  });

  test('403 for a reporter changing status and for a responder on the wrong team', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const ack = { status: 'Acknowledged', expectedStatus: 'Triggered' };

    const sara = await signIn(app, 'sara'); // reporter of incident 10
    const reporterRes = await sara.patch('/api/incidents/10/status').send(ack);
    assert.equal(reporterRes.status, 403);
    assert.equal(reporterRes.body.error.code, 'forbidden');
    assert.equal(
      reporterRes.body.error.message,
      'Only responders can change the status of an incident.',
    );

    const omar = await signIn(app, 'omar'); // Payments; incident 10 is Identity-owned
    const wrongTeam = await omar.patch('/api/incidents/10/status').send(ack);
    assert.equal(wrongTeam.status, 403);
    assert.equal(wrongTeam.body.error.code, 'forbidden');
    assert.equal(
      wrongTeam.body.error.message,
      'Only responders on the Identity team can update this incident.',
    );

    const row = db.prepare('SELECT status FROM incidents WHERE id = 10').get();
    assert.equal(row.status, 'Triggered', 'rejected status changes write nothing');
  });

  test('403 for a non-reporter editing or withdrawing; the incident survives', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const mariam = await signIn(app, 'mariam'); // not the reporter of incident 10

    const edit = await mariam.patch('/api/incidents/10').send(EDIT);
    assert.equal(edit.status, 403);
    assert.equal(edit.body.error.code, 'forbidden');
    assert.equal(
      edit.body.error.message,
      'Only the person who reported this incident can change it.',
    );

    const withdraw = await mariam.delete('/api/incidents/10');
    assert.equal(withdraw.status, 403);
    assert.equal(withdraw.body.error.code, 'forbidden');
    assert.equal(
      withdraw.body.error.message,
      'Only the person who reported this incident can withdraw it.',
    );

    const sara = await signIn(app, 'sara');
    const detail = await sara.get('/api/incidents/10');
    assert.equal(detail.status, 200);
    assert.equal(detail.body.title, 'Login page returns 502 for all users');
  });

  test('409 not_editable for reporter edit/withdraw after the incident left Triggered', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));

    const nour = await signIn(app, 'nour'); // Identity responder, owning team
    const ack = await nour
      .patch('/api/incidents/10/status')
      .send({ status: 'Acknowledged', expectedStatus: 'Triggered' });
    assert.equal(ack.status, 200);

    const sara = await signIn(app, 'sara'); // the reporter
    const edit = await sara.patch('/api/incidents/10').send(EDIT);
    assert.equal(edit.status, 409);
    assert.equal(edit.body.error.code, 'not_editable');
    assert.equal(
      edit.body.error.message,
      'This incident is already Acknowledged, so the report can no longer be changed.',
    );

    const withdraw = await sara.delete('/api/incidents/10');
    assert.equal(withdraw.status, 409);
    assert.equal(withdraw.body.error.code, 'not_editable');
    assert.equal(
      withdraw.body.error.message,
      'This incident is already Acknowledged, so it can no longer be withdrawn.',
    );
  });
});

// ---------------------------------------------------------------------------
// Mass assignment / parameter tampering
// ---------------------------------------------------------------------------

describe('mass assignment resistance', () => {
  const tamperedFields = {
    id: 1,
    status: 'Resolved',
    reporterId: 4,
    createdAt: TAMPERED,
    updatedAt: TAMPERED,
    acknowledgedAt: TAMPERED,
    mitigatedAt: TAMPERED,
    resolvedAt: TAMPERED,
    resolutionSummary: 'tampered summary',
    rootCause: 'tampered root cause',
  };

  test('POST ignores tampered id, status, reporterId, timestamps and resolution fields', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const mariam = await signIn(app, 'mariam'); // reporter id 3

    const res = await mariam.post('/api/incidents').send({ ...REPORT, ...tamperedFields });
    assert.equal(res.status, 201);
    assert.notEqual(res.body.id, 1, 'client-supplied id is ignored');
    assert.equal(res.body.status, 'Triggered', 'client-supplied status is ignored');
    assert.equal(res.body.reporter.id, 3, 'reporter is the signed-in user, not reporterId 4');
    assert.equal(res.body.createdAt, NOW.toISOString(), 'server owns createdAt');
    assert.equal(res.body.updatedAt, NOW.toISOString(), 'server owns updatedAt');
    assert.equal(res.body.acknowledgedAt, null);
    assert.equal(res.body.mitigatedAt, null);
    assert.equal(res.body.resolvedAt, null);
    assert.equal(res.body.resolutionSummary, null);
    assert.equal(res.body.rootCause, null);

    const row = db.prepare('SELECT * FROM incidents WHERE id = ?').get(res.body.id);
    assert.equal(row.status, 'Triggered');
    assert.equal(row.reporter_id, 3);
    assert.equal(row.acknowledged_at, null);
    assert.equal(row.resolved_at, null);
    assert.equal(row.resolution_summary, null);
  });

  test('reporter PATCH ignores tampered ownership, status, timestamps and resolution fields', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const sara = await signIn(app, 'sara'); // reporter of incident 10 (id 1)

    const res = await sara.patch('/api/incidents/10').send({ ...EDIT, ...tamperedFields });
    assert.equal(res.status, 200);
    assert.equal(res.body.id, 10);
    assert.equal(res.body.title, EDIT.title, 'the legitimate edit still applies');
    assert.equal(res.body.status, 'Triggered');
    assert.equal(res.body.reporter.id, 1, 'reporter cannot be reassigned');
    assert.equal(res.body.createdAt, '2026-12-10T11:42:00.000Z', 'createdAt is unchanged');
    assert.equal(res.body.updatedAt, NOW.toISOString(), 'updatedAt is server-set');
    assert.equal(res.body.acknowledgedAt, null);
    assert.equal(res.body.resolvedAt, null);
    assert.equal(res.body.resolutionSummary, null);
  });

  test('status PATCH ignores tampered timestamps and non-resolution fields', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const nour = await signIn(app, 'nour');

    const statusTampering = { ...tamperedFields };
    delete statusTampering.status;
    const res = await nour.patch('/api/incidents/10/status').send({
      ...statusTampering,
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
      note: 'On it.',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Acknowledged');
    assert.equal(res.body.createdAt, '2026-12-10T11:42:00.000Z');
    assert.equal(res.body.acknowledgedAt, NOW.toISOString(), 'acknowledgedAt is server-set');
    assert.equal(res.body.resolvedAt, null);
    assert.equal(res.body.resolutionSummary, null, 'summary is stored only on Resolved');
    assert.equal(res.body.rootCause, null);
  });
});

// ---------------------------------------------------------------------------
// Secret and log hygiene
// ---------------------------------------------------------------------------

describe('secret and log hygiene', () => {
  test('no password_hash or stored hash appears in any API response', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const passwordHash = db
      .prepare('SELECT password_hash FROM users WHERE username = ?')
      .get('sara').password_hash;
    assert.match(passwordHash, /^\$2[aby]\$/, 'seeded passwords are stored as bcrypt hashes');

    const assertClean = (body, label) => {
      const text = JSON.stringify(body);
      assert.ok(!text.includes('password_hash'), `${label}: password_hash leaked`);
      assert.ok(!text.includes('passwordHash'), `${label}: passwordHash leaked`);
      assert.ok(!text.includes(passwordHash), `${label}: stored hash leaked`);
    };

    const agent = request.agent(app);
    const login = await agent
      .post('/api/auth/login')
      .send({ username: 'sara', password: PASSWORD });
    assert.equal(login.status, 200);
    assertClean(login.body, 'login');

    assertClean((await agent.get('/api/auth/me')).body, 'me');
    assertClean((await agent.get('/api/incidents')).body, 'incident list');
    assertClean((await agent.get('/api/incidents/10')).body, 'incident detail');
    assertClean((await agent.get('/api/services')).body, 'services');

    const created = await agent.post('/api/incidents').send(REPORT);
    assert.equal(created.status, 201);
    assertClean(created.body, 'created incident');
  });

  test('pino redacts cookie, authorization, password, passwordHash, password_hash and sessionSecret', async (t) => {
    const chunks = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    t.after(() => destination.end());
    const logger = createLogger({ destination, level: 'info' });
    logger.info(
      {
        password: 'top-level-password-secret',
        sessionSecret: 'top-level-session-secret',
        user: {
          password: 'nested-password-secret',
          passwordHash: 'nested-hash-secret',
          password_hash: 'nested-password-hash-secret',
          sessionSecret: 'nested-session-secret',
        },
        req: {
          headers: { cookie: 'sre.sid=cookie-secret', authorization: 'Bearer token-secret' },
        },
        res: { headers: { 'set-cookie': 'sre.sid=cookie-secret' } },
      },
      'redaction probe',
    );
    logger.flush?.();
    await new Promise((resolve) => setImmediate(resolve));
    const output = chunks.join('');
    assert.ok(output.includes('[REDACTED]'), 'redacted values are replaced with [REDACTED]');
    for (const secret of [
      'top-level-password-secret',
      'top-level-session-secret',
      'nested-password-secret',
      'nested-hash-secret',
      'nested-password-hash-secret',
      'nested-session-secret',
      'cookie-secret',
      'token-secret',
    ]) {
      assert.ok(!output.includes(secret), `${secret} must not appear in logs`);
    }
  });
});
