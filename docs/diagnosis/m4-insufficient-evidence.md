# Insufficient evidence: an HTTP 409 alone does not identify the cause

|              |                                                                                                                                                                                                    |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Reported** | A responder reports receiving **HTTP 409 Conflict** on `PATCH /api/incidents/10/status`, with no further detail                                                                                    |
| **Endpoint** | `PATCH /api/incidents/:id/status` ([API contract](../api.md), decisions [D1](../decisions.md#d1-incident-statuses-and-allowed-transitions) and [D5](../decisions.md#d5-concurrent-status-changes)) |
| **Status**   | Reproduced and explained — no code defect; this was an evidence gap. Both 409 causes are captured by `npm run capture:m4`                                                                          |

## 1. Initial symptom

A responder reports: _"I got HTTP 409 Conflict when I tried to update incident 10."_

That report contains a single fact — the status code — and nothing else:

- no response body (`error.code`, `error.message`, `requestId`),
- no `x-request-id` header value,
- no server log line,
- no incident timeline or record of what was attempted (which status, which `expectedStatus`).

As stated, the report is **insufficient evidence**: it is consistent with two different root causes that require opposite next actions, so nobody can act on it confidently.

## 2. Why the initial evidence is insufficient

`PATCH /api/incidents/:id/status` returns **409 Conflict for two distinct root causes**:

| Cause | Code                 | Meaning                                                                                                                                                                                                       | Responder's next action                                                        |
| ----- | -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| **A** | `invalid_transition` | The requested move is forbidden by the D1 transition table — e.g. `Triggered -> Resolved` skips the required acknowledgement. (`expectedStatus`, if sent, matched the stored status, so the D5 check passed.) | Follow D1: acknowledge first, then mitigate/resolve.                           |
| **B** | `stale_status`       | The client-supplied `expectedStatus` no longer matches the stored status because someone else already changed the incident (D5 optimistic concurrency). The message names that responder.                     | Reload the incident, review the newer timeline, retry from the current status. |

Both responses have HTTP status **409** in the `x-request-id`-bearing standard error envelope. Reaching 409 already proves the earlier checks passed (signed in, responder role, owning team, body valid — see the check order in [api.md](../api.md)), but it does not say _which_ 409 fired. Guessing wrong wastes the on-call responder's time: re-trying a stale form without reloading just conflicts again, and "acknowledge first" is meaningless when the incident was already acknowledged by a colleague.

## 3. Evidence needed to disambiguate

1. **The full JSON error payload** — `error.code` (`invalid_transition` vs `stale_status`), `error.message`, and `requestId`. The `code` alone separates cause A from cause B; the message for case B names who changed the incident. The UI already surfaces both: error callouts show the server message plus `Reference: <requestId>` (`public/js/render/dom.js`).
2. **The `x-request-id` correlated to structured pino server logs** — every response carries `x-request-id`, and `server/middleware/request-id.js` logs one `http request` JSON line per request with the same `requestId`, plus `method`, `path`, `status`, `durationMs` and `userId`. This proves the server processed that exact attempt, as which user, with a 409 outcome.
3. **The SQLite `incident_events` timeline for incident 10** — the stored successes (`created`, then each `status_change` with actor, from/to status and timestamp). This proves whether a concurrent change really happened before the failed attempt (the precondition for cause B) and who made it. Note that _failed_ attempts write no events, so the timeline alone can never explain a 409 — items 1 and 2 are essential.

## 4. Reproduction and verification

```bash
npm run capture:m4   # spawns the real server/index.js against a temp seeded DB
```

`scripts/capture-m4.js` reproduces both scenarios back to back on INC-0010 (seeded `Triggered`, Login Service, owned by the Identity team; responder `nour`):

- **Case A:** `PATCH` with `{ status: 'Resolved', expectedStatus: 'Triggered', resolutionSummary: '…' }` → `409 invalid_transition` — _"An incident can't move from Triggered to Resolved."_ The summary is supplied so validation passes; `expectedStatus` matches, so D1 is the deciding check.
- A legitimate acknowledgement (`Triggered -> Acknowledged`) succeeds in between.
- **Case B:** retrying the acknowledgement with the now-stale `expectedStatus: 'Triggered'` → `409 stale_status` — _"Nour Adel already changed this incident to Acknowledged. Review it and try again."_

Full material: [`evidence/diagnosis/m4-insufficient-evidence.txt`](../../evidence/diagnosis/m4-insufficient-evidence.txt) — both complete HTTP exchanges (status line, `x-request-id`, JSON body), the matching pino JSON log line for each `requestId`, and the final `incident_events` rows for incident 10 (`created`, then the single successful `Triggered -> Acknowledged`; neither failed attempt wrote an event). The script exits non-zero if any reproduced fact differs.

## 5. How the extra evidence resolves the report

| Evidence                          | Case A (`invalid_transition`)                                                       | Case B (`stale_status`)                                                                  |
| --------------------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- |
| Status code alone                 | 409                                                                                 | 409 — identical, hence insufficient                                                      |
| `error.code` / `error.message`    | `invalid_transition` / "can't move from Triggered to Resolved"                      | `stale_status` / "Nour Adel already changed this incident to Acknowledged"               |
| `expectedStatus` vs stored status | Matched (`Triggered`) — D5 passed                                                   | Stale (`Triggered` sent, `Acknowledged` stored) — D5 fired                               |
| pino log via `x-request-id`       | `status: 409`, `userId: 5`, `path: /api/incidents/10/status` for that exact request | Same shape, for the retry's distinct `requestId`                                         |
| `incident_events` timeline        | No new row for the failed jump; incident still `Triggered`                          | One `status_change` row (`Triggered -> Acknowledged`, actor Nour) explains the staleness |
| Conclusion / next action          | Illegal move (D1) — acknowledge first                                               | Concurrent change (D5) — reload, review, retry from current status                       |

## 6. Lesson: what a complete incident report contains

When something goes wrong with a status update, quote all of: the incident number, the `Reference:` request id and message shown in the UI (or the raw `error.code` + `requestId` from an API call), and what you tried to change it to. With those three items plus the server logs and timeline, a 409 is fully diagnosable; with the status code alone, Cases A and B are indistinguishable. No server change was needed — D1/D5 already return distinct codes and the D5 message already names the responder who won the race.
