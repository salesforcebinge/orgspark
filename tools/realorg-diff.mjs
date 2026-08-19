#!/usr/bin/env node
// Dev-only verification: ingest a real orgscope-input/ folder through the JS
// pipeline and diff the result against the Python pipeline's signals.json.
// Comparison is an order-insensitive multiset on the signal's content key
// (file-iteration order differs between Python glob and this port; ids are
// order-assigned so they differ too — content must not).
//
//   node tools/realorg-diff.mjs [inputDir] [expectedSignals.json]

import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { dirname } from "node:path";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const inputDir = process.argv[2] ?? join(repo, "..", "orgscope", "orgscope-input");
const expectedPath = process.argv[3] ?? join(repo, "..", "orgscope", "signals.json");

const { ingest } = await import(join(repo, "js/ingest/signals.js"));

async function walkDir(dir, base) {
  const out = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...(await walkDir(p, base)));
    else out.push({ path: relative(base, p).replaceAll("\\", "/"), text: await readFile(p, "utf-8") });
  }
  return out;
}

const files = await walkDir(inputDir, inputDir);
console.log(`ingesting ${files.length} files from ${inputDir}`);
const t0 = Date.now();
const got = ingest(files, "scribbles");
console.log(`JS pipeline: ${got.signals.length} signals in ${Date.now() - t0}ms (sources: ${got.meta.sources.join(", ")})`);
for (const w of got.warnings ?? []) console.log(`  ! ${w}`);

const expected = JSON.parse(await readFile(expectedPath, "utf-8"));
console.log(`Python reference: ${expected.signals.length} signals (sources: ${expected.meta.sources.join(", ")})`);

const key = (s) => [s.domain, s.subdomain, s.type, s.title, s.raw_severity,
  s.metric?.value, s.metric?.unit, s.evidence?.source].join("|");
const count = (list) => {
  const m = new Map();
  for (const s of list) m.set(key(s), (m.get(key(s)) ?? 0) + 1);
  return m;
};
const gotM = count(got.signals);
const expM = count(expected.signals);

let missing = 0;
let extra = 0;
for (const [k, c] of expM) {
  const g = gotM.get(k) ?? 0;
  if (g < c) { missing += c - g; if (missing < 15) console.log(`  MISSING x${c - g}: ${k.slice(0, 140)}`); }
}
for (const [k, c] of gotM) {
  const e = expM.get(k) ?? 0;
  if (c > e) { extra += c - e; if (extra < 15) console.log(`  EXTRA   x${c - e}: ${k.slice(0, 140)}`); }
}
console.log(`\nsources match: ${JSON.stringify(got.meta.sources) === JSON.stringify(expected.meta.sources)}`);
console.log(missing || extra
  ? `MISMATCH — missing ${missing}, extra ${extra}`
  : `MATCH — all ${expected.signals.length} signals identical (order-insensitive)`);
process.exit(missing || extra ? 1 : 0);
