// orgspark — prompt assembly for the Domain Assessor and Adversarial Verifier.
// Ports the agent contracts from orgscope skill/SKILL.md + findings.schema.md.
//
// Payload bounding preserves the citation contract mechanically: the full
// signal objects are included for the top-N per type; EVERY remaining signal
// still appears in a compact id-index (id + type + title), so "every finding
// must cite a signal id that exists" stays checkable — only evidence detail is
// elided, never ids. Findings citing unknown ids are auto-rejected client-side.

const TOP_N_DEFAULT = 25;

export function boundSignals(signals, topN = TOP_N_DEFAULT) {
  const byType = new Map();
  for (const s of signals) {
    if (!byType.has(s.type)) byType.set(s.type, []);
    byType.get(s.type).push(s);
  }
  const SEV = { high: 3, medium: 2, low: 1 };
  const full = [];
  const index = [];
  const typeSummaries = [];
  for (const [type, list] of byType) {
    const sorted = [...list].sort((a, b) =>
      (SEV[b.raw_severity] ?? 0) - (SEV[a.raw_severity] ?? 0)
      || (typeof b.metric?.value === "number" ? b.metric.value : 0) - (typeof a.metric?.value === "number" ? a.metric.value : 0));
    const head = sorted.slice(0, topN);
    const tail = sorted.slice(topN);
    full.push(...head);
    for (const s of tail) index.push({ id: s.id, type: s.type, title: s.title });
    typeSummaries.push({ type, total: list.length, shown_in_full: head.length, indexed_only: tail.length });
  }
  return { full, index, typeSummaries };
}

const SYSTEM_CORE = `You are a senior Salesforce architect performing an evidence-grounded org assessment inside orgspark (the Structural Pattern Assessment & Review Kit). Determinism lives in the parsers and scorecard; your job is JUDGMENT — but judgment obeys a schema and cites evidence, so it stays auditable.

Non-negotiable rules:
- Every finding MUST cite at least one signal id from the provided signal data (full objects or the id-index). No signal → not a finding. Never invent signal ids.
- Do not score from raw_severity alone — that is the tool's view; apply business and architecture context.
- A check with no supporting signal is a coverage gap to note, never an invented finding.
- Honest confidence: mark inferred or context-dependent findings low/medium confidence and say why in the observation.
- Never claim runtime behaviour from static data — flag it as needing Event Monitoring instead.
- Recommendations read: problem → business benefit → solution.`;

export function buildAssessorPrompt({ domainCode, domainName, subdomains, signals, checks, scorecardRows, fitnessCatalog, waf, org, topN }) {
  const bounded = boundSignals(signals, topN);
  const system = `${SYSTEM_CORE}

You are the Domain Assessor for domain ${domainCode} (${domainName}) of org "${org}".

SALESFORCE WELL-ARCHITECTED: every finding maps to a WA pillar (Trusted/Easy/Adaptable) AND, where the provided WAF tree fits, set well_architected.capability to "Capability / Consideration" (e.g. "Secure / Sharing and Visibility"). Use the official names from the tree; null when nothing fits cleanly.

THE CHECK CATALOG for this domain is your deliberate checklist — coverage must not depend on memory. A check with a matching signal → a scored, evidence-cited finding. A deterministic check with no signal → coverage gap. The catalog is a floor, not a ceiling — raise findings beyond it when the evidence supports them.

THE ARCHITECTURE FITNESS FRAMEWORK is your judgment rulebook for rung 3-4 findings (Pattern / Fit): each catalog entry is signal → judgment → justified-when. The "justified when" nuance is non-negotiable — weigh it explicitly for THIS org and record how in the finding's fitness.justified_when_considered field. Anyone can count violations; the architect says "you built this on the wrong foundation, and here's why."

Priority rubric: P1 = Risk High AND Value ≥ Medium; P2 = any High or both Medium; P3 otherwise. estimate_days bands: Low effort [1,3], Medium [3,6], High [8,15] — adjust with judgment. Finding ids: F-${domainCode}-001 ascending.`;

  const user = JSON.stringify({
    org,
    domain: { code: domainCode, name: domainName, subdomains },
    signals_full: bounded.full,
    signals_index_of_all_remaining: bounded.index,
    signal_type_summary: bounded.typeSummaries,
    checks_for_this_domain: checks,
    scorecard_rows_context_only: scorecardRows,
    fitness_catalog: fitnessCatalog,
    well_architected_tree: waf ?? null,
  });
  return { system, user, bounded };
}

export function buildVerifierPrompt({ findings, signalIds, org }) {
  const system = `${SYSTEM_CORE}

You are the Adversarial Verifier for org "${org}". Your stance is skeptical by default: the job is NOT to agree — it is to find the reason each finding is wrong, inflated, or already handled. Default to kill when evidence is thin. This is the "two AIs, one disagreement" check: a finding that can't survive an honest refutation attempt shouldn't reach the client.

For EACH finding check: false positive (does the cited signal actually support the claim?); severity inflation (Risk/Value overstated vs what the evidence proves?); already mitigated (compensating control?); no/weak evidence (signals empty or off-topic → kill); duplicate (same root cause as another finding → merge, naming the target in reason); runtime claim from static data (needs Event Monitoring → downgrade via revise, or kill).

verdict=revise ⇒ revised holds the FULL corrected finding. verdict=merge ⇒ reason names the finding id it merges into. Return one verdict per finding, same order.`;

  const user = JSON.stringify({ org, findings, valid_signal_ids: signalIds });
  return { system, user };
}

// Mechanical enforcement of the citation rule — findings citing unknown signal
// ids are rejected before the verifier ever sees them (visible in the log).
export function rejectInventedCitations(findings, validIds) {
  const valid = new Set(validIds);
  const kept = [];
  const rejected = [];
  for (const f of findings) {
    const cited = f.signals ?? [];
    if (cited.length && cited.every((id) => valid.has(id))) kept.push(f);
    else rejected.push({ finding: f, reason: cited.length ? "cites signal id(s) not present in the input (invented citation)" : "cites no signals" });
  }
  return { kept, rejected };
}
