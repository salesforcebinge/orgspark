// orgspark parser: reference-integrity scan — the novel cross-file checks no
// other open tool does. Port of orgscope parsers/dependency_parser.py:
//   1. Orphaned managed-package refs (NS__ where the package isn't installed)
//   2. Stale API-name refs (custom object not in the org's schema)
//   3. Hardcoded IDs in Flows (Code Analyzer covers Apex, not flows)
// Each check needs authoritative context (a queries/ CSV); when the context is
// missing the check is SKIPPED (reported), never guessed.

import { parseCSVObjects } from "./csv.js";

// NS__Object__c (two "__" segments) => group 1 is the package namespace.
const NS_REF = /\b([A-Za-z][A-Za-z0-9]*)__[A-Za-z][A-Za-z0-9]*__(?:c|r|e|mdt|x|b|Share|History|Feed|Tag)\b/g;
// Standalone custom object ref (one "__c") — \b stops it matching the
// object-part of a namespaced ref.
const CUSTOM_OBJ = /\b([A-Za-z][A-Za-z0-9]*__c)\b/g;
// 18-char Salesforce ID starting with 0.
const FLOW_ID = /\b0[a-zA-Z0-9]{17}\b/g;
const SCAN_EXT = [".cls", ".trigger", ".flow", ".flow-meta.xml"];

const basename = (p) => p.split("/").pop();

function sig(n, domain, subdomain, stype, title, detail, sev, ref, conf = "medium") {
  return {
    id: `SIG-DEP-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value: 1, unit: "refs" },
    raw_severity: sev,
    confidence: conf,
    evidence: { source: "dependency", artifact: basename(ref), ref, rule: stype },
  };
}

function loadCsvSet(files, suffix, extract) {
  const f = files.find((x) => x.path.endsWith(suffix));
  if (!f) return null; // unknown → can't judge; check will be skipped
  const out = new Set();
  for (const row of parseCSVObjects(f.text)) {
    const v = extract(row);
    if (v) out.add(v);
  }
  return out;
}

// files: [{ path, text }] for the whole input dir (metadata/** + queries/*).
// Returns { signals, skipped }.
export function scan(files) {
  const hasMetaDir = files.some((f) => f.path.includes("metadata/"));
  const installed = loadCsvSet(files, "queries/installed_packages.csv",
    (r) => ((r["SubscriberPackage.NamespacePrefix"] ?? r.NamespacePrefix ?? "").trim()));
  const known = loadCsvSet(files, "queries/owd.csv",
    (r) => ((r.QualifiedApiName ?? "").trim()));

  const n = [1];
  const signals = [];
  const skipped = [];
  if (installed === null) skipped.push("orphaned-package (no installed_packages.csv)");
  if (known === null) skipped.push("stale-api-name (no owd.csv)");

  const scanFiles = files
    .filter((f) => (hasMetaDir ? f.path.includes("metadata/") : true))
    .filter((f) => SCAN_EXT.some((e) => f.path.endsWith(e)))
    .sort((a, b) => (a.path < b.path ? -1 : 1));

  for (const f of scanFiles) {
    const text = f.text;
    const isFlow = f.path.endsWith(".flow") || f.path.endsWith(".flow-meta.xml");

    if (installed !== null) {
      const seen = new Set();
      for (const m of text.matchAll(NS_REF)) {
        const ns = m[1];
        if (installed.has(ns) || seen.has(ns)) continue;
        seen.add(ns);
        signals.push(sig(n[0], "CD", "CD-04", "orphaned_package",
          `Reference to uninstalled package '${ns}__' in ${basename(f.path)}`,
          `'${ns}__' namespace is referenced but the package is NOT installed — breaks at runtime.`,
          "high", f.path, "high"));
        n[0] += 1;
      }
    }

    if (known !== null) {
      const seen = new Set();
      for (const m of text.matchAll(CUSTOM_OBJ)) {
        const obj = m[1];
        if (known.has(obj) || seen.has(obj)) continue;
        seen.add(obj);
        signals.push(sig(n[0], "CD", "CD-04", "stale_api_ref",
          `Reference to unknown object '${obj}' in ${basename(f.path)}`,
          `'${obj}' is referenced but not found in the org's object schema — renamed/removed? (heuristic).`,
          "medium", f.path, "medium"));
        n[0] += 1;
      }
    }

    if (isFlow) {
      const seen = new Set();
      for (const m of text.matchAll(FLOW_ID)) {
        const idv = m[0];
        if (seen.has(idv)) continue;
        seen.add(idv);
        signals.push(sig(n[0], "CD", "CD-02", "hardcoded_id",
          `Hardcoded ID ${idv.slice(0, 6)}… in flow ${basename(f.path)}`,
          `Flow hardcodes ID ${idv} — breaks across orgs (RecordType/Profile/Queue IDs differ per org).`,
          "medium", f.path, "medium"));
        n[0] += 1;
      }
    }
  }
  return { signals, skipped };
}

export function parse(files, org = "UNKNOWN-ORG") {
  const { signals, skipped } = scan(files);
  return {
    meta: {
      org,
      generated: new Date().toISOString(),
      orgscope_version: "0.4",
      sources: ["dependency"],
    },
    signals,
    warnings: skipped.map((s) => `dependency check skipped — ${s}`),
  };
}
