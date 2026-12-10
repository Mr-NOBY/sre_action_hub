# Design decisions

Short records of decisions that affect behaviour, so the code and tests have one source to point to. Each entry says what was decided and why.

## D1. Incident statuses and allowed transitions

| From \ To    | Acknowledged | Mitigated | Resolved |
| ------------ | ------------ | --------- | -------- |
| Triggered    | allowed      | rejected  | rejected |
| Acknowledged | —            | allowed   | allowed  |
| Mitigated    | —            | —         | allowed  |
| Resolved     | rejected     | rejected  | rejected |

- Statuses only move forward. A change to the same status is rejected.
- An incident must be acknowledged before it can be mitigated or resolved, so every resolved incident has an acknowledgement time and MTTA stays meaningful.
- A rejected transition returns **409 Conflict**.
- Moving to Resolved requires a non-empty resolution summary. A missing summary returns **400 Bad Request**.

## D2. The server owns every timestamp

`created_at`, `updated_at`, `acknowledged_at`, `mitigated_at` and `resolved_at` are set by the server when the change happens. Values sent by the client are ignored. Timestamps are stored as ISO-8601 UTC strings ending in `Z`, so they parse the same way in every time zone.

**Why:** MTTA and MTTR are only trustworthy if a client can't backdate them.

## D3. MTTA and MTTR

- **MTTA** is the mean of `acknowledged_at − created_at` over a service's acknowledged incidents.
- **MTTR** is the mean of `resolved_at − created_at` over a service's resolved incidents.
- When there is no data, the value is `null` and the UI shows "—".

**Why:** both are measured from when the incident was reported, because that is when the team could first know about it. The reported `started_at` time is kept for context but is excluded from these metrics, because the reporter estimates it.

## D4. Service status

A service's status is derived from the most severe open incident (Triggered, Acknowledged or Mitigated):

| Most severe open incident | Service status |
| ------------------------- | -------------- |
| SEV1                      | Major outage   |
| SEV2                      | Partial outage |
| SEV3 or SEV4              | Degraded       |
| none                      | Operational    |

**Why:** status is computed from incident data instead of being stored, so it can never disagree with the incidents.

## D5. Concurrent status changes

`PATCH /api/incidents/:id/status` takes an `expectedStatus` field. If it doesn't match the stored status, the request returns **409 Conflict** naming who changed it.

**Why:** without this check, two responders who open the same incident and both click Acknowledge would both appear to succeed, and one timeline entry would describe a change that never happened.

## D6. Who may change what

| Action                       | Allowed for                                                        |
| ---------------------------- | ------------------------------------------------------------------ |
| Report an incident           | Any signed-in user                                                 |
| Edit or withdraw an incident | The reporter who created it, while it is Triggered                 |
| Change status                | Responders who belong to the team that owns the incident's service |

These rules are checked on the server for every request. Hiding buttons in the UI is a convenience, not the control.
