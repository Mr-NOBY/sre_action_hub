# Demo script (about 12 minutes)

The submitted version is the tag **`v1.0.0`**. Each of us walks one journey through every layer, browser to SQLite and back, as the course requires. Ahmed Essam presents J1 and J2, Ahmed Mohammed presents J3 and the security checks.

## Before the session

```bash
git checkout v1.0.0 && npm ci
cp .env.example .env          # SESSION_SECRET = a long random string, SEED_PASSWORD=demo
npm run db:reset && npm start # http://localhost:3000
```

Open three things side by side: Chrome with DevTools (Network tab, "Preserve log"), a terminal tailing the server log, and a second terminal in the repo for `curl` and SQLite queries. Sign out everywhere before starting.

Fallback if anything fails live: the same states are in `evidence/ui/m5-*`, the HTTP exchanges in `evidence/http/`, and `npm run test:e2e` replays all three journeys.

## 1. The problem (Ahmed Essam, 1 min)

Incidents in small teams get lost in chat threads: duplicate reports, nobody sure who's on it, no timeline afterwards. SRE Alert Hub gives one place to report, respond and measure (MTTA/MTTR).

## 2. J1: is it already known? (Ahmed Essam, 2 min)

1. Open `http://localhost:3000`. It redirects to sign-in with `?next=index.html`. Sign in as **sara / demo** using only the keyboard (Tab, Enter).
2. Type "timeout", choose Service = Payments API, Status = open.
   - **Point out:** the list, count and stats update as you type; the URL becomes `?q=timeout&service=payments-api&status=open`, so the view can be shared and Back works.
   - **Network:** `GET /api/incidents?q=timeout&service=payments-api&status=open` → 200 JSON.
3. Type "zzz" to show the empty state, then press Back twice to show the filters restored from the URL.
4. Open INC-0009: timeline, details, and focus lands on the heading.
5. **Layers:** `events/incidents.js` → `state.js` → `derive.js` (counts, time open) → `render/incidents.js` → `api.js` → `routes/incidents.js` (validated filters, parameterised SQL).

## 3. J2: report an incident (Ahmed Essam, 3 min)

1. Report → submit empty. The error summary takes focus and every field shows its error.
2. Pick Payments API. The **duplicate hint** lists INC-0009, the feature that targets the duplicate-report problem.
3. Pick SEV1, title "Refunds fail with 500 errors", impact "Refunds fail for all customers." (31 characters) → the SEV1 rule asks for 50. The counter shows "at least 50 needed".
4. Fix the impact and submit → "INC-0011 reported".
   - **Network:** `POST /api/incidents` → **201** with a `Location` header.
5. Services page: Payments API now shows **Major outage**, derived from its open SEV1.
6. **Bypass the browser** in the terminal:
   ```bash
   curl -s -X POST localhost:3000/api/incidents -H 'content-type: application/json' -d '{}'   # 401, no session
   ```
   Then send a tampered `"status":"Resolved"` with a valid cookie. Use the request in `evidence/validation/m3-invalid-inputs.txt`. The new incident is still Triggered.
7. **Persistence:** stop the server (Ctrl-C), `npm start` again, reload INC-0011. It's still there, and you're still signed in.
8. **The M2 defect story (30 s):** `replaceChildren` doesn't flatten arrays, so the service lists rendered empty. It's now fixed and guarded by an ESLint rule and an e2e check (`docs/diagnosis/m2-defect.md`).

## 4. J3: respond as the owning team (Ahmed Mohammed, 3 min)

1. Sign out and sign in as **omar / demo** (Payments responder). Open INC-0011.
2. **Acknowledge.** The badge and timeline update without a reload; Network shows `PATCH /api/incidents/11/status` → 200.
3. Choose Resolved and submit with no summary → field error (the server returns 400 if the browser check is bypassed).
4. **Mitigate** with a note, then **Resolve** with a summary. The timeline now has 4 entries, and the server set every timestamp.
5. Services: Payments API is back to **Partial outage** (INC-0009 is still open) and its MTTA/MTTR changed.
6. **Access rules** in the terminal (requests in `evidence/http/m3-j3-patch-workflow.txt`):
   - as sara → 403 "Only responders…"
   - as omar on INC-0010 (Identity) → 403 "Only responders on the Identity team…"
   - no cookie → 401
   - Triggered → Resolved → 409 `invalid_transition`
7. **Concurrent update:** open INC-0010 as nour in two tabs and acknowledge in tab 1. Acknowledging in tab 2 → 409 "Nour Adel already changed this incident to Acknowledged" (D5).
8. **Database:**
   ```bash
   node -e "const D=require('better-sqlite3');const db=new D('data/sre-alert-hub.db');console.table(db.prepare('SELECT id,incident_id,actor_id,from_status,to_status,created_at FROM incident_events ORDER BY id DESC LIMIT 5').all())"
   ```

## 5. Quality, security and diagnosis (Ahmed Mohammed, 2 min)

- `npm test`: 154 unit and API tests, including all 16 status transitions and hand-calculated MTTA/MTTR.
- CI on GitHub runs lint, the unit/API tests and the Playwright journeys in Chrome and Firefox on every pull request.
- Security: show the matrix in `docs/security.md` (bcrypt, session regeneration, HttpOnly/SameSite cookie, rate limit → 429, prepared statements, CSP, server-side RBAC).
- Insufficient evidence: "I got a 409" fits two causes. The `error.code`, the request id in the log and the timeline tell them apart (`docs/diagnosis/m4-insufficient-evidence.md`).
- The server log line for one request, found by the "Reference" id shown in the UI.

## 6. Close (Ahmed Essam, 30 s)

Lighthouse accessibility 100 on every page and 0 axe violations. Layout shift fixed in M5 (performance 77 → 100 on desktop). Tag `v1.0.0`, commit hash recorded in the report. Questions.
