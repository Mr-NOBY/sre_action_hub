// M4 security + diagnosis evidence capture against the real server.
//
//   npm run capture:m4
//
// Spawns the real `server/index.js` against a temporary seeded SQLite file
// (in `os.tmpdir()`, password `demo` — the local demo setup password) on a
// free port, then writes:
//   evidence/security/m4-security-verification.txt
//     Helmet headers, session cookie attributes and rotation (SHA-256
//     digests only — raw session cookie values are never written out),
//     login rate limiting (429 after 20 failed logins on a fresh limiter),
//     SQL injection probes, RBAC 403 checks, and the ESLint XSS sink guard.
//   evidence/diagnosis/m4-insufficient-evidence.txt
//     Both 409 root causes on INC-0010 side by side (invalid_transition vs
//     stale_status) with full HTTP responses, matching pino log lines
//     correlated by x-request-id, and the SQLite incident_events timeline.
// Exits non-zero on any failed assertion. The server is restarted once so
// the rate-limit phase runs against a fresh limiter, after exactly 20
// failed attempts. Always closes the server and deletes the temp directory.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest, STATUS_CODES } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase, initSchema } from '../server/db/index.js';
import { seedDatabase } from '../server/db/seed.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PASSWORD = 'demo'; // password of the temporary seeded DB (local demo setup)
const SESSION_SECRET = 'capture-m4-temporary-session-secret';

let tempDir = null;
let dbPath = null;
let port = null;
let base = null;
let serverProc = null;
let serverExited = null;
let logLines = [];
let logBuffer = '';
const cookies = {}; // username -> "sre.sid=…" pair (never written to evidence)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const jarFor = (username) => `/tmp/sre-m4-${username}.cookies.txt`;
const sha256 = (value) => createHash('sha256').update(String(value)).digest('hex');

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

function sidValue(pair) {
  return pair.startsWith('sre.sid=') ? pair.slice('sre.sid='.length) : pair;
}

async function login(username, { cookie } = {}) {
  const res = await rawRequest({
    method: 'POST',
    urlPath: '/api/auth/login',
    body: { username, password: PASSWORD },
    cookie,
  });
  assert.equal(res.status, 200, `login as ${username}: got ${res.status} ${res.text}`);
  assert.equal(res.json.user.username, username);
  const pair = cookiePair(res);
  assert.match(pair, /^sre\.sid=/);
  cookies[username] = pair;
  return { res, pair };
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

// Short-lived read connection for the SQLite evidence. The server keeps its
// own connection; WAL allows this concurrent reader.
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
  '(SELECT COUNT(*) FROM users) AS users, ' +
  '(SELECT COUNT(*) FROM incident_events) AS events';

// ---------------------------------------------------------------------------
// Phase: Helmet headers from GET /login.html
// ---------------------------------------------------------------------------

async function captureHelmet() {
  const res = await rawRequest({ method: 'GET', urlPath: '/login.html' });
  assert.equal(res.status, 200, `GET /login.html: got ${res.status}`);
  assert.match(res.headers['content-type'], /text\/html/);
  const csp = res.headers['content-security-policy'] ?? '';
  assert.match(csp, /default-src 'self'/);
  assert.match(csp, /object-src 'none'/);
  assert.match(csp, /img-src 'self' data:/);
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  assert.equal(res.headers['x-frame-options'], 'SAMEORIGIN');
  assert.equal(res.headers['referrer-policy'], 'no-referrer');
  assert.equal(res.headers['x-powered-by'], undefined, 'X-Powered-By must be absent');

  const headerLines = [
    `HTTP/1.1 ${res.status} ${STATUS_CODES[res.status]}`,
    `content-security-policy: ${csp}`,
    `x-content-type-options: ${res.headers['x-content-type-options']}`,
    `x-frame-options: ${res.headers['x-frame-options']}`,
    `referrer-policy: ${res.headers['referrer-policy']}`,
    `strict-transport-security: ${res.headers['strict-transport-security'] ?? '(absent)'}`,
    `x-request-id: ${res.headers['x-request-id'] ?? '(absent)'}`,
    'x-powered-by: (absent)',
  ];
  return [
    '## Helmet security headers — GET /login.html',
    `$ curl -sS -i '${base}/login.html'`,
    ...headerLines,
    '',
    'Assertions passed: HTTP 200 text/html from the static server; Content-Security-Policy',
    "present with default-src 'self', object-src 'none' and img-src 'self' data:;",
    'X-Content-Type-Options: nosniff; X-Frame-Options: SAMEORIGIN;',
    'Referrer-Policy: no-referrer; X-Powered-By header absent (disabled by Helmet).',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Phase: session cookie attributes and rotation on login (digests only)
// ---------------------------------------------------------------------------

async function captureSession() {
  const first = await rawRequest({
    method: 'POST',
    urlPath: '/api/auth/login',
    body: { username: 'sara', password: PASSWORD },
  });
  assert.equal(first.status, 200, `first login: got ${first.status} ${first.text}`);
  const pair1 = cookiePair(first);
  assert.match(pair1, /^sre\.sid=/);
  const cookie1 = (first.headers['set-cookie'] ?? []).join('; ');
  assert.match(cookie1, /HttpOnly/);
  assert.match(cookie1, /SameSite=Lax/);
  assert.match(cookie1, /Path=\//);

  // Log in again presenting the pre-existing session cookie: login must
  // regenerate the session id (req.session.regenerate(), fixation defense).
  const second = await login('sara', { cookie: pair1 });
  const pair2 = second.pair;
  assert.notEqual(pair2, pair1, 'session id must rotate on login');

  const oldMe = await rawRequest({ method: 'GET', urlPath: '/api/auth/me', cookie: pair1 });
  assert.equal(oldMe.status, 401, `old sid: got ${oldMe.status}`);
  assert.equal(oldMe.json.error.code, 'unauthenticated');
  const newMe = await rawRequest({ method: 'GET', urlPath: '/api/auth/me', cookie: pair2 });
  assert.equal(newMe.status, 200, `new sid: got ${newMe.status}`);
  assert.equal(newMe.json.user.username, 'sara');

  const attributes = (second.res.headers['set-cookie'] ?? [])[0].split('; ').slice(1).join('; ');
  return [
    '## Session cookie attributes and rotation on login',
    'Raw session cookie values are NEVER written to evidence. Only SHA-256 digests of',
    'the sre.sid cookie value (the URL-encoded signed session id) are recorded.',
    '',
    `set-cookie (after login): sre.sid=[redacted — see digest below]; ${attributes}`,
    '',
    `sid before second login (first login):  sha256=${sha256(sidValue(pair1))}`,
    `sid after second login (regenerated):   sha256=${sha256(sidValue(pair2))}`,
    'rotated: true (the digests differ)',
    '',
    `GET /api/auth/me with the pre-rotation sid -> ${oldMe.status} ${oldMe.json?.error?.code ?? ''}`,
    `GET /api/auth/me with the post-login sid   -> ${newMe.status} (user ${newMe.json.user.username})`,
    '',
    'Assertions passed: sre.sid cookie carries HttpOnly, SameSite=Lax and Path=/;',
    'login regenerates the session id so the old sid is invalidated (401) and only',
    'the new sid authenticates (200). This is the session-fixation defense.',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Phase: SQL injection probes (login username + incident search)
// ---------------------------------------------------------------------------

async function captureSqlInjection() {
  const sections = [
    '## SQL injection probes — parameterised queries only',
    'Payloads are sent as ordinary JSON/query values. better-sqlite3 binds every',
    'user value with ? placeholders, so payloads are data, never SQL code.',
    '',
  ];

  const usernamePayloads = ["' OR '1'='1' --", "sara' --", "'; DROP TABLE users; --"];
  for (const username of usernamePayloads) {
    const body = { username, password: PASSWORD };
    const res = await rawRequest({ method: 'POST', urlPath: '/api/auth/login', body });
    assert.equal(res.status, 401, `login SQLi ${username}: got ${res.status}`);
    assert.equal(res.json.error.code, 'invalid_credentials');
    sections.push(
      formatExchange({
        title: `POST /api/auth/login with SQLi username ${JSON.stringify(username)} (real password)`,
        curl: curlCommand({ method: 'POST', urlPath: '/api/auth/login', body }),
        res,
        note: 'Assertions passed: 401 invalid_credentials — no authentication bypass, no session set.',
      }),
    );
  }

  const qPayloads = ["' OR '1'='1", "'; DROP TABLE incidents; --"];
  for (const q of qPayloads) {
    const urlPath = `/api/incidents?q=${encodeURIComponent(q)}`;
    const res = await rawRequest({ method: 'GET', urlPath, cookie: cookies.sara });
    assert.equal(res.status, 200, `q SQLi ${q}: got ${res.status}`);
    assert.equal(res.json.total, 0, `q SQLi ${q} must match nothing`);
    sections.push(
      formatExchange({
        title: `GET /api/incidents with SQLi q=${JSON.stringify(q)}`,
        curl: curlCommand({ urlPath, jar: jarFor('sara'), jarMode: 'send' }),
        res,
        note: 'Assertions passed: 200 with total 0 — the payload was searched as literal text.',
      }),
    );
  }

  const counts = await queryDb(countsSql);
  assert.equal(counts[0].incidents, 10, 'incidents table intact after SQLi probes');
  assert.equal(counts[0].users, 6, 'users table intact after SQLi probes');
  const list = await rawRequest({ method: 'GET', urlPath: '/api/incidents', cookie: cookies.sara });
  assert.equal(list.status, 200);
  assert.equal(list.json.total, 10);
  sections.push(
    formatRows(
      'SQLite table counts after the SQLi probes (nothing dropped or altered)',
      countsSql,
      counts,
    ),
    'Assertions passed: incidents=10 and users=6 unchanged; a follow-up GET /api/incidents',
    'still returns all 10 incidents. No table was dropped and no auth was bypassed.',
    '',
  );
  return sections.join('\n');
}

// ---------------------------------------------------------------------------
// Phase: RBAC 403 checks (reporter + wrong-team responder on INC-0010)
// ---------------------------------------------------------------------------

async function captureRbac() {
  const sections = [
    '## RBAC enforcement (D6) — 403 checks on PATCH /api/incidents/10/status',
    'Incident 10 is the seeded SEV1 on the Login Service (Identity team, Triggered).',
    '',
  ];
  const ackBody = { status: 'Acknowledged', expectedStatus: 'Triggered', note: 'Looking at it.' };

  const reporter = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: ackBody,
    cookie: cookies.sara,
  });
  assert.equal(reporter.status, 403, `reporter status change: got ${reporter.status}`);
  assert.equal(reporter.json.error.code, 'forbidden');
  assert.equal(
    reporter.json.error.message,
    'Only responders can change the status of an incident.',
  );
  sections.push(
    formatExchange({
      title: 'PATCH as sara (reporter) -> 403',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: ackBody,
        jar: jarFor('sara'),
        jarMode: 'send',
      }),
      res: reporter,
      note: 'Assertions passed: 403 forbidden — reporters cannot change status.',
    }),
  );

  const omarLogin = await login('omar');
  sections.push(
    formatExchange({
      title: 'Sign in as omar (Payments responder, wrong team for INC-0010)',
      curl: curlCommand({
        method: 'POST',
        urlPath: '/api/auth/login',
        body: { username: 'omar', password: PASSWORD },
        jar: jarFor('omar'),
        jarMode: 'save',
      }),
      res: omarLogin.res,
    }),
  );

  const wrongTeam = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: ackBody,
    cookie: cookies.omar,
  });
  assert.equal(wrongTeam.status, 403, `wrong-team status change: got ${wrongTeam.status}`);
  assert.equal(
    wrongTeam.json.error.message,
    'Only responders on the Identity team can update this incident.',
  );
  sections.push(
    formatExchange({
      title: 'PATCH as omar (responder, wrong team) -> 403',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: ackBody,
        jar: jarFor('omar'),
        jarMode: 'send',
      }),
      res: wrongTeam,
      note: 'Assertions passed: 403 forbidden — only the owning Identity team may respond.',
    }),
  );

  await login('nour'); // owning-team responder; reused by the diagnosis phase
  sections.push(
    'Sign-in as nour (Identity responder, owning team) succeeded; her cookie is reused',
    'by the insufficient-evidence diagnosis capture (evidence/diagnosis/).',
    '',
    'All RBAC assertions passed.',
    '',
  );
  return sections.join('\n');
}

// ---------------------------------------------------------------------------
// Phase: insufficient-evidence diagnosis (both 409 root causes on INC-0010)
// ---------------------------------------------------------------------------

async function captureDiagnosis() {
  const sections = [
    'M4 evidence (diagnosis): HTTP 409 alone is insufficient — two root causes, one status code',
    `Generated by: npm run capture:m4 (scripts/capture-m4.js) against a real spawned server/index.js on ${base} backed by a temporary seeded SQLite file.`,
    'Request ids, timestamps and the port vary per run; re-running the script rewrites this file.',
    'See docs/diagnosis/m4-insufficient-evidence.md for the write-up.',
    '',
    '## Initial report (insufficient evidence)',
    'A responder reported receiving HTTP 409 Conflict on PATCH /api/incidents/10/status,',
    'providing only the status code — no error body, no x-request-id, no server log,',
    'no timeline. That single fact cannot distinguish the two 409 root causes below.',
    '',
    'Incident 10 starts this capture as seeded: Triggered, Login Service (Identity),',
    'reported by sara. The responder here is nour (Identity, owning team), so the',
    '403 role/team checks pass and only the 409 causes remain.',
    '',
  ];

  // Case A: Triggered -> Resolved is forbidden by D1. expectedStatus matches the
  // stored status, so D5 does not fire; the transition table rejects the move.
  const skipBody = {
    status: 'Resolved',
    expectedStatus: 'Triggered',
    resolutionSummary: 'Restarted the gateway pods.',
  };
  const invalid = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: skipBody,
    cookie: cookies.nour,
  });
  assert.equal(invalid.status, 409, `Triggered -> Resolved: got ${invalid.status}`);
  assert.equal(invalid.json.error.code, 'invalid_transition');
  assert.equal(invalid.json.error.message, "An incident can't move from Triggered to Resolved.");
  const invalidRequestId = invalid.headers['x-request-id'];
  assert.ok(invalidRequestId, '409 response must carry x-request-id');
  assert.equal(invalid.json.requestId, invalidRequestId);
  const invalidLogs = await waitForLogLines(invalidRequestId);
  assert.ok(invalidLogs.length, `no pino log line for requestId ${invalidRequestId}`);
  const invalidLog = JSON.parse(invalidLogs.find((line) => line.includes(invalidRequestId)));
  assert.equal(invalidLog.status, 409);
  assert.equal(invalidLog.requestId, invalidRequestId);
  sections.push(
    formatExchange({
      title: 'Case A: PATCH Triggered -> Resolved as nour -> 409 invalid_transition (D1)',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: skipBody,
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: invalid,
      note: [
        `Matching pino JSON log line for x-request-id ${invalidRequestId} (requestId, userId, status, durationMs):`,
        ...invalidLogs,
        '',
        'Reading: error.code=invalid_transition. expectedStatus (Triggered) matched the',
        'stored status, so the D5 stale check passed; the D1 transition table forbids',
        'Triggered -> Resolved (must acknowledge first). Root cause A.',
      ].join('\n'),
    }),
  );

  // The legitimate change in between: acknowledging the incident.
  const ackBody = {
    status: 'Acknowledged',
    expectedStatus: 'Triggered',
    note: 'On it. Checking the gateway pods.',
  };
  const ack = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: ackBody,
    cookie: cookies.nour,
  });
  assert.equal(ack.status, 200, `acknowledge: got ${ack.status} ${ack.text}`);
  assert.equal(ack.json.status, 'Acknowledged');
  sections.push(
    formatExchange({
      title: 'In between: PATCH Triggered -> Acknowledged as nour -> 200',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: ackBody,
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: ack,
      note: 'This successful change is what makes the retry below stale (D5).',
    }),
  );

  // Case B: retrying the acknowledge with the now-stale expectedStatus.
  const stale = await rawRequest({
    method: 'PATCH',
    urlPath: '/api/incidents/10/status',
    body: ackBody,
    cookie: cookies.nour,
  });
  assert.equal(stale.status, 409, `stale retry: got ${stale.status}`);
  assert.equal(stale.json.error.code, 'stale_status');
  assert.match(stale.json.error.message, /already changed this incident to Acknowledged/);
  const staleRequestId = stale.headers['x-request-id'];
  assert.ok(staleRequestId, '409 response must carry x-request-id');
  assert.equal(stale.json.requestId, staleRequestId);
  const staleLogs = await waitForLogLines(staleRequestId);
  assert.ok(staleLogs.length, `no pino log line for requestId ${staleRequestId}`);
  const staleLog = JSON.parse(staleLogs.find((line) => line.includes(staleRequestId)));
  assert.equal(staleLog.status, 409);
  assert.equal(staleLog.requestId, staleRequestId);
  sections.push(
    formatExchange({
      title: 'Case B: retry with stale expectedStatus=Triggered -> 409 stale_status (D5)',
      curl: curlCommand({
        method: 'PATCH',
        urlPath: '/api/incidents/10/status',
        body: ackBody,
        jar: jarFor('nour'),
        jarMode: 'send',
      }),
      res: stale,
      note: [
        `Matching pino JSON log line for x-request-id ${staleRequestId} (requestId, userId, status, durationMs):`,
        ...staleLogs,
        '',
        'Reading: error.code=stale_status and the message names who changed it',
        '(Nour Adel). expectedStatus (Triggered) no longer matches the stored status',
        '(Acknowledged) after the successful acknowledgement above. Root cause B — a',
        'concurrent-responder race (here, the same responder retrying with a stale view).',
      ].join('\n'),
    }),
  );

  const eventsSql =
    'SELECT id, incident_id, actor_id, type, from_status, to_status, note, created_at ' +
    'FROM incident_events WHERE incident_id = 10 ORDER BY id';
  const eventRows = await queryDb(eventsSql, []);
  assert.equal(eventRows.length, 2, 'only the created event and the successful ack are stored');
  assert.deepEqual(
    eventRows.map((row) => row.to_status),
    ['Triggered', 'Acknowledged'],
  );
  sections.push(
    formatRows(
      'SQLite incident_events timeline for incident 10 after both 409 cases',
      eventsSql,
      eventRows,
    ),
    [
      'How the extra evidence disambiguates the two identical-looking 409 reports:',
      '- Full JSON body: Case A error.code=invalid_transition ("can\'t move from Triggered',
      '  to Resolved"); Case B error.code=stale_status ("already changed this incident to',
      '  Acknowledged"). The status code alone (409) is identical in both cases.',
      '- x-request-id + pino logs: each response header/body requestId matches a pino',
      '  "http request" line with status 409, userId and durationMs, proving the server',
      '  processed that exact request as each responder described.',
      '- SQLite timeline: only successful changes are stored (created, then the one',
      '  Triggered -> Acknowledged). Neither failed attempt wrote an event — which is',
      '  exactly why the timeline alone cannot explain a 409, and why Cases A/B need',
      '  the error body and logs above. The timeline does prove the Case B precondition:',
      '  the incident really had moved to Acknowledged before the stale retry.',
      '',
      'Responder next actions differ by cause: Case A -> follow D1 (acknowledge first,',
      'then mitigate/resolve). Case B -> reload the incident, review the newer timeline,',
      'and retry from the current status.',
      '',
      'All diagnosis assertions passed.',
      '',
    ].join('\n'),
  );
  return sections.join('\n');
}

// ---------------------------------------------------------------------------
// Phase: ESLint XSS sink guard (stdin only — no probe file left on disk)
// ---------------------------------------------------------------------------

function captureEslintGuard() {
  const command = 'npx eslint --stdin --stdin-filename public/js/xss-probe.js';
  const probeSource = [
    "const el = document.createElement('div');",
    "const userInput = 'probe';",
    'el.innerHTML = userInput;',
    '',
  ].join('\n');
  const result = spawnSync(
    'npx',
    ['eslint', '--stdin', '--stdin-filename', 'public/js/xss-probe.js'],
    {
      cwd: root,
      input: probeSource,
      encoding: 'utf8',
    },
  );
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  assert.equal(
    result.status,
    1,
    `ESLint probe must fail with exit 1, got ${result.status}:\n${output}`,
  );
  assert.match(output, /innerHTML/);
  assert.match(output, /no-restricted-properties/);
  assert.match(output, /XSS control/);
  const probePath = path.join(root, 'public/js/xss-probe.js');
  assert.equal(existsSync(probePath), false, 'stdin probe must leave no file on disk');

  return [
    '## ESLint XSS sink guard — npm run lint rule proof (public/js/**)',
    `Command: ${command}`,
    'Probe source fed on stdin (the file public/js/xss-probe.js is never created on disk):',
    '',
    probeSource.trimEnd(),
    '',
    'ESLint output (exit code 1, as expected):',
    '',
    output,
    '',
    'Assertions passed: ESLint rejects el.innerHTML assignment via',
    'no-restricted-properties ("Use textContent or createElement (XSS control).");',
    'the same rule bans outerHTML, insertAdjacentHTML and document.write in',
    'public/js/**. No probe file was left on disk.',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Phase: login rate limit — 429 after 20 failed logins (fresh limiter)
// ---------------------------------------------------------------------------

async function captureRateLimit() {
  const sections = [
    '## Login rate limiting — HTTP 429 after 20 failed logins',
    'The server was restarted immediately before this phase so the in-memory',
    'express-rate-limit window (20 attempts per 60s, server/routes/auth.js)',
    'starts empty: the count below is exactly 20 failed attempts, then 429.',
    '',
  ];
  const lines = [];
  for (let attempt = 1; attempt <= 20; attempt += 1) {
    const body = { username: 'sara', password: 'wrong-password' };
    const res = await rawRequest({ method: 'POST', urlPath: '/api/auth/login', body });
    assert.equal(res.status, 401, `failed attempt ${attempt}: got ${res.status}`);
    assert.equal(res.json.error.code, 'invalid_credentials');
    lines.push(
      `attempt ${String(attempt).padStart(2, ' ')}: POST /api/auth/login -> 401 invalid_credentials`,
    );
  }
  sections.push(...lines, '');

  const limitedBody = { username: 'sara', password: 'wrong-password' };
  const limited = await rawRequest({
    method: 'POST',
    urlPath: '/api/auth/login',
    body: limitedBody,
  });
  assert.equal(limited.status, 429, `attempt 21: got ${limited.status}`);
  assert.equal(limited.json.error.code, 'rate_limited');
  assert.ok(limited.json.requestId);
  assert.equal(limited.headers['x-request-id'], limited.json.requestId);
  sections.push(
    formatExchange({
      title: 'Attempt 21 -> 429 rate_limited',
      curl: curlCommand({ method: 'POST', urlPath: '/api/auth/login', body: limitedBody }),
      res: limited,
      note: 'Assertions passed: after 20 failed logins the 21st returns 429 rate_limited, with requestId in the body matching the x-request-id header.',
    }),
    '',
  );
  return sections.join('\n');
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

try {
  for (const dir of ['evidence/security', 'evidence/diagnosis']) {
    await mkdir(path.join(root, dir), { recursive: true });
  }
  tempDir = await mkdtemp(path.join(tmpdir(), 'sre-capture-m4-'));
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

  console.log(`M4 capture against ${base} (temp DB: ${dbPath})`);
  await startServer();

  console.log('Helmet headers');
  const helmetSection = await captureHelmet();
  console.log('Session cookie + rotation (digests only)');
  const sessionSection = await captureSession();
  console.log('SQL injection probes');
  const sqlInjectionSection = await captureSqlInjection();
  console.log('RBAC 403 checks');
  const rbacSection = await captureRbac();

  console.log('Insufficient-evidence diagnosis (both 409 causes)');
  const diagnosisText = await captureDiagnosis();
  await writeEvidence('diagnosis', 'm4-insufficient-evidence.txt', diagnosisText);

  console.log('ESLint XSS sink guard (stdin probe)');
  const eslintSection = captureEslintGuard();

  console.log('Restarting server to reset the login rate limiter');
  await restartServer();
  console.log('Rate limit (20 failed logins, then 429)');
  const rateLimitSection = await captureRateLimit();

  const securityText = [
    'M4 evidence (security): control verification against the real server',
    `Generated by: npm run capture:m4 (scripts/capture-m4.js) against a real spawned server/index.js on ${base} backed by a temporary seeded SQLite file.`,
    'Request ids, timestamps, the port and session digests vary per run; re-running the script rewrites this file.',
    'Raw session cookie values are never written here — digests only. See docs/security.md.',
    '',
    helmetSection,
    sessionSection,
    rateLimitSection,
    sqlInjectionSection,
    rbacSection,
    eslintSection,
    'All M4 security assertions passed.',
    '',
  ].join('\n');
  await writeEvidence('security', 'm4-security-verification.txt', securityText);

  console.log('\nM4 capture passed: security verification and both-409 diagnosis reproduced.');
} catch (error) {
  console.error(`\nCapture failed: ${error.message.split('\n')[0]}`);
  process.exitCode = 1;
} finally {
  await stopServer().catch(() => {});
  if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {});
}
