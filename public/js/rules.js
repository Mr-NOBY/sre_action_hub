/**
 * Business rules shared by the browser and the server.
 *
 * Pure functions and constants only: no DOM, no network, no storage. The
 * browser uses them for instant feedback; the server (M3) imports this same
 * file and is the one that enforces them. See docs/decisions.md.
 */

export const SEVERITIES = Object.freeze(['SEV1', 'SEV2', 'SEV3', 'SEV4']);

export const SEVERITY_LABELS = Object.freeze({
  SEV1: 'Critical',
  SEV2: 'Major',
  SEV3: 'Minor',
  SEV4: 'Low',
});

/** Severities whose reports need a longer impact description. */
export const HIGH_SEVERITIES = Object.freeze(['SEV1', 'SEV2']);

export const STATUSES = Object.freeze(['Triggered', 'Acknowledged', 'Mitigated', 'Resolved']);

export const OPEN_STATUSES = Object.freeze(['Triggered', 'Acknowledged', 'Mitigated']);

/** D1: allowed status transitions. Statuses only move forward. */
export const TRANSITIONS = Object.freeze({
  Triggered: Object.freeze(['Acknowledged']),
  Acknowledged: Object.freeze(['Mitigated', 'Resolved']),
  Mitigated: Object.freeze(['Resolved']),
  Resolved: Object.freeze([]),
});

/** D4: service statuses, least to most severe. */
export const SERVICE_STATUSES = Object.freeze([
  'Operational',
  'Degraded',
  'Partial outage',
  'Major outage',
]);

export const LIMITS = Object.freeze({
  titleMin: 5,
  titleMax: 120,
  impactMin: 20,
  impactMinHighSeverity: 50,
  impactMax: 2000,
  noteMax: 2000,
  resolutionSummaryMax: 2000,
  rootCauseMax: 500,
  startedAtMaxAgeDays: 7,
  /** Tolerance for clocks that disagree slightly when checking "not in the future". */
  clockSkewMs: 60_000,
});

const DAY_MS = 86_400_000;

/**
 * A timestamp must carry its time zone (Z or ±hh:mm). Without one,
 * "2026-12-10T18:05" would mean a different instant on every machine.
 */
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

export function isOpenStatus(status) {
  return OPEN_STATUSES.includes(status);
}

export function canTransition(from, to) {
  return (TRANSITIONS[from] ?? []).includes(to);
}

export function impactMinimum(severity) {
  return HIGH_SEVERITIES.includes(severity) ? LIMITS.impactMinHighSeverity : LIMITS.impactMin;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function checkLength(value, { min = 0, max, empty, tooShort, tooLong }) {
  if (!value) return empty;
  if (value.length < min) return tooShort;
  if (value.length > max) return tooLong;
  return null;
}

/**
 * Validates a new or edited incident report (J2).
 *
 * @param {object} input   untrusted values, e.g. a parsed request body
 * @param {object} options
 * @param {Date} options.now
 * @param {(slug: string) => boolean} options.serviceExists
 * @returns {{ value: object, errors: Record<string, string> }}
 *   `value` holds only the allowed fields, trimmed and normalised. Anything
 *   else in `input` (id, status, reporter, timestamps) is ignored.
 */
export function validateIncidentInput(
  input,
  { now = new Date(), serviceExists = () => true } = {},
) {
  const source = input && typeof input === 'object' ? input : {};
  const errors = {};

  const serviceSlug = text(source.serviceSlug);
  const severity = text(source.severity);
  const title = text(source.title);
  const impact = text(source.impact);
  const startedAtRaw = text(source.startedAt);

  if (!serviceSlug) errors.serviceSlug = 'Choose the affected service.';
  else if (!serviceExists(serviceSlug)) errors.serviceSlug = 'Choose a service from the list.';

  if (!SEVERITIES.includes(severity)) errors.severity = 'Choose a severity from SEV1 to SEV4.';

  const titleError = checkLength(title, {
    min: LIMITS.titleMin,
    max: LIMITS.titleMax,
    empty: 'Enter a title.',
    tooShort: `Title must be at least ${LIMITS.titleMin} characters.`,
    tooLong: `Title must be ${LIMITS.titleMax} characters or fewer.`,
  });
  if (titleError) errors.title = titleError;

  const minImpact = impactMinimum(severity);
  const impactError = checkLength(impact, {
    min: minImpact,
    max: LIMITS.impactMax,
    empty: 'Describe the impact: who is affected and what they see.',
    tooShort: HIGH_SEVERITIES.includes(severity)
      ? `${severity} reports need at least ${minImpact} characters on who is affected and how.`
      : `Impact must be at least ${minImpact} characters.`,
    tooLong: `Impact must be ${LIMITS.impactMax} characters or fewer.`,
  });
  if (impactError) errors.impact = impactError;

  let startedAt = null;
  const startedMs = ISO_WITH_ZONE.test(startedAtRaw) ? Date.parse(startedAtRaw) : NaN;
  if (!startedAtRaw) {
    errors.startedAt = 'Enter when the problem started.';
  } else if (Number.isNaN(startedMs)) {
    errors.startedAt = 'Enter a valid date and time.';
  } else if (startedMs > now.getTime() + LIMITS.clockSkewMs) {
    errors.startedAt = "Start time can't be in the future.";
  } else if (startedMs < now.getTime() - LIMITS.startedAtMaxAgeDays * DAY_MS) {
    errors.startedAt = `Start time can't be more than ${LIMITS.startedAtMaxAgeDays} days ago.`;
  } else {
    startedAt = new Date(startedMs).toISOString();
  }

  return { value: { serviceSlug, severity, title, impact, startedAt }, errors };
}

/**
 * Validates the shape of a status change (J3). Whether the transition is
 * allowed from the current status is a separate check (409, not 400):
 * see canTransition().
 */
export function validateStatusChange(input) {
  const source = input && typeof input === 'object' ? input : {};
  const errors = {};

  const status = text(source.status);
  const note = text(source.note);
  const resolutionSummary = text(source.resolutionSummary);
  const rootCause = text(source.rootCause);
  const expectedStatus = text(source.expectedStatus);

  if (!STATUSES.includes(status)) errors.status = 'Choose the new status.';
  if (note.length > LIMITS.noteMax) {
    errors.note = `Note must be ${LIMITS.noteMax} characters or fewer.`;
  }
  if (status === 'Resolved' && !resolutionSummary) {
    errors.resolutionSummary = 'Enter a resolution summary to resolve the incident.';
  } else if (resolutionSummary.length > LIMITS.resolutionSummaryMax) {
    errors.resolutionSummary = `Resolution summary must be ${LIMITS.resolutionSummaryMax} characters or fewer.`;
  }
  if (rootCause.length > LIMITS.rootCauseMax) {
    errors.rootCause = `Root cause must be ${LIMITS.rootCauseMax} characters or fewer.`;
  }
  if (expectedStatus && !STATUSES.includes(expectedStatus)) {
    errors.expectedStatus = 'Unknown expected status.';
  }

  return {
    value: {
      status,
      note: note || null,
      resolutionSummary: status === 'Resolved' ? resolutionSummary : null,
      rootCause: status === 'Resolved' && rootCause ? rootCause : null,
      expectedStatus: expectedStatus || null,
    },
    errors,
  };
}

/** D4: a service's status from the severities of its open incidents. */
export function deriveServiceStatus(openSeverities) {
  if (openSeverities.includes('SEV1')) return 'Major outage';
  if (openSeverities.includes('SEV2')) return 'Partial outage';
  if (openSeverities.length > 0) return 'Degraded';
  return 'Operational';
}

/**
 * D3: mean of (end - start) in milliseconds over incidents that have both
 * timestamps, rounded to the nearest second. Null when there is no data.
 */
export function meanDuration(incidents, startKey, endKey) {
  const durations = incidents
    .filter((incident) => incident[startKey] && incident[endKey])
    .map((incident) => Date.parse(incident[endKey]) - Date.parse(incident[startKey]));
  if (durations.length === 0) return null;
  const mean = durations.reduce((sum, ms) => sum + ms, 0) / durations.length;
  return Math.round(mean / 1000) * 1000;
}
