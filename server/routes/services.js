import { Router } from 'express';
import { OPEN_STATUSES, deriveServiceStatus, meanDuration } from '../../public/js/rules.js';
import { requireAuth } from '../middleware/auth.js';

export function createServicesRouter(db) {
  const router = Router();

  router.get('/api/services', requireAuth, (req, res, next) => {
    try {
      const services = db
        .prepare(
          `SELECT s.slug, s.name, s.team_slug, t.name AS team_name
           FROM services s
           JOIN teams t ON t.slug = s.team_slug
           ORDER BY s.rowid`,
        )
        .all();
      const incidents = db
        .prepare(
          `SELECT service_slug, severity, status, created_at, acknowledged_at, resolved_at
           FROM incidents`,
        )
        .all();

      const items = services.map((service) => {
        const serviceIncidents = incidents
          .filter((incident) => incident.service_slug === service.slug)
          .map((incident) => ({
            severity: incident.severity,
            status: incident.status,
            createdAt: incident.created_at,
            acknowledgedAt: incident.acknowledged_at,
            resolvedAt: incident.resolved_at,
          }));
        const open = serviceIncidents.filter((incident) => OPEN_STATUSES.includes(incident.status));
        return {
          slug: service.slug,
          name: service.name,
          team: { slug: service.team_slug, name: service.team_name },
          status: deriveServiceStatus(open.map((incident) => incident.severity)),
          openCount: open.length,
          incidentCount: serviceIncidents.length,
          mtta: meanDuration(serviceIncidents, 'createdAt', 'acknowledgedAt'),
          mttr: meanDuration(serviceIncidents, 'createdAt', 'resolvedAt'),
        };
      });

      return res.status(200).json({ items });
    } catch (error) {
      return next(error);
    }
  });

  return router;
}
