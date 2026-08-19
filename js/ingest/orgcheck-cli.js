// orgspark — Org Check CLI-plugin facade. The @orgcheck sf plugin's --csv-file
// writes ONE file with every table concatenated (format verified from source,
// 2026-08-17): per table a "Table: {label}" line, a blank line, a header row,
// data rows, a blank line. Score columns export as `Score` + `Reasons`, where
// Reasons is a JSON-stringified array of rule DESCRIPTION strings.
// We lift only the scored rows — the items Org Check itself flagged.

import { parseCSVRecords } from "./csv.js";

const basename = (p) => p.split("/").pop();

function sig(n, domain, subdomain, stype, title, detail, sev, path, ref, value = 1, unit = "items") {
  return {
    id: `SIG-OC-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value, unit },
    raw_severity: sev,
    evidence: { source: "orgcheck", artifact: basename(path), ref, rule: ref },
  };
}

// Table label → assessment domain (fallback SG). Kept coarse on purpose:
// the judgment layer refines; the facade just files evidence correctly.
const TABLE_DOMAIN = [
  [/apex|trigger|class|test/i, ["CD", "CD-02"]],
  [/flow|process|workflow|automation/i, ["CD", "CD-01"]],
  [/profile|permission|user|role|group/i, ["SV", "SV-09"]],
  [/field|object|record type|custom label|page layout/i, ["DM", "DM-02"]],
  [/report|dashboard|home page/i, ["AD", "AD-04"]],
  [/lightning|aura|visual|component|page/i, ["AD", "AD-02"]],
  [/api|connected|integration/i, ["IA", "IA-05"]],
];

function domainFor(label) {
  for (const [re, d] of TABLE_DOMAIN) if (re.test(label)) return d;
  return ["SG", "SG-01"];
}

// Does this text look like the CLI plugin's multi-table CSV?
export const matches = (text) => /^Table: /.test((text ?? "").trimStart());

export function parse(text, { org = "UNKNOWN-ORG", artifact = "orgcheck-cli.csv" } = {}) {
  const n = [1];
  const signals = [];
  const warnings = [];
  // Split into table sections on "Table: " lines.
  const sections = text.split(/^Table: /m).slice(1);
  for (const sec of sections) {
    const nl = sec.indexOf("\n");
    const label = sec.slice(0, nl).trim().replace(/ \(\d+\)$/, "");
    const body = sec.slice(nl + 1).replace(/^\s*\n/, "");
    let records;
    try {
      records = parseCSVRecords(body.split(/\n\s*\n/)[0]);
    } catch (e) {
      warnings.push(`orgcheck-cli: table '${label}' unparsable: ${e.message}`);
      continue;
    }
    if (records.length < 2) continue;
    const header = records[0];
    const scoreIdx = header.indexOf("Score");
    const reasonsIdx = header.indexOf("Reasons");
    const nameIdx = header.findIndex((h) => /^name( \(label\))?$/i.test(h));
    if (scoreIdx < 0 || reasonsIdx < 0) continue; // unscored table — inventory only
    const [domain, subdomain] = domainFor(label);
    for (const row of records.slice(1)) {
      const score = Number(row[scoreIdx]);
      let reasons = [];
      try { reasons = JSON.parse(row[reasonsIdx] || "[]"); } catch { reasons = row[reasonsIdx] ? [row[reasonsIdx]] : []; }
      if (!reasons.length || !(score > 0)) continue;
      const name = nameIdx >= 0 ? row[nameIdx] : "(unnamed)";
      signals.push(sig(n[0], domain, subdomain, "orgcheck_finding",
        `${label}: ${name} — ${reasons[0]}`,
        `Org Check flagged '${name}' (${label}): ${reasons.join("; ")}`,
        reasons.length >= 3 ? "high" : "medium", artifact, name, reasons.length, "reasons"));
      n[0] += 1;
    }
  }
  return {
    meta: { org, generated: new Date().toISOString(), orgscope_version: "0.4", sources: ["orgcheck"] },
    signals,
    warnings,
  };
}
