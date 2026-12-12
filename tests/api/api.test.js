// End-to-end API tests for the M3 Express server (supertest + node:test).
// Seed: NOW is fixed at 2026-12-10T12:00:00Z; incidents 1-10 match
// server/db/seed.js (same data as the M2 mock in public/js/mock/data.js).
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import request from 'supertest';
import { openDatabase, initSchema } from '../../server/db/index.js';
import { seedDatabase } from '../../server/db/seed.js';
import { createApp } from '../../server/app.js';
import { createLogger } from '../../server/lib/logger.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const PASSWORD = 'demo';
const SECRET = 'test-session-secret';

const REPORT = {
  serviceSlug: 'cdn-edge',
  severity: 'SEV2',
  title: 'Images fail to load',
  impact: 'Product images return 503 for customers in Europe; pages load without pictures.',
  startedAt: '2026-12-10T11:40:00Z',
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

function assertNoPasswordLeak(body, passwordHash) {
  const text = JSON.stringify(body);
  assert.ok(!text.includes('password_hash'), 'password_hash must not be returned');
  assert.ok(!text.includes('passwordHash'), 'passwordHash must not be returned');
  assert.ok(!text.includes(passwordHash), 'stored password hash must not be returned');
}

describe('GET /healthz', () => {
  test('200 { ok: true, db: ok } with an x-request-id header', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const res = await request(app).get('/healthz');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, db: 'ok' });
    assert.ok(res.headers['x-request-id']);
  });

  test('503 { ok: false, db: error } when the database is closed', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    closeDb(db);
    const res = await request(app).get('/healthz');
    assert.equal(res.status, 503);
    assert.deepEqual(res.body, { ok: false, db: 'error' });
    assert.ok(res.headers['x-request-id']);
  });
});

describe('auth', () => {
  test('401 unauthenticated carries requestId matching the x-request-id header', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    for (const path of ['/api/auth/me', '/api/incidents', '/api/services']) {
      const res = await request(app).get(path);
      assert.equal(res.status, 401, path);
      assert.equal(res.body.error.code, 'unauthenticated');
      assert.equal(res.body.error.message, 'Sign in to continue.');
      assert.ok(res.body.requestId);
      assert.equal(res.headers['x-request-id'], res.body.requestId);
    }
  });

  test('400 validation_failed when username or password is missing/empty', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const bodies = [
      {},
      { username: 'sara' },
      { password: PASSWORD },
      { username: '   ', password: PASSWORD },
      { username: 'sara', password: '' },
    ];
    for (const body of bodies) {
      const res = await request(app).post('/api/auth/login').send(body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.error.code, 'validation_failed');
      assert.equal(res.body.error.message, 'Enter your username and password.');
      assert.ok(res.body.requestId);
    }
  });

  test('401 invalid_credentials for a wrong password or unknown user, without signing in', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    for (const body of [
      { username: 'sara', password: 'nope' },
      { username: 'nobody', password: PASSWORD },
    ]) {
      const agent = request.agent(app);
      const res = await agent.post('/api/auth/login').send(body);
      assert.equal(res.status, 401);
      assert.equal(res.body.error.code, 'invalid_credentials');
      assert.equal(res.body.error.message, 'Username or password is incorrect.');
      assert.equal((await agent.get('/api/auth/me')).status, 401);
    }
  });

  test('200 login sets an HttpOnly SameSite=Lax session cookie and returns the user', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = request.agent(app);
    const res = await agent.post('/api/auth/login').send({ username: 'sara', password: PASSWORD });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.user, {
      id: 1,
      username: 'sara',
      displayName: 'Sara Ali',
      role: 'reporter',
      team: null,
    });
    const cookie = (res.headers['set-cookie'] ?? []).join('; ');
    assert.match(cookie, /^sre\.sid=/);
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
  });

  test('login matches usernames case-insensitively after trimming', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = request.agent(app);
    const res = await agent
      .post('/api/auth/login')
      .send({ username: '  SaRa ', password: PASSWORD });
    assert.equal(res.status, 200);
    assert.equal(res.body.user.username, 'sara');
  });

  test('GET /api/auth/me returns 200 { user } for the signed-in user', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'omar');
    const res = await agent.get('/api/auth/me');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.user, {
      id: 4,
      username: 'omar',
      displayName: 'Omar Hassan',
      role: 'responder',
      team: { slug: 'payments', name: 'Payments' },
    });
  });

  test('POST /api/auth/logout is 204, clears the cookie and ends the session', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    assert.equal((await agent.get('/api/auth/me')).status, 200);
    const res = await agent.post('/api/auth/logout');
    assert.equal(res.status, 204);
    assert.equal(res.text, '');
    assert.match((res.headers['set-cookie'] ?? []).join('; '), /sre\.sid=;/);
    assert.equal((await agent.get('/api/auth/me')).status, 401);
  });

  test('429 rate_limited with the standard error envelope after too many attempts', async (t) => {
    const { db, app } = await setup({ loginRateLimit: { windowMs: 60_000, limit: 2 } });
    t.after(() => closeDb(db));
    const agent = request.agent(app);
    for (let i = 0; i < 2; i += 1) {
      const res = await agent.post('/api/auth/login').send({ username: 'sara', password: 'wrong' });
      assert.equal(res.status, 401);
    }
    const res = await agent.post('/api/auth/login').send({ username: 'sara', password: 'wrong' });
    assert.equal(res.status, 429);
    assert.equal(res.body.error.code, 'rate_limited');
    assert.equal(res.body.error.message, 'Too many sign-in attempts. Wait a minute and try again.');
    assert.ok(res.body.requestId);
    assert.equal(res.headers['x-request-id'], res.body.requestId);
  });

  test('unknown /api route is 404 not_found "No such endpoint."', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const res = await agent.get('/api/nope');
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'not_found');
    assert.equal(res.body.error.message, 'No such endpoint.');
    assert.equal(res.headers['x-request-id'], res.body.requestId);
  });

  test('static pages are served without a session; unknown non-api paths are JSON 404', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const home = await request(app).get('/');
    assert.equal(home.status, 200);
    assert.match(home.headers['content-type'], /text\/html/);
    assert.match(home.text, /SRE Alert Hub/);
    assert.ok(home.headers['x-request-id']);

    const missing = await request(app).get('/no-such-page');
    assert.equal(missing.status, 404);
    assert.equal(missing.body.error.code, 'not_found');
    assert.equal(missing.headers['x-request-id'], missing.body.requestId);
  });
});

describe('J1: list and filter', () => {
  test('search + service + status=open returns exactly the matching incident', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const res = await agent.get('/api/incidents').query({
      q: 'timeout',
      service: 'payments-api',
      status: 'open',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.items.map((i) => i.title),
      ['Payments API timeouts on card authorisation'],
    );
    assert.equal(res.body.total, 1);
    assert.ok(!('events' in res.body.items[0]), 'list items omit events');

    const upper = await agent
      .get('/api/incidents')
      .query({ q: 'TIMEOUT', service: 'payments-api' });
    assert.equal(upper.body.total, 2, 'search is case-insensitive (open + resolved match)');
  });

  test('status=open excludes Resolved incidents', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const res = await agent.get('/api/incidents').query({ status: 'open' });
    assert.equal(res.status, 200);
    assert.ok(res.body.items.every((i) => i.status !== 'Resolved'));
    assert.equal(res.body.total, 4);
    assert.deepEqual(
      res.body.items.map((i) => i.id).sort((a, b) => a - b),
      [7, 8, 9, 10],
    );
  });

  test('date range honours time-zone offsets, inclusive from and exclusive to', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');

    // 12:00+02:00 == 10:00Z and 13:00+02:00 == 11:00Z: only incident 9 (10:38Z) starts inside.
    const offset = await agent.get('/api/incidents').query({
      from: '2026-12-10T12:00:00+02:00',
      to: '2026-12-10T13:00:00+02:00',
    });
    assert.equal(offset.status, 200);
    assert.deepEqual(
      offset.body.items.map((i) => i.id),
      [9],
    );

    // from is inclusive (incident 9 starts exactly at from), to is exclusive
    // (incident 10 starts exactly at to and is excluded).
    const boundary = await agent.get('/api/incidents').query({
      from: '2026-12-10T10:38:00Z',
      to: '2026-12-10T11:39:00Z',
    });
    assert.deepEqual(
      boundary.body.items.map((i) => i.id),
      [9],
    );
  });

  test('sort orders: newest (default), oldest and severity', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');

    const newest = await agent.get('/api/incidents');
    assert.deepEqual(
      newest.body.items.map((i) => i.id),
      [10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
    );

    const oldest = await agent.get('/api/incidents').query({ sort: 'oldest' });
    assert.deepEqual(
      oldest.body.items.map((i) => i.id),
      [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    );

    const severity = await agent.get('/api/incidents').query({ sort: 'severity' });
    assert.deepEqual(
      severity.body.items.map((i) => i.id),
      [10, 3, 9, 4, 1, 8, 5, 2, 7, 6],
    );
  });

  test('400 invalid_query for unknown service/severity/status, bad dates, to <= from, bad sort, long q', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const cases = [
      [{ service: 'nope' }, 'service'],
      [{ severity: 'SEV9' }, 'severity'],
      [{ status: 'closed' }, 'status'],
      [{ from: '2026-12-10' }, 'from'],
      [{ to: 'soon' }, 'to'],
      [{ from: '2026-12-10T12:00:00Z', to: '2026-12-10T11:00:00Z' }, 'to'],
      // Same instant expressed in two zones: parsed timestamps compare equal.
      [{ from: '2026-12-10T12:00:00Z', to: '2026-12-10T14:00:00+02:00' }, 'to'],
      [{ sort: 'random' }, 'sort'],
      [{ q: 'a'.repeat(101) }, 'q'],
    ];
    for (const [query, field] of cases) {
      const res = await agent.get('/api/incidents').query(query);
      assert.equal(res.status, 400, JSON.stringify(query));
      assert.equal(res.body.error.code, 'invalid_query');
      assert.equal(res.body.error.message, 'Some filters are not valid.');
      assert.ok(res.body.error.fields[field], `expected fields.${field}`);
      assert.equal(res.headers['x-request-id'], res.body.requestId);
    }
    const serviceRes = await agent.get('/api/incidents').query({ service: 'nope' });
    assert.equal(serviceRes.body.error.fields.service, 'Unknown service "nope".');
  });

  test('404 not_found for unknown and non-integer incident ids', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    for (const id of ['999', 'abc', '0', '01', '-1', '1.5']) {
      const res = await agent.get(`/api/incidents/${id}`);
      assert.equal(res.status, 404, id);
      assert.equal(res.body.error.code, 'not_found');
      assert.equal(
        res.body.error.message,
        "This incident doesn't exist or was withdrawn by its reporter.",
      );
    }
  });

  test('GET /api/services carries derived status and hand-checked MTTA/MTTR', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const res = await agent.get('/api/services');
    assert.equal(res.status, 200);
    const bySlug = Object.fromEntries(res.body.items.map((s) => [s.slug, s]));
    assert.equal(bySlug['login-service'].status, 'Major outage');
    assert.equal(bySlug['payments-api'].status, 'Partial outage');
    assert.equal(bySlug['search-api'].status, 'Degraded');
    assert.equal(bySlug['cdn-edge'].status, 'Operational');
    // Payments API: acknowledged after 8 min and 6 min -> MTTA 7 min.
    assert.equal(bySlug['payments-api'].mtta, 7 * 60_000);
    // Only the first Payments API incident is resolved, after 145 min.
    assert.equal(bySlug['payments-api'].mttr, 145 * 60_000);
    assert.equal(bySlug['payments-api'].openCount, 1);
    assert.equal(bySlug['payments-api'].incidentCount, 2);
    assert.deepEqual(bySlug['payments-api'].team, { slug: 'payments', name: 'Payments' });
    // No data -> null MTTA/MTTR.
    assert.equal(bySlug['cdn-edge'].mtta, null);
    assert.equal(bySlug['cdn-edge'].mttr, null);
    assert.equal(bySlug['cdn-edge'].incidentCount, 0);
  });
});

describe('J2: create', () => {
  test('201 with Location; server ignores tampered id/status/reporter/timestamps and adds a created event', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'mariam');
    const res = await agent.post('/api/incidents').send({
      ...REPORT,
      id: 1,
      status: 'Resolved',
      reporterId: 4,
      createdAt: '2020-01-01T00:00:00.000Z',
      acknowledgedAt: '2020-01-01T00:00:00.000Z',
      resolutionSummary: 'tampered',
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.location, `/api/incidents/${res.body.id}`);
    assert.notEqual(res.body.id, 1);
    assert.equal(res.body.number, `INC-${String(res.body.id).padStart(4, '0')}`);
    assert.equal(res.body.status, 'Triggered');
    assert.equal(res.body.reporter.displayName, 'Mariam Fathy');
    assert.equal(res.body.reporter.id, 3);
    assert.equal(res.body.createdAt, NOW.toISOString());
    assert.equal(res.body.updatedAt, NOW.toISOString());
    assert.equal(res.body.acknowledgedAt, null);
    assert.equal(res.body.resolvedAt, null);
    assert.equal(res.body.resolutionSummary, null);
    assert.equal(res.body.events.length, 1);
    assert.equal(res.body.events[0].type, 'created');
    assert.equal(res.body.events[0].fromStatus, null);
    assert.equal(res.body.events[0].toStatus, 'Triggered');
    assert.equal(res.body.events[0].createdAt, NOW.toISOString());
    assert.equal(res.body.events[0].actor.displayName, 'Mariam Fathy');

    const services = (await agent.get('/api/services')).body.items;
    assert.equal(services.find((s) => s.slug === 'cdn-edge').status, 'Partial outage');
  });

  test('400 validation_failed for short SEV1 impact, future startedAt, >7d startedAt and unknown service', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');

    const shortImpact = await agent.post('/api/incidents').send({
      ...REPORT,
      severity: 'SEV1',
      impact: 'Images are broken for everyone.',
    });
    assert.equal(shortImpact.status, 400);
    assert.equal(shortImpact.body.error.code, 'validation_failed');
    assert.equal(shortImpact.body.error.message, 'Some fields need fixing.');
    assert.deepEqual(Object.keys(shortImpact.body.error.fields).sort(), ['impact']);
    assert.match(shortImpact.body.error.fields.impact, /at least 50 characters/);

    const future = await agent.post('/api/incidents').send({
      ...REPORT,
      startedAt: '2026-12-10T13:00:00Z',
    });
    assert.equal(future.status, 400);
    assert.ok(future.body.error.fields.startedAt);

    const tooOld = await agent.post('/api/incidents').send({
      ...REPORT,
      startedAt: '2026-12-02T11:00:00Z',
    });
    assert.equal(tooOld.status, 400);
    assert.ok(tooOld.body.error.fields.startedAt);

    const unknownService = await agent.post('/api/incidents').send({
      ...REPORT,
      serviceSlug: 'nope',
    });
    assert.equal(unknownService.status, 400);
    assert.ok(unknownService.body.error.fields.serviceSlug);
  });

  test('400 validation_failed for a malformed JSON body', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const res = await agent
      .post('/api/incidents')
      .set('Content-Type', 'application/json')
      .send('{invalid json');
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'validation_failed');
    assert.equal(res.body.error.message, 'Invalid JSON request body.');
    assert.ok(res.body.requestId);
    assert.equal(res.headers['x-request-id'], res.body.requestId);
  });

  test('413 payload_too_large for a body over the 64kb limit (defect M4-4)', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const res = await agent
      .post('/api/incidents')
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ ...REPORT, impact: 'x'.repeat(70_000) }));
    assert.equal(res.status, 413);
    assert.equal(res.body.error.code, 'payload_too_large');
    assert.equal(res.headers['x-request-id'], res.body.requestId);
  });

  test('415 unsupported_media_type for a non-UTF-8 charset (defect M4-5)', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    const res = await agent
      .post('/api/incidents')
      .set('Content-Type', 'application/json; charset=latin9')
      .send(JSON.stringify(REPORT));
    assert.equal(res.status, 415);
    assert.equal(res.body.error.code, 'unsupported_media_type');
    assert.equal(res.headers['x-request-id'], res.body.requestId);
  });

  test('a 500 error log line carries the same requestId the client sees (defect M4-6)', async (t) => {
    const lines = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(...chunk.toString().split('\n').filter(Boolean));
        callback();
      },
    });
    t.after(() => destination.end());
    const { db, app } = await setup({ logger: createLogger({ destination, level: 'info' }) });
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');

    db.close(); // the session lookup now throws, which is an unexpected server failure
    const res = await agent.get('/api/incidents');
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(res.status, 500);
    assert.equal(res.body.error.code, 'internal_error');
    const errorLine = lines.map((line) => JSON.parse(line)).find((l) => l.level === 50);
    assert.ok(errorLine, 'an error-level log line was written');
    assert.equal(errorLine.requestId, res.body.requestId, 'stack trace is findable by request id');
    assert.ok(errorLine.err?.stack, 'the line includes the stack trace');
  });
});

describe('J3: status changes', () => {
  test('403 for a reporter (even for a missing id) and for a responder on another team', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const ack = { status: 'Acknowledged', expectedStatus: 'Triggered' };

    const sara = await signIn(app, 'sara');
    const reporterRes = await sara.patch('/api/incidents/10/status').send(ack);
    assert.equal(reporterRes.status, 403);
    assert.equal(reporterRes.body.error.code, 'forbidden');
    assert.equal(
      reporterRes.body.error.message,
      'Only responders can change the status of an incident.',
    );
    // Role check runs before the existence check.
    assert.equal((await sara.patch('/api/incidents/999/status').send(ack)).status, 403);

    const omar = await signIn(app, 'omar'); // Payments responder; incident 10 is Identity.
    const wrongTeam = await omar.patch('/api/incidents/10/status').send(ack);
    assert.equal(wrongTeam.status, 403);
    assert.match(wrongTeam.body.error.message, /Identity team/);
    assert.equal(
      wrongTeam.body.error.message,
      'Only responders on the Identity team can update this incident.',
    );
  });

  test('owning-team responder walks Triggered -> Acknowledged -> Mitigated -> Resolved with server timestamps', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const nour = await signIn(app, 'nour');

    let res = await nour
      .patch('/api/incidents/10/status')
      .send({ status: 'Acknowledged', expectedStatus: 'Triggered', note: 'On it.' });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Acknowledged');
    assert.equal(res.body.acknowledgedAt, NOW.toISOString());
    assert.equal(res.body.updatedAt, NOW.toISOString());

    res = await nour.patch('/api/incidents/10/status').send({ status: 'Resolved' });
    assert.equal(res.status, 400, 'resolution summary is required');
    assert.equal(
      res.body.error.fields.resolutionSummary,
      'Enter a resolution summary to resolve the incident.',
    );

    res = await nour
      .patch('/api/incidents/10/status')
      .send({ status: 'Mitigated', expectedStatus: 'Acknowledged' });
    assert.equal(res.status, 200);
    assert.equal(res.body.mitigatedAt, NOW.toISOString());

    res = await nour.patch('/api/incidents/10/status').send({
      status: 'Resolved',
      expectedStatus: 'Mitigated',
      resolutionSummary: 'Restarted the gateway pods.',
      rootCause: 'Bad deploy.',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Resolved');
    assert.equal(res.body.resolvedAt, NOW.toISOString());
    assert.equal(res.body.resolutionSummary, 'Restarted the gateway pods.');
    assert.equal(res.body.rootCause, 'Bad deploy.');
    assert.deepEqual(
      res.body.events.map((e) => e.toStatus),
      ['Triggered', 'Acknowledged', 'Mitigated', 'Resolved'],
    );
    assert.deepEqual(
      res.body.events.map((e) => e.type),
      ['created', 'status_change', 'status_change', 'status_change'],
    );
    assert.equal(res.body.events[1].note, 'On it.');

    // Login Service now has no open incidents; MTTA/MTTR include incident 10
    // (created 11:42, acknowledged/resolved at NOW 12:00 -> 18 min) alongside
    // incident 3 (ack 9 min, resolved 100 min).
    const services = (await nour.get('/api/services')).body.items;
    const login = services.find((s) => s.slug === 'login-service');
    assert.equal(login.status, 'Operational');
    assert.equal(login.openCount, 0);
    assert.equal(login.mtta, 810_000);
    assert.equal(login.mttr, 3_540_000);
  });

  test('409 invalid_transition for every illegal pair in the 4x4 matrix', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agents = {};
    const agentFor = async (user) => {
      agents[user] ??= await signIn(app, user);
      return agents[user];
    };
    // Seed states: 10 Triggered (Identity/nour), 9 Acknowledged (Payments/omar),
    // 8 Mitigated (Platform/karim), 1 Resolved (Payments/omar).
    const cases = [
      { user: 'nour', id: 10, from: 'Triggered', to: 'Triggered' },
      { user: 'nour', id: 10, from: 'Triggered', to: 'Mitigated' },
      { user: 'nour', id: 10, from: 'Triggered', to: 'Resolved' },
      { user: 'omar', id: 9, from: 'Acknowledged', to: 'Triggered' },
      { user: 'omar', id: 9, from: 'Acknowledged', to: 'Acknowledged' },
      { user: 'karim', id: 8, from: 'Mitigated', to: 'Triggered' },
      { user: 'karim', id: 8, from: 'Mitigated', to: 'Acknowledged' },
      { user: 'karim', id: 8, from: 'Mitigated', to: 'Mitigated' },
      { user: 'omar', id: 1, from: 'Resolved', to: 'Triggered' },
      { user: 'omar', id: 1, from: 'Resolved', to: 'Acknowledged' },
      { user: 'omar', id: 1, from: 'Resolved', to: 'Mitigated' },
      { user: 'omar', id: 1, from: 'Resolved', to: 'Resolved' },
    ];
    for (const { user, id, from, to } of cases) {
      const agent = await agentFor(user);
      const body = { status: to, ...(to === 'Resolved' ? { resolutionSummary: 'Done.' } : {}) };
      const res = await agent.patch(`/api/incidents/${id}/status`).send(body);
      assert.equal(res.status, 409, `${from} -> ${to}`);
      assert.equal(res.body.error.code, 'invalid_transition', `${from} -> ${to}`);
      assert.equal(res.body.error.message, `An incident can't move from ${from} to ${to}.`);
    }
  });

  test('409 stale_status names who already changed the incident', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const nour = await signIn(app, 'nour');
    const ack = { status: 'Acknowledged', expectedStatus: 'Triggered' };
    assert.equal((await nour.patch('/api/incidents/10/status').send(ack)).status, 200);
    const res = await nour.patch('/api/incidents/10/status').send(ack);
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'stale_status');
    assert.match(res.body.error.message, /Nour Adel already changed/);
    assert.equal(
      res.body.error.message,
      'Nour Adel already changed this incident to Acknowledged. Review it and try again.',
    );
  });
});

describe('reporter edit and withdraw', () => {
  const EDIT = {
    serviceSlug: 'login-service',
    severity: 'SEV1',
    title: 'Login page still returns 502',
    impact: 'Every attempt to open the login page returns 502 Bad Gateway and no one can sign in.',
    startedAt: '2026-12-10T11:39:00Z',
  };

  test('reporter can edit while Triggered; edit adds an edited event', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const sara = await signIn(app, 'sara'); // reporter of incident 10
    const res = await sara.patch('/api/incidents/10').send(EDIT);
    assert.equal(res.status, 200);
    assert.equal(res.body.title, 'Login page still returns 502');
    assert.equal(res.body.updatedAt, NOW.toISOString());
    assert.deepEqual(
      res.body.events.map((e) => e.type),
      ['created', 'edited'],
    );
    assert.equal(res.body.events[1].fromStatus, null);
    assert.equal(res.body.events[1].toStatus, null);
    assert.equal(res.body.events[1].note, null);
    assert.equal(res.body.events[1].actor.displayName, 'Sara Ali');
  });

  test('403 for a non-reporter editing or withdrawing; 404 outranks 403', async (t) => {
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
    assert.equal(
      withdraw.body.error.message,
      'Only the person who reported this incident can withdraw it.',
    );

    assert.equal((await mariam.patch('/api/incidents/999').send(EDIT)).status, 404);
  });

  test('409 not_editable for edit and withdraw after the incident left Triggered', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const nour = await signIn(app, 'nour');
    assert.equal(
      (await nour.patch('/api/incidents/10/status').send({ status: 'Acknowledged' })).status,
      200,
    );
    const sara = await signIn(app, 'sara');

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

  test('reporter can withdraw while Triggered: 204 and a later GET is 404', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const sara = await signIn(app, 'sara');
    const res = await sara.delete('/api/incidents/10');
    assert.equal(res.status, 204);
    assert.equal(res.text, '');
    assert.equal((await sara.get('/api/incidents/10')).status, 404);
    const list = await sara.get('/api/incidents');
    assert.equal(list.body.total, 9);
  });
});

describe('security controls', () => {
  test('password_hash is never returned by login, me, the incident list or incident detail', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const passwordHash = db
      .prepare('SELECT password_hash FROM users WHERE username = ?')
      .get('sara').password_hash;
    assert.match(passwordHash, /^\$2[aby]\$/);

    const agent = request.agent(app);
    const login = await agent
      .post('/api/auth/login')
      .send({ username: 'sara', password: PASSWORD });
    assert.equal(login.status, 200);
    assertNoPasswordLeak(login.body, passwordHash);

    assertNoPasswordLeak((await agent.get('/api/auth/me')).body, passwordHash);
    assertNoPasswordLeak((await agent.get('/api/incidents')).body, passwordHash);
    assertNoPasswordLeak((await agent.get('/api/incidents/10')).body, passwordHash);
    assertNoPasswordLeak((await agent.get('/api/services')).body, passwordHash);
  });

  test('logger redacts passwords, password hashes, session secrets, cookies and authorization', async (t) => {
    const chunks = [];
    const destination = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const logger = createLogger({ destination, level: 'info' });
    logger.info(
      {
        password: 'hunter2-secret',
        user: {
          passwordHash: 'hash-secret',
          password_hash: 'hash2-secret',
          sessionSecret: 'session-secret',
        },
        req: { headers: { cookie: 'sre.sid=cookie-secret', authorization: 'Bearer token-secret' } },
        res: { headers: { 'set-cookie': 'sre.sid=cookie-secret' } },
      },
      'redaction probe',
    );
    logger.flush?.();
    await new Promise((resolve) => setImmediate(resolve));
    const output = chunks.join('');
    assert.ok(output.includes('[REDACTED]'), 'redacted values are replaced with [REDACTED]');
    for (const secret of [
      'hunter2-secret',
      'hash-secret',
      'hash2-secret',
      'session-secret',
      'cookie-secret',
      'token-secret',
    ]) {
      assert.ok(!output.includes(secret), `${secret} must not appear in logs`);
    }
    t.after(() => destination.end());
  });

  test('SQL injection strings in q match nothing and do not damage the database', async (t) => {
    const { db, app } = await setup();
    t.after(() => closeDb(db));
    const agent = await signIn(app, 'sara');
    for (const q of [
      "' OR '1'='1",
      "'; DROP TABLE incidents; --",
      "' UNION SELECT * FROM users --",
    ]) {
      const res = await agent.get('/api/incidents').query({ q });
      assert.equal(res.status, 200, q);
      assert.equal(res.body.total, 0, q);
    }
    const after = await agent.get('/api/incidents');
    assert.equal(after.status, 200);
    assert.equal(after.body.total, 10);
  });
});

describe('persistence across restart', () => {
  test('file-backed DB: session cookie and created incident survive closing and reopening', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'sre-alert-hub-test-'));
    let db2;
    try {
      const dbPath = join(dir, 'sre-alert-hub.db');
      const db1 = openDatabase(dbPath);
      initSchema(db1);
      await seedDatabase(db1, { password: PASSWORD, now: NOW, bcryptRounds: 4 });
      const app1 = createApp({
        db: db1,
        sessionSecret: SECRET,
        logger: createLogger({ level: 'silent' }),
        now: () => NOW,
      });
      const agent1 = request.agent(app1);
      const login = await agent1
        .post('/api/auth/login')
        .send({ username: 'sara', password: PASSWORD });
      assert.equal(login.status, 200);
      const cookiePair = (login.headers['set-cookie'] ?? [])[0].split(';')[0];
      assert.match(cookiePair, /^sre\.sid=/);

      const created = await agent1.post('/api/incidents').send(REPORT);
      assert.equal(created.status, 201);
      const incidentId = created.body.id;
      closeDb(db1);

      db2 = openDatabase(dbPath);
      initSchema(db2);
      const app2 = createApp({
        db: db2,
        sessionSecret: SECRET,
        logger: createLogger({ level: 'silent' }),
        now: () => NOW,
      });

      const me = await request(app2).get('/api/auth/me').set('Cookie', cookiePair);
      assert.equal(me.status, 200, 'the pre-restart session cookie still authenticates');
      assert.equal(me.body.user.username, 'sara');

      const detail = await request(app2)
        .get(`/api/incidents/${incidentId}`)
        .set('Cookie', cookiePair);
      assert.equal(detail.status, 200);
      assert.equal(detail.body.id, incidentId);
      assert.equal(detail.body.title, REPORT.title);
      assert.equal(detail.body.events.length, 1);
      assert.equal(detail.body.events[0].type, 'created');
    } finally {
      closeDb(db2);
      await rm(dir, { recursive: true, force: true });
    }
  });
});
