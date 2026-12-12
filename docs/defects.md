# Defect register and next actions

Every defect found from M2 to the M5 release, how it was found, and how it was closed. None are open at `v1.0.0`; the remaining limitations are listed at the end. Severity is the impact on the milestone journeys and operability, not a CVSS score.

| ID   | Severity | Category            | Summary                                                                                          | Status |
| ---- | -------- | ------------------- | ------------------------------------------------------------------------------------------------ | ------ |
| M2-1 | High     | Correctness (fixed) | Service `<select>` lists rendered empty; J2 blocked                                              | Closed |
| M4-1 | Low      | Accessibility       | Incident page does not move focus to the `<h1>` on initial load                                  | Closed |
| M4-2 | Low      | Operability         | Expired sessions are only pruned lazily; no periodic cleanup                                     | Closed |
| M4-3 | Low      | Security hardening  | Session cookie is not `Secure` (local HTTP); HTTPS deployment needs proxy + secure-cookie config | Closed |
| M4-4 | Low      | API contract        | JSON bodies over the 64kb limit return 500 instead of 413                                        | Closed |
| M4-5 | Low      | API contract        | Non-UTF-8 request bodies return 500 instead of 415                                               | Closed |
| M4-6 | Medium   | Operability         | The 500 error log line has no `requestId`, so a user's reference id can't find the stack trace   | Closed |
| M5-1 | Medium   | UX / performance    | Content jumped when data arrived (CLS up to 0.69); Lighthouse performance 77–85 on desktop       | Closed |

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

### M4-1, M4-2, M4-3: closed in M5

- **M4-1, focus on the incident page.** `public/js/events/incident.js` now focuses the `<h1>` after the first successful load, but only if focus is still on `<body>`, so it never pulls focus from someone who has already tabbed into the navigation. Reloads after a 409 don't move focus. Test: the J1 e2e test asserts the heading is focused (it fails on the old code).
- **M4-2, expired sessions.** `createApp()` exposes its store as `app.locals.sessionStore`, and `server/index.js` calls `pruneExpired()` every hour (timer `unref()`'d, cleared on shutdown, errors logged). The lazy delete in `get()` stays as a backstop. Test: `tests/api/security.test.js` › _the app exposes its session store so expired rows can be pruned_.
- **M4-3, Secure cookie.** `COOKIE_SECURE=true` in `.env` turns on the `Secure` flag and makes Express trust the proxy's `X-Forwarded-Proto`. It stays `false` for local HTTP. Test: `tests/api/security.test.js` › _cookie is Secure only when secureCookie is on, behind an HTTPS proxy_.

### M5-1: content jumped when data arrived (Medium / UX and performance)

- **Found:** by Lighthouse during M5. Desktop performance was 77–85 although load times were fast (LCP 0.4–0.5 s, no blocking time). The cause was cumulative layout shift: 0.69 on Services, 0.50 on an incident and 0.30 on Incidents, where under 0.1 counts as good.
- **Cause:** the PerformanceObserver trace showed three sources. The stats row was an empty `<ul>` filled after the API call, pushing the page down 81 px. The empty "Response times" panel was visible and then pushed down by the service cards. The footer jumped when content arrived.
- **Fix:** the stat cards ship in the HTML with their labels and a "–" value, the response-times panel stays hidden until data arrives, and `.page` is at least one screen tall so the footer starts below the fold.
- **Evidence:** before and after shift traces in [`evidence/diagnosis/m5-layout-shift.txt`](../evidence/diagnosis/m5-layout-shift.txt). CLS is now 0.000–0.001 on every page, and Lighthouse performance is 98–100 ([`evidence/lighthouse/`](../evidence/lighthouse/)).

## Known limitations (not defects)

- **No pagination.** `GET /api/incidents` returns every match. That's fine for a team-sized data set but would need paging for thousands of incidents.
- **Single process.** Sessions and data live in one SQLite file, so the app runs as one Node process. That fits the course's local-run requirement, not horizontal scaling.
- **Lighthouse "errors in console" on the sign-in page.** The page asks `GET /api/auth/me` whether you're already signed in; a 401 is the expected answer, and Chrome logs it. Best practices scores 96 there and 100 everywhere else.
- **Chrome and Firefox are tested.** Safari (WebKit) is not part of the e2e suite.
