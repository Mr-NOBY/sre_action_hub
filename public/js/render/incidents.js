/** Incidents page (J1): summary strip, result count, list, empty and error states. */
import {
  errorCallout,
  h,
  icon,
  region,
  severityBadge,
  skeletons,
  statusBadge,
  setChildren,
} from './dom.js';
import { activeFilterCount, isOpen, summaryStats, timeOpen } from '../derive.js';
import { formatDuration, isoDuration, pluralize } from '../format.js';

export function renderIncidentsPage(state, prev) {
  if (state.services !== prev.services) renderServiceFilter(state);

  const dataChanged =
    state.incidents !== prev.incidents ||
    state.request !== prev.request ||
    state.filters !== prev.filters;

  if (dataChanged) {
    renderStats(state);
    renderCount(state);
    renderList(state);
  } else if (state.now !== prev.now) {
    updateTimes(state);
  }
}

/** Service filter options come from the catalogue, grouped by owning team. */
function renderServiceFilter({ services, filters }) {
  if (!services.length) return;
  const select = document.querySelector('[data-form="filters"] [name="service"]');
  const teams = Map.groupBy(services, (service) => service.team.name);
  setChildren(
    select,
    h('option', { value: '' }, 'All services'),
    [...teams].map(([team, items]) =>
      h(
        'optgroup',
        { label: team },
        items.map((service) => h('option', { value: service.slug }, service.name)),
      ),
    ),
  );
  select.value = filters?.service ?? '';
}

function renderStats({ incidents, now, hasLoaded }) {
  const stats = summaryStats(incidents, now);
  const value = (n) => (hasLoaded ? String(n) : '–');
  setChildren(
    region('stats'),
    stat(value(stats.open), 'Open incidents'),
    stat(value(stats.openSev1), 'Open SEV1', stats.openSev1 > 0),
    stat(value(stats.unacknowledged), 'Not yet acknowledged'),
    stat(value(stats.resolvedLast7Days), 'Resolved in last 7 days'),
  );
}

function stat(value, label, alert = false) {
  return h(
    'li',
    { class: `stat${alert ? ' stat--alert' : ''}` },
    h('span', { class: 'stat__value' }, value),
    h('span', { class: 'stat__label' }, label),
  );
}

function renderCount({ request, total, filters, hasLoaded }) {
  let text;
  if (request.status === 'loading') text = 'Loading incidents…';
  else if (request.status === 'error') text = "Couldn't load incidents.";
  else if (!hasLoaded) text = '';
  else {
    const active = activeFilterCount(filters);
    text = `Showing ${pluralize(total, 'incident')}`;
    if (active) text += ` · ${pluralize(active, 'filter')} active`;
  }
  region('result-count').textContent = text;
}

function renderList(state) {
  const list = region('incident-list');
  const empty = region('empty-state');
  const errorBox = region('list-error');
  const { request, incidents, now, hasLoaded } = state;

  list.setAttribute('aria-busy', String(request.status === 'loading'));
  list.classList.toggle('is-stale', request.status === 'loading' && hasLoaded);

  errorBox.hidden = request.status !== 'error';
  setChildren(
    errorBox,
    request.status === 'error' ? errorCallout(request.error, { retry: true }) : '',
  );

  if (!hasLoaded) {
    list.hidden = request.status === 'error';
    setChildren(list, ...(request.status === 'loading' ? skeletons(3, 'skeleton-card') : []));
    empty.hidden = true;
    return;
  }

  empty.hidden = incidents.length > 0 || request.status === 'error';
  list.hidden = incidents.length === 0;
  setChildren(list, ...incidents.map((incident) => incidentCard(incident, now)));
}

function incidentCard(incident, now) {
  const open = isOpen(incident);
  return h(
    'li',
    {
      class: `incident-card incident-card--${incident.severity.toLowerCase()}${
        open ? '' : ' incident-card--resolved'
      }`,
    },
    h(
      'div',
      { class: 'incident-card__main' },
      h(
        'p',
        { class: 'incident-card__id' },
        h('span', { class: 'incident-card__number' }, incident.number),
        ` · ${incident.service.name}`,
      ),
      h(
        'h3',
        { class: 'incident-card__title' },
        h('a', { href: `incident.html?id=${incident.id}` }, incident.title),
      ),
    ),
    h(
      'div',
      { class: 'incident-card__badges badge-row' },
      severityBadge(incident.severity),
      statusBadge(incident.status),
    ),
    h(
      'div',
      { class: 'incident-card__meta' },
      h('span', {}, icon('clock'), open ? 'Open for ' : 'Resolved in ', timeOpenEl(incident, now)),
      h('span', {}, `Reported by ${incident.reporter.displayName}`),
    ),
  );
}

function timeOpenEl(incident, now) {
  const ms = timeOpen(now, incident);
  return h(
    'time',
    { datetime: isoDuration(ms), dataset: { timeOpen: incident.id } },
    formatDuration(ms),
  );
}

/**
 * Clock tick: update only the "open for" times, in place. Rebuilding the list
 * here would throw away keyboard focus every minute.
 */
function updateTimes({ incidents, now }) {
  const byId = new Map(incidents.map((incident) => [String(incident.id), incident]));
  for (const el of document.querySelectorAll('[data-time-open]')) {
    const incident = byId.get(el.dataset.timeOpen);
    if (!incident || !isOpen(incident)) continue;
    const ms = timeOpen(now, incident);
    el.textContent = formatDuration(ms);
    el.setAttribute('datetime', isoDuration(ms));
  }
}
