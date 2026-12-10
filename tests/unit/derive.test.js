// Derived values used by the renderers (public/js/derive.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  activeFilterCount,
  allowedNextStatuses,
  canEditReport,
  canRespond,
  mttrScale,
  possibleDuplicates,
  serviceStatusSummary,
  sortServicesByStatus,
  summaryStats,
  timeOpen,
} from '../../public/js/derive.js';
import { DEFAULT_FILTERS } from '../../public/js/url.js';

const NOW = new Date('2026-12-10T12:00:00Z');
const payments = { slug: 'payments-api', team: { slug: 'payments' } };
const login = { slug: 'login-service', team: { slug: 'identity' } };

const incident = (overrides) => ({
  id: 1,
  severity: 'SEV3',
  status: 'Triggered',
  createdAt: '2026-12-10T11:00:00Z',
  resolvedAt: null,
  service: payments,
  reporter: { id: 1 },
  ...overrides,
});

describe('timeOpen', () => {
  test('counts until now while open', () => {
    assert.equal(timeOpen(NOW, incident()), 60 * 60_000);
  });
  test('counts until resolution once resolved, regardless of now', () => {
    const resolved = incident({ status: 'Resolved', resolvedAt: '2026-12-10T11:30:00Z' });
    assert.equal(timeOpen(NOW, resolved), 30 * 60_000);
  });
  test('never negative (clock behind the server)', () => {
    assert.equal(timeOpen(new Date('2026-12-10T10:00:00Z'), incident()), 0);
  });
});

describe('summaryStats', () => {
  test('counts open, open SEV1, unacknowledged and recently resolved', () => {
    const stats = summaryStats(
      [
        incident({ severity: 'SEV1' }),
        incident({ status: 'Acknowledged' }),
        incident({ status: 'Mitigated', severity: 'SEV1' }),
        incident({ status: 'Resolved', resolvedAt: '2026-12-09T12:00:00Z' }),
        incident({ status: 'Resolved', resolvedAt: '2026-12-01T12:00:00Z' }), // > 7 days
      ],
      NOW,
    );
    assert.deepEqual(stats, { open: 3, openSev1: 2, unacknowledged: 1, resolvedLast7Days: 1 });
  });
});

describe('activeFilterCount', () => {
  test('ignores defaults and sort order', () => {
    assert.equal(activeFilterCount(DEFAULT_FILTERS), 0);
    assert.equal(activeFilterCount({ ...DEFAULT_FILTERS, sort: 'severity' }), 0);
    assert.equal(
      activeFilterCount({
        ...DEFAULT_FILTERS,
        q: 'timeout',
        service: 'payments-api',
        status: 'open',
      }),
      3,
    );
  });
});

describe('possibleDuplicates', () => {
  const list = [
    incident({ id: 1 }),
    incident({ id: 2, status: 'Resolved' }),
    incident({ id: 3, service: login }),
    incident({ id: 4, status: 'Mitigated' }),
  ];
  test('open incidents on the chosen service only', () => {
    assert.deepEqual(
      possibleDuplicates(list, 'payments-api').map((i) => i.id),
      [1, 4],
    );
  });
  test('nothing until a service is chosen', () => {
    assert.deepEqual(possibleDuplicates(list, ''), []);
  });
});

describe('who may act (UI hints mirroring the server rule)', () => {
  const responder = { id: 4, role: 'responder', team: { slug: 'payments' } };
  const otherTeam = { id: 5, role: 'responder', team: { slug: 'identity' } };
  const reporter = { id: 1, role: 'reporter', team: null };

  test('canRespond: responders on the owning team only', () => {
    assert.equal(canRespond(responder, incident()), true);
    assert.equal(canRespond(otherTeam, incident()), false);
    assert.equal(canRespond(reporter, incident()), false);
    assert.equal(canRespond(null, incident()), false);
  });

  test('canEditReport: the reporter, while Triggered', () => {
    assert.equal(canEditReport(reporter, incident()), true);
    assert.equal(canEditReport(reporter, incident({ status: 'Acknowledged' })), false);
    assert.equal(canEditReport(responder, incident()), false);
  });

  test('allowedNextStatuses follows the transition table', () => {
    assert.deepEqual(allowedNextStatuses(incident()), ['Acknowledged']);
    assert.deepEqual(allowedNextStatuses(incident({ status: 'Acknowledged' })), [
      'Mitigated',
      'Resolved',
    ]);
    assert.deepEqual(allowedNextStatuses(incident({ status: 'Resolved' })), []);
    assert.deepEqual(allowedNextStatuses(null), []);
  });
});

describe('services', () => {
  const services = [
    { name: 'B', status: 'Operational', mttr: 60_000 },
    { name: 'A', status: 'Major outage', mttr: null },
    { name: 'C', status: 'Degraded', mttr: 240_000 },
    { name: 'D', status: 'Operational', mttr: 120_000 },
  ];

  test('serviceStatusSummary counts every status, including zero', () => {
    assert.deepEqual(serviceStatusSummary(services), {
      Operational: 2,
      Degraded: 1,
      'Partial outage': 0,
      'Major outage': 1,
    });
  });

  test('sortServicesByStatus: most severe first, then name', () => {
    assert.deepEqual(
      sortServicesByStatus(services).map((s) => s.name),
      ['A', 'C', 'B', 'D'],
    );
  });

  test('mttrScale: slowest first as a fraction of the slowest, skipping services without data', () => {
    assert.deepEqual(
      mttrScale(services).map(({ service, fraction }) => [service.name, fraction]),
      [
        ['C', 1],
        ['D', 0.5],
        ['B', 0.25],
      ],
    );
  });
});
