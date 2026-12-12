import { randomUUID } from 'node:crypto';

export function requestLogger(logger) {
  return (req, res, next) => {
    const requestId = randomUUID();
    req.id = requestId;
    res.locals.requestId = requestId;
    res.setHeader('x-request-id', requestId);
    const start = process.hrtime.bigint();
    res.on('finish', () => {
      const durationMs = Math.round((Number(process.hrtime.bigint() - start) / 1e6) * 100) / 100;
      logger.info(
        {
          requestId,
          method: req.method,
          path: req.originalUrl || req.url,
          status: res.statusCode,
          durationMs,
          userId: req.user?.id ?? null,
        },
        'http request',
      );
    });
    next();
  };
}
