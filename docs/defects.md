# Defect register and next actions

Defects found up to M4, with the work queued for M5. Severity is the impact on the milestone journeys and operability, not a CVSS score.

| ID   | Severity | Category            | Summary                                                                                          | Status    |
| ---- | -------- | ------------------- | ------------------------------------------------------------------------------------------------ | --------- |
| M2-1 | High     | Correctness (fixed) | Service `<select>` lists rendered empty; J2 blocked                                              | Closed    |
| M4-1 | Low      | Accessibility       | Incident page does not move focus to the `<h1>` on initial load                                  | Open — M5 |
| M4-2 | Low      | Operability         | Expired sessions are only pruned lazily; no periodic cleanup                                     | Open — M5 |
| M4-3 | Low      | Security hardening  | Session cookie is not `Secure` (local HTTP); HTTPS deployment needs proxy + secure-cookie config | Open — M5 |
| M4-4 | Low      | API contract        | JSON bodies over the 64kb limit return 500 instead of 413                                        | Closed    |
| M4-5 | Low      | API contract        | Non-UTF-8 request bodies return 500 instead of 415                                               | Closed    |
| M4-6 | Medium   | Operability         | The 500 error log line has no `requestId`, so a user's reference id can't find the stack trace   | Closed    |

## Closed

### M2-1: service lists are empty, so no incident can be reported (High — fixed in M2)

`Element.replaceChildren()` does not flatten array arguments, so both service selects collapsed to a single `"[object HTMLOptGroupElement],…"` text node and rendered empty. Fixed by routing every DOM replacement through `setChildren()` (which flattens like `h()`), banning raw `replaceChildren` in `public/js/**` via ESLint, removing the hard-coded fallback `<option>`s, and adding Playwright regression assertions (3 optgroups / 9 options in both selects). Full diagnosis: [diagnosis/m2-defect.md](diagnosis/m2-defect.md). Regression coverage now lives in `tests/e2e/journeys.spec.js`.

### M4-4 and M4-5: client body errors were reported as 500 (Low / API contract — fixed after M4)

- **Found:** M4-4 by the M4 security pass; M4-5 during the M4 verification review, by sending `Content-Type: application/json; charset=latin9`.
- **Cause:** `express.json()` rejects bad bodies with errors that already carry a 4xx status (`entity.too.large` 413, `charset.unsupported` / `encoding.unsupported` 415, `request.aborted` 400). The JSON error middleware in `server/app.js` handled only `entity.parse.failed`, so the rest reached the generic handler and became `500 internal_error`. For an SRE tool this matters: a client mistake was counted as a server failure.
- **Fix:** a `BODY_ERRORS` table in `server/app.js` maps each body-parser error type to its status and a stable `code` in the standard envelope. The error table in [api.md](api.md) now lists 413 and 415.
- **Evidence:** `tests/api/api.test.js` › _413 payload_too_large…_ and _415 unsupported_media_type…_. Both fail on the code before the fix and pass after it.

### M4-6: a 500's reference id did not lead to its stack trace (Medium / Operability — fixed after M4)

- **Found:** during the M4 verification review. A deliberately triggered 500 wrote two log lines: the access line (with `requestId`, `status: 500`) and the error line with the stack trace, which had only `msg: "unhandled error"`.
- **Effect:** the UI shows the user `Reference: <requestId>`. Searching the logs for it found the access line, which confirms a 500 but not its cause. Matching the stack trace needed timestamps, which is ambiguous when several requests fail at once. This contradicted the claim in [security.md](security.md) and the correlation method of [the M4 diagnosis](diagnosis/m4-insufficient-evidence.md).
- **Fix:** the final error handler in `server/app.js` logs `{ err, requestId }`.
- **Evidence:** `tests/api/api.test.js` › _a 500 error log line carries the same requestId the client sees_ forces a 500 (database closed after sign-in) and checks that the error line's `requestId` equals the response's, and that it holds the stack.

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
