// orgspark ingest orchestrator — port of orgscope run.py for an in-browser
// file set. Routes artifacts to parsers, merges everything into one valid
// signals envelope, re-ids globally (SIG-NNNN), unions sources.

import * as codeAnalyzer from "./code-analyzer.js";
import * as orgcheck from "./orgcheck.js";
import * as orgcheckCli from "./orgcheck-cli.js";
import * as hardis from "./hardis.js";
import * as metadata from "./metadata.js";
import * as query from "./query.js";
import * as dependency from "./dependency.js";
import { buildUnassessed } from "../assess/census-builders.js";
import * as audit from "./audit.js";

const basename = (p) => p.split("/").pop();

// If every file shares a leading directory chain (a dragged-in folder), strip
// it so the facade layout (metadata/ + queries/) is detected at the top level.
export function stripCommonRoot(files) {
  if (!files.length) return files;
  const firstSeg = (p) => p.split("/")[0];
  for (;;) {
    const seg = firstSeg(files[0].path);
    if (seg === "metadata" || seg === "queries") return files;
    if (!files.every((f) => f.path.includes("/") && firstSeg(f.path) === seg)) return files;
    files = files.map((f) => ({ ...f, path: f.path.slice(seg.length + 1) }));
  }
}

function detectLoose(path) {
  const p = path.toLowerCase();
  if (p.endsWith(".csv")) return "orgcheck";
  if (p.endsWith(".sarif") || p.endsWith(".sarif.json") || p.endsWith(".json")) return "code-analyzer";
  return null;
}

// Merge several signal envelopes (uploaded artifacts + live org vitals) into
// one, with the global SIG-NNNN re-id and a source union.
export function mergeInventories(envelopes) {
  const inv = {};
  let any = false;
  for (const env of envelopes.filter(Boolean)) {
    const i = env.inventory;
    if (!i) continue;
    for (const [k, v] of Object.entries(i)) {
      if (!Array.isArray(v) || !v.length) continue;
      any = true;
      (inv[k] ??= []).push(...v);
    }
  }
  return any ? inv : null;
}

// After any merge: diff the discovered surface against what we judge and
// name the remainder — silence must read as UNASSESSED, never healthy.
function finalizeInventory(inventory) {
  const extraSignals = [];
  if (inventory && (inventory.discoveredTypes?.length || inventory.packages?.length)) {
    const un = buildUnassessed(inventory.discoveredTypes, inventory.packages);
    if (un.length) inventory.discoveredUnassessed = un;
  }
  // Dormant async classes: cross-reference audited Batchable/Schedulable/
  // Queueable classes against visible job activity. Honest window: completed
  // AsyncApexJob rows purge after ~7 days, so absence means "no VISIBLE
  // activity", never "unused for a year". Runs only when the evidence exists.
  if (inventory?.asyncRuns && inventory.apexClasses?.length) {
    const ran = new Set(inventory.asyncRuns.map((r) => r.nm).filter((x) => x && x !== "__evidence__"));
    const scheduled = new Set((inventory.scheduledJobs ?? []).map((r) => r.name));
    const dormant = [];
    for (const c of inventory.apexClasses) {
      if (c.asyncType && !c.isTest && !ran.has(c.name) && !scheduled.has(c.name)) {
        c.issues.push(`${c.asyncType} with no visible job activity (~7-day history) — verify schedules before retiring`);
        if (c.flag === "✅ OK") c.flag = "🟡 Watch";
        dormant.push(c.name);
      }
    }
    if (dormant.length) {
      extraSignals.push({
        domain: "CD", subdomain: "CD-02", type: "async_dormant",
        title: `${dormant.length} async Apex class(es) with no visible job activity`,
        detail: `Batchable/Schedulable/Queueable classes with no queued, scheduled or recent jobs: ${dormant.slice(0, 8).join(", ")}${dormant.length > 8 ? "…" : ""}. AsyncApexJob history only spans ~7 days — verify schedules and release cadence before retiring.`,
        metric: { value: dormant.length, unit: "classes" },
        raw_severity: "low",
        evidence: { source: "query", artifact: "async_runs", ref: "AsyncApexJob", rule: "async_dormant" },
      });
    }
  }
  // Record-change automation stack: triggers + workflow rules + record-
  // triggered flows on the same object. Order guarantees only exist WITHIN
  // flows — a tall mixed stack is order-of-execution debt.
  if (inventory) {
    const stack = {};
    const addTo = (obj, kind, name2) => {
      if (!obj || obj === "unknown") return;
      (stack[obj] ??= []).push(`${kind}:${name2}`);
    };
    for (const t of inventory.triggers ?? []) addTo(t.object, "trigger", t.name);
    for (const w of inventory.processAutomation ?? []) if (w.type === "Workflow Rule") addTo(w.object, "workflow", w.name);
    for (const f of inventory.flows ?? []) if (f.recordTriggered && (f.status ?? "Active") === "Active") addTo(f.object, "flow", f.name);
    for (const [obj, items] of Object.entries(stack).sort()) {
      const families = new Set(items.map((x) => x.split(":")[0]));
      if (items.length > 3) {
        extraSignals.push({
          domain: "CD", subdomain: "CD-01", type: "automation_stack",
          title: `${obj}: ${items.length} record-change automations across ${families.size} famil${families.size > 1 ? "ies" : "y"}`,
          detail: `${items.map((x) => x.split(":")[1]).slice(0, 8).join(", ")}${items.length > 8 ? "…" : ""} all fire on ${obj} changes. Execution order across families is not guaranteed — consolidate toward record-triggered flows (practitioner threshold >3).`,
          metric: { value: items.length, unit: "automations" },
          raw_severity: "medium",
          evidence: { source: "audit", artifact: obj, ref: obj, rule: "automation_stack" },
        });
      }
    }
    // Process variants without screen variants: more record types than layouts.
    for (const rt of inventory.recordTypes ?? []) {
      if (rt.count > 1) {
        const lay = (inventory.layouts ?? []).filter((l) => l.object === rt.object).length;
        if (lay > 0 && lay < rt.count) {
          extraSignals.push({
            domain: "AD", subdomain: "AD-05", type: "rt_layout_share",
            title: `${rt.object}: ${rt.count} record types share ${lay} layout(s)`,
            detail: `Record types are process variants; layouts are their screens. ${rt.count} variants funneled through ${lay} layout(s) usually means users see fields that aren't theirs — the screen-friction version of one-size-fits-none.`,
            metric: { value: rt.count, unit: "record types" },
            raw_severity: "low",
            evidence: { source: "audit", artifact: rt.object, ref: rt.object, rule: "rt_layout_share" },
          });
        }
      }
    }
  }
  // ---- Data-model view: fold VR count, flow count and external-ID count onto
  // each object's census row (SK's ABUS Custom Objects pillar — one clean
  // per-object row rather than data scattered across sheets). ----
  if (inventory?.objectFields?.length) {
    const vrBy = {}; for (const v of inventory.validationRules ?? []) if (v.object) vrBy[v.object] = (vrBy[v.object] ?? 0) + 1;
    const flowBy = {}; for (const f of inventory.flows ?? []) if (f.object) flowBy[f.object] = (flowBy[f.object] ?? 0) + 1;
    const extBy = Object.fromEntries((inventory.objectExtIds ?? []).map((r) => [r.object, r.extIds]));
    for (const o of inventory.objectFields) {
      o.vrs = vrBy[o.name] ?? 0;
      o.flows = flowBy[o.name] ?? 0;
      o.extIds = extBy[o.name] ?? 0;
    }
  }
  return extraSignals;
}

export function mergeEnvelopes(envelopes, org) {
  const allSignals = [];
  const sources = new Set();
  const warnings = [];
  let n = 0;
  for (const env of envelopes.filter(Boolean)) {
    for (const s of env.meta?.sources ?? []) sources.add(s);
    for (const w of env.warnings ?? []) warnings.push(w);
    for (const s of env.signals ?? []) {
      n += 1;
      allSignals.push({ ...s, id: `SIG-${String(n).padStart(4, "0")}` });
    }
  }
  const inventory = mergeInventories(envelopes);
  for (const s2 of finalizeInventory(inventory)) {
    n += 1;
    allSignals.push({ ...s2, id: `SIG-${String(n).padStart(4, "0")}` });
  }
  return {
    meta: { org, generated: new Date().toISOString(), orgscope_version: "0.4", sources: [...sources].sort() },
    signals: allSignals,
    warnings,
    ...(inventory ? { inventory } : {}),
  };
}

// files: [{ path, text }] with relative paths. Mirrors run.py's job routing:
// a set containing metadata/ or queries/ dirs runs the facade parsers + the
// dependency scan; loose files route by extension.
// Route one CSV that isn't a facade query file: hardis report → hardis batch,
// Org Check CLI multi-table → its parser, anything else → classic orgcheck.
// The evidence script drops the org's describe output next to the queries —
// it tells us the FULL surface, so the assessment can name what it did NOT judge.
function parseDiscovery(f, docs) {
  try {
    const d = JSON.parse(f.text);
    const objs = d?.result?.metadataObjects ?? [];
    if (objs.length) {
      docs.push({ meta: { sources: [] }, signals: [], warnings: [],
        inventory: { discoveredTypes: objs.map((o) => ({ name: o.xmlName, inFolder: !!o.inFolder })) } });
      return true;
    }
  } catch { /* not a discovery file */ }
  return false;
}

function routeCsv(f, org, docs, hardisFiles) {
  if (hardis.matches(f.path)) { hardisFiles.push(f); return; }
  if (orgcheckCli.matches(f.text)) { docs.push(orgcheckCli.parse(f.text, { org, artifact: basename(f.path) })); return; }
  docs.push(orgcheck.parse(f.text, { org, artifact: basename(f.path) }));
}

export function ingest(files, org = "UNKNOWN-ORG") {
  files = stripCommonRoot(files);
  const inMeta = files.filter((f) => f.path.startsWith("metadata/"));
  const inQueries = files.filter((f) => f.path.startsWith("queries/"));
  const loose = files.filter((f) => !f.path.startsWith("metadata/") && !f.path.startsWith("queries/"));

  const docs = [];
  const warnings = [];
  const hardisFiles = [];
  if (inMeta.length || inQueries.length) {
    if (inMeta.length) docs.push(metadata.parse(inMeta, org));
    if (inQueries.length) docs.push(query.parse(inQueries, org));
    // Loose artifacts dropped alongside metadata/+queries/ in the same folder:
    // SARIF files and OrgCheck-style CSVs both route (a browser user drags ONE
    // folder — unlike run.py where extra artifacts were separate CLI args).
    const rootLoose = loose
      .filter((f) => !f.path.includes("/") || hardis.matches(f.path))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    for (const s of rootLoose) {
      try {
        if (basename(s.path).toLowerCase() === "metadata-types.json") {
          parseDiscovery(s, docs);
        } else if (/\.sarif/i.test(s.path)) {
          docs.push(codeAnalyzer.parse(JSON.parse(s.text), org));
        } else if (s.path.toLowerCase().endsWith(".csv")) {
          routeCsv(s, org, docs, hardisFiles);
        }
      } catch (e) {
        warnings.push(`parser failed for ${s.path}: ${e.message}`);
      }
    }
    docs.push(dependency.parse(files, org)); // reference-integrity over the whole input
    docs.push(audit.parse(files, org)); // deep complexity/pattern audit over the same input
  } else {
    for (const f of loose) {
      if (basename(f.path).toLowerCase() === "metadata-types.json") { parseDiscovery(f, docs); continue; }
      const kind = detectLoose(f.path);
      if (!kind) {
        warnings.push(`skipping (unknown type): ${f.path}`);
        continue;
      }
      try {
        if (kind === "orgcheck") {
          routeCsv(f, org, docs, hardisFiles);
        } else {
          docs.push(codeAnalyzer.parse(JSON.parse(f.text), org));
        }
      } catch (e) {
        warnings.push(`parser failed for ${f.path}: ${e.message}`);
      }
    }
  }
  if (hardisFiles.length) docs.push(hardis.parse(hardisFiles, org));

  const allSignals = [];
  const sources = new Set();
  let n = 0;
  for (const doc of docs) {
    for (const s of doc.meta?.sources ?? []) sources.add(s);
    for (const w of doc.warnings ?? []) warnings.push(w);
    for (const s of doc.signals ?? []) {
      n += 1;
      allSignals.push({ ...s, id: `SIG-${String(n).padStart(4, "0")}` });
    }
  }
  const inventory = mergeInventories(docs);
  for (const s2 of finalizeInventory(inventory)) {
    n += 1;
    allSignals.push({ ...s2, id: `SIG-${String(n).padStart(4, "0")}` });
  }
  return {
    meta: {
      org,
      generated: new Date().toISOString(),
      orgscope_version: "0.4",
      sources: [...sources].sort(),
    },
    signals: allSignals,
    warnings,
    ...(inventory ? { inventory } : {}),
  };
}
