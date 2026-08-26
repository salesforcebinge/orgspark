// orgspark — the PROBE CENSUS: the live scan's version of describe-first.
// One resilient read-only query per setup entity (every query below verified
// against a real org, 2026-08-17); feature-gated orgs log "not enabled"
// honestly instead of failing. This is what closes Experience Cloud, sharing
// sets, permission rosters, VF, static resources, endpoints, data-integrity
// and workflow coverage without a single file upload.

import { sfFetch } from "./oauth.js";

const API = "v67.0";
const q = (api, soql) => `/services/data/${API}/${api === "tooling" ? "tooling/" : ""}query?q=${encodeURIComponent(soql)}`;

async function all(api, soql) {
  let url = q(api, soql);
  const records = [];
  for (;;) {
    const page = await sfFetch(url);
    records.push(...(page.records ?? []));
    if (page.done || !page.nextRecordsUrl) break;
    url = page.nextRecordsUrl;
  }
  return records;
}

function sig(n, domain, subdomain, stype, title, detail, sev, ref, value = 1, unit = "items") {
  return {
    id: `SIG-PC-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value, unit },
    raw_severity: sev,
    evidence: { source: "query", artifact: "setup census (live)", ref, rule: ref },
  };
}

import { buildProfilesPerms, buildEndpoints, buildProcessAutomation } from "../assess/census-builders.js";
export { buildProfilesPerms, buildEndpoints, buildProcessAutomation };

// ---- orchestration ----
export const PROBE_CALLS = 42;

export async function runProbeCensus(onStatus) {
  const inv = {};
  const signals = [];
  const warnings = [];
  const n = [1];
  const tryProbe = async (label, fn) => {
    onStatus?.(`Setup census: ${label}…`);
    try { await fn(); } catch (e) { warnings.push(`census ${label}: ${String(e.message).slice(0, 90)} — skipped (feature not enabled?)`); }
  };

  await tryProbe("Experience Cloud", async () => {
    const nets = await all("data", "SELECT Name, Status FROM Network");
    const sites = await all("data", "SELECT Name FROM Site");
    const ss = await all("data", "SELECT Name FROM SharingSet");
    inv.experience = [
      ...nets.map((r) => ({ type: "Experience site", name: r.Name, detail: r.Status ?? "",
        issues: r.Status === "DownForMaintenance" ? ["previously live, now offline to members — confirm intentional"]
          : r.Status === "UnderConstruction" ? ["never published — normal during build; remove if abandoned"] : [],
        flag: r.Status === "DownForMaintenance" ? "🟡 Watch" : "✅ OK" })),
      ...sites.map((r) => ({ type: "Custom site", name: r.Name, detail: "", issues: [], flag: "✅ OK" })),
      ...ss.map((r) => ({ type: "Sharing set", name: r.Name, detail: "external sharing", issues: [], flag: "✅ OK" })),
    ];
  });

  await tryProbe("Agentforce & bots", async () => {
    const bots = await all("data", "SELECT Id, DeveloperName, BotUserId FROM BotDefinition");
    const versions = await all("data", "SELECT Id, BotDefinitionId, Status, VersionNumber FROM BotVersion");
    inv.agents = [];
    for (const b of bots) {
      const active = versions.filter((v) => v.BotDefinitionId === b.Id && v.Status === "Active").length;
      const issues = active ? [] : ["no active version — dormant agent (verify before deleting)"];
      if (!b.BotUserId) issues.push("no dedicated run-as user configured");
      inv.agents.push({ kind: "Bot", name: b.DeveloperName, detail: `${active} active version(s)`, issues,
        flag: issues.length ? "🟡 Watch" : "✅ OK" });
      if (!active) {
        signals.push(sig(n[0], "CD", "CD-13", "agent_dormant",
          `Bot '${b.DeveloperName}' has no active version`,
          `A defined agent nobody can talk to — verify, then retire or activate.`, "low", b.DeveloperName));
        n[0] += 1;
      }
    }
    // Documented Tooling names (Agentforce dev guide); orgs without the
    // feature answer "not supported" and the probe skips honestly.
    try {
      for (const r of await all("tooling", "SELECT Id, DeveloperName FROM GenAiPlannerDefinition"))
        inv.agents.push({ kind: "Agent planner", name: r.DeveloperName, detail: "", issues: [], flag: "✅ OK" });
      for (const r of await all("tooling", "SELECT Id, DeveloperName FROM GenAiFunctionDefinition"))
        inv.agents.push({ kind: "Action", name: r.DeveloperName, detail: "", issues: [], flag: "✅ OK" });
    } catch { /* GenAI not provisioned — bots half already censused */ }
    if (!inv.agents.length) delete inv.agents;
  });

  await tryProbe("record counts (LDV — numbers only, never contents)", async () => {
    const doc = await sfFetch(`/services/data/v61.0/limits/recordCount`);
    const { recordCountSignals } = await import("../ingest/query.js");
    const nn = [n[0]];
    const out = recordCountSignals(doc?.sObjects ?? [], nn, inv);
    for (const s2 of out) signals.push(s2);
    n[0] = nn[0];
  });

  await tryProbe("dashboards", async () => {
    const rows = await all("data", "SELECT Id, Title, LastReferencedDate FROM Dashboard");
    const yearAgo = new Date(Date.now() - 365 * 864e5).toISOString();
    inv.dashboards = rows.map((r) => {
      const stale = !r.LastReferencedDate || r.LastReferencedDate < yearAgo;
      return { name: r.Title ?? r.Id, last: (r.LastReferencedDate ?? "never").slice(0, 10),
        issues: stale ? ["not referenced in 12+ months"] : [], flag: stale ? "🟡 Watch" : "✅ OK" };
    });
    const stale = inv.dashboards.filter((r) => r.flag !== "✅ OK");
    if (stale.length) {
      signals.push(sig(n[0], "DM", "DM-03", "stale_reporting",
        `${stale.length} dashboard(s) unreferenced for 12+ months`,
        `Cleanup candidates (setup data only — no record contents read): ${stale.slice(0, 5).map((r) => r.name).join(", ")}`,
        "low", "dashboards"));
      n[0] += 1;
    }
  });

  await tryProbe("release updates, relics & code size", async () => {
    const today = new Date().toISOString().slice(0, 10);
    const rus = await all("tooling", "SELECT DurableId, ReleaseLabel, Category, Status, DueDate FROM ReleaseUpdate WHERE Status IN ('Invocable','Info')");
    inv.releaseUpdates = rus.map((r) => {
      const overdue = r.Status === "Invocable" && (r.DueDate ?? "9999") < today;
      return { name: r.DurableId, label: r.ReleaseLabel ?? "", category: r.Category ?? "",
        status: r.Status, due: r.DueDate ?? "",
        issues: overdue ? ["past due date — evaluate, test, apply"] : [],
        flag: overdue ? "🔴 Fix" : r.Status === "Invocable" ? "🟡 Watch" : "✅ OK" };
    });
    const overdue = inv.releaseUpdates.filter((r) => r.flag === "🔴 Fix");
    if (overdue.length) {
      signals.push(sig(n[0], "SV", "SV-02", "release_update_overdue",
        `${overdue.length} release update(s) past their due date`,
        `Overdue release updates get force-enabled by Salesforce eventually — evaluate and apply on YOUR schedule, in a sandbox first. e.g. ${overdue.slice(0, 4).map((r) => r.name).join(", ")}`,
        "medium", "release updates"));
      n[0] += 1;
    }
    const scs = await all("tooling", "SELECT Id, Name FROM Scontrol");
    if (scs.length) {
      inv.scontrols = scs.map((r) => ({ name: r.Name, issues: ["S-Controls deprecated since 2010 — replace with LWC/VF and delete"], flag: "🔴 Fix" }));
      signals.push(sig(n[0], "CD", "CD-02", "scontrol_relic",
        `${scs.length} S-Control(s) still present`,
        `S-Controls were deprecated in 2010 and run only in Classic. Replace with LWC (or VF) and delete: ${scs.slice(0, 5).map((r) => r.Name).join(", ")}`,
        "medium", "scontrols"));
      n[0] += 1;
    }
    const cset = await all("data", "SELECT QualifiedApiName, Label FROM EntityDefinition WHERE IsCustomSetting = true");
    inv.customSettings = cset.map((r) => ({ name: r.QualifiedApiName, label: r.Label ?? "", issues: [], flag: "✅ OK" }));
    if (cset.length) {
      signals.push(sig(n[0], "DM", "DM-04", "custom_settings_config",
        `${cset.length} custom setting(s) holding configuration`,
        `Custom settings work, but their DATA doesn't deploy with metadata — Custom Metadata Types are the documented preference for configuration-as-data. Review candidates: ${cset.slice(0, 5).map((r) => r.QualifiedApiName).join(", ")}`,
        "low", "custom settings"));
      n[0] += 1;
    }
    const cc = Number((await all("tooling", "SELECT SUM(LengthWithoutComments) chars FROM ApexClass"))[0]?.chars) || 0;
    const tc = Number((await all("tooling", "SELECT SUM(LengthWithoutComments) chars FROM ApexTrigger"))[0]?.chars) || 0;
    const chars = cc + tc;
    if (chars > 0) {
      const pct = Math.round((100 * chars) / 6_000_000);
      signals.push(sig(n[0], "CD", "CD-02", "apex_code_size",
        `Apex code: ${Math.round(chars / 1000)}k characters (~${pct}% of the 6M org limit)`,
        `${chars.toLocaleString()} characters of Apex (classes + triggers, comments excluded). Note: this sum INCLUDES test classes, which Salesforce's 6M limit excludes — true limit usage is lower${pct >= 80 ? "; still, verify headroom before large installs" : ""}.`,
        pct >= 80 ? "medium" : "low", "apex_chars"));
      n[0] += 1;
    }
  });

  await tryProbe("async job activity", async () => {
    const runs = await all("data", "SELECT ApexClass.Name nm, COUNT(Id) cnt FROM AsyncApexJob GROUP BY ApexClass.Name");
    inv.asyncRuns = [{ nm: "__evidence__", cnt: 0 }, ...runs];
    const sched = await all("data", "SELECT CronJobDetail.Name, State, NextFireTime FROM CronTrigger WHERE CronJobDetail.JobType = '7'");
    inv.scheduledJobs = sched.map((r) => ({
      name: r.CronJobDetail?.Name ?? "scheduled job", state: r.State ?? "", next: r.NextFireTime ?? "",
      issues: ["ERROR", "BLOCKED"].includes(r.State) ? [`state ${r.State}`] : [],
      flag: ["ERROR", "BLOCKED"].includes(r.State) ? "🟡 Watch" : "✅ OK",
    }));
    const hold = Number((await all("data", "SELECT COUNT(Id) cnt FROM AsyncApexJob WHERE Status = 'Holding'"))[0]?.cnt) || 0;
    if (hold) {
      signals.push(sig(n[0], "PS", "PS-02", "flex_backlog",
        `${hold} async job(s) holding in the Apex flex queue`,
        `${hold} job(s) waiting in the flex queue (cap 100)${hold >= 90 ? " — near the cap; new jobs will be rejected" : ""}. Sustained backlog = async throughput bottleneck.`,
        hold >= 90 ? "medium" : "low", "flex queue"));
      n[0] += 1;
    }
  });

  await tryProbe("profiles & permission sets", async () => {
    const profiles = await all("data",
      "SELECT Id, Name, PermissionsModifyAllData, PermissionsViewAllData, PermissionsManageUsers, PermissionsCustomizeApplication, PermissionsAuthorApex FROM Profile");
    const permsets = await all("data",
      "SELECT Id, Label, PermissionsModifyAllData, PermissionsViewAllData, PermissionsManageUsers, PermissionsCustomizeApplication, PermissionsAuthorApex FROM PermissionSet WHERE IsOwnedByProfile = false");
    const uc = {};
    const pc = {};
    try {
      for (const r of await all("data", "SELECT ProfileId pid, COUNT(Id) cnt FROM User WHERE IsActive = true GROUP BY ProfileId")) uc[r.pid] = r.cnt;
    } catch { /* counts stay 0 */ }
    try {
      for (const r of await all("data", "SELECT PermissionSetId pid, COUNT(Id) cnt FROM PermissionSetAssignment GROUP BY PermissionSetId")) pc[r.pid] = r.cnt;
    } catch { /* counts stay 0 */ }
    // Group resolution: who holds what THROUGH permission set groups.
    const opts = { members: {}, groupUsers: {}, groupNames: {}, mutingCount: 0, customProfileIds: null };
    try {
      for (const c of await all("data", "SELECT PermissionSetGroupId, PermissionSetId FROM PermissionSetGroupComponent"))
        (opts.members[c.PermissionSetId] ??= []).push(c.PermissionSetGroupId);
      for (const r of await all("data", "SELECT PermissionSetGroupId pid, COUNT(Id) cnt FROM PermissionSetAssignment WHERE PermissionSetGroupId != null GROUP BY PermissionSetGroupId"))
        opts.groupUsers[r.pid] = r.cnt;
      for (const g of await all("data", "SELECT Id, DeveloperName FROM PermissionSetGroup")) opts.groupNames[g.Id] = g.DeveloperName;
      opts.mutingCount = Number((await all("data", "SELECT COUNT(Id) cnt FROM MutingPermissionSet"))[0]?.cnt) || 0;
      opts.customProfileIds = new Set((await all("data", "SELECT ProfileId, IsCustom FROM PermissionSet WHERE IsOwnedByProfile = true"))
        .filter((r) => r.IsCustom === true || r.IsCustom === "true").map((r) => r.ProfileId));
    } catch { /* resolution degrades gracefully — direct counts only */ }
    const built = buildProfilesPerms(profiles, permsets, uc, pc, n, opts);
    inv.profilesPerms = built.rows;
    signals.push(...built.signals);
  });

  await tryProbe("permission set groups", async () => {
    const rows = await all("data", "SELECT Id, DeveloperName, MasterLabel, Status FROM PermissionSetGroup");
    inv.psgs = rows.map((r) => ({ name: r.DeveloperName, label: r.MasterLabel, status: r.Status ?? "",
      issues: [], flag: "✅ OK" }));
  });

  await tryProbe("Visualforce pages", async () => {
    const rows = await all("tooling", "SELECT Name, ApiVersion FROM ApexPage");
    inv.vfPages = rows.map((r) => ({ name: r.Name, apiVersion: r.ApiVersion,
      issues: ["prior-generation UI — LWC recommended for new development (no retirement date)"], flag: "🟡 Watch" }));
    if (rows.length) {
      signals.push(sig(n[0], "CD", "CD-02", "vf_legacy",
        `${rows.length} Visualforce page(s) in service`,
        `Not retired — but Salesforce recommends LWC for all new development; plan modernization for actively-used pages (no forced deadline).`, "low", "visualforce", rows.length, "pages"));
      n[0] += 1;
    }
  });

  await tryProbe("static resources", async () => {
    const rows = await all("tooling", "SELECT Name, BodyLength FROM StaticResource");
    inv.staticResources = rows.map((r) => {
      const kb = Math.round((r.BodyLength ?? 0) / 1024);
      const nearCap = kb > 4096;
      const big = kb > 1024;
      return { name: r.Name, sizeKB: kb,
        issues: nearCap ? [`${kb} KB — approaching the 5 MB per-resource limit`] : big ? [`${kb} KB (page-performance opinion; limits: 5 MB each / 250 MB org)`] : [],
        flag: nearCap ? "🔴 Fix" : big ? "🟡 Watch" : "✅ OK" };
    });
    const big = inv.staticResources.filter((r) => r.sizeKB > 1024);
    if (big.length) {
      signals.push(sig(n[0], "PS", "PS-02", "static_bloat",
        `${big.length} static resource(s) over 1 MB`,
        `Large static resources slow page loads. e.g. ${big.slice(0, 4).map((r) => `${r.name} (${r.sizeKB} KB)`).join(", ")}`,
        "low", "static resources", big.length, "resources"));
      n[0] += 1;
    }
  });

  await tryProbe("integration endpoints", async () => {
    const rs = await all("tooling", "SELECT SiteName, EndpointUrl FROM RemoteProxy");
    let nc = [];
    try { nc = await all("tooling", "SELECT DeveloperName, Endpoint FROM NamedCredential"); }
    catch { nc = await all("tooling", "SELECT DeveloperName FROM NamedCredential"); }
    const built = buildEndpoints(rs, nc, n);
    inv.integrationEndpoints = built.rows;
    signals.push(...built.signals);
  });

  await tryProbe("data integrity", async () => {
    const dup = await all("data", "SELECT DeveloperName, SobjectType, IsActive FROM DuplicateRule");
    let mr = [];
    try { mr = await all("data", "SELECT DeveloperName, SobjectType FROM MatchingRule"); }
    catch { mr = await all("data", "SELECT DeveloperName FROM MatchingRule"); }
    const gvs = await all("tooling", "SELECT DeveloperName FROM GlobalValueSet");
    inv.dataIntegrity = [
      ...dup.map((r) => ({ type: "Duplicate Rule", name: r.DeveloperName, detail: r.SobjectType ?? "",
        issues: r.IsActive ? [] : ["inactive"], flag: r.IsActive ? "✅ OK" : "🟡 Watch" })),
      ...mr.map((r) => ({ type: "Matching Rule", name: r.DeveloperName, detail: r.SobjectType ?? "", issues: [], flag: "✅ OK" })),
      ...gvs.map((r) => ({ type: "Global Value Set", name: r.DeveloperName, detail: "", issues: [], flag: "✅ OK" })),
    ];
  });

  await tryProbe("workflow rules", async () => {
    const rows = await all("tooling", "SELECT Name, TableEnumOrId FROM WorkflowRule");
    const built = buildProcessAutomation(rows, n);
    inv.processAutomation = built.rows;
    signals.push(...built.signals);
  });

  await tryProbe("custom fields", async () => {
    const fields = await all("tooling", "SELECT TableEnumOrId, DeveloperName FROM CustomField");
    const objs = await all("tooling", "SELECT Id, DeveloperName, NamespacePrefix FROM CustomObject");
    const idName = Object.fromEntries(objs.map((o) => [o.Id,
      `${o.NamespacePrefix ? o.NamespacePrefix + "__" : ""}${o.DeveloperName}__c`]));
    const perObject = {};
    for (const f of fields) {
      const key = idName[f.TableEnumOrId] ?? f.TableEnumOrId; // standard objects arrive by name
      perObject[key] = (perObject[key] ?? 0) + 1;
    }
    inv.objectFields = Object.entries(perObject).sort().map(([name, count]) => ({
      name, customFields: count, totalFields: null, customPct: null,
      issues: count >= 100 ? [`${count} custom fields`] : [],
      flag: count >= 200 ? "🔴 Fix" : count >= 100 ? "🟡 Watch" : "✅ OK",
    }));
    for (const o of inv.objectFields.filter((x) => x.customFields >= 100)) {
      signals.push(sig(n[0], "DM", "DM-02", "field_bloat",
        `${o.name}: ${o.customFields} custom fields`,
        `${o.name} carries ${o.customFields} custom fields — layout sprawl, query cost, unclear data-model ownership.`,
        o.customFields >= 200 ? "high" : "medium", o.name, o.customFields, "fields"));
      n[0] += 1;
    }
  });

  await tryProbe("Security Health Check", async () => {
    const rows = await all("tooling", "SELECT Score FROM SecurityHealthCheck");
    if (rows.length && typeof rows[0].Score === "number") {
      signals.push(sig(n[0], "SV", "SV-01", "health_check_score",
        `Security Health Check score ${rows[0].Score}`,
        `Salesforce's own baseline-comparison score (live).`,
        rows[0].Score < 70 ? "medium" : "low", "health check", rows[0].Score, "%"));
      n[0] += 1;
    }
  });

  await tryProbe("record types", async () => {
    const rows = await all("data", "SELECT SobjectType, DeveloperName, IsActive FROM RecordType");
    const per = {};
    for (const r of rows) (per[r.SobjectType] ??= { total: 0, inactive: 0 }).total += 1, r.IsActive || (per[r.SobjectType].inactive += 1);
    inv.recordTypes = Object.entries(per).sort().map(([obj, c]) => ({
      object: obj, count: c.total, inactive: c.inactive,
      issues: c.total > 12 ? [`${c.total} record types (community cap ~12-20)`] : c.inactive ? [`${c.inactive} inactive`] : [],
      flag: c.total > 12 ? "🟡 Watch" : "✅ OK",
    }));
    for (const rt of inv.recordTypes.filter((x) => x.count > 12)) {
      signals.push(sig(n[0], "DM", "DM-06", "rt_proliferation",
        `${rt.object}: ${rt.count} record types`,
        `${rt.count} record types on one object — "how many process variants does the strategy require?" (practitioner cap ~12-20; each variant multiplies layouts, automation and training).`,
        "medium", rt.object, rt.count, "record types"));
      n[0] += 1;
    }
  });

  await tryProbe("stale reports", async () => {
    const rows = await all("data", "SELECT Id FROM Report WHERE LastRunDate < LAST_N_DAYS:365");
    if (rows.length) {
      signals.push(sig(n[0], "AD", "AD-01", "stale_reports",
        `${rows.length} report(s) not run in 12+ months`,
        `Setup data only (no record contents). Candidates for archive-then-delete (check dashboard/subscription usage first).`,
        "low", "reports", rows.length, "reports"));
      n[0] += 1;
      signals.push(sig(n[0], "AD", "AD-01", "stale_reporting",
        `Report clutter: ${rows.length} unused for a year`,
        `Salesforce's own admin guidance: items unused 12+ months are cleanup candidates.`,
        "low", "reports", rows.length, "reports"));
      n[0] += 1;
    }
  });

  await tryProbe("custom tabs", async () => {
    const rows = await all("data", "SELECT Name, SobjectName FROM TabDefinition WHERE IsCustom = true");
    inv.customTabs = rows.map((r) => ({ name: r.Name, object: r.SobjectName ?? "", issues: [], flag: "✅ OK" }));
  });

  await tryProbe("custom metadata types", async () => {
    const rows = await all("tooling", "SELECT QualifiedApiName, Label FROM EntityDefinition WHERE QualifiedApiName LIKE '%__mdt'");
    // Record count per type reveals "defined but 0 records" = unused config
    // (SK's ABUS CMDT check). Capped so a big org can't run up the call count.
    const CAP = 40;
    inv.cmdtTypes = [];
    let counted = 0;
    for (const r of rows) {
      let records = null;
      if (counted < CAP) {
        try { records = (await sfFetch(q("data", `SELECT COUNT() FROM ${r.QualifiedApiName}`))).totalSize ?? null; counted += 1; } catch { /* count unavailable */ }
      }
      const empty = records === 0;
      inv.cmdtTypes.push({ name: r.QualifiedApiName, label: r.Label ?? "", records,
        issues: empty ? ["defined but 0 records — confirm it's used, or retire it"] : [],
        flag: empty ? "🟡 Watch" : "✅ OK" });
    }
    const empties = inv.cmdtTypes.filter((c) => c.flag !== "✅ OK");
    if (empties.length) {
      signals.push(sig(n[0], "DM", "DM-04", "cmdt_unused",
        `${empties.length} custom metadata type(s) defined with no records`,
        `Configuration-as-data types holding nothing — dead config or work-in-progress. Confirm or retire: ${empties.slice(0, 5).map((c) => c.name).join(", ")}`,
        "low", "custom metadata types"));
      n[0] += 1;
    }
  });

  return { inventory: inv, signals, warnings };
}
