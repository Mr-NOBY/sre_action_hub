export function sendError(res, status, code, message, fields) {
  return res.status(status).json({
    error: { code, message, ...(fields ? { fields } : {}) },
    requestId: res.locals?.requestId ?? null,
  });
}
