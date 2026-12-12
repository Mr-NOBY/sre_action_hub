# Interaction and state plan

This is the plan the client JavaScript follows from M2 onward. It says where state lives, which events change it, which values are derived from it, and how the page is drawn from it.

**Rule:** the DOM is never the source of truth. Every user action changes the state, and the UI is redrawn from the state.

## 1. Modules

All client code lives in `public/js/` as ES modules. Each page loads `main.js`, which reads `<body data-page="…">` and starts that page. `render` and `events` are folders with one module per page, so each journey's code can be read on its own.

| Module        | Responsibility                                                                                                                            | May touch the DOM? | May call the network? |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------ | --------------------- |
| `api.js`      | Every backend call. Turns HTTP errors into an `ApiError` with `{ status, code, message, fields, requestId }`                              | no                 | **yes, only here**    |
| `state.js`    | The store: `getState()`, `setState(patch)`, `subscribe((state, prev) => …)`                                                               | no                 | no                    |
| `rules.js`    | Business rules shared with the server: severities, transition table, validation, MTTA/MTTR                                                | no                 | no                    |
| `derive.js`   | Pure functions that compute display values from state (time open, counts, duplicates, who may act)                                        | no                 | no                    |
| `url.js`      | Filters ⇄ query string, safe `?next=` redirects, id parsing                                                                               | no                 | no                    |
| `format.js`   | Durations (`1h 12m`), dates in the viewer's time zone, `INC-0042`, local time ⇄ UTC                                                       | no                 | no                    |
| `render/*.js` | Build the DOM from state with `h()` / `setChildren()` (text only, never HTML). `dom.js` holds the helpers; one module per page            | **yes**            | no                    |
| `events/*.js` | One module per page: listeners (delegated), state changes, API calls, focus moves. `common.js` holds toasts, flash messages and the clock | reads form values  | through `api.js`      |
| `main.js`     | Checks the session, wires the user menu and toasts, starts the page, sets `body[data-ready]`                                              | no                 | through `api.js`      |
| `mock/*.js`   | **M2 only.** In-browser backend with the same HTTP contract as the M3 server. Deleted in M3                                               | no                 | —                     |

`rules.js`, `derive.js`, `url.js` and `format.js` have no browser dependencies, so `tests/unit/` runs them directly with `node:test`. The M2 mock backend had its own contract tests; from M3 the same contract is pinned against the real server by `tests/api/api.test.js`.

### Rendering only what changed

Every subscriber receives `(state, prev)` and redraws a region only when its slice changed identity (`state.incidents !== prev.incidents`). Updates replace nested objects and never mutate them, and the store freezes each state to enforce this. Two consequences:

- The one-minute clock tick changes only `now`. The Incidents page then updates the "open for" `<time>` elements in place, without rebuilding the list, so a keyboard user's focus on a link is never lost.
- On the incident page, a status form error changes only `statusForm`. The form's errors and buttons are updated in place, so text the responder has typed survives.

## 2. Data flow

```mermaid
flowchart LR
  U([User action]) --> E[events.js<br/>handler]
  E -->|setState patch| S[(state.js<br/>store)]
  E -->|request| A[api.js]
  A -->|HTTP| SV[(Server)]
  SV -->|JSON| A
  A -->|result / error| E
  S -->|notify| R[render.js]
  D[derive.js<br/>pure functions] -.used by.-> R
  R --> DOM([Updated page])
  T([1-minute clock tick]) -->|setState now| S
```

A typical cycle (J1 search):

1. The user types `timeout` in Search. `events.js` debounces for 250 ms, then calls `setState({ filters: { …, q: 'timeout' }, request: { status: 'loading' } })`.
2. `render.js` redraws immediately: the list shows a loading state and the result count says "Searching…".
3. `events.js` calls `api.getIncidents(filters)`. When it resolves, it calls `setState({ incidents, total, request: { status: 'idle' } })`.
4. `render.js` redraws the list. It uses `derive.timeOpen(state.now, incident)` for each row and `derive.summaryStats(incidents)` for the stats strip.

## 3. State shape

```js
{
  now: Date,                 // updated every 60 s so "open for" times stay current
  user: null | { id, displayName, role: 'reporter' | 'responder', team: { slug, name } | null },

  // Incidents page (J1)
  filters: { q: '', service: '', severity: '', status: '', from: '', to: '', sort: 'newest' },
  incidents: [],             // last list returned by GET /api/incidents
  total: 0,

  // Incident page (J1 detail, J3)
  selected: null,            // incident with its timeline, from GET /api/incidents/:id
  statusForm: { next: 'Mitigated', note: '', resolutionSummary: '', rootCause: '' },

  // Services page
  services: [],              // from GET /api/services: status, openCount, mtta, mttr

  // Report page (J2)
  form: {
    values: { serviceSlug: '', severity: '', title: '', impact: '', startedAt: '' },
    errors: {},              // field -> message (client checks, then server 400 fields)
    submitting: false,
    created: null,           // the 201 response, for the confirmation message
  },

  // Shared request status, so every page has the same loading and error behaviour
  request: { status: 'idle' | 'loading' | 'error', error: null | { message, requestId } },
  toasts: [],                // { id, kind: 'success' | 'error', text }
}
```

Each page uses only the slices it needs; the store is created fresh on each page load.

## 4. Derived values (`derive.js`)

Derived values are never stored. They are recomputed from state on every render, so they can't go stale.

| Function                                     | Input                          | Output                                                                                                    | Used on                        |
| -------------------------------------------- | ------------------------------ | --------------------------------------------------------------------------------------------------------- | ------------------------------ |
| `isOpen(incident)`                           | status                         | `true` for Triggered, Acknowledged, Mitigated                                                             | everywhere                     |
| `timeOpen(now, incident)`                    | `created_at`, `resolved_at`    | milliseconds open (until resolution if resolved)                                                          | list, detail                   |
| `summaryStats(incidents, now)`               | list                           | open count, open SEV1, not acknowledged, resolved in last 7 days                                          | Incidents stats strip          |
| `activeFilterCount(filters)`                 | filters                        | number of non-default filters                                                                             | filter panel label             |
| `possibleDuplicates(incidents, serviceSlug)` | open incidents, chosen service | open incidents on that service                                                                            | Report page duplicate hint     |
| `allowedNextStatuses(incident)`              | status                         | next statuses from the transition table ([D1](decisions.md#d1-incident-statuses-and-allowed-transitions)) | status form                    |
| `canRespond(user, incident)`                 | role, team                     | `true` if a responder on the owning team                                                                  | show or hide the status form   |
| `canEditReport(user, incident)`              | reporter id, status            | `true` if the reporter and still Triggered                                                                | show or hide Edit and Withdraw |
| `serviceStatusSummary(services)`             | services                       | count per status                                                                                          | Services stats strip           |
| `mttrScale(services)`                        | services                       | each MTTR as a 0–1 fraction of the slowest                                                                | Response times bars            |

`canRespond` and `canEditReport` only decide what to _show_. The server checks the same rules on every request ([D6](decisions.md#d6-who-may-change-what)).

## 5. Events

| Page      | User event                                   | Handler effect                                         | API call                                   | Re-rendered regions                        |
| --------- | -------------------------------------------- | ------------------------------------------------------ | ------------------------------------------ | ------------------------------------------ |
| all       | Page load                                    | `setState({ user })`, or go to the sign-in page on 401 | `GET /api/auth/me`                         | user menu                                  |
| all       | Clock tick (60 s)                            | `setState({ now })`                                    | —                                          | "open for" times                           |
| all       | Click **Sign out**                           | clear user                                             | `POST /api/auth/logout`                    | redirect to sign-in                        |
| Sign in   | Submit form                                  | `request.status = 'loading'`                           | `POST /api/auth/login`                     | error callout, button state                |
| Incidents | Type in Search (debounced) / change a filter | update `filters`, push to URL                          | `GET /api/incidents?…`                     | count, list, empty state, stats            |
| Incidents | Click **Clear**                              | reset `filters`, clear URL                             | `GET /api/incidents`                       | everything in results                      |
| Incidents | Browser Back/Forward                         | read filters from URL into state                       | `GET /api/incidents?…`                     | form controls, results                     |
| Incident  | Page load                                    | `selected = null`, loading                             | `GET /api/incidents/:id`                   | header, impact, timeline, details, actions |
| Incident  | Choose next status                           | `statusForm.next`                                      | —                                          | resolution fields shown or hidden          |
| Incident  | Submit **Update status**                     | `request.status = 'loading'`                           | `PATCH /api/incidents/:id/status`          | badge, timeline, details, toast            |
| Incident  | Click **Withdraw report**                    | confirm, then loading                                  | `DELETE /api/incidents/:id`                | redirect to list with toast                |
| Report    | Choose a service                             | `form.values.serviceSlug`                              | `GET /api/incidents?service=…&status=open` | duplicate hint                             |
| Report    | Type in a field                              | `form.values[field]`; clear that field's error         | —                                          | that field's error, character counter      |
| Report    | Submit                                       | client checks; if they pass, `submitting = true`       | `POST /api/incidents`                      | error summary or confirmation              |
| Services  | Page load                                    | loading                                                | `GET /api/services`                        | stats, service grid, response table        |

## 6. UI states each page must handle

| State                   | What the user sees                                                                                                                                                   |
| ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Loading                 | Placeholder rows. The submit button is disabled and reads "Saving…". `aria-busy="true"` on the region                                                                |
| Empty                   | "No incidents match these filters", with a **Clear filters** button                                                                                                  |
| Validation error (400)  | An error summary at the top listing each problem as a link to its field. Focus moves to the summary. Each field shows its own message and gets `aria-invalid="true"` |
| Not signed in (401)     | Redirect to the sign-in page, then back to where the user was                                                                                                        |
| Not allowed (403)       | Callout: "Only responders on the Payments team can update this incident."                                                                                            |
| Not found (404)         | "Incident INC-0099 doesn't exist or was withdrawn", with a link back to the list                                                                                     |
| Conflict (409)          | Callout with the server's message, for example "Omar Hassan already acknowledged this incident", and the incident is reloaded                                        |
| Network or server error | Callout with the message and **Reference: `<request id>`**, which matches a line in the server log                                                                   |
| Success                 | A toast (`aria-live="polite"`), and the changed parts of the page update without a reload                                                                            |

## 7. URL and state

- Filters on the Incidents page live in the query string (`?q=timeout&service=payments-api&status=open`). Filtered views can be bookmarked and shared, and Back and Forward work.
- On load, the URL is the source of truth: it is parsed into `filters`, invalid values are dropped, and the result is written back to the URL with `history.replaceState`.
- Each filter change uses `history.pushState`. Typing in Search only updates the URL once the debounce fires.
- Without JavaScript, the filter panel is a normal `GET` form, so the same URLs are produced.

## 8. Rendering rules

1. User-supplied text (titles, impact, notes, names) is only written with `textContent`. ESLint fails the build on `innerHTML`, `outerHTML`, `insertAdjacentHTML` and `document.write`.
2. `render(state)` is idempotent: rendering the same state twice gives the same DOM.
3. Focus is moved deliberately: to the error summary after a failed submit, to the confirmation after a successful one, and to the `<h1>` after the incident page loads. Focus is never lost to `<body>` after a re-render.
4. Live regions are reserved for messages: the result count (`role="status"`), toasts (`aria-live="polite"`) and the sign-in error (`role="alert"`). Lists are not live regions.
5. Elements a role can't use are not rendered, rather than disabled, except during loading.

## 9. Mapping to the journeys

| Journey    | Events                                           | State slices                                   | Derived                                         | Server contract                                                     |
| ---------- | ------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------- |
| J1 Browse  | filter change, search, Back/Forward, open detail | `filters`, `incidents`, `selected`, `services` | `timeOpen`, `summaryStats`, `activeFilterCount` | `GET /api/incidents`, `GET /api/incidents/:id`, `GET /api/services` |
| J2 Report  | choose service, type, submit                     | `form`                                         | `possibleDuplicates`                            | `POST /api/incidents` → 201 + `Location`                            |
| J3 Respond | choose next status, submit                       | `selected`, `statusForm`                       | `allowedNextStatuses`, `canRespond`             | `PATCH /api/incidents/:id/status` → 200                             |
