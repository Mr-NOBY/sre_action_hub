/**
 * The only module that talks to the backend. Every call resolves with the
 * response body or rejects with an ApiError carrying the HTTP status, the
 * error code, field messages and the request id.
 *
 * M2: requests go to the in-browser mock (mock/server.js), which speaks the
 * same HTTP contract as the real server. M3 replaces `transport` with fetch().
 */
import { createMockServer } from './mock/server.js';
import { localDayEndIso, localDayStartIso } from './format.js';

export class ApiError extends Error {
  constructor({ status, code, message, fields = {}, requestId = null }) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.fields = fields;
    this.requestId = requestId;
  }
}

const mock = createMockServer();
const transport = (method, path, body) => mock.request(method, path, body);

async function request(method, path, body) {
  let response;
  try {
    response = await transport(method, path, body);
  } catch {
    throw new ApiError({
      status: 0,
      code: 'network_error',
      message: "Couldn't reach the server. Check your connection and try again.",
    });
  }
  if (response.status >= 200 && response.status < 300) return response.body;

  const error = response.body?.error ?? {};
  throw new ApiError({
    status: response.status,
    code: error.code ?? 'http_error',
    message: error.message ?? `The request failed (HTTP ${response.status}).`,
    fields: error.fields ?? {},
    requestId: response.body?.requestId ?? response.headers?.['x-request-id'] ?? null,
  });
}

/** UI filters → API query. Calendar days become instants in the viewer's time zone. */
function incidentQuery(filters) {
  const params = new URLSearchParams();
  if (filters.q) params.set('q', filters.q);
  if (filters.service) params.set('service', filters.service);
  if (filters.severity) params.set('severity', filters.severity);
  if (filters.status) params.set('status', filters.status);
  if (filters.from) params.set('from', localDayStartIso(filters.from));
  if (filters.to) params.set('to', localDayEndIso(filters.to));
  if (filters.sort && filters.sort !== 'newest') params.set('sort', filters.sort);
  const query = params.toString();
  return query ? `?${query}` : '';
}

export const api = {
  login: (username, password) => request('POST', '/api/auth/login', { username, password }),
  logout: () => request('POST', '/api/auth/logout'),
  me: () => request('GET', '/api/auth/me'),

  listServices: () => request('GET', '/api/services'),

  listIncidents: (filters) => request('GET', `/api/incidents${incidentQuery(filters)}`),
  getIncident: (id) => request('GET', `/api/incidents/${id}`),
  createIncident: (values) => request('POST', '/api/incidents', values),
  updateIncident: (id, values) => request('PATCH', `/api/incidents/${id}`, values),
  deleteIncident: (id) => request('DELETE', `/api/incidents/${id}`),
  updateStatus: (id, change) => request('PATCH', `/api/incidents/${id}/status`, change),
};
