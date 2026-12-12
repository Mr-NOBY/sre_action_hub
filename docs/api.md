# API contract

This is the complete REST contract for the SRE Alert Hub server (M3). It keeps the contract of the M2 in-browser mock (deleted in M3; see tag `m2`), is pinned by `tests/api/api.test.js`, and follows the rules in `public/js/rules.js`, and decisions D1–D6 in [decisions.md](decisions.md). The M3 Express server implements exactly this contract against the SQLite database seeded by `server/db/seed.js`.

## Base rules

- **JSON bodies.** Successful responses and error responses are JSON, except `204` responses, which have no body. Requests that carry a body (`POST`, `PATCH`) send JSON.
- **Session cookie auth.** Sign-in sets a session cookie; every endpoint except `POST /api/auth/login`, `POST /api/auth/logout` and `GET /healthz` requires a valid session. Without one, the response is `401` with code `unauthenticated`. Client-side hiding of buttons is not the control: the server checks role and team on every request (D6).
- **Request ids.** Every response — success or error, including `/healthz` and `204`s — carries an `x-request-id` response header. On error responses the same id is repeated as `requestId` in the body, so a client-visible error can be matched to a server log line.
- **Error shape.** Every error response body is:

  ```json
  {
    "error": {
      "code": "validation_failed",
      "message": "Some fields need fixing.",
      "fields": { "title": "Enter a title." }
    },
    "requestId": "9b1d3f2a-0000-4000-8000-000000000000"
  }
  ```

  `fields` is present only on validation errors; it maps each invalid field name to a human-readable message. Success bodies do not contain a `requestId`.

- **Timestamps.** Timestamps are ISO-8601 UTC strings ending in `Z` (D2). The server owns `createdAt`, `updatedAt`, `acknowledgedAt`, `mitigatedAt` and `resolvedAt`: values sent by the client for these (or for `id`, `status` on create, or `reporterId`) are ignored.
- **Unknown routes** return `404` with code `not_found` and message `No such endpoint.`. Unexpected server failures return `500` with code `internal_error` and message `Something went wrong on our side.`.

### Error codes

| HTTP | `code`                   | Where                                                                                                |
| ---- | ------------------------ | ---------------------------------------------------------------------------------------------------- |
| 400  | `validation_failed`      | Login with a missing username/password; invalid incident report or status-change body (see `fields`) |
| 400  | `invalid_query`          | Invalid `GET /api/incidents` filter/sort parameters (see `fields`)                                   |
| 401  | `unauthenticated`        | No valid session cookie on a protected endpoint                                                      |
| 401  | `invalid_credentials`    | Login with an unknown username or wrong password                                                     |
| 403  | `forbidden`              | The signed-in user may not do this (not the reporter; not a responder; responder on another team)    |
| 404  | `not_found`              | Unknown incident id, a non-integer incident id, or an unknown route                                  |
| 409  | `not_editable`           | Reporter edit/withdraw after the incident has left `Triggered`                                       |
| 409  | `stale_status`           | `expectedStatus` no longer matches the stored status (D5)                                            |
| 409  | `invalid_transition`     | The requested status change is not an allowed D1 transition                                          |
| 413  | `payload_too_large`      | A JSON request body over the 64kb limit                                                              |
| 415  | `unsupported_media_type` | A request body in a charset other than UTF-8, or with an unsupported `Content-Encoding`              |
| 429  | `rate_limited`           | Too many login attempts in a short window                                                            |
| 400  | `request_aborted`        | The client closed the connection before the request body arrived                                     |
| 500  | `internal_error`         | Unexpected server failure                                                                            |

## Object shapes

### User (returned by login and `GET /api/auth/me`)

```json
{
  "id": 4,
  "username": "omar",
  "displayName": "Omar Hassan",
  "role": "responder",
  "team": { "slug": "payments", "name": "Payments" }
}
```

Reporters have `"team": null`. Passwords are never returned (they are stored only as bcrypt hashes). Usernames are matched case-insensitively (trimmed and lower-cased) at login.

### Team

```json
{ "slug": "payments", "name": "Payments" }
```

### Service (one item of `GET /api/services`)

```json
{
  "slug": "payments-api",
  "name": "Payments API",
  "team": { "slug": "payments", "name": "Payments" },
  "status": "Partial outage",
  "openCount": 1,
  "incidentCount": 2,
  "mtta": 420000,
  "mttr": 8700000
}
```

- `status` is derived from the most severe open incident (D4): SEV1 → `Major outage`, SEV2 → `Partial outage`, SEV3/SEV4 → `Degraded`, none open → `Operational`. It is computed, never stored.
- `openCount` counts incidents in `Triggered`, `Acknowledged` or `Mitigated`; `incidentCount` counts all incidents for the service.
- `mtta` / `mttr` are milliseconds (rounded to the nearest second) or `null` when there is no data (D3): MTTA is the mean of `acknowledgedAt − createdAt` over acknowledged incidents; MTTR is the mean of `resolvedAt − createdAt` over resolved incidents.

### Incident (list items omit `events`; detail/create/edit/status responses include them)

```json
{
  "id": 10,
  "number": "INC-0010",
  "title": "Login page returns 502 for all users",
  "impact": "Every attempt to open the login page returns \"502 Bad Gateway\". …",
  "severity": "SEV1",
  "status": "Triggered",
  "startedAt": "2026-12-10T11:39:00.000Z",
  "createdAt": "2026-12-10T11:42:00.000Z",
  "updatedAt": "2026-12-10T11:42:00.000Z",
  "acknowledgedAt": null,
  "mitigatedAt": null,
  "resolvedAt": null,
  "resolutionSummary": null,
  "rootCause": null,
  "service": {
    "slug": "login-service",
    "name": "Login Service",
    "team": { "slug": "identity", "name": "Identity" }
  },
  "reporter": { "id": 1, "displayName": "Sara Ali" }
}
```

`number` is `INC-` followed by the id zero-padded to 4 digits. `acknowledgedAt`, `mitigatedAt`, `resolvedAt`, `resolutionSummary` and `rootCause` are `null` until the corresponding change happens.

### Incident event (timeline entry, oldest first)

```json
{
  "id": 28,
  "type": "status_change",
  "fromStatus": "Triggered",
  "toStatus": "Acknowledged",
  "note": "On it.",
  "createdAt": "2026-12-10T11:48:00.000Z",
  "actor": { "id": 5, "displayName": "Nour Adel" }
}
```

`type` is `created`, `edited` or `status_change`. On `created` events `fromStatus` and `note` are `null` and `toStatus` is `Triggered`; on `edited` events both statuses and `note` are `null`. Events are sorted by `createdAt`, then `id`.

## Endpoints

### GET /healthz

Liveness/readiness probe. No session required.

- `200`: `{ "ok": true, "db": "ok" }` when the database check succeeds.
- `503`: `{ "ok": false, "db": "error" }` when the database check fails.

### POST /api/auth/login

Body: `{ "username": "sara", "password": "…" }`. No session required; rate-limited.

- `200`: `{ "user": <User> }`, and sets the session cookie.
- `400`: `validation_failed` — `Enter your username and password.` — when the username or password is missing/empty.
- `401`: `invalid_credentials` — `Username or password is incorrect.` — for an unknown username or wrong password (the same message either way, so valid usernames are not revealed).
- `429`: `rate_limited` when too many sign-in attempts are made in a short window; the client tells the user to wait a minute and try again.

### POST /api/auth/logout

Destroys the current session if one exists. Always succeeds.

- `204`: no body.

### GET /api/auth/me

Requires a session.

- `200`: `{ "user": <User> }` for the signed-in user.
- `401`: `unauthenticated` without a valid session.

### GET /api/services

Requires a session. Returns every service with its owning team, derived status (D4), open/total counts and MTTA/MTTR in milliseconds or `null` (D3).

- `200`: `{ "items": [<Service>, …] }`

### GET /api/incidents

Requires a session. Lists incidents matching all given filters. All parameters are optional; unknown parameters are ignored.

| Parameter  | Meaning                                                                                                                        |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `q`        | Case-insensitive substring search over title and impact. Maximum 100 characters.                                               |
| `service`  | A known service slug (e.g. `payments-api`).                                                                                    |
| `severity` | One of `SEV1`, `SEV2`, `SEV3`, `SEV4`.                                                                                         |
| `status`   | `open` (Triggered, Acknowledged or Mitigated) or one incident status: `Triggered`, `Acknowledged`, `Mitigated`, `Resolved`.    |
| `from`     | ISO-8601 timestamp with time zone; only incidents with `startedAt >= from` match (inclusive).                                  |
| `to`       | ISO-8601 timestamp with time zone; only incidents with `startedAt < to` match (exclusive). Must be later than `from`.          |
| `sort`     | `newest` (default; highest id first), `oldest` (lowest id first), or `severity` (SEV1 first, ties broken by highest id first). |

- `200`: `{ "items": [<Incident without events>, …], "total": <count of items> }`. There is no pagination: all matches are returned.
- `400`: `invalid_query` — `Some filters are not valid.` — with a `fields` entry per invalid parameter: `q` over 100 characters, unknown `service`, unknown `severity` or `status`, a `from`/`to` that is not an ISO-8601 timestamp with a time zone, `to` not later than `from` (reported on `to`), or an unknown `sort`.

### POST /api/incidents

Requires a session (D6: any signed-in user may report). Body:

```json
{
  "serviceSlug": "cdn-edge",
  "severity": "SEV2",
  "title": "Images fail to load",
  "impact": "Product images return 503 for customers in Europe; pages load without pictures.",
  "startedAt": "2026-12-10T11:40:00Z"
}
```

Validation (each failure is a `fields` entry on a `400`):

- `serviceSlug`: required, and must be a known service.
- `severity`: one of `SEV1`–`SEV4`.
- `title`: 5–120 characters after trimming.
- `impact`: 20–2000 characters after trimming, at least 50 characters for SEV1/SEV2.
- `startedAt`: an ISO-8601 timestamp with a time zone, not in the future (60 s clock-skew tolerance), and no more than 7 days ago.

The server ignores any client-supplied `id`, `status`, `reporterId`, timestamps, `resolutionSummary` or `rootCause`: the new incident is always `Triggered`, reported by the signed-in user, with server-set `createdAt`/`updatedAt`, empty acknowledgement/mitigation/resolution fields, and a `created` timeline event.

- `201`: the created incident (with `events`), plus a `Location: /api/incidents/<id>` header.
- `400`: `validation_failed` — `Some fields need fixing.` — with `fields` per invalid field.

### GET /api/incidents/:id

Requires a session. `:id` must be a positive integer (no leading zero); anything else — or an unknown id — is a `404`.

- `200`: the incident with its `events` timeline.
- `404`: `not_found` — `This incident doesn't exist or was withdrawn by its reporter.`

### PATCH /api/incidents/:id

Reporter-only edit, same body and validation as `POST /api/incidents` (full replacement of the report fields). Only the reporter, and only while the incident is still `Triggered` (D6), may edit it. Editing sets a new server `updatedAt` and adds an `edited` timeline event.

Checks run in this order: `404` → `403` → `409` → `400`.

- `200`: the updated incident (with `events`).
- `400`: `validation_failed` with `fields`, as on create.
- `403`: `forbidden` — `Only the person who reported this incident can change it.` — when the signed-in user is not the reporter.
- `404`: `not_found` for an unknown or non-integer id.
- `409`: `not_editable` — `This incident is already <status>, so the report can no longer be changed.`

### DELETE /api/incidents/:id

Reporter-only withdraw: deletes the incident and its timeline events. Only the reporter, and only while still `Triggered` (D6).

Checks run in this order: `404` → `403` → `409`.

- `204`: no body. The incident is gone; a later `GET` on the same id is a `404`.
- `403`: `forbidden` — `Only the person who reported this incident can withdraw it.`
- `404`: `not_found` for an unknown or non-integer id.
- `409`: `not_editable` — `This incident is already <status>, so it can no longer be withdrawn.`

### PATCH /api/incidents/:id/status

Status change by the responders of the team that owns the incident's service (D6). Body:

```json
{
  "status": "Acknowledged",
  "expectedStatus": "Triggered",
  "note": "Looking at it."
}
```

| Field               | Rules                                                                                                                                                                                                                                |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `status`            | Required. The next status; must name a known status, and the move must be an allowed D1 transition.                                                                                                                                  |
| `expectedStatus`    | Optional (D5 optimistic concurrency). The status the client saw when it loaded the incident; if it no longer matches the stored status the change is rejected with `409 stale_status`. If it is present it must name a known status. |
| `note`              | Optional timeline note, at most 2000 characters.                                                                                                                                                                                     |
| `resolutionSummary` | Required (non-empty) when `status` is `Resolved`, at most 2000 characters. Ignored (stored as `null`) for other statuses.                                                                                                            |
| `rootCause`         | Optional, at most 500 characters. Stored only when `status` is `Resolved`.                                                                                                                                                           |

Allowed transitions (D1; statuses only move forward, and a same-status change is rejected):

| From \ To    | Acknowledged | Mitigated | Resolved |
| ------------ | ------------ | --------- | -------- |
| Triggered    | allowed      | rejected  | rejected |
| Acknowledged | —            | allowed   | allowed  |
| Mitigated    | —            | —         | allowed  |
| Resolved     | rejected     | rejected  | rejected |

Checks run in this order: responder role (`403`) → incident exists (`404`) → owning team (`403`) → body validation (`400`) → stale `expectedStatus` (`409 stale_status`) → transition allowed (`409 invalid_transition`). On success the server sets `acknowledgedAt`, `mitigatedAt` or `resolvedAt` (and, for Resolved, `resolutionSummary`/`rootCause`) to the server time, updates `updatedAt`, and appends a `status_change` event with the note.

- `200`: the updated incident (with `events`).
- `400`: `validation_failed` with `fields` — including a missing `resolutionSummary` when resolving (`Enter a resolution summary to resolve the incident.`), an unknown `status`, an over-long `note`/`resolutionSummary`/`rootCause`, or an unknown `expectedStatus`.
- `403`: `forbidden` — `Only responders can change the status of an incident.` when the signed-in user is a reporter, or `Only responders on the <team> team can update this incident.` when the responder belongs to another team.
- `404`: `not_found` for an unknown or non-integer id. (For a reporter, the role `403` is returned even when the id does not exist, because the role check runs first.)
- `409`: `stale_status` — `<name> already changed this incident to <status>. Review it and try again.` — when `expectedStatus` does not match the stored status; `<name>` is the display name of the last responder who changed it. Or `invalid_transition` — `An incident can't move from <from> to <to>.` — when the D1 transition table forbids the move.
