import { Router } from 'express';
import {
  OPEN_STATUSES,
  SEVERITIES,
  STATUSES,
  canTransition,
  validateIncidentInput,
  validateStatusChange,
} from '../../public/js/rules.js';
import { incidentNumber } from '../../public/js/format.js';
import { sendError } from '../lib/errors.js';
import { requireAuth, requireResponder } from '../middleware/auth.js';

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
const ID_PATTERN = /^[1-9]\d{0,9}$/;

const INCIDENT_SELECT = `
  SELECT i.id, i.title, i.impact, i.severity, i.status, i.started_at, i.created_at,
         i.updated_at, i.acknowledged_at, i.mitigated_at, i.resolved_at,
         i.resolution_summary, i.root_cause, i.service_slug, s.name AS service_name,
         s.team_slug AS service_team_slug, t.name AS team_name,
         i.reporter_id, u.display_name AS reporter_name
  FROM incidents i
  JOIN services s ON s.slug = i.service_slug
  JOIN teams t ON t.slug = s.team_slug
  JOIN users u ON u.id = i.reporter_id
`;

const NOT_FOUND_MESSAGE = "This incident doesn't exist or was withdrawn by its reporter.";

function parseId(raw) {
  if (!ID_PATTERN.test(String(raw))) return null;
  return Number(raw);
}

function getEvents(db, incidentId) {
  return db
    .prepare(
      `SELECT e.id, e.type, e.from_status, e.to_status, e.note, e.created_at,
              e.actor_id, u.display_name AS actor_name
       FROM incident_events e
       JOIN users u ON u.id = e.actor_id
       WHERE e.incident_id = ?
       ORDER BY e.created_at ASC, e.id ASC`,
    )
    .all(incidentId);
}

function incidentView(db, row, { withEvents = false } = {}) {
  const view = {
    id: row.id,
    number: incidentNumber(row.id),
    title: row.title,
    impact: row.impact,
    severity: row.severity,
    status: row.status,
    startedAt: row.started_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    acknowledgedAt: row.acknowledged_at,
    mitigatedAt: row.mitigated_at,
    resolvedAt: row.resolved_at,
    resolutionSummary: row.resolution_summary,
    rootCause: row.root_cause,
    service: {
      slug: row.service_slug,
      name: row.service_name,
      team: { slug: row.service_team_slug, name: row.team_name },
    },
    reporter: { id: row.reporter_id, displayName: row.reporter_name },
  };
  if (withEvents) {
    view.events = getEvents(db, row.id).map((event) => ({
      id: event.id,
      type: event.type,
      fromStatus: event.from_status,
      toStatus: event.to_status,
      note: event.note,
      createdAt: event.created_at,
      actor: { id: event.actor_id, displayName: event.actor_name },
    }));
  }
  return view;
}

function findIncidentRow(db, rawId) {
  const id = parseId(rawId);
  if (id === null) return null;
  return db.prepare(`${INCIDENT_SELECT} WHERE i.id = ?`).get(id) ?? null;
}

function fullView(db, id) {
  const row = db.prepare(`${INCIDENT_SELECT} WHERE i.id = ?`).get(id);
  return incidentView(db, row, { withEvents: true });
}

export function createIncidentsRouter(db, { now = () => new Date() } = {}) {
  const router = Router();

  const serviceExists = (slug) =>
    Boolean(db.prepare('SELECT 1 AS ok FROM services WHERE slug = ?').get(slug));

  router.get('/api/incidents', requireAuth, (req, res, next) => {
    try {
      const get = (key) => {
        const value = req.query[key];
        if (Array.isArray(value)) return value[0] ?? '';
        return value == null ? '' : String(value);
      };
      const q = get('q').trim().toLowerCase();
      const fields = {};

      if (q.length > 100) fields.q = 'Search text must be 100 characters or fewer.';
      if (get('service') && !serviceExists(get('service'))) {
        fields.service = `Unknown service "${get('service')}".`;
      }
      if (get('severity') && !SEVERITIES.includes(get('severity'))) {
        fields.severity = 'Severity must be one of SEV1, SEV2, SEV3, SEV4.';
      }
      if (get('status') && get('status') !== 'open' && !STATUSES.includes(get('status'))) {
        fields.status = 'Status must be open, Triggered, Acknowledged, Mitigated or Resolved.';
      }

      let fromMs = null;
      let toMs = null;
      for (const key of ['from', 'to']) {
        const value = get(key);
        if (!value) continue;
        if (!ISO_WITH_ZONE.test(value)) {
          fields[key] = 'Use an ISO 8601 timestamp with a time zone.';
          continue;
        }
        const ms = Date.parse(value);
        if (Number.isNaN(ms)) {
          fields[key] = 'Use an ISO 8601 timestamp with a time zone.';
          continue;
        }
        if (key === 'from') fromMs = ms;
        else toMs = ms;
      }
      if (!fields.from && !fields.to && fromMs !== null && toMs !== null && fromMs >= toMs) {
        fields.to = '"to" must be later than "from".';
      }
      if (get('sort') && !['newest', 'oldest', 'severity'].includes(get('sort'))) {
        fields.sort = 'Sort must be newest, oldest or severity.';
      }
      if (Object.keys(fields).length) {
        return sendError(res, 400, 'invalid_query', 'Some filters are not valid.', fields);
      }

      const where = [];
      const params = [];
      if (get('service')) {
        where.push('i.service_slug = ?');
        params.push(get('service'));
      }
      if (get('severity')) {
        where.push('i.severity = ?');
        params.push(get('severity'));
      }
      if (get('status') === 'open') {
        where.push(`i.status IN (${OPEN_STATUSES.map(() => '?').join(', ')})`);
        params.push(...OPEN_STATUSES);
      } else if (get('status')) {
        where.push('i.status = ?');
        params.push(get('status'));
      }
      if (fromMs !== null) {
        where.push('i.started_at >= ?');
        params.push(new Date(fromMs).toISOString());
      }
      if (toMs !== null) {
        where.push('i.started_at < ?');
        params.push(new Date(toMs).toISOString());
      }
      if (q) {
        where.push('INSTR(LOWER(i.title || char(10) || i.impact), ?) > 0');
        params.push(q);
      }

      const sortClauses = {
        newest: 'i.id DESC',
        oldest: 'i.id ASC',
        severity:
          "CASE i.severity WHEN 'SEV1' THEN 1 WHEN 'SEV2' THEN 2 WHEN 'SEV3' THEN 3 " +
          "WHEN 'SEV4' THEN 4 END ASC, i.id DESC",
      };
      const sortClause = sortClauses[get('sort') || 'newest'];
      const sql =
        INCIDENT_SELECT +
        (where.length ? ` WHERE ${where.join(' AND ')}` : '') +
        ` ORDER BY ${sortClause}`;
      const rows = db.prepare(sql).all(...params);
      const items = rows.map((row) => incidentView(db, row));
      return res.status(200).json({ items, total: items.length });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/api/incidents', requireAuth, (req, res, next) => {
    try {
      const { value, errors } = validateIncidentInput(req.body, {
        now: now(),
        serviceExists,
      });
      if (Object.keys(errors).length) {
        return sendError(res, 400, 'validation_failed', 'Some fields need fixing.', errors);
      }
      const timestamp = now().toISOString();
      const create = db.transaction(() => {
        const info = db
          .prepare(
            `INSERT INTO incidents (
               service_slug, severity, title, impact, status, started_at, created_at,
               updated_at, acknowledged_at, mitigated_at, resolved_at, resolution_summary,
               root_cause, reporter_id
             ) VALUES (?, ?, ?, ?, 'Triggered', ?, ?, ?, NULL, NULL, NULL, NULL, NULL, ?)`,
          )
          .run(
            value.serviceSlug,
            value.severity,
            value.title,
            value.impact,
            value.startedAt,
            timestamp,
            timestamp,
            req.user.id,
          );
        const id = Number(info.lastInsertRowid);
        db.prepare(
          `INSERT INTO incident_events (incident_id, actor_id, type, from_status, to_status, note, created_at)
           VALUES (?, ?, 'created', NULL, 'Triggered', NULL, ?)`,
        ).run(id, req.user.id, timestamp);
        return id;
      });
      const id = create();
      res.set('Location', `/api/incidents/${id}`);
      return res.status(201).json(fullView(db, id));
    } catch (error) {
      return next(error);
    }
  });

  router.get('/api/incidents/:id', requireAuth, (req, res, next) => {
    try {
      const row = findIncidentRow(db, req.params.id);
      if (!row) {
        return sendError(res, 404, 'not_found', NOT_FOUND_MESSAGE);
      }
      return res.status(200).json(incidentView(db, row, { withEvents: true }));
    } catch (error) {
      return next(error);
    }
  });

  router.patch('/api/incidents/:id', requireAuth, (req, res, next) => {
    try {
      const row = findIncidentRow(db, req.params.id);
      if (!row) {
        return sendError(res, 404, 'not_found', NOT_FOUND_MESSAGE);
      }
      if (row.reporter_id !== req.user.id) {
        return sendError(
          res,
          403,
          'forbidden',
          'Only the person who reported this incident can change it.',
        );
      }
      if (row.status !== 'Triggered') {
        return sendError(
          res,
          409,
          'not_editable',
          `This incident is already ${row.status}, so the report can no longer be changed.`,
        );
      }
      const { value, errors } = validateIncidentInput(req.body, {
        now: now(),
        serviceExists,
      });
      if (Object.keys(errors).length) {
        return sendError(res, 400, 'validation_failed', 'Some fields need fixing.', errors);
      }
      const timestamp = now().toISOString();
      const update = db.transaction(() => {
        db.prepare(
          `UPDATE incidents
           SET service_slug = ?, severity = ?, title = ?, impact = ?, started_at = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          value.serviceSlug,
          value.severity,
          value.title,
          value.impact,
          value.startedAt,
          timestamp,
          row.id,
        );
        db.prepare(
          `INSERT INTO incident_events (incident_id, actor_id, type, from_status, to_status, note, created_at)
           VALUES (?, ?, 'edited', NULL, NULL, NULL, ?)`,
        ).run(row.id, req.user.id, timestamp);
      });
      update();
      return res.status(200).json(fullView(db, row.id));
    } catch (error) {
      return next(error);
    }
  });

  router.delete('/api/incidents/:id', requireAuth, (req, res, next) => {
    try {
      const row = findIncidentRow(db, req.params.id);
      if (!row) {
        return sendError(res, 404, 'not_found', NOT_FOUND_MESSAGE);
      }
      if (row.reporter_id !== req.user.id) {
        return sendError(
          res,
          403,
          'forbidden',
          'Only the person who reported this incident can withdraw it.',
        );
      }
      if (row.status !== 'Triggered') {
        return sendError(
          res,
          409,
          'not_editable',
          `This incident is already ${row.status}, so it can no longer be withdrawn.`,
        );
      }
      db.prepare('DELETE FROM incidents WHERE id = ?').run(row.id);
      return res.status(204).end();
    } catch (error) {
      return next(error);
    }
  });

  router.patch('/api/incidents/:id/status', requireAuth, requireResponder, (req, res, next) => {
    try {
      const row = findIncidentRow(db, req.params.id);
      if (!row) {
        return sendError(res, 404, 'not_found', NOT_FOUND_MESSAGE);
      }
      if (req.user.team?.slug !== row.service_team_slug) {
        return sendError(
          res,
          403,
          'forbidden',
          `Only responders on the ${row.team_name} team can update this incident.`,
        );
      }
      const { value, errors } = validateStatusChange(req.body);
      if (Object.keys(errors).length) {
        return sendError(res, 400, 'validation_failed', 'Some fields need fixing.', errors);
      }
      if (value.expectedStatus && value.expectedStatus !== row.status) {
        const last = db
          .prepare(
            `SELECT u.display_name AS display_name
             FROM incident_events e
             JOIN users u ON u.id = e.actor_id
             WHERE e.incident_id = ? AND e.type = 'status_change'
             ORDER BY e.created_at DESC, e.id DESC
             LIMIT 1`,
          )
          .get(row.id);
        const who = last ? last.display_name : 'Someone';
        return sendError(
          res,
          409,
          'stale_status',
          `${who} already changed this incident to ${row.status}. Review it and try again.`,
        );
      }
      if (!canTransition(row.status, value.status)) {
        return sendError(
          res,
          409,
          'invalid_transition',
          `An incident can't move from ${row.status} to ${value.status}.`,
        );
      }

      const timestamp = now().toISOString();
      const fromStatus = row.status;
      const update = db.transaction(() => {
        let { acknowledged_at: acknowledgedAt, mitigated_at: mitigatedAt } = row;
        let resolvedAt = row.resolved_at;
        let resolutionSummary = row.resolution_summary;
        let rootCause = row.root_cause;
        if (value.status === 'Acknowledged') acknowledgedAt = timestamp;
        if (value.status === 'Mitigated') mitigatedAt = timestamp;
        if (value.status === 'Resolved') {
          resolvedAt = timestamp;
          resolutionSummary = value.resolutionSummary;
          rootCause = value.rootCause;
        }
        db.prepare(
          `UPDATE incidents
           SET status = ?, updated_at = ?, acknowledged_at = ?, mitigated_at = ?,
               resolved_at = ?, resolution_summary = ?, root_cause = ?
           WHERE id = ?`,
        ).run(
          value.status,
          timestamp,
          acknowledgedAt,
          mitigatedAt,
          resolvedAt,
          resolutionSummary,
          rootCause,
          row.id,
        );
        db.prepare(
          `INSERT INTO incident_events (incident_id, actor_id, type, from_status, to_status, note, created_at)
           VALUES (?, ?, 'status_change', ?, ?, ?, ?)`,
        ).run(row.id, req.user.id, fromStatus, value.status, value.note, timestamp);
      });
      update();
      return res.status(200).json(fullView(db, row.id));
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
