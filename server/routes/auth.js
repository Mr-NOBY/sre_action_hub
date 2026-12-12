import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import bcrypt from 'bcrypt';
import { sendError } from '../lib/errors.js';
import { requireAuth } from '../middleware/auth.js';

function userView(row) {
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    team: row.team_slug ? { slug: row.team_slug, name: row.team_name } : null,
  };
}

export function createAuthRouter(db, { loginRateLimit } = {}) {
  const router = Router();

  const limiter =
    typeof loginRateLimit === 'function'
      ? loginRateLimit
      : rateLimit({
          windowMs: 60_000,
          limit: 20,
          standardHeaders: true,
          legacyHeaders: false,
          handler: (req, res) =>
            sendError(
              res,
              429,
              'rate_limited',
              'Too many sign-in attempts. Wait a minute and try again.',
            ),
          ...(loginRateLimit ?? {}),
        });

  router.post('/api/auth/login', limiter, async (req, res, next) => {
    try {
      const username = typeof req.body?.username === 'string' ? req.body.username.trim() : '';
      const password = typeof req.body?.password === 'string' ? req.body.password : '';
      if (!username || !password) {
        return sendError(res, 400, 'validation_failed', 'Enter your username and password.');
      }
      const row = db
        .prepare(
          `SELECT u.id, u.username, u.display_name, u.password_hash, u.role, u.team_slug,
                  t.name AS team_name
           FROM users u
           LEFT JOIN teams t ON t.slug = u.team_slug
           WHERE LOWER(u.username) = LOWER(?)`,
        )
        .get(username);
      if (!row || !(await bcrypt.compare(password, row.password_hash))) {
        return sendError(res, 401, 'invalid_credentials', 'Username or password is incorrect.');
      }
      return req.session.regenerate((error) => {
        if (error) return next(error);
        req.session.userId = row.id;
        return req.session.save((saveError) => {
          if (saveError) return next(saveError);
          return res.status(200).json({ user: userView(row) });
        });
      });
    } catch (error) {
      return next(error);
    }
  });

  router.post('/api/auth/logout', (req, res) => {
    const done = () => {
      res.clearCookie('sre.sid');
      return res.status(204).end();
    };
    if (req.session) {
      return req.session.destroy(done);
    }
    return done();
  });

  router.get('/api/auth/me', requireAuth, (req, res) => {
    return res.status(200).json({ user: req.user });
  });

  return router;
}
