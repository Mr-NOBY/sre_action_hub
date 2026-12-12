import { sendError } from '../lib/errors.js';

export function attachUser(db) {
  return (req, res, next) => {
    const userId = req.session?.userId;
    if (!userId || !db) {
      req.user = null;
      return next();
    }
    try {
      const row = db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.role, u.team_slug, t.name AS team_name
           FROM users u
           LEFT JOIN teams t ON t.slug = u.team_slug
           WHERE u.id = ?`,
        )
        .get(userId);
      if (!row) {
        req.user = null;
      } else {
        req.user = {
          id: row.id,
          username: row.username,
          displayName: row.display_name,
          role: row.role,
          team: row.team_slug ? { slug: row.team_slug, name: row.team_name } : null,
        };
      }
      return next();
    } catch (error) {
      return next(error);
    }
  };
}

export function requireAuth(req, res, next) {
  if (!req.user) {
    return sendError(res, 401, 'unauthenticated', 'Sign in to continue.');
  }
  return next();
}

export function requireResponder(req, res, next) {
  if (req.user?.role !== 'responder') {
    return sendError(
      res,
      403,
      'forbidden',
      'Only responders can change the status of an incident.',
    );
  }
  return next();
}
