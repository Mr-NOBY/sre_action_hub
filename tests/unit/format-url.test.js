// Formatting (public/js/format.js) and URL ⇄ filter handling (public/js/url.js).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDateTime,
  formatDuration,
  incidentNumber,
  isoDuration,
  localInputToIso,
  pluralize,
  toDateTimeLocalValue,
} from '../../public/js/format.js';
import {
  DEFAULT_FILTERS,
  parseFilters,
  parseId,
  safeNextPage,
  toQueryString,
} from '../../public/js/url.js';

const MIN = 60_000;

describe('formatDuration', () => {
  test('formats minutes, hours and days compactly', () => {
    assert.equal(formatDuration(30_000), '<1m');
    assert.equal(formatDuration(18 * MIN), '18m');
    assert.equal(formatDuration(72 * MIN), '1h 12m');
    assert.equal(formatDuration(120 * MIN), '2h');
    assert.equal(formatDuration(26 * 60 * MIN), '1d 2h');
    assert.equal(formatDuration(48 * 60 * MIN), '2d');
  });
  test('shows a dash when there is no value', () => {
    assert.equal(formatDuration(null), '—');
    assert.equal(formatDuration(undefined), '—');
    assert.equal(formatDuration(-5), '—');
  });
});

test('isoDuration produces a valid <time> duration', () => {
  assert.equal(isoDuration(72 * MIN), 'PT1H12M');
  assert.equal(isoDuration(26 * 60 * MIN + 5 * MIN), 'P1DT2H5M');
  assert.equal(isoDuration(0), 'PT0M');
});

test('incidentNumber pads to four digits', () => {
  assert.equal(incidentNumber(42), 'INC-0042');
  assert.equal(incidentNumber(12345), 'INC-12345');
});

test('formatDateTime renders in the requested time zone', () => {
  assert.equal(formatDateTime('2026-12-10T18:05:00Z', 'UTC'), '10 Dec 2026, 18:05 UTC');
  assert.equal(formatDateTime(null), '—');
});

test('datetime-local values round-trip through UTC ISO in any time zone', () => {
  const local = '2026-12-10T20:05';
  const iso = localInputToIso(local);
  assert.match(iso, /Z$/);
  assert.equal(toDateTimeLocalValue(new Date(iso)), local);
  assert.equal(localInputToIso(''), '');
  assert.equal(localInputToIso('not a date'), '');
});

test('pluralize', () => {
  assert.equal(pluralize(1, 'incident'), '1 incident');
  assert.equal(pluralize(0, 'incident'), '0 incidents');
});

describe('parseFilters', () => {
  test('reads valid values', () => {
    assert.deepEqual(parseFilters('?q=timeout&service=payments-api&status=open&severity=SEV2'), {
      ...DEFAULT_FILTERS,
      q: 'timeout',
      service: 'payments-api',
      status: 'open',
      severity: 'SEV2',
    });
  });

  test('drops values that could never be valid', () => {
    assert.deepEqual(
      parseFilters('?severity=SEV9&status=closed&service=Bad%20Slug&from=2026-13-40&sort=random'),
      DEFAULT_FILTERS,
    );
  });

  test('swaps a reversed date range', () => {
    const filters = parseFilters('?from=2026-12-10&to=2026-12-01');
    assert.equal(filters.from, '2026-12-01');
    assert.equal(filters.to, '2026-12-10');
  });

  test('caps the search text length', () => {
    assert.equal(parseFilters(`?q=${'a'.repeat(500)}`).q.length, 100);
  });
});

test('toQueryString omits defaults and round-trips through parseFilters', () => {
  assert.equal(toQueryString(DEFAULT_FILTERS), '');
  const filters = { ...DEFAULT_FILTERS, q: 'login 502', status: 'open', sort: 'severity' };
  assert.equal(toQueryString(filters), 'q=login+502&status=open&sort=severity');
  assert.deepEqual(parseFilters(`?${toQueryString(filters)}`), filters);
});

test('safeNextPage only allows pages of this app (no open redirect)', () => {
  assert.equal(safeNextPage('incident.html?id=4'), 'incident.html?id=4');
  assert.equal(
    safeNextPage('index.html?q=timeout&status=open'),
    'index.html?q=timeout&status=open',
  );
  assert.equal(safeNextPage('https://evil.example/'), 'index.html');
  assert.equal(safeNextPage('//evil.example/x.html'), 'index.html');
  assert.equal(safeNextPage('javascript:alert(1)'), 'index.html');
  assert.equal(safeNextPage(null), 'index.html');
});

test('parseId accepts positive integers only', () => {
  assert.equal(parseId('42'), 42);
  assert.equal(parseId('0'), null);
  assert.equal(parseId('-1'), null);
  assert.equal(parseId('4.2'), null);
  assert.equal(parseId('42abc'), null);
  assert.equal(parseId(null), null);
});
