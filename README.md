# SRE Alert Hub

A ServiceHub for incident reporting and response, built for CSE362c / CSE5531 (Fall 2026).

Engineers and support staff report incidents that affect an internal service (for example an API returning errors or a slow login page). On-call responders from the team that owns the service acknowledge, mitigate and resolve them. The system keeps a timestamped timeline of each incident and derives every service's current status and its mean time to acknowledge (MTTA) and mean time to resolve (MTTR).

> **Status:** M4 (quality, accessibility, security verification, CI, and diagnosis). All three user journeys (J1–J3) run end-to-end against the real server (M3), with Playwright/axe regression suites, a verified security control matrix, and a worked insufficient-evidence diagnosis. See [Milestones](#milestones), the [API contract](docs/api.md), and [security](docs/security.md).

## Team

| Member                | Student ID | Email                       |
| --------------------- | ---------- | --------------------------- |
| Ahmed Essam (contact) | 236385     | ahmed.essam31@msa.edu.eg    |
| Ahmed Mohammed        | 238057     | ahmed.mohammed36@msa.edu.eg |

## The problem

In small engineering teams, incidents are reported in chat threads or by email. The same outage gets reported several times, nobody is sure who has acknowledged it, and the timeline for a post-incident review has to be rebuilt from memory. Without a record, the team can't measure how quickly it responds or which services fail most often.

**Users**

- **Reporters** (developers and support staff) notice a problem and report it.
- **Responders** (on-call SREs) belong to the team that owns a service. They acknowledge, mitigate and resolve its incidents.

## Scope

**Included**

1. A service catalogue (name, owning team, current status) and an incident list with search and filters by service, severity (SEV1–SEV4), status and date range, plus an incident detail view with its timeline.
2. A labelled "Report an incident" form with server-side validation and persistent storage.
3. A responder workflow: Triggered → Acknowledged → Mitigated → Resolved, with timeline notes and a resolution summary.
4. Reporters can edit or withdraw (delete) their own incident while it is still Triggered (full CRUD).
5. Per-service status and MTTA/MTTR computed on the server from stored timestamps.
6. Sign-in with two roles (reporter, responder) and team membership, using seeded accounts.
7. Operability for the app itself: a `/healthz` endpoint, structured JSON request logs with request IDs, and response-time logging.
8. A schema and seed script with sample teams, services and incidents.
9. A responsive layout for narrow (≈375 px) and wide (≈1280 px) screens with full keyboard access.

**Excluded:** real paging integrations (PagerDuty, Slack, SMS), automatic ingestion of monitoring data, on-call rotation scheduling, full post-mortem documents, SLO dashboards beyond MTTA/MTTR, university single sign-on, and production hosting.

## User journeys

**J1 — Browse or discover.** A signed-in reporter notices payments failing and checks whether it is already known. They search "timeout", filter by Service = Payments API and Status = open, and the list re-renders with a result count, severity and status badges, and how long each incident has been open (`GET /api/incidents?q=timeout&service=payments-api&status=open`). Opening an incident shows its timeline. The Services page shows each service's status and MTTA/MTTR.

**J2 — Create or submit.** A reporter fills in the "Report an incident" form: service, severity, title, impact description and start time. The server re-validates everything: the service must exist, severity must be SEV1–SEV4, the title must be 5–120 characters, the impact description 20–2000 characters (at least 50 for SEV1 and SEV2), and the start time can't be in the future or more than 7 days ago. It ignores any client-supplied id, status or reporter, then saves the incident and its first timeline entry in one transaction. It answers `201 Created` with a `Location` header. The UI confirms the incident number (for example INC-0042), and the service's status changes on the Services page.

**J3 — Review or update.** Only a responder on the team that owns the service can progress an incident. They acknowledge it, mark it Mitigated with a note, then Resolved with a resolution summary (`PATCH /api/incidents/:id/status`). The server enforces 401 (no session), 403 (wrong role or team), 404 (unknown incident), 409 (illegal transition) and 400 (missing resolution summary). It records the timestamps itself. The badge and timeline update without a page reload, and the service returns to Operational once it has no open incidents.

## Technology

| Layer       | Choice                                                                                                                          |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------- |
| Front end   | Semantic HTML5, mobile-first CSS (Flexbox and Grid), plain JavaScript ES modules (`api`, `state`, `derive`, `render`, `events`) |
| Server      | Node.js 22 LTS, Express, JSON REST API, express-session with a SQLite session store, bcrypt, helmet                             |
| Data        | SQLite through better-sqlite3, `schema.sql` and a seed script                                                                   |
| Quality     | node:test with supertest, Playwright, axe-core, Lighthouse, ESLint, Prettier, GitHub Actions CI                                 |
| Operability | `/healthz`, pino structured logs with request IDs and response times                                                            |

## Milestones

| Gate | Focus                                                                                        | Tag      |
| ---- | -------------------------------------------------------------------------------------------- | -------- |
| M0   | Domain, team, repository, scope and journeys (this README)                                   | `m0`     |
| M1   | Semantic, responsive interface; labelled forms; interaction and state plan                   | `m1`     |
| M2   | Client state → derived data → rendering; modular JS; one diagnosed defect                    | `m2`     |
| M3   | REST API, server-side validation, SQLite persistence, one full journey                       | `m3`     |
| M4   | Accessibility, regression, security and business-rule tests; insufficient-evidence diagnosis | `m4`     |
| M5   | Tested setup, reproducible J1–J3, report and demo script                                     | `v1.0.0` |

## Getting started

Prerequisites: Node.js 22 or later, and npm.

```bash
git clone https://github.com/Mr-NOBY/sre_action_hub.git
cd sre_action_hub
npm install
cp .env.example .env   # then set SESSION_SECRET and SEED_PASSWORD
npm run db:reset       # initializes the SQLite schema and seeds demo data from .env
npm start              # Express + SQLite server at http://localhost:3000
```

Open <http://localhost:3000> and sign in as `sara` (reporter) or `omar` (Payments responder) with the `SEED_PASSWORD` from `.env` (`demo` in local demo setups). Incidents and sessions persist in the SQLite database (`DATABASE_PATH`, `./data/sre-alert-hub.db` by default) across restarts; re-run `npm run db:reset` to reseed the demo data.

| Command                    | What it does                                                                                                                                      |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run db:reset`         | Initializes the SQLite schema and seeds demo teams, services, users and incidents from `.env`                                                     |
| `npm start`                | Starts the Express + SQLite server at <http://localhost:3000> (serves the API and `public/`; see [docs/api.md](docs/api.md))                      |
| `npm test`                 | Unit tests plus the Supertest API tests                                                                                                           |
| `npm run test:api`         | Supertest API tests, including the restart-persistence test                                                                                       |
| `npm run test:e2e`         | Playwright E2E and axe journeys in Chrome and Firefox at 375/1280 px, against a real spawned server (first run: `npx playwright install firefox`) |
| `npm run capture:m3`       | Captures M3 HTTP, validation, SQLite persistence and browser E2E evidence against a real spawned server                                           |
| `npm run capture:m4`       | Captures M4 security verification (Helmet, session, rate limit, SQLi, RBAC, ESLint guard) and the both-409 diagnosis evidence                     |
| `npm run lint`             | ESLint, including the bans on HTML-writing DOM calls and on raw `replaceChildren`                                                                 |
| `npm run format:check`     | Prettier check                                                                                                                                    |
| `npm run check:contrast`   | Every text/background colour pair in both themes against WCAG AA (4.5:1)                                                                          |
| `npm run capture:ui -- m1` | The M1 static screenshots (static pages only)                                                                                                     |
| `npm run build:icons`      | Regenerates `public/css/icons.css` from `public/img/icons/*.svg`                                                                                  |

`npm run capture:m3` spawns its own `server/index.js` against a temporary seeded SQLite file on a free port, so it needs no running server — just `npm install` and a local Chrome for Playwright.

## Repository layout

```
docs/        proposal, decisions, interaction and state plan; later API, security, diagnosis
evidence/    UI, HTTP, validation, quality and security evidence, one folder each
public/      static front end (from M1)
server/      Express API, domain logic and SQLite data layer (from M3)
tests/       unit, API and end-to-end tests
```

## Working agreement

- Work goes through feature branches and pull requests into `main`, using [Conventional Commits](https://www.conventionalcommits.org/).
- Each milestone gate is tagged.
- Secrets live only in a local `.env`. Only `.env.example` with dummy values is committed.
- Defects are tracked as GitHub Issues.

## Documents

- [Project proposal](docs/proposal.md)
- [Design decisions](docs/decisions.md)
- [Interaction and state plan](docs/state-plan.md)
- [API contract](docs/api.md)
- [Security model](docs/security.md)
- [Defect M2-1 diagnosis](docs/diagnosis/m2-defect.md)
- [Insufficient-evidence diagnosis (M4)](docs/diagnosis/m4-insufficient-evidence.md)
- [Defect register and next actions](docs/defects.md)
- [Evidence index](evidence/README.md)
