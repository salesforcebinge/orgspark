// orgspark — sfdx-hardis facade. Ingests the fixed-column CSVs that
// `sf hardis:org:diagnose:*` and `sf hardis:lint:*` write to hardis-report/
// (column sets verified against the sfdx-hardis source, 2026-08-17):
//   lint-access-*.csv                    type, element, severity, severityIcon
//   lint-metadatastatus-*.csv            type, name, severity, severityIcon
//   lint-unusedmetadatas-*.csv           type, name
//   lint-missingattributes-*.csv         type, name
//   unused-ps-license-assignments-*.csv  Id, PermissionsSetLicense, User, Reason, severity, severityIcon
//   audit-trail-*.csv                    SetupAuditTrail fields + Suspect, SuspectReason, severity
//   legacy-api-calls-*.api-clients-*.csv CLIENT_IP, CLIENT_HOSTNAME, SFDX_HARDIS_COUNT, SFDX_HARDIS_REASON
// Coexistence, not competition: hardis collected it — orgspark judges it.

import { parseCSVObjects } from "./csv.js";

const basename = (p) => p.split("/").pop();

function sig(n, domain, subdomain, stype, title, detail, sev, path, ref, value = 1, unit = "items") {
  return {
    id: `SIG-H-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value, unit },
    raw_severity: sev,
    evidence: { source: "hardis", artifact: basename(path), ref, rule: ref },
  };
}

const SEV = (s) => (["error", "critical", "high"].includes((s ?? "").toLowerCase()) ? "high"
  : ["warning", "medium"].includes((s ?? "").toLowerCase()) ? "medium" : "low");

function hLintAccess(rows, path, n) {
  if (!rows.length) return [];
  const worst = rows.some((r) => SEV(r.severity) === "high") ? "high" : "medium";
  const s = sig(n[0], "SV", "SV-09", "permission_model",
    `${rows.length} metadata item(s) not covered by any profile/permission set`,
    `hardis lint:access — e.g. ${rows.slice(0, 5).map((r) => `${r.type} ${r.element}`).join(", ")}${rows.length > 5 ? "…" : ""}`,
    worst, path, "lint-access", rows.length);
  n[0] += 1;
  return [s];
}

function hMetadataStatus(rows, path, n) {
  const out = [];
  const flows = rows.filter((r) => /^flow/i.test(r.type ?? ""));
  const other = rows.filter((r) => !/^flow/i.test(r.type ?? ""));
  if (flows.length) {
    out.push(sig(n[0], "CD", "CD-01", "flow_inactive",
      `${flows.length} draft/inactive flow(s) (hardis)`,
      `e.g. ${flows.slice(0, 5).map((r) => r.name).join(", ")}${flows.length > 5 ? "…" : ""}`,
      "low", path, "lint-metadatastatus", flows.length, "flows"));
    n[0] += 1;
  }
  if (other.length) {
    const kinds = [...new Set(other.map((r) => r.type))].slice(0, 4).join(", ");
    out.push(sig(n[0], "CD", "CD-01", "inactive_metadata",
      `${other.length} inactive metadata item(s) shipped`,
      `${kinds} — e.g. ${other.slice(0, 5).map((r) => `${r.type}: ${r.name}`).join("; ")}`,
      "low", path, "lint-metadatastatus", other.length));
    n[0] += 1;
  }
  return out;
}

function hUnusedMetadata(rows, path, n) {
  if (!rows.length) return [];
  const s = sig(n[0], "DM", "DM-02", "unused_metadata",
    `${rows.length} unused metadata item(s)`,
    `hardis lint:unusedmetadatas — e.g. ${rows.slice(0, 5).map((r) => `${r.type}: ${r.name}`).join("; ")}`,
    "low", path, "lint-unusedmetadatas", rows.length);
  n[0] += 1;
  return [s];
}

function hMissingAttributes(rows, path, n) {
  if (!rows.length) return [];
  const s = sig(n[0], "SG", "SG-05", "metadata_undocumented",
    `${rows.length} item(s) missing descriptions`,
    `hardis lint:missingattributes — e.g. ${rows.slice(0, 5).map((r) => r.name).join(", ")}`,
    "low", path, "lint-missingattributes", rows.length, "fields");
  n[0] += 1;
  return [s];
}

function hPslAssignments(rows, path, n) {
  if (!rows.length) return [];
  const s = sig(n[0], "SG", "SG-01", "psl_waste",
    `${rows.length} unused permission-set-license assignment(s)`,
    `hardis diagnose:unusedlicenses — e.g. ${rows.slice(0, 5).map((r) => `${r.PermissionsSetLicense} → ${r.User}`).join("; ")}`,
    "medium", path, "unusedlicenses", rows.length, "seats");
  n[0] += 1;
  return [s];
}

function hAuditTrail(rows, path, n) {
  if (!rows.length) return [];
  const out = [sig(n[0], "SG", "SG-01", "setup_churn",
    `${rows.length} setup changes (hardis audit window)`,
    `hardis diagnose:audittrail export.`, "low", path, "audit-trail", rows.length, "changes")];
  n[0] += 1;
  const suspect = rows.filter((r) => String(r.Suspect ?? "").toLowerCase() === "true");
  if (suspect.length) {
    out.push(sig(n[0], "SV", "SV-07", "audit_sensitive",
      `${suspect.length} suspect setup change(s) flagged`,
      `e.g. ${suspect.slice(0, 5).map((r) => `${r.Action} (${r.Section ?? "?"})`).join("; ")}`,
      "medium", path, "audit-trail", suspect.length, "changes"));
    n[0] += 1;
  }
  return out;
}

function hLegacyApiClients(rows, path, n) {
  if (!rows.length) return [];
  const s = sig(n[0], "IA", "IA-05", "api_version_debt",
    `${rows.length} client(s) still calling legacy APIs`,
    `hardis diagnose:legacyapi — e.g. ${rows.slice(0, 5).map((r) => `${r.CLIENT_HOSTNAME || r.CLIENT_IP} (${r.SFDX_HARDIS_COUNT} calls)`).join("; ")}`,
    "medium", path, "legacyapi", rows.length, "clients");
  n[0] += 1;
  return [s];
}

const ROUTES = [
  [/^lint-access-/, hLintAccess],
  [/^lint-metadatastatus-/, hMetadataStatus],
  [/^lint-unusedmetadatas-/, hUnusedMetadata],
  [/^lint-missingattributes-/, hMissingAttributes],
  [/^unused-ps-license-assignments-/, hPslAssignments],
  [/^audit-trail-/, hAuditTrail],
  [/api-clients-.*\.csv$/, hLegacyApiClients],
];

// Is this file one of the hardis-report artifacts we understand?
export function matches(path) {
  const b = basename(path).toLowerCase();
  return b.endsWith(".csv") && (path.toLowerCase().includes("hardis-report/") || ROUTES.some(([re]) => re.test(b)));
}

export function parse(files, org = "UNKNOWN-ORG") {
  const n = [1];
  const signals = [];
  const warnings = [];
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const b = basename(f.path).toLowerCase();
    const route = ROUTES.find(([re]) => re.test(b));
    if (!route) {
      warnings.push(`hardis: unrecognized report '${b}' — skipped`);
      continue;
    }
    try {
      signals.push(...route[1](parseCSVObjects(f.text), f.path, n));
    } catch (e) {
      warnings.push(`hardis: failed on ${f.path}: ${e.message}`);
    }
  }
  return {
    meta: { org, generated: new Date().toISOString(), orgscope_version: "0.4", sources: ["hardis"] },
    signals,
    warnings,
  };
}
