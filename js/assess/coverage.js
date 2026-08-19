// orgspark — coverage map (new in the browser app; no Python counterpart).
// The honest assertion layer for scope selection: which of the checks in the
// catalog CAN this run's inputs feed, and which have no data — so "not
// checked" is always visible, never silently skipped.
//
// A check is "feedable" when its required source is present in meta.sources.
// (source: manual is never feedable by upload — it's flagged for the human.)

export function buildCoverage(signalsDoc, checksDoc, taxonomyDoc) {
  const sources = new Set(signalsDoc.meta?.sources ?? []);
  const signals = signalsDoc.signals ?? [];
  const byDomainSignals = {};
  for (const s of signals) {
    byDomainSignals[s.domain] = (byDomainSignals[s.domain] ?? 0) + 1;
  }

  const checks = (checksDoc.checks ?? []).map((c) => {
    const feedable = c.source === "manual" ? false : sources.has(c.source);
    return { ...c, feedable, reason: feedable ? null : (c.source === "manual" ? "needs human input" : `needs ${c.source} — not supplied`) };
  });

  const domains = {};
  for (const [code, d] of Object.entries(taxonomyDoc.domains ?? {})) {
    const dc = checks.filter((c) => c.domain === code);
    domains[code] = {
      code,
      name: d.name ?? code,
      signal_count: byDomainSignals[code] ?? 0,
      checks_total: dc.length,
      checks_feedable: dc.filter((c) => c.feedable).length,
    };
  }
  return {
    sources: [...sources].sort(),
    domains,
    checks,
    summary: {
      feedable: checks.filter((c) => c.feedable).length,
      no_data: checks.filter((c) => !c.feedable).length,
      total: checks.length,
    },
  };
}
