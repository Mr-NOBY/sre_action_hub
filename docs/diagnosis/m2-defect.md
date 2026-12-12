# Defect M2-1: service lists are empty, so no incident can be reported

|              |                                                                                                                                            |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Found**    | 2026-12-11, while running the M2 journey script (`scripts/capture-m2.js`)                                                                  |
| **Severity** | High. J2 is blocked: a reporter can't choose a service, so the report form can never be submitted. The J1 service filter is also unusable. |
| **Affected** | `public/js/render/incidents.js` (service filter) and `public/js/render/report.js` (report form)                                            |
| **Status**   | Fixed in M2, with a lint rule and a browser check against regression                                                                       |

## 1. Symptom

The journey script failed when it tried to pick "Payments API" in the Incidents page's service filter:

```
locator.selectOption: Timeout 30000ms exceeded.
  - locator resolved to <select class="select" name="service" id="filter-service">…</select>
  - did not find some options
```

The data was not the problem: the browser console showed `GET /api/services -> 200` with 8 services.

## 2. Evidence before the fix

`node scripts/diagnose-m2-select.js before` signs in, opens both pages, and dumps each `<select>` after the client has rendered it. Full output: [`evidence/diagnosis/m2-defect-before-dom.txt`](../../evidence/diagnosis/m2-defect-before-dom.txt).

```
== filter page (#filter-service) ==
options: 1 (expected 9: placeholder + 8 services)
optgroups: 0 (expected 3)
stray text nodes: ["[object HTMLOptGroupElement],[object HTMLOptGroupElement],[object HTMLOptGroupElement]"]
```

The report form's `#report-service` showed exactly the same thing. The three team groups had become a single text node holding the string `[object HTMLOptGroupElement],…`. A `<select>` doesn't display text nodes, so the user just sees a list that contains only the placeholder.

Screenshots: `evidence/diagnosis/m2-defect-before-filter-select.png` and `m2-defect-before-report-select.png`.

## 3. Root cause

Both functions rebuilt the list like this:

```js
select.replaceChildren(
  h('option', { value: '' }, 'All services'),
  [...teams].map(([team, items]) => h('optgroup', …)), // ← an array
);
```

`Element.replaceChildren(...nodes)` takes nodes or strings as separate arguments. It does **not** flatten arrays. Any argument that isn't a `Node` is converted with `String()`, and `String([optgroup, optgroup, optgroup])` is `"[object HTMLOptGroupElement],[object HTMLOptGroupElement],[object HTMLOptGroupElement]"`.

The mistake was easy to make because our own `h()` helper _does_ flatten array children. Code that works when passed to `h()` silently breaks when passed to `replaceChildren()`. The other 17 calls happened to spread their arrays (`...items.map(…)`), which is why only these two failed.

## 4. Why nothing caught it earlier

- **The unit tests** cover the pure modules (`rules`, `derive`, `format`, `url`, the mock API), which have no DOM. The bug lives only in DOM code.
- **The static HTML hid it.** In M1 both selects had hard-coded `<option>`s. Until the client replaced them with broken content, the page looked right. While investigating this, the journey script's first regression check (`expect 9 options`) also passed too early: it matched the static options before `main.js` had run. So the check could not have caught the bug it was written for.

## 5. Fix

1. **One way to replace children.** `setChildren(el, ...children)` in `public/js/render/dom.js` flattens arrays and skips `null`/`false` the same way `h()` does. All 19 `replaceChildren` calls in the render modules now use it.
2. **Make the mistake impossible to reintroduce.** ESLint now rejects `replaceChildren` anywhere in `public/js` except inside `setChildren` ([`eslint.config.js`](../../eslint.config.js)). The guard's output on the original buggy line is in [`evidence/diagnosis/m2-defect-lint-guard.txt`](../../evidence/diagnosis/m2-defect-lint-guard.txt):
   ```
   2:1  error  'replaceChildren' is restricted from being used. Use setChildren() from
               public/js/render/dom.js; it flattens arrays (defect M2-1)
   ```
3. **Make the regression check meaningful.**
   - The hard-coded service options are removed from `index.html` and `report.html`, so the lists can only be filled by the client, from `GET /api/services`.
   - `main.js` sets `<body data-ready="true">` once the page's handlers are attached, and the journey script waits for it after every navigation.
   - The script asserts 3 groups and 9 options in both selects.

## 6. Evidence after the fix

`node scripts/diagnose-m2-select.js after` → [`evidence/diagnosis/m2-defect-after-dom.txt`](../../evidence/diagnosis/m2-defect-after-dom.txt):

```
== filter page (#filter-service) ==
options: 9 (expected 9: placeholder + 8 services)
optgroups: 3 (expected 3)
stray text nodes: []
== report page (#report-service) ==
options: 9 (expected 9: placeholder + 8 services)
optgroups: 3 (expected 3)
stray text nodes: []
```

`npm run capture:m2` completes all three journeys at 375 px and 1280 px, including the steps that pick a service. Each state is saved in `evidence/ui/m2-*`, and the axe scan reports 0 violations across all 30 states.

## 7. Reproducing

**On the current code (M3 onward).** The regression checks now run against the real server:

```bash
npm run lint       # the M2-1 ESLint rule
npm run test:e2e   # J1 and J2 assert 3 groups / 9 options in both service selects
```

To bring the defect back on purpose, edit `renderServiceFilter` in `public/js/render/incidents.js` and swap `setChildren(select, …)` for the original `select.replaceChildren(…)`, which takes the same arguments. Then `npm run lint` fails with the M2-1 rule, and the J1 test in `tests/e2e/journeys.spec.js` fails at the optgroup count.

**The original M2 scripts.** `scripts/diagnose-m2-select.js` and `scripts/capture-m2.js` drove the M2 client against its in-browser mock backend through a static file server. M3 replaced the mock with the real API, so the scripts were removed from `main`. They still run at the tag that produced this evidence:

```bash
git checkout m2 && npm ci
npm run serve:static                      # terminal 1
node scripts/diagnose-m2-select.js after  # terminal 2: prints the counts above
npm run capture:m2                        # all journeys + regression checks
```

## 8. Lessons

- When a project has its own DOM helper, every DOM write should go through it. Two APIs with almost the same contract are a trap.
- A regression check has to fail without the fix. This one passed against the static HTML until we removed the fallback options and waited for the page to be ready.
- The journey script and its readiness signal will become the Playwright e2e suite in M4.
