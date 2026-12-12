import { Router } from 'express';

export function createHealthRouter(db) {
  const router = Router();
  router.get('/healthz', (req, res) => {
    try {
      db.prepare('SELECT 1 AS ok').get();
      return res.status(200).json({ ok: true, db: 'ok' });
    } catch {
      return res.status(503).json({ ok: false, db: 'error' });
    }
  });
  return router;
}
