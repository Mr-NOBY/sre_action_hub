# Presentation outline (12 slides, about 8 minutes before the live demo)

Each slide lists its title, what it shows, and who presents it. Keep text short on the slides; the detail is in the speaker notes and the report.

| #   | Slide                              | Content                                                                                                                                         | Presenter      |
| --- | ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------- |
| 1   | **SRE Alert Hub**                  | Title, team (names, IDs), course, tag `v1.0.0` and its commit hash                                                                              | Ahmed Essam    |
| 2   | **The problem**                    | Incidents scattered across chat, duplicate reports, nobody sure who acknowledged, no timeline. Two users: reporters and responders              | Ahmed Essam    |
| 3   | **Scope and journeys**             | J1 discover, J2 report, J3 respond, one line each, plus the excluded items (paging, SLO dashboards, hosting)                                    | Ahmed Essam    |
| 4   | **Architecture**                   | Diagram: HTML pages + ES modules → `fetch` JSON → Express routes and middleware → SQLite. `rules.js` shared by browser and server               | Ahmed Mohammed |
| 5   | **Client design**                  | event → state → derived → render diagram from `docs/state-plan.md`; URL-synced filters; text-only rendering (XSS guard)                         | Ahmed Essam    |
| 6   | **UI and accessibility**           | Screenshots: incidents at 375 and 1280 px, report errors, dark mode. axe 0 violations, Lighthouse accessibility 100, keyboard-only walkthrough  | Ahmed Essam    |
| 7   | **API and data**                   | Endpoint table with status codes; schema (teams, services, users, incidents, incident_events, sessions); one transaction per write              | Ahmed Mohammed |
| 8   | **Business rules**                 | Transition table T→A→M→R; 409 vs 400; MTTA/MTTR and derived service status; optimistic concurrency (`expectedStatus`)                           | Ahmed Mohammed |
| 9   | **Security**                       | Control → implementation → test matrix (bcrypt, sessions, rate limit, prepared statements, CSP, RBAC, mass assignment)                          | Ahmed Mohammed |
| 10  | **Testing and evidence**           | Test pyramid: 60 unit, 94 API, 16 e2e (Chrome + Firefox); CI; evidence folders; tested setup script                                             | Ahmed Mohammed |
| 11  | **Problems we solved**             | M2-1 empty service lists (`replaceChildren`), M4 two causes behind one 409, M5-1 layout shift (Lighthouse 77 → 100)                             | both           |
| 12  | **Limitations, future work, demo** | No pagination, single process, Safari not tested; next: notifications, post-mortems, SLOs. Then switch to the live demo (`docs/demo-script.md`) | Ahmed Essam    |

## Images to use

- Slide 6: `evidence/ui/m5-375-02-j1-list.png`, `m5-1280-08-j2-sev1-rule.png`, `m5-1280-dark-services.png`
- Slide 8: `evidence/ui/m5-1280-13-j3-resolved.png`
- Slide 11: `evidence/diagnosis/m2-defect-before-filter-select.png` next to the after image; the CLS numbers from `evidence/diagnosis/m5-layout-shift.txt`
