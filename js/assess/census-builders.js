// orgspark — shared census builders: pure transforms used by BOTH the live
// probe census and the CSV query path, so the two evidence lanes render the
// exact same census. Worker-safe (no browser/network imports).

function sig(n, domain, subdomain, stype, title, detail, sev, ref, value = 1, unit = "items") {
  return {
    id: `SIG-CB-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value, unit },
    raw_severity: sev,
    evidence: { source: "query", artifact: "setup census", ref, rule: ref },
  };
}

// ---- pure transforms (node-testable) ----

const DANGEROUS = [
  ["PermissionsModifyAllData", "ModifyAllData"],
  ["PermissionsViewAllData", "ViewAllData"],
  ["PermissionsManageUsers", "ManageUsers"],
  ["PermissionsCustomizeApplication", "CustomizeApplication"],
  ["PermissionsAuthorApex", "AuthorApex"],
];
const isAdminish = (name) => /admin|administrator|integration/i.test(name ?? "");
// Intent-vs-configuration: names that PROMISE restraint.
const RESTRICTIVE_NAME = /read.?only|view.?only|viewer|basic|minimal|guest|restricted|limited|standard user/i;

export function buildProfilesPerms(profiles, permsets, userCounts, psaCounts, n, opts = {}) {
  const rows = [];
  const signals = [];
  const { members = {}, groupUsers = {}, groupNames = {}, mutingCount = 0, customProfileIds = null } = opts;
  const add = (rec, kind, name, users, extra = {}) => {
    const dangerous = DANGEROUS.filter(([f]) => rec[f] === true || rec[f] === "true").map(([, label]) => label);
    const adminish = isAdminish(name);
    const mismatch = dangerous.length && RESTRICTIVE_NAME.test(name ?? "") && !adminish;
    const issues = dangerous.length ? [`${dangerous.join(", ")}${adminish ? " (admin/integration principal — expected)" : ""}`] : [];
    if (mismatch) issues.push(`name implies restricted access but grants ${dangerous.join(", ")} — intent vs configuration mismatch`);
    // Admin/integration principals holding admin perms = the system working as
    // designed: GREEN, with the grants still listed so the reach stays visible.
    // Yellow is reserved for actual risk (SK directive 2026-08-18).
    if (extra.viaGroups) {
      issues.push(`${extra.viaGroups} user(s) via group(s) ${extra.viaNames.join(", ")}`);
    }
    const flag = !dangerous.length || adminish ? "✅ OK" : "🔴 Fix";
    rows.push({ name, kind, users: users ?? 0, systemPerms: dangerous.join(", "), issues, flag });
    if (mismatch) {
      signals.push(sig(n[0], "SV", "SV-09", "permission_model",
        `${kind} '${name}' — name promises restraint, grants ${dangerous[0]}`,
        `'${name}' reads as a restricted ${kind.toLowerCase()} yet holds ${dangerous.join(", ")} — the configuration contradicts the stated intent; whoever assigns by name is misled.`,
        "high", name));
      n[0] += 1;
    }
    if (dangerous.length && !adminish) {
      signals.push(sig(n[0], "SV", "SV-09", "permission_model",
        `${kind} '${name}' holds ${dangerous.join(", ")}`,
        `${kind} '${name}' (${users ?? 0} active user(s)) is not an admin/integration principal yet holds ${dangerous.join(", ")} — Salesforce's own privileged-user permission set (subject to phishing-resistant MFA enforcement since mid-2026).`,
        "high", name));
      n[0] += 1;
    }
  };
  for (const p of profiles) add(p, "Profile", p.Name, userCounts[p.Id]);
  for (const ps of permsets) {
    // Group-delivered reach: users holding this set THROUGH a permission set
    // group count toward its true blast radius (and exempt it from orphanhood).
    const groups = members[ps.Id] ?? [];
    const viaGroups = groups.reduce((a, g) => a + (groupUsers[g] ?? 0), 0);
    const viaNames = groups.filter((g) => groupUsers[g]).map((g) => groupNames[g] ?? "a group");
    add(ps, "Permission Set", ps.Label, (psaCounts[ps.Id] ?? 0) + viaGroups, { viaGroups, viaNames, inGroups: groups.length > 0 });
  }
  // Orphan clutter: permission sets nobody holds directly OR via a group
  // (profiles excluded — standard profiles legitimately sit at 0 users).
  const orphans = rows.filter((r) => r.kind === "Permission Set" && (r.users ?? 0) === 0);
  for (const o of orphans) {
    o.issues.push("no active assignments — orphan candidate");
    if (o.flag === "✅ OK") o.flag = "🟡 Watch";
  }
  if (orphans.length) {
    signals.push(sig(n[0], "SV", "SV-09", "security_clutter",
      `${orphans.length} permission set(s) with zero assignments`,
      `Unassigned permission sets are security-model clutter (often copies from departed admins) — review and delete. e.g. ${orphans.slice(0, 5).map((o) => o.name).join(", ")}`,
      "low", "permission sets", orphans.length, "permission sets"));
    n[0] += 1;
  }
  // Custom profiles nobody uses = consolidation debt (standard profiles are
  // exempt — they always exist at 0 users). Needs the profile_owned map since
  // Profile itself has no Custom column (verified live 2026-08-18).
  if (customProfileIds) {
    const deadCustom = [];
    for (const p of profiles) {
      if (customProfileIds.has(p.Id) && !(userCounts[p.Id] > 0)) {
        const row = rows.find((r) => r.kind === "Profile" && r.name === p.Name);
        if (row) {
          row.issues.push("custom profile with no active users — consolidation candidate");
          if (row.flag === "✅ OK") row.flag = "🟡 Watch";
        }
        deadCustom.push(p.Name);
      }
    }
    if (deadCustom.length) {
      signals.push(sig(n[0], "SV", "SV-09", "security_clutter",
        `${deadCustom.length} custom profile(s) with zero active users`,
        `Unused custom profiles are security-model clutter — migrate their intent to permission sets and retire them. e.g. ${deadCustom.slice(0, 5).join(", ")}`,
        "low", "profiles", deadCustom.length, "profiles"));
      n[0] += 1;
    }
  }
  // Privileged-combo reach: how many humans can change the rules AND touch all
  // the data. Not a defect — a number every org should know.
  const totalUsers = Object.values(userCounts).reduce((a, b) => a + b, 0);
  if (totalUsers > 0) {
    const combo = profiles.filter((p) =>
      (p.PermissionsModifyAllData === true || p.PermissionsModifyAllData === "true")
      && (p.PermissionsCustomizeApplication === true || p.PermissionsCustomizeApplication === "true"));
    const comboUsers = combo.reduce((a, p) => a + (userCounts[p.Id] ?? 0), 0);
    const pct = Math.round((100 * comboUsers) / totalUsers);
    signals.push(sig(n[0], "SV", "SV-09", "admin_reach",
      `${comboUsers} of ${totalUsers} active user(s) (${pct}%) hold Modify All Data + Customize Application`,
      `${comboUsers} user(s) across ${combo.length} profile(s) can change the org's rules AND touch every record — full-admin reach. Review whether each needs it (developers should not be admins).`,
      pct > 5 ? "medium" : "low", "profiles", pct, "%"));
    n[0] += 1;
  }
  if (mutingCount > 0) {
    signals.push(sig(n[0], "SV", "SV-09", "permission_model",
      `${mutingCount} muting permission set(s) in use`,
      `Permission set groups in this org use muting — group-delivered permissions may be REDUCED below what member sets grant. Group-level muting is not queryable in full; verify muted grants in Setup before acting on group findings.`,
      "low", "permission set groups", mutingCount, "muting sets"));
    n[0] += 1;
  }
  return { rows, signals };
}

export function buildEndpoints(remoteSites, namedCreds, n) {
  const rows = [];
  const signals = [];
  for (const r of remoteSites) {
    const insecure = /^http:\/\//i.test(r.EndpointUrl ?? "");
    rows.push({ type: "Remote Site", name: r.SiteName, endpoint: r.EndpointUrl ?? "",
      issues: insecure ? ["http:// (unencrypted)"] : [], flag: insecure ? "🔴 Fix" : "✅ OK" });
    if (insecure && signals.length < 10) {
      signals.push(sig(n[0], "IA", "IA-02", "insecure_endpoint",
        `Remote site '${r.SiteName}' uses http://`,
        `${r.EndpointUrl} — unencrypted endpoint allowlisted for callouts; migrate to Named Credentials over HTTPS.`, "high", r.SiteName));
      n[0] += 1;
    }
  }
  for (const c of namedCreds) {
    rows.push({ type: "Named Credential", name: c.DeveloperName, endpoint: c.Endpoint ?? "(managed)",
      issues: [], flag: "✅ OK" });
  }
  return { rows, signals };
}

export function buildProcessAutomation(workflowRules, n) {
  const rows = workflowRules.map((w) => ({
    type: "Workflow Rule", name: w.Name, object: w.TableEnumOrId ?? "",
    issues: ["past end of support (Dec 31, 2025) — migrate to Flow"], flag: "🔴 Fix",
  }));
  const signals = [];
  if (rows.length) {
    signals.push(sig(n[0], "CD", "CD-01", "automation_debt",
      `${rows.length} Workflow Rule(s) past end of support`,
      `Workflow Rules reached end of support on Dec 31, 2025 — they still run but get no support or bug fixes. Migrate to Flow (Migrate to Flow tool). e.g. ${rows.slice(0, 5).map((r) => r.name).join(", ")}`,
      "high", "workflow rules", rows.length, "rules"));
    n[0] += 1;
  }
  return { rows, signals };
}


// ---- Unassessed Surface: name what the engine did NOT judge ----
// Types the engine actually parses, probes or censuses today.
export const ASSESSED_TYPES = new Set([
  "ApexClass", "ApexTrigger", "ApexPage", "Flow", "Workflow", "ValidationRule",
  "Layout", "Profile", "PermissionSet", "PermissionSetGroup", "MutingPermissionSet",
  "CustomObject", "CustomField", "RecordType", "CustomTab", "StaticResource",
  "AuraDefinitionBundle", "LightningComponentBundle", "RemoteSiteSetting",
  "NamedCredential", "DuplicateRule", "MatchingRule", "GlobalValueSet",
  "CustomMetadata", "Network", "CustomSite", "SharingSet", "InstalledPackage",
  "SharingRules", "CustomLabels", "CompactLayout",
  "Bot", "BotVersion", "GenAiPlannerBundle", "GenAiPlanner", "GenAiPlugin",
  "GenAiFunction", "GenAiPromptTemplate",
]);

// Known platform namespaces -> what silence would otherwise hide.
export const PLATFORM_NS = {
  vlocity_cmt: "OmniStudio / Industries (CME)", vlocity_ins: "OmniStudio / Industries (Insurance)",
  vlocity_ps: "OmniStudio / Industries (Public Sector)", omnistudio: "OmniStudio",
  SBQQ: "Salesforce CPQ", blng: "Salesforce Billing", FSL: "Field Service",
  et4ae5: "Marketing Cloud Connect", nFORCE: "nCino", FinServ: "Financial Services Cloud",
  HealthCloudGA: "Health Cloud", sf_chttr_apps: "Chatter Apps",
};

export function buildUnassessed(discoveredTypes, packages) {
  const rows = [];
  for (const t of discoveredTypes ?? []) {
    if (ASSESSED_TYPES.has(t.name)) continue;
    rows.push({ kind: "Metadata type", name: t.name, flag: "\ud83d\udfe1 Watch",
      note: t.inFolder ? "folder-based - not retrieved by the script" : "present in the org, no orgspark checks yet" });
  }
  for (const pk of packages ?? []) {
    const plat = PLATFORM_NS[pk.namespace];
    if (plat) rows.push({ kind: "Platform (managed)", name: plat + " - " + pk.name, flag: "\ud83d\udfe1 Watch",
      note: "no platform-specific checks yet; internals are the vendor's, but YOUR configuration of it is unassessed" });
  }
  return rows;
}

// Deterministic reuse-vs-rebuild baseline: the health flag re-spoken as a
// takeover decision (free, offline). ✅=carry forward, 🟡=fix then reuse,
// 🔴=replacing costs less than carrying. The AI lane then REFINES this with
// architect judgment — its value is where it OVERRIDES the rule (SK 2026-08-20).
export function baselineReuse(flag) {
  const f = String(flag ?? "");
  return f.startsWith("\ud83d\udd34") ? "Rebuild clean"
    : f.startsWith("\ud83d\udfe1") ? "Validate then reuse"
    : "Reuse as-is";
}
