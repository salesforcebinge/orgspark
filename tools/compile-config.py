#!/usr/bin/env python3
"""
orgspark dev tool: compile the orgscope YAML configs into committed config/*.json.

The browser app ships no YAML parser — these JSON files are the runtime config.
Run manually whenever a source YAML changes, then commit the output:

    python3 tools/compile-config.py [--src ../orgscope]

Fails loud if any invariant breaks (same assertions the browser selftest re-checks).
"""
import argparse
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.dirname(HERE)
sys.path.insert(0, HERE)
import miniyaml  # noqa: E402


def die(msg):
    print(f"ERROR: {msg}", file=sys.stderr)
    sys.exit(1)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--src", default=os.path.join(REPO, "..", "orgscope"),
                    help="path to the orgscope repo (YAML source of truth)")
    args = ap.parse_args()
    src = os.path.abspath(args.src)
    out_dir = os.path.join(REPO, "config")
    os.makedirs(out_dir, exist_ok=True)

    scorecard = miniyaml.load(os.path.join(src, "scorecard.yaml"))
    taxonomy = miniyaml.load(os.path.join(src, "taxonomy.yaml"))
    checks = miniyaml.load(os.path.join(src, "checks.yaml"))
    manifest = miniyaml.load(os.path.join(src, "facades", "assessment-manifest.yaml"))

    # Invariants (mirrors orgscope assess/selftest.py; the browser selftest re-asserts these)
    metrics = scorecard.get("metrics")
    if not isinstance(metrics, list) or len(metrics) <= 10:
        die("scorecard: expected a metrics list with >10 entries")
    domains = taxonomy.get("domains", {})
    if not {"SV", "CD", "PS"} <= set(domains):
        die("taxonomy: missing core domains")
    chk = checks.get("checks")
    req = {"id", "domain", "subdomain", "title", "detects", "source", "mode", "severity_hint"}
    if not (isinstance(chk, list) and len(chk) >= 60):
        die("checks: expected >=60 checks")
    if not all(set(c) == req for c in chk):
        die("checks: keyset drift")
    if len({c["id"] for c in chk}) != len(chk):
        die("checks: duplicate ids")
    if not {c["domain"] for c in chk} <= set(domains):
        die("checks: domain not in taxonomy")
    md, q = manifest.get("metadata", []), manifest.get("queries", [])
    if not (isinstance(md, list) and len(md) >= 30):
        die("manifest: expected >=30 metadata types")
    if not all({"type", "tier", "domain"} <= set(t) for t in md):
        die("manifest: metadata entry missing type/tier/domain")
    if not (q and all("SELECT" in x.get("soql", "") for x in q)):
        die("manifest: queries missing SOQL")

    outputs = {
        "scorecard.json": scorecard,
        "taxonomy.json": taxonomy,
        "checks.json": checks,
        "manifest.json": manifest,
    }
    for name, data in outputs.items():
        path = os.path.join(out_dir, name)
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh, indent=2, ensure_ascii=False)
            fh.write("\n")
        print(f"wrote {os.path.relpath(path, REPO)}")
    print("all invariants pass")


if __name__ == "__main__":
    main()
