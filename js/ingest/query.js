// orgspark parser: `sf data query` CSV outputs -> signals. Port of orgscope
// parsers/query_parser.py — behavior-identical (including the reference
// implementation's non-incrementing counter in the single-signal handlers;
// ids are re-assigned globally at merge time, see signals.js).

import { parseCSVObjects } from "./csv.js";
import { buildProfilesPerms, buildEndpoints, buildProcessAutomation } from "../assess/census-builders.js";

const basename = (p) => p.split("/").pop();

function sig(n, domain, subdomain, stype, title, detail, sev, path, ref, value = 1, unit = "items") {
  return {
    id: `SIG-Q-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value, unit },
    raw_severity: sev,
    evidence: { source: "query", artifact: basename(path), ref, rule: ref },
  };
}

const OWD_RANK = { Private: 0, ControlledByParent: 0, Read: 1, ReadWrite: 2, FullAccess: 3 };

// Python int(): whitespace-tolerant, digits only — throws on anything else.
function pyInt(v) {
  if (typeof v === "number") return Math.trunc(v);
  const t = String(v).trim();
  if (!/^[+-]?\d+$/.test(t)) throw new Error(`invalid int: ${v}`);
  return parseInt(t, 10);
}

// Python round(): banker's rounding at exact .5 halves.
function pyRound(x) {
  const floor = Math.floor(x);
  const diff = x - floor;
  if (diff < 0.5) return floor;
  if (diff > 0.5) return floor + 1;
  return floor % 2 === 0 ? floor : floor + 1;
}

// TWO distinct OWD judgments (SK correction 2026-08-17, doc-grounding task #16):
//   EXPOSURE — internal Public Read/Write(/Transfer) is the classic risk in its
//              own right (least-privilege baseline), regardless of external.
//   ANOMALY  — external more open than internal is a config inconsistency.
// Public Read Only (internal) = census watch, no finding (noise control).
const INTERNAL_OPEN = new Set(["ReadWrite", "ReadWriteTransfer", "FullAccess"]);

function hOwd(rows, path, n, inv) {
  const out = [];
  for (const r of rows) {
    const obj = (r.QualifiedApiName ?? "").trim();
    const internal = (r.InternalSharingModel ?? "").trim();
    const external = (r.ExternalSharingModel ?? "").trim();
    const ri = OWD_RANK[internal] ?? 0;
    const re = OWD_RANK[external] ?? 0;
    const anomaly = re > ri && re >= 1;
    const exposure = INTERNAL_OPEN.has(internal);
    const readOnly = internal === "Read";
    const extPublic = external === "ReadWrite" && !anomaly;
    if (inv && obj) {
      const parts = obj.split("__");
      const managed = obj.endsWith("__c") && parts.length >= 3;
      const issues = [];
      if (exposure) issues.push(`Public Read/Write (internal: ${internal}) — Well-Architected baseline is Public Read Only at most, Private for sensitive data${managed ? " (managed object, but OWD is YOUR setting)" : ""}`);
      else if (readOnly) issues.push("Public Read Only (internal) — acceptable per Well-Architected; confirm no sensitive data");
      if (anomaly) issues.push(`external (${external}) more open than internal (${internal})${managed && !exposure ? " — managed object, but OWD is YOUR setting" : ""}`);
      if (extPublic) issues.push("external Public Read/Write — Well-Architected: external Private unless compelling reason");
      inv.objectsOwd.push({
        name: obj, custom: obj.endsWith("__c"), managed,
        namespace: managed ? parts[0] : "", internal, external,
        issues,
        flag: exposure || (anomaly && external === "ReadWrite") ? "🔴 Fix"
          : readOnly || anomaly ? "🟡 Watch" : "✅ OK",
      });
    }
    if (exposure) {
      out.push(sig(n[0], "SV", "SV-03", "sharing",
        `${obj}: internal OWD is ${internal} (org-wide write access)`,
        `${obj} grants every internal user ${internal === "ReadWriteTransfer" ? "read/write/transfer" : "read/write"} by default — Salesforce Well-Architected recommends Public Read Only at most (Private for sensitive data), opening access via roles and sharing tools.`,
        "high", path, obj));
      n[0] += 1;
    }
    if (extPublic) {
      out.push(sig(n[0], "SV", "SV-03", "sharing",
        `${obj}: external OWD is Public Read/Write`,
        `${obj} grants external users org-wide read/write by default — Well-Architected: "set external OWDs to Private, unless you have a compelling business reason."`,
        "high", path, obj));
      n[0] += 1;
    }
    if (anomaly) {
      out.push(sig(n[0], "SV", "SV-03", "sharing",
        `${obj}: external OWD (${external}) more open than internal (${internal})`,
        `${obj} appears more accessible to external users (${external}) than internal (${internal}) — this violates Salesforce's platform constraint (external must be equal or more restrictive), so verify metadata integrity; if real, correct immediately.`,
        "high", path, obj));
      n[0] += 1;
    }
  }
  return out;
}

function hApexCoverage(rows, path, n) {
  let totCov = 0;
  let totUnc = 0;
  const zero = [];
  const zeroTriggers = [];
  for (const r of rows) {
    let cov;
    let unc;
    try {
      cov = pyInt(r.NumLinesCovered || 0);
      unc = pyInt(r.NumLinesUncovered || 0);
    } catch {
      continue;
    }
    totCov += cov;
    totUnc += unc;
    if (cov === 0 && unc > 0) {
      const nm = "ApexClassOrTrigger.Name" in r ? r["ApexClassOrTrigger.Name"] : "?";
      // 01q Id prefix = ApexTrigger (verified live) — triggers are the one
      // per-item coverage gate Salesforce blocks production deploys on.
      if (String(r.ApexClassOrTriggerId ?? "").startsWith("01q")) zeroTriggers.push(nm);
      else zero.push(nm);
    }
  }
  const total = totCov + totUnc;
  if (total === 0) return [];
  const pct = pyRound((100 * totCov) / total);
  // type apex_test_coverage_pct is a scorecard metric — feeds the scorecard, not a finding.
  const out = [sig(n[0], "CD", "CD-03", "apex_test_coverage_pct",
    `Org Apex test coverage ${pct}%`,
    `${totCov}/${total} lines covered org-wide${pct < 75 ? " — below the 75% aggregate required to deploy to production" : ""}.`,
    pct < 75 ? "high" : "low", path, "coverage", pct, "%")];
  n[0] += 1;
  if (zeroTriggers.length) {
    out.push(sig(n[0], "CD", "CD-03", "trigger_coverage_gap",
      `${zeroTriggers.length} trigger(s) at 0% coverage — production deploy blocker`,
      `Triggers with zero coverage: ${zeroTriggers.slice(0, 8).join(", ")}${zeroTriggers.length > 8 ? "…" : ""} — every trigger must have some coverage to deploy to production (the one per-item gate Salesforce enforces independently of the 75% aggregate).`,
      "high", path, "trigger 0% coverage", zeroTriggers.length, "triggers"));
    n[0] += 1;
  }
  if (zero.length) {
    out.push(sig(n[0], "CD", "CD-03", "test_quality",
      `${zero.length} Apex class(es) at 0% coverage`,
      `0% coverage: ${zero.slice(0, 8).join(", ")}${zero.length > 8 ? "…" : ""} — no per-class minimum exists, but 0% classes drag the org-wide 75% production-deploy gate (and every trigger must have some coverage to deploy).`,
      "medium", path, "0% coverage", zero.length, "classes"));
    n[0] += 1;
  }
  return out;
}

function hAdminUsers(rows, path, n) {
  const count = rows.length;
  // type "system_admins" is a scorecard metric — feeds the scorecard, not a finding.
  return [sig(n[0], "SV", "SV-02", "system_admins",
    `${count} System Administrators`, `${count} active users on the System Administrator profile.`,
    "medium", path, "admin count", count, "admins")];
}

function hInstalledPackages(rows, path, n, inv) {
  if (inv) {
    for (const r of rows) {
      inv.packages.push({
        name: r["SubscriberPackage.Name"] ?? r.Name ?? "?",
        namespace: r["SubscriberPackage.NamespacePrefix"] ?? "",
        version: r["SubscriberPackageVersion.Name"] ?? r["SubscriberPackageVersion.MajorVersion"] ?? "",
        issues: [], flag: "✅ OK",
      });
    }
  }
  if (!rows.length) return [];
  return [sig(n[0], "SG", "SG-01", "org_signal",
    `${rows.length} managed packages installed`,
    `${rows.length} managed package(s) — review versions/support.`, "low", path, "packages",
    rows.length, "packages")];
}

// ---- Wave 2 handlers ----

// SOQL already filters to stale rows (never logged in OR >180d), so the
// handler just splits and counts — no clock needed, stays deterministic.
function hStaleUsers(rows, path, n) {
  if (!rows.length) return [];
  const never = rows.filter((r) => !(r.LastLoginDate ?? "").trim()).length;
  const stale = rows.length - never;
  const out = [sig(n[0], "SV", "SV-02", "stale_users",
    `${rows.length} stale or never-logged-in active users`,
    `${never} never logged in, ${stale} inactive >180 days.`,
    "medium", path, "user hygiene", rows.length, "users")];
  n[0] += 1;
  if (rows.length >= 10) {
    out.push(sig(n[0], "SV", "SV-02", "user_hygiene",
      `${rows.length} active accounts nobody uses`,
      `${never} never-logged-in + ${stale} inactive >180 days (practitioner threshold — no official number; Salesforce guidance: deactivate departed users, audit login history regularly). Examples: ${rows.slice(0, 5).map((r) => r.Name).join(", ")}`,
      rows.length >= 50 ? "high" : "medium", path, "stale users", rows.length, "users"));
    n[0] += 1;
  }
  return out;
}

function depthOf(id, parent, memo) {
  if (memo.has(id)) return memo.get(id);
  memo.set(id, 1); // cycle guard
  const p = parent.get(id);
  const d = p && parent.has(p) ? depthOf(p, parent, memo) + 1 : (p ? 2 : 1);
  memo.set(id, d);
  return d;
}

function hRoleHierarchy(rows, path, n) {
  if (!rows.length) return [];
  const parent = new Map(rows.map((r) => [r.Id, (r.ParentRoleId ?? "").trim() || null]));
  const memo = new Map();
  let depth = 0;
  for (const r of rows) depth = Math.max(depth, depthOf(r.Id, parent, memo));
  const out = [sig(n[0], "SV", "SV-03", "role_depth",
    `Role hierarchy depth ${depth} (${rows.length} roles)`,
    `${rows.length} roles; deepest branch ${depth} levels.`,
    depth > 10 ? "high" : "low", path, "role depth", depth, "levels")];
  n[0] += 1;
  if (depth > 8) {
    out.push(sig(n[0], "SV", "SV-03", "role_depth_exceeded",
      `Role hierarchy ${depth} levels deep`,
      `Deepest branch is ${depth} levels — official best practice: "keep the role hierarchy to no more than 10 levels of branches" (sharing-recalculation performance and maintainability, not a data-exposure issue).`,
      "medium", path, "role depth", depth, "levels"));
    n[0] += 1;
  }
  return out;
}

const BLOAT_AMBER = 100;
const BLOAT_HIGH = 200;
function hFieldInventory(rows, path, n, inv) {
  const perObject = {};
  const totals = {};
  const newShape = rows.length && "TableEnumOrId" in rows[0];
  if (newShape) {
    // CustomField shape: every row IS a custom field; TableEnumOrId is the
    // object name for standard objects, a CustomObject Id for custom ones
    // (unresolvable from a lone CSV — grouped under the Id, still counted).
    for (const r of rows) {
      const key = (r.TableEnumOrId ?? "").trim();
      if (!key) continue;
      const label = /^0/.test(key) && key.length >= 15 ? `(custom object ${key.slice(0, 6)}…)` : key;
      perObject[label] = (perObject[label] ?? 0) + 1;
    }
  } else {
    for (const r of rows) {
      const obj = (r["EntityDefinition.QualifiedApiName"] ?? "").trim();
      const field = (r.QualifiedApiName ?? "").trim();
      if (!obj || !field) continue;
      totals[obj] = (totals[obj] ?? 0) + 1;
      if (field.endsWith("__c")) perObject[obj] = (perObject[obj] ?? 0) + 1;
    }
  }
  const out = [];
  for (const [obj, count] of Object.entries(perObject).sort()) {
    if (inv) {
      const total = newShape ? null : (totals[obj] ?? count);
      const pct = total ? Math.round((100 * count) / total) : null;
      inv.objectFields ??= [];
      inv.objectFields.push({
        name: obj, customFields: count, totalFields: total, customPct: pct,
        issues: count >= BLOAT_AMBER ? [`${count} custom fields`] : [],
        flag: count >= BLOAT_HIGH ? "🔴 Fix" : count >= BLOAT_AMBER ? "🟡 Watch" : "✅ OK",
      });
    }
    if (count < BLOAT_AMBER) continue;
    out.push(sig(n[0], "DM", "DM-02", "field_bloat",
      `${obj}: ${count} custom fields`,
      `${obj} carries ${count} custom fields (edition caps: 500 EE / 800 UE) — practitioner complexity threshold; layout sprawl, query cost, unclear data-model ownership.`,
      count >= BLOAT_HIGH ? "high" : "medium", path, obj, count, "fields"));
    n[0] += 1;
  }
  return out;
}

const seatWaste = (rows, nameKey, stype, domain, sub, label) => (path, n, inv) => {
  const out = [];
  for (const r of rows) {
    let total; let used;
    try {
      total = pyInt(r.TotalLicenses ?? 0);
      used = pyInt(r.UsedLicenses ?? 0);
    } catch { continue; }
    const unused = total - used;
    const wasteful = !(total < 10 || unused <= 0 || used / total >= 0.5);
    if (inv) {
      inv.licenses.push({
        name: String(r[nameKey] ?? "?"), kind: label, total, used, unused,
        utilization: total > 0 ? Math.round((100 * used) / total) : null,
        issues: wasteful ? [`${unused} unused seats (${Math.round((100 * used) / Math.max(total, 1))}% utilisation)`] : [],
        flag: wasteful ? "🟡 Watch" : "✅ OK",
      });
    }
    if (!wasteful) continue;
    out.push(sig(n[0], domain, sub, stype,
      `${r[nameKey]}: ${unused} of ${total} ${label} seats unused`,
      `${r[nameKey]} — ${used}/${total} assigned (${Math.round((100 * used) / total)}% utilisation). Cost hygiene (practitioner threshold, no official number): potential shelfware to review before renewal.`,
      "low", path, String(r[nameKey] ?? ""), unused, "seats"));
    n[0] += 1;
  }
  return out;
};
const hUserLicenses = (rows, path, n, inv) => seatWaste(rows, "Name", "license_waste", "SG", "SG-01", "user-license")(path, n, inv);
const hPslLicenses = (rows, path, n, inv) => seatWaste(rows, "MasterLabel", "psl_waste", "SG", "SG-01", "permission-set-license")(path, n, inv);

const SENSITIVE_SECTION = /profile|permission|sharing|certificate|connected app|external client|password|session|identity/i;
function hAuditTrail(rows, path, n) {
  if (!rows.length) return [];
  const out = [sig(n[0], "SG", "SG-01", "setup_churn",
    `${rows.length} setup changes in the audit window`,
    `${rows.length} Setup Audit Trail entries in the retained window (query capped at 2000).`,
    "low", path, "setup churn", rows.length, "changes")];
  n[0] += 1;
  // Change-management lens: config changes made directly (vs deployed).
  const DIRECT = /customize|workflow rule|validation rule|page layout|field/i;
  const direct = rows.filter((r) => DIRECT.test(r.Action ?? "") || DIRECT.test(r.Section ?? ""));
  if (direct.length) {
    const pct = Math.round((100 * direct.length) / rows.length);
    out.push(sig(n[0], "SG", "SG-03", "change_mgmt",
      `${pct}% of recent setup actions are direct config changes`,
      `${direct.length} of ${rows.length} audit entries touch Customize/Workflow/Validation/Layout/Field actions. If this org is PRODUCTION and changes normally arrive via deployments, that's change-management debt — disregard if direct config is the deliberate process.`,
      pct >= 25 ? "medium" : "low", path, "change management", pct, "%"));
    n[0] += 1;
  }
  const sensitive = rows.filter((r) => SENSITIVE_SECTION.test(r.Section ?? ""));
  if (sensitive.length) {
    const sections = [...new Set(sensitive.map((r) => r.Section))].slice(0, 6).join(", ");
    out.push(sig(n[0], "SV", "SV-07", "audit_sensitive",
      `${sensitive.length} security-sensitive setup changes`,
      `Changes touching ${sections} — review for intent and change-control coverage.`,
      "medium", path, "audit trail", sensitive.length, "changes"));
    n[0] += 1;
  }
  return out;
}

// Org limits — normalized entries [{ name, max, remaining }] from either the
// REST /limits shape or `sf org list limits --json`. Only the limits our
// scorecard reads get metric signals; any limit >=90% used becomes a finding.
const LIMIT_METRIC = { DailyApiRequests: "api_usage_pct", DataStorageMB: "data_storage_pct" };
// LDV lens: APPROXIMATE record counts (numbers only — Salesforce's
// purpose-built endpoint; record contents are never read).
export function recordCountSignals(rows, n, inv = null) {
  const sorted = [...rows].map((r) => ({ name: r.name, count: Number(r.count) || 0 }))
    .sort((a, b) => b.count - a.count);
  if (inv) {
    inv.recordCounts = sorted.slice(0, 30).map((r) => ({
      name: r.name, count: r.count,
      issues: r.count >= 10_000_000 ? ["10M+ rows — deep LDV territory"]
        : r.count >= 1_000_000 ? ["1M+ rows — LDV considerations apply"] : [],
      flag: r.count >= 10_000_000 ? "🔴 Fix" : r.count >= 1_000_000 ? "🟡 Watch" : "✅ OK",
    }));
  }
  const out = [];
  const big = sorted.filter((r) => r.count >= 1_000_000);
  for (const r of big.slice(0, 10)) {
    out.push(sig(n[0], "PS", "PS-01", "ldv_object",
      `${r.name}: ~${(r.count / 1_000_000).toFixed(1)}M records`,
      `Approximate count ${r.count.toLocaleString()} (numbers only — no contents read). At this volume, selectivity, indexing, skinny tables and archiving strategy stop being optional — documented LDV territory${r.count >= 10_000_000 ? "; past 10M, treat every new report/automation on this object as a performance decision" : ""}.`,
      r.count >= 10_000_000 ? "high" : "medium", "record_counts", r.count, "records"));
    n[0] += 1;
  }
  return out;
}

export function limitsToSignals(entries, n, path = "org_limits.json") {
  const out = [];
  const hot = [];
  for (const e of entries) {
    if (!e || typeof e.max !== "number" || e.max <= 0 || typeof e.remaining !== "number") continue;
    const pct = Math.round((100 * (e.max - e.remaining)) / e.max);
    if (LIMIT_METRIC[e.name]) {
      out.push(sig(n[0], e.name === "DailyApiRequests" ? "PS" : "DM",
        e.name === "DailyApiRequests" ? "PS-02" : "DM-04", LIMIT_METRIC[e.name],
        `${e.name} at ${pct}%`, `${e.max - e.remaining} of ${e.max} used.`,
        pct >= 90 ? "high" : "low", path, e.name, pct, "%"));
      n[0] += 1;
    }
    if (pct >= 90) hot.push(`${e.name} ${pct}%`);
  }
  if (hot.length) {
    out.push(sig(n[0], "PS", "PS-02", "limits_headroom",
      `${hot.length} org limit(s) at 90%+ capacity`,
      `Near-exhausted: ${hot.slice(0, 8).join(", ")}. API requests are a soft limit — sustained overage triggers 403 REQUEST_LIMIT_EXCEEDED; data storage past 100% degrades performance in production (sandboxes hard-block). Plan archiving/optimisation now.`,
      "high", path, "org limits", hot.length, "limits"));
    n[0] += 1;
  }
  return out;
}

// `sf org list limits --json` → normalized entries
export function parseCliLimits(json) {
  const rows = json?.result ?? [];
  return rows.map((r) => ({ name: r.name, max: r.max, remaining: r.remaining }));
}

// REST /services/data/vXX.0/limits → normalized entries
export function parseRestLimits(obj) {
  return Object.entries(obj ?? {})
    .filter(([, v]) => v && typeof v === "object" && "Max" in v)
    .map(([name, v]) => ({ name, max: v.Max, remaining: v.Remaining }));
}

// ---- Setup-census handlers (CSV path — mirrors the live probe census) ----
// Cross-file families (profiles+counts, endpoints, data-integrity) stash raw
// rows on inv and are assembled once every file is parsed.
const stash = (key) => (rows, path, n, inv) => { if (inv) (inv._stash ??= {})[key] = rows; return []; };
const hNetworks = (rows, path, n, inv) => {
  if (inv) {
    inv.experience ??= [];
    inv.experience.push(...rows.map((r) => ({ type: "Experience site", name: r.Name, detail: r.Status ?? "",
      issues: r.Status === "DownForMaintenance" ? ["previously live, now offline to members — confirm intentional"]
        : r.Status === "UnderConstruction" ? ["never published — normal during build; remove if abandoned"] : [],
      flag: r.Status === "DownForMaintenance" ? "🟡 Watch" : "✅ OK" })));
  }
  return [];
};
const hSites = (rows, path, n, inv) => {
  if (inv) {
    inv.experience ??= [];
    inv.experience.push(...rows.map((r) => ({ type: "Custom site", name: r.Name, detail: "", issues: [], flag: "✅ OK" })));
  }
  return [];
};
const hSharingSets = (rows, path, n, inv) => {
  if (inv) {
    inv.experience ??= [];
    inv.experience.push(...rows.map((r) => ({ type: "Sharing set", name: r.Name, detail: "external sharing", issues: [], flag: "✅ OK" })));
  }
  return [];
};
const hRecordTypes = (rows, path, n, inv) => {
  const per = {};
  for (const r of rows) {
    const o = (per[r.SobjectType] ??= { count: 0, inactive: 0 });
    o.count += 1;
    if (String(r.IsActive) !== "true") o.inactive += 1;
  }
  if (inv) inv.recordTypes = Object.entries(per).sort().map(([obj, c]) => ({
    object: obj, count: c.count, inactive: c.inactive,
    issues: c.count > 12 ? [`${c.count} record types — process-variant sprawl`] : [],
    flag: c.count > 12 ? "🟡 Watch" : "✅ OK",
  }));
  const out = [];
  for (const rt of (inv?.recordTypes ?? []).filter((x) => x.count > 12)) {
    out.push(sig(n[0], "DM", "DM-06", "rt_proliferation",
      `${rt.object}: ${rt.count} record types`,
      `${rt.count} record types on one object — "how many process variants does the strategy require?" (practitioner cap ~12-20; each variant multiplies layouts, automation and training).`,
      "medium", path, rt.object, rt.count, "record types"));
    n[0] += 1;
  }
  return out;
};

const hDashboards = (rows, path, n, inv) => {
  const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString();
  if (inv) inv.dashboards = rows.map((r) => {
    const stale = !r.LastReferencedDate || r.LastReferencedDate < yearAgo;
    return { name: r.Title ?? r.Id, last: (r.LastReferencedDate ?? "never").slice(0, 10),
      issues: stale ? ["not referenced in 12+ months"] : [], flag: stale ? "🟡 Watch" : "✅ OK" };
  });
  const stale = (inv?.dashboards ?? []).filter((r) => r.flag !== "✅ OK");
  if (!stale.length) return [];
  const out = [sig(n[0], "DM", "DM-03", "stale_reporting",
    `${stale.length} dashboard(s) unreferenced for 12+ months`,
    `Cleanup candidates (setup data only — no record contents read): ${stale.slice(0, 5).map((r) => r.name).join(", ")}`,
    "low", path, "dashboards", stale.length, "dashboards")];
  n[0] += 1;
  return out;
};

const hReleaseUpdates = (rows, path, n, inv) => {
  const today = new Date().toISOString().slice(0, 10);
  const out = [];
  if (inv) inv.releaseUpdates = rows.map((r) => {
    const overdue = r.Status === "Invocable" && (r.DueDate ?? "9999") < today;
    return { name: r.DurableId, label: r.ReleaseLabel ?? "", category: r.Category ?? "",
      status: r.Status, due: r.DueDate ?? "",
      issues: overdue ? ["past due date — evaluate, test, apply"] : [],
      flag: overdue ? "🔴 Fix" : r.Status === "Invocable" ? "🟡 Watch" : "✅ OK" };
  });
  const overdue = (inv?.releaseUpdates ?? []).filter((r) => r.flag === "🔴 Fix");
  if (overdue.length) {
    out.push(sig(n[0], "SV", "SV-02", "release_update_overdue",
      `${overdue.length} release update(s) past their due date`,
      `Overdue release updates get force-enabled by Salesforce eventually — evaluate and apply on YOUR schedule, in a sandbox first. e.g. ${overdue.slice(0, 4).map((r) => r.name).join(", ")}`,
      "medium", path, "release updates", overdue.length, "updates"));
    n[0] += 1;
  }
  return out;
};
const hScontrols = (rows, path, n, inv) => {
  if (!rows.length) return [];
  if (inv) inv.scontrols = rows.map((r) => ({ name: r.Name, issues: ["S-Controls deprecated since 2010 — replace with LWC/VF and delete"], flag: "🔴 Fix" }));
  const out = [sig(n[0], "CD", "CD-02", "scontrol_relic",
    `${rows.length} S-Control(s) still present`,
    `S-Controls were deprecated in 2010 and run only in Classic. Replace with LWC (or VF) and delete: ${rows.slice(0, 5).map((r) => r.Name).join(", ")}`,
    "medium", path, "scontrols", rows.length, "scontrols")];
  n[0] += 1;
  return out;
};
const hCustomSettings = (rows, path, n, inv) => {
  if (inv) inv.customSettings = rows.map((r) => ({ name: r.QualifiedApiName, label: r.Label ?? "", issues: [], flag: "✅ OK" }));
  if (!rows.length) return [];
  const out = [sig(n[0], "DM", "DM-04", "custom_settings_config",
    `${rows.length} custom setting(s) holding configuration`,
    `Custom settings work, but their DATA doesn't deploy with metadata — Custom Metadata Types are the documented preference for configuration-as-data. Review candidates: ${rows.slice(0, 5).map((r) => r.QualifiedApiName).join(", ")}`,
    "low", path, "custom settings", rows.length, "settings")];
  n[0] += 1;
  return out;
};

// Evidence sentinel: an empty result still proves the query RAN (empty arrays
// are dropped in inventory merge, and no-data must never read as no-usage).
const hAsyncRuns = (rows, path, n, inv) => {
  if (inv) inv.asyncRuns = [{ nm: "__evidence__", cnt: 0 }, ...rows];
  return [];
};
const hScheduledJobs = (rows, path, n, inv) => {
  if (inv) inv.scheduledJobs = rows.map((r) => ({
    name: r.CronJobDetail?.Name ?? r["CronJobDetail.Name"] ?? "scheduled job",
    state: r.State ?? "", next: r.NextFireTime ?? "",
    issues: ["ERROR", "BLOCKED"].includes(r.State) ? [`state ${r.State}`] : [],
    flag: ["ERROR", "BLOCKED"].includes(r.State) ? "🟡 Watch" : "✅ OK",
  }));
  return [];
};
const hFlexQueue = (rows, path, n, inv) => {
  const cnt = Number(rows[0]?.cnt) || 0;
  if (!cnt) return [];
  const out = [sig(n[0], "PS", "PS-02", "flex_backlog",
    `${cnt} async job(s) holding in the Apex flex queue`,
    `${cnt} job(s) waiting in the flex queue (cap 100)${cnt >= 90 ? " — near the cap; new jobs will be rejected" : ""}. Sustained backlog = async throughput bottleneck.`,
    cnt >= 90 ? "medium" : "low", path, "flex queue", cnt, "jobs")];
  n[0] += 1;
  return out;
};

const hPsgs = (rows, path, n, inv) => {
  if (inv) {
    inv.psgs = rows.map((r) => ({ name: r.DeveloperName, label: r.MasterLabel, status: r.Status ?? "", issues: [], flag: "✅ OK" }));
    (inv._stash ??= {}).psgNames = Object.fromEntries(rows.filter((r) => r.Id).map((r) => [r.Id, r.DeveloperName]));
  }
  return [];
};
const hVfPages = (rows, path, n, inv) => {
  if (inv) inv.vfPages = rows.map((r) => ({ name: r.Name, apiVersion: r.ApiVersion, issues: ["legacy VF — migration consideration"], flag: "🟡 Watch" }));
  if (!rows.length) return [];
  const out = [sig(n[0], "CD", "CD-02", "vf_legacy",
    `${rows.length} Visualforce page(s) in service`,
    `Legacy framework — plan LWC migration for actively-used pages.`, "low", path, "visualforce", rows.length, "pages")];
  n[0] += 1;
  return out;
};
const hStaticResources = (rows, path, n, inv) => {
  const mapped = rows.map((r) => {
    const kb = Math.round((Number(r.BodyLength) || 0) / 1024);
    const nearCap = kb > 4096;
    const big = kb > 1024;
    return { name: r.Name, sizeKB: kb,
      issues: nearCap ? [`${kb} KB — approaching the 5 MB per-resource limit`] : big ? [`${kb} KB (page-performance opinion; limits: 5 MB each / 250 MB org)`] : [],
      flag: nearCap ? "🔴 Fix" : big ? "🟡 Watch" : "✅ OK" };
  });
  if (inv) inv.staticResources = mapped;
  const big = mapped.filter((r) => r.sizeKB > 1024);
  if (!big.length) return [];
  const out = [sig(n[0], "PS", "PS-02", "static_bloat",
    `${big.length} static resource(s) over 1 MB`,
    `Large static resources slow page loads. e.g. ${big.slice(0, 4).map((r) => `${r.name} (${r.sizeKB} KB)`).join(", ")}`,
    "low", path, "static resources", big.length, "resources")];
  n[0] += 1;
  return out;
};
const hCustomTabs = (rows, path, n, inv) => {
  if (inv) inv.customTabs = rows.map((r) => ({ name: r.Name, object: r.SobjectName ?? "", issues: [], flag: "✅ OK" }));
  return [];
};
const hCmdtTypes = (rows, path, n, inv) => {
  if (inv) inv.cmdtTypes = rows.map((r) => ({ name: r.QualifiedApiName, label: r.Label ?? "", issues: [], flag: "✅ OK" }));
  return [];
};

const HANDLERS = {
  owd: hOwd,
  admin_users: hAdminUsers,
  installed_packages: hInstalledPackages,
  apex_coverage: hApexCoverage,
  stale_users: hStaleUsers,
  role_hierarchy: hRoleHierarchy,
  field_inventory: hFieldInventory,
  user_licenses: hUserLicenses,
  psl_licenses: hPslLicenses,
  audit_trail: hAuditTrail,
  networks: hNetworks,
  sites: hSites,
  sharing_sets: hSharingSets,
  psgs: hPsgs,
  vf_pages: hVfPages,
  static_resources: hStaticResources,
  cmdt_types: hCmdtTypes,
  custom_tabs: hCustomTabs,
  custom_objects_map: stash("objMap"),
  profiles_perms: stash("profiles"),
  permsets_perms: stash("permsets"),
  profile_user_counts: stash("profCounts"),
  psa_counts: stash("psaCounts"),
  record_types: hRecordTypes,
  dashboards: hDashboards,
  release_updates: hReleaseUpdates,
  scontrols: hScontrols,
  custom_settings: hCustomSettings,
  apex_chars_classes: stash("apexCharsClasses"),
  apex_chars_triggers: stash("apexCharsTriggers"),
  async_runs: hAsyncRuns,
  scheduled_jobs: hScheduledJobs,
  flex_queue: hFlexQueue,
  psg_components: stash("psgComponents"),
  psg_assign_counts: stash("psgAssignCounts"),
  muting_permsets: stash("muting"),
  profile_owned: stash("profileOwned"),
  remote_sites: stash("remoteSites"),
  named_credentials: stash("namedCreds"),
  duplicate_rules: stash("dupRules"),
  matching_rules: stash("matchingRules"),
  global_value_sets: stash("gvs"),
  workflow_rules: stash("workflowRules"),
};

// Live vitals must NOT run these (the probe census covers them there).
export const CENSUS_QUERY_IDS = new Set([
  "networks", "sites", "sharing_sets", "psgs", "vf_pages", "static_resources",
  "cmdt_types", "custom_objects_map", "profiles_perms", "permsets_perms",
  "profile_user_counts", "psa_counts", "psg_components", "psg_assign_counts",
  "muting_permsets", "profile_owned", "async_runs", "scheduled_jobs",
  "release_updates", "scontrols", "custom_settings", "apex_chars_classes", "apex_chars_triggers", "dashboards", "record_types",
  "remote_sites", "named_credentials",
  "duplicate_rules", "matching_rules", "global_value_sets", "workflow_rules", "custom_tabs",
]);

// Assemble the cross-file census families once all CSVs are parsed.
export function assembleCensus(inv, n, signals) {
  const st = inv._stash ?? {};
  if (st.profiles || st.permsets) {
    const uc = Object.fromEntries((st.profCounts ?? []).map((r) => [r.pid, Number(r.cnt) || 0]));
    const pc = Object.fromEntries((st.psaCounts ?? []).map((r) => [r.pid, Number(r.cnt) || 0]));
    const members = {};
    for (const c of st.psgComponents ?? []) (members[c.PermissionSetId] ??= []).push(c.PermissionSetGroupId);
    const built = buildProfilesPerms(st.profiles ?? [], st.permsets ?? [], uc, pc, n, {
      members,
      groupUsers: Object.fromEntries((st.psgAssignCounts ?? []).map((r) => [r.pid, Number(r.cnt) || 0])),
      groupNames: st.psgNames ?? {},
      mutingCount: Number((st.muting ?? [])[0]?.cnt) || 0,
      customProfileIds: new Set((st.profileOwned ?? []).filter((r) => String(r.IsCustom) === "true").map((r) => r.ProfileId)),
    });
    inv.profilesPerms = built.rows;
    signals.push(...built.signals);
  }
  if (st.apexCharsClasses || st.apexCharsTriggers) {
    const chars = (Number(st.apexCharsClasses?.[0]?.chars) || 0) + (Number(st.apexCharsTriggers?.[0]?.chars) || 0);
    const CAP = 6_000_000;
    const pct = Math.round((100 * chars) / CAP);
    if (chars > 0) {
      signals.push(sig(n[0], "CD", "CD-02", "apex_code_size",
        `Apex code: ${Math.round(chars / 1000)}k characters (~${pct}% of the 6M org limit)`,
        `${chars.toLocaleString()} characters of Apex (classes + triggers, comments excluded). Note: this sum INCLUDES test classes, which Salesforce's 6M limit excludes — true limit usage is lower${pct >= 80 ? "; still, verify headroom before large installs" : ""}.`,
        pct >= 80 ? "medium" : "low", "apex_chars", pct, "%"));
      n[0] += 1;
    }
  }
  if (st.remoteSites || st.namedCreds) {
    const built = buildEndpoints(st.remoteSites ?? [], st.namedCreds ?? [], n);
    inv.integrationEndpoints = built.rows;
    signals.push(...built.signals);
  }
  if (st.dupRules || st.matchingRules || st.gvs) {
    inv.dataIntegrity = [
      ...(st.dupRules ?? []).map((r) => ({ type: "Duplicate Rule", name: r.DeveloperName, detail: r.SobjectType ?? "",
        issues: String(r.IsActive) === "true" ? [] : ["inactive"], flag: String(r.IsActive) === "true" ? "✅ OK" : "🟡 Watch" })),
      ...(st.matchingRules ?? []).map((r) => ({ type: "Matching Rule", name: r.DeveloperName, detail: r.SobjectType ?? "", issues: [], flag: "✅ OK" })),
      ...(st.gvs ?? []).map((r) => ({ type: "Global Value Set", name: r.DeveloperName, detail: "", issues: [], flag: "✅ OK" })),
    ];
  }
  if (st.workflowRules) {
    const built = buildProcessAutomation(st.workflowRules, n);
    inv.processAutomation = built.rows;
    signals.push(...built.signals);
  }
  if (st.objMap && inv.objectFields) {
    const idName = Object.fromEntries(st.objMap.map((o) => [o.Id,
      `${o.NamespacePrefix ? o.NamespacePrefix + "__" : ""}${o.DeveloperName}__c`]));
    for (const row of inv.objectFields) {
      const mch = row.name.match(/^\(custom object (\w{6})…\)$/);
      if (mch) {
        const full = Object.entries(idName).find(([id]) => id.startsWith(mch[1]));
        if (full) row.name = full[1];
      }
    }
  }
  delete inv._stash;
}

// Query ids that actually produce signals today — the org-connect fetch and
// the transparency copy both key off this, so the UI never advertises work
// that would be silently skipped. (role_hierarchy / field_inventory handlers
// are v0.2 Wave 2 work.)
export const SUPPORTED_QUERY_IDS = Object.keys(HANDLERS);

// One CSV -> signals. `path` names the query (basename minus extension routes it).
export function parseCsvFile(path, text, n, warnings = [], inv = null) {
  const qid = basename(path).replace(/\.[^.]*$/, "");
  return parseRows(qid, parseCSVObjects(text), n, warnings, path, inv);
}

// Row-object entry point — shared by the CSV path and the org-connect path
// (REST query results flattened to the same row shape the CSVs produce).
export const emptyQueryInventory = () => ({ objectsOwd: [], packages: [], licenses: [] });

export function parseRows(qid, rows, n, warnings = [], path = `${qid}.csv`, inv = null) {
  const fn = HANDLERS[qid];
  if (!fn) {
    warnings.push(`no handler for query '${qid}' — skipped`);
    return [];
  }
  return fn(rows, path, n, inv);
}

// files: [{ path, text }] — *.csv per query, plus org_limits.json from
// `sf org list limits --json`. Sorted by path like the Python glob.
export function parse(files, org = "UNKNOWN-ORG") {
  const n = [1];
  const signals = [];
  const warnings = [];
  const inv = emptyQueryInventory();
  const csvs = files
    .filter((f) => f.path.toLowerCase().endsWith(".csv"))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  for (const f of csvs) {
    try {
      signals.push(...parseCsvFile(f.path, f.text, n, warnings, inv));
    } catch (e) {
      warnings.push(`skipped ${f.path}: ${e.message}`);
    }
  }
  for (const f of files.filter((x) => basename(x.path).toLowerCase() === "org_limits.json")) {
    try {
      signals.push(...limitsToSignals(parseCliLimits(JSON.parse(f.text)), n, basename(f.path)));
    } catch (e) {
      warnings.push(`skipped ${f.path}: ${e.message}`);
    }
  }
  for (const f of files.filter((x) => basename(x.path).toLowerCase() === "record_counts.json")) {
    try {
      const doc = JSON.parse(f.text);
      signals.push(...recordCountSignals(doc.sObjects ?? doc.result?.sObjects ?? [], n, inv));
    } catch (e) {
      warnings.push(`skipped ${f.path}: ${e.message}`);
    }
  }
  assembleCensus(inv, n, signals);
  return {
    meta: {
      org,
      generated: new Date().toISOString(),
      orgscope_version: "0.4",
      sources: ["query"],
    },
    signals,
    warnings,
    inventory: inv,
  };
}
