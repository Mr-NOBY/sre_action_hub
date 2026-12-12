# Defect register and next actions

Defects found up to M4, with the work queued for M5. Severity is the impact on the milestone journeys and operability, not a CVSS score.

| ID   | Severity | Category            | Summary                                                                                          | Status    |
| ---- | -------- | ------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| M2-1 | High     | Correctness (fixed) | Service `<select>` lists rendered empty; J2 blocked                                              | Closed    |
| M4-1 | Low      | Accessibility       | Incident page does not move focus to the `<h1>` on initial load                                  | Open — M5 |
| M4-2 | Low      | Operability         | Expired sessions are only pruned lazily; no periodic cleanup                                     | Open — M5 |
| M4-3 | Low      | Security hardening  | Session cookie is not `Secure` (local HTTP); HTTPS deployment needs proxy + secure-cookie config | Open — M5 |
| M4-4 | Low      | API contract        | JSON bodies over the 64kb limit return 500 instead of 413                                        | Open — M5 |

## Closed

### M2-1: service lists are empty, so no incident can be reported (High — fixed in M2)

`Element.replaceChildren()` does not flatten array arguments, so both service selects collapsed to a single `"[object HTMLOptGroupElement],…"` text node and rendered empty. Fixed by routing every DOM replacement through `setChildren()` (which flattens like `h()`), banning raw `replaceChildren` in `public/js/**` via ESLint, removing the hard-coded fallback `<option>`s, and adding Playwright regression assertions (3 optgroups / 9 options in both selects). Full diagnosis: [diagnosis/m2-defect.md](diagnosis/m2-defect.md). Regression coverage now lives in `tests/e2e/journeys.spec.js`.

## Open — planned for M5

### M4-1: incident detail page does not move focus to the heading on initial load (Low / Accessibility)

- **Where:** `public/js/events/incident.js` — `submitStatus()` focuses `[data-focus-target="incident"]` (the `<h1>`) after a successful status update, but `load()` never moves focus there after the initial render.
- **Effect:** Keyboard and screen-reader users land at the top of the detail page with focus on `<body>`; this differs from [state-plan.md §8](state-plan.md) rendering rule 3 ("Focus is moved deliberately: … to the `<h1>` after the incident page loads").
- **Next action (M5):** Move focus to `<h1 data-focus-target="incident">` when the initial `load()` succeeds (without stealing focus on background reloads such as the 409 path), and add a Playwright assertion that `document.activeElement` is the heading after opening an incident.

### M4-2: expired sessions are pruned only lazily, with no periodic cleanup (Low / Operability)

- **Where:** `SqliteSessionStore.pruneExpired()` in `server/db/session-store.js` has no caller; expiry is handled lazily — `get()` deletes an expired row only when that sid is next presented. Nothing in `server/index.js` schedules cleanup.
- **Effect:** Abandoned session rows accumulate in the `sessions` table until their sid is seen again; growth is slow (one row per sign-in) but unbounded on a long-lived deployment.
- **Next action (M5):** Call `pruneExpired()` on a periodic timer in `server/index.js` (e.g. hourly, `timer.unref()`, cleared on shutdown) and keep the lazy per-sid deletion as a backstop.

### M4-3: session cookie is not `Secure` for local HTTP (Low / Security hardening)

- **Where:** `server/index.js` passes `secureCookie: false` to `createApp()` ("local HTTP server"); the cookie is still `HttpOnly` + `SameSite=Lax` (`server/app.js`).
- **Effect:** Correct for the local HTTP setup, but an HTTPS deployment behind a proxy would send the session cookie over plain HTTP if the flag were left off.
- **Next action (M5):** For HTTPS deployments, configure `trust proxy` and `secureCookie: true` (ideally via environment, e.g. `COOKIE_SECURE=true`) so the cookie is only sent over HTTPS, keeping `false` as the local-development default. Document the setting in [security.md](security.md).

### M4-4: over-limit JSON bodies fall through to 500 instead of 413 (Low / API contract)

- **Where:** `server/app.js` — `express.json({ limit: '64kb' })`; the JSON error handler maps only parse failures (`entity.parse.failed`) to 400, so `entity.too.large` errors fall through to the generic 500 `internal_error` handler (verified: a >64kb body returns 500 today).
- **Effect:** Clients sending an over-limit body get a misleading 500 ("Something went wrong on our side") instead of a client-error status; the contract in [api.md](api.md) has no 413 case.
- **Next action (M5):** Handle `entity.too.large` in the JSON error middleware and return **413 Payload Too Large** in the standard error envelope (with `requestId`), add an API test pinning it, and add the row to the error-code table in `docs/api.md`.
