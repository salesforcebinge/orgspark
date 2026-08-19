// orgspark — Org Quality Score per Well-Architected pillar. Deterministic and
// honest: each pillar starts at 10 and pays for its approved findings by risk;
// a pillar none of whose domains had feedable evidence is "not assessed", never
// a free 10. The formula is published next to the score wherever it renders.

import { PILLAR_BY_DOMAIN } from "./rules-assessor.js";

export const DEDUCT = { High: 2.5, Medium: 1.5, Low: 0.5 };
const FLOOR = 1;
export const FORMULA =
  "Each pillar starts at 10 and deducts per approved finding by risk (High −2.5, Medium −1.5, Low −0.5), floored at 1. Pillars with no feedable evidence are not scored.";

function statusOf(score) {
  if (score >= 8) return "green";
  if (score >= 5) return "amber";
  return "red";
}

// findingsDoc: approved findings envelope · coverage: buildCoverage() output
// (pass null to skip the evidence gate) · wafDoc: config/waf.json
export function buildWafScores(findingsDoc, coverage, wafDoc) {
  const F = findingsDoc?.findings ?? [];
  const pillars = (wafDoc?.pillars ?? []).map((p) => p.code);
  const domainsOf = {};
  for (const [d, p] of Object.entries(PILLAR_BY_DOMAIN)) (domainsOf[p] ??= []).push(d);

  return pillars.map((code) => {
    const mine = F.filter((f) => (f.well_architected?.pillar ?? null) === code);
    const byRisk = { High: 0, Medium: 0, Low: 0 };
    let score = 10;
    for (const f of mine) {
      const r = f.risk in DEDUCT ? f.risk : "Medium";
      byRisk[r] += 1;
      score -= DEDUCT[r];
    }
    score = Math.max(FLOOR, Math.round(score * 10) / 10);
    // Evidence gate: no findings AND none of the pillar's domains had a single
    // feedable check → we saw nothing, so we score nothing.
    const feedable = coverage
      ? (domainsOf[code] ?? []).some((d) => (coverage.domains?.[d]?.checks_feedable ?? 0) > 0)
      : true;
    const assessed = mine.length > 0 || feedable;
    return {
      pillar: code,
      score: assessed ? score : null,
      status: assessed ? statusOf(score) : "not-assessed",
      findings: mine.length,
      by_risk: byRisk,
      domains: (domainsOf[code] ?? []).sort(),
    };
  });
}
