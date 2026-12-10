/**
 * Incident filters ⇄ URL query string. The URL is the source of truth on
 * load, so filtered views can be bookmarked and shared, and Back works.
 * Pure functions (unit-tested in Node).
 */
import { SEVERITIES, STATUSES } from './rules.js';

export const SORTS = Object.freeze(['newest', 'oldest', 'severity']);

export const DEFAULT_FILTERS = Object.freeze({
  q: '',
  service: '',
  severity: '',
  status: '',
  from: '',
  to: '',
  sort: 'newest',
});

export const MAX_QUERY_LENGTH = 100;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDay(value) {
  if (!DAY.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

/**
 * Reads filters from a query string. Values that can't be valid are dropped
 * instead of being sent to the server, so a hand-edited URL never breaks the page.
 */
export function parseFilters(search) {
  const params = new URLSearchParams(search);
  const get = (key) => (params.get(key) ?? '').trim();

  const filters = {
    q: get('q').slice(0, MAX_QUERY_LENGTH),
    service: SLUG.test(get('service')) ? get('service') : '',
    severity: SEVERITIES.includes(get('severity')) ? get('severity') : '',
    status: get('status') === 'open' || STATUSES.includes(get('status')) ? get('status') : '',
    from: isCalendarDay(get('from')) ? get('from') : '',
    to: isCalendarDay(get('to')) ? get('to') : '',
    sort: SORTS.includes(get('sort')) ? get('sort') : DEFAULT_FILTERS.sort,
  };

  // A reversed range is almost certainly a slip: swap it rather than show nothing.
  if (filters.from && filters.to && filters.from > filters.to) {
    [filters.from, filters.to] = [filters.to, filters.from];
  }
  return filters;
}

/** Filters → query string, leaving out defaults so URLs stay short. */
export function toQueryString(filters) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (key in DEFAULT_FILTERS && value && value !== DEFAULT_FILTERS[key]) params.set(key, value);
  }
  return params.toString();
}

/**
 * Where to go after signing in. Only a page of this app is allowed, so a
 * crafted ?next=https://evil.example link can't redirect users off-site.
 */
export function safeNextPage(next) {
  return typeof next === 'string' && /^[a-z]+\.html(\?[\w=&%.-]*)?$/.test(next)
    ? next
    : 'index.html';
}

/** A positive integer id from a string, or null. */
export function parseId(value) {
  return typeof value === 'string' && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null;
}
