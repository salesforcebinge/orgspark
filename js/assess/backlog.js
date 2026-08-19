// orgspark — backlog export ("the De-Mutation Plan"). Port of orgscope
// assess/export_backlog.py: approved findings -> importable CSV (Jira / Azure
// DevOps / generic) with traceability on every row.

const PRIORITY = {
  jira: { P1: "Highest", P2: "High", P3: "Medium" },
  ado: { P1: "1", P2: "2", P3: "3" },
  generic: { P1: "P1", P2: "P2", P3: "P3" },
};

export const HEADERS = {
  jira: ["Summary", "Description", "Issue Type", "Priority", "Labels", "Components", "Original Estimate"],
  ado: ["Work Item Type", "Title", "Description", "Priority", "Tags", "Original Estimate"],
  generic: ["orgscope Id", "Title", "Domain", "Subdomain", "Priority", "Risk", "Value", "Effort",
    "Est Days", "Recommendation", "Business Benefit", "Signals", "Description"],
};

const label = (s) => (s ?? "").split(/\s+/).filter(Boolean).join("-");

function mid(days) {
  if (!days || !days.length) return 0;
  const avg = days.reduce((a, b) => a + b, 0) / days.length;
  return Math.round(avg * 10) / 10;
}

// Python str(round(x,1)) keeps one decimal: 2.0 -> "2.0"
const midStr = (days) => mid(days).toFixed(1);

function description(f) {
  const days = f.estimate_days ?? [];
  const ev = (f.evidence ?? []).map((e) => `${e.source}: ${e.ref}`).join("; ");
  const wa = f.well_architected ?? {};
  return [
    f.observation ?? "",
    "",
    `Recommendation: ${f.recommendation ?? ""}`,
    `Business benefit: ${f.business_benefit ?? ""}`,
    "",
    `Risk/Value/Effort: ${f.risk}/${f.value}/${f.effort} · Priority ${f.priority} · timeline ${f.timeline}`,
    `Well-Architected: ${wa.pillar} — ${wa.antipattern}`,
    `Effort: ${days.length ? days[0] : "?"}–${days.length ? days[days.length - 1] : "?"} person-days`,
    `Evidence: ${ev}`,
    `orgscope: ${f.id} · signals: ${(f.signals ?? []).join(", ")} · confidence: ${f.confidence ?? "n/a"}`,
  ].join("\n");
}

export function rows(findings, fmt) {
  return findings.map((f) => {
    const days = f.estimate_days ?? [];
    const wa = f.well_architected ?? {};
    const labels = [
      "orgscope", f.domain, f.subdomain, wa.pillar, wa.antipattern, `risk-${f.risk}`,
    ].filter(Boolean).map(label).join(" ");
    const desc = description(f);
    const est = days.length ? `${midStr(days)}d` : "";
    const pr = PRIORITY[fmt][f.priority] ?? f.priority;
    if (fmt === "jira") {
      return {
        Summary: f.title, Description: desc, "Issue Type": "Task",
        Priority: pr, Labels: labels, Components: f.domain, "Original Estimate": est,
      };
    }
    if (fmt === "ado") {
      return {
        "Work Item Type": "Task", Title: f.title, Description: desc,
        Priority: pr, Tags: labels.replaceAll(" ", "; "), "Original Estimate": est,
      };
    }
    return {
      "orgscope Id": f.id, Title: f.title, Domain: f.domain,
      Subdomain: f.subdomain, Priority: f.priority,
      Risk: f.risk, Value: f.value, Effort: f.effort,
      "Est Days": est,
      Recommendation: f.recommendation, "Business Benefit": f.business_benefit,
      Signals: (f.signals ?? []).join(", "), Description: desc,
    };
  });
}

// RFC-4180 CSV writer (CRLF records, minimal quoting — matches Python csv).
function csvField(v) {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export function toCSV(findings, fmt = "jira") {
  const headers = HEADERS[fmt];
  const lines = [headers.map(csvField).join(",")];
  for (const r of rows(findings, fmt)) {
    lines.push(headers.map((h) => csvField(r[h])).join(","));
  }
  return lines.join("\r\n") + "\r\n";
}
