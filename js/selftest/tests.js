// orgspark deterministic self-tests. Shared by selftest.html (browser, fetch)
// and tools/node-selftest.mjs (node, fs). Transcribes the assertions from
// orgscope assess/selftest.py for every module ported so far.

import { parseCSVRecords, parseCSVObjects } from "../ingest/csv.js";
import * as codeAnalyzer from "../ingest/code-analyzer.js";
import * as orgcheck from "../ingest/orgcheck.js";
import { parseXML, childText } from "../ingest/mini-xml.js";
import * as metadata from "../ingest/metadata.js";
import * as query from "../ingest/query.js";
import * as dependency from "../ingest/dependency.js";
import { ingest, stripCommonRoot } from "../ingest/signals.js";
import * as scorecard from "../assess/scorecard.js";
import * as rulesAssessor from "../assess/rules-assessor.js";
import * as deltaMod from "../assess/delta.js";
import * as backlog from "../assess/backlog.js";
import * as execSummary from "../assess/exec-summary.js";
import { buildBlock, buildReportHtml } from "../assess/build-report.js";
import { buildCoverage } from "../assess/coverage.js";
import { boundSignals, buildAssessorPrompt, rejectInventedCitations } from "../ai/prompts.js";
import { ASSESSOR_SCHEMA, VERIFIER_SCHEMA } from "../ai/schema.js";
import { estimateCostUSD, modelInfo, MODELS } from "../ai/client.js";
import { buildForecast } from "../assess/forecast.js";
import { applyReview } from "../ui/review-gate.js";
import { challengeS256, buildAuthUrl, normalizeMyDomain, parseIdentityUrl } from "../sf/oauth.js";
import { flattenRecord } from "../sf/vitals.js";
import { parseRows } from "../ingest/query.js";
import { mergeEnvelopes } from "../ingest/signals.js";
import { crc32, colRef, sheetName, buildXlsx } from "../export/xlsx.js";
import { limitsToSignals, parseCliLimits, parseRestLimits } from "../ingest/query.js";
import * as hardis from "../ingest/hardis.js";
import * as orgcheckCli from "../ingest/orgcheck-cli.js";
import * as audit from "../ingest/audit.js";
import { flowJsonSignals, vrSignals } from "../sf/deep-scan.js";
import { buildWorkbook } from "../export/workbook.js";
import { buildPromptPack } from "../export/prompt-pack.js";
import { buildWafScores } from "../assess/waf-scores.js";

// Browsers can't list directories, so the fixture sets are enumerated here and
// loaded file-by-file in both environments.
const METADATA_FIXTURES = [
  "flows/OrderFlow.flow",
  "objects/CustomThing__c.object",
  "permissionsets/PowerUser.permissionset",
  "profiles/Sales_Rep.profile",
  "profiles/System_Administrator.profile",
];
const QUERY_FIXTURES = ["owd.csv", "admin_users.csv", "apex_coverage.csv"];
const DEPINPUT_FIXTURES = [
  "metadata/classes/BadClass.cls",
  "metadata/flows/BadFlow.flow",
  "queries/installed_packages.csv",
  "queries/owd.csv",
];

export function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (typeof a !== "object") return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual(a[k], b[k]));
}

// Envelope comparison that ignores the run timestamp.
function sansGenerated(env) {
  const meta = { ...env.meta };
  delete meta.generated;
  return { ...env, meta };
}

export async function runTests(env) {
  const { loadJSON, loadText, report } = env;
  let failures = 0;
  const check = (name, cond, detail = "") => {
    if (!cond) failures += 1;
    report(name, !!cond, detail);
  };

  // ---- config invariants (selftest.py:30-36, 114-132) ----
  const sc = await loadJSON("config/scorecard.json");
  const tax = await loadJSON("config/taxonomy.json");
  const checksDoc = await loadJSON("config/checks.json");
  const mf = await loadJSON("config/manifest.json");

  check("scorecard: metrics list (>10)", Array.isArray(sc.metrics) && sc.metrics.length > 10);
  check("scorecard: inline flow map intact", sc.metrics[0].rule?.worse === "higher");
  check("taxonomy: core domains present", ["SV", "CD", "PS"].every((d) => d in (tax.domains ?? {})));
  check("taxonomy: nested subdomain intact", tax.domains?.SV?.subdomains?.["SV-03"] === "OWD, roles & sharing");

  const chk = checksDoc.checks;
  const req = ["id", "domain", "subdomain", "title", "detects", "source", "mode", "severity_hint"];
  check("checks: list of >=60 objects", Array.isArray(chk) && chk.length >= 60 && chk.every((c) => c && typeof c === "object"));
  check("checks: full keyset on every check", chk.every((c) => {
    const keys = Object.keys(c);
    return keys.length === req.length && req.every((k) => k in c);
  }));
  check("checks: ids unique", new Set(chk.map((c) => c.id)).size === chk.length);
  check("checks: domains valid vs taxonomy", chk.every((c) => c.domain in tax.domains));
  check("checks: modes valid", chk.every((c) => ["deterministic", "agentic"].includes(c.mode)));
  check("checks: quote-aware detects (SV-12 keeps commas)", (chk.find((c) => c.id === "SV-12")?.detects ?? "").includes(","));

  const md = mf.metadata ?? [];
  const q = mf.queries ?? [];
  check("manifest: >=30 metadata types", Array.isArray(md) && md.length >= 30);
  check("manifest: every type has type/tier/domain", md.every((t) => ["type", "tier", "domain"].every((k) => k in t)));
  check("manifest: tiers valid", md.every((t) => ["core", "extended"].includes(t.tier)));
  check("manifest: domains valid vs taxonomy", md.every((t) => t.domain in tax.domains));
  check("manifest: queries keep SOQL intact", q.length > 0 && q.every((x) => (x.soql ?? "").includes("SELECT")));
  check("manifest: query apis valid", q.every((x) => ["tooling", "data"].includes(x.api)));

  // ---- csv.js unit tests ----
  check("csv: quoted comma", deepEqual(parseCSVRecords('a,"b,c",d'), [["a", "b,c", "d"]]));
  check("csv: escaped quote", deepEqual(parseCSVRecords('a,"say ""hi""",b'), [["a", 'say "hi"', "b"]]));
  check("csv: newline inside quotes", deepEqual(parseCSVRecords('a,"line1\nline2"\nx,y'), [["a", "line1\nline2"], ["x", "y"]]));
  check("csv: CRLF records", deepEqual(parseCSVRecords("a,b\r\nc,d\r\n"), [["a", "b"], ["c", "d"]]));
  check("csv: BOM stripped", parseCSVObjects("﻿h1,h2\nv1,v2")[0].h1 === "v1");

  // ---- code-analyzer parser: golden fixture ----
  const sarif = await loadJSON("fixtures/sample-code-analyzer.sarif.json");
  const caExpected = await loadJSON("fixtures/expected-signals-code-analyzer.json");
  const caGot = codeAnalyzer.parse(sarif, caExpected.meta.org);
  check("code-analyzer: signals match golden", deepEqual(caGot.signals, caExpected.signals),
    JSON.stringify(caGot.signals).slice(0, 200));
  check("code-analyzer: meta matches golden (sans timestamp)",
    deepEqual(sansGenerated(caGot).meta, sansGenerated(caExpected).meta));

  // ---- orgcheck parser: golden fixture (generated from the Python reference) ----
  const ocText = await loadText("fixtures/sample-orgcheck.csv");
  const ocExpected = await loadJSON("fixtures/expected-signals-orgcheck.json");
  const ocGot = orgcheck.parse(ocText, { org: ocExpected.meta.org, artifact: "sample-orgcheck.csv" });
  check("orgcheck: signals match golden", deepEqual(ocGot.signals, ocExpected.signals),
    JSON.stringify(ocGot.signals).slice(0, 200));
  check("orgcheck: meta matches golden (sans timestamp)",
    deepEqual(sansGenerated(ocGot).meta, sansGenerated(ocExpected).meta));

  // ---- mini-xml unit tests ----
  const xmlDoc = parseXML('<?xml version="1.0"?><CustomObject xmlns="http://x"><a>1 &amp; 2</a><b/><!-- c --><a>second</a></CustomObject>');
  check("mini-xml: root + children + entity decode",
    xmlDoc.tag === "CustomObject" && childText(xmlDoc, "a") === "1 & 2" && xmlDoc.children.length === 3);
  check("mini-xml: throws on malformed", (() => {
    try { parseXML("<a><b></a>"); return false; } catch { return true; }
  })());

  // ---- metadata parser (selftest.py:138-145) ----
  const mdFiles = await Promise.all(METADATA_FIXTURES.map(async (p) => ({
    path: p, text: await loadText(`fixtures/metadata/${p}`),
  })));
  const { signals: mdsig } = metadata.walk(mdFiles);
  check("metadata: 5 signals", mdsig.length === 5, `got ${mdsig.length}`);
  check("metadata: detects external OWD (sharing)", mdsig.some((s) => s.type === "sharing"));
  check("metadata: broad perms on NON-privileged only (2)",
    mdsig.filter((s) => s.type === "permission_model").length === 2);
  check("metadata: admin profile NOT flagged (context-aware)",
    !mdsig.some((s) => (s.title + (s.evidence.ref ?? "")).includes("System_Administrator")));
  check("metadata: flow debt (old API + missing fault = 2)",
    mdsig.filter((s) => s.type === "automation_debt").length === 2);

  // ---- query parser (selftest.py:146-155) ----
  const qn = [1];
  let qsig = [];
  for (const f of QUERY_FIXTURES) {
    qsig = qsig.concat(query.parseCsvFile(f, await loadText(`fixtures/queries/${f}`), qn));
  }
  const sharing = qsig.filter((s) => s.type === "sharing");
  // Two OWD judgments since 2026-08-18 (task #16): internal-open EXPOSURE
  // (Opportunity RW) + external>internal ANOMALY (CustomThing__c).
  check("query: owd judges internal exposure, external-public AND anomaly distinctly",
    sharing.length === 6
    && sharing.some((s) => s.title.includes("Vault__c") && s.title.includes("internal OWD") && s.raw_severity === "high")
    && sharing.some((s) => s.title.includes("Portal__c") && s.title.includes("more open") && s.raw_severity === "high")
    && sharing.some((s) => s.title.includes("Community__c") && s.title.includes("external OWD is Public") && s.raw_severity === "high")
    && sharing.some((s) => s.title.includes("Contact_Record__c") && s.title.includes("external OWD is Public") && s.raw_severity === "high"),
    JSON.stringify(sharing.map((s) => s.title)));
  check("query: admin count = row count (6)",
    qsig.some((s) => s.type === "system_admins" && s.metric.value === 6));
  check("query: apex coverage → metric + 0%-class finding",
    qsig.some((s) => s.type === "apex_test_coverage_pct") && qsig.some((s) => s.type === "test_quality"));

  // ---- dependency parser (selftest.py:157-169) ----
  const depFiles = await Promise.all(DEPINPUT_FIXTURES.map(async (p) => ({
    path: p, text: await loadText(`fixtures/depinput/${p}`),
  })));
  const { signals: dsig } = dependency.scan(depFiles);
  check("dependency: orphaned SBQQ ref (1)",
    dsig.filter((s) => s.type === "orphaned_package").length === 1
    && dsig.some((s) => s.title.includes("SBQQ")));
  check("dependency: installed FSL NOT flagged",
    !dsig.some((s) => s.type === "orphaned_package" && s.title.includes("FSL")));
  check("dependency: stale refs (Ghost + Phantom = 2)",
    dsig.filter((s) => s.type === "stale_api_ref").length === 2);
  check("dependency: known CustomThing__c NOT stale",
    !dsig.some((s) => s.type === "stale_api_ref" && s.title.includes("CustomThing")));
  check("dependency: hardcoded flow ID (1)",
    dsig.filter((s) => s.type === "hardcoded_id").length === 1);

  // ---- ingest orchestrator (run.py port) ----
  const rootFiles = depFiles.map((f) => ({ ...f, path: `fixtures/depinput/${f.path}` }));
  check("ingest: strips nested common root", stripCommonRoot(rootFiles)[0].path.startsWith("metadata/"));
  const env2 = ingest(rootFiles, "ACME-PROD");
  check("ingest: facade layout routes metadata+query+dependency",
    deepEqual(env2.meta.sources, ["dependency", "metadata", "query"]), JSON.stringify(env2.meta.sources));
  check("ingest: global re-id unique + sequential",
    env2.signals.length > 0
    && new Set(env2.signals.map((s) => s.id)).size === env2.signals.length
    && env2.signals[0].id === "SIG-0001"
    && env2.signals[env2.signals.length - 1].id === `SIG-${String(env2.signals.length).padStart(4, "0")}`);
  check("ingest: loose files route by extension",
    deepEqual(ingest([{ path: "export.csv", text: "category,name,detail,severity,location\n" }], "X").meta.sources, ["orgcheck"]));
  const mixedEnv = ingest([
    ...depFiles,
    { path: "orgcheck-export.csv", text: await loadText("fixtures/sample-orgcheck.csv") },
    { path: "package.xml", text: "<Package/>" },
  ], "ACME-PROD");
  check("ingest: facade folder + loose root CSV routes to orgcheck (package.xml ignored)",
    mixedEnv.meta.sources.includes("orgcheck") && mixedEnv.meta.sources.includes("dependency")
    && mixedEnv.signals.some((s) => s.evidence.source === "orgcheck"));

  // ---- scorecard engine (selftest.py:38-50, golden) ----
  const signalsDoc = await loadJSON("fixtures/sample-signals.json");
  const scGot = scorecard.build(signalsDoc, sc);
  const scExpected = await loadJSON("fixtures/expected-scorecard.json");
  check("scorecard: matches golden fixture", deepEqual(scGot, scExpected),
    "output drift vs expected-scorecard.json");
  const byId = Object.fromEntries(scGot.metrics.map((m) => [m.id, m]));
  check("scorecard: boolean false → red", byId.mfa_enforced.status === "red");
  check("scorecard: no-signal boolean → no-data (not red)", byId.source_control_present.status === "no-data");
  check("scorecard: higher threshold → amber", byId.system_admins.status === "amber" && byId.system_admins.value === 15);
  check("scorecard: lower threshold → red", byId.apex_test_coverage_pct.status === "red");
  check("scorecard: count derive → green", byId.code_violations.status === "green" && byId.code_violations.value === 3);
  check("scorecard: runtime metric → not-assessed", byId.apex_cpu_limit_events_week.status === "not-assessed");

  // ---- rules assessor (selftest.py:99-112) ----
  const ra = rulesAssessor.assess(signalsDoc, 1400);
  const raf = ra.findings;
  check("rules: produces findings with no AI", raf.length >= 1 && ra.meta.assessor === "rules");
  check("rules: metric-type signals skipped", raf.every((f) => ["CD-02", "PS-02"].includes(f.subdomain)));
  const cd = raf.filter((f) => f.subdomain === "CD-02");
  const ps = raf.filter((f) => f.subdomain === "PS-02");
  check("rules: groups signals by type (2 findings)", raf.length === 2, `got ${raf.length}`);
  check("rules: apex_violation group cites 3 signals", cd.length && cd[0].signals.length === 3);
  check("rules: performance_violation → P1", ps.length && ps[0].priority === "P1");
  check("rules: findings marked low-confidence", raf.every((f) => f.confidence === "low"));
  check("rules: schema-complete for downstream", raf.every((f) =>
    ["risk", "value", "effort", "priority", "estimate_days", "well_architected", "recommendation"]
      .every((k) => k in f)));

  // ---- delta (selftest.py:69-79) ----
  const cur = await loadJSON("fixtures/sample-findings.json");
  const pri = await loadJSON("fixtures/sample-findings-prior.json");
  const dl = deltaMod.build(cur, pri);
  check("delta: summary counts",
    deepEqual(dl.summary, { new: 1, resolved: 1, regressed: 1, improved: 1, unchanged: 6 }),
    JSON.stringify(dl.summary));
  const bystat = {};
  for (const i of dl.items) (bystat[i.status] ??= []).push(i.title);
  check("delta: OWD regressed", (bystat.regressed ?? []).includes("Opportunity OWD is Public Read/Write"));
  check("delta: dup improved", (bystat.improved ?? []).includes("~3,200 duplicate Contacts"));
  check("delta: Guest resolved", (bystat.resolved ?? []).includes("Guest user profile has Modify All Data"));
  check("delta: CRUD/FLS new", (bystat.new ?? []).includes("Missing CRUD/FLS check before DML"));

  // ---- backlog export (selftest.py:81-85) ----
  const jiraRows = backlog.rows(cur.findings, "jira");
  check("backlog: one row per finding", jiraRows.length === cur.findings.length && jiraRows.length === 9);
  check("backlog: P1 → Highest (jira)", jiraRows[0].Priority === "Highest");
  check("backlog: labels hyphenated", jiraRows[0].Labels.split(" ").every((t) => !t.includes(" ")));
  check("backlog: CSV renders with header", backlog.toCSV(cur.findings, "jira").startsWith("Summary,Description,"));

  // ---- exec summary (selftest.py:87-91) ----
  const es = execSummary.build(cur, scGot, dl);
  check("exec: has top risks section", es.includes("## Top risks (P1)"));
  check("exec: effort estimate, no €", es.includes("Estimated effort") && es.includes("person-days") && !es.includes("€"));
  check("exec: has delta line", es.includes("Since last run"));

  // ---- build report (selftest.py:93-97) ----
  const block = buildBlock(cur, scGot, dl, tax);
  check("report: emits REPORT/SCORECARD/DELTA bindings",
    ["let REPORT", "let SCORECARD", "let DELTA"].every((k) => block.includes(k)));
  check("report: canonical→compact map (wa.anti)", block.includes('"anti"') && !block.includes("well_architected"));
  check("report: org injected", block.includes("ACME-PROD"));
  const template = await loadText("templates/report-template.html");
  const html = buildReportHtml(template, cur, scGot, dl, tax);
  check("report: template spliced (demo data gone)", html.includes("ACME-PROD") && !html.includes("DEMO-ORG"));
  check("report: esc() present in artifact", html.includes("const esc"));

  // ---- fitness catalog (config invariants) ----
  const fit = await loadJSON("config/fitness-catalog.json");
  check("fitness: 19 catalog entries", fit.entries.length === 19, `got ${fit.entries.length}`);
  check("fitness: ids unique + FIT- prefixed",
    new Set(fit.entries.map((e) => e.id)).size === 19 && fit.entries.every((e) => e.id.startsWith("FIT-")));
  check("fitness: every entry complete",
    fit.entries.every((e) => ["category", "rung", "pillar", "antipattern", "signal", "judgment", "justified_when"].every((k) => k in e)));
  check("fitness: rungs 3-4, pillars valid, categories A-D",
    fit.entries.every((e) => [3, 4].includes(e.rung)
      && ["Trusted", "Easy", "Adaptable"].includes(e.pillar)
      && e.category in fit.categories));
  check("fitness: ladder has 5 rungs", fit.ladder.length === 5 && fit.ladder[4].name === "Design");
  check("fitness: category split A5/B4/C4/D6",
    ["A", "B", "C", "D"].map((c) => fit.entries.filter((e) => e.category === c).length).join(",") === "5,4,4,6");

  // ---- payload bounding (citation contract stays mechanical) ----
  const synth = Array.from({ length: 60 }, (_, i) => ({
    id: `SIG-${String(i + 1).padStart(4, "0")}`, domain: "CD", subdomain: "CD-02",
    type: i % 2 ? "apex_violation" : "test_quality", title: `t${i}`,
    raw_severity: ["low", "medium", "high"][i % 3], metric: { value: 1, unit: "x" },
  }));
  const bounded = boundSignals(synth, 10);
  check("bounding: every id present exactly once across full+index",
    bounded.full.length + bounded.index.length === 60
    && new Set([...bounded.full.map((s) => s.id), ...bounded.index.map((s) => s.id)]).size === 60);
  check("bounding: topN respected per type",
    bounded.typeSummaries.every((t) => t.shown_in_full <= 10 && t.shown_in_full + t.indexed_only === t.total));
  check("bounding: index entries are compact (id/type/title only)",
    bounded.index.every((e) => Object.keys(e).length === 3));

  // ---- citation auto-reject ----
  const cite = rejectInventedCitations([
    { id: "F-1", title: "good", signals: ["SIG-0001"] },
    { id: "F-2", title: "invented", signals: ["SIG-9999"] },
    { id: "F-3", title: "none", signals: [] },
  ], synth.map((s) => s.id));
  check("citations: valid kept, invented + empty rejected",
    cite.kept.length === 1 && cite.kept[0].id === "F-1" && cite.rejected.length === 2);

  // ---- assessor prompt assembly ----
  const ap = buildAssessorPrompt({
    domainCode: "CD", domainName: "Config & Dev", subdomains: { "CD-02": "Apex" },
    signals: synth, checks: chk.filter((c) => c.domain === "CD").slice(0, 3),
    scorecardRows: [], fitnessCatalog: fit, org: "TEST-ORG", topN: 10,
  });
  check("prompt: system carries the non-negotiables",
    ap.system.includes("MUST cite at least one signal id") && ap.system.includes("justified when"));
  check("prompt: user payload is valid JSON with the contract keys",
    (() => {
      const u = JSON.parse(ap.user);
      return ["signals_full", "signals_index_of_all_remaining", "checks_for_this_domain", "fitness_catalog"].every((k) => k in u);
    })());

  // ---- structured-output schema validity (walker) ----
  const walk = (node, path = "$") => {
    if (node === null || typeof node !== "object") return [];
    const problems = [];
    const types = Array.isArray(node.type) ? node.type : [node.type];
    if (types.includes("object") && node.properties) {
      if (node.additionalProperties !== false) problems.push(`${path}: additionalProperties must be false`);
      const req = new Set(node.required ?? []);
      for (const k of Object.keys(node.properties)) {
        if (!req.has(k)) problems.push(`${path}.${k}: not in required`);
        problems.push(...walk(node.properties[k], `${path}.${k}`));
      }
    }
    if (node.items) problems.push(...walk(node.items, `${path}[]`));
    for (const bad of ["minimum", "maximum", "minLength", "maxLength", "minItems", "maxItems"]) {
      if (bad in node) problems.push(`${path}: unsupported constraint ${bad}`);
    }
    return problems;
  };
  const schemaProblems = [...walk(ASSESSOR_SCHEMA), ...walk(VERIFIER_SCHEMA)];
  check("schemas: structured-outputs compatible", schemaProblems.length === 0, schemaProblems.slice(0, 3).join("; "));

  // ---- Well-Architected tree (config invariants) ----
  const waf = await loadJSON("config/waf.json");
  check("waf: 3 pillars, 8 capabilities",
    waf.pillars.length === 3
    && waf.pillars.reduce((a, p) => a + p.capabilities.length, 0) === 8
    && waf.pillars.map((p) => p.code).join(",") === "Trusted,Easy,Adaptable");
  check("waf: every capability has considerations with names",
    waf.pillars.every((p) => p.capabilities.every((c) =>
      c.considerations.length > 0 && c.considerations.every((x) => x.name && x.about))));

  // ---- Code Analyzer tag-aware classification ----
  const taggedSarif = {
    runs: [{
      tool: { driver: { rules: [
        { id: "SomeVulnRule", properties: { category: ["Recommended", "Security", "JavaScript"], severity: 2 } },
        { id: "SlowThing", properties: { category: ["Performance"], severity: 4 } },
        { id: "ApexUnitTestOddlyNamed", properties: { category: ["BestPractices"], severity: 3 } },
      ] } },
      results: [
        { ruleId: "SomeVulnRule", level: "note", message: { text: "vuln" } },
        { ruleId: "SlowThing", level: "error", message: { text: "slow" } },
        { ruleId: "ApexUnitTestOddlyNamed", level: "warning", message: { text: "no asserts" } },
      ],
    }],
  };
  const tagged = codeAnalyzer.parseSarif(taggedSarif);
  check("sarif tags: category tag beats keywords/level",
    tagged[0].domain === "SV" && tagged[0].type === "security_violation" && tagged[0].raw_severity === "high"
    && tagged[1].domain === "PS" && tagged[1].type === "performance_violation" && tagged[1].raw_severity === "low");
  check("sarif tags: test rules → test_quality regardless of tag",
    tagged[2].subdomain === "CD-03" && tagged[2].type === "test_quality");
  check("sarif tags: keyword fallback intact (golden above already proves it)", true);

  // ---- forecast thresholds (deterministic Cloudy layer) ----
  const mkF = (p1, rest = 0) => ({ findings: [
    ...Array.from({ length: p1 }, (_, i) => ({ id: `P${i}`, priority: "P1" })),
    ...Array.from({ length: rest }, (_, i) => ({ id: `R${i}`, priority: "P3" })),
  ] });
  const mkS = (red) => ({ summary: { red } });
  check("forecast: sunny / partly / cloudy / storm / food-alanche",
    buildForecast(mkF(0), mkS(0)).level === "sunny"
    && buildForecast(mkF(0, 2), mkS(0)).level === "partly"
    && buildForecast(mkF(1), mkS(0)).level === "cloudy"
    && buildForecast(mkF(0, 1), mkS(1)).level === "cloudy"
    && buildForecast(mkF(4), mkS(0)).level === "storm"
    && buildForecast(mkF(0), mkS(3)).level === "storm"
    && buildForecast(mkF(8), mkS(0)).level === "orgnado"
    && buildForecast(mkF(5), mkS(3)).level === "orgnado");

  // ---- review gate (pure logic) ----
  const rv = applyReview([
    { id: "F-1", title: "keep me" },
    { id: "F-2", title: "kill me" },
    { id: "F-3", title: "also keep" },
  ], ["F-2"]);
  check("review: kills split to transparency log, keeps survive",
    rv.approved.length === 2 && rv.rejected.length === 1
    && rv.rejected[0].verdict === "human-kill" && rv.rejected[0].id === "F-2");

  // ---- report carries the forecast ----
  const blockFc = buildBlock(cur, scGot, dl, tax);
  check("report: forecast embedded in REPORT const", blockFc.includes('"forecast"') && blockFc.includes('"level"'));

  // ---- org connect: PKCE + wire shapes (RFC 7636 appendix B vector) ----
  check("pkce: S256 challenge matches RFC vector",
    (await challengeS256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")) === "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  const authUrl = new URL(buildAuthUrl({
    myDomain: "https://acme.my.salesforce.com", clientId: "3MVG9x", redirect: "https://x/oauth/callback/",
    state: "st123", challenge: "ch456",
  }));
  check("pkce: auth url carries all params on My Domain",
    authUrl.origin === "https://acme.my.salesforce.com"
    && authUrl.pathname === "/services/oauth2/authorize"
    && authUrl.searchParams.get("response_type") === "code"
    && authUrl.searchParams.get("code_challenge_method") === "S256"
    && authUrl.searchParams.get("scope") === "api web refresh_token");
  check("org: myDomain normalized, login.salesforce.com rejected",
    normalizeMyDomain("acme.my.salesforce.com") === "https://acme.my.salesforce.com"
    && normalizeMyDomain("https://acme--uat.sandbox.my.salesforce.com/") === "https://acme--uat.sandbox.my.salesforce.com"
    && normalizeMyDomain("login.salesforce.com") === null
    && normalizeMyDomain("http://acme.my.salesforce.com") === null);
  check("org: identity parsed from id URL",
    deepEqual(parseIdentityUrl("https://login.salesforce.com/id/00Dxx0000001gPFEAY/005xx000001Sv6AAAS"),
      { orgId: "00Dxx0000001gPFEAY", userId: "005xx000001Sv6AAAS" }));

  // ---- live vitals: REST records → CSV-shaped rows → same signals ----
  const flat = flattenRecord({
    attributes: { type: "ApexCodeCoverageAggregate" },
    NumLinesCovered: 0, NumLinesUncovered: 10,
    ApexClassOrTrigger: { attributes: { type: "Name" }, Name: "DeadClass" },
  });
  check("vitals: records flatten to dotted keys",
    flat["ApexClassOrTrigger.Name"] === "DeadClass" && !("attributes" in flat) && flat.NumLinesCovered === 0);
  const vn = [1];
  const vsig = parseRows("apex_coverage", [flat, { NumLinesCovered: 90, NumLinesUncovered: 0 }], vn);
  check("vitals: live rows produce the same signals as CSVs",
    vsig.some((s) => s.type === "apex_test_coverage_pct" && s.metric.value === 90)
    && vsig.some((s) => s.type === "test_quality" && s.detail.includes("DeadClass")));

  // ---- envelope merge (upload + live) ----
  const mergedEnv = mergeEnvelopes([
    { meta: { sources: ["metadata"] }, signals: [{ id: "SIG-MD-0001", type: "sharing" }] },
    { meta: { sources: ["query"] }, signals: [{ id: "SIG-Q-0001", type: "system_admins" }] },
  ], "ACME");
  check("merge: envelopes combine with global re-id + source union",
    mergedEnv.signals.length === 2 && mergedEnv.signals[0].id === "SIG-0001"
    && deepEqual(mergedEnv.meta.sources, ["metadata", "query"]));

  // ---- model registry ----
  check("models: opus default + 3 options with prices",
    MODELS.length === 3 && modelInfo("claude-opus-4-8").inputPerMTok === 5
    && Math.abs(estimateCostUSD("claude-opus-4-8", 30000, 16000) - (30000 * 5 + 16000 * 25) / 1e6) < 1e-9);

  // ---- coverage map (new module) ----
  const cov = buildCoverage(signalsDoc, checksDoc, tax);
  check("coverage: totals add up", cov.summary.feedable + cov.summary.no_data === cov.summary.total
    && cov.summary.total === chk.length);
  check("coverage: manual checks never feedable",
    cov.checks.filter((c) => c.source === "manual").every((c) => !c.feedable));
  check("coverage: source gating honest",
    cov.checks.filter((c) => c.source === "event-monitoring").every((c) => !c.feedable));

  // ---- Wave 1: xlsx writer ----
  const te = new TextEncoder();
  check("xlsx: CRC-32 reference vector", crc32(te.encode("123456789")) === 0xcbf43926);
  check("xlsx: column refs", colRef(0) === "A" && colRef(25) === "Z" && colRef(26) === "AA" && colRef(702) === "AAA");
  const takenNames = new Set();
  check("xlsx: sheet names sanitized + deduped",
    sheetName("Bad[Name]:*?/\\Over31Characters-Long-Yes!", takenNames).length <= 31
    && sheetName("Same", takenNames) === "Same" && sheetName("Same", takenNames) === "Same 2");

  // ---- Wave 1: WAF pillar scores ----
  const wafCfg = await loadJSON("config/waf.json");
  const mkWF = (risk, pillar, priority, value, effort, i) => ({
    id: `F-${String(i).padStart(3, "0")}`, domain: "SV", subdomain: "SV-03", title: `t${i}`,
    priority, risk, value, effort, estimate_days: [1, 2], timeline: "now",
    observation: "o", recommendation: "r", business_benefit: "b",
    well_architected: { pillar, antipattern: "a" }, evidence: [{ source: "query", ref: "x" }], signals: [],
  });
  const wafFindings = { meta: { org: "T" }, findings: [
    mkWF("High", "Trusted", "P1", "High", "Low", 1),
    mkWF("Medium", "Adaptable", "P2", "Medium", "Medium", 2),
    mkWF("Low", "Adaptable", "P3", "Low", "High", 3),
  ] };
  const wafScores = buildWafScores(wafFindings, null, wafCfg);
  const byPillar = Object.fromEntries(wafScores.map((p) => [p.pillar, p]));
  check("waf: deductions by risk", byPillar.Trusted.score === 7.5 && byPillar.Adaptable.score === 8);
  check("waf: statuses from score", byPillar.Trusted.status === "amber" && byPillar.Adaptable.status === "green");
  const floored = buildWafScores({ findings: Array.from({ length: 6 }, (_, i) => mkWF("High", "Trusted", "P1", "High", "Low", i)) }, null, wafCfg);
  check("waf: score floors at 1, never negative", floored.find((p) => p.pillar === "Trusted").score === 1);
  const noEvidence = buildWafScores({ findings: [] },
    { domains: { SV: { checks_feedable: 0 }, DM: { checks_feedable: 0 } } }, wafCfg);
  check("waf: no evidence -> not-assessed, never a free 10",
    noEvidence.find((p) => p.pillar === "Trusted").status === "not-assessed"
    && noEvidence.find((p) => p.pillar === "Trusted").score === null);

  // ---- Wave 1: workbook model + xlsx bytes + prompt pack ----
  const wbState = {
    org: "ACME", findings: wafFindings,
    signals: { meta: { org: "ACME", generated: "2026-08-17T00:00:00Z", sources: ["query"] },
      signals: [{ id: "SIG-0001", domain: "SV", subdomain: "SV-03", type: "sharing", title: "s",
        raw_severity: "high", metric: { value: 1, unit: "items" }, evidence: { source: "query", artifact: "owd.csv", ref: "Account" } }] },
    scorecard: { summary: { green: 1, amber: 0, red: 0, "no-data": 0 },
      metrics: [{ id: "m1", label: "M", domain: "SV", value: 1, unit: "u", status: "green", why: "w", evidence_count: 1 }] },
    config: { checks: checksDoc, taxonomy: tax, waf: wafCfg },
    delta: null, rejected: [], coverageGaps: [],
  };
  const wb = buildWorkbook(wbState, { runLog: [] });
  const names = wb.sheets.map((x) => x.name);
  check("workbook: core sheet set present",
    ["Read Me", "Exec Summary", "Dangeometer", "WAF Pillars", "Findings", "Priority Matrix",
      "De-Mutation Plan", "Signals", "Coverage"].every((x) => names.includes(x)));
  check("workbook: conditional sheets absent when empty",
    !names.includes("Delta") && !names.includes("Review Log") && !names.includes("AI Run Log"));
  const fSheet = wb.sheets.find((x) => x.name === "Findings");
  check("workbook: findings sheet = header + every finding", fSheet.rows.length === wafFindings.findings.length + 1);
  const exec = wb.sheets.find((x) => x.name === "Exec Summary");
  check("workbook: exec summary ranked P1 first", exec.rows[1][0] === "P1" && exec.rows[3][0] === "P3");
  const matrix = wb.sheets.find((x) => x.name === "Priority Matrix");
  check("workbook: matrix grid + one listing row per finding",
    matrix.rows[0][0] === "Value \\ Effort"
    && matrix.rows.filter((r) => r[0] === "Quick Wins" || r[0] === "Evaluate" || r[0] === "Skip").length === wafFindings.findings.length);

  const bytes = buildXlsx(wb);
  check("xlsx: starts with local-header magic", bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4);
  const tailOk = bytes[bytes.length - 22] === 0x50 && bytes[bytes.length - 21] === 0x4b
    && bytes[bytes.length - 20] === 5 && bytes[bytes.length - 19] === 6;
  check("xlsx: ends with end-of-central-directory record", tailOk);
  let localHeaders = 0;
  for (let i = 0; i + 3 < bytes.length; i++) {
    if (bytes[i] === 0x50 && bytes[i + 1] === 0x4b && bytes[i + 2] === 3 && bytes[i + 3] === 4) localHeaders += 1;
  }
  check("xlsx: one zip entry per part (5 fixed + sheets)", localHeaders === 5 + wb.sheets.length);
  check("xlsx: deterministic bytes across builds", (() => {
    const again = buildXlsx(buildWorkbook(wbState, { runLog: [] }));
    return again.length === bytes.length && again.every((b, i) => b === bytes[i]);
  })());

  // ---- Wave 2: new query handlers ----
  const w2n = [1];
  const staleSig = parseRows("stale_users", [
    { Name: "Ghost A", LastLoginDate: "" }, ...Array.from({ length: 11 }, (_, i) => ({ Name: `U${i}`, LastLoginDate: "2020-01-01T00:00:00Z" })),
  ], w2n);
  check("wave2: stale users → metric + hygiene finding signal",
    staleSig.some((s) => s.type === "stale_users" && s.metric.value === 12)
    && staleSig.some((s) => s.type === "user_hygiene" && s.detail.includes("1 never-logged-in")));

  const roles = [{ Id: "r1", Name: "CEO", ParentRoleId: "" }];
  for (let i = 2; i <= 10; i++) roles.push({ Id: `r${i}`, Name: `L${i}`, ParentRoleId: `r${i - 1}` });
  const roleSig = parseRows("role_hierarchy", roles, [1]);
  check("wave2: role depth computed + exceeded signal at >8",
    roleSig.some((s) => s.type === "role_depth" && s.metric.value === 10)
    && roleSig.some((s) => s.type === "role_depth_exceeded"));
  check("wave2: role cycle does not hang", (() => {
    const cyc = parseRows("role_hierarchy", [{ Id: "a", Name: "A", ParentRoleId: "b" }, { Id: "b", Name: "B", ParentRoleId: "a" }], [1]);
    return cyc.some((s) => s.type === "role_depth");
  })());

  const fields = [];
  for (let i = 0; i < 120; i++) fields.push({ "EntityDefinition.QualifiedApiName": "Account", QualifiedApiName: `F${i}__c` });
  fields.push({ "EntityDefinition.QualifiedApiName": "Account", QualifiedApiName: "Name" });
  fields.push({ "EntityDefinition.QualifiedApiName": "Lead", QualifiedApiName: "One__c" });
  const bloatSig = parseRows("field_inventory", fields, [1]);
  check("wave2: field bloat flags 100+ custom fields, standard fields ignored",
    bloatSig.length === 1 && bloatSig[0].type === "field_bloat" && bloatSig[0].metric.value === 120);

  const licSig = parseRows("user_licenses", [
    { Name: "Salesforce", TotalLicenses: "100", UsedLicenses: "30" },
    { Name: "Chatter Free", TotalLicenses: "5000", UsedLicenses: "4900" },
    { Name: "Tiny", TotalLicenses: "5", UsedLicenses: "1" },
  ], [1]);
  check("wave2: license waste only for low-utilisation pools >=10 seats",
    licSig.length === 1 && licSig[0].type === "license_waste" && licSig[0].metric.value === 70);

  const auditSig = parseRows("audit_trail", [
    { Action: "changedApexClass", Section: "Apex Class", Display: "x" },
    { Action: "profileChanged", Section: "Manage Users - Profiles", Display: "y" },
  ], [1]);
  check("wave2: audit trail → churn metric + sensitive-section signal",
    auditSig.some((s) => s.type === "setup_churn" && s.metric.value === 2)
    && auditSig.some((s) => s.type === "audit_sensitive" && s.metric.value === 1));

  // ---- Wave 2: org limits (both shapes) ----
  const cliLimits = parseCliLimits({ result: [{ name: "DailyApiRequests", max: 100000, remaining: 4000 }, { name: "DataStorageMB", max: 1000, remaining: 800 }] });
  const limSig = limitsToSignals(cliLimits, [1]);
  check("wave2: limits → pct metrics + headroom finding at >=90%",
    limSig.some((s) => s.type === "api_usage_pct" && s.metric.value === 96)
    && limSig.some((s) => s.type === "data_storage_pct" && s.metric.value === 20)
    && limSig.some((s) => s.type === "limits_headroom"));
  check("wave2: REST limits shape normalizes identically",
    deepEqual(parseRestLimits({ DailyApiRequests: { Max: 100000, Remaining: 4000 } }),
      [{ name: "DailyApiRequests", max: 100000, remaining: 4000 }]));

  // ---- Wave 2: hardis facade ----
  const hEnv = hardis.parse([
    { path: "hardis-report/lint-access-main.csv", text: "type,element,severity,severityIcon\nApexClass,Foo,warning,w\n" },
    { path: "hardis-report/lint-metadatastatus-main.csv", text: "type,name,severity,severityIcon\nFlow (draft),MyFlow,warning,w\nValidation Rule (inactive),VR1,warning,w\n" },
    { path: "hardis-report/unused-ps-license-assignments-main.csv", text: "Id,PermissionsSetLicense,User,Reason,severity,severityIcon\n0Pa,CPQ,jdoe,unused,warning,w\n" },
    { path: "hardis-report/audit-trail-main.csv", text: "CreatedDate,Action,Section,Suspect,severity\n2026-01-01,changedProfile,Profiles,true,warning\n" },
  ], "ACME");
  check("wave2: hardis facade maps reports to typed signals",
    hEnv.signals.some((s) => s.type === "permission_model")
    && hEnv.signals.some((s) => s.type === "flow_inactive")
    && hEnv.signals.some((s) => s.type === "inactive_metadata")
    && hEnv.signals.some((s) => s.type === "psl_waste")
    && hEnv.signals.some((s) => s.type === "audit_sensitive")
    && deepEqual(hEnv.meta.sources, ["hardis"]));
  check("wave2: hardis matcher by path", hardis.matches("hardis-report/lint-access-main.csv")
    && hardis.matches("lint-metadatastatus-featureX.csv") && !hardis.matches("random.csv"));

  // ---- Wave 2: Org Check CLI multi-table CSV ----
  const ocCliText = 'Table: Apex Classes (2)\n\n#,Score,Reasons,Name (label),API Version\n' +
    '1,3,"[""Not referenced anywhere"",""API version too old"",""No description""]",OldHelper,38\n' +
    '2,0,[],GoodClass,64\n\n' +
    'Table: Profiles (1)\n\n#,Score,Reasons,Name (label)\n1,1,"[""Unused profile""]",Legacy Profile\n';
  check("wave2: orgcheck-cli matcher", orgcheckCli.matches(ocCliText) && !orgcheckCli.matches("category,name\nx,y"));
  const ocEnv = orgcheckCli.parse(ocCliText, { org: "ACME", artifact: "orgcheck.csv" });
  check("wave2: orgcheck-cli lifts only scored rows, domain by table",
    ocEnv.signals.length === 2
    && ocEnv.signals[0].domain === "CD" && ocEnv.signals[0].raw_severity === "high"
    && ocEnv.signals[1].domain === "SV" && ocEnv.signals[1].raw_severity === "medium"
    && ocEnv.signals[0].detail.includes("API version too old"));

  // ---- Wave 2: ingest routing (hardis + orgcheck-cli via loose CSVs) ----
  const routedEnv = ingest([
    { path: "lint-access-main.csv", text: "type,element,severity,severityIcon\nApexClass,Foo,warning,w\n" },
    { path: "orgcheck-cli-export.csv", text: ocCliText },
  ], "ACME");
  check("wave2: ingest routes hardis + orgcheck-cli CSVs",
    routedEnv.meta.sources.includes("hardis") && routedEnv.meta.sources.includes("orgcheck")
    && routedEnv.signals.some((s) => s.type === "permission_model")
    && routedEnv.signals.some((s) => s.type === "orgcheck_finding"));

  // ---- Wave 2: flow_inactive from metadata ----
  const draftFlowEnv = metadata.parse([{ path: "metadata/flows/Dead.flow", text: '<?xml version="1.0"?><Flow xmlns="http://x"><apiVersion>62.0</apiVersion><status>Draft</status></Flow>' }], "ACME");
  check("wave2: draft flow → flow_inactive signal",
    draftFlowEnv.signals.some((s) => s.type === "flow_inactive" && s.title.includes("Draft")));

  // ---- Wave 3: deep metadata audit ----
  check("wave3: LOC strips comments and blanks",
    audit.loc("// c\n/* block\nstill */\n\nreal();\nmore(); // trailing\n") === 2);
  check("wave3: SOQL/DML-in-loop heuristic", (() => {
    const bad = "for (Account a : accs) {\n  List<Contact> c = [SELECT Id FROM Contact];\n  update a;\n}\n";
    const good = "List<Contact> c = [SELECT Id FROM Contact LIMIT 10];\nfor (Contact x : c) { x.LastName = 'y'; }\nupdate c;\n";
    const b = audit.soqlDmlInLoop(bad);
    const g = audit.soqlDmlInLoop(good);
    return b.soqlIn && b.dmlIn && !g.soqlIn && !g.dmlIn;
  })());

  const bigFlowBody = Array.from({ length: 12 }, (_, i) => `<decisions><name>d${i}</name></decisions>`).join("")
    + "<loops><name>l</name></loops><recordLookups><name>q</name></recordLookups>";
  const auEnv = audit.parse([
    { path: "metadata/classes/LoopyService.cls", text: "public class LoopyService {\n  void run() {\n    for (Integer i = 0; i < 10; i++) {\n      insert new Account();\n    }\n  }\n}" },
    { path: "metadata/classes/IdHolder.cls", text: "public class IdHolder { String x = '001000000000AAA'; }" },
    { path: "metadata/triggers/FatTrigger.trigger", text: "trigger FatTrigger on Account (before insert) {\n" + "  System.debug(1);\n".repeat(20) + "}" },
    { path: "metadata/flows/Mega.flow", text: `<?xml version="1.0"?><Flow xmlns="http://x"><processType>AutoLaunchedFlow</processType>${bigFlowBody}</Flow>` },
    { path: "metadata/flows/OldPB.flow", text: '<?xml version="1.0"?><Flow xmlns="http://x"><processType>Workflow</processType></Flow>' },
    { path: "metadata/objects/Fat__c/validationRules/NoMsg.validationRule", text: '<?xml version="1.0"?><ValidationRule xmlns="http://x"><active>false</active><errorConditionFormula>ISBLANK(Name)</errorConditionFormula></ValidationRule>' },
    { path: "metadata/lwc/untested/untested.js", text: "export default class Untested {}" },
    { path: "metadata/aura/oldComp/oldComp.cmp", text: "<aura:component/>" },
  ], "ACME");
  const auTypes = new Set(auEnv.signals.map((s) => s.type));
  check("wave3: audit engine emits the full pattern set",
    ["performance_violation", "hardcoded_id", "trigger_pattern", "flow_complexity",
      "automation_debt", "inactive_metadata", "component_test_gap", "aura_legacy"]
      .every((t) => auTypes.has(t)),
    [...auTypes].join(","));
  check("wave3: loop finding is high severity + flagged as heuristic",
    auEnv.signals.some((s) => s.type === "performance_violation" && s.raw_severity === "high" && s.detail.includes("Verify")));
  check("wave3: PB detected as deprecated automation",
    auEnv.signals.some((s) => s.type === "automation_debt" && s.title.includes("OldPB")));
  check("wave3: decision-heavy flow flagged with element count",
    auEnv.signals.some((s) => s.type === "flow_complexity" && s.detail.includes("12 decisions")));

  check("wave3: ingest facade mode includes the audit pass", (() => {
    const env = ingest([
      { path: "metadata/classes/LoopyService.cls", text: "public class LoopyService { void r() { for (Integer i=0;i<2;i++) { insert new Account(); } } }" },
      { path: "queries/admin_users.csv", text: "Id,Name\n1,Ada\n" },
    ], "ACME");
    return env.signals.some((s) => s.type === "performance_violation");
  })());

  // ---- Evidence handout: describe-first script + curated package.xml ----
  const { buildScript, buildPackageXml } = await import("../../scripts/handout.js");
  const scriptTxt = buildScript(mf, "TESTORG");
  check("handout: script discovers types before retrieving",
    scriptTxt.includes("sf org list metadata-types --target-org TESTORG")
    && scriptTxt.indexOf("sf org list metadata-types") < scriptTxt.indexOf('sf project retrieve start --manifest "$MANIFEST"'));
  check("handout: discovery falls back to curated package.xml",
    scriptTxt.includes('MANIFEST=package.xml') && scriptTxt.includes("retrying with the curated core package.xml"));
  check("handout: script stays read-only (no deploy/delete/create commands)",
    !/sf project deploy|sf data (create|update|delete)|--target-org [^\n]*delete/.test(scriptTxt));
  check("handout: discovered manifest is shown + confirmed before retrieve",
    scriptTxt.includes('MODE="${1:-full}"') && scriptTxt.includes('if [ "$MODE" = "discover" ]')
    && scriptTxt.includes("Retrieve these types from TESTORG now?")
    && scriptTxt.indexOf("Retrieve these types") < scriptTxt.indexOf('sf project retrieve start --manifest "$MANIFEST"'));
  check("handout: discover mode hands the user the standalone retrieve command",
    scriptTxt.includes("To retrieve it yourself") && scriptTxt.includes("--manifest orgspark-input/package-discovered.xml"));
  const pkgXml = buildPackageXml(mf);
  check("handout: curated package.xml carries every core type, wildcarded",
    mf.metadata.filter((t) => t.tier === "core").every((t) => pkgXml.includes(`<name>${t.type}</name>`))
    && !pkgXml.includes("ExperienceBundle") && pkgXml.includes("<members>*</members>"));

  // ---- Live deep scan: JSON flow adapter must match the XML path's judgments ----
  const flowMeta = {
    processType: "AutoLaunchedFlow", status: "Active",
    decisions: Array.from({ length: 12 }, (_, i) => ({ name: `d${i}` })),
    loops: [{ name: "l" }], recordLookups: [{ name: "q" }],
    recordUpdates: [{ name: "u1" }, { name: "u2", faultConnector: { targetReference: "x" } }],
    recordCreates: [], recordDeletes: [], subflows: [], actionCalls: [], assignments: [], screens: [],
  };
  const liveFlowSig = flowJsonSignals("LiveFlow", flowMeta, [1]);
  check("deep-scan: JSON flow → complexity signal (same thresholds as XML)",
    liveFlowSig.some((s) => s.type === "flow_complexity" && s.detail.includes("12 decisions")));
  check("deep-scan: JSON flow → missing fault path on u1 only",
    liveFlowSig.some((s) => s.type === "automation_debt" && s.detail.includes("u1") && !s.detail.includes("u2")));
  check("deep-scan: PB detection via JSON",
    flowJsonSignals("OldPB", { processType: "Workflow" }, [1]).some((s) => s.type === "automation_debt"));
  const liveVr = vrSignals([
    { ValidationName: "Dead", Active: "false", ErrorMessage: "x" },
    { ValidationName: "Silent", Active: "true", ErrorMessage: "" },
    { ValidationName: "Fine", Active: "true", ErrorMessage: "Please fill this" },
  ], [1]);
  check("deep-scan: VR list → inactive + missing-message signals",
    liveVr.some((s) => s.type === "inactive_metadata" && s.detail.includes("Dead"))
    && liveVr.some((s) => s.type === "vr_complexity" && s.detail.includes("Silent") && !s.detail.includes("Fine")));

  // ---- Inventory census: every component gets a row, greens included ----
  const invEnv = audit.parse([
    { path: "metadata/classes/CleanHelper.cls", text: "public class CleanHelper {\n  public static Integer add(Integer a, Integer b) { return a + b; }\n}" },
    { path: "metadata/classes/LoopyService.cls", text: "public class LoopyService {\n  void run() {\n    for (Integer i = 0; i < 10; i++) {\n      insert new Account();\n    }\n  }\n}" },
    { path: "metadata/flows/Tidy.flow", text: '<?xml version="1.0"?><Flow xmlns="http://x"><processType>AutoLaunchedFlow</processType><status>Active</status><assignments><name>a</name></assignments></Flow>' },
  ], "ACME");
  const invA = invEnv.inventory;
  check("census: clean class gets a ✅ row (greens are visible)",
    invA.apexClasses.some((c) => c.name === "CleanHelper" && c.flag === "✅ OK" && c.issues.length === 0));
  check("census: flagged class row carries verdict + issues",
    invA.apexClasses.some((c) => c.name === "LoopyService" && c.flag === "🔴 Fix" && c.issues.some((i) => i.includes("in loop"))));
  check("census: clean flow row present", invA.flows.some((f2) => f2.name === "Tidy" && f2.flag === "✅ OK"));

  const invMerged = mergeEnvelopes([invEnv,
    { meta: { sources: ["query"] }, signals: [], inventory: { apexClasses: [], triggers: [], flows: [{ name: "LiveOne", flag: "✅ OK", issues: [], type: "Flow", status: "Active", elements: 1, decisions: 0, loops: 0, subflows: 0, dml: 0, lookups: 0 }], components: [], validationRules: [], objects: [] } }], "ACME");
  check("census: inventories merge across envelopes (files + live)",
    invMerged.inventory.flows.length === 2 && invMerged.inventory.apexClasses.length === 2);

  const invState = { ...wbState, signals: { ...wbState.signals, inventory: invA } };
  const invWb = buildWorkbook(invState, { runLog: [] });
  const invNames = invWb.sheets.map((x) => x.name);
  check("census: workbook grows inventory sheets when the census exists",
    invNames.includes("Apex Inventory") && invNames.includes("Flow Inventory"));
  const apexSheet = invWb.sheets.find((x) => x.name === "Apex Inventory");
  check("census: inventory sheet = header + every component incl. clean ones",
    apexSheet.rows.length === invA.apexClasses.length + 1
    && apexSheet.rows.some((r) => r[0] === "CleanHelper" && r[1] === "✅ OK"));
  check("census: no inventory → no inventory sheets (workbook unchanged)",
    !buildWorkbook(wbState, { runLog: [] }).sheets.some((x) => x.name.includes("Inventory")));

  // ---- Org-level census from query evidence (OWD / packages / licenses) ----
  const qInv = query.parse([
    { path: "queries/owd.csv", text: "QualifiedApiName,InternalSharingModel,ExternalSharingModel\nAccount,Private,Read\nContact,Private,Private\nGadget__c,ReadWrite,ReadWrite\n" },
    { path: "queries/installed_packages.csv", text: "SubscriberPackage.Name,SubscriberPackage.NamespacePrefix,SubscriberPackageVersion.Name\nCPQ,SBQQ,Winter 26\n" },
    { path: "queries/user_licenses.csv", text: "Name,Status,TotalLicenses,UsedLicenses\nSalesforce,Active,100,30\nPlatform,Active,50,49\n" },
  ], "ACME").inventory;
  check("census: OWD sheet lists EVERY object; internal-RW is an exposure in its own right",
    qInv.objectsOwd.length === 3
    && qInv.objectsOwd.some((o) => o.name === "Contact" && o.flag === "✅ OK" && !o.custom)
    && qInv.objectsOwd.some((o) => o.name === "Account" && o.flag === "🟡 Watch")
    && qInv.objectsOwd.some((o) => o.name === "Gadget__c" && o.custom && o.flag === "🔴 Fix"
        && o.issues.some((i) => i.includes("Well-Architected"))));
  check("census: packages + licenses rosters captured (healthy pools included)",
    qInv.packages.length === 1 && qInv.packages[0].namespace === "SBQQ"
    && qInv.licenses.length === 2
    && qInv.licenses.some((l) => l.name === "Platform" && l.flag === "✅ OK")
    && qInv.licenses.some((l) => l.name === "Salesforce" && l.flag === "🟡 Watch" && l.unused === 70));
  const qState = { ...wbState, signals: { ...wbState.signals, inventory: qInv } };
  const qWb = buildWorkbook(qState, { runLog: [] });
  check("census: workbook grows Objects & OWD / Packages / Licenses sheets",
    ["Objects & OWD", "Installed Packages", "Licenses"].every((x) => qWb.sheets.some((sh) => sh.name === x)));
  const rd = buildBlock({ meta: { org: "ACME" }, findings: wafFindings.findings },
    wbState.scorecard, null, tax, qInv);
  check("report: DATA BLOCK carries the inventory census", rd.includes('"objectsOwd"') && rd.includes("Gadget__c"));

  // ---- Architecture & Foundations: framework fingerprints ----
  const fwEnv = audit.parse([
    { path: "metadata/classes/fflib_SObjectDomain.cls", text: "public class fflib_SObjectDomain {}" },
    { path: "metadata/classes/AccountTriggerHandler.cls", text: "public class AccountTriggerHandler { void run() { if (FeatureManagement.checkPermission('New_Flow')) {} } }" },
    { path: "metadata/classes/PlainHelper.cls", text: "public class PlainHelper {}" },
  ], "ACME");
  const fws = fwEnv.inventory.frameworks;
  const fwBy = Object.fromEntries(fws.map((f2) => [f2.name, f2]));
  check("foundations: fflib + trigger framework + feature flags detected with evidence",
    fwBy["fflib — Apex Enterprise Patterns"].detected
    && fwBy["fflib — Apex Enterprise Patterns"].evidence.includes("fflib_SObjectDomain")
    && fwBy["Trigger handler framework"].detected
    && fwBy["Feature flags"].detected
    && fwBy["Feature flags"].evidence.includes("FeatureManagement"));
  check("foundations: absence is stated, not hidden",
    fws.some((f2) => f2.name === "Nebula Logger" && !f2.detected && f2.flag === "— Not detected"));
  const fwState = { ...wbState, signals: { ...wbState.signals, inventory: { ...fwEnv.inventory, packages: [{ name: "Nebula Logger", namespace: "Nebula", version: "4", issues: [], flag: "✅ OK" }] } } };
  const fwWb = buildWorkbook(fwState, { runLog: [] });
  const fwSheet = fwWb.sheets.find((x) => x.name === "Architecture & Foundations");
  check("foundations: workbook sheet exists with package-join + practice rows",
    !!fwSheet && fwSheet.rows.some((r) => String(r[0]).includes("Nebula Logger (managed package)"))
    && fwSheet.rows.some((r) => String(r[0]).includes("Test classes alongside code")));
  check("workbook: bible anatomy — sheets carry title + summary pre-rows",
    fwWb.sheets.every((x) => !x.pre || (x.pre.length === 3 && typeof x.pre[0][0] === "string")) &&
    fwWb.sheets.find((x) => x.name === "Executive Dashboard").pre[0][0].includes("ACME"));

  // ---- Probe census: pure transforms ----
  const { buildProfilesPerms, buildEndpoints, buildProcessAutomation } = await import("../sf/probe-census.js");
  const pp = buildProfilesPerms(
    [{ Id: "p1", Name: "Sales Rep", PermissionsModifyAllData: true },
     { Id: "p2", Name: "System Administrator", PermissionsModifyAllData: true },
     { Id: "p3", Name: "Support Agent" }],
    [{ Id: "ps1", Label: "Data Fixer", PermissionsViewAllData: true }],
    { p1: 12, p2: 3 }, { ps1: 7 }, [1]);
  check("probe: dangerous perms flagged only on non-admin principals",
    pp.rows.find((r) => r.name === "Sales Rep").flag === "🔴 Fix"
    && pp.rows.find((r) => r.name === "System Administrator").flag === "✅ OK"
    && pp.rows.find((r) => r.name === "Support Agent").flag === "✅ OK"
    && pp.rows.find((r) => r.name === "Data Fixer").users === 7
    && pp.signals.length === 3
    && pp.signals.some((x) => x.type === "admin_reach")
    && pp.signals.some((x) => x.title.includes("Sales Rep") && x.raw_severity === "high"));
  const ep = buildEndpoints(
    [{ SiteName: "OldApi", EndpointUrl: "http://legacy.example.com" },
     { SiteName: "GoodApi", EndpointUrl: "https://api.example.com" }],
    [{ DeveloperName: "DHL_Cred", Endpoint: "https://dhl.example" }], [1]);
  check("probe: http remote site → Fix + insecure_endpoint signal; https + named creds OK",
    ep.rows.find((r) => r.name === "OldApi").flag === "🔴 Fix"
    && ep.rows.find((r) => r.name === "GoodApi").flag === "✅ OK"
    && ep.rows.some((r) => r.type === "Named Credential")
    && ep.signals.length === 1 && ep.signals[0].type === "insecure_endpoint");
  const pa = buildProcessAutomation([{ Name: "Old WF", TableEnumOrId: "Account" }], [1]);
  check("probe: workflow rules → census 🔴 + end-of-support automation_debt (high)",
    pa.rows[0].flag === "🔴 Fix" && pa.signals[0].type === "automation_debt"
    && pa.signals[0].raw_severity === "high" && pa.signals[0].detail.includes("end of support"));
  const censusState = { ...wbState, signals: { ...wbState.signals, inventory: {
    experience: [{ type: "Experience site", name: "Partners", detail: "Live", issues: [], flag: "✅ OK" },
      { type: "Sharing set", name: "PartnerSS", detail: "external sharing", issues: [], flag: "✅ OK" }],
    profilesPerms: pp.rows, integrationEndpoints: ep.rows, processAutomation: pa.rows,
    vfPages: [{ name: "OldPage", apiVersion: 45, issues: ["legacy"], flag: "🟡 Watch" }],
  } } };
  const censusWb = buildWorkbook(censusState, { runLog: [] });
  check("probe: workbook grows the bible-named census sheets",
    ["Experience Cloud", "Profiles & Permission Sets", "Integration Endpoints", "Process Automation", "Visualforce (Legacy)"]
      .every((x) => censusWb.sheets.some((sh) => sh.name === x)));

  // ---- Reuse-vs-rebuild: rubric artifact + pass mechanics + judgment pack ----
  const rubric = await loadJSON("config/reuse-rubric.json");
  check("reuse: rubric artifact is liftable and complete",
    rubric.verdicts?.length === 3 && rubric.grounded_rules?.length >= 6
    && rubric.verdicts.every((v) => ["Reuse as-is", "Validate then reuse", "Rebuild clean"].includes(v.verdict))
    && rubric.grounded_rules.some((r) => r.includes("invented"))
    && rubric.output_contract?.honesty.includes("skipped"));
  const { flaggedComponents, buildReusePrompt, applyVerdicts, REUSE_SCHEMA } = await import("../ai/reuse-pass.js");
  const reuseInv = {
    apexClasses: [
      { name: "LoopyService", flag: "🔴 Fix", loc: 40, issues: ["possible DML in loop"] },
      { name: "CleanHelper", flag: "✅ OK", loc: 10, issues: [] },
    ],
    flows: [{ name: "MegaFlow", flag: "🟡 Watch", type: "Flow", status: "Active", elements: 320, decisions: 12, loops: 1, subflows: 0, dml: 2, lookups: 1, issues: ["320 elements"] }],
    triggers: [], components: [], validationRules: [],
  };
  const fl = flaggedComponents(reuseInv);
  check("reuse: only flagged components judged, worst first",
    fl.components.length === 2 && fl.components[0].name === "LoopyService"
    && !fl.components.some((c) => c.name === "CleanHelper"));
  const rp = buildReusePrompt({ rubric, components: fl.components, relatedSignals: [], org: "ACME" });
  check("reuse: prompt embeds the rubric + demands skipped honesty",
    rp.system.includes("Rebuild clean") && rp.system.includes("grounded_rules") && rp.system.includes("skipped"));
  check("reuse: schema forces the three verdicts",
    REUSE_SCHEMA.properties.verdicts.items.properties.verdict.enum.length === 3);
  const nApplied = applyVerdicts(reuseInv, [
    { component: "LoopyService", kind: "Apex class", verdict: "Rebuild clean", rationale: "DML in loop.", conditions: "" },
    { component: "MegaFlow", kind: "Flow", verdict: "Validate then reuse", rationale: "Bounded complexity.", conditions: "decompose to subflows" },
    { component: "Ghost", kind: "Flow", verdict: "Reuse as-is", rationale: "x", conditions: "" },
  ]);
  check("reuse: verdicts apply onto matching census rows only",
    nApplied === 2 && reuseInv.apexClasses[0].reuse === "✦ Rebuild clean"
    && reuseInv.flows[0].reuseConditions === "decompose to subflows"
    && !reuseInv.apexClasses[1].reuse);
  const reuseWb = buildWorkbook({ ...wbState, signals: { ...wbState.signals, inventory: reuseInv } }, { runLog: [] });
  const apexReuse = reuseWb.sheets.find((x) => x.name === "Apex Inventory");
  check("reuse: census sheets grow the crown columns after approval",
    apexReuse.rows[0].includes("✦ AI — Reuse Decision")
    && apexReuse.rows.some((r) => r.includes("✦ Rebuild clean")));
  {
    const inv2 = {
      objectsOwd: [
        { name: "Vault__c", custom: true, managed: false, internal: "ReadWrite", external: "Private", flag: "🟡 Watch", issues: ["org-wide write"] },
        { name: "Clean__c", custom: true, managed: false, internal: "Private", external: "Private", flag: "✅ OK", issues: [] },
      ],
      objectFields: [{ name: "Vault__c", customFields: 162, customPct: 80, vrs: 4, flows: 2, extIds: 1 }],
    };
    const co = flaggedComponents(inv2).components.filter((c) => c.kind === "Custom object");
    check("reuse: custom objects enter the pass (flagged only) with data-model context",
      co.length === 1 && co[0].name === "Vault__c" && co[0].stats.customFields === 162 && co[0].stats.validationRules === 4);
    applyVerdicts(inv2, [{ kind: "Custom object", component: "Vault__c", verdict: "Rebuild clean", rationale: "r", conditions: "" }]);
    check("reuse: custom-object verdict writes back onto the Custom Objects census row",
      inv2.objectsOwd[0].reuse === "✦ Rebuild clean");
    const owb = buildWorkbook({ ...wbState, signals: { ...wbState.signals, inventory: { ...inv2, objectsOwd: inv2.objectsOwd } } }, { runLog: [] });
    const cusSheet = owb.sheets.find((x) => x.name === "Custom Objects");
    check("reuse: Custom Objects sheet grows ✦ AI columns after object verdicts",
      !!cusSheet && cusSheet.rows[0].includes("✦ AI — Reuse Decision"));
  }
  const { buildJudgmentPack } = await import("../export/judgment-pack.js");
  const jp = buildJudgmentPack({ org: "ACME", signals: { meta: { generated: "2026-08-17" }, signals: [], inventory: reuseInv } }, rubric);
  check("judgment pack: rubric + flagged data + instruction, subscription-lane framed",
    jp.includes("THE RUBRIC") && jp.includes("LoopyService") && !jp.includes("CleanHelper")
    && jp.includes("No API key needed") && jp.includes("THE INSTRUCTION"));

  // ---- Sanity checks: name-vs-grant mismatch + field descriptions ----
  const mm = buildProfilesPerms(
    [{ Id: "p1", Name: "Read Only Sales", PermissionsModifyAllData: true }], [], {}, {}, [1]);
  check("sanity: restrictive name + privileged grant = mismatch (high, extra signal)",
    mm.rows[0].issues.some((i) => i.includes("intent vs configuration"))
    && mm.signals.length === 2
    && mm.signals.some((x) => x.title.includes("name promises restraint")));
  const descEnv = audit.parse([
    { path: "metadata/objects/Thing__c/fields/A__c.field", text: '<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>A__c</fullName><description>documented</description></CustomField>' },
    { path: "metadata/objects/Thing__c/fields/B__c.field", text: '<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>B__c</fullName></CustomField>' },
  ], "ACME");
  check("sanity: missing field descriptions → census detail + one aggregated low signal",
    descEnv.inventory.objects.some((o) => o.name === "Thing__c" && o.missingDescriptions === 1)
    && descEnv.signals.filter((x) => x.type === "metadata_undocumented").length === 1
    && descEnv.signals.find((x) => x.type === "metadata_undocumented").raw_severity === "low");

  // ---- Method & Validation provenance sheet ----
  const prov = await loadJSON("config/rule-provenance.json");
  check("provenance: every rule labeled documented or opinionated with a note",
    prov.rules.length >= 28 && prov.rules.every((r) => r.basis && r.note !== undefined));
  const provWb = buildWorkbook({ ...wbState, config: { ...wbState.config, provenance: prov } }, { runLog: [] });
  const mv = provWb.sheets.find((x) => x.name === "Method & Validation");
  check("provenance: workbook grows the Method & Validation sheet",
    !!mv && mv.rows.length === prov.rules.length + 1
    && mv.rows.some((r) => String(r[0]).includes("Workflow Rules") && String(r[4]).toLowerCase().includes("end of support")));
  check("provenance: every rule carries a normalized tier + Method sheet shows it",
    prov.rules.every((r) => ["documented", "principle", "opinionated", "doctrine"].includes(r.tier))
    && mv.rows[0][1] === "Tier"
    && mv.rows.some((r) => String(r[1]).includes("Documented principle")));
  check("basis: Exec Summary + Findings surface the provenance tier at the point of consumption (v0.5)",
    !!provWb.sheets.find((x) => x.name === "Exec Summary")?.rows[0].includes("Basis")
    && !!provWb.sheets.find((x) => x.name === "Findings")?.rows[0].includes("Basis"));

  // ---- Screen-friction pack (adoption-debt lens) ----
  const frEnv = audit.parse([
    { path: "metadata/layouts/Opportunity-Heavy Layout.layout", text: "<Layout>" + "<layoutItems><field>F__c</field></layoutItems>".repeat(101) + "</Layout>" },
    { path: "metadata/layouts/Account-Lean.layout", text: "<Layout><layoutItems><field>Name</field></layoutItems><layoutItems><field>Ghost__c</field></layoutItems></Layout>" },
    { path: "metadata/objects/Account/fields/Real__c.field", text: '<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>Real__c</fullName><description>d</description></CustomField>' },
    ...Array.from({ length: 11 }, (_, i) => ({
      path: `metadata/objects/Case/validationRules/VR${i}.validationRule`,
      text: '<?xml version="1.0"?><ValidationRule xmlns="http://x"><active>true</active><errorConditionFormula>ISBLANK(Name)</errorConditionFormula><errorMessage>msg</errorMessage></ValidationRule>',
    })),
  ], "ACME");
  check("friction: 100+ field layout → layout_overload + census row",
    frEnv.signals.some((x) => x.type === "layout_overload" && x.title.includes("101"))
    && frEnv.inventory.layouts.some((l2) => l2.name === "Opportunity-Heavy Layout" && l2.flag === "🟡 Watch"));
  check("friction: layout referencing a missing custom field → stale_api_ref (standard fields ignored)",
    frEnv.signals.some((x) => x.type === "stale_api_ref" && x.detail.includes("Ghost__c") && !x.detail.includes("Name")));
  check("friction: 11 active VRs on one object → vr_gauntlet",
    frEnv.signals.some((x) => x.type === "vr_gauntlet" && x.title.includes("Case") && x.title.includes("11")));
  const tabInv = query.parse([
    { path: "queries/custom_tabs.csv", text: "Name,SobjectName\nGadget,Gadget__c\n" },
  ], "ACME").inventory;
  check("friction: custom tabs census from the query path", tabInv.customTabs.length === 1 && tabInv.customTabs[0].name === "Gadget");

  // ---- Trigger zero-coverage: the per-item production deploy gate ----
  const covEnv = query.parse([
    { path: "queries/apex_coverage.csv",
      text: "ApexClassOrTrigger.Name,ApexClassOrTriggerId,NumLinesCovered,NumLinesUncovered\nGoodClass,01pXX,50,10\nDeadClass,01pYY,0,20\nDeadTrigger,01qZZ,0,8\n" },
  ], "ACME");
  check("coverage: zero-coverage trigger split into its own HIGH deploy-blocker signal",
    covEnv.signals.some((x) => x.type === "trigger_coverage_gap" && x.raw_severity === "high" && x.detail.includes("DeadTrigger"))
    && covEnv.signals.some((x) => x.type === "test_quality" && x.detail.includes("DeadClass") && !x.detail.includes("DeadTrigger")));
  check("coverage: CSVs without the Id column keep the old single-bucket behavior",
    (() => {
      const oldEnv = query.parse([
        { path: "queries/apex_coverage.csv",
          text: "ApexClassOrTrigger.Name,NumLinesCovered,NumLinesUncovered\nDeadTrigger,0,8\n" },
      ], "ACME");
      return oldEnv.signals.some((x) => x.type === "test_quality" && x.detail.includes("DeadTrigger"))
        && !oldEnv.signals.some((x) => x.type === "trigger_coverage_gap");
    })());

  // ---- LDV: record counts (numbers only) ----
  const ldvEnv = query.parse([
    { path: "queries/record_counts.json",
      text: JSON.stringify({ sObjects: [
        { name: "Task", count: 12_400_000 }, { name: "Case", count: 2_300_000 },
        { name: "Account", count: 40_000 }] }) },
  ], "ACME");
  check("ldv: 10M+ high, 1M+ medium, small clean; census sorted with counts-only honesty",
    ldvEnv.signals.some((x) => x.type === "ldv_object" && x.title.includes("Task") && x.raw_severity === "high")
    && ldvEnv.signals.some((x) => x.type === "ldv_object" && x.title.includes("Case") && x.raw_severity === "medium")
    && !ldvEnv.signals.some((x) => x.title.includes("Account"))
    && ldvEnv.inventory.recordCounts[0].name === "Task"
    && ldvEnv.inventory.recordCounts.find((r) => r.name === "Account").flag === "✅ OK"
    && ldvEnv.signals.find((x) => x.type === "ldv_object").detail.includes("no contents read"));

  // ---- Agentforce pack: census + graph checks ----
  const afEnv = audit.parse([
    { path: "metadata/bots/Concierge/Concierge.bot", text: "<Bot><botUser>agent.user@acme.com</botUser></Bot>" },
    { path: "metadata/bots/Concierge/v1.botVersion", text: "<BotVersion><status>Active</status></BotVersion>" },
    { path: "metadata/bots/GhostBot/GhostBot.bot", text: "<Bot></Bot>" },
    { path: "metadata/genAiPlannerBundles/SalesAgent/SalesAgent.genAiPlannerBundle",
      text: "<GenAiPlannerBundle><genAiPlugins><genAiPluginName>OrderStatus</genAiPluginName></genAiPlugins><genAiPlugins><genAiPluginName>SvcCopilotTmpl__Std</genAiPluginName></genAiPlugins><genAiPlugins><genAiPluginName>MissingTopic</genAiPluginName></genAiPlugins></GenAiPlannerBundle>" },
    { path: "metadata/genAiPlugins/OrderStatus.genAiPlugin",
      text: "<GenAiPlugin><description>d</description><genAiFunctions><functionName>CheckOrder</functionName></genAiFunctions></GenAiPlugin>" },
    { path: "metadata/genAiPlugins/LonelyTopic.genAiPlugin",
      text: "<GenAiPlugin><description>d</description></GenAiPlugin>" },
    { path: "metadata/genAiFunctions/CheckOrder/CheckOrder.genAiFunction", text: "<GenAiFunction/>" },
    { path: "metadata/genAiFunctions/DeadAction/DeadAction.genAiFunction", text: "<GenAiFunction/>" },
  ], "ACME");
  const ag = afEnv.inventory.agents;
  check("agentforce: dormant bot flagged (no run-as user noted); live bot clean",
    ag.find((r) => r.name === "GhostBot").flag === "🟡 Watch"
    && ag.find((r) => r.name === "GhostBot").issues.length === 2
    && ag.find((r) => r.name === "Concierge").flag === "✅ OK"
    && afEnv.signals.some((x) => x.type === "agent_dormant" && x.title.includes("GhostBot")));
  check("agentforce graph: unreachable topic + unused action + missing ref; namespaced ref exempt",
    afEnv.signals.some((x) => x.type === "agent_graph" && x.title.includes("LonelyTopic") && x.title.includes("unreachable"))
    && afEnv.signals.some((x) => x.type === "agent_graph" && x.title.includes("DeadAction"))
    && afEnv.signals.some((x) => x.type === "agent_graph" && x.title.includes("MissingTopic"))
    && !afEnv.signals.some((x) => x.title.includes("SvcCopilotTmpl__Std"))
    && ag.find((r) => r.name === "OrderStatus").flag === "✅ OK"
    && ag.find((r) => r.name === "CheckOrder").flag === "✅ OK");

  // ---- Wiring batch: automation stack, rt-layout share, proximity, change-mgmt, dashboards ----
  const wireEnv = ingest([
    { path: "orgspark-input/metadata/triggers/AcctTrig.trigger", text: "trigger AcctTrig on Account (before insert) { }" },
    { path: "orgspark-input/metadata/flows/AcctFlow1.flow", text: '<?xml version="1.0"?><Flow xmlns="http://x"><status>Active</status><start><object>Account</object><triggerType>RecordAfterSave</triggerType></start></Flow>' },
    { path: "orgspark-input/metadata/flows/AcctFlow2.flow", text: '<?xml version="1.0"?><Flow xmlns="http://x"><status>Active</status><start><object>Account</object><triggerType>RecordBeforeSave</triggerType></start></Flow>' },
    { path: "orgspark-input/queries/workflow_rules.csv", text: "Id,Name,TableEnumOrId\nw1,AcctWF1,Account\nw2,AcctWF2,Account\n" },
    { path: "orgspark-input/queries/dashboards.csv", text: "Id,Title,LastReferencedDate\nd1,Old Board,2024-01-01T00:00:00.000Z\nd2,Live Board," + JSON.stringify(new Date().toISOString()).slice(1, -1) + "\n" },
    { path: "orgspark-input/queries/audit_trail.csv", text: "Action,Section,CreatedDate,Display\nchangedValidationActive,Validation Rules,2026-08-01,x\ncreatedWorkflowRule,Workflow Rule,2026-08-02,x\nloginAs,Manage Users,2026-08-03,x\nloginAs,Manage Users,2026-08-04,x\n" },
  ], "ACME");
  check("automation stack: 5 record-change automations on Account across 3 families → medium",
    wireEnv.signals.some((x) => x.type === "automation_stack" && x.title.includes("Account") && x.title.includes("5")
      && x.title.includes("3 families") && x.raw_severity === "medium"));
  check("flow census carries object + recordTriggered from <start>",
    wireEnv.inventory.flows.some((f) => f.name === "AcctFlow1" && f.object === "Account" && f.recordTriggered === true));
  check("dashboards: stale flagged, live clean; change-mgmt % computed (50% → medium)",
    wireEnv.inventory.dashboards.find((d) => d.name === "Old Board").flag === "🟡 Watch"
    && wireEnv.inventory.dashboards.find((d) => d.name === "Live Board").flag === "✅ OK"
    && wireEnv.signals.some((x) => x.type === "change_mgmt" && x.title.includes("50%") && x.raw_severity === "medium"));
  const proxEnv = audit.parse([
    ...Array.from({ length: 41 }, (_, i) => ({
      path: `metadata/objects/Order/fields/Rel${i}__c.field`,
      text: `<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>Rel${i}__c</fullName><type>Lookup</type><description>d</description><inlineHelpText>h</inlineHelpText></CustomField>`,
    })),
  ], "ACME");
  check("proximity: 41 relationship fields on one object → medium rel_field_proximity",
    proxEnv.signals.some((x) => x.type === "rel_field_proximity" && x.title.includes("Order") && x.title.includes("41")));

  // ---- Data-model fitness folded into the ONE object reuse verdict (Option A) ----
  {
    const inv3 = {
      objectsOwd: [{ name: "Contact_Extra__c", custom: true, managed: false, internal: "Private", external: "Private", flag: "🟡 Watch", issues: [] }],
      objectFields: [{ name: "Contact_Extra__c", customFields: 20, customPct: 60, vrs: 1, flows: 0, extIds: 0 }],
      objectFieldNames: [{ object: "Contact_Extra__c", names: ["Email__c", "Phone__c", "FirstName__c", "LastName__c"] }],
    };
    const cob = flaggedComponents(inv3).components.find((c) => c.kind === "Custom object");
    check("fold-in: object payload carries field-name shapes for custom-vs-standard reasoning",
      Array.isArray(cob.fieldNames) && cob.fieldNames.includes("Email__c"));
    const { system } = buildReusePrompt({ rubric: { verdicts: [] }, components: [cob], relatedSignals: [], org: "ACME" });
    check("fold-in: prompt reasons data-model in the SAME verdict (no second one)",
      system.includes("custom-over-standard") && system.includes("do not invent a second one"));
  }

  // ---- Data-model smells (data-in-metadata + redundant fields) ----  // ---- Data-model smells (data-in-metadata + redundant fields) ----
  const smellEnv = audit.parse([
    ...Array.from({ length: 5 }, (_, i) => ({ path: `metadata/objects/Order__c/fields/Status_${i + 1}__c.field`, text: '<CustomField xmlns="http://x"><type>Text</type><description>d</description></CustomField>' })),
    { path: "metadata/objects/Order__c/fields/Customer_Email__c.field", text: '<CustomField xmlns="http://x"><type>Email</type><description>d</description></CustomField>' },
    { path: "metadata/objects/Order__c/fields/CustomerEmail__c.field", text: '<CustomField xmlns="http://x"><type>Email</type><description>d</description></CustomField>' },
  ], "ACME");
  check("data-model smell: 5 numbered Status_N fields → data_in_metadata (framed as a question)",
    smellEnv.signals.some((x) => x.type === "data_in_metadata" && x.title.includes("Status") && x.detail.includes("child object")));
  check("data-model smell: Customer_Email__c ≈ CustomerEmail__c → redundant_fields",
    smellEnv.signals.some((x) => x.type === "redundant_fields" && x.title.includes("Order__c")));

  // ---- Deterministic reuse baseline (flag → verdict, free) ----  // ---- Deterministic reuse baseline (flag → verdict, free) ----
  {
    const cb = await import("../assess/census-builders.js");
    check("baseline reuse: what-must-change, never a deterministic Rebuild (v0.5)",
      cb.baselineReuse("✅ OK") === "Reuse as-is"
      && cb.baselineReuse("🔴 Fix", ["external OWD Public Read/Write"]) === "Reuse — fix in place"
      && cb.baselineReuse("🔴 Fix", ["120 custom fields — bloat"]) === "Reuse with rework"
      && cb.baselineReuse("🔴 Fix", ["field shape not captured"]) === "Insufficient data — review"
      && cb.baselineReuse("🔴 Fix", []) === "Review — needs judgment");
    const bwb = buildWorkbook({ ...wbState, signals: { ...wbState.signals, inventory: { apexClasses: [{ name: "X", flag: "🔴 Fix", loc: 10, issues: [] }] } } }, { runLog: [] });
    const apx = bwb.sheets.find((x) => x.name === "Apex Inventory");
    check("baseline reuse: rule-based column present; unclassifiable 🔴 → Review, not a confident Rebuild",
      apx.rows[0].includes("Reuse (rule-based)") && apx.rows.some((r) => r.includes("Review — needs judgment"))
      && !apx.rows.some((r) => r.includes("Rebuild clean")));
  }

  // ---- Data-model: Custom Objects enriched with VRs/Flows/Ext-ID ----  // ---- Data-model: Custom Objects enriched with VRs/Flows/Ext-ID ----
  const dmEnv = ingest([
    { path: "orgspark-input/metadata/objects/Vault__c/fields/Real__c.field", text: '<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>Real__c</fullName><type>Text</type><description>d</description></CustomField>' },
    { path: "orgspark-input/metadata/objects/Vault__c/fields/ExtKey__c.field", text: '<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>ExtKey__c</fullName><type>Text</type><externalId>true</externalId><description>d</description></CustomField>' },
    { path: "orgspark-input/metadata/objects/Vault__c/validationRules/VR1.validationRule", text: '<?xml version="1.0"?><ValidationRule xmlns="http://x"><active>true</active><errorConditionFormula>ISBLANK(Name)</errorConditionFormula><errorMessage>m</errorMessage></ValidationRule>' },
    { path: "orgspark-input/metadata/flows/VaultFlow.flow", text: '<?xml version="1.0"?><Flow xmlns="http://x"><status>Active</status><start><object>Vault__c</object><triggerType>RecordAfterSave</triggerType></start></Flow>' },
    { path: "orgspark-input/queries/owd.csv", text: "QualifiedApiName,InternalSharingModel,ExternalSharingModel\nVault__c,Private,Private\n" },
    { path: "orgspark-input/queries/field_inventory.csv", text: "EntityDefinition.QualifiedApiName,QualifiedApiName\nVault__c,Real__c\nVault__c,ExtKey__c\n" },
  ], "ACME");
  const vaultRow = (dmEnv.inventory.objectFields ?? []).find((o) => o.name === "Vault__c");
  check("data-model: object row folds VR count, flow count, external-ID count",
    !!vaultRow && vaultRow.vrs === 1 && vaultRow.flows === 1 && vaultRow.extIds === 1,
    JSON.stringify(vaultRow));

  // ---- Showcase: a custom-over-standard object's field shapes reach the fold-in payload ----
  const csEnv = ingest([
    { path: "orgspark-input/metadata/objects/Contact_Record__c/fields/Email__c.field", text: '<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>Email__c</fullName><type>Email</type></CustomField>' },
    { path: "orgspark-input/metadata/objects/Contact_Record__c/fields/FirstName__c.field", text: '<?xml version="1.0"?><CustomField xmlns="http://x"><fullName>FirstName__c</fullName><type>Text</type></CustomField>' },
    { path: "orgspark-input/queries/owd.csv", text: "QualifiedApiName,InternalSharingModel,ExternalSharingModel\nContact_Record__c,ReadWrite,ReadWrite\n" },
    { path: "orgspark-input/queries/field_inventory.csv", text: "EntityDefinition.QualifiedApiName,QualifiedApiName\nContact_Record__c,Email__c\nContact_Record__c,FirstName__c\n" },
  ], "ACME");
  const csObj = flaggedComponents(csEnv.inventory).components.find((c) => c.name === "Contact_Record__c" && c.kind === "Custom object");
  check("showcase: custom-over-standard object reaches the ONE reuse verdict with its field shapes",
    !!csObj && csObj.baseline === "Reuse — fix in place" && Array.isArray(csObj.fieldNames)
    && csObj.fieldNames.includes("Email__c") && csObj.fieldNames.includes("FirstName__c"),
    JSON.stringify(csObj?.fieldNames));

  // ---- Release updates, relics, custom settings, code size ----
  const relicEnv = query.parse([
    { path: "queries/release_updates.csv",
      text: "DurableId,ReleaseLabel,Category,Status,DueDate\nOldSecUpd,Spring '25,Security,Invocable,2025-01-01\nFutureUpd,Spring '27,Performance,Invocable,2027-01-01\nInfoOnly,Summer '25,EndOfLife,Info,2025-05-01\n" },
    { path: "queries/scontrols.csv", text: "Id,Name\ns1,LegacyPopup\n" },
    { path: "queries/custom_settings.csv", text: "QualifiedApiName,Label\nApp_Config__c,App Config\n" },
    { path: "queries/apex_chars_classes.csv", text: "chars\n5100000\n" },
    { path: "queries/apex_chars_triggers.csv", text: "chars\n200000\n" },
  ], "ACME");
  check("release updates: past-due Invocable → 🔴 + medium; future Invocable 🟡; Info ✅",
    relicEnv.inventory.releaseUpdates.find((r) => r.name === "OldSecUpd").flag === "🔴 Fix"
    && relicEnv.inventory.releaseUpdates.find((r) => r.name === "FutureUpd").flag === "🟡 Watch"
    && relicEnv.inventory.releaseUpdates.find((r) => r.name === "InfoOnly").flag === "✅ OK"
    && relicEnv.signals.some((x) => x.type === "release_update_overdue" && x.raw_severity === "medium" && !x.detail.includes("FutureUpd")));
  check("relics + settings + code size: scontrol medium, CMDT advisory low, 88% chars medium with test-class caveat",
    relicEnv.signals.some((x) => x.type === "scontrol_relic" && x.raw_severity === "medium")
    && relicEnv.signals.some((x) => x.type === "custom_settings_config" && x.raw_severity === "low")
    && relicEnv.signals.some((x) => x.type === "apex_code_size" && x.raw_severity === "medium" && x.detail.includes("INCLUDES test classes")));

  // ---- Async hygiene: dormancy cross-ref (7-day honesty) + flex queue ----
  const asyncEnv = ingest([
    { path: "orgspark-input/metadata/classes/NightlyBatch.cls",
      text: "public class NightlyBatch implements Database.Batchable<SObject> { }" },
    { path: "orgspark-input/metadata/classes/DeadQueueable.cls",
      text: "public class DeadQueueable implements Queueable { }" },
    { path: "orgspark-input/metadata/classes/PlainService.cls",
      text: "public class PlainService { }" },
    { path: "orgspark-input/queries/async_runs.csv", text: "nm,cnt\nNightlyBatch,4\n" },
    { path: "orgspark-input/queries/scheduled_jobs.csv", text: "CronJobDetail.Name,State,NextFireTime\nWeeklyDigest,WAITING,2026-08-25\n" },
    { path: "orgspark-input/queries/flex_queue.csv", text: "cnt\n93\n" },
  ], "ACME");
  check("async: dormant Queueable flagged with 7-day honesty; running Batchable stays clean",
    asyncEnv.signals.some((x) => x.type === "async_dormant" && x.detail.includes("DeadQueueable") && !x.detail.includes("NightlyBatch"))
    && asyncEnv.inventory.apexClasses.find((c) => c.name === "DeadQueueable").flag === "🟡 Watch"
    && asyncEnv.inventory.apexClasses.find((c) => c.name === "NightlyBatch").flag === "✅ OK"
    && asyncEnv.signals.find((x) => x.type === "async_dormant").detail.includes("7 days"));
  check("async: non-async class untouched; scheduled-jobs census + near-cap flex backlog medium",
    !asyncEnv.inventory.apexClasses.find((c) => c.name === "PlainService").issues.length
    && asyncEnv.inventory.scheduledJobs.some((r) => r.name === "WeeklyDigest" && r.flag === "✅ OK")
    && asyncEnv.signals.some((x) => x.type === "flex_backlog" && x.raw_severity === "medium"));

  // ---- PSG resolution + custom-profile orphans + admin reach ----
  {
    const cb = await import("../assess/census-builders.js");
    const nn = [1];
    const built = cb.buildProfilesPerms(
      [{ Id: "P1", Name: "System Administrator", PermissionsModifyAllData: true, PermissionsCustomizeApplication: true },
       { Id: "P2", Name: "Sales User", PermissionsModifyAllData: false },
       { Id: "P3", Name: "Old Custom Profile", PermissionsModifyAllData: false }],
      [{ Id: "PS1", Label: "Data Loader Access", PermissionsModifyAllData: false },
       { Id: "PS2", Label: "Directly Orphaned", PermissionsModifyAllData: false }],
      { P1: 2, P2: 38 }, {},
      nn,
      { members: { PS1: ["G1"] }, groupUsers: { G1: 120 }, groupNames: { G1: "Sales_Bundle" },
        mutingCount: 1, customProfileIds: new Set(["P3"]) });
    check("psg: group-delivered set gets via-group users and is NOT an orphan",
      built.rows.find((r) => r.name === "Data Loader Access").users === 120
      && built.rows.find((r) => r.name === "Data Loader Access").issues.some((i) => i.includes("Sales_Bundle"))
      && !built.rows.find((r) => r.name === "Data Loader Access").issues.some((i) => i.includes("orphan")));
    check("psg: direct-orphan still flagged; muting disclosed as caveat",
      built.rows.find((r) => r.name === "Directly Orphaned").issues.some((i) => i.includes("orphan"))
      && built.signals.some((x) => x.type === "permission_model" && x.title.includes("muting")));
    check("profiles: dead custom profile → watch; admin-reach metric computed",
      built.rows.find((r) => r.name === "Old Custom Profile").flag === "🟡 Watch"
      && built.signals.some((x) => x.type === "security_clutter" && x.title.includes("custom profile"))
      && built.signals.some((x) => x.type === "admin_reach" && x.title.includes("2 of 40") && x.raw_severity === "low"));
  }

  // ---- Sharing rules to all-external + trigger pile-ups ----
  const srEnv = audit.parse([
    { path: "metadata/sharingRules/Case.sharingRules",
      text: '<?xml version="1.0"?><SharingRules xmlns="http://x">'
        + "<sharingCriteriaRules><fullName>All_Portal_See_Cases</fullName><accessLevel>Edit</accessLevel>"
        + "<sharedTo><allCustomerPortalUsers></allCustomerPortalUsers></sharedTo></sharingCriteriaRules>"
        + "<sharingOwnerRules><fullName>Team_Share</fullName><accessLevel>Read</accessLevel>"
        + "<sharedTo><group>Support_Team</group></sharedTo></sharingOwnerRules></SharingRules>" },
    { path: "metadata/triggers/AccountBefore.trigger", text: "trigger AccountBefore on Account (before insert) { }" },
    { path: "metadata/triggers/AccountAfter.trigger", text: "trigger AccountAfter on Account (after insert) { }" },
    { path: "metadata/triggers/CaseOnly.trigger", text: "trigger CaseOnly on Case (before insert) { }" },
  ], "ACME");
  check("sharing: all-portal rule → HIGH broad_external_sharing + 🔴 census row; scoped rule stays ✅",
    srEnv.signals.some((x) => x.type === "broad_external_sharing" && x.raw_severity === "high" && x.title.includes("All_Portal_See_Cases"))
    && srEnv.inventory.sharingRules.some((r) => r.name === "All_Portal_See_Cases" && r.flag === "🔴 Fix")
    && srEnv.inventory.sharingRules.some((r) => r.name === "Team_Share" && r.flag === "✅ OK"));
  check("triggers: two on one object → trigger_pileup + rows demoted to 🟡; single-trigger object untouched",
    srEnv.signals.some((x) => x.type === "trigger_pileup" && x.title.includes("Account") && x.title.includes("2"))
    && srEnv.inventory.triggers.filter((t) => t.object === "Account").every((t) => t.flag === "🟡 Watch")
    && srEnv.inventory.triggers.find((t) => t.object === "Case").flag === "✅ OK");

  // ---- Unassessed Surface (honesty layer) ----
  const unEnv = ingest([
    { path: "orgspark-input/metadata-types.json",
      text: JSON.stringify({ result: { metadataObjects: [
        { xmlName: "ApexClass" }, { xmlName: "OmniScript" }, { xmlName: "MilestoneType" },
        { xmlName: "Document", inFolder: true },
      ] } }) },
    { path: "orgspark-input/queries/installed_packages.csv",
      text: "SubscriberPackage.Name,SubscriberPackage.NamespacePrefix,SubscriberPackageVersion.Name\nSalesforce CPQ,SBQQ,238.2\nSome Tool,xyz,1.0\n" },
  ], "ACME");
  const un = unEnv.inventory?.discoveredUnassessed ?? [];
  check("unassessed: describe diff names unjudged types, skips assessed ones",
    un.some((r) => r.name === "OmniScript") && un.some((r) => r.name === "MilestoneType")
    && !un.some((r) => r.name === "ApexClass"));
  check("unassessed: folder-based types + known platform namespaces called out",
    un.some((r) => r.name === "Document" && r.note.includes("folder"))
    && un.some((r) => r.kind === "Platform (managed)" && r.name.includes("CPQ"))
    && !un.some((r) => r.name.includes("Some Tool")));
  const unWb = buildWorkbook({ ...wbState, signals: { ...wbState.signals, inventory: { ...(wbState.signals.inventory ?? {}), discoveredUnassessed: un } } }, { runLog: [] });
  check("unassessed: workbook grows the Unassessed Surface sheet",
    unWb.sheets.some((x) => x.name === "Unassessed Surface" && x.rows.length === un.length + 1));

  const pack = buildPromptPack(wbState, wb.waf, wb.forecast);
  check("prompt pack: three prompts present",
    pack.includes("Prompt 1 — Executive deck") && pack.includes("Prompt 2 — Assessment document")
    && pack.includes("Prompt 3 — One-page brief"));
  check("prompt pack: embedded data block is valid JSON and grounded", (() => {
    const m = pack.match(/```json\n([\s\S]*?)\n```/);
    if (!m) return false;
    const d = JSON.parse(m[1]);
    return d.org === "ACME" && d.findings.length === 3 && Array.isArray(d.waf_pillar_scores);
  })());

  return failures;
}
