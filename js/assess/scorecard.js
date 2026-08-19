// orgspark — deterministic scorecard engine ("the Dangeometer").
// Port of orgscope assess/scorecard.py. NO AI: each metric's value derives from
// signals, then compares to thresholds. Honest confidence:
//   green/amber/red → derived from real signals
//   not-assessed    → needs runtime data (Event Monitoring) not in this run
//   no-data         → no signal fed this metric; grey dash, never a false green

const NEEDS_SATISFIED_BY = {
  "event-monitoring": ["event-monitoring", "event-log-files", "apexguru"],
};

function matching(signals, types) {
  const set = new Set(typeof types === "string" ? [types] : types);
  return signals.filter((s) => set.has(s.type));
}

function metricValue(s) {
  const v = s.metric?.value;
  return v === undefined ? null : v;
}

function deriveValue(metric, signals) {
  const derive = metric.derive ?? {};
  const froms = derive.from ?? metric.id;
  const agg = derive.agg ?? "value";
  const hits = matching(signals, froms);
  if (!hits.length) return [null, 0];
  if (agg === "count") return [hits.length, hits.length];
  if (agg === "any") return [true, hits.length];
  if (agg === "sum") {
    let sum = 0;
    for (const s of hits) {
      const v = metricValue(s);
      if (typeof v === "number") sum += v;
    }
    return [sum, hits.length];
  }
  if (agg === "max") {
    const vals = hits.map(metricValue).filter((v) => typeof v === "number");
    return [vals.length ? Math.max(...vals) : null, hits.length];
  }
  return [metricValue(hits[0]), hits.length]; // default: first matching signal's value
}

function statusOf(rule, value) {
  const worse = rule.worse;
  if (worse === "boolean") return value ? "green" : "red";
  const { amber, red } = rule;
  if (value === null || amber === undefined || amber === null || red === undefined || red === null) {
    return "no-data";
  }
  if (worse === "higher") {
    if (value >= red) return "red";
    return value >= amber ? "amber" : "green";
  }
  if (worse === "lower") {
    if (value <= red) return "red";
    return value <= amber ? "amber" : "green";
  }
  return "no-data";
}

function row(metric, value, status, note, ev) {
  const r = {
    id: metric.id,
    label: metric.label ?? metric.id,
    domain: metric.domain ?? null,
    unit: metric.unit ?? null,
    value,
    status,
    why: metric.why ?? null,
    evidence_count: ev,
  };
  if (note) r.note = note;
  return r;
}

function summary(rows) {
  const out = { green: 0, amber: 0, red: 0, "no-data": 0, "not-assessed": 0 };
  for (const r of rows) out[r.status] = (out[r.status] ?? 0) + 1;
  return out;
}

export function build(signalsDoc, scorecardCfg) {
  const signals = signalsDoc.signals ?? [];
  const sources = new Set(signalsDoc.meta?.sources ?? []);
  const rows = [];
  for (const metric of scorecardCfg.metrics ?? []) {
    const rule = metric.rule ?? {};
    const needs = metric.needs;
    // Runtime gate first — never fake a green for data we can't see statically.
    if (needs && !(NEEDS_SATISFIED_BY[needs] ?? [needs]).some((s) => sources.has(s))) {
      rows.push(row(metric, null, "not-assessed", `needs ${needs} — not supplied this run`, 0));
      continue;
    }
    const [value, ev] = deriveValue(metric, signals);
    if (ev === 0) {
      rows.push(row(metric, null, "no-data", "no signal fed this metric", 0));
      continue;
    }
    rows.push(row(metric, value, statusOf(rule, value), null, ev));
  }
  return {
    org: signalsDoc.meta?.org ?? "UNKNOWN-ORG",
    generated: signalsDoc.meta?.generated ?? null,
    summary: summary(rows),
    metrics: rows,
  };
}
