// Business-rule verification suite (node:test + supertest against the real
// Express + SQLite stack). Unlike tests/api/api.test.js, which pins the HTTP
// contract, this suite verifies decisions D1-D5 and the J2 validation
// boundaries against the stored SQLite rows and incident_events, not just
// HTTP status codes. See docs/decisions.md and docs/api.md.
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { openDatabase, initSchema } from '../../server/db/index.js';
import { seedDatabase } from '../../server/db/seed.js';
import { createApp } from '../../server/app.js';
import { createLogger } from '../../server/lib/logger.js';
import { STATUSES, canTransition } from '../../public/js/rules.js';

const BASE_TIME = new Date('2026-12-10T12:00:00Z');
const PASSWORD = 'demo';
const SECRET = 'test-session-secret';
const MINUTE = 60_000;
const DAY_MS = 86_400_000;

function closeDb(db) {
  if (db?.open) db.close();
}

async function setup() {
  const db = openDatabase(':memory:');
  initSchema(db);
  await seedDatabase(db, { password: PASSWORD, now: new Date(BASE_TIME), bcryptRounds: 4 });
  let current = new Date(BASE_TIME);
  const app = createApp({
    db,
    sessionSecret: SECRET,
    logger: createLogger({ level: 'silent' }),
    now: () => new Date(current),
  });
  return {
    db,
    app,
    now: () => new Date(current),
    iso: () => new Date(current).toISOString(),
    advance: (ms) => {
      current = new Date(current.getTime() + ms);
    },
  };
}

async function signIn(app, username, password = PASSWORD) {
  const agent = request.agent(app);
  const res = await agent.post('/api/auth/login').send({ username, password });
  assert.equal(res.status, 200, `sign-in as ${username} should succeed`);
  return agent;
}

function incidentRow(db, id) {
  return db.prepare('SELECT * FROM incidents WHERE id = ?').get(id);
}

function incidentEvents(db, id) {
  return db.prepare('SELECT * FROM incident_events WHERE incident_id = ? ORDER BY id').all(id);
}

function incidentCount(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM incidents').get().n;
}

async function createIncident(ctx, agent, overrides = {}) {
  const res = await agent.post('/api/incidents').send({
    serviceSlug: 'cdn-edge',
    severity: 'SEV3',
    title: 'CDN images fail in Europe',
    impact: 'Product images return 503 for customers in Europe; pages load without pictures.',
    startedAt: new Date(ctx.now().getTime() - 10 * MINUTE).toISOString(),
    ...overrides,
  });
  assert.equal(res.status, 201, `create incident: got ${res.status} ${JSON.stringify(res.body)}`);
  return res.body;
}

async function changeStatus(agent, id, body) {
  const res = await agent.patch(`/api/incidents/${id}/status`).send(body);
  return res;
}

async function assertStatusChange(agent, id, body) {
  const res = await changeStatus(agent, id, body);
  assert.equal(res.status, 200, `status change ${JSON.stringify(body)}: got ${res.status}`);
  return res;
}

async function serviceBySlug(agent, slug) {
  const res = await agent.get('/api/services');
  assert.equal(res.status, 200);
  const service = res.body.items.find((item) => item.slug === slug);
  assert.ok(service, `service ${slug} must be listed`);
  return service;
}

/** Drives a fresh Triggered incident to `target` with legitimate moves. */
async function driveTo(ctx, responder, id, target) {
  if (target === 'Triggered') return;
  ctx.advance(5 * MINUTE);
  await assertStatusChange(responder, id, {
    status: 'Acknowledged',
    expectedStatus: 'Triggered',
  });
  if (target === 'Acknowledged') return;
  if (target === 'Mitigated') {
    ctx.advance(5 * MINUTE);
    await assertStatusChange(responder, id, {
      status: 'Mitigated',
      expectedStatus: 'Acknowledged',
    });
    return;
  }
  // Resolved: Acknowledged -> Resolved is an allowed D1 move.
  ctx.advance(5 * MINUTE);
  await assertStatusChange(responder, id, {
    status: 'Resolved',
    expectedStatus: 'Acknowledged',
    resolutionSummary: 'Fixed.',
  });
}

// ---------------------------------------------------------------------------
// D1: full 4x4 transition matrix, verified in SQLite
// ---------------------------------------------------------------------------

describe('D1: full 4x4 transition matrix persists to SQLite', () => {
  for (const from of STATUSES) {
    for (const to of STATUSES) {
      const allowed = canTransition(from, to);
      test(`${from} -> ${to} ${allowed ? 'succeeds and persists' : 'is rejected unchanged'}`, async (t) => {
        const ctx = await setup();
        t.after(() => closeDb(ctx.db));
        const reporter = await signIn(ctx.app, 'sara');
        const responder = await signIn(ctx.app, 'karim'); // cdn-edge is Platform-owned
        const created = await createIncident(ctx, reporter);
        await driveTo(ctx, responder, created.id, from);

        const beforeRow = incidentRow(ctx.db, created.id);
        const beforeEvents = incidentEvents(ctx.db, created.id);
        assert.equal(beforeRow.status, from);

        ctx.advance(7 * MINUTE);
        const attemptedAt = ctx.iso();
        const res = await changeStatus(responder, created.id, {
          status: to,
          expectedStatus: from,
          note: 'matrix probe',
          ...(to === 'Resolved' ? { resolutionSummary: 'Resolved by matrix probe.' } : {}),
        });

        const afterRow = incidentRow(ctx.db, created.id);
        const afterEvents = incidentEvents(ctx.db, created.id);

        if (allowed) {
          assert.equal(res.status, 200, `${from} -> ${to}: got ${res.status}`);
          assert.equal(res.body.status, to);
          assert.equal(afterRow.status, to);
          assert.equal(afterRow.updated_at, attemptedAt);
          assert.equal(afterRow.created_at, beforeRow.created_at);
          if (to === 'Acknowledged') {
            assert.equal(afterRow.acknowledged_at, attemptedAt);
          }
          if (to === 'Mitigated') {
            assert.equal(afterRow.mitigated_at, attemptedAt);
            assert.equal(afterRow.acknowledged_at, beforeRow.acknowledged_at);
          }
          if (to === 'Resolved') {
            assert.equal(afterRow.resolved_at, attemptedAt);
            assert.equal(afterRow.resolution_summary, 'Resolved by matrix probe.');
            assert.equal(afterRow.acknowledged_at, beforeRow.acknowledged_at);
          }
          assert.equal(res.body.updatedAt, attemptedAt);
          if (to === 'Acknowledged') assert.equal(res.body.acknowledgedAt, attemptedAt);
          if (to === 'Mitigated') assert.equal(res.body.mitigatedAt, attemptedAt);
          if (to === 'Resolved') assert.equal(res.body.resolvedAt, attemptedAt);
          assert.equal(afterEvents.length, beforeEvents.length + 1);
          const last = afterEvents.at(-1);
          assert.equal(last.type, 'status_change');
          assert.equal(last.from_status, from);
          assert.equal(last.to_status, to);
          assert.equal(last.created_at, attemptedAt);
        } else {
          assert.equal(res.status, 409, `${from} -> ${to}: got ${res.status}`);
          assert.equal(res.body.error.code, 'invalid_transition');
          assert.equal(res.body.error.message, `An incident can't move from ${from} to ${to}.`);
          assert.deepEqual(afterRow, beforeRow);
          assert.equal(afterEvents.length, beforeEvents.length);
          assert.deepEqual(afterEvents, beforeEvents);
        }
      });
    }
  }
});

// ---------------------------------------------------------------------------
// D2: the server owns every timestamp
// ---------------------------------------------------------------------------

describe('D2: server-owned timestamps ignore client-supplied values', () => {
  const tampered = '2020-01-01T00:00:00.000Z';

  test('POST ignores createdAt/updatedAt/acknowledgedAt/mitigatedAt/resolvedAt', async (t) => {
    const ctx = await setup();
    t.after(() => closeDb(ctx.db));
    const sara = await signIn(ctx.app, 'sara');
    const serverNow = ctx.iso();
    const res = await sara.post('/api/incidents').send({
      serviceSlug: 'cdn-edge',
      severity: 'SEV3',
      title: 'CDN images fail in Europe',
      impact: 'Product images return 503 for customers in Europe; pages load without pictures.',
      startedAt: new Date(BASE_TIME.getTime() - 10 * MINUTE).toISOString(),
      createdAt: tampered,
      updatedAt: tampered,
      acknowledgedAt: tampered,
      mitigatedAt: tampered,
      resolvedAt: tampered,
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.createdAt, serverNow);
    assert.equal(res.body.updatedAt, serverNow);
    assert.equal(res.body.acknowledgedAt, null);
    assert.equal(res.body.mitigatedAt, null);
    assert.equal(res.body.resolvedAt, null);

    const row = incidentRow(ctx.db, res.body.id);
    assert.equal(row.created_at, serverNow);
    assert.equal(row.updated_at, serverNow);
    assert.equal(row.acknowledged_at, null);
    assert.equal(row.mitigated_at, null);
    assert.equal(row.resolved_at, null);
  });

  test('PATCH status ignores client-supplied timestamps', async (t) => {
    const ctx = await setup();
    t.after(() => closeDb(ctx.db));
    const sara = await signIn(ctx.app, 'sara');
    const karim = await signIn(ctx.app, 'karim');
    const created = await createIncident(ctx, sara);
    const createdAt = created.createdAt;

    ctx.advance(9 * MINUTE);
    const ackAt = ctx.iso();
    const ack = await changeStatus(karim, created.id, {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
      createdAt: tampered,
      updatedAt: tampered,
      acknowledgedAt: tampered,
      mitigatedAt: tampered,
      resolvedAt: tampered,
    });
    assert.equal(ack.status, 200);
    assert.equal(ack.body.createdAt, createdAt);
    assert.equal(ack.body.acknowledgedAt, ackAt);
    assert.equal(ack.body.updatedAt, ackAt);
    assert.equal(ack.body.mitigatedAt, null);
    assert.equal(ack.body.resolvedAt, null);

    let row = incidentRow(ctx.db, created.id);
    assert.equal(row.created_at, createdAt);
    assert.equal(row.acknowledged_at, ackAt);
    assert.equal(row.updated_at, ackAt);
    assert.equal(row.mitigated_at, null);
    assert.equal(row.resolved_at, null);

    ctx.advance(11 * MINUTE);
    const resolvedAt = ctx.iso();
    const resolved = await changeStatus(karim, created.id, {
      status: 'Resolved',
      expectedStatus: 'Acknowledged',
      resolutionSummary: 'Fixed the CDN configuration.',
      createdAt: tampered,
      updatedAt: tampered,
      acknowledgedAt: tampered,
      mitigatedAt: tampered,
      resolvedAt: tampered,
    });
    assert.equal(resolved.status, 200);
    assert.equal(resolved.body.createdAt, createdAt);
    assert.equal(resolved.body.acknowledgedAt, ackAt);
    assert.equal(resolved.body.resolvedAt, resolvedAt);
    assert.equal(resolved.body.updatedAt, resolvedAt);

    row = incidentRow(ctx.db, created.id);
    assert.equal(row.created_at, createdAt);
    assert.equal(row.acknowledged_at, ackAt);
    assert.equal(row.resolved_at, resolvedAt);
    assert.equal(row.updated_at, resolvedAt);
  });
});

// ---------------------------------------------------------------------------
// D3: hand-calculated MTTA and MTTR
// ---------------------------------------------------------------------------

describe('D3: hand-calculated MTTA and MTTR', () => {
  test('means match hand calculations, round to the nearest second, null without data', async (t) => {
    const ctx = await setup();
    t.after(() => closeDb(ctx.db));
    const sara = await signIn(ctx.app, 'sara');
    const karim = await signIn(ctx.app, 'karim'); // Platform: cdn-edge + notifications-worker

    // No data yet: cdn-edge has no incidents; notifications-worker has one
    // Triggered incident with no acknowledgement or resolution.
    let cdn = await serviceBySlug(sara, 'cdn-edge');
    assert.equal(cdn.mtta, null);
    assert.equal(cdn.mttr, null);
    assert.equal(cdn.openCount, 0);
    assert.equal(cdn.incidentCount, 0);
    let notifications = await serviceBySlug(sara, 'notifications-worker');
    assert.equal(notifications.mtta, null);
    assert.equal(notifications.mttr, null);

    // Both incidents are created at BASE_TIME. A is acknowledged at +5m and
    // B at +15m, so MTTA = (5m + 15m) / 2 = 10m = 600000 ms. A is then
    // resolved at +40m, so MTTR = 40m = 2400000 ms (only A is resolved).
    const incidentA = await createIncident(ctx, sara, { title: 'CDN latency probe alpha' });
    const incidentB = await createIncident(ctx, sara, { title: 'CDN latency probe bravo' });

    ctx.advance(5 * MINUTE);
    await assertStatusChange(karim, incidentA.id, {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
    });
    ctx.advance(10 * MINUTE); // BASE + 15m
    await assertStatusChange(karim, incidentB.id, {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
    });

    cdn = await serviceBySlug(sara, 'cdn-edge');
    assert.equal(cdn.mtta, 600_000);
    assert.equal(cdn.mttr, null);

    ctx.advance(25 * MINUTE); // BASE + 40m
    await assertStatusChange(karim, incidentA.id, {
      status: 'Resolved',
      expectedStatus: 'Acknowledged',
      resolutionSummary: 'Cleared the CDN latency.',
    });

    cdn = await serviceBySlug(sara, 'cdn-edge');
    assert.equal(cdn.mtta, 600_000);
    assert.equal(cdn.mttr, 2_400_000);
    assert.equal(cdn.openCount, 1);
    assert.equal(cdn.incidentCount, 2);

    // Rounding to the nearest second: durations of 1500 ms and 1400 ms have
    // a mean of 1450 ms, which rounds to 1000 ms (nearest second). The
    // intermediate single duration of 1500 ms rounds to 2000 ms.
    const incidentC = await createIncident(ctx, sara, {
      serviceSlug: 'notifications-worker',
      title: 'Password reset emails are delayed',
    });
    ctx.advance(1500);
    await assertStatusChange(karim, incidentC.id, {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
    });
    notifications = await serviceBySlug(sara, 'notifications-worker');
    assert.equal(notifications.mtta, 2000);
    assert.equal(notifications.mttr, null);

    const incidentD = await createIncident(ctx, sara, {
      serviceSlug: 'notifications-worker',
      title: 'Push notifications arrive late',
    });
    ctx.advance(1400);
    await assertStatusChange(karim, incidentD.id, {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
    });
    notifications = await serviceBySlug(sara, 'notifications-worker');
    assert.equal(notifications.mtta, 1000);
  });
});

// ---------------------------------------------------------------------------
// D4: derived service status
// ---------------------------------------------------------------------------

describe('D4: derived service status transitions on a clean service', () => {
  test('Operational -> Degraded -> Partial outage -> Major outage and back', async (t) => {
    const ctx = await setup();
    t.after(() => closeDb(ctx.db));
    const sara = await signIn(ctx.app, 'sara');
    const karim = await signIn(ctx.app, 'karim');

    const expectStatus = async (status, openCount) => {
      const service = await serviceBySlug(sara, 'cdn-edge');
      assert.equal(service.status, status);
      assert.equal(service.openCount, openCount);
    };

    await expectStatus('Operational', 0);

    const sev4 = await createIncident(ctx, sara, {
      severity: 'SEV4',
      title: 'CDN favicon is outdated',
      impact: 'The favicon served by the CDN is the old logo; pages still work.',
    });
    await expectStatus('Degraded', 1);

    const sev3 = await createIncident(ctx, sara, {
      severity: 'SEV3',
      title: 'CDN images are slightly blurry',
      impact: 'Some product images render blurry on high-density screens today.',
    });
    await expectStatus('Degraded', 2);

    const sev2 = await createIncident(ctx, sara, {
      severity: 'SEV2',
      title: 'CDN images fail to load in Europe',
      impact: 'Product images return 503 for customers in Europe; pages load without pictures.',
    });
    await expectStatus('Partial outage', 3);

    const sev1 = await createIncident(ctx, sara, {
      severity: 'SEV1',
      title: 'CDN returns 500 for every page',
      impact: 'Every page served from the CDN returns HTTP 500 for all customers in every region.',
    });
    await expectStatus('Major outage', 4);

    // Resolve the SEV1 (Acknowledged -> Resolved): SEV2 becomes most severe.
    await assertStatusChange(karim, sev1.id, {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
    });
    await assertStatusChange(karim, sev1.id, {
      status: 'Resolved',
      expectedStatus: 'Acknowledged',
      resolutionSummary: 'Restored the CDN origin configuration.',
    });
    await expectStatus('Partial outage', 3);

    // Resolve the SEV2: SEV3/SEV4 remain, so the service is Degraded.
    await assertStatusChange(karim, sev2.id, {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
    });
    await assertStatusChange(karim, sev2.id, {
      status: 'Resolved',
      expectedStatus: 'Acknowledged',
      resolutionSummary: 'Restored image delivery in Europe.',
    });
    await expectStatus('Degraded', 2);

    // Withdraw the remaining Triggered reports (reporter-only, while Triggered).
    assert.equal((await sara.delete(`/api/incidents/${sev3.id}`)).status, 204);
    await expectStatus('Degraded', 1);

    assert.equal((await sara.delete(`/api/incidents/${sev4.id}`)).status, 204);
    await expectStatus('Operational', 0);
    const service = await serviceBySlug(sara, 'cdn-edge');
    assert.equal(service.incidentCount, 2);
  });
});

// ---------------------------------------------------------------------------
// D5: optimistic concurrency
// ---------------------------------------------------------------------------

describe('D5: optimistic concurrency rejects the stale responder', () => {
  test('second acknowledge with a stale expectedStatus is 409 and writes no event', async (t) => {
    const ctx = await setup();
    t.after(() => closeDb(ctx.db));
    const sara = await signIn(ctx.app, 'sara');

    // A second Platform responder, so both responders pass the team check
    // and the stale_status check (not a 403) decides the outcome.
    const karimHash = ctx.db
      .prepare('SELECT password_hash FROM users WHERE username = ?')
      .get('karim').password_hash;
    ctx.db
      .prepare(
        `INSERT INTO users (username, display_name, password_hash, role, team_slug)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run('nadia', 'Nadia Samy', karimHash, 'responder', 'platform');

    const karim = await signIn(ctx.app, 'karim');
    const nadia = await signIn(ctx.app, 'nadia');
    const created = await createIncident(ctx, sara);

    const ack = { status: 'Acknowledged', expectedStatus: 'Triggered', note: 'On it.' };
    assert.equal((await changeStatus(karim, created.id, ack)).status, 200);

    const stale = await changeStatus(nadia, created.id, ack);
    assert.equal(stale.status, 409);
    assert.equal(stale.body.error.code, 'stale_status');
    assert.equal(
      stale.body.error.message,
      'Karim Mostafa already changed this incident to Acknowledged. Review it and try again.',
    );

    const events = incidentEvents(ctx.db, created.id);
    assert.equal(events.filter((event) => event.type === 'status_change').length, 1);
    assert.equal(events.length, 2);
    assert.equal(events.at(-1).actor_id, 6); // karim, the first responder
    assert.equal(incidentRow(ctx.db, created.id).status, 'Acknowledged');
  });
});

// ---------------------------------------------------------------------------
// J2 validation boundaries
// ---------------------------------------------------------------------------

describe('J2: validation boundaries', () => {
  const atOffset = (ms) => new Date(BASE_TIME.getTime() + ms).toISOString();
  const validImpact = 'Product images return 503 for customers in Europe; pages load.';
  const basePayload = (overrides = {}) => ({
    serviceSlug: 'cdn-edge',
    severity: 'SEV3',
    title: 'Images fail to load',
    impact: validImpact,
    startedAt: atOffset(-10 * MINUTE),
    ...overrides,
  });

  const cases = [
    {
      label: 'title 4 characters is rejected',
      payload: basePayload({ title: 'a'.repeat(4) }),
      expected: 400,
      field: 'title',
    },
    {
      label: 'title 5 characters is accepted',
      payload: basePayload({ title: 'a'.repeat(5) }),
      expected: 201,
    },
    {
      label: 'title 120 characters is accepted',
      payload: basePayload({ title: 'a'.repeat(120) }),
      expected: 201,
    },
    {
      label: 'title 121 characters is rejected',
      payload: basePayload({ title: 'a'.repeat(121) }),
      expected: 400,
      field: 'title',
    },
    {
      label: 'SEV1 impact 49 characters is rejected',
      payload: basePayload({ severity: 'SEV1', impact: 'a'.repeat(49) }),
      expected: 400,
      field: 'impact',
    },
    {
      label: 'SEV1 impact 50 characters is accepted',
      payload: basePayload({ severity: 'SEV1', impact: 'a'.repeat(50) }),
      expected: 201,
    },
    {
      label: 'SEV2 impact 49 characters is rejected',
      payload: basePayload({ severity: 'SEV2', impact: 'a'.repeat(49) }),
      expected: 400,
      field: 'impact',
    },
    {
      label: 'SEV2 impact 50 characters is accepted',
      payload: basePayload({ severity: 'SEV2', impact: 'a'.repeat(50) }),
      expected: 201,
    },
    {
      label: 'SEV3 impact 19 characters is rejected',
      payload: basePayload({ severity: 'SEV3', impact: 'a'.repeat(19) }),
      expected: 400,
      field: 'impact',
    },
    {
      label: 'SEV3 impact 20 characters is accepted',
      payload: basePayload({ severity: 'SEV3', impact: 'a'.repeat(20) }),
      expected: 201,
    },
    {
      label: 'SEV4 impact 19 characters is rejected',
      payload: basePayload({ severity: 'SEV4', impact: 'a'.repeat(19) }),
      expected: 400,
      field: 'impact',
    },
    {
      label: 'SEV4 impact 20 characters is accepted',
      payload: basePayload({ severity: 'SEV4', impact: 'a'.repeat(20) }),
      expected: 201,
    },
    {
      label: 'startedAt 59 seconds in the future is accepted',
      payload: basePayload({ startedAt: atOffset(59_000) }),
      expected: 201,
    },
    {
      label: 'startedAt 61 seconds in the future is rejected',
      payload: basePayload({ startedAt: atOffset(61_000) }),
      expected: 400,
      field: 'startedAt',
    },
    {
      label: 'startedAt exactly 7 days ago is accepted',
      payload: basePayload({ startedAt: atOffset(-7 * DAY_MS) }),
      expected: 201,
    },
    {
      label: 'startedAt 7 days and 1 second ago is rejected',
      payload: basePayload({ startedAt: atOffset(-7 * DAY_MS - 1000) }),
      expected: 400,
      field: 'startedAt',
    },
  ];

  for (const { label, payload, expected, field } of cases) {
    test(label, async (t) => {
      const ctx = await setup();
      t.after(() => closeDb(ctx.db));
      const sara = await signIn(ctx.app, 'sara');
      const before = incidentCount(ctx.db);
      const res = await sara.post('/api/incidents').send(payload);
      assert.equal(res.status, expected, `${label}: got ${res.status} ${JSON.stringify(res.body)}`);
      if (expected === 400) {
        assert.equal(res.body.error.code, 'validation_failed');
        assert.ok(res.body.error.fields[field], `expected fields.${field}`);
        assert.equal(incidentCount(ctx.db), before);
      } else {
        assert.equal(incidentCount(ctx.db), before + 1);
        const row = incidentRow(ctx.db, res.body.id);
        assert.equal(row.title, payload.title.trim());
        assert.equal(row.impact, payload.impact.trim());
        assert.equal(row.started_at, new Date(payload.startedAt).toISOString());
      }
    });
  }
});
