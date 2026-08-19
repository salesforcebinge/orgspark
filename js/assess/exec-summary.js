// orgspark — auto executive summary (markdown). Port of orgscope
// assess/exec_summary.py. Deterministic: no AI, no new claims — it only
// summarizes what's already approved.

const RANK = { low: 1, medium: 2, high: 3 };

const band = (findings, key) => findings.reduce((a, f) => a + ((f.estimate_days ?? [0, 0])[key] ?? 0), 0);
const rankOf = (f, dim) => RANK[(f[dim] ?? "").toLowerCase()] ?? 0;
// Python's :g — trims trailing zeros: 12.0 -> "12", 4.5 -> "4.5"
const g = (x) => String(x);

export function build(findingsDoc, scorecard, delta) {
  const F = findingsDoc.findings ?? [];
  const org = findingsDoc.meta?.org ?? "UNKNOWN-ORG";
  const gen = findingsDoc.meta?.generated ?? "";
  const lo = band(F, 0);
  const hi = band(F, 1);
  const p1 = F.filter((f) => f.priority === "P1");
  const wins = F.filter((f) => f.effort === "Low" && f.value !== "Low" && f.priority !== "P1");
  p1.sort((a, b) => (rankOf(b, "risk") - rankOf(a, "risk")) || (rankOf(b, "value") - rankOf(a, "value")));
  wins.sort((a, b) => rankOf(b, "value") - rankOf(a, "value"));

  const L = [`# Executive Summary — ${org}`, "", `*Generated ${gen} · orgscope*`, ""];

  L.push("## At a glance", "");
  if (scorecard) {
    const s = scorecard.summary ?? {};
    L.push(`- **Scorecard:** 🟢 ${s.green ?? 0} healthy · 🟡 ${s.amber ?? 0} watch · `
      + `🔴 ${s.red ?? 0} at-risk · ⚪ ${s["no-data"] ?? 0} no-data · `
      + `▫️ ${s["not-assessed"] ?? 0} not-assessed`);
  }
  L.push(`- **Findings:** ${F.length} total · ${p1.length} P1 (critical)`);
  L.push(`- **Estimated effort:** ${g(lo)}–${g(hi)} person-days`);
  if (delta) {
    const d = delta.summary ?? {};
    L.push(`- **Since last run:** 🆕 ${d.new ?? 0} new · ✅ ${d.resolved ?? 0} resolved · `
      + `🔺 ${d.regressed ?? 0} regressed · 🔻 ${d.improved ?? 0} improved`);
  }
  L.push("");

  if (scorecard) {
    const reds = (scorecard.metrics ?? []).filter((m) => m.status === "red" || m.status === "amber");
    if (reds.length) {
      L.push("## Vital signs needing attention", "");
      for (const m of reds) {
        const icon = m.status === "red" ? "🔴" : "🟡";
        let val = m.value;
        val = val === null || val === undefined ? "—" : val === false ? "No" : val === true ? "Yes" : val;
        const unit = m.unit && typeof m.value !== "boolean" ? ` ${m.unit}` : "";
        L.push(`- ${icon} **${m.label}:** ${val}${unit} — ${m.why ?? ""}`);
      }
      L.push("");
    }
  }

  L.push("## Top risks (P1)", "");
  for (const f of p1.slice(0, 5)) {
    const days = f.estimate_days ?? [];
    const est = days.length ? `${g(days[0])}–${g(days[days.length - 1])}d` : "?";
    L.push(`- **${f.title}** (${f.domain}/${f.subdomain}, ${est}) — ${f.business_benefit ?? ""}`);
  }
  if (!p1.length) L.push("- No P1 findings.");
  L.push("");

  L.push("## Quick wins (low effort, real value)", "");
  for (const f of wins.slice(0, 5)) {
    const days = f.estimate_days ?? [];
    const est = days.length ? `${g(days[0])}–${g(days[days.length - 1])}d` : "?";
    L.push(`- **${f.title}** (${est}) — ${f.recommendation ?? ""}`);
  }
  if (!wins.length) L.push("- None flagged.");
  L.push("", "---", "*orgscope — findings are AI-assisted and human-reviewed; verify before action.*");
  return L.join("\n") + "\n";
}
