/**
 * M2 mock backend: an in-browser stand-in for the M3 Express API.
 *
 * It implements the HTTP contract in docs/api.md (routes, status codes,
 * error JSON, request ids) against data kept in sessionStorage, using the
 * same rules module the real server will use. That lets the whole client
 * (every success and error state) be built and tested before the server
 * exists. It is NOT persistence: closing the tab resets it. In M3, api.js
 * switches its transport to fetch() and this folder is deleted.
 */
import {
  OPEN_STATUSES,
  SEVERITIES,
  STATUSES,
  canTransition,
  deriveServiceStatus,
  meanDuration,
  validateIncidentInput,
  validateStatusChange,
} from '../rules.js';
import { incidentNumber } from '../format.js';
import { MOCK_PASSWORD, createSeed } from './data.js';

const DB_KEY = 'sre-alert-hub:mock-db:v1';
const SESSION_KEY = 'sre-alert-hub:mock-session';
const SEVERITY_RANK = Object.fromEntries(SEVERITIES.map((sev, i) => [sev, i]));
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

const json = (status, body, headers = {}) => ({ status, body, headers });
const fail = (status, code, message, fields) =>
  json(status, { error: { code, message, ...(fields ? { fields } : {}) } });

function newRequestId() {
  return globalThis.crypto?.randomUUID?.() ?? Math.random().toString(16).slice(2, 14);
}

export function createMockServer({
  storage = globalThis.sessionStorage,
  now = () => new Date(),
  latencyMs = 300,
  log = (line) => console.info(line),
} = {}) {
  function load() {
    const raw = storage.getItem(DB_KEY);
    if (raw) return JSON.parse(raw);
    const db = createSeed(now());
    storage.setItem(DB_KEY, JSON.stringify(db));
    return db;
  }
  const save = (db) => storage.setItem(DB_KEY, JSON.stringify(db));
  const sessionUserId = () => Number(storage.getItem(SESSION_KEY)) || null;

  // ---------- views (what the API returns) ----------

  const teamView = (db, slug) => {
    const team = db.teams.find((t) => t.slug === slug);
    return team ? { slug: team.slug, name: team.name } : null;
  };

  const userView = (db, user) => ({
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
    team: user.teamSlug ? teamView(db, user.teamSlug) : null,
  });

  const personView = (db, id) => {
    const user = db.users.find((u) => u.id === id);
    return user ? { id: user.id, displayName: user.displayName } : { id, displayName: 'Unknown' };
  };

  function incidentView(db, incident, { withEvents = false } = {}) {
    const service = db.services.find((s) => s.slug === incident.serviceSlug);
    const view = {
      id: incident.id,
      number: incidentNumber(incident.id),
      title: incident.title,
      impact: incident.impact,
      severity: incident.severity,
      status: incident.status,
      startedAt: incident.startedAt,
      createdAt: incident.createdAt,
      updatedAt: incident.updatedAt,
      acknowledgedAt: incident.acknowledgedAt,
      mitigatedAt: incident.mitigatedAt,
      resolvedAt: incident.resolvedAt,
      resolutionSummary: incident.resolutionSummary,
      rootCause: incident.rootCause,
      service: { slug: service.slug, name: service.name, team: teamView(db, service.teamSlug) },
      reporter: personView(db, incident.reporterId),
    };
    if (withEvents) {
      view.events = db.events
        .filter((event) => event.incidentId === incident.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
        .map((event) => ({
          id: event.id,
          type: event.type,
          fromStatus: event.fromStatus,
          toStatus: event.toStatus,
          note: event.note,
          createdAt: event.createdAt,
          actor: personView(db, event.actorId),
        }));
    }
    return view;
  }

  // ---------- shared checks ----------

  function currentUser(db) {
    const id = sessionUserId();
    return id ? db.users.find((u) => u.id === id) : null;
  }

  function findIncident(db, rawId) {
    const id = /^[1-9]\d*$/.test(rawId) ? Number(rawId) : null;
    return id ? db.incidents.find((i) => i.id === id) : null;
  }

  const unauthenticated = () => fail(401, 'unauthenticated', 'Sign in to continue.');
  const notFound = () =>
    fail(404, 'not_found', "This incident doesn't exist or was withdrawn by its reporter.");

  function addEvent(db, incidentId, actorId, fields) {
    db.events.push({
      id: db.nextEventId++,
      incidentId,
      actorId,
      fromStatus: null,
      toStatus: null,
      note: null,
      createdAt: now().toISOString(),
      ...fields,
    });
  }

  // ---------- handlers ----------

  const handlers = {
    login({ db, body }) {
      const username = typeof body?.username === 'string' ? body.username.trim() : '';
      const password = typeof body?.password === 'string' ? body.password : '';
      if (!username || !password) {
        return fail(400, 'validation_failed', 'Enter your username and password.');
      }
      const user = db.users.find((u) => u.username === username.toLowerCase());
      if (!user || password !== MOCK_PASSWORD) {
        return fail(401, 'invalid_credentials', 'Username or password is incorrect.');
      }
      storage.setItem(SESSION_KEY, String(user.id));
      return json(200, { user: userView(db, user) });
    },

    logout() {
      storage.removeItem(SESSION_KEY);
      return json(204, null);
    },

    me({ db, user }) {
      return json(200, { user: userView(db, user) });
    },

    listServices({ db }) {
      const items = db.services.map((service) => {
        const incidents = db.incidents.filter((i) => i.serviceSlug === service.slug);
        const open = incidents.filter((i) => OPEN_STATUSES.includes(i.status));
        return {
          slug: service.slug,
          name: service.name,
          team: teamView(db, service.teamSlug),
          status: deriveServiceStatus(open.map((i) => i.severity)),
          openCount: open.length,
          incidentCount: incidents.length,
          mtta: meanDuration(incidents, 'createdAt', 'acknowledgedAt'),
          mttr: meanDuration(incidents, 'createdAt', 'resolvedAt'),
        };
      });
      return json(200, { items });
    },

    listIncidents({ db, query }) {
      const get = (key) => query.get(key) ?? '';
      const q = get('q').trim().toLowerCase();
      const fields = {};
      if (q.length > 100) fields.q = 'Search text must be 100 characters or fewer.';
      if (get('service') && !db.services.some((s) => s.slug === get('service'))) {
        fields.service = `Unknown service "${get('service')}".`;
      }
      if (get('severity') && !SEVERITIES.includes(get('severity'))) {
        fields.severity = 'Severity must be one of SEV1, SEV2, SEV3, SEV4.';
      }
      if (get('status') && get('status') !== 'open' && !STATUSES.includes(get('status'))) {
        fields.status = 'Status must be open, Triggered, Acknowledged, Mitigated or Resolved.';
      }
      for (const key of ['from', 'to']) {
        if (get(key) && !ISO_WITH_ZONE.test(get(key))) {
          fields[key] = 'Use an ISO 8601 timestamp with a time zone.';
        }
      }
      if (!fields.from && !fields.to && get('from') && get('to') && get('from') >= get('to')) {
        fields.to = '"to" must be later than "from".';
      }
      if (get('sort') && !['newest', 'oldest', 'severity'].includes(get('sort'))) {
        fields.sort = 'Sort must be newest, oldest or severity.';
      }
      if (Object.keys(fields).length) {
        return fail(400, 'invalid_query', 'Some filters are not valid.', fields);
      }

      const statuses =
        get('status') === 'open' ? OPEN_STATUSES : get('status') ? [get('status')] : null;
      const from = get('from') ? Date.parse(get('from')) : null;
      const to = get('to') ? Date.parse(get('to')) : null;

      const matches = db.incidents.filter((incident) => {
        if (get('service') && incident.serviceSlug !== get('service')) return false;
        if (get('severity') && incident.severity !== get('severity')) return false;
        if (statuses && !statuses.includes(incident.status)) return false;
        const started = Date.parse(incident.startedAt);
        if (from !== null && started < from) return false;
        if (to !== null && started >= to) return false; // "to" is exclusive
        if (q && !`${incident.title}\n${incident.impact}`.toLowerCase().includes(q)) return false;
        return true;
      });

      const sort = get('sort') || 'newest';
      matches.sort((a, b) => {
        if (sort === 'severity') {
          return SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || b.id - a.id;
        }
        return sort === 'oldest' ? a.id - b.id : b.id - a.id;
      });

      return json(200, {
        items: matches.map((incident) => incidentView(db, incident)),
        total: matches.length,
      });
    },

    getIncident({ db, params }) {
      const incident = findIncident(db, params[0]);
      if (!incident) return notFound();
      return json(200, incidentView(db, incident, { withEvents: true }));
    },

    createIncident({ db, body, user }) {
      const { value, errors } = validateIncidentInput(body, {
        now: now(),
        serviceExists: (slug) => db.services.some((s) => s.slug === slug),
      });
      if (Object.keys(errors).length) {
        return fail(400, 'validation_failed', 'Some fields need fixing.', errors);
      }
      const timestamp = now().toISOString();
      const incident = {
        id: db.nextIncidentId++,
        ...value,
        status: 'Triggered', // always: a client-supplied status is ignored
        createdAt: timestamp,
        updatedAt: timestamp,
        acknowledgedAt: null,
        mitigatedAt: null,
        resolvedAt: null,
        resolutionSummary: null,
        rootCause: null,
        reporterId: user.id, // from the session, never from the body
      };
      db.incidents.push(incident);
      addEvent(db, incident.id, user.id, { type: 'created', toStatus: 'Triggered' });
      save(db);
      return json(201, incidentView(db, incident, { withEvents: true }), {
        location: `/api/incidents/${incident.id}`,
      });
    },

    updateIncident({ db, params, body, user }) {
      const incident = findIncident(db, params[0]);
      if (!incident) return notFound();
      if (incident.reporterId !== user.id) {
        return fail(403, 'forbidden', 'Only the person who reported this incident can change it.');
      }
      if (incident.status !== 'Triggered') {
        return fail(
          409,
          'not_editable',
          `This incident is already ${incident.status}, so the report can no longer be changed.`,
        );
      }
      const { value, errors } = validateIncidentInput(body, {
        now: now(),
        serviceExists: (slug) => db.services.some((s) => s.slug === slug),
      });
      if (Object.keys(errors).length) {
        return fail(400, 'validation_failed', 'Some fields need fixing.', errors);
      }
      Object.assign(incident, value, { updatedAt: now().toISOString() });
      addEvent(db, incident.id, user.id, { type: 'edited' });
      save(db);
      return json(200, incidentView(db, incident, { withEvents: true }));
    },

    deleteIncident({ db, params, user }) {
      const incident = findIncident(db, params[0]);
      if (!incident) return notFound();
      if (incident.reporterId !== user.id) {
        return fail(
          403,
          'forbidden',
          'Only the person who reported this incident can withdraw it.',
        );
      }
      if (incident.status !== 'Triggered') {
        return fail(
          409,
          'not_editable',
          `This incident is already ${incident.status}, so it can no longer be withdrawn.`,
        );
      }
      db.incidents = db.incidents.filter((i) => i.id !== incident.id);
      db.events = db.events.filter((e) => e.incidentId !== incident.id);
      save(db);
      return json(204, null);
    },

    updateStatus({ db, params, body, user }) {
      if (user.role !== 'responder') {
        return fail(403, 'forbidden', 'Only responders can change the status of an incident.');
      }
      const incident = findIncident(db, params[0]);
      if (!incident) return notFound();
      const service = db.services.find((s) => s.slug === incident.serviceSlug);
      if (user.teamSlug !== service.teamSlug) {
        const team = teamView(db, service.teamSlug);
        return fail(
          403,
          'forbidden',
          `Only responders on the ${team.name} team can update this incident.`,
        );
      }

      const { value, errors } = validateStatusChange(body);
      if (Object.keys(errors).length) {
        return fail(400, 'validation_failed', 'Some fields need fixing.', errors);
      }

      // D5: someone else changed it since this responder loaded the page.
      if (value.expectedStatus && value.expectedStatus !== incident.status) {
        const last = [...db.events]
          .reverse()
          .find((e) => e.incidentId === incident.id && e.type === 'status_change');
        const who = last ? personView(db, last.actorId).displayName : 'Someone';
        return fail(
          409,
          'stale_status',
          `${who} already changed this incident to ${incident.status}. Review it and try again.`,
        );
      }
      if (!canTransition(incident.status, value.status)) {
        return fail(
          409,
          'invalid_transition',
          `An incident can't move from ${incident.status} to ${value.status}.`,
        );
      }

      const timestamp = now().toISOString();
      const from = incident.status;
      incident.status = value.status;
      incident.updatedAt = timestamp;
      if (value.status === 'Acknowledged') incident.acknowledgedAt = timestamp;
      if (value.status === 'Mitigated') incident.mitigatedAt = timestamp;
      if (value.status === 'Resolved') {
        incident.resolvedAt = timestamp;
        incident.resolutionSummary = value.resolutionSummary;
        incident.rootCause = value.rootCause;
      }
      addEvent(db, incident.id, user.id, {
        type: 'status_change',
        fromStatus: from,
        toStatus: value.status,
        note: value.note,
      });
      save(db);
      return json(200, incidentView(db, incident, { withEvents: true }));
    },
  };

  const routes = [
    ['POST', /^\/api\/auth\/login$/, handlers.login, { auth: false }],
    ['POST', /^\/api\/auth\/logout$/, handlers.logout, { auth: false }],
    ['GET', /^\/api\/auth\/me$/, handlers.me],
    ['GET', /^\/api\/services$/, handlers.listServices],
    ['GET', /^\/api\/incidents$/, handlers.listIncidents],
    ['POST', /^\/api\/incidents$/, handlers.createIncident],
    ['GET', /^\/api\/incidents\/([^/]+)$/, handlers.getIncident],
    ['PATCH', /^\/api\/incidents\/([^/]+)$/, handlers.updateIncident],
    ['DELETE', /^\/api\/incidents\/([^/]+)$/, handlers.deleteIncident],
    ['PATCH', /^\/api\/incidents\/([^/]+)\/status$/, handlers.updateStatus],
  ];

  /** Same idea as fetch(): takes a request, resolves with { status, headers, body }. */
  async function request(method, url, body) {
    if (latencyMs) await new Promise((resolve) => setTimeout(resolve, latencyMs));
    const requestId = newRequestId();
    const { pathname, searchParams, search } = new URL(url, 'http://mock.invalid');
    let response;
    try {
      const route = routes.find(([m, pattern]) => m === method && pattern.test(pathname));
      if (!route) {
        response = fail(404, 'not_found', 'No such endpoint.');
      } else {
        const [, pattern, handler, options = {}] = route;
        const db = load();
        const user = currentUser(db);
        if (options.auth !== false && !user) {
          response = unauthenticated();
        } else {
          response = handler({
            db,
            user,
            params: pathname.match(pattern).slice(1),
            query: searchParams,
            body: body === undefined ? undefined : structuredClone(body),
          });
        }
      }
    } catch (error) {
      console.error(error);
      response = fail(500, 'internal_error', 'Something went wrong on our side.');
    }
    if (response.body?.error) response.body.requestId = requestId;
    response.headers = { 'x-request-id': requestId, ...response.headers };
    log(`[mock api] ${method} ${pathname}${search} -> ${response.status} (request ${requestId})`);
    return structuredClone(response);
  }

  return {
    request,
    /** Forget all changes and sign out (used by tests and the demo reset). */
    reset() {
      storage.removeItem(DB_KEY);
      storage.removeItem(SESSION_KEY);
    },
  };
}
