# Evidence index

Everything here can be regenerated: each row names the command or test that produces it. Screenshots are backed by HTTP transcripts and automated tests, never on their own.

## By folder

| Folder | Contents | Produced by |
| --- | --- | --- |
| `ui/` | `m1-*`: static pages, light and dark, 375/1280 px. `m2-*`: J1–J3 on the M2 client (mock backend). `m5-*`: J1–J3 on the released app, 15 states per width plus dark mode | `npm run capture:ui -- m1`, tag `m2`, `npm run capture:m5` |
| `http/` | Full request/response transcripts for J1 (filtered GET), J2 (POST 201 + Location), J3 (PATCH workflow), `/healthz` and matching log lines | `npm run capture:m3` |
| `validation/` | Invalid input sent straight to the API (past the browser): 400s with field errors, 401, tampered fields ignored | `npm run capture:m3` |
| `quality/` | axe reports per milestone (`m1/m2/m3/m5-axe.json`, 0 violations in M5), Playwright runs in Chrome and Firefox (`m4-e2e-cross-browser.txt`, `m5-e2e.txt`) | `capture:*` scripts, `npx playwright test` |
| `lighthouse/` | Lighthouse reports for every page, mobile and desktop (each HTML report embeds its full JSON result) | see [Lighthouse](#lighthouse) |
| `security/` | Verification of each control in `docs/security.md`: headers, cookie flags, rate limit, SQL injection, RBAC, ESLint guard | `npm run capture:m4` |
| `diagnosis/` | M2-1 before/after (DOM dumps, screenshots, lint guard), M4 insufficient-evidence case, M5-1 layout-shift traces | see the matching `docs/diagnosis/*.md` |
| `setup/` | `m5-fresh-setup.txt`: README setup run on a clean copy: install, configure, seed, tests, start, write, restart, read | `scripts/verify-setup.sh` |

## By course requirement

| Gate | Requirement | Evidence |
| --- | --- | --- |
| M1 | Semantic, responsive UI; labelled forms | `ui/m1-*`, `quality/m1-axe.json` |
| M2 | event → state → derived → render; one defect diagnosed with before/after | `ui/m2-*`, `diagnosis/m2-defect-*`, [m2-defect.md](../docs/diagnosis/m2-defect.md) |
| M3 | Correct HTTP contract; server validation; persistence across restart; full journey | `http/m3-*`, `validation/m3-invalid-inputs.txt`, `tests/api/api.test.js` › _persistence across restart_ |
| M4 | Accessibility/compatibility and regression checks | `quality/m4-e2e-cross-browser.txt`, `quality/m5-e2e.txt`, CI runs on GitHub |
| M4 | Verified security controls | `security/m4-security-verification.txt`, `tests/api/security.test.js` |
| M4 | Business-rule test | `tests/api/business-rules.test.js` (all 16 transitions, hand-calculated MTTA/MTTR) |
| M4 | Insufficient-evidence diagnosis | `diagnosis/m4-insufficient-evidence.txt`, [m4-insufficient-evidence.md](../docs/diagnosis/m4-insufficient-evidence.md) |
| M4 | Open defects and next actions | [defects.md](../docs/defects.md) |
| M5 | Tested setup; reproducible J1–J3 | `setup/m5-fresh-setup.txt`, `ui/m5-*`, `quality/m5-axe.json` |

## Lighthouse

Lighthouse 12, Chrome headless, against `npm start` on a freshly seeded database. Signed-in pages were run with the `omar` session cookie, the sign-in page without one.

```bash
npx lighthouse@12 http://localhost:3000/services.html --preset=desktop \
  --extra-headers='{"Cookie":"sre.sid=…"}' \
  --only-categories=performance,accessibility,best-practices,seo \
  --output=html --output-path=evidence/lighthouse/m5-services-desktop.report.html
```

| Page | Performance (mobile / desktop) | Accessibility | Best practices | SEO |
| --- | --- | --- | --- | --- |
| Sign in | 100 / 100 | 100 | 96 (expected 401 from the session probe) | 100 |
| Incidents | 100 / 100 | 100 | 100 | 100 |
| Incident | 99 / 100 | 100 | 100 | 100 |
| Report | 100 / 100 | 100 | 100 | 100 |
| Services | 98 / 100 | 100 | 100 | 100 |

Before the M5-1 fix, desktop performance was 77–85 because of layout shift; see `diagnosis/m5-layout-shift.txt`.

## Naming

`<milestone>-<journey or topic>-<what>.<ext>`, for example `m3-j2-post-201.txt` or `m5-375-08-j2-sev1-rule.png`.
