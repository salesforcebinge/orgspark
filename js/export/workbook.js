import { baselineReuse } from "../assess/census-builders.js";
// orgspark — the De-Mutation Workbook: one structured model, two renders.
// buildWorkbook() emits { sheets: [{ name, rows }] } consumed by BOTH the
// on-page preview and the .xlsx writer, so what you preview is what you
// download — by construction, not by promise.
//
// Sheet set mirrors the shape of a full engagement outcome workbook: read-me,
// exec view, scorecard, WAF pillar scores, findings, priority matrix, backlog,
// signals, coverage — plus delta / review log / AI run log when they exist.

import { rows as backlogRows, HEADERS } from "../assess/backlog.js";
import { buildForecast } from "../assess/forecast.js";
import { buildCoverage } from "../assess/coverage.js";
import { buildWafScores, FORMULA } from "../assess/waf-scores.js";

// Same cell semantics as the report template's Priority Matrix.
const MATRIX_CELLS = [
  ["Quick Wins", "Prioritize", "Strategic"],
  ["Take Along", "Evaluate", "Weigh Up"],
  ["Opportunistic", "Defer", "Skip"],
];
const IMPACT_ROW = { High: 0, Medium: 1, Low: 2 };
const EFFORT_COL = { Low: 0, Medium: 1, High: 2 };

const PRI_ORDER = { P1: 0, P2: 1, P3: 2 };
const days = (f) => {
  const d = f.estimate_days ?? [];
  return d.length ? `${d[0]}–${d[d.length - 1]}` : "";
};

export function buildWorkbook(state, { runLog = [] } = {}) {
  const F = state.findings?.findings ?? [];
  const sig = state.signals?.signals ?? [];
  const sc = state.scorecard ?? { summary: {}, metrics: [] };
  const cfg = state.config ?? {};
  const forecast = buildForecast(state.findings, state.scorecard);
  const coverage = cfg.checks && cfg.taxonomy ? buildCoverage(state.signals, cfg.checks, cfg.taxonomy) : null;
  const waf = buildWafScores(state.findings, coverage, cfg.waf);
  const s = sc.summary ?? {};
  const sheets = [];

  // Bible-style sheet anatomy: title row + summary line above the header row.
  const mkSheet = (name, title, summary, rows) => ({ name, pre: [[title], [summary], [""]], rows });
  // Text bar chart (renders identically in Excel, the preview, and print).
  const bar = (v, max, width = 24) => {
    const filled = max > 0 ? Math.round((width * v) / max) : 0;
    return "█".repeat(filled) + "░".repeat(Math.max(0, width - filled));
  };

  // ---- Executive Dashboard (sheet 1 — the bible's opening move) ----
  const inv0 = state.signals?.inventory ?? {};
  const invAll = Object.values(inv0).flat();
  const invClean = invAll.filter((r) => (r.flag ?? "").startsWith("✅")).length;
  const pr = { P1: 0, P2: 0, P3: 0 };
  for (const f of F) pr[f.priority] = (pr[f.priority] ?? 0) + 1;
  const prMax = Math.max(pr.P1, pr.P2, pr.P3, 1);
  const scMax = Math.max(s.green ?? 0, s.amber ?? 0, s.red ?? 0, s["no-data"] ?? 0, 1);
  const byDomain = {};
  for (const f of F) byDomain[f.domain] = (byDomain[f.domain] ?? 0) + 1;
  const domMax = Math.max(1, ...Object.values(byDomain));
  sheets.push(mkSheet("Executive Dashboard",
    `${state.org ?? "UNKNOWN-ORG"} — orgspark assessment`,
    `${forecast.label}: ${F.length} finding(s), ${pr.P1} critical · ${invAll.length ? `${invAll.length} components audited, ${invClean} clean` : "no component census in this run"}`,
    [
      ["Section", "Chart", "Value"],
      ["Verdict", "", `${forecast.icon} ${forecast.label} — ${forecast.line}`],
      ["", "", ""],
      ["RISK PROFILE", "", ""],
      ["P1 critical", bar(pr.P1, prMax), pr.P1],
      ["P2", bar(pr.P2, prMax), pr.P2],
      ["P3", bar(pr.P3, prMax), pr.P3],
      ["", "", ""],
      ["DANGEOMETER", "", ""],
      ["Healthy", bar(s.green ?? 0, scMax), s.green ?? 0],
      ["Watch", bar(s.amber ?? 0, scMax), s.amber ?? 0],
      ["At risk", bar(s.red ?? 0, scMax), s.red ?? 0],
      ["No data", bar(s["no-data"] ?? 0, scMax), s["no-data"] ?? 0],
      ["", "", ""],
      ["WELL-ARCHITECTED /10", "", ""],
      ...waf.map((p) => [p.pillar, p.score === null ? "" : bar(p.score, 10), p.score ?? "not assessed"]),
      ["", "", ""],
      ["FINDINGS BY DOMAIN", "", ""],
      ...Object.entries(byDomain).sort((a, b) => b[1] - a[1]).map(([d, v]) => [d, bar(v, domMax), v]),
      ...(invAll.length ? [
        ["", "", ""],
        ["COMPONENT CENSUS", "", ""],
        ["Clean ✅", bar(invClean, invAll.length), invClean],
        ["Flagged", bar(invAll.length - invClean, invAll.length), invAll.length - invClean],
      ] : []),
    ]));

  // ---- Read Me ----
  const guide = [
    ["Exec Summary", "the verdict + every finding ranked for a leadership read"],
    ["Dangeometer", "deterministic scorecard — metric, value, threshold status"],
    ["WAF Pillars", "Org Quality Score /10 per Well-Architected pillar"],
    ["Findings", "every approved finding with full detail and evidence"],
    ["Priority Matrix", "value × effort grid — where to start"],
    ["De-Mutation Plan", "the remediation backlog, import-ready"],
    ["Signals", "all machine-extracted evidence rows behind the findings"],
    ["Coverage", "which checks the supplied evidence could and could not feed"],
    ["…Inventory sheets", "the census: EVERY audited component with its own verdict — ✅ clean, 🟡 watch, 🔴 fix"],
  ];
  sheets.push({
    name: "Read Me",
    rows: [
      ["orgspark — De-Mutation Workbook", ""],
      ["Org", state.org ?? "UNKNOWN-ORG"],
      ["Generated", (state.signals?.meta?.generated ?? "").slice(0, 10)],
      ["Forecast", `${forecast.icon} ${forecast.label}`],
      ["", forecast.line],
      ["Findings", F.length],
      ["Signals", sig.length],
      ["Scorecard", `${s.green ?? 0} green · ${s.amber ?? 0} amber · ${s.red ?? 0} red · ${s["no-data"] ?? 0} no data`],
      ["Evidence sources", (state.signals?.meta?.sources ?? []).join(", ")],
      ["", ""],
      ["Sheet guide", ""],
      ...guide,
      ["", ""],
      ["Honesty note", "Findings passed a human review gate. 'No data' never renders as healthy. The optional AI layer only annotates and refines (✦-marked, shown beside each engine verdict) — it never changes the deterministic scorecard. Generated entirely in your browser."],
    ],
  });

  // ---- Exec Summary ----
  const ranked = [...F].sort((a, b) =>
    (PRI_ORDER[a.priority] ?? 9) - (PRI_ORDER[b.priority] ?? 9) || (a.id ?? "").localeCompare(b.id ?? ""));
  // Basis = how grounded the finding is (independent of severity). Weakest-link:
  // a check is Documented/Principle only where confidently grounded, else Opinionated
  // (conservative default — grounding is never overclaimed). Surfaced at the point of
  // consumption so a documented platform rule reads distinct from a heuristic (v0.5).
  const CT = cfg.provenance?.checkTiers ?? {};
  const BASIS_LABEL = { documented: "Documented", principle: "Documented principle", opinionated: "Opinionated" };
  const findingBasis = (f) => BASIS_LABEL[(CT.documented ?? []).includes(f.check) ? "documented"
    : (CT.principle ?? []).includes(f.check) ? "principle" : "opinionated"];
  sheets.push(mkSheet("Exec Summary", "Exec Summary — the verdict, ranked",
    "Basis (how a finding is grounded) is INDEPENDENT of Priority (how urgent). A P1 can be Opinionated (an urgent practitioner call) and a low-priority item can be Documented (a platform rule) — that is honesty, not inconsistency. Documented = the cited source fixes the rule/threshold · Documented principle = the practice is documented but the exact threshold is a practitioner default · Opinionated = a practitioner heuristic (also the conservative default where grounding isn't certain). See the Method & Validation sheet for the per-rule sources.",
    [
      ["Priority", "Basis", "Id", "Domain", "Title", "Risk", "Value", "Effort", "Est days", "Timeline", "Business benefit"],
      ...ranked.map((f) => [f.priority, findingBasis(f), f.id, f.domain, f.title, f.risk, f.value, f.effort,
        days(f), f.timeline ?? "", f.business_benefit ?? ""]),
    ]));

  // ---- Dangeometer ----
  sheets.push({
    name: "Dangeometer",
    rows: [
      ["Metric", "Domain", "Value", "Unit", "Status", "Why it matters", "Evidence signals", "Note"],
      ...(sc.metrics ?? []).map((m) => [m.label, m.domain, m.value, m.unit, m.status, m.why, m.evidence_count, m.note ?? ""]),
    ],
  });

  // ---- WAF Pillars ----
  sheets.push({
    name: "WAF Pillars",
    rows: [
      ["Pillar", "Score /10", "Status", "Findings", "High risk", "Medium risk", "Low risk", "Domains"],
      ...waf.map((p) => [p.pillar, p.score ?? "not assessed", p.status, p.findings,
        p.by_risk.High, p.by_risk.Medium, p.by_risk.Low, p.domains.join(", ")]),
      ["", "", "", "", "", "", "", ""],
      ["Formula", FORMULA, "", "", "", "", "", ""],
    ],
  });

  // ---- Findings ----
  sheets.push({
    name: "Findings",
    rows: [
      ["Id", "Domain", "Subdomain", "Basis", "Priority", "Risk", "Value", "Effort", "Est days", "Timeline",
        "WAF pillar", "WAF anti-pattern", "Title", "Observation", "Recommendation", "Business benefit",
        "Signals", "Evidence", "Confidence"],
      ...ranked.map((f) => {
        const wa = f.well_architected ?? {};
        return [f.id, f.domain, f.subdomain, findingBasis(f), f.priority, f.risk, f.value, f.effort, days(f),
          f.timeline ?? "", wa.pillar ?? "", wa.antipattern ?? "", f.title, f.observation ?? "",
          f.recommendation ?? "", f.business_benefit ?? "", (f.signals ?? []).join(", "),
          (f.evidence ?? []).map((e) => `${e.source}: ${e.ref}`).join("; "), f.confidence ?? ""];
      }),
    ],
  });

  // ---- Priority Matrix ----
  const cells = MATRIX_CELLS.map((row) => row.map(() => []));
  for (const f of F) cells[IMPACT_ROW[f.value] ?? 1][EFFORT_COL[f.effort] ?? 1].push(f);
  const gridRow = (r, label) => [label,
    ...cells[r].map((c, i) => `${MATRIX_CELLS[r][i]} (${c.length})`)];
  sheets.push({
    name: "Priority Matrix",
    rows: [
      ["Value \\ Effort", "Low effort", "Medium effort", "High effort"],
      gridRow(0, "High value"), gridRow(1, "Medium value"), gridRow(2, "Low value"),
      ["", "", "", ""],
      ["Cell", "Priority", "Id", "Title"],
      ...cells.flatMap((row, r) => row.flatMap((c, i) =>
        c.map((f) => [MATRIX_CELLS[r][i], f.priority, f.id, f.title]))),
    ],
  });

  // ---- De-Mutation Plan (generic backlog) ----
  const bh = HEADERS.generic;
  sheets.push({
    name: "De-Mutation Plan",
    rows: [bh, ...backlogRows(F, "generic").map((r) => bh.map((h) => r[h]))],
  });

  // ---- Inventory: the census — EVERY component with its verdict, greens included ----
  const inv = state.signals?.inventory;
  if (inv) {
    const j = (a) => (a ?? []).join("; ");
    // Reuse verdicts (once approved) become the crown columns on census sheets.
    const withReuse = (rows, headers, mapRow) => {
      // The rule-based reuse baseline is ALWAYS shown (free, offline); the ✦ AI
      // columns appear once a reuse pass has run, right beside it so any
      // override is visible.
      const hasAI = (rows ?? []).some((r) => r.reuse);
      const at = headers.indexOf("Verdict") + 1 || headers.length;
      const splice = (arr, extra) => [...arr.slice(0, at), ...extra, ...arr.slice(at)];
      const cols = ["Reuse (rule-based)", ...(hasAI ? ["✦ AI — Reuse Decision", "✦ AI — Rationale / Conditions"] : [])];
      return {
        headers: splice(headers, cols),
        row: (r) => splice(mapRow(r), [baselineReuse(r.flag, r.issues), ...(hasAI ? [r.reuse ?? "", [r.reuseRationale, r.reuseConditions].filter(Boolean).join(" · ")] : [])]),
      };
    };
    if (inv.apexClasses?.length) {
      const rz = withReuse(inv.apexClasses, ["Class", "Verdict", "LOC", "Test class", "SOQL", "DML", "Loops", "SOQL in loop", "DML in loop", "Unbounded SOQL", "Hardcoded IDs", "Issues"], (c) => [c.name, c.flag, c.loc, c.isTest ? "yes" : "no", c.soql, c.dml, c.loops,
            c.soqlInLoop ? "POSSIBLE" : "no", c.dmlInLoop ? "POSSIBLE" : "no", c.unbounded, c.hardcodedIds, j(c.issues)]);
      sheets.push({
        name: "Apex Inventory",
        rows: [rz.headers, ...inv.apexClasses.map(rz.row)],
      });
    }
    if (inv.triggers?.length) {
      const rz = withReuse(inv.triggers, ["Trigger", "Verdict", "Object", "LOC", "Handler pattern", "Issues"], (t) => [t.name, t.flag, t.object, t.loc, t.hasHandler ? "yes" : "NO", j(t.issues)]);
      sheets.push({
        name: "Trigger Inventory",
        rows: [rz.headers, ...inv.triggers.map(rz.row)],
      });
    }
    if (inv.flows?.length) {
      const rz = withReuse(inv.flows, ["Flow", "Verdict", "Type", "Status", "Elements", "Decisions", "Loops", "Subflows", "DML", "Lookups", "Issues"], (f2) => [f2.name, f2.flag, f2.type, f2.status, f2.elements, f2.decisions, f2.loops,
            f2.subflows, f2.dml, f2.lookups, j(f2.issues)]);
      sheets.push({
        name: "Flow Inventory",
        rows: [rz.headers, ...inv.flows.map(rz.row)],
      });
    }
    if (inv.components?.length) {
      const rz = withReuse(inv.components, ["Component", "Verdict", "Kind", "LOC", "Has tests", "Issues"], (c) => [c.name, c.flag, c.kind, c.loc, c.hasTest ? "yes" : "no", j(c.issues)]);
      sheets.push({
        name: "Component Inventory",
        rows: [rz.headers, ...inv.components.map(rz.row)],
      });
    }
    if (inv.validationRules?.length) {
      const rz = withReuse(inv.validationRules, ["Rule", "Verdict", "Object", "Active", "Formula functions", "Has error message", "Issues"], (v) => [v.name, v.flag, v.object, v.active ? "yes" : "NO",
            v.formulaFunctions ?? "n/a", v.hasMessage ? "yes" : "NO", j(v.issues)]);
      sheets.push({
        name: "Validation Rules",
        rows: [rz.headers, ...inv.validationRules.map(rz.row)],
      });
    }
    if (inv.objects?.length) {
      sheets.push({
        name: "Object Inventory",
        rows: [
          ["Object", "Verdict", "Custom field files", "Required fields", "No description", "No help text", "Issues"],
          ...inv.objects.map((o) => [o.name, o.flag, o.customFieldFiles, o.requiredFields ?? 0, o.missingDescriptions ?? 0, o.missingHelpText ?? 0, j(o.issues)]),
        ],
      });
    }
  }

  // ---- Architecture & Foundations: frameworks present or absent — both stated ----
  {
    const fw = [...(inv?.frameworks ?? [])];
    // Package-namespace joins (frameworks that arrive as managed packages).
    const nsMap = { Nebula: "Nebula Logger (managed package)", fflib: "fflib (packaged)" };
    for (const pk of inv?.packages ?? []) {
      const hit = nsMap[pk.namespace];
      if (hit && !fw.some((f2) => f2.name.startsWith(hit.split(" (")[0]) && f2.detected)) {
        fw.push({ name: hit, detected: true, evidence: `installed package ${pk.name} (${pk.namespace})`, why: "Framework present via managed package.", flag: "✅ Detected" });
      }
    }
    // Engineering-practice ratios from the census itself.
    if (inv?.triggers?.length) {
      const withH = inv.triggers.filter((t) => t.hasHandler).length;
      fw.push({ name: "Trigger → handler delegation", detected: withH === inv.triggers.length,
        evidence: `${withH}/${inv.triggers.length} triggers delegate to a handler`,
        why: "One-trigger-per-object with handlers keeps order of execution predictable.",
        flag: withH === inv.triggers.length ? "✅ Detected" : withH > 0 ? "🟡 Partial" : "— Not detected" });
    }
    if (inv?.apexClasses?.length) {
      const tests = inv.apexClasses.filter((c) => c.isTest).length;
      const ratio = Math.round((100 * tests) / inv.apexClasses.length);
      fw.push({ name: "Test classes alongside code", detected: ratio >= 30,
        evidence: `${tests} test classes for ${inv.apexClasses.length - tests} classes (${ratio}%)`,
        why: "A healthy codebase carries its tests with it.",
        flag: ratio >= 30 ? "✅ Detected" : ratio > 0 ? "🟡 Partial" : "— Not detected" });
    }
    if (fw.length) {
      sheets.push(mkSheet("Architecture & Foundations", "Architecture & Foundations",
        "Engineering frameworks and practices — presence AND absence are both findings for an architect",
        [
          ["Framework / Practice", "Status", "Evidence", "Why it matters"],
          ...fw.map((f2) => [f2.name, f2.flag, f2.evidence || "—", f2.why]),
        ]));
      inv.frameworksResolved = fw;
    }
  }

  // ---- Org-level census (from the query evidence) ----
  if (inv?.objectsOwd?.length) {
    const managedN = inv.objectsOwd.filter((o) => o.managed).length;
    sheets.push(mkSheet("Objects & OWD", "Objects & OWD",
      `Org-Wide Defaults for ${inv.objectsOwd.length} objects (${managedN} from managed packages — internals are the vendor's, the sharing model is YOURS)`,
      [
        ["Object", "Verdict", "Type", "Namespace", "Internal OWD", "External OWD", "Issues"],
        ...inv.objectsOwd.map((o) => [o.name, o.flag,
          o.managed ? "Managed" : o.custom ? "Custom" : "Standard",
          o.namespace || "—", o.internal, o.external, (o.issues ?? []).join("; ")]),
      ]));
  }
  if (inv?.objectFields?.length) {
    const seenOF = new Map();
    for (const o of inv.objectFields) {
      const prev = seenOF.get(o.name);
      if (!prev || (o.totalFields != null && prev.totalFields == null)) seenOF.set(o.name, o);
    }
    inv.objectFields = [...seenOF.values()];
  }
  if (inv?.objectFields?.length) {
    sheets.push({
      name: "Object Fields",
      rows: [
        ["Object", "Verdict", "Custom fields", "Issues"],
        ...inv.objectFields.map((o) => [o.name, o.flag, o.customFields, (o.issues ?? []).join("; ")]),
      ],
    });
  }
  if (inv?.objectsOwd?.length) {
    const fieldsByObj = Object.fromEntries((inv.objectFields ?? []).map((o) => [o.name, o]));
    const objRow = (o, dm, reuse) => {
      const fld = fieldsByObj[o.name];
      const pct = fld?.customPct ?? null;
      const pctCell = pct === null ? "n/a" : `${pct >= 50 ? "🔴" : pct >= 30 ? "🟡" : "✅"} ${pct}% custom`;
      // dm=true → custom object → issue-aware rule-based reuse baseline (+ ✦ AI when run).
      // If the field shape wasn't captured, the deterministic tier CANNOT judge reuse — it
      // says so rather than issuing a confident verdict on absent data (v0.5, adversarial review).
      const noShape = !fld || fld.customFields == null;
      const baseVerdict = noShape ? "Insufficient data — review" : baselineReuse(o.flag, o.issues);
      const reuseCols = dm ? [baseVerdict, ...(reuse ? [o.reuse ?? "", [o.reuseRationale, o.reuseConditions].filter(Boolean).join(" · ")] : [])] : [];
      const base = [o.name, o.flag, ...reuseCols, fld?.customFields ?? "n/a", fld?.totalFields ?? "n/a", pctCell];
      const dmCols = dm ? [fld?.vrs ?? 0, fld?.flows ?? 0, fld?.extIds ?? 0] : [];
      return [...base, ...dmCols, o.internal, o.external, (o.issues ?? []).join("; ")];
    };
    const hdr = (dm, reuse) => ["Object", "Verdict",
      ...(dm ? ["Reuse (rule-based)", ...(reuse ? ["✦ AI — Reuse Decision", "✦ AI — Rationale / Conditions"] : [])] : []),
      "Custom Fields", "Total Fields", "Custom %",
      ...(dm ? ["VRs", "Flows", "Ext-ID"] : []), "OWD (Internal)", "OWD (External)", "Issues"];
    const std = inv.objectsOwd.filter((o) => !o.custom);
    const cus = inv.objectsOwd.filter((o) => o.custom && !o.managed);
    if (std.length) {
      sheets.push(mkSheet("Standard Objects", "Standard Objects",
        `${std.length} standard objects — custom-field pressure + sharing model per object`,
        [hdr(false, false), ...std.map((o) => objRow(o, false, false))]));
    }
    if (cus.length) {
      const mgN = inv.objectsOwd.filter((o) => o.managed).length;
      const cusReuse = cus.some((o) => o.reuse);
      sheets.push(mkSheet("Custom Objects", "Custom Objects",
        `${cus.length} org-authored custom objects — fields, validation rules, flows, external IDs + sharing model per object${cusReuse ? " · ✦ AI reuse verdicts applied" : ""}${mgN ? ` (${mgN} managed-package objects in Objects & OWD only — internals are the vendor's)` : ""}. Data-model verdicts here are STRUCTURAL — read from metadata shape, never from your record volumes, growth, skew, or field population (orgspark does not read record contents). Treat them as "worth a look", to confirm against the data you can see.`,
        [hdr(true, cusReuse), ...cus.map((o) => objRow(o, true, cusReuse))]));
    }
  }
  if (inv?.packages?.length) {
    sheets.push({
      name: "Installed Packages",
      rows: [
        ["Package", "Namespace", "Version"],
        ...inv.packages.map((pk) => [pk.name, pk.namespace, pk.version]),
      ],
    });
  }
  if (inv?.licenses?.length) {
    sheets.push({
      name: "Licenses",
      rows: [
        ["License", "Verdict", "Kind", "Total", "Used", "Unused", "Utilisation %", "Issues"],
        ...inv.licenses.map((l) => [l.name, l.flag, l.kind, l.total, l.used, l.unused, l.utilization ?? "", (l.issues ?? []).join("; ")]),
      ],
    });
  }

  // ---- Setup census sheets (live probe census — bible sheet names) ----
  const censusSheet = (key, name, title, summary, headers, rowFn) => {
    const rows = inv?.[key] ?? [];
    if (rows.length) sheets.push(mkSheet(name, title, summary(rows), [headers, ...rows.map(rowFn)]));
  };
  const iss = (r) => (r.issues ?? []).join("; ");
  censusSheet("experience", "Experience Cloud", "Experience Cloud",
    (r) => `${r.filter((x) => x.type === "Experience site").length} experience site(s), ${r.filter((x) => x.type === "Custom site").length} custom site(s), ${r.filter((x) => x.type === "Sharing set").length} sharing set(s)`,
    ["Type", "Name", "Detail", "Verdict", "Issues"], (r) => [r.type, r.name, r.detail, r.flag, iss(r)]);
  censusSheet("profilesPerms", "Profiles & Permission Sets", "Profiles & Permission Sets",
    (r) => `${r.filter((x) => x.kind === "Profile").length} profiles + ${r.filter((x) => x.kind === "Permission Set").length} permission sets — dangerous system permissions flagged (admin/integration principals expected)`,
    ["Component", "Type", "Active Users", "System Perms", "Verdict", "Issues"],
    (r) => [r.name, r.kind, r.users, r.systemPerms || "—", r.flag, iss(r)]);
  censusSheet("psgs", "Permission Set Groups", "Permission Set Groups",
    (r) => `${r.length} permission set groups`,
    ["Group", "Label", "Status", "Verdict"], (r) => [r.name, r.label, r.status, r.flag]);
  censusSheet("vfPages", "Visualforce (Legacy)", "Visualforce (Legacy)",
    (r) => `${r.length} Visualforce pages — legacy technology, migration consideration`,
    ["VF Page", "API Version", "Verdict", "Issues"], (r) => [r.name, r.apiVersion, r.flag, iss(r)]);
  censusSheet("staticResources", "Static Resources", "Static Resources",
    (r) => `${r.length} static resources — ${r.filter((x) => x.sizeKB > 1024).length} over 1 MB`,
    ["Resource", "Size (KB)", "Verdict", "Issues"], (r) => [r.name, r.sizeKB, r.flag, iss(r)]);
  censusSheet("integrationEndpoints", "Integration Endpoints", "Integration Endpoints",
    (r) => `${r.filter((x) => x.type === "Remote Site").length} remote site(s) + ${r.filter((x) => x.type === "Named Credential").length} named credential(s)`,
    ["Type", "Name", "Endpoint", "Verdict", "Issues"], (r) => [r.type, r.name, r.endpoint, r.flag, iss(r)]);
  censusSheet("dataIntegrity", "Data Integrity", "Data Integrity",
    (r) => `duplicate + matching rules + global value sets (${r.length} items)`,
    ["Type", "Name", "Object / Detail", "Verdict", "Issues"], (r) => [r.type, r.name, r.detail, r.flag, iss(r)]);
  censusSheet("processAutomation", "Process Automation", "Process Automation",
    (r) => `${r.length} workflow rule(s) — deprecated, migrate to Flow (approval processes need the Evidence script)`,
    ["Type", "Name", "Object", "Verdict", "Issues"], (r) => [r.type, r.name, r.object, r.flag, iss(r)]);
  censusSheet("recordTypes", "Record Types", "Record Types",
    (r) => `record types across ${r.length} object(s) — ${r.filter((x) => !x.flag.startsWith("✅")).length} flagged for sprawl`,
    ["Object", "Record Types", "Inactive", "Verdict", "Issues"], (r) => [r.object, r.count, r.inactive, r.flag, iss(r)]);
  censusSheet("layouts", "Page Layouts", "Page Layouts",
    (r) => `${r.length} page layouts — the screens users actually face; ${r.filter((x) => !x.flag.startsWith("✅")).length} flagged for friction`,
    ["Layout", "Object", "Fields", "Verdict", "Issues"], (r) => [r.name, r.object, r.fields, r.flag, iss(r)]);
  censusSheet("recordCounts", "Record Volumes", "Record Volumes (LDV, counts only)",
    (r) => `top ${r.length} objects by approximate record count — ${r.filter((x) => !x.flag.startsWith("✅")).length} in LDV territory (numbers only; record contents are never read)`,
    ["Object", "~Records", "Verdict", "Issues"], (r) => [r.name, r.count, r.flag, iss(r)]);
  censusSheet("agents", "Agentforce & Bots", "Agentforce & Bots",
    (r) => `${r.length} agent component(s) — ${r.filter((x) => !x.flag.startsWith("✅")).length} flagged (dormant, unreachable or unused)`,
    ["Kind", "Name", "Detail", "Verdict", "Issues"], (r) => [r.kind, r.name, r.detail, r.flag, iss(r)]);
  censusSheet("dashboards", "Dashboards", "Dashboards",
    (r) => `${r.length} dashboard(s) — ${r.filter((x) => !x.flag.startsWith("✅")).length} unreferenced for 12+ months`,
    ["Dashboard", "Last Referenced", "Verdict", "Issues"], (r) => [r.name, r.last, r.flag, iss(r)]);
  censusSheet("releaseUpdates", "Release Updates", "Release Updates",
    (r) => `${r.length} pending release update(s) — ${r.filter((x) => x.flag.startsWith("🔴")).length} past due`,
    ["Update", "Release", "Category", "Status", "Due", "Verdict", "Issues"], (r) => [r.name, r.label, r.category, r.status, r.due, r.flag, iss(r)]);
  censusSheet("scontrols", "S-Controls", "S-Controls (Relics)",
    (r) => `${r.length} S-Control(s) — deprecated since 2010`,
    ["S-Control", "Verdict", "Issues"], (r) => [r.name, r.flag, iss(r)]);
  censusSheet("customSettings", "Custom Settings", "Custom Settings",
    (r) => `${r.length} custom setting(s) — CMDT is the documented preference for config-as-data`,
    ["Setting", "Label", "Verdict"], (r) => [r.name, r.label, r.flag]);
  censusSheet("scheduledJobs", "Scheduled Jobs", "Scheduled Apex Jobs",
    (r) => `${r.length} scheduled Apex job(s) — ${r.filter((x) => !x.flag.startsWith("✅")).length} in ERROR/BLOCKED state`,
    ["Job", "State", "Next Fire", "Verdict", "Issues"], (r) => [r.name, r.state, r.next, r.flag, iss(r)]);
  censusSheet("sharingRules", "Sharing Rules", "Sharing Rules",
    (r) => `${r.length} sharing rules — ${r.filter((x) => !x.flag.startsWith("✅")).length} grant access to ALL external/portal/guest users`,
    ["Object", "Rule", "Type", "Access", "Verdict", "Issues"], (r) => [r.object, r.name, r.kind, r.access, r.flag, iss(r)]);
  censusSheet("customTabs", "Custom Tabs", "Custom Tabs",
    (r) => `${r.length} custom tabs`,
    ["Tab", "Object", "Verdict"], (r) => [r.name, r.object, r.flag]);
  censusSheet("cmdtTypes", "Custom Metadata Types", "Custom Metadata Types",
    (r) => `${r.length} custom metadata types — configuration-as-data; ${r.filter((x) => !x.flag.startsWith("✅")).length} defined with no records`,
    ["Custom Metadata Type", "Label", "Records", "Verdict"], (r) => [r.name, r.label, r.records ?? "—", r.flag]);

  // ---- Signals ----
  sheets.push({
    name: "Signals",
    rows: [
      ["Id", "Domain", "Subdomain", "Type", "Severity", "Title", "Value", "Unit", "Source", "Artifact", "Ref"],
      ...sig.map((x) => [x.id, x.domain, x.subdomain, x.type, x.raw_severity, x.title,
        x.metric?.value ?? "", x.metric?.unit ?? "", x.evidence?.source ?? "",
        x.evidence?.artifact ?? "", x.evidence?.ref ?? ""]),
    ],
  });

  // ---- Coverage ----
  if (coverage) {
    sheets.push({
      name: "Coverage",
      rows: [
        ["Check", "Domain", "Title", "Needs source", "Fed this run", "Why not"],
        ...coverage.checks.map((c) => [c.id, c.domain, c.title, c.source, c.feedable ? "yes" : "NO", c.reason ?? ""]),
      ],
    });
  }

  // ---- Unassessed Surface: what orgspark did NOT judge (honesty layer) ----
  if (inv?.discoveredUnassessed?.length) {
    const rows = inv.discoveredUnassessed;
    sheets.push(mkSheet("Unassessed Surface", "Unassessed Surface - what this assessment did NOT judge",
      rows.length + " metadata types / platforms present in the org but outside orgspark's current checks - silence here means UNASSESSED, never healthy. Each note is a QUESTION to raise with your team, not a risk rating - this sheet deliberately carries no severity or verdict.",
      [
        ["Kind", "What", "Note"],
        ...rows.map((r) => [r.kind, r.name, r.note]),
      ]));
  }

  // ---- Method & Validation: every rule's provenance (bible parity) ----
  if (cfg.provenance?.rules?.length) {
    const P = cfg.provenance.rules;
    // Four honest tiers, most-grounded first. "principle" is the key distinction
    // (SK/Slackbot): Salesforce guidance is often principle-based, so a source can
    // back the practice without fixing the exact number — we say so rather than
    // dressing a practitioner threshold as fully "documented".
    const ORDER = ["documented", "principle", "opinionated", "doctrine"];
    const LABEL = { documented: "Documented", principle: "Documented principle*", opinionated: "Opinionated", doctrine: "Doctrine" };
    const n = (t) => P.filter((r) => r.tier === t).length;
    const ranked = [...P].sort((a, b) => ORDER.indexOf(a.tier) - ORDER.indexOf(b.tier));
    const scopedN = P.filter((r) => r.scoped).length;
    sheets.push(mkSheet("Method & Validation", "Method & Validation — how the verdicts are grounded",
      `${P.length} rules, each classified: Documented (${n("documented")}) — source specifies the actual rule/threshold · Documented principle* (${n("principle")}) — the practice/limit is documented but the exact threshold is a practitioner default · Opinionated (${n("opinionated")}) — a practitioner heuristic, tunable · Doctrine (${n("doctrine")}) — how orgspark reports. *Salesforce guidance is often principle-based; where a source backs the practice but not the number, this tier says so — nothing dresses an opinion as a documented threshold.${scopedN ? ` ⚑ (${scopedN}) = the source backs the practice, but orgspark's own logic decides WHO gets flagged (e.g. who counts as "non-privileged") — orthogonal to tier.` : ""}`,
      [
        ["Rule / Threshold", "Tier", "Basis (detail)", "Source", "Note"],
        ...ranked.map((r) => [r.rule, (LABEL[r.tier] ?? r.tier) + (r.scoped ? " ⚑" : ""), r.basis, r.source,
          r.scoped ? `${r.note} ⚑ SCOPE: ${r.scopeNote}` : r.note]),
      ]));
  }

  // ---- Delta (only when a prior findings.json was supplied) ----
  if (state.delta) {
    const d = state.delta;
    const sec = (label, list) => (list ?? []).map((f) => [label, f.id ?? "", f.title ?? f.id ?? ""]);
    sheets.push({
      name: "Delta",
      rows: [
        ["Status", "Id", "Title"],
        ...sec("new", d.new), ...sec("resolved", d.resolved), ...sec("persisting", d.persisting),
      ],
    });
  }

  // ---- Review log (transparency) ----
  if ((state.rejected ?? []).length || (state.coverageGaps ?? []).length) {
    sheets.push({
      name: "Review Log",
      rows: [
        ["Kind", "Verdict", "Item", "Reason"],
        ...(state.rejected ?? []).map((r) => ["rejected", r.verdict ?? "", r.title ?? "", r.reason ?? ""]),
        ...(state.coverageGaps ?? []).map((g) => ["coverage gap", "", g.check ?? "", g.why ?? ""]),
      ],
    });
  }

  // ---- AI run log ----
  if (runLog.length) {
    sheets.push({
      name: "AI Run Log",
      rows: [
        ["Time", "Model", "Purpose", "Status", "Input tokens", "Output tokens", "Cost USD", "Payload SHA-256"],
        ...runLog.map((r) => [r.at ?? "", r.model ?? "", r.purpose ?? "", r.status ?? "",
          r.input_tokens ?? "", r.output_tokens ?? "", r.cost_usd ?? "", r.payload_sha256 ?? ""]),
      ],
    });
  }

  return { sheets, waf, forecast };
}
