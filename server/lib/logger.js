import pino from 'pino';

export function createLogger({
  level = process.env.LOG_LEVEL ?? 'info',
  enabled = true,
  destination,
} = {}) {
  const options = {
    level: enabled ? level : 'silent',
    redact: {
      paths: [
        'req.headers.cookie',
        'req.headers.authorization',
        'res.headers["set-cookie"]',
        '*.password',
        '*.passwordHash',
        '*.password_hash',
        '*.sessionSecret',
        'password',
        'passwordHash',
        'password_hash',
        'sessionSecret',
      ],
      censor: '[REDACTED]',
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
