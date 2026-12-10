// Contract tests for the M2 mock backend (public/js/mock/server.js).
// They pin down the HTTP behaviour the M3 Express server must reproduce:
// the same cases become tests/api/*.test.js against the real server.
import { test, describe, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMockServer } from '../../public/js/mock/server.js';

const NOW = new Date('2026-12-10T12:00:00Z');

function memoryStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

let server;
const call = (method, url, body) => server.request(method, url, body);
const signIn = (username) => call('POST', '/api/auth/login', { username, password: 'demo' });

beforeEach(() => {
  server = createMockServer({
    storage: memoryStorage(),
    now: () => NOW,
    latencyMs: 0,
    log: () => {},
  });
});

describe('auth', () => {
  test('401 without a session, with a request id', async () => {
    const res = await call('GET', '/api/incidents');
    assert.equal(res.status, 401);
    assert.equal(res.body.error.code, 'unauthenticated');
    assert.ok(res.body.requestId);
    assert.equal(res.headers['x-request-id'], res.body.requestId);
  });

  test('wrong password is 401 and does not sign in', async () => {
    const res = await call('POST', '/api/auth/login', { username: 'sara', password: 'nope' });
    assert.equal(res.status, 401);
    assert.equal((await call('GET', '/api/auth/me')).status, 401);
  });
});

describe('J1: list and filter', () => {
  beforeEach(() => signIn('sara'));

  test('search + service + open returns exactly the matching incidents', async () => {
    const res = await call('GET', '/api/incidents?q=timeout&service=payments-api&status=open');
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.items.map((i) => i.title),
      ['Payments API timeouts on card authorisation'],
    );
    assert.equal(res.body.total, 1);
  });

  test('status=open excludes resolved incidents', async () => {
    const res = await call('GET', '/api/incidents?status=open');
    assert.ok(res.body.items.every((i) => i.status !== 'Resolved'));
    assert.equal(res.body.total, 4);
  });

  test('unknown severity or status is 400 with field messages', async () => {
    const res = await call('GET', '/api/incidents?severity=SEV9&status=closed');
    assert.equal(res.status, 400);
    assert.ok(res.body.error.fields.severity);
    assert.ok(res.body.error.fields.status);
  });

  test('unknown incident id is 404', async () => {
    assert.equal((await call('GET', '/api/incidents/999')).status, 404);
    assert.equal((await call('GET', '/api/incidents/abc')).status, 404);
  });

  test('services carry derived status and hand-checkable MTTA/MTTR', async () => {
    const { body } = await call('GET', '/api/services');
    const byName = Object.fromEntries(body.items.map((s) => [s.slug, s]));
    assert.equal(byName['login-service'].status, 'Major outage');
    assert.equal(byName['payments-api'].status, 'Partial outage');
    assert.equal(byName['search-api'].status, 'Degraded');
    assert.equal(byName['cdn-edge'].status, 'Operational');
    // Payments API: acknowledged after 8 min and 6 min → MTTA 7 min.
    assert.equal(byName['payments-api'].mtta, 7 * 60_000);
    // Only the first Payments API incident is resolved, after 145 min.
    assert.equal(byName['payments-api'].mttr, 145 * 60_000);
  });
});

describe('J2: create', () => {
  const report = {
    serviceSlug: 'cdn-edge',
    severity: 'SEV2',
    title: 'Images fail to load',
    impact: 'Product images return 503 for customers in Europe; pages load without pictures.',
    startedAt: '2026-12-10T11:40:00Z',
  };

  test('201 with Location; server sets status, reporter and timestamps', async () => {
    await signIn('mariam');
    const res = await call('POST', '/api/incidents', {
      ...report,
      status: 'Resolved', // tampered: must be ignored
      reporterId: 4,
      id: 1,
    });
    assert.equal(res.status, 201);
    assert.equal(res.headers.location, `/api/incidents/${res.body.id}`);
    assert.equal(res.body.status, 'Triggered');
    assert.equal(res.body.reporter.displayName, 'Mariam Fathy');
    assert.equal(res.body.createdAt, NOW.toISOString());
    assert.notEqual(res.body.id, 1);
    assert.equal(res.body.events.length, 1);

    const services = (await call('GET', '/api/services')).body.items;
    assert.equal(services.find((s) => s.slug === 'cdn-edge').status, 'Partial outage');
  });

  test('400 with field errors for a short SEV1 impact and a future start', async () => {
    await signIn('sara');
    const res = await call('POST', '/api/incidents', {
      ...report,
      severity: 'SEV1',
      impact: 'Images are broken for everyone.',
      startedAt: '2026-12-10T13:00:00Z',
    });
    assert.equal(res.status, 400);
    assert.deepEqual(Object.keys(res.body.error.fields).sort(), ['impact', 'startedAt']);
  });
});

describe('J3: status changes', () => {
  // Seed incident 10: "Login page returns 502", Identity team, Triggered.
  const ack = { status: 'Acknowledged', expectedStatus: 'Triggered' };

  test('403 for a reporter and for a responder on another team', async () => {
    await signIn('sara');
    assert.equal((await call('PATCH', '/api/incidents/10/status', ack)).status, 403);
    await signIn('omar'); // Payments
    const res = await call('PATCH', '/api/incidents/10/status', ack);
    assert.equal(res.status, 403);
    assert.match(res.body.error.message, /Identity team/);
  });

  test('owning-team responder can walk the incident to Resolved', async () => {
    await signIn('nour');
    let res = await call('PATCH', '/api/incidents/10/status', ack);
    assert.equal(res.status, 200);
    assert.equal(res.body.acknowledgedAt, NOW.toISOString());

    res = await call('PATCH', '/api/incidents/10/status', { status: 'Resolved' });
    assert.equal(res.status, 400, 'resolution summary is required');

    res = await call('PATCH', '/api/incidents/10/status', {
      status: 'Resolved',
      resolutionSummary: 'Restarted the gateway pods.',
      expectedStatus: 'Acknowledged',
    });
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'Resolved');
    assert.deepEqual(
      res.body.events.map((e) => e.toStatus),
      ['Triggered', 'Acknowledged', 'Resolved'],
    );
  });

  test('409 for Triggered → Resolved', async () => {
    await signIn('nour');
    const res = await call('PATCH', '/api/incidents/10/status', {
      status: 'Resolved',
      resolutionSummary: 'x',
    });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.code, 'invalid_transition');
  });

  test('409 when another responder changed it first (stale expectedStatus)', async () => {
    await signIn('nour');
    assert.equal((await call('PATCH', '/api/incidents/10/status', ack)).status, 200);
    const second = await call('PATCH', '/api/incidents/10/status', ack);
    assert.equal(second.status, 409);
    assert.equal(second.body.error.code, 'stale_status');
    assert.match(second.body.error.message, /Nour Adel already changed/);
  });
});

describe('reporter edit and withdraw', () => {
  test('only the reporter, only while Triggered', async () => {
    await signIn('mariam'); // not the reporter of incident 10
    assert.equal((await call('DELETE', '/api/incidents/10')).status, 403);

    await signIn('sara'); // reporter of incident 9 (Acknowledged) and 10 (Triggered)
    assert.equal((await call('DELETE', '/api/incidents/9')).status, 409);
    assert.equal((await call('DELETE', '/api/incidents/10')).status, 204);
    assert.equal((await call('GET', '/api/incidents/10')).status, 404);
  });
});
