// orgspark — LIVE deep scan: the audit engine fed directly from the connected
// org over the Tooling REST API (verified live 2026-08-17: ApexClass/Trigger
// bodies are bulk-queryable; Flow.Metadata is fetchable per-Id only).
// Read-only by construction. Costs are counted and DISCLOSED before anything
// runs; per-flow fetches are capped and the cap is reported, never silent.
//
// Honest boundary (unchanged): Code Analyzer/PMD depth, profile/permission XML
// and the full cross-file dependency scan still need the Evidence script.

import { sfFetch } from "./oauth.js";
import * as audit from "../ingest/audit.js";
import { flowAudit, emptyInventory } from "../ingest/audit.js";
import { runProbeCensus, PROBE_CALLS } from "./probe-census.js";

const API = "v67.0";
export const FLOW_CAP = 200;
const CLASS_CAP = 500;

const tq = (soql) => `/services/data/${API}/tooling/query?q=${encodeURIComponent(soql)}`;

async function toolingAll(soql, cap = Infinity) {
  let url = tq(soql);
  const records = [];
  for (;;) {
    const page = await sfFetch(url);
    records.push(...(page.records ?? []));
    if (records.length >= cap || page.done || !page.nextRecordsUrl) break;
    url = page.nextRecordsUrl;
  }
  return records.slice(0, cap);
}

// ---- pure transforms (node-testable, no network) ----

function sig(n, domain, subdomain, stype, title, detail, sev, path, ref, value = 1, unit = "items") {
  return {
    id: `SIG-LS-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value, unit },
    raw_severity: sev,
    evidence: { source: "metadata", artifact: "live scan", ref, rule: ref },
  };
}

// Tooling Flow.Metadata (JSON) → the same signals the XML path produces:
// complexity via the shared core + missing fault paths on active DML elements.
export function flowJsonSignals(name, meta, n, inv = null) {
  const arr = (k) => (Array.isArray(meta?.[k]) ? meta[k] : []);
  const path = `live/flows/${name}.flow`;
  const audited = flowAudit({
    name, path,
    processType: meta?.processType ?? "",
    object: meta?.start?.object ?? "",
    recordTriggered: /^Record/.test(meta?.start?.triggerType ?? ""),
    status: meta?.status ?? "Active",
    counts: {
      dml: arr("recordCreates").length + arr("recordUpdates").length + arr("recordDeletes").length,
      lookups: arr("recordLookups").length,
      decisions: arr("decisions").length,
      loops: arr("loops").length,
      subflows: arr("subflows").length,
      actions: arr("actionCalls").length,
      assignments: arr("assignments").length,
      screens: arr("screens").length,
    },
  }, n);
  const out = audited.signals;
  const noFault = [];
  for (const k of ["recordCreates", "recordUpdates", "recordDeletes"]) {
    for (const el of arr(k)) if (!el.faultConnector) noFault.push(el.name ?? k);
  }
  if ((meta?.status ?? "Active") === "Active" && noFault.length) {
    audited.row.issues = [...audited.row.issues, `no fault path: ${noFault.join(", ")}`];
    audited.row.flag = "🔴 Fix";
    out.push(sig(n[0], "CD", "CD-01", "automation_debt",
      `Flow '${name}' has DML without a fault path`,
      `Active flow; DML element(s) ${noFault.join(", ")} have no faultConnector — silent failures.`,
      "high", path, name));
    n[0] += 1;
  }
  if (inv) inv.flows.push(audited.row);
  return out;
}

export function vrSignals(rows, n) {
  const out = [];
  const inactive = rows.filter((r) => String(r.Active) === "false");
  const noMsg = rows.filter((r) => String(r.Active) !== "false" && !(r.ErrorMessage ?? "").trim());
  if (inactive.length) {
    out.push(sig(n[0], "CD", "CD-01", "inactive_metadata",
      `${inactive.length} inactive validation rule(s)`,
      `e.g. ${inactive.slice(0, 5).map((r) => r.ValidationName).join(", ")} — archive or delete after review.`,
      "low", "live/validation-rules", "validation rules", inactive.length, "rules"));
    n[0] += 1;
  }
  if (noMsg.length) {
    out.push(sig(n[0], "CD", "CD-01", "vr_complexity",
      `${noMsg.length} active validation rule(s) without an error message`,
      `Users see an unexplained save failure. e.g. ${noMsg.slice(0, 5).map((r) => r.ValidationName).join(", ")}`,
      "medium", "live/validation-rules", "validation rules", noMsg.length, "rules"));
    n[0] += 1;
  }
  return out;
}

// ---- orchestration ----

// Cheap COUNT() pass so the user can consent to the real cost before anything heavy runs.
export async function deepScanCounts() {
  // ApexClass exists in every org — if THIS count fails, the connection is
  // broken: fail loudly instead of showing a "0 of everything" consent.
  const classes = (await sfFetch(tq("SELECT COUNT() FROM ApexClass WHERE NamespacePrefix = null"))).totalSize ?? 0;
  const cnt = async (soql) => {
    try { return (await sfFetch(tq(soql))).totalSize ?? 0; } catch { return 0; }
  };
  const triggers = await cnt("SELECT COUNT() FROM ApexTrigger WHERE NamespacePrefix = null");
  const flows = await cnt("SELECT COUNT() FROM Flow WHERE Status = 'Active' AND ManageableState = 'unmanaged'");
  const vrs = await cnt("SELECT COUNT() FROM ValidationRule WHERE NamespacePrefix = null");
  const flowsFetched = Math.min(flows, FLOW_CAP);
  // bulk queries paginate ~200/page; flows cost one call each; + the setup census probes.
  const calls = 4 + Math.ceil(Math.min(classes, CLASS_CAP) / 200) + Math.ceil(triggers / 200) + flowsFetched + 1 + PROBE_CALLS;
  return { classes, triggers, flows, flowsFetched, vrs, calls, classCap: CLASS_CAP, flowCap: FLOW_CAP };
}

// Returns a signals envelope (sources: ["metadata"]) built live from the org.
export async function runDeepScan(org, onStatus) {
  const warnings = [];
  const n = [1];
  const signals = [];

  onStatus?.("Live scan: fetching Apex classes…");
  const classes = await toolingAll(
    "SELECT Name, Body FROM ApexClass WHERE NamespacePrefix = null ORDER BY Name", CLASS_CAP);
  onStatus?.(`Live scan: ${classes.length} classes — fetching triggers…`);
  const triggers = await toolingAll(
    "SELECT Name, Body FROM ApexTrigger WHERE NamespacePrefix = null ORDER BY Name");
  const files = [
    ...classes.filter((c) => c.Body).map((c) => ({ path: `live/classes/${c.Name}.cls`, text: c.Body })),
    ...triggers.filter((t) => t.Body).map((t) => ({ path: `live/triggers/${t.Name}.trigger`, text: t.Body })),
  ];
  const auditEnv = audit.parse(files, org);
  signals.push(...auditEnv.signals);
  const inventory = auditEnv.inventory ?? emptyInventory();

  onStatus?.("Live scan: listing active flows…");
  const flowList = await toolingAll(
    "SELECT Id, MasterLabel FROM Flow WHERE Status = 'Active' AND ManageableState = 'unmanaged' ORDER BY MasterLabel");
  const toFetch = flowList.slice(0, FLOW_CAP);
  if (flowList.length > FLOW_CAP) {
    warnings.push(`live scan: ${flowList.length} active flows — first ${FLOW_CAP} scanned (per-flow API cost), rest skipped`);
  }
  let i = 0;
  for (const f of toFetch) {
    i += 1;
    if (i % 10 === 0) onStatus?.(`Live scan: flows ${i}/${toFetch.length}…`);
    try {
      const rec = (await sfFetch(tq(`SELECT Id, MasterLabel, Metadata FROM Flow WHERE Id = '${f.Id}'`))).records?.[0];
      if (rec?.Metadata) signals.push(...flowJsonSignals(rec.MasterLabel ?? f.MasterLabel, rec.Metadata, n, inventory));
    } catch (e) {
      warnings.push(`live scan: flow '${f.MasterLabel}' failed: ${e.message}`);
    }
  }

  onStatus?.("Live scan: validation rules…");
  try {
    const vrs = await toolingAll(
      "SELECT ValidationName, Active, ErrorMessage FROM ValidationRule WHERE NamespacePrefix = null");
    signals.push(...vrSignals(vrs, n));
    for (const r of vrs) {
      const issues = [];
      if (String(r.Active) === "false") issues.push("inactive");
      else if (!(r.ErrorMessage ?? "").trim()) issues.push("no error message");
      inventory.validationRules.push({
        name: r.ValidationName, object: "", active: String(r.Active) !== "false",
        formulaFunctions: null, hasMessage: !!(r.ErrorMessage ?? "").trim(),
        issues, flag: issues.length ? "🟡 Watch" : "✅ OK",
      });
    }
  } catch (e) {
    warnings.push(`live scan: validation rules failed: ${e.message}`);
  }

  // The probe census — describe-first ideology for the live path.
  const census = await runProbeCensus(onStatus);
  signals.push(...census.signals);
  warnings.push(...census.warnings);
  Object.assign(inventory, census.inventory);

  onStatus?.(`Live scan done: ${signals.length} signals from ${files.length} code files + ${toFetch.length} flows + setup census.`);
  return {
    meta: { org, generated: new Date().toISOString(), orgscope_version: "0.4", sources: ["metadata"] },
    signals,
    warnings: [...auditEnv.warnings ?? [], ...warnings],
    inventory,
  };
}
