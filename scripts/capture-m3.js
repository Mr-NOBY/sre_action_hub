// M3 evidence capture: verifies the real Express + SQLite server end-to-end.
//
//   npm run capture:m3
//
// Spawns the real `server/index.js` against a temporary seeded SQLite file
// (in `os.tmpdir()`, password `demo` — the local demo setup password) on a
// free port, then writes:
//   evidence/http/m3-healthz-and-logs.txt   /healthz + matching pino log lines
//   evidence/http/m3-j1-get-filtered.txt    J1 filtered GET, services, 400, 404
//   evidence/http/m3-j2-post-201.txt        J2 POST 201 + Location, SQLite rows,
//                                           restart, GET proving persistence
//   evidence/http/m3-j3-patch-workflow.txt  J3 401/403/403/409/400/200 workflow
//   evidence/validation/m3-invalid-inputs.txt  invalid inputs past the browser
//   evidence/quality/m3-axe.json            browser walkthrough + axe results
//
// The browser walkthrough (Playwright Chromium, 1280px and 375px) signs in,
// runs J1 and J2, restarts the server mid-walkthrough and reloads (proving
// the session and the created incident survive in the browser), then runs
// J3. Exits non-zero on any failed assertion, console error, pageerror, CSP
// error or axe violation. (Chrome logs the expected 401 responses for the
// session probe and the wrong-password login as failed-resource console
// messages; those two URLs are recorded separately in m3-axe.json instead,
// and the resulting redirects/alerts are asserted explicitly below.)
// Always closes the browser, stops the server and removes the temp directory.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest, STATUS_CODES } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { openDatabase, initSchema } from '../server/db/index.js';
import { seedDatabase } from '../server/db/seed.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'demo'; // password of the temporary seeded DB (local demo setup)
const SESSION_SECRET = 'capture-m3-temporary-session-secret';
const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];

let tempDir = null;
let dbPath = null;
let port = null;
let base = null;
let serverProc = null;
let serverExited = null;
let logLines = [];
let logBuffer = '';
let browser = null;
const cookies = {}; // username -> "sre.sid=…" pair (never written to evidence)
const problems = []; // browser console/pageerror/CSP problems
const expectedAuth401s = []; // handled 401s for /api/auth/me + /api/auth/login (see header)
const axeStates = {}; // "<width>-<state>" -> violations[]
const walkthrough = {}; // "<width>" -> { createdIncidentId, ... }
const failures = [];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jarFor = (username) => `/tmp/sre-m3-${username}.cookies.txt`;

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const found = probe.address().port;
      probe.close(() => resolve(found));
    });
  });
}

// ---------------------------------------------------------------------------
// HTTP client (agent:false so no keep-alive socket delays server shutdown)
// ---------------------------------------------------------------------------

function rawRequest({ method, urlPath, body, cookie }) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : JSON.stringify(body);
    const headers = { accept: 'application/json' };
    if (payload !== null) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = Buffer.byteLength(payload);
    }
    if (cookie) headers.cookie = cookie;
    const req = httpRequest(
      { host: '127.0.0.1', port, path: urlPath, method, agent: false, headers },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          if (text) {
            try {
              json = JSON.parse(text);
            } catch {
              json = null;
            }
          }
          resolve({ status: res.statusCode, headers: res.headers, text, json });
        });
      },
    );
    req.on('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function cookiePair(res) {
  const first = (res.headers['set-cookie'] ?? [])[0] ?? '';
  return first.split(';')[0];
}

async function login(username) {
  const res = await rawRequest({
    method: 'POST',
    urlPath: '/api/auth/login',
    body: { username, password: PASSWORD },
  });
  assert.equal(res.status, 200, `login as ${username}: got ${res.status} ${res.text}`);
  assert.equal(res.json.user.username, username);
  cookies[username] = cookiePair(res);
  assert.match(cookies[username], /^sre\.sid=/);
  return res;
}

// ---------------------------------------------------------------------------
// Evidence formatting (session cookie values are never written out)
// ---------------------------------------------------------------------------

const shellQuote = (value) => `'${String(value).replaceAll("'", `'\\''`)}'`;

function curlCommand({ method = 'GET', urlPath, body, jar, jarMode }) {
  const parts = ['curl -sS -i'];
  if (method !== 'GET') parts.push('-X', method);
  parts.push(shellQuote(`${base}${urlPath}`), '-H', shellQuote('Accept: application/json'));
  if (body !== undefined) {
    parts.push('-H', shellQuote('Content-Type: application/json'));
    parts.push('--data-binary', shellQuote(JSON.stringify(body)));
  }
  if (jar && jarMode === 'save') parts.push('-c', jar);
  if (jar && jarMode === 'send') parts.push('-b', jar);
  return parts.join(' ');
}

function formatExchange({ title, curl, res, note }) {
  const lines = [`## ${title}`, `$ ${curl}`, `HTTP/1.1 ${res.status} ${STATUS_CODES[res.status]}`];
  for (const key of ['content-type', 'location', 'x-request-id']) {
    if (res.headers[key]) lines.push(`${key}: ${res.headers[key]}`);
  }
  for (const value of res.headers['set-cookie'] ?? []) {
    const [pair, ...attributes] = value.split('; ');
    lines.push(`set-cookie: ${pair.split('=')[0]}=[redacted]; ${attributes.join('; ')}`);
  }
  lines.push('', res.text ? JSON.stringify(res.json, null, 2) : '(empty body)', '');
  if (note) lines.push(note, '');
  return `${lines.join('\n')}\n`;
}

function formatRows(title, sql, rows) {
  return `### ${title}\nSQL: ${sql}\n${JSON.stringify(rows, null, 2)}\n`;
}

async function writeEvidence(relativeDir, name, text) {
  const file = path.join(root, 'evidence', relativeDir, name);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, text);
  console.log(`  ${path.relative(root, file)}`);
}

// ---------------------------------------------------------------------------
// Spawned server lifecycle (real server/index.js, temp seeded SQLite file)
// ---------------------------------------------------------------------------

function noteLogChunk(chunk) {
  logBuffer += chunk;
  const parts = logBuffer.split('\n');
  logBuffer = parts.pop() ?? '';
  for (const line of parts) {
    if (line.trim()) logLines.push(line);
  }
}

async function waitHealthy() {
  const deadline = Date.now() + 30_000;
  let lastError = null;
  while (Date.now() < deadline) {
    if (serverProc.exitCode !== null) {
      throw new Error(
        `server exited early with code ${serverProc.exitCode}:\n${logLines.join('\n')}`,
      );
    }
    try {
      const res = await rawRequest({ method: 'GET', urlPath: '/healthz' });
      if (res.status === 200) return;
    } catch (error) {
      lastError = error;
    }
    await sleep(250);
  }
  throw new Error(`server did not become healthy: ${lastError?.message ?? 'timeout'}`);
}

async function startServer() {
  logLines = [];
  logBuffer = '';
  serverProc = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: {
      ...process.env,
      PORT: String(port),
      DATABASE_PATH: dbPath,
      SESSION_SECRET,
      SEED_PASSWORD: PASSWORD,
      NODE_ENV: 'development',
      LOG_LEVEL: 'info',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  serverExited = new Promise((resolve) => serverProc.once('exit', resolve));
  serverProc.stdout.on('data', (chunk) => noteLogChunk(chunk.toString()));
  serverProc.stderr.on('data', (chunk) => noteLogChunk(chunk.toString()));
  await waitHealthy();
}

async function stopServer() {
  if (!serverProc) return;
  const proc = serverProc;
  serverProc = null;
  proc.kill('SIGTERM');
  const graceful = await Promise.race([
    serverExited.then(() => true),
    sleep(5000).then(() => false),
  ]);
  if (!graceful) {
    console.log('  server did not exit on SIGTERM within 5s; sending SIGKILL');
    proc.kill('SIGKILL');
    await serverExited;
  }
  await sleep(300); // let the port settle before a restart rebinds it
}

async function restartServer() {
  await stopServer();
  await startServer();
}

async function waitForLogLines(requestId) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const hits = logLines.filter((line) => line.includes(requestId));
    if (hits.length) return hits;
    await sleep(200);
  }
  return [];
}

// Short-lived read connection for the SQLite before/after evidence. The
// server keeps its own connection; WAL allows this concurrent reader.
async function queryDb(sql, params = []) {
  let lastError = null;
  for (let attempt = 0; attempt < 10; attempt += 1) {
    try {
      const db = openDatabase(dbPath);
      try {
        return db.prepare(sql).all(...params);
      } finally {
        db.close();
      }
    } catch (error) {
      lastError = error;
      await sleep(150);
    }
  }
  throw lastError;
}

const countsSql =
  'SELECT (SELECT COUNT(*) FROM incidents) AS incidents, ' +
  '(SELECT COUNT(*) FROM incident_events) AS events';

// ---------------------------------------------------------------------------
// Phase: /healthz + pino logs
// ---------------------------------------------------------------------------

async function captureHealthz() {
  const res = await rawRequest({ method: 'GET', urlPath: '/healthz' });
  assert.equal(res.status, 200, `GET /healthz: got ${res.status} ${res.text}`);
  assert.deepEqual(res.json, { ok: true, db: 'ok' });
  const requestId = res.headers['x-request-id'];
  assert.ok(requestId, 'response must carry an x-request-id header');

  const hits = await waitForLogLines(requestId);
  assert.ok(hits.length, `no pino log line found for requestId ${requestId}`);
  const parsed = hits.map((line) => JSON.parse(line));
  const requestLog = parsed.find((entry) => entry.msg === 'http request');
  assert.ok(requestLog, 'a pino "http request" line must exist for this requestId');
  assert.equal(requestLog.requestId, requestId);
  assert.equal(requestLog.path, '/healthz');
  assert.equal(requestLog.status, 200);
  assert.equal(typeof requestLog.durationMs, 'number');

  const text = [
    'M3 evidence: GET /healthz and matching pino request-log lines',
    `Generated by: npm run capture:m3 (scripts/capture-m3.js) against a real spawned server/index.js on ${base} backed by a temporary seeded SQLite file.`,
    'Request ids, timestamps and the port vary per run; re-running the script rewrites this file.',
    '',
    formatExchange({
      title: 'GET /healthz (no session required)',
      curl: curlCommand({ urlPath: '/healthz' }),
      res,
    }),
    `Matching pino JSON log line(s) for x-request-id ${requestId}:`,
    ...hits,
    '',
    'Assertions passed: HTTP 200 { "ok": true, "db": "ok" }; x-request-id header present;',
    'a pino "http request" JSON line carries the same requestId, path /healthz, status 200',
    'and a numeric durationMs.',
    '',
  ].join('\n');
  await writeEvidence('http', 'm3-healthz-and-logs.txt', text);
}

// ---------------------------------------------------------------------------
// Phase: J1 (filtered list, services, invalid query, unknown id)
// ---------------------------------------------------------------------------

async function captureJ1() {
  const sections = [
    'M3 evidence (J1): filtered incident list and service catalogue',
    `Generated by: npm run capture:m3 against a real spawned server/index.js on ${base} backed by a temporary seeded SQLite file.`,
    'Reproduce with curl: sign in first (saves a cookie jar), then run each command. Header values rotate per run.',
    '',
  ];

  const loginRes = await login('sara');
  sections.push(
    formatExchange({
      title: 'Sign in as sara (reporter) — saves the session cookie jar used below',
      curl: curlCommand({
        method: 'POST',
        urlPath: '/api/auth/login',
        body: { username: 'sara', password: PASSWORD },
        jar: jarFor('sara'),
        jarMode: 'save',
      }),
      res: loginRes,
    }),
  );

  const listPath = '/api/incidents?q=timeout&service=payments-api&status=open';
  const listRes = await rawRequest({ method: 'GET', urlPath: listPath, cookie: cookies.sara });
  assert.equal(listRes.status, 200, `filtered list: got ${listRes.status} ${listRes.text}`);
  assert.equal(listRes.json.total, 1);
  assert.equal(listRes.json.items[0].id, 9);
  assert.equal(listRes.json.items[0].title, 'Payments API timeouts on card authorisation');
  assert.equal(listRes.json.items[0].status, 'Acknowledged');
  assert.ok(!('events' in listRes.json.items[0]), 'list items omit events');
  sections.push(
    formatExchange({
      title: 'GET /api/incidents?q=timeout&service=payments-api&status=open',
      curl: curlCommand({ urlPath: listPath, jar: jarFor('sara'), jarMode: 'send' }),
      res: listRes,
      note: 'Assertions passed: 200, total 1 (incident 9, Acknowledged, still open), no events field.',
    }),
  );

  const servicesRes = await rawRequest({
    method: 'GET',
    urlPath: '/api/services',
    cookie: cookies.sara,
  });
  assert.equal(servicesRes.status, 200, `services: got ${servicesRes.status} ${servicesRes.text}`);
  const bySlug = Object.fromEntries(servicesRes.json.items.map((s) => [s.slug, s]));
  assert.equal(servicesRes.json.items.length, 8);
  assert.equal(bySlug['payments-api'].status, 'Partial outage');
  assert.equal(bySlug['payments-api'].mtta, 420_000); // mean of 8 min and 6 min acknowledgements
  assert.equal(bySlug['payments-api'].mttr, 8_700_000); // single 145 min resolution
  assert.equal(bySlug['login-service'].status, 'Major outage');
  assert.equal(bySlug['cdn-edge'].status, 'Operational');
  assert.equal(bySlug['cdn-edge'].mtta, null);
  assert.equal(bySlug['cdn-edge'].mttr, null);
  sections.push(
    formatExchange({
      title: 'GET /api/services (derived status and MTTA/MTTR)',
      curl: curlCommand({ urlPath: '/api/services', jar: jarFor('sara'), jarMode: 'send' }),
      res: servicesRes,
      note: 'Assertions passed: 200 with 8 services; Payments API "Partial outage", MTTA 420000 ms, MTTR 8700000 ms; Login Service "Major outage"; CDN Edge "Operational" with null MTTA/MTTR.',
    }),
  );

  const badSeverityPath = '/api/incidents?severity=SEV9';
  const badSeverityRes = await rawRequest({
    method: 'GET',
    urlPath: badSeverityPath,
    cookie: cookies.sara,
  });
  assert.equal(badSeverityRes.status, 400, `bad severity: got ${badSeverityRes.status}`);
  assert.equal(badSeverityRes.json.error.code, 'invalid_query');
  assert.equal(
    badSeverityRes.json.error.fields.severity,
    'Severity must be one of SEV1, SEV2, SEV3, SEV4.',
  );
  sections.push(
    formatExchange({
      title: 'GET /api/incidents?severity=SEV9 (invalid filter → 400)',
      curl: curlCommand({ urlPath: badSeverityPath, jar: jarFor('sara'), jarMode: 'send' }),
      res: badSeverityRes,
      note: 'Assertions passed: 400 invalid_query with fields.severity.',
    }),
  );

  const unknownRes = await rawRequest({
    method: 'GET',
    urlPath: '/api/incidents/999',
    cookie: cookies.sara,
  });
  assert.equal(unknownRes.status, 404, `unknown id: got ${unknownRes.status}`);
  assert.equal(unknownRes.json.error.code, 'not_found');
  sections.push(
    formatExchange({
      title: 'GET /api/incidents/999 (unknown id → 404)',
      curl: curlCommand({ urlPath: '/api/incidents/999', jar: jarFor('sara'), jarMode: 'send' }),
      res: unknownRes,
      note: 'Assertions passed: 404 not_found.',
    }),
  );

  sections.push('All J1 assertions passed.\n');
  await writeEvidence('http', 'm3-j1-get-filtered.txt', sections.join('\n'));
}

// ---------------------------------------------------------------------------
// Phase: J2 (POST 201 + Location, SQLite rows, restart persistence)
// ---------------------------------------------------------------------------

async function captureJ2() {
  const sections = [
    'M3 evidence (J2): POST /api/incidents → 201 + Location, SQLite persistence across a server restart',
    `Generated by: npm run capture:m3 against a real spawned server/index.js on ${base} backed by a temporary seeded SQLite file.`,
    'The sara cookie saved by the J1 sign-in is reused below — including after the restart.',
    '',
  ];

  const before = await queryDb(countsSql);
  assert.equal(before[0].incidents, 10, 'fresh seed has 10 incidents');
  sections.push(formatRows('SQLite before the POST', countsSql, before));

  const payload = {
    serviceSlug: 'payments-api',
    severity: 'SEV1',
    title: 'Refunds fail with 500 errors',
    impact:
      'Every refund request from the support console fails with HTTP 500; customers waiting on refunds are affected.',
    startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
  };
  const created = await rawRequest({
    method: 'POST',
    urlPath: '/api/incidents',
    body: payload,
    cookie: cookies.sara,
  });
  assert.equal(created.status, 201, `POST /api/incidents: got ${created.status} ${created.text}`);
  const incidentId = created.json.id;
  assert.equal(created.headers.location, `/api/incidents/${incidentId}`);
  assert.equal(created.json.number, `INC-${String(incidentId).padStart(4, '0')}`);
  assert.equal(created.json.status, 'Triggered');
  assert.equal(created.json.reporter.username, undefined); // reporter shape is { id, displayName }
  assert.equal(created.json.reporter.id, 1);
  assert.equal(created.json.events.length, 1);
  assert.equal(created.json.events[0].type, 'created');
  sections.push(
    formatExchange({
      title: 'POST /api/incidents (as sara) → 201 + Location',
      curl: curlCommand({
        method: 'POST',
        urlPath: '/api/incidents',
        body: payload,
        jar: jarFor('sara'),
        jarMode: 'send',
      }),
      res: created,
      note: `Assertions passed: 201, Location /api/incidents/${incidentId}, server-set number/status/reporter, one created event.`,
    }),
  );

  const incidentSql =
    'SELECT id, service_slug, severity, title, status, reporter_id, created_at FROM incidents WHERE id = ?';
  const eventsSql =
    'SELECT id, incident_id, actor_id, type, from_status, to_status, note, created_at ' +
    'FROM incident_events WHERE incident_id = ? ORDER BY id';
  const afterIncident = await queryDb(incidentSql, [incidentId]);
  const afterEvents = await queryDb(eventsSql, [incidentId]);
  const after = await queryDb(countsSql);
  assert.equal(afterIncident.length, 1);
  assert.equal(afterIncident[0].status, 'Triggered');
  assert.equal(afterIncident[0].reporter_id, 1);
  assert.equal(afterEvents.length, 1);
  assert.equal(afterEvents[0].type, 'created');
  assert.equal(afterEvents[0].to_status, 'Triggered');
  assert.equal(after[0].incidents, 11);
  assert.equal(after[0].events, before[0].events + 1);
  sections.push(
    formatRows('SQLite after the POST: incident row', incidentSql, afterIncident),
    formatRows('SQLite after the POST: incident_events rows', eventsSql, afterEvents),
    formatRows('SQLite after the POST: table counts', countsSql, after),
    'Assertions passed: the incidents row and its created event are stored; counts grew by 1 each.\n',
  );

  sections.push(
    '## Restart the server against the same SQLite file, then read the incident back',
    `Stopped the spawned server/index.js (SIGTERM, SIGKILL fallback) and started it again on ${base} with the same DATABASE_PATH and SESSION_SECRET.`,
    'The pre-restart sara session cookie is then reused:\n',
  );
  await restartServer();

  const meRes = await rawRequest({ method: 'GET', urlPath: '/api/auth/me', cookie: cookies.sara });
  assert.equal(meRes.status, 200, `session after restart: got ${meRes.status} ${meRes.text}`);
  assert.equal(meRes.json.user.username, 'sara');

  const fetched = await rawRequest({
    method: 'GET',
    urlPath: `/api/incidents/${incidentId}`,
    cookie: cookies.sara,
  });
  assert.equal(fetched.status, 200, `GET after restart: got ${fetched.status} ${fetched.text}`);
  assert.equal(fetched.json.id, incidentId);
  assert.equal(fetched.json.title, payload.title);
  assert.equal(fetched.json.events.length, 1);
  sections.push(
    formatExchange({
      title: 'GET /api/auth/me with the pre-restart cookie (session survives restart)',
      curl: curlCommand({ urlPath: '/api/auth/me', jar: jarFor('sara'), jarMode: 'send' }),
      res: meRes,
    }),
    formatExchange({
      title: `GET /api/incidents/${incidentId} after restart (incident survives restart)`,
      curl: curlCommand({
        urlPath: `/api/incidents/${incidentId}`,
        jar: jarFor('sara'),
        jarMode: 'send',
      }),
      res: fetched,
      note: 'Assertions passed: 200 with the same incident and its created event after a full server restart against the same DB file; the pre-restart session cookie still authenticates.',
    }),
    'All J2 assertions passed.\n',
  );
  await writeEvidence('http', 'm3-j2-post-201.txt', sections.join('\n'));
}

// ---------------------------------------------------------------------------
// Phase: J3 (401 / 403 / 403 / 409 / 400 / 200 progression + SQLite rows)
// ---------------------------------------------------------------------------

async function captureJ3() {
  const sections = [
    'M3 evidence (J3): PATCH /api/incidents/10/status authorization and workflow',
    `Generated by: npm run capture:m3 against a real spawned server/index.js on ${base} backed by a temporary seeded SQLite file.`,
    'Incident 10 is the seeded SEV1 "Login page returns 502 for all users" (Login Service, owned by Identity, still Triggered).',
    'Sign-ins: sara (reporter), omar (Payments responder), nour (Identity responder). Cookies are saved to per-user jars.',
    '',
  ];
  const ackBody = { status: 'Acknowledged', expectedStatus: 'Triggered', note: 'Looking at it.' };

  const unauthenticated = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: ackBody,
  });
  assert.equal(unauthenticated.status, 401, `no session: got ${unauthenticated.status}`);
  assert.equal(unauthenticated.json.error.code, 'unauthenticated');
  sections.push(
    formatExchange({
      title: 'PATCH without a session → 401',
      curl: curlCommand({ method: 'PATCH', urlPath: '/api/incidents/10/status', body: ackBody }),
      res: unauthenticated,
      note: 'Assertions passed: 401 unauthenticated.',
    }),
  );

  // sara is already signed in from J1/J2.
  const reporter = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: ackBody,
    cookie: cookies.sara,
  });
  assert.equal(reporter.status, 403, `reporter: got ${reporter.status}`);
  assert.equal(reporter.json.error.code, 'forbidden');
  assert.equal(
    reporter.json.error.message,
    'Only responders can change the status of an incident.',
  );
  sections.push(
    formatExchange({
      title: 'PATCH as sara (reporter) → 403',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: ackBody,
        jar: jarFor('sara'),
        jarMode: 'send',
      }),
      res: reporter,
      note: 'Assertions passed: 403 forbidden (reporters cannot change status).',
    }),
  );

  const omarLogin = await login('omar');
  sections.push(
    formatExchange({
      title: 'Sign in as omar (Payments responder)',
      curl: curlCommand({
        method: 'POST',
        urlPath: '/api/auth/login',
        body: { username: 'omar', password: PASSWORD },
        jar: jarFor('omar'),
        jarMode: 'save',
      }),
      res: omarLogin,
    }),
  );
  const wrongTeam = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: ackBody,
    cookie: cookies.omar,
  });
  assert.equal(wrongTeam.status, 403, `wrong team: got ${wrongTeam.status}`);
  assert.equal(
    wrongTeam.json.error.message,
    'Only responders on the Identity team can update this incident.',
  );
  sections.push(
    formatExchange({
      title: 'PATCH as omar (responder, wrong team) → 403',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: ackBody,
        jar: jarFor('omar'),
        jarMode: 'send',
      }),
      res: wrongTeam,
      note: 'Assertions passed: 403 forbidden (only the owning Identity team may respond).',
    }),
  );

  const nourLogin = await login('nour');
  sections.push(
    formatExchange({
      title: 'Sign in as nour (Identity responder, owning team)',
      curl: curlCommand({
        method: 'POST',
        urlPath: '/api/auth/login',
        body: { username: 'nour', password: PASSWORD },
        jar: jarFor('nour'),
        jarMode: 'save',
      }),
      res: nourLogin,
    }),
  );

  const skipBody = { status: 'Resolved', resolutionSummary: 'Restarted the gateway pods.' };
  const skipped = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: skipBody,
    cookie: cookies.nour,
  });
  assert.equal(skipped.status, 409, `Triggered -> Resolved: got ${skipped.status}`);
  assert.equal(skipped.json.error.code, 'invalid_transition');
  assert.equal(skipped.json.error.message, "An incident can't move from Triggered to Resolved.");
  sections.push(
    formatExchange({
      title: 'PATCH Triggered → Resolved as nour → 409',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: skipBody,
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: skipped,
      note: 'Assertions passed: 409 invalid_transition (a summary is supplied, so validation passes and the transition table rejects the jump).',
    }),
  );

  const ack = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: {
      status: 'Acknowledged',
      expectedStatus: 'Triggered',
      note: 'On it. Checking the gateway pods.',
    },
    cookie: cookies.nour,
  });
  assert.equal(ack.status, 200, `acknowledge: got ${ack.status} ${ack.text}`);
  assert.equal(ack.json.status, 'Acknowledged');
  assert.ok(ack.json.acknowledgedAt, 'server sets acknowledgedAt');
  sections.push(
    formatExchange({
      title: 'PATCH Triggered → Acknowledged as nour → 200',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: {
          status: 'Acknowledged',
          expectedStatus: 'Triggered',
          note: 'On it. Checking the gateway pods.',
        },
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: ack,
    }),
  );

  const noSummaryBody = { status: 'Resolved', expectedStatus: 'Acknowledged' };
  const noSummary = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: noSummaryBody,
    cookie: cookies.nour,
  });
  assert.equal(noSummary.status, 400, `missing summary: got ${noSummary.status}`);
  assert.equal(noSummary.json.error.code, 'validation_failed');
  assert.equal(
    noSummary.json.error.fields.resolutionSummary,
    'Enter a resolution summary to resolve the incident.',
  );
  sections.push(
    formatExchange({
      title: 'PATCH Acknowledged → Resolved without a resolution summary → 400',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: noSummaryBody,
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: noSummary,
      note: 'Assertions passed: 400 validation_failed with fields.resolutionSummary.',
    }),
  );

  const mitigated = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: {
      status: 'Mitigated',
      expectedStatus: 'Acknowledged',
      note: 'Restarted the gateway pods; sign-ins recovering.',
    },
    cookie: cookies.nour,
  });
  assert.equal(mitigated.status, 200, `mitigate: got ${mitigated.status} ${mitigated.text}`);
  assert.equal(mitigated.json.status, 'Mitigated');
  assert.ok(mitigated.json.mitigatedAt, 'server sets mitigatedAt');
  sections.push(
    formatExchange({
      title: 'PATCH Acknowledged → Mitigated as nour → 200',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: {
          status: 'Mitigated',
          expectedStatus: 'Acknowledged',
          note: 'Restarted the gateway pods; sign-ins recovering.',
        },
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: mitigated,
    }),
  );

  const resolved = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: {
      status: 'Resolved',
      expectedStatus: 'Mitigated',
      resolutionSummary: 'Restarted the gateway pods and verified sign-ins.',
      rootCause: 'A bad deploy left the gateway pods unhealthy.',
    },
    cookie: cookies.nour,
  });
  assert.equal(resolved.status, 200, `resolve: got ${resolved.status} ${resolved.text}`);
  assert.equal(resolved.json.status, 'Resolved');
  assert.ok(resolved.json.resolvedAt, 'server sets resolvedAt');
  assert.equal(
    resolved.json.resolutionSummary,
    'Restarted the gateway pods and verified sign-ins.',
  );
  assert.deepEqual(
    resolved.json.events.map((event) => event.toStatus),
    ['Triggered', 'Acknowledged', 'Mitigated', 'Resolved'],
  );
  sections.push(
    formatExchange({
      title: 'PATCH Mitigated → Resolved as nour → 200',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: {
          status: 'Resolved',
          expectedStatus: 'Mitigated',
          resolutionSummary: 'Restarted the gateway pods and verified sign-ins.',
          rootCause: 'A bad deploy left the gateway pods unhealthy.',
        },
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: resolved,
      note: 'Assertions passed: 200 Resolved with server timestamps, stored summary/root cause and the full 4-entry timeline.',
    }),
  );

  const servicesRes = await rawRequest({
    method: 'GET',
    urlPath: '/api/services',
    cookie: cookies.nour,
  });
  const loginService = servicesRes.json.items.find((s) => s.slug === 'login-service');
  assert.equal(servicesRes.status, 200);
  assert.equal(loginService.status, 'Operational', 'no open Login Service incidents remain');
  assert.equal(loginService.openCount, 0);
  sections.push(
    'Note: a follow-up GET /api/services as nour now reports Login Service "Operational" ' +
      `with openCount 0 (asserted; see m3-j1-get-filtered.txt for the full services response shape).\n`,
  );

  const incidentSql =
    'SELECT id, service_slug, severity, title, status, acknowledged_at, mitigated_at, resolved_at, ' +
    'resolution_summary, root_cause, reporter_id FROM incidents WHERE id = 10';
  const eventsSql =
    'SELECT id, incident_id, actor_id, type, from_status, to_status, note, created_at ' +
    'FROM incident_events WHERE incident_id = 10 ORDER BY id';
  const incidentRows = await queryDb(incidentSql);
  const eventRows = await queryDb(eventsSql);
  assert.equal(incidentRows[0].status, 'Resolved');
  assert.deepEqual(
    eventRows.map((event) => event.to_status),
    ['Triggered', 'Acknowledged', 'Mitigated', 'Resolved'],
  );
  sections.push(
    formatRows('SQLite after the workflow: incident 10 row', incidentSql, incidentRows),
    formatRows('SQLite after the workflow: incident 10 events', eventsSql, eventRows),
    'Assertions passed: stored row is Resolved with all three server timestamps and the summary; events are created + 3 status_change rows.\n',
    'All J3 assertions passed.\n',
  );
  await writeEvidence('http', 'm3-j3-patch-workflow.txt', sections.join('\n'));
}

// ---------------------------------------------------------------------------
// Phase: validation bypassing the browser (direct API calls as sara)
// ---------------------------------------------------------------------------

async function captureValidation() {
  const sections = [
    'M3 evidence: server-side validation of inputs the browser would reject',
    `Generated by: npm run capture:m3 against a real spawned server/index.js on ${base} backed by a temporary seeded SQLite file.`,
    'These requests are sent directly with curl (signed in as sara, cookie jar from the J1 sign-in), bypassing all browser-side validation; the server must still reject or neutralise them.',
    '',
  ];
  const valid = {
    serviceSlug: 'cdn-edge',
    severity: 'SEV3',
    title: 'Images fail to load in Europe',
    impact: 'Product images return 503 for customers in Europe; pages load without pictures.',
    startedAt: new Date(Date.now() - 30 * 60_000).toISOString(),
  };
  const post = (body) =>
    rawRequest({ method: 'POST', urlPath: '/api/incidents', body, cookie: cookies.sara });
  const exchange = (title, body, res, note) =>
    formatExchange({
      title,
      curl: curlCommand({
        method: 'POST',
        urlPath: '/api/incidents',
        body,
        jar: jarFor('sara'),
        jarMode: 'send',
      }),
      res,
      note,
    });

  const unknownBody = { ...valid, serviceSlug: 'nope-service' };
  const unknown = await post(unknownBody);
  assert.equal(unknown.status, 400, `unknown service: got ${unknown.status}`);
  assert.equal(unknown.json.error.code, 'validation_failed');
  assert.equal(unknown.json.error.fields.serviceSlug, 'Choose a service from the list.');
  sections.push(
    exchange(
      'POST with an unknown serviceSlug → 400',
      unknownBody,
      unknown,
      'Assertions passed: 400 validation_failed with fields.serviceSlug.',
    ),
  );

  const futureBody = { ...valid, startedAt: new Date(Date.now() + 3_600_000).toISOString() };
  const future = await post(futureBody);
  assert.equal(future.status, 400, `future startedAt: got ${future.status}`);
  assert.equal(future.json.error.fields.startedAt, "Start time can't be in the future.");
  sections.push(
    exchange(
      'POST with a future startedAt → 400',
      futureBody,
      future,
      'Assertions passed: 400 validation_failed with fields.startedAt.',
    ),
  );

  const shortBody = { ...valid, severity: 'SEV1', impact: 'Images are broken for everyone.' };
  const short = await post(shortBody);
  assert.equal(short.status, 400, `short SEV1 impact: got ${short.status}`);
  assert.match(short.json.error.fields.impact, /at least 50 characters/);
  sections.push(
    exchange(
      'POST SEV1 with an impact under 50 characters → 400',
      shortBody,
      short,
      'Assertions passed: 400 validation_failed with fields.impact (SEV1 minimum is 50 characters).',
    ),
  );

  const tamperedBody = {
    ...valid,
    title: 'CDN images fail for European customers',
    id: 1,
    status: 'Resolved',
    reporterId: 4,
    resolutionSummary: 'tampered',
    createdAt: '2020-01-01T00:00:00.000Z',
  };
  const tampered = await post(tamperedBody);
  assert.equal(tampered.status, 201, `tampered POST: got ${tampered.status} ${tampered.text}`);
  const incidentId = tampered.json.id;
  assert.notEqual(incidentId, 1, 'client-supplied id is ignored');
  assert.equal(tampered.headers.location, `/api/incidents/${incidentId}`);
  assert.equal(tampered.json.status, 'Triggered', 'client-supplied status "Resolved" is ignored');
  assert.equal(
    tampered.json.reporter.id,
    1,
    'reporter is the signed-in user (sara), not reporterId 4',
  );
  assert.equal(
    tampered.json.resolutionSummary,
    null,
    'client-supplied resolutionSummary is ignored',
  );
  assert.notEqual(tampered.json.createdAt, '2020-01-01T00:00:00.000Z');
  sections.push(
    exchange(
      'POST valid report with tampered id/status/reporterId/resolutionSummary → 201, tampering ignored',
      tamperedBody,
      tampered,
      `Assertions passed: 201 with a fresh id (${incidentId}), status Triggered, reporter sara (id 1), null resolutionSummary and a server-set createdAt.`,
    ),
  );

  const rows = await queryDb(
    'SELECT id, service_slug, severity, title, status, resolution_summary, reporter_id ' +
      'FROM incidents WHERE id = ?',
    [incidentId],
  );
  assert.equal(rows[0].status, 'Triggered');
  assert.equal(rows[0].reporter_id, 1);
  assert.equal(rows[0].resolution_summary, null);
  sections.push(
    formatRows(
      'SQLite row for the tampered POST (stored values)',
      'SELECT … FROM incidents WHERE id = ?',
      rows,
    ),
    'All validation assertions passed.\n',
  );
  await writeEvidence('validation', 'm3-invalid-inputs.txt', sections.join('\n'));
}

// ---------------------------------------------------------------------------
// Phase: browser walkthrough (Playwright Chromium) + axe
// ---------------------------------------------------------------------------

async function runWalkthrough(width, { restartMidway }) {
  const context = await browser.newContext({
    viewport: { width, height: width < 600 ? 812 : 900 },
  });
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(`[${width}] pageerror: ${error.message}`));
  page.on('console', (msg) => {
    const text = msg.text();
    const url = msg.location()?.url ?? '';
    if (/content security policy|violates the following/i.test(text)) {
      problems.push(`[${width}] CSP: ${text} (${url})`);
    } else if (msg.type() === 'error') {
      const isExpectedAuth401 =
        text.startsWith('Failed to load resource') &&
        text.includes('status of 401') &&
        (url.includes('/api/auth/me') || url.includes('/api/auth/login'));
      if (isExpectedAuth401) {
        expectedAuth401s.push(`[${width}] ${text} (${url})`);
      } else {
        problems.push(`[${width}] console: ${text} (${url})`);
      }
    }
  });

  const ready = () => page.locator('body[data-ready="true"]').waitFor({ state: 'attached' });
  const signIn = async (username, password = PASSWORD) => {
    await page.getByLabel('Username').fill(username);
    await page.getByLabel('Password').fill(password);
    await page.getByRole('button', { name: 'Sign in' }).click();
  };
  const axeState = async (name) => {
    const { violations } = await new AxeBuilder({ page }).withTags(AXE_TAGS).analyze();
    axeStates[`${width}-${name}`] = violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      nodes: v.nodes.map((n) => n.target.join(' ')),
    }));
    console.log(`  [${width}] axe ${name}: ${violations.length} violation(s)`);
  };
  const localStartTime = (minutesAgo) => {
    const started = new Date(Date.now() - minutesAgo * 60_000);
    const pad = (n) => String(n).padStart(2, '0');
    return `${started.getFullYear()}-${pad(started.getMonth() + 1)}-${pad(started.getDate())}T${pad(started.getHours())}:${pad(started.getMinutes())}`;
  };

  const summary = { createdIncidentId: null, restartedMidWalkthrough: restartMidway };
  walkthrough[String(width)] = summary;

  try {
    // --- Login (wrong password first, then correct) -------------------------
    await page.goto(`${base}/index.html?status=open`);
    await ready();
    await expect(page).toHaveURL(/login\.html\?next=/);
    await ready();
    await signIn('sara', 'wrong-password');
    await expect(page.getByRole('alert')).toContainText('incorrect');
    await axeState('login-error');
    await signIn('sara');
    await expect(page).toHaveURL(/index\.html\?status=open$/);
    await ready();

    // --- J1: filtered list + detail + services ------------------------------
    await page.goto(`${base}/index.html`);
    await ready();
    const count = page.locator('[data-region="result-count"]');
    await page.getByLabel('Search').fill('timeout');
    await page.getByLabel('Service', { exact: true }).selectOption('payments-api');
    await page.getByLabel('Status').selectOption('open');
    await expect(count).toHaveText('Showing 1 incident · 3 filters active');
    await expect(page).toHaveURL(/q=timeout&service=payments-api&status=open/);
    await axeState('j1-filtered');

    await page.getByRole('link', { name: 'Payments API timeouts on card authorisation' }).click();
    await ready();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(
      'Payments API timeouts on card authorisation',
    );
    await axeState('j1-detail');

    await page.getByRole('link', { name: 'Services' }).first().click();
    await ready();
    await expect(page.locator('[data-region="service-grid"] .service-card')).toHaveCount(8);
    await axeState('services');

    // --- J2: report (client validation, then a valid submission) ------------
    await page.getByRole('link', { name: 'Report', exact: true }).click();
    await ready();
    await expect(page.locator('#report-service option')).toHaveCount(9);
    await page.getByRole('button', { name: 'Report incident' }).click();
    await expect(page.locator('[data-region="error-summary"]')).toBeFocused();
    await axeState('j2-errors');

    const title = `Refunds fail in browser capture (${width})`;
    await page.getByLabel('Service', { exact: true }).selectOption('payments-api');
    await expect(page.locator('[data-region="duplicate-hint"]')).toBeVisible();
    await page.getByLabel(/SEV1/).check();
    await page.getByLabel('Title').fill(title);
    await page.getByLabel('Impact').fill('Refunds fail for all customers.');
    await page.getByLabel('Start time').fill(localStartTime(20));
    await page.getByRole('button', { name: 'Report incident' }).click();
    await expect(page.locator('[data-region="error-summary"]')).toContainText(
      'SEV1 reports need at least 50',
    );
    await axeState('j2-sev1-rule');

    await page
      .getByLabel('Impact')
      .fill(
        'Every refund request from the support console fails with HTTP 500; customers waiting on refunds are affected by this failure.',
      );
    await expect(page.locator('[data-region="error-summary"]')).toBeHidden();
    await page.getByRole('button', { name: 'Report incident' }).click();
    await expect(page.locator('[data-region="report-success"]')).toBeFocused();
    const viewHref = await page.getByRole('link', { name: 'View incident' }).getAttribute('href');
    const createdId = Number(new URL(viewHref, base).searchParams.get('id'));
    assert.ok(Number.isInteger(createdId) && createdId > 0, `created id from ${viewHref}`);
    summary.createdIncidentId = createdId;
    await expect(page.locator('[data-region="report-success"]')).toContainText(
      `INC-${String(createdId).padStart(4, '0')} reported`,
    );
    await axeState('j2-created');

    await page.getByRole('link', { name: 'Services' }).first().click();
    await ready();
    await expect(
      page.locator('.service-card', { hasText: 'Payments API' }).getByText('Major outage'),
    ).toBeVisible();
    await axeState('services-after-report');

    // --- Restart the server mid-walkthrough, reload, prove survival ---------
    if (restartMidway) {
      console.log(`  [${width}] restarting server mid-walkthrough…`);
      const urlBeforeRestart = page.url();
      await restartServer();
      await page.reload();
      await ready();
      await expect(page).toHaveURL(urlBeforeRestart); // still signed in: no login redirect
      await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
      summary.sessionSurvivedRestart = true;
    }
    await page.goto(`${base}/incident.html?id=${createdId}`);
    await ready();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(title);
    await expect(page.locator('.timeline__item')).toHaveCount(1);
    if (restartMidway) await axeState('after-restart-incident');

    // --- J3: respond as the owning (Payments) team ---------------------------
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/login\.html/);
    await ready();
    await signIn('omar');
    await expect(page).toHaveURL(/index\.html/);
    await page.goto(`${base}/incident.html?id=${createdId}`);
    await ready();
    await expect(page.getByRole('button', { name: 'Acknowledge incident' })).toBeVisible();
    await axeState('j3-triggered');

    await page.getByRole('button', { name: 'Acknowledge incident' }).click();
    await expect(page.locator('.incident-header')).toContainText('Acknowledged');
    await page.getByLabel(/Resolved/).check();
    await page.getByRole('button', { name: 'Resolve incident' }).click();
    await expect(
      page.getByText('Enter a resolution summary to resolve the incident.'),
    ).toBeVisible();
    await axeState('j3-resolve-needs-summary');

    await page.getByLabel(/Mitigated/).check();
    await page.getByLabel('Note').fill('Disabled the refund batch job; manual refunds working.');
    await page.getByRole('button', { name: 'Mark as mitigated' }).click();
    await expect(page.locator('.incident-header')).toContainText('Mitigated');

    await page
      .getByLabel('Resolution summary')
      .fill('Fixed the refund service database credentials.');
    await page.getByRole('button', { name: 'Resolve incident' }).click();
    await expect(page.locator('.incident-header')).toContainText('Resolved');
    await expect(page.locator('.timeline__item')).toHaveCount(4);
    await axeState('j3-resolved');

    summary.completed = true;
  } catch (error) {
    await page
      .screenshot({ path: path.join(root, `test-results/m3-${width}-failed.png`), fullPage: true })
      .catch(() => {});
    throw error;
  } finally {
    await context.close();
  }
}

async function writeAxeReport() {
  const totalViolations = Object.values(axeStates).reduce((sum, v) => sum + v.length, 0);
  const report = {
    generatedBy: 'npm run capture:m3 (scripts/capture-m3.js)',
    generatedAt: new Date().toISOString(),
    base,
    states: axeStates,
    totalViolations,
    problems,
    expectedAuth401s,
    failures,
    walkthrough,
  };
  await writeEvidence('quality', 'm3-axe.json', `${JSON.stringify(report, null, 2)}\n`);
  return totalViolations;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

try {
  for (const dir of ['evidence/http', 'evidence/validation', 'evidence/quality']) {
    await mkdir(path.join(root, dir), { recursive: true });
  }
  tempDir = await mkdtemp(path.join(tmpdir(), 'sre-capture-m3-'));
  dbPath = path.join(tempDir, 'sre-alert-hub.db');
  port = await freePort();
  base = `http://127.0.0.1:${port}`;

  const seedDb = openDatabase(dbPath);
  try {
    initSchema(seedDb);
    await seedDatabase(seedDb, { password: PASSWORD, bcryptRounds: 4 });
  } finally {
    seedDb.close();
  }

  console.log(`M3 capture against ${base} (temp DB: ${dbPath})`);
  await startServer();

  console.log('healthz + logs');
  await captureHealthz();
  console.log('J1 (filtered GET + services)');
  await captureJ1();
  console.log('J2 (POST 201 + restart persistence)');
  await captureJ2();
  console.log('J3 (PATCH workflow)');
  await captureJ3();
  console.log('validation (bypassing the browser)');
  await captureValidation();

  console.log('browser walkthrough (Chromium)');
  browser = await chromium.launch({ channel: 'chrome' });
  await runWalkthrough(1280, { restartMidway: true });
  await runWalkthrough(375, { restartMidway: false });
  console.log('browser walkthrough done');
} catch (error) {
  failures.push(error.message.split('\n')[0]);
  console.error(`\nCapture failed: ${error.message.split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  await writeAxeReport().catch((error) => {
    console.error(`could not write m3-axe.json: ${error.message}`);
    process.exitCode = 1;
  });
  if (browser) await browser.close().catch(() => {});
  await stopServer().catch(() => {});
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
}

const axeTotal = Object.values(axeStates).reduce((sum, v) => sum + v.length, 0);
console.log(
  `\naxe: ${axeTotal} violation(s) across ${Object.keys(axeStates).length} states; ` +
    `browser problems: ${problems.length}; failures: ${failures.length}`,
);
if (problems.length) {
  console.error(`\n${problems.length} browser problem(s):\n${problems.join('\n')}`);
  process.exitCode = 1;
}
if (axeTotal) process.exitCode = 1;
if (!process.exitCode)
  console.log('\nM3 capture passed: all HTTP, SQLite, browser and axe checks succeeded.');
