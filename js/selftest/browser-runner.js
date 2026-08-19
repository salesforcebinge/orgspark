// Browser runner for the shared selftest suite (external file — the page CSP
// forbids inline scripts by design). fetch() resolves against the page URL
// (selftest.html at the site root), so paths are root-relative.
import { runTests } from "./tests.js";

const results = document.getElementById("results");
const summary = document.getElementById("summary");
const env = {
  loadJSON: (p) => fetch(p).then((r) => r.json()),
  loadText: (p) => fetch(p).then((r) => r.text()),
  report: (name, ok, detail) => {
    const div = document.createElement("div");
    div.className = ok ? "ok" : "fail";
    div.textContent = `${ok ? "✓" : "✗"} ${name}`;
    results.appendChild(div);
    if (!ok && detail) {
      const d = document.createElement("div");
      d.className = "detail";
      d.textContent = detail;
      results.appendChild(d);
    }
  },
};

try {
  const failures = await runTests(env);
  summary.textContent = failures ? `FAILED: ${failures} test(s)` : "All self-tests passed.";
  summary.className = failures ? "fail" : "ok";
} catch (e) {
  summary.textContent = `Suite crashed: ${e.message}`;
  summary.className = "fail";
}
