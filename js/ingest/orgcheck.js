// orgspark parser: OrgCheck-style CSV -> signals envelope (generic adapter).
// Port of orgscope parsers/orgcheck_parser.py — behavior-identical,
// golden-tested against fixtures/expected-signals-orgcheck.json.

import { parseCSVObjects } from "./csv.js";

const CATEGORY_MAP = [
  [["unused field", "field usage", "custom field"], ["DM", "DM-02", "unused_field"]],
  [["duplicate", "data quality"], ["DM", "DM-03", "data_quality"]],
  [["storage", "ldv", "large data"], ["DM", "DM-04", "ldv"]],
  [["profile", "permission set"], ["SV", "SV-02", "permission_model"]],
  [["sharing", "owd", "role"], ["SV", "SV-03", "sharing"]],
  [["mfa", "auth"], ["SV", "SV-01", "auth"]],
  [["api version", "deprecat"], ["IA", "IA-05", "api_version_debt"]],
  [["workflow", "process builder", "flow", "automation"], ["CD", "CD-01", "automation_debt"]],
  [["apex", "class", "trigger"], ["CD", "CD-02", "apex_quality"]],
  [["test", "coverage"], ["CD", "CD-03", "test_quality"]],
  [["dashboard", "report"], ["AD", "AD-04", "stale_reporting"]],
  [["layout", "record type"], ["DM", "DM-05", "layout_sprawl"]],
];
const DEFAULT_MAP = ["SG", "SG-05", "org_signal"];

const SEV_NORMALISE = {
  critical: "high", high: "high", med: "medium", medium: "medium",
  warn: "medium", warning: "medium", low: "low", info: "low",
};

const DEFAULT_COLS = {
  category: "category", name: "name", detail: "detail",
  severity: "severity", location: "location",
};

function classify(category, name) {
  const hay = `${category} ${name}`.toLowerCase();
  for (const [keywords, mapping] of CATEGORY_MAP) {
    if (keywords.some((k) => hay.includes(k))) return mapping;
  }
  return DEFAULT_MAP;
}

export function parse(text, { org = "UNKNOWN-ORG", artifact = "export.csv", cols = {} } = {}) {
  const c = { ...DEFAULT_COLS, ...cols };
  const signals = [];
  parseCSVObjects(text).forEach((row, idx) => {
    const i = idx + 1;
    const category = (row[c.category] ?? "").trim();
    const name = (row[c.name] ?? "").trim();
    const detail = (row[c.detail] ?? "").trim();
    const severity = (row[c.severity] ?? "").trim().toLowerCase();
    const location = (row[c.location] ?? "").trim();
    const [domain, subdomain, stype] = classify(category, name);
    signals.push({
      id: `SIG-OC-${String(i).padStart(4, "0")}`,
      domain,
      subdomain,
      type: stype,
      title: (name || category || "org signal").slice(0, 120),
      detail,
      metric: { value: 1, unit: "items" },
      raw_severity: SEV_NORMALISE[severity] ?? "medium",
      evidence: {
        source: "orgcheck",
        artifact,
        ref: location || `row ${i}`,
        rule: category,
      },
    });
  });
  return {
    meta: {
      org,
      generated: new Date().toISOString(),
      orgscope_version: "0.1",
      sources: ["orgcheck"],
    },
    signals,
  };
}
