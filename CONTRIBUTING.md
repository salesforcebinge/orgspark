# Contributing to orgspark

orgspark is maintained solo and built in the open. A few conventions keep the
public repo clean and the live site (deployed from `main`) always stable.

## Branch model

- **`main` is sacred** — always green, always deployable. The live site deploys
  from it. Nothing lands here that hasn't passed the tests below.
- **One branch per unit of work**, typed by prefix:
  - `feat/…` a feature · `fix/…` a bug · `docs/…` docs · `chore/…` housekeeping
- **Squash-merge to `main`** — the branch can be messy; `main` gets one clean
  commit per feature, so its history reads like a changelog.
- **Conventional commit subjects** on the squash: `feat: …`, `fix: …`, `docs: …`.
- **Delete the branch after merge.** No stale branches.
- **Tag themed releases** (`v0.4.0`) when a batch ships.
- Trivial one-liners may go straight to `main`. The ceremony is for features.

## The gate (run before every merge to main)

```bash
node tools/node-selftest.mjs      # engine self-tests
# + the browser E2E harness
```

Green, then merge. Red, stay on the branch. `main` never breaks.

## No build step

Serve the repo root and open `index.html`. `config/*.json` is compiled from the
YAML source of truth via `tools/compile-config.py` (dev-only). Every parser
format and platform fact is verified against a live org or primary docs before
shipping — see `config/rule-provenance.json`.
