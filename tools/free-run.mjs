#!/usr/bin/env node
// Dev-only: the complete FREE pipeline end-to-end in node — ingest a real
// orgscope-input/ folder → rules assessor → scorecard → delta(optional) →
// self-contained report.html. Mirrors exactly what the browser does.
//
//   node tools/free-run.mjs <inputDir> <org> <outDir> [priorFindings.json]

import { readFile, readdir, writeFile, mkdir } from "node:fs/promises";
import { join, relative, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const [inputDir, org = "MY-ORG", outDir = ".", priorPath] = process.argv.slice(2);

const { ingest } = await import(join(repo, "js/ingest/signals.js"));
const { assess } = await import(join(repo, "js/assess/rules-assessor.js"));
const scorecardMod = await import(join(repo, "js/assess/scorecard.js"));
const deltaMod = await import(join(repo, "js/assess/delta.js"));
const { buildReportHtml } = await import(join(repo, "js/assess/build-report.js"));
const { build: buildExec } = await import(join(repo, "js/assess/exec-summary.js"));
const { toCSV } = await import(join(repo, "js/assess/backlog.js"));

async function walkDir(dir, base) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkDir(p, base)));
    else out.push({ path: relative(base, p).replaceAll("\\", "/"), text: await readFile(p, "utf-8") });
  }
  return out;
}

const loadCfg = async (n) => JSON.parse(await readFile(join(repo, "config", `${n}.json`), "utf-8"));

const files = await walkDir(inputDir, inputDir);
const signals = ingest(files, org);
console.log(`signals: ${signals.signals.length} from ${signals.meta.sources.join(", ")}`);

const findings = assess(signals);
const p1 = findings.findings.filter((f) => f.priority === "P1").length;
console.log(`findings: ${findings.findings.length} (${p1} P1) — rules floor, no AI`);

const scorecard = scorecardMod.build(signals, await loadCfg("scorecard"));
const s = scorecard.summary;
console.log(`Dangeometer: 🟢${s.green} 🟡${s.amber} 🔴${s.red} ⚪${s["no-data"]} ▫️${s["not-assessed"]}`);

const delta = priorPath
  ? deltaMod.build(findings, JSON.parse(await readFile(priorPath, "utf-8")))
  : null;

const template = await readFile(join(repo, "templates/report-template.html"), "utf-8");
const html = buildReportHtml(template, findings, scorecard, delta, await loadCfg("taxonomy"));

await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, `${org}-orgspark-report.html`), html);
await writeFile(join(outDir, "findings.json"), JSON.stringify(findings, null, 2));
await writeFile(join(outDir, "signals.json"), JSON.stringify(signals, null, 2));
await writeFile(join(outDir, "de-mutation-plan-jira.csv"), toCSV(findings.findings, "jira"));
await writeFile(join(outDir, "EXEC-SUMMARY.md"), buildExec(findings, scorecard, delta));
console.log(`artifacts → ${outDir}`);

if (html.includes("DEMO-ORG")) { console.error("FAIL: demo data leaked into report"); process.exit(1); }
if (!html.includes(JSON.stringify(org).slice(1, -1))) { console.error("FAIL: org missing from report"); process.exit(1); }
console.log("free-run OK");
