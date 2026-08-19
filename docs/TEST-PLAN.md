# orgspark — Full-Flow Test Plan

Seven suites, ordered by risk. A–D and F–G run automated (Playwright, Chromium); E needs a human with a real org and key. Bugs get a numbered, severity-tagged list — nothing is fixed silently.

## A — State & session lifecycle
1. Sample → results → reload → restored to results; re-run sample → identical counts, zero duplication.
2. Sample → connect → live scan: sample state fully wiped, org label = My Domain, nothing SAMPLE-labeled survives.
3. Legacy sessionStorage snapshot (old version key) → ignored, never misread.
4. Oversized snapshot → silent memory-only fallback, no crash.
5. `signals.json` resume + `findings.json` delta re-upload paths.
6. Fresh tab = clean state.

## B — Navigation & gate integrity
7. Stepper: unearned steps disabled (with why-tooltips); earned steps clickable; correct after reload and mid-flow page hops.
8. Deep links (`#guide` `#how` `#about` `#connect`) land correctly; flow map redraws on arrival.
9. Review gate is unbypassable: no report without review; kills land in the transparency log; new drafts force re-review.

## C — Sample completeness (the seed manifest)
10. Every signal type the 101 seeded files should produce actually fires (~35 types across security, code, automation, data model, adoption, agents, volumes). Expected-but-silent = bug.
11. Workbook: every seeded sheet non-empty; Method & Validation row count = provenance rule count.
12. Downloads: xlsx = valid zip; report.html renders standalone offline; prompt/judgment packs carry the run's real data; CSVs and JSONs parse.

## D — Evidence doors, ugly inputs
13. Single-artifact drops (SARIF alone, Org Check CSV alone, one query CSV) → honest no-data coverage, never fake greens.
14. Malformed inputs (truncated XML, garbage CSV, empty files) → warnings, not crashes.
15. Discovery file alone → Unassessed Surface renders.

## E — Live org & AI (human, with checklist)
16. Fresh-login connect incl. MFA (twice), popup-blocked recovery, wrong-domain error, disconnect/reconnect.
17. Live scan: consent call-count accuracy, visible progress, honest feature-gated skips, re-scan idempotence, correct org label.
18. BYOK deep pass: consent payload/cost accuracy, adversarial verify, forced re-review; reuse pass; judgment pack; runlog totals.

## F — Visual & responsive
19. Screenshots at 1280 / 1440 / 2560 / 390 px: landing, all three results tabs, flow map, Guide, Connect — overflow/collision/stretch check.
20. Zero console errors on every page and transition.

## G — Content truth
21. Every number in the copy grep-verified against config (check count, provenance rules, live call count, query count, sheet counts). Stale claims are bugs.

**Order:** C → A → B → D → F → G automated in one run → bug list → Suite E (human) → one fix batch → full re-run.
