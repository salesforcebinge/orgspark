// orgspark — delta tracking (re-run diff). Port of orgscope assess/delta.py.
// Findings match across runs by stable signature (subdomain + normalized
// title) — per-run ids are regenerated and NOT stable.

const RISK_RANK = { low: 1, medium: 2, high: 3 };

const norm = (title) => (title ?? "").toLowerCase().replace(/[^a-z0-9 ]/g, "").trim();
const sigOf = (f) => `${f.subdomain ?? "?"}|${norm(f.title)}`;
const rankOf = (f) => RISK_RANK[(f.risk ?? "").toLowerCase()] ?? 0;

function item(f, status, prior) {
  const row = {
    signature: sigOf(f), status,
    title: f.title ?? null, domain: f.domain ?? null, subdomain: f.subdomain ?? null,
    risk: f.risk ?? null, priority: f.priority ?? null,
  };
  if (prior !== undefined) row.risk_prior = prior.risk ?? null;
  return row;
}

export function build(current, prior) {
  const cur = new Map((current.findings ?? []).map((f) => [sigOf(f), f]));
  const pri = new Map((prior.findings ?? []).map((f) => [sigOf(f), f]));
  const items = [];
  for (const [s, f] of cur) {
    if (!pri.has(s)) {
      items.push(item(f, "new"));
    } else {
      const d = rankOf(f) - rankOf(pri.get(s));
      const status = d > 0 ? "regressed" : d < 0 ? "improved" : "unchanged";
      items.push(item(f, status, pri.get(s)));
    }
  }
  for (const [s, f] of pri) {
    if (!cur.has(s)) items.push(item(f, "resolved"));
  }
  const order = { new: 0, regressed: 1, resolved: 2, improved: 3, unchanged: 4 };
  items.sort((a, b) => (order[a.status] - order[b.status])
    || (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0)
    || (a.subdomain < b.subdomain ? -1 : a.subdomain > b.subdomain ? 1 : 0));
  const summary = { new: 0, resolved: 0, regressed: 0, improved: 0, unchanged: 0 };
  for (const i of items) summary[i.status] += 1;
  return {
    org: current.meta?.org ?? "UNKNOWN-ORG",
    current_generated: current.meta?.generated ?? null,
    prior_generated: prior.meta?.generated ?? null,
    summary,
    items,
  };
}
