# Project Proposal

CSE362c / CSE5531 | Fall 2026

# 1 Project and team details

**Project title**

SRE Alert Hub: a ServiceHub for incident reporting and response

**Proposed service domain**

Site Reliability Engineering (SRE): incident management for internal software services. Engineers and support staff report incidents that affect a service (for example an API returning errors or a slow login page), and on-call responders acknowledge, mitigate, and resolve them while the system records the timeline and reliability metrics.

**Team identifier and contact**

**Contact person:** Ahmed Essam, ahmed.essam31@msa.edu.eg

**Team members**
For each member, provide their full name, student ID, and university email. Repeat this entry for every member.

**Member 1:** Ahmed Essam | Student ID: 236385 | Email: ahmed.essam31@msa.edu.eg

**Member 2:** Ahmed Mohammed | Student ID: 238057 | Email: ahmed.mohammed36@msa.edu.eg

**Repository link**
https://github.com/Mr-NOBY/sre_action_hub

**Repository URL:** https://github.com/Mr-NOBY/sre_action_hub

Both team members have collaborator (write) access and have confirmed they can clone, push, and open pull requests. Work will be committed incrementally through feature branches and pull requests so the history shows progress at every milestone. Secrets (session secret, seeded passwords) are kept in a local .env file listed in .gitignore; only a .env.example with dummy values is committed.

# 2 Project scope

In small engineering teams, incidents are often reported in chat threads or by email. Reports are scattered, the same outage is reported several times, nobody is sure who has acknowledged it, and the timeline needed for a post-incident review has to be rebuilt from memory. Without a record, the team cannot measure how quickly it responds or which services fail most often.

**Intended users:** Reporters (developers and support staff) who notice a problem and report it, and Responders (on-call SREs) who belong to the team that owns a service and are responsible for acknowledging, mitigating, and resolving its incidents.

**Service provided:** a service catalogue and incident list that can be searched and filtered, a validated form to report an incident, and a controlled response workflow (Triggered → Acknowledged → Mitigated → Resolved) with a timestamped timeline. From the stored timestamps the system derives each service’s current status and its mean time to acknowledge (MTTA) and mean time to resolve (MTTR).

**Included and excluded scope**
List the core functions you will implement and the features you will leave outside this project. Keep the scope achievable.

**Included:** (1) a service catalogue (name, owning team, current status) and an incident list with search and filters by service, severity (SEV1–SEV4), status, and date range, plus a detail view with the incident timeline; (2) a labelled “Report an incident” form with server-side validation and persistent storage; (3) a responder workflow to acknowledge, mitigate, and resolve incidents with timeline notes and a resolution summary; (4) reporters can edit or withdraw (delete) their own incident only while it is still Triggered, giving full CRUD; (5) derived reliability data: per-service status and MTTA/MTTR computed on the server from stored timestamps; (6) sign-in with two roles (reporter, responder) and team membership, using seeded accounts; (7) operability features for our own app: a /healthz endpoint, structured request logs with request IDs, and response-time logging; (8) a schema and seed script with sample services, teams, and incidents; (9) responsive layout for narrow (≈375 px) and wide (≈1280 px) screens with keyboard access.

**Excluded:** real alerting or paging integrations (PagerDuty, Slack, SMS), automatic ingestion of monitoring data (Prometheus, Grafana), on-call rotation scheduling, full post-mortem documents, SLO dashboards beyond MTTA/MTTR, university single sign-on, and production hosting (the final version runs locally as the rules allow).

# 3 Three required user journeys

# J1 Browse or discover

Minimum: a user browses, searches, filters, or inspects records through a responsive interface.

**Your journey**
Who is the user? What do they browse or search? What result appears?

A signed-in reporter notices that payments are failing and first checks whether the problem is already known. On the Incidents page they type “timeout” in the search box and select Service = Payments API and Status = open (Triggered, Acknowledged, or Mitigated). The browser sends GET /api/incidents?q=timeout&service=payments-api&status=open. The server validates the query parameters (an unknown status or severity returns 400), runs a parameterised SQLite query, and returns 200 with a JSON array. The client stores the results and active filters in application state and re-renders the list with a result count, severity and status badges, and how long each incident has been open, plus an accessible “No incidents match these filters” message when the list is empty. Selecting an incident calls GET /api/incidents/:id and shows its timeline (unknown id returns 404). The Services page (GET /api/services) shows each service’s current status and MTTA/MTTR, derived from incident data.

**Planned evidence**
Identify the UI state, rendered result, and relevant GET request/response you will demonstrate.

UI states at narrow and wide widths: initial list, filtered list, empty result, incident detail, and the services overview, plus a keyboard-only walkthrough of the filters. The DevTools Network record (exported HAR) and a reproducible curl command for the filtered GET showing the query string, 200 status, and JSON body. Negative cases: invalid severity filter → 400 and unknown id → 404. Automated tests that load known seed data and check that the filter returns exactly the expected incidents and that MTTA/MTTR match values calculated by hand, not just a 200 status.

# J2 Create or submit

Minimum: a user submits a form; the server validates the input and creates a persistent record.

**Your journey**
What is submitted? Which rules must the server check? What is saved, and what confirmation appears?

A signed-in reporter completes the “Report an incident” form: affected service (select from the catalogue), severity (SEV1–SEV4), title, impact description, and the time the problem started. Browser validation gives quick feedback, but the server re-checks everything: the service must exist, severity must be one of the allowed values, title 5–120 characters, impact description 20–2000 characters after trimming, and the start time must be a valid timestamp not in the future and not more than 7 days ago. Business rule: SEV1 and SEV2 incidents must include an impact description of at least 50 characters stating who is affected. The server ignores any client-supplied id, status, or reporter; it sets status to Triggered, records the reporter from the session, and saves the incident and its first timeline entry in one transaction. It responds 201 Created with a Location header and the new record. The UI shows a confirmation with the incident number (e.g. INC-0042), and the service’s status changes to Degraded on the Services page. On a 400 response, field-level errors are shown next to each field and focus moves to an error summary.

**Planned evidence**
Identify the form, POST request, valid/invalid input checks, and proof that the record survives a restart.

The labelled form at both widths, including error states. The POST /api/incidents request and 201 response (body and Location header). Invalid input sent directly with curl to bypass browser validation: unknown service, future start time, short SEV1 impact description → 400; no session → 401; a tampered “status”: “Resolved” field that is ignored. A SQLite query of the incidents and incident_events tables before and after the POST to prove the stored data is correct. Persistence: stop the server, restart it, and show GET /api/incidents/:id still returns the incident. Automated positive and negative API tests (node:test with supertest).

# J3 Review or update

Minimum: an authorized user updates, resolves, or progresses an existing record.

**Your journey**
Who is allowed to act? What changes? How will the updated record appear?

Only signed-in responders who belong to the team that owns the affected service may progress an incident. A responder opens a Triggered incident and acknowledges it, later marks it Mitigated with a note on what was done, and finally Resolved with a resolution summary and suspected root cause. Each step sends PATCH /api/incidents/:id/status with the new status and a note. The server checks the session (401 if missing), the role and team ownership (403 otherwise), that the incident exists (404), and that the change follows the allowed transition table: statuses only move forward, Resolved incidents cannot change, and Resolved requires a non-empty resolution summary (409 for an illegal transition, 400 for a missing summary). The server, not the client, records the acknowledged_at and resolved_at timestamps. The status change and a new timeline entry (who, when, from, to, note) are written in one transaction, and the server returns 200 with the updated incident. The UI updates the badge and timeline without reloading the page; the service returns to Operational once it has no open incidents, and its MTTA/MTTR update accordingly.

**Planned evidence**
Identify the read/update request, access rule, changed stored data, and rendered result.

The GET and PATCH requests and responses in the Network panel. The access rule shown by repeating the same PATCH as a reporter (403), as a responder from a different team (403), and with no session (401). A business-rule test that runs every pair in the transition table and confirms only the allowed ones succeed, including Triggered → Resolved being rejected with 409, and that MTTA/MTTR are recalculated correctly. SQLite queries showing the changed status, server-set timestamps, and the new timeline entry with the responder’s id, still present after a restart. Screenshots of the updated badge, timeline, and service status, backed by the reproducible requests and tests above.

# 4 Proposed implementation

**Technology choices**
List your front-end, server/API, and persistent-data technologies. State whether you are proposing an alternative stack requiring approval.

**Front end:** semantic HTML5, CSS (mobile-first, Flexbox and Grid), and plain JavaScript ES modules split by responsibility: api.js (fetch calls), state.js (application state), derive.js (computed values such as time open and filter counts), render.js (DOM rendering from state), and events.js (event handlers).

**Server and API:** Node.js (LTS) with Express, a JSON REST API, express-session with a SQLite-backed session store, bcrypt password hashing, and helmet security headers.

**Persistent data:** SQLite through better-sqlite3, with schema.sql (services, teams, users, incidents, incident_events) and a seed script, so data survives restarts and can be rebuilt from the repository.

**Reliability and quality tooling:** a /healthz endpoint that checks the database connection, structured JSON logs (pino) with a request ID on every request and response time, node:test and supertest for API and business-rule tests, Playwright for end-to-end and responsive checks, axe-core and Lighthouse for accessibility, ESLint, and GitHub Issues for defects. The request logs and IDs will support the defect diagnosis (M2) and the insufficient-evidence diagnosis (M4), where we will record what was observed, why it did not identify a root cause, and what further evidence was needed.

We are not proposing an alternative stack. If this differs from the course’s expected stack, we will request approval before M1.

**Milestone plan:** M1 static semantic pages and state plan; M2 client-side state, derived data, and rendering with one diagnosed defect; M3 API, validation, SQLite persistence, and one full journey; M4 accessibility, regression, security, and business-rule tests plus an insufficient-evidence diagnosis; M5 tagged release, tested README setup, report, and demo script.

**Validation and access**
Give one server-side validation rule and explain who may perform the J3 update.

**Server-side validation rule:** POST /api/incidents returns 400 with field-level error messages if the start time is in the future or more than 7 days ago, or if a SEV1 or SEV2 incident has an impact description shorter than 50 characters. No record is created, and this holds even when browser validation is bypassed.

**J3 access:** only users with the responder role who are members of the team that owns the incident’s service may change its status. This is enforced on the server by middleware on the PATCH route that checks the session role and team membership, not by hiding buttons in the interface. Reporters may only edit or withdraw their own incidents, and only while they are still Triggered (ownership is checked on the server).

**Related security controls:** parameterised queries against SQL injection, rendering user text with textContent against XSS, HttpOnly and SameSite session cookies, rate-limited sign-in, no secrets in the repository, and no passwords or session tokens written to logs. Each control will be verified with a test or reproducible request at M4.
