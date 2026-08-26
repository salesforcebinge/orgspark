# orgspark

![orgspark — an avalanche of org metadata, met with a checklist](docs/assets/orgspark-banner.png)

**Judgment where scanners stop.**

orgspark is a zero-install org assessment for Salesforce — a static web page that turns your org's metadata into an architect-grade verdict: what's healthy, what's debt, what to fix first, and *why*, with every rule traceable to documented Salesforce guidance. Scanners tell you what exists. orgspark tells you whether it was built right — **the grounded first pass**, equally clear about what it *couldn't* judge (runtime behavior, data volumes, business intent), so a verdict is never mistaken for the last word.

**Live app:** https://salesforcebinge.github.io/orgspark/

## Why trust it

The whole design starts from one constraint: **your org's data never leaves your browser tab.**

- **No servers.** A static page on GitHub Pages. Parsing, rules, scoring, report rendering — all of it runs client-side. There is nothing to upload to, and a strict Content-Security-Policy blocks every network destination except your own org and (only if you opt in) the Anthropic API.
- **Read-only, always.** The evidence script only describes and retrieves. The live connection asks for read scopes through your own External Client App with PKCE. Nothing is ever written to your org.
- **Setup and metadata only.** orgspark never reads your business records — no accounts, no contacts, no deals. Field *definitions*, yes; field *contents*, never.
- **Session stays in the tab.** Tokens and the session snapshot live in `sessionStorage` — they die when the tab closes. Raw files are never stored anywhere.
- **Sandbox first.** Connect a sandbox that mirrors production. The assessment reads metadata either way, but that's the right habit.
- **Every claim is testable.** The entire engine self-tests in your browser (`selftest.html`) — the same suite that gates every commit.

## What you get

- **The Dangeometer** — a deterministic vitals scorecard with a plain-language verdict (Healthy → Critical), built from **79 grounded checks** across security & visibility, code quality, automation, data model, performance, adoption friction, and governance.
- **A full census, greens included.** Every audited component — Apex classes, triggers, flows, validation rules, objects & OWD, custom objects with their data-model shape (fields, VRs, flows, external IDs) and a reuse baseline, profiles & permission sets (with permission-set-*group* resolution), sharing rules, layouts, scheduled jobs, Experience sites, endpoints, packages, licenses, record volumes and more — gets its own row and its own verdict: ✅ OK, 🟡 Watch, or 🔴 Fix. Healthy components are listed, not hidden — an assessment that only shows problems can't prove it looked.
- **Agentforce, assessed — if you have it.** Orgs with agents get a census and graph checks for bots, planners, topics and actions: dormant agents with no active version, topics no planner can reach, actions nothing invokes, broken references — plus run-as-user disclosure per the Well-Architected agent lens. No agents in your org? The section simply never appears — orgspark reports what exists, not what's fashionable. (No other free tool judges the agent layer either way.)
- **Well-Architected pillar scores** — findings roll up to the Salesforce Well-Architected tree, scored per pillar with the formula in the open.
- **The workbook (.xlsx)** — a 30+ sheet assessment bible: executive dashboard, findings, priority matrix, De-Mutation Plan, the complete census, and a **Method & Validation sheet** documenting how every verdict is grounded. Rendered in-app before you download; byte-identical to the file.
- **The report (.html)** — self-contained, offline-safe, shareable; print it and it's your PDF.
- **A De-Mutation Plan** — the prioritized backlog as CSV (generic or Jira-shaped), plus `findings.json` / `signals.json` so your next run can compute a delta against this one.

## The rules behind the verdicts

Three doctrines separate orgspark from a scanner, and all three are visible in the output:

1. **Every rule declares its basis — in four honest tiers.** The provenance ledger (currently **70 rules**) sorts each into *documented* (the cited Salesforce source fixes the actual rule/threshold), *documented-principle* (the practice is documented but the exact number is a practitioner default — because Salesforce guidance is often principle-based), *opinionated* (a practitioner heuristic, admitted and tunable), and *doctrine* (how orgspark reports). Nothing dresses an opinion as a documented threshold. It renders as the Method & Validation sheet — and the tier now shows as a **Basis** column on the Findings and Exec Summary too, so a documented platform rule reads distinct from a heuristic at the point you actually read (Basis is independent of Priority: an urgent finding can still be a practitioner call). When someone asks your assessment "says who?", this is the answer.
2. **No data ≠ healthy.** Checks without evidence report *not assessed*, never silently green. The org's full metadata surface is diffed against what the engine actually judges, and the remainder is named in an **Unassessed Surface** list — OmniStudio, runtime performance, whatever the engine can't yet see. Silence always means *unassessed*, never *fine*.
3. **Source fidelity.** Findings ingested from other tools are preserved and cited verbatim — orgspark's verdicts sit beside them, never overwrite them. And a demo run can never bleed into a real org's results.

One more rule, mechanical and non-negotiable: **the review gate.** Draft findings must pass your keep/kill review before any report renders. Killed findings stay visible in a transparency log. The human owns the truth.

## Three ways in

1. **Evidence script (recommended).** A copy-paste, read-only `sf` CLI script that *describes your org first*, shows you every metadata type it found, builds a `package.xml` from what your org actually contains, and asks before retrieving. Drag the resulting folder into the page. **43 setup queries**, zero writes.
2. **Live connect.** Point the page at your My Domain with your own External Client App (OAuth PKCE). One click runs the full scan — code, flows, validation rules, plus a **42-call setup census** — with the exact call count shown before anything runs.
3. **Bring exports you already have.** orgspark ingests **Org Check** exports (the tool Salesforce points to since Optimizer's retirement), **Salesforce Code Analyzer** SARIF, and **sfdx-hardis** monitoring reports — and adds the judgment layer on top. If you already run those tools, your evidence is already collected.

No CLI, no org, just curious? The bundled **sample org** runs the entire pipeline in one click.

## The AI layer (optional, consent-gated)

The deterministic floor needs no AI at all. On top of it, two lanes — one judgment standard:

- **Bring your own key.** Paste your Anthropic API key (it stays in this tab, talks only to Anthropic) and run the architecture-fitness deep pass per domain — every call preceded by a consent dialog showing the exact payload, token count, and worst-case cost, every finding adversarially verified, and everything returns through the review gate.
- **Judgment pack.** No key? Download a self-contained pack — the open reuse-vs-rebuild rubric, your census data, and instructions — and run the identical judgment on the claude.ai subscription you already have. Verdicts paste back into the census only after your explicit approval.

An audit log (`runlog.json`) records every AI call and its cost. No key, no calls, no exceptions.

## An org is thousands of decisions frozen in metadata

Objects, fields, flows, agents, sharing rules, code, layouts, permissions — every one is a choice someone made, and most were never revisited. orgspark judges a growing slice of that surface today. The slice it *doesn't* yet judge isn't hidden — it's named, per org, in the **Unassessed Surface**: silence there always means *unassessed, never healthy*. That list is also the honest map of where the judgment goes next. The engine was built to grow into it. This is version one of a long idea.

That idea began as a theory — a piece on the [Galton board](https://medium.com/salesforce-binge/the-galton-board-a-19th-century-machine-teaching-21st-century-salesforce-architecture-5baea774db45), on how an org's shape is set by thousands of small decisions. The earliest and heaviest of them is the **data model** — which is why judging objects and fields is the part orgspark looks at hardest.

## Standing on shoulders

orgspark deliberately rides the ecosystem instead of rebuilding it: Org Check and [Nicolas Vuillamy](https://www.linkedin.com/in/nicolas-vuillamy/)'s [sfdx-hardis](https://github.com/hardisgroupcom/sfdx-hardis) collect brilliantly, Code Analyzer lints deeply, Scale Center watches runtime continuously — orgspark ingests what they produce and adds the layer none of them claim: architecture-fitness judgment with documented provenance. A nod to [Christopher Ramm](https://www.linkedin.com/in/cramm/)'s [OrgPulse](https://github.com/rammc/orgpulse), whose delivery model (open, client-side, bring-your-own-AI) validated this one — and to [Johann Furmann](https://www.linkedin.com/in/johann-furmann/)'s CleanForce, working the remediation side of the same mountain: orgspark assesses, cleaners clean, orgs win.

## Development

No build step, no dependencies. Serve the repo root and open `index.html`:

```bash
python3 -m http.server 8080
```

- `selftest.html` — the full engine test suite, in your browser
- `node tools/node-selftest.mjs` — the same suite, scriptable
- `tools/compile-config.py` — regenerates `config/*.json` from the YAML source of truth (dev-only)

Every parser format and platform behavior in the engine was verified against live orgs or primary documentation before shipping — the provenance ledger is the paper trail.

## License

MIT. Built by [Sheshant Kashyap](https://www.linkedin.com/in/sheshantkashyap/) (Shay) — a [Salesforce Binge](https://salesforcebinge.com) project, built in the open, on personal time, for the community.
