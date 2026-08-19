// orgspark — session state. Memory-first: the artifacts ARE the session
// (signals.json re-upload resumes; prior findings.json enables delta).
// One deliberate exception (SK-approved 2026-08-18): a snapshot of PARSED
// METADATA — never raw files, never record data — lives in THIS tab's
// sessionStorage so an accidental refresh or a browser tab-discard doesn't
// destroy a run. Same threat envelope as the org token already stored there:
// per-tab, dies with the tab, never leaves the browser.

export const state = {
  org: "MY-ORG",
  files: [],            // [{ path, file }] from intake
  signals: null,        // signals envelope (from parse or re-uploaded)
  uploadEnvelope: null, // pre-live baseline: uploaded evidence only (re-scans rebuild from this + fresh live, never from a previous merge)
  liveRan: false,       // whether a live scan contributed to state.signals
  priorFindings: null,  // prior findings.json → delta
  coverage: null,       // coverage map
  selectedDomains: null, // Set of domain codes in scope
  draftFindings: null,  // unreviewed working set — must pass the review gate
  findings: null,       // APPROVED findings envelope (post review gate) — the only source for reports
  scorecard: null,
  delta: null,
  rejected: [],         // killed/merged/auto-rejected findings (transparency log)
  coverageGaps: [],     // checks the AI could not assess (needs data/manual review)
  aiDomains: new Set(), // domains that completed an AI deep pass
  config: null,         // { scorecard, taxonomy, checks, manifest }
};

const listeners = new Set();
export const subscribe = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
export const notify = () => { for (const fn of listeners) fn(state); };

export async function loadConfig() {
  if (state.config) return state.config;
  const [scorecard, taxonomy, checks, manifest, fitness, waf, reuse, provenance] = await Promise.all(
    ["scorecard", "taxonomy", "checks", "manifest", "fitness-catalog", "waf", "reuse-rubric", "rule-provenance"].map((n) => fetch(`config/${n}.json`).then((r) => r.json())),
  );
  state.config = { scorecard, taxonomy, checks, manifest, fitness, waf, reuse, provenance };
  return state.config;
}

// ---- session snapshot ----
// v2: v1 snapshots predate the liveRan/uploadEnvelope baseline and would be
// misread as uploaded evidence on re-scan - ignored rather than migrated.
const SNAP_KEY = "orgspark.session.v2";
let snapDisabled = false;

export function saveSession() {
  if (snapDisabled) return;
  try {
    const snap = {
      org: state.org,
      signals: state.signals,
      uploadEnvelope: state.uploadEnvelope,
      liveRan: state.liveRan,
      priorFindings: state.priorFindings,
      draftFindings: state.draftFindings,
      findings: state.findings,
      scorecard: state.scorecard,
      rejected: state.rejected,
      coverageGaps: state.coverageGaps,
      aiDomains: [...state.aiDomains],
      selectedDomains: state.selectedDomains ? [...state.selectedDomains] : null,
      runLog: state.runLog ?? null,
    };
    sessionStorage.setItem(SNAP_KEY, JSON.stringify(snap));
  } catch {
    // Quota exceeded (huge org) or storage blocked — fall back to memory-only,
    // exactly the pre-snapshot behavior. Never let persistence break a run.
    snapDisabled = true;
    try { sessionStorage.removeItem(SNAP_KEY); } catch { /* ignore */ }
  }
}

export function restoreSession() {
  try {
    const raw = sessionStorage.getItem(SNAP_KEY);
    if (!raw) return false;
    const snap = JSON.parse(raw);
    if (!snap || (!snap.signals && !snap.findings)) return false;
    Object.assign(state, {
      org: snap.org ?? state.org,
      signals: snap.signals ?? null,
      uploadEnvelope: snap.uploadEnvelope ?? null,
      liveRan: !!snap.liveRan,
      priorFindings: snap.priorFindings ?? null,
      draftFindings: snap.draftFindings ?? null,
      findings: snap.findings ?? null,
      scorecard: snap.scorecard ?? null,
      rejected: snap.rejected ?? [],
      coverageGaps: snap.coverageGaps ?? [],
      aiDomains: new Set(snap.aiDomains ?? []),
      selectedDomains: snap.selectedDomains ? new Set(snap.selectedDomains) : null,
      runLog: snap.runLog ?? null,
    });
    return true;
  } catch {
    return false;
  }
}
