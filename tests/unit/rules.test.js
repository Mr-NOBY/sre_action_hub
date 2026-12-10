// Business rules shared by client and server (public/js/rules.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  STATUSES,
  TRANSITIONS,
  canTransition,
  deriveServiceStatus,
  meanDuration,
  validateIncidentInput,
  validateStatusChange,
} from '../../public/js/rules.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const valid = {
  serviceSlug: 'payments-api',
  severity: 'SEV3',
  title: 'Checkout is slow',
  impact: 'Checkout takes ten seconds for most users.',
  startedAt: '2026-12-10T11:30:00Z',
};
const check = (overrides, options = {}) =>
  validateIncidentInput({ ...valid, ...overrides }, { now: NOW, ...options });

describe('validateIncidentInput', () => {
  test('accepts a valid report and returns only allowed fields, trimmed', () => {
    const { value, errors } = check({
      title: '  Checkout is slow  ',
      id: 99,
      status: 'Resolved',
      reporterId: 7,
    });
    assert.deepEqual(errors, {});
    assert.deepEqual(value, {
      serviceSlug: 'payments-api',
      severity: 'SEV3',
      title: 'Checkout is slow',
      impact: 'Checkout takes ten seconds for most users.',
      startedAt: '2026-12-10T11:30:00.000Z',
    });
  });

  test('rejects an unknown service', () => {
    const { errors } = check({ serviceSlug: 'nope' }, { serviceExists: () => false });
    assert.match(errors.serviceSlug, /from the list/);
  });

  test('rejects a severity outside SEV1–SEV4', () => {
    assert.ok(check({ severity: 'SEV5' }).errors.severity);
    assert.ok(check({ severity: '' }).errors.severity);
  });

  test('title must be 5–120 characters after trimming', () => {
    assert.ok(check({ title: '   abc   ' }).errors.title);
    assert.equal(check({ title: 'abcde' }).errors.title, undefined);
    assert.equal(check({ title: 'x'.repeat(120) }).errors.title, undefined);
    assert.ok(check({ title: 'x'.repeat(121) }).errors.title);
  });

  test('impact must be 20–2000 characters for SEV3 and SEV4', () => {
    assert.ok(check({ impact: 'x'.repeat(19) }).errors.impact);
    assert.equal(check({ impact: 'x'.repeat(20) }).errors.impact, undefined);
    assert.ok(check({ impact: 'x'.repeat(2001) }).errors.impact);
  });

  test('business rule: SEV1 and SEV2 need at least 50 characters of impact', () => {
    for (const severity of ['SEV1', 'SEV2']) {
      assert.match(check({ severity, impact: 'x'.repeat(49) }).errors.impact, /at least 50/);
      assert.equal(check({ severity, impact: 'x'.repeat(50) }).errors.impact, undefined);
    }
    assert.equal(check({ severity: 'SEV3', impact: 'x'.repeat(49) }).errors.impact, undefined);
  });

  test('start time cannot be in the future (beyond one minute of clock skew)', () => {
    assert.equal(check({ startedAt: '2026-12-10T12:00:59Z' }).errors.startedAt, undefined);
    assert.match(check({ startedAt: '2026-12-10T12:01:01Z' }).errors.startedAt, /future/);
  });

  test('start time cannot be more than 7 days ago', () => {
    assert.equal(check({ startedAt: '2026-12-03T12:00:00Z' }).errors.startedAt, undefined);
    assert.match(check({ startedAt: '2026-12-03T11:59:59Z' }).errors.startedAt, /7 days/);
  });

  test('start time must include a time zone, so it means one instant', () => {
    assert.ok(check({ startedAt: '2026-12-10T11:30' }).errors.startedAt);
    assert.ok(check({ startedAt: 'yesterday' }).errors.startedAt);
    assert.equal(check({ startedAt: '2026-12-10T13:30:00+02:00' }).errors.startedAt, undefined);
    assert.equal(
      check({ startedAt: '2026-12-10T13:30:00+02:00' }).value.startedAt,
      '2026-12-10T11:30:00.000Z',
    );
  });

  test('non-object input reports every field as missing', () => {
    const { errors } = validateIncidentInput(null, { now: NOW });
    assert.deepEqual(Object.keys(errors).sort(), [
      'impact',
      'serviceSlug',
      'severity',
      'startedAt',
      'title',
    ]);
  });
});

describe('transitions', () => {
  const allowed = new Set([
    'Triggered>Acknowledged',
    'Acknowledged>Mitigated',
    'Acknowledged>Resolved',
    'Mitigated>Resolved',
  ]);

  test('every pair in the 4×4 table: only the four forward moves are allowed', () => {
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        assert.equal(canTransition(from, to), allowed.has(`${from}>${to}`), `${from} -> ${to}`);
      }
    }
  });

  test('Resolved is final and the table is frozen', () => {
    assert.deepEqual(TRANSITIONS.Resolved, []);
    assert.ok(Object.isFrozen(TRANSITIONS));
    assert.equal(canTransition('Unknown', 'Resolved'), false);
  });
});

describe('validateStatusChange', () => {
  test('Resolved requires a resolution summary', () => {
    assert.ok(validateStatusChange({ status: 'Resolved' }).errors.resolutionSummary);
    assert.ok(
      validateStatusChange({ status: 'Resolved', resolutionSummary: '   ' }).errors
        .resolutionSummary,
    );
    const ok = validateStatusChange({ status: 'Resolved', resolutionSummary: 'Rolled back.' });
    assert.deepEqual(ok.errors, {});
    assert.equal(ok.value.resolutionSummary, 'Rolled back.');
  });

  test('unknown status is a 400-style field error', () => {
    assert.ok(validateStatusChange({ status: 'Closed' }).errors.status);
  });

  test('resolution fields are dropped unless resolving', () => {
    const { value } = validateStatusChange({
      status: 'Mitigated',
      resolutionSummary: 'x',
      rootCause: 'y',
      note: '  Added cache nodes  ',
    });
    assert.equal(value.resolutionSummary, null);
    assert.equal(value.rootCause, null);
    assert.equal(value.note, 'Added cache nodes');
  });
});

describe('deriveServiceStatus', () => {
  test('is driven by the most severe open incident', () => {
    assert.equal(deriveServiceStatus([]), 'Operational');
    assert.equal(deriveServiceStatus(['SEV4']), 'Degraded');
    assert.equal(deriveServiceStatus(['SEV3', 'SEV4']), 'Degraded');
    assert.equal(deriveServiceStatus(['SEV4', 'SEV2']), 'Partial outage');
    assert.equal(deriveServiceStatus(['SEV2', 'SEV1', 'SEV3']), 'Major outage');
  });
});

describe('meanDuration (MTTA / MTTR)', () => {
  const incidents = [
    {
      createdAt: '2026-12-01T10:00:00Z',
      acknowledgedAt: '2026-12-01T10:04:00Z',
      resolvedAt: '2026-12-01T12:00:00Z',
    },
    { createdAt: '2026-12-02T10:00:00Z', acknowledgedAt: '2026-12-02T10:10:00Z', resolvedAt: null },
    { createdAt: '2026-12-03T10:00:00Z', acknowledgedAt: null, resolvedAt: null },
  ];

  test('averages only incidents that have both timestamps (hand-calculated)', () => {
    // MTTA: (4 min + 10 min) / 2 = 7 min
    assert.equal(meanDuration(incidents, 'createdAt', 'acknowledgedAt'), 7 * 60_000);
    // MTTR: only the first is resolved: 2 h
    assert.equal(meanDuration(incidents, 'createdAt', 'resolvedAt'), 2 * 3_600_000);
  });

  test('is null with no data', () => {
    assert.equal(meanDuration([], 'createdAt', 'resolvedAt'), null);
    assert.equal(meanDuration([incidents[2]], 'createdAt', 'acknowledgedAt'), null);
  });
});
