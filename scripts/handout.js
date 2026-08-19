// orgspark — "Get Your Data" script handout, generated from config/manifest.json.
// The evidence handshake: every block states WHAT it does, WHY orgspark needs
// it, its PREREQS, and the read-only guarantee — before the user runs anything.
// All commands are retrieve/query/analyze only; nothing ever writes to the org.

const API_VERSION = "67.0";

export function buildPackageXml(manifest) {
  const core = (manifest.metadata ?? []).filter((t) => t.tier === "core").map((t) => t.type).sort();
  const types = core.map((t) => `  <types>\n    <members>*</members>\n    <name>${t}</name>\n  </types>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<Package xmlns="http://soap.sforce.com/2006/04/metadata">\n${types}\n  <version>${API_VERSION}</version>\n</Package>\n`;
}

export function queryCommands(manifest, org = "YOUR-ORG") {
  return (manifest.queries ?? []).map((q) => ({
    id: q.id,
    command: `sf data query --query "${q.soql.replaceAll('"', '\\"')}" --target-org ${org} --result-format csv${q.api === "tooling" ? " --use-tooling-api" : ""} > orgspark-input/queries/${q.id}.csv`,
  }));
}

// One reviewable, read-only shell script that produces the orgspark-input/ folder.
export function buildScript(manifest, org = "YOUR-ORG") {
  const queries = queryCommands(manifest, org).map((q) => `echo "query: ${q.id}"\n${q.command} || echo "  ! query ${q.id} failed — continuing (the app will show it as no-data)"`).join("\n");
  return `#!/usr/bin/env bash
# orgspark data collection — READ-ONLY. Retrieves metadata + runs SOQL queries.
# Nothing in this script writes to your org. Review before running; that's the point.
# Prereqs: Salesforce CLI (sf) installed + authed: sf org login web --alias ${org}
#
# Usage:
#   ./get-orgspark-data.sh            full run (discover → review → retrieve → queries → scans)
#   ./get-orgspark-data.sh discover   discovery ONLY — builds orgspark-input/package-discovered.xml
#                                     and stops, so you can review it or retrieve it yourself
#                                     (e.g. in VS Code: sf project retrieve start --manifest ...)
set -uo pipefail
MODE="\${1:-full}"

mkdir -p orgspark-input/metadata orgspark-input/queries

# 1) Discover what metadata types THIS org actually has (describe — read-only)
#    WHY: a fixed type list under-retrieves every org that's grown past it.
#    Describe first, then retrieve what actually exists.
sf org list metadata-types --target-org ${org} --json > orgspark-input/metadata-types.json \\
  || echo "! describe failed — will fall back to the curated package.xml"

# 2) Build a package.xml FROM the discovery (falls back to the curated one).
#    Folder-based types (Report/Dashboard/Document/EmailTemplate) need per-folder
#    listing, so they are skipped here — everything else your org has goes in.
MANIFEST=package.xml
if [ -s orgspark-input/metadata-types.json ] && command -v python3 >/dev/null 2>&1; then
python3 - <<'PYEOF' && MANIFEST=orgspark-input/package-discovered.xml
import json, textwrap
d = json.load(open("orgspark-input/metadata-types.json"))
objs = d.get("result", {}).get("metadataObjects", [])
types = sorted(o["xmlName"] for o in objs if not o.get("inFolder"))
skipped = sorted(o["xmlName"] for o in objs if o.get("inFolder"))
tpl = "  <types>\\n    <members>*</members>\\n    <name>%s</name>\\n  </types>"
xml = ("<?xml version=\\"1.0\\" encoding=\\"UTF-8\\"?>\\n"
       "<Package xmlns=\\"http://soap.sforce.com/2006/04/metadata\\">\\n"
       + "\\n".join(tpl % t for t in types)
       + "\\n  <version>67.0</version>\\n</Package>\\n")
open("orgspark-input/package-discovered.xml", "w").write(xml)
print("")
print("Your org has %d retrievable metadata types — ALL of them are in the manifest:" % len(types))
print(textwrap.fill(", ".join(types), width=100, initial_indent="  ", subsequent_indent="  "))
print("  (skipped, folder-based: %s)" % ", ".join(skipped))
print("")
print("Manifest written to orgspark-input/package-discovered.xml — yours to keep.")
print("To retrieve it yourself (e.g. from VS Code):")
print("  sf project retrieve start --manifest orgspark-input/package-discovered.xml --target-org ${org} --target-metadata-dir orgspark-input/metadata --unzip")
PYEOF
fi

if [ "$MODE" = "discover" ]; then
  echo ""
  echo "Discovery-only mode: stopping here. Review orgspark-input/package-discovered.xml,"
  echo "then re-run this script without arguments for the full collection — or retrieve on your own."
  exit 0
fi

# Review gate: you just saw the list — confirm before the org-wide retrieve.
# (Non-interactive shells proceed automatically so CI/pipelines don't hang.)
if [ -t 0 ]; then
  printf "Retrieve these types from ${org} now? [Y/n] "
  read -r REPLY
  case "$REPLY" in n|N|no|NO) echo "Stopped before retrieve — nothing was pulled."; exit 0;; esac
fi

# 3) Metadata retrieve (discovered manifest when built; curated otherwise).
#    NOTE: works outside an SFDX project; the CLI extracts into a nested
#    metadata/unpackaged/unpackaged/ folder — that's normal, orgspark handles it.
#    If the full discovered retrieve is too large for one call, it auto-retries
#    with the curated core package.xml so you never leave empty-handed.
sf project retrieve start --manifest "$MANIFEST" --target-org ${org} \\
  --target-metadata-dir orgspark-input/metadata --unzip \\
  || { echo "! full retrieve failed — retrying with the curated core package.xml"; \\
       sf project retrieve start --manifest package.xml --target-org ${org} \\
         --target-metadata-dir orgspark-input/metadata --unzip \\
         || echo "! retrieve failed — check auth/org alias (partial data still assessable)"; }

# 4) Org queries → CSVs
#    WHY: signals metadata can't give — org-wide defaults, admin count, coverage,
#    packages, user/license hygiene, audit-trail churn.
${queries}

# 5) Org limits snapshot (read-only)
#    WHY: API/storage headroom — failures start the day a limit hits 100%.
sf org list limits --target-org ${org} --json > orgspark-input/queries/org_limits.json \\
  || echo "! limits skipped — org-limit checks will show as no-data"

#    Record COUNTS per object (numbers only, via Salesforce's purpose-built
#    endpoint — never record contents): the large-data-volume lens.
sf api request rest "/services/data/v61.0/limits/recordCount" --target-org ${org} > orgspark-input/queries/record_counts.json \\
  || echo "! record counts skipped — LDV checks will show as no-data"

# 6) OPTIONAL: Salesforce Code Analyzer → SARIF (deep code insight)
#    Prereq: sf plugins install code-analyzer   (v5; needs JDK 11+ for PMD)
sf code-analyzer run --workspace orgspark-input/metadata --output-file orgspark-input/code-analysis.sarif.json \\
  || echo "! code-analyzer skipped (plugin missing?) — code checks will show as no-data"

# 7) OPTIONAL: Lightning Flow Scanner → SARIF (flow-specific rules)
#    Prereq: sf plugins install lightning-flow-scanner
#    NOTE: flow scanner writes SARIF to stdout — the redirect below is required.
sf flow scan --directory orgspark-input/metadata --sarif > orgspark-input/flow-scan.sarif.json 2>/dev/null \\
  || echo "! flow-scanner skipped (plugin missing?) — optional"

echo ""
echo "Done. Drag the orgspark-input folder into orgspark."
`;
}

// The three input options, rendered on the Get Data step.
export const OPTIONS = [
  {
    key: "full",
    label: "Full picture (recommended) — metadata + queries + code scan",
    what: "One read-only script builds an orgspark-input/ folder: it DESCRIBES your org first, shows you the full list of metadata types it found, and only retrieves after you confirm — then runs the assessment queries as CSVs, snapshots org limits, and optionally runs Code Analyzer. A 'discover' mode stops after building package-discovered.xml so you can retrieve it yourself.",
    why: "Feeds every domain: sharing/permissions (metadata), org vitals (queries), code health (SARIF), reference integrity (cross-file scan). Describe-first means a grown org isn't under-retrieved.",
    prereqs: "Salesforce CLI installed + logged in (sf org login web). python3 for the discovery step (falls back to the curated package.xml without it). Optional: sf plugins install code-analyzer.",
  },
  {
    key: "sarif",
    label: "Code only — Salesforce Code Analyzer SARIF",
    what: "Scan your retrieved source with sf code-analyzer run --workspace . --output-file results.sarif — drag the SARIF in.",
    why: "Apex quality, code security (CRUD/FLS), performance. Config domains will honestly show as no-data.",
    prereqs: "sf CLI + code-analyzer plugin; source code on disk.",
  },
  {
    key: "orgcheck",
    label: "Config only — Org Check CSV export (no CLI)",
    what: "Install the free Org Check app (Salesforce Labs), open a health view, export CSV — drag it in.",
    why: "Unused fields, automation sprawl, permission model, API-version debt. Code domains show as no-data.",
    prereqs: "Org Check installed in the org (AppExchange / GitHub).",
  },
];
