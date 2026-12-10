/** Formatting helpers. Pure: no DOM, so they are unit-tested in Node. */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** 4_320_000 → "1h 12m". Null or invalid → "—". */
export function formatDuration(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return '—';
  if (ms < MINUTE) return '<1m';
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.floor((ms % HOUR) / MINUTE);
  if (days) return hours ? `${days}d ${hours}h` : `${days}d`;
  if (hours) return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
  return `${minutes}m`;
}

/** Machine-readable duration for <time datetime>: 4_320_000 → "PT1H12M". */
export function isoDuration(ms) {
  if (ms == null || !Number.isFinite(ms) || ms < 0) return 'PT0M';
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms % DAY) / HOUR);
  const minutes = Math.floor((ms % HOUR) / MINUTE);
  return `P${days ? `${days}D` : ''}T${hours ? `${hours}H` : ''}${minutes}M`;
}

/** 42 → "INC-0042". */
export function incidentNumber(id) {
  return `INC-${String(id).padStart(4, '0')}`;
}

const formatters = new Map();

/**
 * "2026-12-10T18:05:00Z" → "10 Dec 2026, 20:05 EET" in the viewer's time zone.
 * Pass timeZone to fix the zone (used by tests).
 */
export function formatDateTime(iso, timeZone) {
  if (!iso) return '—';
  const key = timeZone ?? 'local';
  if (!formatters.has(key)) {
    formatters.set(
      key,
      new Intl.DateTimeFormat('en-GB', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        timeZoneName: 'short',
        ...(timeZone ? { timeZone } : {}),
      }),
    );
  }
  return formatters.get(key).format(new Date(iso));
}

const pad = (n) => String(n).padStart(2, '0');

/** A Date as the local "YYYY-MM-DDTHH:mm" string a datetime-local input expects. */
export function toDateTimeLocalValue(date) {
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    `T${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

/**
 * The value of a datetime-local input ("2026-12-10T20:05", local time) as a
 * UTC ISO string with its zone, so the server never has to guess the zone.
 * Returns "" for an empty or invalid value.
 */
export function localInputToIso(value) {
  if (!value) return '';
  const date = new Date(value); // no offset in the string: parsed as local time
  return Number.isNaN(date.getTime()) ? '' : date.toISOString();
}

/** Start of a local calendar day ("2026-12-10") as a UTC ISO string. */
export function localDayStartIso(day) {
  return localInputToIso(`${day}T00:00`);
}

/** Start of the local day after `day`: an exclusive upper bound for "until". */
export function localDayEndIso(day) {
  const date = new Date(`${day}T00:00`);
  date.setDate(date.getDate() + 1);
  return date.toISOString();
}

export function pluralize(count, singular, plural = `${singular}s`) {
  return `${count} ${count === 1 ? singular : plural}`;
}
