/**
 * Derived values: computed from state on every render, never stored, so they
 * can't go stale. Pure functions only (unit-tested in Node).
 * See docs/state-plan.md section 4.
 */
import {
  OPEN_STATUSES,
  SERVICE_STATUSES,
  TRANSITIONS,
  isOpenStatus,
  impactMinimum,
} from './rules.js';

const DAY_MS = 86_400_000;

export function isOpen(incident) {
  return isOpenStatus(incident.status);
}

/** How long an incident has been open: until now, or until it was resolved. */
export function timeOpen(now, incident) {
  const start = Date.parse(incident.createdAt);
  const end = incident.resolvedAt ? Date.parse(incident.resolvedAt) : now.getTime();
  return Math.max(0, end - start);
}

/** Figures for the Incidents page summary strip, from the current results. */
export function summaryStats(incidents, now) {
  const weekAgo = now.getTime() - 7 * DAY_MS;
  let open = 0;
  let openSev1 = 0;
  let unacknowledged = 0;
  let resolvedLast7Days = 0;
  for (const incident of incidents) {
    if (OPEN_STATUSES.includes(incident.status)) {
      open++;
      if (incident.severity === 'SEV1') openSev1++;
      if (incident.status === 'Triggered') unacknowledged++;
    } else if (incident.resolvedAt && Date.parse(incident.resolvedAt) >= weekAgo) {
      resolvedLast7Days++;
    }
  }
  return { open, openSev1, unacknowledged, resolvedLast7Days };
}

/** Number of filters that narrow the results (sort order doesn't count). */
export function activeFilterCount(filters) {
  return Object.entries(filters).filter(([key, value]) => key !== 'sort' && value !== '').length;
}

/** Open incidents on the service the reporter has chosen: likely duplicates. */
export function possibleDuplicates(incidents, serviceSlug) {
  if (!serviceSlug) return [];
  return incidents.filter((incident) => incident.service.slug === serviceSlug && isOpen(incident));
}

export function allowedNextStatuses(incident) {
  return incident ? [...(TRANSITIONS[incident.status] ?? [])] : [];
}

/** UI hint only: the server enforces the same rule (D6). */
export function canRespond(user, incident) {
  return Boolean(
    user &&
    incident &&
    user.role === 'responder' &&
    user.team &&
    user.team.slug === incident.service.team.slug,
  );
}

/** UI hint only: the server enforces the same rule (D6). */
export function canEditReport(user, incident) {
  return Boolean(
    user && incident && incident.reporter.id === user.id && incident.status === 'Triggered',
  );
}

/** Count of services in each status, in severity order. */
export function serviceStatusSummary(services) {
  const counts = Object.fromEntries(SERVICE_STATUSES.map((status) => [status, 0]));
  for (const service of services) counts[service.status] = (counts[service.status] ?? 0) + 1;
  return counts;
}

/** Most severe status first, then by name. */
export function sortServicesByStatus(services) {
  const rank = (service) => SERVICE_STATUSES.indexOf(service.status);
  return [...services].sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
}

/**
 * Services with an MTTR, slowest first, each with its MTTR as a fraction of
 * the slowest one (for the comparison bars).
 */
export function mttrScale(services) {
  const withMttr = services.filter((service) => service.mttr != null);
  const max = Math.max(0, ...withMttr.map((service) => service.mttr));
  return withMttr
    .sort((a, b) => b.mttr - a.mttr)
    .map((service) => ({ service, fraction: max ? service.mttr / max : 0 }));
}

/** Character counter text for the impact field, aware of the severity rule. */
export function impactProgress(impact, severity) {
  const length = impact.trim().length;
  const minimum = impactMinimum(severity);
  return { length, minimum, enough: length >= minimum };
}
