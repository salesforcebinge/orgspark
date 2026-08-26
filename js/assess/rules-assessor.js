// orgspark — rules assessor (the deterministic floor; NO AI).
// Port of orgscope assess/rules_assessor.py: groups signals by issue type and
// scores each group from the rule-default table, so "AI off" still produces a
// real, traceable draft. Every finding is confidence:"low" + assessor:"rules".

// Signal types that are SCORECARD metrics, not findings (scorecard.js owns them).
export const METRIC_TYPES = new Set([
  "system_admins", "mfa_enforced", "health_check_score", "apex_test_coverage_pct",
  "duplicate_rate_pct", "unused_custom_fields_pct", "external_owd_public_rw",
  "overdue_release_updates", "workflows_to_convert", "source_control_present",
  "stale_reports", "apex_cpu_limit_events_week", "slow_apis", "code_violations",
  "soql_dml_in_loops",
  // Wave 2 metrics (scorecard-only; their finding-worthy siblings are separate types)
  "stale_users", "role_depth", "setup_churn", "api_usage_pct", "data_storage_pct",
]);

const D = (risk, value, effort, pillar, anti, title, rec, benefit, check) =>
  ({ risk, value, effort, pillar, anti, title, rec, benefit, check });

const RULE_DEFAULTS = {
  security_violation: D("High", "Medium", "Medium", "Trusted", "Insecure data access", "Security violations in Apex", "Enforce CRUD/FLS and secure coding; remediate flagged classes.", "Closes data-exposure paths; supports audit/compliance.", "SV-08"),
  performance_violation: D("High", "Medium", "Low", "Easy", "Governor-limit risk", "Governor-limit / performance risks", "Bulkify; move SOQL/DML out of loops.", "Prevents failures at production data volumes.", "CD-08"),
  apex_violation: D("Medium", "Medium", "Low", "Adaptable", "Code-quality debt", "Apex code-quality violations", "Triage Code Analyzer violations; fix Critical/High first.", "Lower maintenance cost; fewer regressions.", "CD-12"),
  apex_quality: D("Medium", "Medium", "Medium", "Adaptable", "Code-quality debt", "Apex quality issues", "Refactor toward a single-handler trigger pattern; address smells.", "Predictable execution; easier change.", "CD-10"),
  data_in_metadata: D("Low", "Medium", "Medium", "Adaptable", "Data-in-metadata smell", "Repeating numbered fields modelling rows as columns", "Consider a child object; ask what the model actually needs.", "Rows-as-columns caps growth and fights reporting — but sometimes it's deliberate; verify.", "DM-02"),
  redundant_fields: D("Low", "Low", "Low", "Adaptable", "Near-duplicate fields", "Fields whose names collapse to the same token", "Confirm they hold distinct data, or consolidate.", "Duplicate-looking fields fragment where data lands and confuse the next builder.", "DM-01"),
  ldv_object: D("Medium", "High", "High", "Adaptable", "Large data volumes", "Objects past 1M records", "Plan selectivity, indexing, skinny tables, archiving — before the platform forces the conversation.", "LDV symptoms (slow reports, non-selective queries, lock contention) arrive gradually, then suddenly.", "PS-01"),
  agent_dormant: D("Low", "Medium", "Low", "Adaptable", "Dormant agent", "Bots/agents with no active version", "Verify intent, then activate or retire.", "A defined agent nobody can talk to is shelf-ware with a run-as user.", "CD-13"),
  agent_graph: D("Low", "Medium", "Low", "Adaptable", "Agent graph gaps", "Unreachable topics, unused actions, broken references", "Wire orphans into a planner/topic or retire them; verify missing refs against partial retrieves.", "An agent's capability graph should have no dead branches — every dangling node confuses the next builder.", "CD-13"),
  change_mgmt: D("Low", "Medium", "Medium", "Adaptable", "Direct config changes", "Setup changes made directly rather than deployed", "If production: route config through a pipeline; if deliberate, document the process.", "Untracked production changes are the audit trail nobody can replay.", "SG-03"),
  automation_stack: D("Medium", "Medium", "Medium", "Adaptable", "Automation stack", "Many record-change automations on one object", "Consolidate toward record-triggered flows; map the order of execution.", "Order across triggers, workflows and flows on the same object is not guaranteed.", "CD-01"),
  rt_layout_share: D("Low", "Medium", "Low", "Adaptable", "Shared layouts", "More record types than layouts on an object", "Give distinct processes distinct screens, or question the variant count.", "Process variants without screen variants show users fields that aren't theirs.", "AD-05"),
  rel_field_proximity: D("Medium", "Medium", "Medium", "Adaptable", "Relationship-field cap", "Objects approaching the 50 relationship-field cap", "Review whether some relationships belong on child objects.", "Hitting the cap forces data-model surgery under pressure.", "DM-01"),
  lookup_filter_density: D("Low", "Low", "Low", "Adaptable", "Lookup-filter density", "Active lookup filters at the default per-object cap", "Consider validation rules; Support can raise the cap to 15.", "The default cap is 5 — density here is a design smell before it's a blocker.", "DM-01"),
  release_update_overdue: D("Medium", "High", "Low", "Adaptable", "Overdue release updates", "Release updates past their due date", "Evaluate in a sandbox, then apply before Salesforce force-enables.", "Force-enablement on Salesforce's schedule is how surprise breakage happens.", "SV-02"),
  scontrol_relic: D("Medium", "Medium", "Low", "Adaptable", "S-Control relics", "S-Controls deprecated since 2010", "Replace with LWC (or Visualforce) and delete.", "Classic-only relics that stopped evolving fifteen years ago.", "CD-02"),
  custom_settings_config: D("Low", "Medium", "Low", "Adaptable", "Custom settings as config", "Configuration living in custom settings", "Prefer Custom Metadata Types — their records deploy with metadata.", "Custom-setting data must be re-keyed per environment; CMDT ships with the deploy.", "DM-04"),
  apex_code_size: D("Low", "Medium", "Medium", "Adaptable", "Apex code size", "Apex character usage vs the 6M org limit", "Retire dead code; the dormant-async and unused-class findings are the shopping list.", "Orgs near the ceiling can't install packages or add features without cleanup.", "CD-02"),
  async_dormant: D("Low", "Medium", "Low", "Adaptable", "Dormant async Apex", "Async classes with no visible job activity", "Verify schedules and release cadence, then retire or document dormant async classes.", "Async machinery nobody runs is debt with governor-limit surface area.", "CD-02"),
  flex_backlog: D("Medium", "Medium", "Low", "Adaptable", "Flex queue backlog", "Async jobs holding in the flex queue", "Investigate throughput: batch sizes, chaining, schedule collisions.", "The flex queue caps at 100 holding jobs; sustained backlog delays async work org-wide.", "PS-02"),
  admin_reach: D("Medium", "Low", "Low", "Adaptable", "Full-admin reach", "Users holding Modify All Data + Customize Application", "Review each full-admin grant; developers should not be admins.", "The count of people who can change the rules AND touch all data is a number every org should know.", "SV-09"),
  broad_external_sharing: D("High", "High", "Medium", "Adaptable", "Wide-open sharing rule", "Sharing rules granting access to ALL external/portal/guest users", "Replace all-external grants with the narrowest group/role that meets the business need.", "A single rule sharing records with every portal or guest user is the widest door an org can open.", "SV-03"),
  trigger_pileup: D("Medium", "Medium", "Low", "Adaptable", "Trigger pile-up", "Multiple triggers on one object", "Consolidate to one trigger per object delegating to a handler class.", "Execution order across multiple triggers on the same object is not guaranteed.", "CD-02"),
  trigger_coverage_gap: D("High", "High", "Medium", "Adaptable", "Trigger deploy blocker", "Triggers with zero test coverage", "Add tests exercising each trigger path before the next production deploy.", "Salesforce blocks production deployment of a trigger with no coverage - independent of the 75% aggregate.", "CD-03"),
  test_quality: D("Medium", "Medium", "Low", "Adaptable", "Weak tests", "Test coverage / assertion gaps", "Add meaningful assertions; raise sub-75% classes above the floor.", "Real tests catch regressions before production.", "CD-15"),
  api_version_debt: D("Medium", "Low", "Medium", "Adaptable", "API version debt", "Deprecated API versions", "Uplift API versions with regression tests.", "Avoids forced-retirement breakage on releases.", "IA-05"),
  unused_field: D("Low", "Medium", "Low", "Easy", "Metadata bloat", "Unused custom fields", "Confirm with business, then deprecate/remove.", "Simpler model; less noise for admins and users.", "DM-02"),
  data_quality: D("Medium", "Medium", "Medium", "Trusted", "Poor data quality", "Data quality / duplicates", "Add duplicate + matching rules; run a controlled dedupe.", "Restores reporting accuracy and clean matching.", "DM-03"),
  ldv: D("Medium", "Medium", "High", "Easy", "Large data volume risk", "Large data volume risks", "Add indexing/archiving; make SOQL selective.", "Keeps the org fast as data grows.", "DM-04"),
  permission_model: D("Medium", "Medium", "Medium", "Trusted", "Over-permissive access", "Profile / permission-set model issues", "Consolidate profiles to Permission Set Groups; least privilege.", "Smaller blast radius; simpler access management.", "SV-09"),
  sharing: D("High", "Medium", "Medium", "Trusted", "Over-permissive sharing", "Sharing / visibility issues", "Tighten OWD; grant via roles + sharing rules.", "Protects confidential data; reduces exposure.", "SV-02"),
  auth: D("High", "Medium", "Low", "Trusted", "Weak authentication", "Authentication / MFA gaps", "MFA is contractually required (2022) and platform-enforced for direct logins since 2026 — verify exempt users, SSO IdP MFA enforcement, and phishing-resistant MFA for privileged users.", "Closes the account-takeover path Salesforce now mandates against.", "SV-11"),
  automation_debt: D("Medium", "High", "High", "Adaptable", "Automation sprawl", "Automation debt (WF/PB/Flow)", "Consolidate to one record-triggered Flow per object; retire WF/PB.", "Cuts change-failure risk; speeds delivery.", "CD-01"),
  orphaned_package: D("High", "High", "Medium", "Adaptable", "Orphaned package debt", "Orphaned managed-package references", "Remap to standard objects or reinstall the package; remove dead references.", "Prevents runtime failures from missing package metadata.", "CD-06"),
  stale_api_ref: D("Medium", "Medium", "Medium", "Adaptable", "Stale API-name reference", "Stale API-name references", "Fix or remove references to renamed/removed objects.", "Stops automation breaking on bad references.", "CD-07"),
  hardcoded_id: D("Medium", "Medium", "Low", "Adaptable", "Hardcoded ID", "Hardcoded IDs in flows", "Replace with Custom Metadata / labels / dynamic lookups.", "Deploys safely across orgs (IDs differ per org).", "CD-11"),
  stale_reporting: D("Low", "Low", "Low", "Easy", "Adoption debt", "Stale reports / dashboards", "Archive after owner confirmation.", "Cleaner analytics; users find what matters.", "AD-01"),
  layout_sprawl: D("Low", "Medium", "Low", "Easy", "Config sprawl", "Record type / layout sprawl", "Rationalise record types and layouts to the process.", "Simpler UX and admin surface.", "DM-06"),
  org_signal: D("Medium", "Medium", "Medium", "Adaptable", "Governance gap", "Governance / org signal", "Review against best practice; document decision.", "Closes a governance gap.", ""),
  // ---- Wave 2 ----
  user_hygiene: D("Medium", "Medium", "Low", "Trusted", "Access hygiene debt", "Stale / never-logged-in users", "Deactivate unused accounts on a deprovisioning cadence; reclaim their licenses.", "Smaller attack surface and recovered license spend.", "SV-16"),
  role_depth_exceeded: D("Medium", "Medium", "Medium", "Trusted", "Role hierarchy sprawl", "Role hierarchy deeper than recommended", "Flatten toward ≤10 levels; prefer sharing rules over hierarchy depth.", "Faster sharing recalculation; simpler access model.", "SV-18"),
  audit_sensitive: D("Medium", "Medium", "Low", "Trusted", "Unreviewed config drift", "Security-sensitive setup changes", "Review recent profile/permission/sharing/certificate changes; add a change-review cadence.", "Config drift caught before it becomes exposure.", "SV-17"),
  license_waste: D("Low", "High", "Low", "Easy", "Unused licenses", "User-license seats unused", "Cost hygiene (no official threshold): reclaim unassigned seats or renegotiate at renewal.", "Direct cost recovery — the invisible bill.", "SG-06"),
  psl_waste: D("Low", "Medium", "Low", "Easy", "Unused licenses", "Permission-set-license seats unused", "Assign the paid capability or drop the seats at renewal.", "Paid capability actually used — or not paid for.", "SG-07"),
  field_bloat: D("Medium", "Medium", "Medium", "Easy", "Metadata bloat", "Objects with heavy custom-field bloat", "Audit fields with the business; remove or archive unused ones; split overloaded objects.", "Cleaner layouts, faster queries, clearer data-model ownership.", "DM-08"),
  flow_inactive: D("Low", "Low", "Low", "Adaptable", "Dead automation", "Inactive flow versions shipped", "Delete or activate Draft/Obsolete flows after review.", "Less clutter; no accidental-activation surprises.", "CD-21"),
  limits_headroom: D("High", "High", "Medium", "Easy", "Limit headroom risk", "Org limits near capacity", "Archive data and optimise API consumers; alert on limit consumption (Salesforce's own example alert tiers: 50/80/90%).", "Avoids 403 REQUEST_LIMIT_EXCEEDED under sustained API overage and storage-driven performance degradation.", "PS-07"),
  // Facade-sourced types (hardis / Org Check CLI)
  inactive_metadata: D("Low", "Low", "Low", "Adaptable", "Dead configuration", "Inactive metadata shipped", "Delete or reactivate inactive rules/record types/processes after review.", "Less clutter; no accidental-activation surprises.", "CD-21"),
  unused_metadata: D("Low", "Low", "Low", "Easy", "Metadata bloat", "Unused metadata items", "Confirm unused with the business, then remove.", "Less clutter and cognitive load for admins.", "DM-02"),
  metadata_undocumented: D("Low", "Low", "Low", "Easy", "Undocumented config", "Metadata missing descriptions", "Add descriptions as part of definition-of-done; backfill the worst offenders.", "Knowledge survives team changes.", "SG-03"),
  rt_proliferation: D("Medium", "Medium", "Medium", "Easy", "Record-type sprawl", "Record-type proliferation", "Ask which process variants the STRATEGY requires; merge cosmetic variants, deactivate dead ones.", "Each variant multiplies layouts, automation and training — fewer variants, faster org.", "DM-06"),
  required_overuse: D("Low", "Medium", "Low", "Easy", "Screen friction", "Field-level required overuse", "Prefer validation rules or layout-level requiredness for context-specific needs.", "Saving stops fighting users in contexts where the field can't be known yet.", "AD-05"),
  security_clutter: D("Low", "Medium", "Low", "Trusted", "Security-model clutter", "Unassigned permission sets", "Review and delete permission sets nobody holds.", "A security model you can actually reason about.", "SV-09"),
  layout_overload: D("Medium", "High", "Medium", "Easy", "Screen friction", "Overloaded page layouts", "Ruthlessly optimize the daily screens: remove legacy fields, split by record type, promote key fields.", "The screen users face 50 times a day stops fighting them — adoption follows.", "AD-05"),
  vr_gauntlet: D("Medium", "High", "Medium", "Easy", "Screen friction", "Validation-rule gauntlets", "Consolidate and rationalise validation rules per object; move complex logic to guided flows.", "Saving a record stops feeling like a puzzle.", "AD-06"),
  orgcheck_finding: D("Medium", "Medium", "Medium", "Adaptable", "Best-practice rule hits", "Org Check flagged items", "Work the Org Check reasons per item; re-export to confirm the score drops.", "Closes known best-practice gaps with a free tool's evidence.", ""),
  // Deep-audit types (Wave 3)
  flow_complexity: D("Medium", "Medium", "High", "Adaptable", "Flow complexity debt", "Overgrown flows", "Decompose oversized flows into subflows with clear contracts; move heavy logic to Apex where warranted.", "Flows stay debuggable and fast; changes stop being scary.", "CD-22"),
  trigger_pattern: D("Medium", "Medium", "Medium", "Adaptable", "Trigger anti-pattern", "Triggers with inline logic", "Adopt one-trigger-per-object delegating to a handler class.", "Deterministic order of execution; testable logic.", "CD-23"),
  component_test_gap: D("Low", "Medium", "Low", "Adaptable", "Weak tests", "Components without tests", "Add Jest tests to LWC bundles, starting with the ones carrying logic.", "UI regressions caught before users find them.", "CD-24"),
  aura_legacy: D("Low", "Medium", "High", "Adaptable", "Legacy framework", "Aura components in service", "Plan an Aura→LWC migration, highest-traffic components first.", "Performance + future-proofing on the supported framework.", "CD-24"),
  vr_complexity: D("Low", "Low", "Low", "Easy", "Validation-rule debt", "Overgrown or unlabeled validation rules", "Simplify heavy formulas; add clear error messages.", "Users understand why saves fail; admins can maintain the rules.", "CD-22"),
  // Probe-census types
  vf_legacy: D("Low", "Medium", "High", "Adaptable", "Legacy framework", "Visualforce pages in service", "Plan LWC migration for actively-used pages; retire the rest.", "Off the legacy framework before it ages further.", "CD-24"),
  static_bloat: D("Low", "Low", "Low", "Easy", "Asset bloat", "Oversized static resources", "Compress or externalize resources over 1 MB.", "Faster page loads.", ""),
  insecure_endpoint: D("High", "Medium", "Low", "Trusted", "Unencrypted endpoint", "Remote sites over http://", "Move allowlisted endpoints to https; remove dead entries.", "Callout traffic can't be read or altered in transit.", ""),
};

export const PILLAR_BY_DOMAIN = {
  SV: "Trusted", DM: "Trusted", PS: "Easy", CD: "Adaptable",
  IA: "Adaptable", SG: "Adaptable", AD: "Easy", AI: "Adaptable",
};
const RANK = { Low: 1, Medium: 2, High: 3 };
const SEV_TO_LEVEL = { low: "Low", medium: "Medium", high: "High" };
const EFFORT_DAYS = { Low: [1, 3], Medium: [3, 6], High: [8, 15] };

function worstSev(signals) {
  let worst = null;
  for (const s of signals) {
    const lvl = SEV_TO_LEVEL[(s.raw_severity ?? "").toLowerCase()] ?? "Medium";
    if (worst === null || RANK[lvl] > RANK[worst]) worst = lvl;
  }
  return worst ?? "Medium";
}

function priorityOf(risk, value) {
  const r = RANK[risk];
  const v = RANK[value];
  if (r === 3 && v >= 2) return "P1";
  if (r === 3 || v === 3 || (r === 2 && v === 2)) return "P2";
  return "P3";
}

function titleCase(s) {
  return s.replace(/\w\S*/g, (w) => w[0].toUpperCase() + w.slice(1).toLowerCase());
}

function defaultsFor(stype, domain) {
  if (stype in RULE_DEFAULTS) return { ...RULE_DEFAULTS[stype] };
  return {
    risk: "Medium", value: "Medium", effort: "Medium",
    pillar: PILLAR_BY_DOMAIN[domain] ?? "Adaptable", anti: "Assessment finding",
    title: titleCase((stype || "org signal").replaceAll("_", " ")),
    rec: "Review against best practice and remediate.",
    benefit: "Improves org health.", check: "",
  };
}

export function assess(signalsDoc, rate = 1400) {
  const signals = (signalsDoc.signals ?? []).filter((s) => !METRIC_TYPES.has(s.type));
  const groups = new Map(); // insertion-ordered, like Python's OrderedDict
  for (const s of signals) {
    const key = `${s.domain ?? "SG"}|${s.subdomain ?? "?"}|${s.type ?? "org_signal"}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(s);
  }

  const findings = [];
  const counters = {};
  for (const [key, rows] of groups) {
    const [domain, subdomain, stype] = key.split("|");
    const d = defaultsFor(stype, domain);
    // Blend the rule default with the tool's worst severity (take the worse risk;
    // ties keep the rule default, matching Python max() first-wins semantics).
    const worst = worstSev(rows);
    const risk = RANK[worst] > RANK[d.risk] ? worst : d.risk;
    const { value, effort } = d;
    const priority = priorityOf(risk, value);
    const timeline = effort === "High" ? "LT" : "ST";
    const n = (counters[domain] ?? 0) + 1;
    counters[domain] = n;
    findings.push({
      id: `F-${domain}-${String(n).padStart(3, "0")}`,
      domain, subdomain,
      title: d.title,
      observation: `Found in ${rows.length} place(s) across the supplied evidence. Example: ${rows[0].detail || rows[0].title || ""}`.trim(),
      evidence: rows.slice(0, 5)
        .map((r) => r.evidence)
        .filter(Boolean)
        .map((e) => ({ source: e.source ?? null, ref: e.ref ?? null })),
      signals: rows.map((r) => r.id ?? null),
      well_architected: { pillar: d.pillar, antipattern: d.anti },
      risk, value, effort,
      priority, timeline,
      estimate_days: EFFORT_DAYS[effort],
      recommendation: d.rec,
      business_benefit: d.benefit,
      confidence: "low",
      check: d.check,
      disposition: "remediate",
    });
  }

  const order = { P1: 0, P2: 1, P3: 2 };
  findings.sort((a, b) => (order[a.priority] - order[b.priority]) || (RANK[b.risk] - RANK[a.risk]));
  return {
    meta: {
      org: signalsDoc.meta?.org ?? "UNKNOWN-ORG",
      generated: signalsDoc.meta?.generated ?? null,
      orgscope_version: "0.4",
      assessor: "rules",
      rate,
    },
    findings,
  };
}
