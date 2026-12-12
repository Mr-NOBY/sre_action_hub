/** Services page: status summary, service cards and the response-time comparison. */
import { errorCallout, h, region, serviceStatusBadge, skeletons, setChildren } from './dom.js';
import { mttrScale, serviceStatusSummary, sortServicesByStatus } from '../derive.js';
import { formatDuration, pluralize } from '../format.js';
import { SERVICE_STATUSES } from '../rules.js';

export function renderServicesPage(state, prev) {
  if (state.services === prev.services && state.request === prev.request) return;
  const { services, request } = state;
  const loaded = services.length > 0;

  region('service-grid').setAttribute('aria-busy', String(request.status === 'loading'));
  setChildren(
    region('services-error'),
    request.status === 'error' ? errorCallout(request.error, { retry: true }) : '',
  );

  // Shown only with data: an empty panel would be pushed down as the cards arrive.
  region('response-panel').hidden = !loaded;
  if (!loaded) {
    setChildren(
      region('service-grid'),
      ...(request.status === 'loading' ? skeletons(6, 'panel skeleton-panel') : []),
    );
    return;
  }

  renderStats(services);
  setChildren(region('service-grid'), ...sortServicesByStatus(services).map(serviceCard));
  renderResponseTable(services);
}

function renderStats(services) {
  const counts = serviceStatusSummary(services);
  setChildren(
    region('stats'),
    ...SERVICE_STATUSES.map((status) =>
      h(
        'li',
        { class: `stat${status === 'Major outage' && counts[status] ? ' stat--alert' : ''}` },
        h('span', { class: 'stat__value' }, String(counts[status])),
        h('span', { class: 'stat__label' }, status),
      ),
    ),
  );
}

function serviceCard(service) {
  return h(
    'li',
    { class: 'panel service-card' },
    h(
      'div',
      { class: 'service-card__header' },
      h(
        'div',
        {},
        h('h3', {}, service.name),
        h('p', { class: 'service-card__team' }, `${service.team.name} team`),
      ),
      serviceStatusBadge(service.status),
    ),
    h(
      'dl',
      { class: 'meta-list' },
      h('dt', {}, 'Open incidents'),
      h(
        'dd',
        {},
        service.openCount
          ? h(
              'a',
              { href: `index.html?service=${service.slug}&status=open` },
              `${service.openCount} open`,
            )
          : 'None',
      ),
      h('dt', {}, 'MTTA'),
      h('dd', {}, formatDuration(service.mtta)),
      h('dt', {}, 'MTTR'),
      h('dd', {}, formatDuration(service.mttr)),
      h('dt', {}, 'All incidents'),
      h(
        'dd',
        {},
        h(
          'a',
          { href: `index.html?service=${service.slug}` },
          pluralize(service.incidentCount, 'incident'),
        ),
      ),
    ),
  );
}

function renderResponseTable(services) {
  const rows = mttrScale(services);
  setChildren(
    region('response-table'),
    ...rows.map(({ service, fraction }) =>
      h(
        'tr',
        {},
        h('th', { scope: 'row' }, service.name),
        h('td', { class: 'num' }, formatDuration(service.mtta)),
        h('td', { class: 'num' }, formatDuration(service.mttr)),
        h(
          'td',
          { class: 'bar-cell' },
          h('span', { class: 'bar', style: { '--value': fraction.toFixed(3) } }),
        ),
      ),
    ),
  );
  region('response-empty').hidden = rows.length > 0;
}
