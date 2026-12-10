# Evidence index

Evidence for each milestone gate, grouped by kind. Every item should be reproducible: next to each screenshot or saved response, record the command, test or steps that produce it.

| Folder | What goes in it |
| --- | --- |
| `ui/` | Screenshots at 375 px and 1280 px: initial, filtered, empty, error and detail states |
| `http/` | Exported HAR files and saved `curl` requests and responses for each journey |
| `validation/` | Invalid inputs sent past the browser (with `curl`) and the 400 responses they produce |
| `quality/` | Test runs, axe and Lighthouse reports, CI runs used as regression evidence |
| `security/` | Requests and test output that verify each control in `docs/security.md` |
| `diagnosis/` | Before and after material for the M2 defect and the M4 insufficient-evidence case |

## Naming

`<milestone>-<journey or topic>-<what>.<ext>`, for example `m3-j2-post-201.txt` or `m1-incidents-375.png`.
