// orgspark — deep metadata audit (Wave 3 + inventory). Generic port of a
// proven engagement audit engine: complexity and pattern heuristics over the
// retrieved source. Two outputs, deliberately:
//   signals   — the problems (feed findings via the rules assessor)
//   inventory — the CENSUS: every component with its stats and a per-component
//               verdict (✅/🟡/🔴), greens included. An outcome that only lists
//               problems hides how much is healthy — the inventory shows both.
// Honest by rule: heuristics say "possibly / estimated" — never certainty the
// source can't give. Overlaps avoided by design: fault paths + broad perms
// live in metadata.js; flow hardcoded IDs live in dependency.js.

import { parseXML, childText } from "./mini-xml.js";

const basename = (p) => p.split("/").pop();
const stem = (p) => basename(p).replace(/\.[^.]*$/, "").replace(/\.(flow|validationRule|resource|field|workflow)-meta$/, "");

const SF_ID = /\b0[0-9A-Za-z]{14}(?:[0-9A-Za-z]{3})?\b/g;

function sig(n, domain, subdomain, stype, title, detail, sev, path, ref, value = 1, unit = "items") {
  return {
    id: `SIG-AU-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value, unit },
    raw_severity: sev,
    evidence: { source: "metadata", artifact: basename(path), ref, rule: ref },
  };
}

const hardIds = (s) => [...new Set((s.match(SF_ID) ?? []).filter((m) => !/^\d+$/.test(m)))];

export const FLAG = { ok: "✅ OK", watch: "🟡 Watch", fix: "🔴 Fix" };
const flagOf = (issues, worst) => (issues.length === 0 ? FLAG.ok : worst === "high" ? FLAG.fix : FLAG.watch);

// SharedTo elements that grant to EVERY external/portal/guest user (verified
// against the Metadata API SharedTo type, 2026-08-18).
const BROAD_SHARED_TO = [
  ["allCustomerPortalUsers", "all customer portal users"],
  ["allPartnerUsers", "all partner users"],
  ["guestUser", "guest users"],
];

function auditSharingRules(path, text, n, signals, inv) {
  const object = stem(path);
  inv.sharingRules ??= [];
  for (const m of text.matchAll(/<sharing(CriteriaRules|OwnerRules|GuestRules)>([\s\S]*?)<\/sharing\1>/g)) {
    const kind = m[1].replace("Rules", "");
    const body = m[2];
    const name = (body.match(/<fullName>([^<]+)<\/fullName>/) ?? [])[1] ?? "unnamed";
    const access = (body.match(/<accessLevel>([^<]+)<\/accessLevel>/) ?? [])[1] ?? "?";
    const sharedTo = (body.match(/<sharedTo>([\s\S]*?)<\/sharedTo>/) ?? [])[1] ?? "";
    const broad = BROAD_SHARED_TO.filter(([tag]) => sharedTo.includes(`<${tag}`));
    const issues = [];
    if (broad.length) {
      issues.push(`grants ${access} to ${broad.map(([, label]) => label).join(" + ")}`);
      signals.push(sig(n[0], "SV", "SV-03", "broad_external_sharing",
        `${object}: sharing rule '${name}' grants ${access} to ${broad[0][1]}`,
        `Sharing rule '${name}' (${kind} rule) on ${object} shares records (${access}) with ${broad.map(([, label]) => label).join(" and ")} — verify a compelling, deliberate business need (external access = least privilege).`,
        "high", path, name));
      n[0] += 1;
    }
    inv.sharingRules.push({ object, name, kind, access, issues, flag: flagOf(issues, "high") });
  }
}

// Comment-stripping LOC, ported behavior-identical.
export function loc(code) {
  let n = 0;
  let inComment = false;
  for (const line of code.split("\n")) {
    const s = line.trim();
    if (!s) continue;
    if (inComment) { if (s.includes("*/")) inComment = false; continue; }
    if (s.startsWith("//")) continue;
    if (s.startsWith("/*")) { if (!s.includes("*/")) inComment = true; continue; }
    n += 1;
  }
  return n;
}

// Line/brace heuristic for SOQL or DML inside a loop body.
export function soqlDmlInLoop(code) {
  let brace = 0;
  let loopBraces = [];
  let soqlIn = false;
  let dmlIn = false;
  for (const line of code.split("\n")) {
    if (/\b(for|while)\s*\(/.test(line) || /\bdo\s*\{/.test(line)) loopBraces.push(brace);
    if (loopBraces.length) {
      if (/\[\s*SELECT/i.test(line)) soqlIn = true;
      if (/\b(insert|update|delete|upsert)\b\s/.test(line) || /Database\.(insert|update|delete|upsert)/.test(line)) dmlIn = true;
    }
    brace += (line.match(/\{/g) ?? []).length;
    brace -= (line.match(/\}/g) ?? []).length;
    loopBraces = loopBraces.filter((b) => b < brace);
  }
  return { soqlIn, dmlIn };
}

const count = (root, tag) => root.children.filter((c) => c.tag === tag).length;

// ---- flows: one core for XML and live-JSON paths (zero threshold drift) ----

// Full flow audit: signals + the census row.
export function flowAudit({ name, path, processType, status, counts, object = "", recordTriggered = false }, n) {
  const signals = [];
  const issues = [];
  let worst = null;
  if (processType === "Workflow") {
    issues.push("Process Builder — past end of support (Dec 31, 2025)");
    worst = "high";
    signals.push(sig(n[0], "CD", "CD-01", "automation_debt",
      `Process Builder '${name}' past end of support`,
      `processType=Workflow — Process Builder reached end of support Dec 31, 2025 (still runs, no support or bug fixes); migrate to a record-triggered Flow.`,
      "high", path, name));
    n[0] += 1;
  }
  const { dml, lookups, decisions, loops, subflows, actions, assignments, screens } = counts;
  const elements = dml + lookups + decisions + loops + subflows + actions + assignments + screens;
  const cx = [];
  let sev = null;
  if (elements > 500) { cx.push(`${elements} elements (>500)`); sev = "high"; }
  else if (elements > 300) { cx.push(`${elements} elements (>300)`); sev = sev ?? "medium"; }
  if (subflows > 15) { cx.push(`${subflows} subflows (recursion risk)`); sev = "high"; }
  else if (subflows > 5) { cx.push(`${subflows} subflows`); sev = sev ?? "medium"; }
  if (decisions > 10) { cx.push(`${decisions} decisions`); sev = sev ?? "medium"; }
  if (loops && (lookups || dml)) { cx.push("query/DML possibly inside a loop (verify manually)"); sev = sev ?? "medium"; }
  if (cx.length) {
    issues.push(...cx);
    worst = worst === "high" || sev === "high" ? "high" : "medium";
    signals.push(sig(n[0], "CD", "CD-01", "flow_complexity",
      `Flow '${name}' complexity: ${cx[0]}`,
      `${cx.join("; ")}. Practitioner thresholds (no platform authoring limit since API 57.0) — split into subflows; the 2,000 executed-element per-interview runtime limit still applies.`,
      sev, path, name, elements, "elements"));
    n[0] += 1;
  }
  const row = {
    name, type: processType || "Flow", status: status ?? "",
    object, recordTriggered,
    elements, decisions, loops, subflows, dml, lookups,
    issues, flag: flagOf(issues, worst),
  };
  return { signals, row };
}

// Back-compat wrapper (signals only).
export function flowComplexitySignals(input, n) {
  return flowAudit(input, n).signals;
}

function auditFlow(path, text, n, out, inv) {
  let root;
  try { root = parseXML(text); } catch { return; }
  const name = stem(path);
  const status = childText(root, "status");
  if (status && status !== "Active") {
    // flow_inactive signal comes from metadata.js — the census still records it.
  }
  const start = root.children.find((c) => c.tag === "start");
  const trigType = start ? childText(start, "triggerType") ?? "" : "";
  const r = flowAudit({
    name, path,
    processType: childText(root, "processType"),
    object: start ? childText(start, "object") ?? "" : "",
    recordTriggered: /^Record/.test(trigType),
    status,
    counts: {
      dml: count(root, "recordCreates") + count(root, "recordUpdates") + count(root, "recordDeletes"),
      lookups: count(root, "recordLookups"),
      decisions: count(root, "decisions"),
      loops: count(root, "loops"),
      subflows: count(root, "subflows"),
      actions: count(root, "actionCalls"),
      assignments: count(root, "assignments"),
      screens: count(root, "screens"),
    },
  }, n);
  out.push(...r.signals);
  // Row-truth for issues whose SIGNALS live in metadata.js (no double-signal,
  // but the census row must still tell the whole story).
  if (status === "Active") {
    const noFault = [];
    for (const tag of ["recordCreates", "recordUpdates", "recordDeletes"]) {
      for (const el of root.children.filter((c) => c.tag === tag)) {
        if (!el.children.some((c) => c.tag === "faultConnector")) {
          noFault.push(childText(el, "name") || tag);
        }
      }
    }
    if (noFault.length) {
      r.row.issues = [...r.row.issues, `no fault path: ${noFault.join(", ")}`];
      r.row.flag = FLAG.fix;
    }
  }
  const api = Number(childText(root, "apiVersion"));
  if (!Number.isNaN(api) && api > 0 && api < 50) {
    r.row.issues = [...r.row.issues, `old API v${api}`];
    if (r.row.flag === FLAG.ok) r.row.flag = FLAG.watch;
  }
  if (status && status !== "Active") {
    r.row.issues = [...r.row.issues, `latest version ${status}`];
    if (r.row.flag === FLAG.ok) r.row.flag = FLAG.watch;
  }
  inv.flows.push(r.row);
}

function auditClass(path, code, n, out, inv) {
  const name = stem(path);
  const isTest = /@isTest|testMethod/i.test(code);
  const L = loc(code);
  const { soqlIn, dmlIn } = soqlDmlInLoop(code);
  const soql = (code.match(/\[\s*SELECT/gi) ?? []).length;
  const dml = (code.match(/\b(insert|update|delete|upsert)\b\s/g) ?? []).length;
  const loops = (code.match(/\b(for|while)\s*\(/g) ?? []).length;
  const ids = hardIds(code);
  const issues = [];
  let worst = null;
  if (soqlIn || dmlIn) {
    const what = [soqlIn && "SOQL", dmlIn && "DML"].filter(Boolean).join(" + ");
    issues.push(`possible ${what} in loop`);
    worst = "high";
    out.push(sig(n[0], "CD", "CD-02", "performance_violation",
      `${name}: possible ${what} inside a loop`,
      `Heuristic scan of ${name}.cls suggests ${what} within a loop body — governor-limit risk at volume. Verify and bulkify.`,
      "high", path, name));
    n[0] += 1;
  }
  let unbounded = 0;
  if (!isTest) {
    const limits = (code.match(/\bLIMIT\b/gi) ?? []).length;
    unbounded = Math.max(0, soql - limits);
    if (unbounded > 0) {
      issues.push(`~${unbounded} possibly non-selective SOQL`);
      worst = worst ?? "medium";
      out.push(sig(n[0], "CD", "CD-02", "apex_quality",
        `${name}: ~${unbounded} possibly non-selective SOQL`,
        `Estimated ${unbounded} query(ies) without LIMIT in ${name}.cls — review selectivity (indexed filters): non-selective queries against objects over 200K records throw QueryException.`,
        "medium", path, name, unbounded, "queries"));
      n[0] += 1;
    }
  }
  if (L > 500) {
    issues.push(`${L} LOC${L > 1000 ? " (>1000)" : ""}`);
    worst = L > 1000 ? "high" : worst ?? "low";
    out.push(sig(n[0], "CD", "CD-02", "apex_quality",
      `${name}: ${L} lines of code`,
      `${name}.cls at ${L} LOC (${L > 1000 ? ">1000" : ">500"}) — no platform limit; maintainability heuristic (PMD's default class-length threshold is 1000).`,
      L > 1000 ? "high" : "low", path, name, L, "LOC"));
    n[0] += 1;
  }
  if (ids.length) {
    issues.push(`${ids.length} hardcoded ID(s)`);
    worst = worst ?? "medium";
    out.push(sig(n[0], "CD", "CD-02", "hardcoded_id",
      `${name}: ${ids.length} hardcoded Salesforce ID(s)`,
      `${name}.cls hardcodes ${ids.slice(0, 3).join(", ")}${ids.length > 3 ? "…" : ""} — breaks across orgs.`,
      "medium", path, name, ids.length, "ids"));
    n[0] += 1;
  }
  const asyncType = /implements[^{]*Database\.Batchable/i.test(code) ? "Batchable"
    : /implements[^{]*\bSchedulable\b/i.test(code) ? "Schedulable"
    : /implements[^{]*\bQueueable\b/i.test(code) ? "Queueable" : null;
  inv.apexClasses.push({
    name, asyncType, loc: L, isTest, soql, dml, loops,
    soqlInLoop: soqlIn, dmlInLoop: dmlIn, unbounded, hardcodedIds: ids.length,
    issues, flag: flagOf(issues, worst),
  });
}

function auditTrigger(path, code, n, out, inv) {
  const name = stem(path);
  const m = code.match(/trigger\s+\w+\s+on\s+(\w+)/);
  const obj = m ? m[1] : "?";
  const hasHandler = /Handler|Service|\.handle|new \w+Handler/.test(code);
  const L = loc(code);
  const issues = [];
  let worst = null;
  if (L > 15 && !hasHandler) {
    issues.push("inline logic, no handler");
    worst = "medium";
    out.push(sig(n[0], "CD", "CD-02", "trigger_pattern",
      `Trigger '${name}' (${obj}) carries inline logic`,
      `${L} LOC directly in the trigger with no handler/service delegation — untestable, ordering-fragile.`,
      "medium", path, name));
    n[0] += 1;
  }
  inv.triggers.push({ name, object: obj, loc: L, hasHandler, issues, flag: flagOf(issues, worst) });
}

function auditVr(path, text, n, out, inv) {
  let root;
  try { root = parseXML(text); } catch { return; }
  const name = stem(path);
  const objMatch = path.match(/\/objects\/([^/]+)\//);
  const formula = childText(root, "errorConditionFormula") ?? "";
  const active = (childText(root, "active") ?? "true") === "true";
  const msg = childText(root, "errorMessage") ?? "";
  const funcs = (formula.match(/\b[A-Z][A-Z_]+\s*\(/g) ?? []).length;
  const issues = [];
  let worst = null;
  if (funcs > 50) issues.push(`${funcs} formula functions (>50)`);
  if (!msg) issues.push("no error message");
  if (issues.length) {
    worst = "medium";
    out.push(sig(n[0], "CD", "CD-01", "vr_complexity",
      `Validation rule '${name}': ${issues[0]}`,
      `${issues.join("; ")}.`, "medium", path, name, funcs, "functions"));
    n[0] += 1;
  }
  if (!active) {
    issues.push("inactive");
    worst = worst ?? "low";
    out.push(sig(n[0], "CD", "CD-01", "inactive_metadata",
      `Validation rule '${name}' is inactive`,
      `Inactive VR kept in the org — archive or delete after review.`, "low", path, name));
    n[0] += 1;
  }
  inv.validationRules.push({
    name, object: objMatch ? objMatch[1] : "", active, formulaFunctions: funcs,
    hasMessage: !!msg, issues, flag: flagOf(issues, worst),
  });
}

export function emptyInventory() {
  return { apexClasses: [], triggers: [], flows: [], components: [], validationRules: [], objects: [] };
}

// Framework & foundations fingerprints — conservative, evidence-cited. The
// point for an architect: known engineering frameworks present OR absent are
// both findings. Name/code-based; package namespaces join in at workbook time.
const FRAMEWORK_PROBES = [
  { key: "fflib", name: "fflib — Apex Enterprise Patterns",
    why: "Selector/Domain/UoW layering — strong signal of deliberate architecture.",
    probe: (names) => names.filter((c) => c.startsWith("fflib_")) },
  { key: "triggerfw", name: "Trigger handler framework",
    why: "One-trigger-per-object with handler classes — predictable order of execution.",
    probe: (names) => names.filter((c) => /TriggerHandler$|^TriggerHandler$|TriggerDispatcher/i.test(c)) },
  { key: "nebula", name: "Nebula Logger",
    why: "Production-grade structured logging.",
    probe: (names, code) => names.filter((c) => /^Logger$|^LogEntryEventBuilder$|^LogMessage$/.test(c))
      .concat(code.includes("Nebula.Logger") ? ["Nebula.Logger (namespace call)"] : []) },
  { key: "customlog", name: "Custom logging framework",
    why: "Homegrown error/log capture — check retention and alerting.",
    probe: (names, code) => names.filter((c) => /(Logger|LogHandler|LogService|ErrorHandler)$/.test(c) && !/^Logger$/.test(c))
      .concat(/insert\s+new\s+\w*(Error|Exception|Integration)?_?Log\w*__c/i.test(code) ? ["DML into *_Log__c object"] : []) },
  { key: "forcedi", name: "force-di (dependency injection)",
    why: "Runtime binding/injection — pluggable architecture signal.",
    probe: (names) => names.filter((c) => c.startsWith("di_")) },
  { key: "featureflags", name: "Feature flags",
    why: "Toggleable behaviour — safer releases; check flag hygiene.",
    probe: (names, code) => (code.includes("FeatureManagement.checkPermission") ? ["FeatureManagement.checkPermission"] : [])
      .concat((code.match(/\w*(Feature_?Flag|Feature_?Switch|Feature_?Toggle)\w*__mdt/gi) ?? []).slice(0, 3)) },
  { key: "platformcache", name: "Platform Cache usage",
    why: "Org/session cache — performance-conscious code.",
    probe: (names, code) => (code.includes("Cache.Org") || code.includes("Cache.Session") ? ["Cache.Org/Cache.Session calls"] : []) },
];

export function detectFrameworks(classNames, allCode) {
  return FRAMEWORK_PROBES.map((f) => {
    const ev = [...new Set(f.probe(classNames, allCode))];
    return {
      name: f.name, detected: ev.length > 0,
      evidence: ev.slice(0, 4).join(", "),
      why: f.why,
      flag: ev.length ? "✅ Detected" : "— Not detected",
    };
  });
}

export function parse(files, org = "UNKNOWN-ORG") {
  const n = [1];
  const signals = [];
  const inv = emptyInventory();
  const lwcBundles = new Map();
  const auraBundles = new Map();
  const fieldsPerObject = {};
  const fieldNamesPerObject = {};
  const layouts = [];
  const af = { bots: [], botVersions: [], planners: [], plugins: [], functions: [], promptTemplates: [] };

  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : 1))) {
    const p = f.path;
    const low = p.toLowerCase();
    if (low.endsWith(".cls")) auditClass(p, f.text, n, signals, inv);
    else if (low.endsWith(".trigger")) auditTrigger(p, f.text, n, signals, inv);
    else if (low.endsWith(".flow") || low.endsWith(".flow-meta.xml")) auditFlow(p, f.text, n, signals, inv);
    else if (low.endsWith(".validationrule") || low.endsWith(".validationrule-meta.xml")) auditVr(p, f.text, n, signals, inv);
    else if (low.endsWith(".sharingrules") || low.endsWith(".sharingrules-meta.xml")) auditSharingRules(p, f.text, n, signals, inv);
    else if (low.endsWith(".bot") || low.endsWith(".bot-meta.xml")) {
      af.bots.push({ name: stem(p), botUser: (f.text.match(/<botUser>([^<]+)<\/botUser>/) ?? [])[1] ?? "",
        hasActive: /<botVersions>[\s\S]*?Active[\s\S]*?<\/botVersions>/.test(f.text) || /<status>Active<\/status>/.test(f.text) });
    }
    else if (low.endsWith(".botversion") || low.endsWith(".botversion-meta.xml")) {
      const bot = (p.match(/\/bots\/([^/]+)\//) ?? [])[1] ?? stem(p);
      af.botVersions.push({ bot, name: stem(p), active: /<status>Active<\/status>/.test(f.text) });
    }
    else if (low.endsWith(".genaiplannerbundle") || low.endsWith(".genaiplanner") || low.endsWith(".genaiplanner-meta.xml")) {
      af.planners.push({ name: stem(p),
        plugins: [...f.text.matchAll(/<genAiPluginName>([^<]+)<\/genAiPluginName>/g)].map((m2) => m2[1]),
        functions: [...f.text.matchAll(/<genAiFunctionName>([^<]+)<\/genAiFunctionName>/g)].map((m2) => m2[1]) });
    }
    else if (low.endsWith(".genaiplugin") || low.endsWith(".genaiplugin-meta.xml")) {
      af.plugins.push({ name: stem(p),
        functions: [...f.text.matchAll(/<functionName>([^<]+)<\/functionName>/g)].map((m2) => m2[1]),
        hasDescription: f.text.includes("<description>"), hasScope: f.text.includes("<scope>") });
    }
    else if (low.endsWith(".genaifunction") || low.endsWith(".genaifunction-meta.xml") || /\/genaifunctions\//.test(low)) {
      const nm = (p.match(/\/genAiFunctions\/([^/]+)\//i) ?? [])[1] ?? stem(p);
      if (!af.functions.includes(nm)) af.functions.push(nm);
    }
    else if (low.endsWith(".genaiprompttemplate") || low.endsWith(".genaiprompttemplate-meta.xml")) {
      af.promptTemplates.push(stem(p));
    }
    else if (/\/lwc\/([^/]+)\//.test(p)) {
      const b = p.match(/\/lwc\/([^/]+)\//)[1];
      const e = lwcBundles.get(b) ?? { code: "", hasTest: false, sample: p };
      if (/\/__tests__\//.test(p)) e.hasTest = true;
      else if (/\.(js|html|css)$/.test(low)) e.code += f.text;
      lwcBundles.set(b, e);
    } else if (/\/aura\/([^/]+)\//.test(p)) {
      const b = p.match(/\/aura\/([^/]+)\//)[1];
      const e = auraBundles.get(b) ?? { code: "", sample: p };
      if (/\.(cmp|js|app|evt)$/.test(low)) e.code += f.text;
      auraBundles.set(b, e);
    } else if (/\/objects\/([^/]+)\/fields\//.test(p) && low.includes(".field")) {
      const obj = p.match(/\/objects\/([^/]+)\/fields\//)[1];
      fieldsPerObject[obj] = (fieldsPerObject[obj] ?? 0) + 1;
      (fieldNamesPerObject[obj] ??= new Set()).add(stem(p));
      if (!f.text.includes("<description>")) {
        (fieldsPerObject._noDesc ??= {})[obj] = (fieldsPerObject._noDesc[obj] ?? 0) + 1;
      }
      if (!f.text.includes("<inlineHelpText>")) {
        (fieldsPerObject._noHelp ??= {})[obj] = (fieldsPerObject._noHelp[obj] ?? 0) + 1;
      }
      if (f.text.includes("<required>true</required>")) {
        (fieldsPerObject._required ??= {})[obj] = (fieldsPerObject._required[obj] ?? 0) + 1;
      }
      if (/<type>(Lookup|MasterDetail)<\/type>/.test(f.text)) {
        (fieldsPerObject._rel ??= {})[obj] = (fieldsPerObject._rel[obj] ?? 0) + 1;
      }
      if (/<lookupFilter>[\s\S]*?<active>true<\/active>/.test(f.text)) {
        (fieldsPerObject._lkf ??= {})[obj] = (fieldsPerObject._lkf[obj] ?? 0) + 1;
      }
      if (/<externalId>true<\/externalId>/.test(f.text)) {
        (fieldsPerObject._extId ??= {})[obj] = (fieldsPerObject._extId[obj] ?? 0) + 1;
      }
    } else if (low.endsWith(".layout") || low.endsWith(".layout-meta.xml")) {
      // Screen-friction lens: the layout IS the product for the end user.
      const name = stem(p);
      const obj = name.split("-")[0];
      const fieldRefs = [...f.text.matchAll(/<field>([^<]+)<\/field>/g)].map((m2) => m2[1]);
      layouts.push({ name, object: obj, fields: fieldRefs.length, refs: fieldRefs });
    }
  }

  // ---- Agentforce graph checks (element names grounded in the Metadata API
  // reference; namespaced refs = prebuilt/managed, exempt from missing-checks) ----
  if (af.bots.length || af.planners.length || af.plugins.length || af.functions.length) {
    inv.agents = [];
    for (const b of af.bots) {
      const activeVersions = af.botVersions.filter((v) => v.bot === b.name && v.active).length;
      const alive = b.hasActive || activeVersions > 0;
      const issues = alive ? [] : ["no active version found in retrieve — dormant agent (verify before deleting)"];
      if (!b.botUser) issues.push("no dedicated run-as user configured");
      inv.agents.push({ kind: "Bot", name: b.name, detail: b.botUser ? `runs as ${b.botUser}` : "", issues,
        flag: issues.length ? "🟡 Watch" : "✅ OK" });
      if (!alive) {
        signals.push(sig(n[0], "CD", "CD-13", "agent_dormant",
          `Bot '${b.name}' has no active version`,
          `No Active bot version in the retrieve — a defined agent nobody can talk to. Verify, then retire or activate.`,
          "low", `bots/${b.name}`, b.name));
        n[0] += 1;
      }
    }
    const referencedPlugins = new Set(af.planners.flatMap((pl) => pl.plugins));
    const referencedFns = new Set([...af.planners.flatMap((pl) => pl.functions), ...af.plugins.flatMap((pg) => pg.functions)]);
    for (const pl of af.planners) {
      inv.agents.push({ kind: "Agent planner", name: pl.name,
        detail: `${pl.plugins.length} topic(s), ${pl.functions.length} direct action(s)`, issues: [], flag: "✅ OK" });
      for (const ref of [...pl.plugins, ...pl.functions]) {
        if (!ref.includes("__") && !af.plugins.some((x) => x.name === ref) && !af.functions.includes(ref)) {
          signals.push(sig(n[0], "CD", "CD-13", "agent_graph",
            `Planner '${pl.name}' references missing '${ref}'`,
            `Reference not found in this retrieve — a broken link if it truly doesn't exist (verify against a partial retrieve first).`,
            "medium", `planners/${pl.name}`, ref));
          n[0] += 1;
        }
      }
    }
    for (const pg of af.plugins) {
      const orphan = af.planners.length > 0 && !referencedPlugins.has(pg.name);
      const issues = orphan ? ["referenced by no planner — unreachable topic"] : [];
      if (!pg.hasDescription) issues.push("no description");
      inv.agents.push({ kind: "Topic", name: pg.name, detail: `${pg.functions.length} action(s)`, issues,
        flag: orphan ? "🟡 Watch" : "✅ OK" });
      if (orphan) {
        signals.push(sig(n[0], "CD", "CD-13", "agent_graph",
          `Topic '${pg.name}' is unreachable`,
          `No retrieved planner references this topic — agents can never surface it. Wire it in or retire it.`,
          "low", `plugins/${pg.name}`, pg.name));
        n[0] += 1;
      }
    }
    for (const fn of af.functions) {
      const orphan = (af.plugins.length > 0 || af.planners.length > 0) && !referencedFns.has(fn);
      inv.agents.push({ kind: "Action", name: fn, detail: "", issues: orphan ? ["invoked by no topic/planner — unused action"] : [],
        flag: orphan ? "🟡 Watch" : "✅ OK" });
      if (orphan) {
        signals.push(sig(n[0], "CD", "CD-13", "agent_graph",
          `Action '${fn}' is never invoked`,
          `No retrieved topic or planner references this action — dead capability. Wire it in or retire it.`,
          "low", `functions/${fn}`, fn));
        n[0] += 1;
      }
    }
    for (const pt of af.promptTemplates) {
      inv.agents.push({ kind: "Prompt template", name: pt, detail: "", issues: [], flag: "✅ OK" });
    }
  }

  // Per-object limit proximity: relationship fields (cap 50) and active
  // lookup filters (default cap 5, raisable to 15 by Support).
  for (const [obj, cnt] of Object.entries(fieldsPerObject._rel ?? {}).sort()) {
    if (cnt >= 40) {
      signals.push(sig(n[0], "DM", "DM-01", "rel_field_proximity",
        `${obj}: ${cnt} relationship fields (cap 50)`,
        `${cnt} Lookup/Master-Detail fields on ${obj} — the per-object cap is 50; approaching it forces data-model surgery under pressure. Review whether some belong on child objects.`,
        "medium", `objects/${obj}`, obj, cnt, "fields"));
      n[0] += 1;
    }
  }
  for (const [obj, cnt] of Object.entries(fieldsPerObject._lkf ?? {}).sort()) {
    if (cnt >= 5) {
      signals.push(sig(n[0], "DM", "DM-01", "lookup_filter_density",
        `${obj}: ${cnt} active lookup filters (default cap 5)`,
        `${cnt} active lookup filters on ${obj} — the default per-object cap is 5 (Support can raise to 15). Validation rules are the documented alternative.`,
        "low", `objects/${obj}`, obj, cnt, "filters"));
      n[0] += 1;
    }
  }

  // One trigger per object: with several, execution order is not guaranteed
  // (documented best practice — consolidate behind a single trigger + handler).
  {
    const byObj = {};
    for (const t of inv.triggers) {
      if (t.object && t.object !== "unknown") (byObj[t.object] ??= []).push(t.name);
    }
    for (const [obj, names] of Object.entries(byObj).sort()) {
      if (names.length > 1) {
        signals.push(sig(n[0], "CD", "CD-02", "trigger_pileup",
          `${obj}: ${names.length} triggers on one object`,
          `Execution order across ${names.join(", ")} is not guaranteed — consolidate to one trigger per object delegating to a handler.`,
          "medium", `triggers/${obj}`, obj, names.length, "triggers"));
        n[0] += 1;
        for (const t of inv.triggers) {
          if (t.object === obj) {
            t.issues.push(`${names.length} triggers on ${obj} — order not guaranteed`);
            if (t.flag === FLAG.ok) t.flag = FLAG.watch;
          }
        }
      }
    }
  }

  for (const [name, e] of [...lwcBundles].sort()) {
    const issues = [];
    let worst = null;
    if (!e.hasTest && e.code) {
      issues.push("no Jest tests");
      signals.push(sig(n[0], "CD", "CD-03", "component_test_gap",
        `LWC '${name}' has no Jest tests`, `No __tests__ folder in the ${name} bundle.`,
        "low", e.sample, name));
      n[0] += 1;
    }
    const ids = hardIds(e.code);
    if (ids.length) {
      issues.push(`${ids.length} hardcoded ID(s)`);
      worst = "medium";
      signals.push(sig(n[0], "CD", "CD-02", "hardcoded_id",
        `LWC '${name}': ${ids.length} hardcoded ID(s)`,
        `Bundle hardcodes ${ids.slice(0, 3).join(", ")}${ids.length > 3 ? "…" : ""}.`,
        "medium", e.sample, name, ids.length, "ids"));
      n[0] += 1;
    }
    inv.components.push({ name, kind: "LWC", loc: loc(e.code), hasTest: e.hasTest, issues, flag: flagOf(issues, worst) });
  }
  if (auraBundles.size) {
    const names = [...auraBundles.keys()].sort();
    signals.push(sig(n[0], "CD", "CD-02", "aura_legacy",
      `${names.length} Aura component(s) — legacy framework`,
      `Aura is legacy; plan LWC migration. Bundles: ${names.slice(0, 8).join(", ")}${names.length > 8 ? "…" : ""}`,
      "low", [...auraBundles.values()][0].sample, "aura", names.length, "components"));
    n[0] += 1;
    for (const [name, e] of [...auraBundles].sort()) {
      inv.components.push({ name, kind: "Aura", loc: loc(e.code), hasTest: false, issues: ["legacy framework → LWC migration"], flag: FLAG.watch });
    }
  }
  const noDesc = fieldsPerObject._noDesc ?? {};
  const noHelp = fieldsPerObject._noHelp ?? {};
  const reqCount = fieldsPerObject._required ?? {};
  const extIdCount = fieldsPerObject._extId ?? {};
  if (Object.keys(extIdCount).length) {
    inv.objectExtIds = Object.entries(extIdCount).map(([object, extIds]) => ({ object, extIds }));
  }
  // Bounded field-name shapes per object — lets the AI object judgment reason
  // about custom-vs-standard and bloat without a token dump (cap 40/object).
  {
    const fn = Object.entries(fieldNamesPerObject)
      .map(([object, set]) => ({ object, names: [...set].slice(0, 40) }))
      .filter((o) => o.names.length);
    if (fn.length) inv.objectFieldNames = fn;
  }
  // ---- Data-model smells (deterministic, grounded, framed as questions) ----
  for (const [obj, nameSet] of Object.entries(fieldNamesPerObject)) {
    const names = [...nameSet];
    // (a) Data-in-metadata: clusters of numbered fields (Status_1__c … Status_5__c)
    // usually mean rows-as-columns — model as records, not fields.
    const stems = {};
    for (const nm of names) {
      const base = nm.replace(/_?\d+__c$/i, "").replace(/__c$/i, "");
      const m = nm.match(/_?(\d+)__c$/i);
      if (m) (stems[base] ??= []).push(nm);
    }
    for (const [base, group] of Object.entries(stems)) {
      if (group.length >= 4) {
        signals.push(sig(n[0], "DM", "DM-02", "data_in_metadata",
          `${obj}: ${group.length} numbered "${base}_N" fields`,
          `${group.slice(0, 4).join(", ")}… — repeating numbered fields usually mean rows modelled as columns. Was a child object considered? (data-in-metadata smell; verify the design intent).`,
          "low", `objects/${obj}`, obj, group.length, "fields"));
        n[0] += 1;
      }
    }
    // (b) Near-duplicate field names on one object → possible redundancy.
    const norm = (x) => x.toLowerCase().replace(/__c$/, "").replace(/[_\s]/g, "");
    const seen = {};
    for (const nm of names) {
      const k = norm(nm);
      (seen[k] ??= []).push(nm);
    }
    const dups = Object.values(seen).filter((g) => g.length > 1);
    if (dups.length) {
      const ex = dups.slice(0, 3).map((g) => g.join("≈")).join(", ");
      signals.push(sig(n[0], "DM", "DM-01", "redundant_fields",
        `${obj}: ${dups.length} near-duplicate field name(s)`,
        `Fields whose names collapse to the same token: ${ex}. Possible duplication — confirm they hold distinct data or consolidate.`,
        "low", `objects/${obj}`, obj, dups.length, "pairs"));
      n[0] += 1;
    }
  }
  delete fieldsPerObject._noDesc;
  delete fieldsPerObject._noHelp;
  delete fieldsPerObject._required;
  delete fieldsPerObject._extId;
  for (const [obj, cnt] of Object.entries(reqCount)) {
    if (cnt > 10) {
      signals.push(sig(n[0], "AD", "AD-04", "required_overuse",
        `${obj}: ${cnt} field-level required fields`,
        `${cnt} fields hard-required at field level on ${obj} — every save fights the user; prefer validation rules or page-layout requiredness for context-specific needs (practitioner threshold 10).`,
        "medium", `objects/${obj}`, obj, cnt, "fields"));
      n[0] += 1;
    }
  }
  const noDescTotal = Object.values(noDesc).reduce((a, b) => a + b, 0);
  if (noDescTotal > 0) {
    signals.push(sig(n[0], "SG", "SG-05", "metadata_undocumented",
      `${noDescTotal} custom field(s) missing descriptions`,
      `Sanity hygiene (census detail per object): fields without descriptions leave intent undocumented — knowledge lives in heads.`,
      "low", "objects/fields", "field descriptions", noDescTotal, "fields"));
    n[0] += 1;
  }
  // ---- Screen friction: layouts (scroll-past debt + stale refs) + VR gauntlet ----
  const LAYOUT_OVERLOAD = 100;
  for (const L2 of layouts.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const issues = [];
    let worst = null;
    if (L2.fields > 60 && L2.fields <= LAYOUT_OVERLOAD) {
      issues.push(`${L2.fields} fields (guidance: keep layouts under ~60)`);
    }
    if (L2.fields > LAYOUT_OVERLOAD) {
      issues.push(`${L2.fields} fields on one layout (practitioner threshold ${LAYOUT_OVERLOAD})`);
      worst = "medium";
      signals.push(sig(n[0], "AD", "AD-04", "layout_overload",
        `Layout '${L2.name}': ${L2.fields} fields`,
        `${L2.fields} fields on a single page layout — the screen a user faces daily; scroll-past debt hurts adoption (practitioner threshold, no platform limit).`,
        "medium", `layouts/${L2.name}`, L2.name, L2.fields, "fields"));
      n[0] += 1;
    }
    const known = fieldNamesPerObject[L2.object];
    if (known) {
      const stale = [...new Set(L2.refs.filter((r) => r.endsWith("__c") && !r.includes(".") && !known.has(r)))];
      if (stale.length) {
        issues.push(`references ${stale.length} custom field(s) not in the retrieved object`);
        worst = "medium";
        signals.push(sig(n[0], "CD", "CD-07", "stale_api_ref",
          `Layout '${L2.name}' references missing custom field(s)`,
          `Layout references ${stale.slice(0, 4).join(", ")}${stale.length > 4 ? "…" : ""} — not present in the retrieved ${L2.object} fields (broken or partial retrieve; verify).`,
          "medium", `layouts/${L2.name}`, L2.name, stale.length, "refs"));
        n[0] += 1;
      }
    }
    inv.layouts ??= [];
    inv.layouts.push({ name: L2.name, object: L2.object, fields: L2.fields, issues, flag: flagOf(issues, worst) });
  }
  const VR_GAUNTLET = 10;
  const vrByObject = {};
  for (const v of inv.validationRules) {
    if (v.active && v.object) vrByObject[v.object] = (vrByObject[v.object] ?? 0) + 1;
  }
  for (const [obj, cnt] of Object.entries(vrByObject).sort()) {
    if (cnt <= VR_GAUNTLET) continue;
    signals.push(sig(n[0], "AD", "AD-04", "vr_gauntlet",
      `${obj}: ${cnt} active validation rules`,
      `Every save on ${obj} runs a gauntlet of ${cnt} validation rules — the friction end users feel on the screen (practitioner threshold ${VR_GAUNTLET}).`,
      "medium", `objects/${obj}`, obj, cnt, "rules"));
    n[0] += 1;
  }

  for (const [obj, cnt] of Object.entries(fieldsPerObject).sort()) {
    const issues = [];
    let worst = null;
    if (cnt >= 100) {
      issues.push(`${cnt} fields (${cnt >= 200 ? ">200" : ">100"})`);
      worst = cnt >= 200 ? "high" : "medium";
      signals.push(sig(n[0], "DM", "DM-02", "field_bloat",
        `${obj}: ${cnt} field files retrieved`,
        `${obj} carries ${cnt} fields in source — layout sprawl and data-model pressure.`,
        cnt >= 200 ? "high" : "medium", `objects/${obj}`, obj, cnt, "fields"));
      n[0] += 1;
    }
    if (noDesc[obj]) issues.push(`${noDesc[obj]} field(s) without descriptions (sanity)`);
    if (reqCount[obj] > 10) issues.push(`${reqCount[obj]} field-level required fields`);
    inv.objects.push({ name: obj, customFieldFiles: cnt, missingDescriptions: noDesc[obj] ?? 0,
      missingHelpText: noHelp[obj] ?? 0, requiredFields: reqCount[obj] ?? 0, issues, flag: flagOf(issues, worst) });
  }

  if (inv.apexClasses.length || inv.triggers.length) {
    const codeFiles = files.filter((f) => /\.(cls|trigger)$/i.test(f.path));
    inv.frameworks = detectFrameworks(
      [...inv.apexClasses.map((c) => c.name), ...inv.triggers.map((t) => t.name)],
      codeFiles.map((f) => f.text).join("\n"));
  }

  return {
    meta: { org, generated: new Date().toISOString(), orgscope_version: "0.4", sources: ["metadata"] },
    signals,
    warnings: [],
    inventory: inv,
  };
}
