#!/usr/bin/env node
// Node runner for the shared selftests — same tests the browser selftest.html
// runs, so the suite is scriptable in dev/CI. Usage: node tools/node-selftest.mjs
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const { runTests } = await import(join(repo, "js/selftest/tests.js"));

const env = {
  loadJSON: async (p) => JSON.parse(await readFile(join(repo, p), "utf-8")),
  loadText: async (p) => readFile(join(repo, p), "utf-8"),
  report: (name, ok, detail) =>
    console.log(`  ${ok ? "✓" : "✗"} ${name}${!ok && detail ? ` — ${detail}` : ""}`),
};

const failures = await runTests(env);
console.log();
if (failures) {
  console.log(`FAILED: ${failures} test(s)`);
  process.exit(1);
}
console.log("All orgspark self-tests passed.");
