// orgspark — the JUDGMENT PACK: the subscription lane. Same rubric artifact
// as the in-app reuse pass, bundled with this run's flagged census + related
// signals and paste-ready instructions — so a claude.ai (Pro/Max) or any-AI
// user runs the identical judgment on the plan they already pay for. No API
// key, no calls from this site, zero policy questions: the user talks to
// their own assistant directly. (The in-app BYOK lane keeps the adversarial
// verifier and consent gates — this lane trades that for zero setup.)

import { flaggedComponents } from "../ai/reuse-pass.js";

export function buildJudgmentPack(state, rubric) {
  const inv = state.signals?.inventory ?? {};
  const { components, truncated } = flaggedComponents(inv);
  const names = new Set(components.map((c) => c.name));
  const related = (state.signals?.signals ?? [])
    .filter((s) => names.has(s.evidence?.ref) || names.has((s.title ?? "").split("'")[1]))
    .slice(0, 200)
    .map((s) => ({ id: s.id, type: s.type, title: s.title, severity: s.raw_severity }));

  return `# orgspark — Reuse-vs-Rebuild Judgment Pack

**For:** ${state.org ?? "your org"} · generated ${(state.signals?.meta?.generated ?? "").slice(0, 10)}
**Use with:** claude.ai (a Project works well), Claude Code, or any AI assistant you already have.
No API key needed — this runs on whatever plan you already pay for.

**How to use:** paste THE RUBRIC and THE DATA below into your assistant with the
instruction that follows. The data is your reviewed evidence — tell the assistant
to stay inside it (the rubric already demands that).

${truncated ? `> Note: ${components.length} worst-flagged components included (${truncated} more flagged — re-run on the rest, or use the workbook census to pick).` : `> ${components.length} flagged component(s) included — everything the census flagged.`}

---

## THE RUBRIC

\`\`\`json
${JSON.stringify(rubric, null, 1)}
\`\`\`

## THE DATA

\`\`\`json
${JSON.stringify({ org: state.org, components, related_signals: related }, null, 1)}
\`\`\`

## THE INSTRUCTION (paste last)

> Act as the reuse-vs-rebuild judge defined by THE RUBRIC above. For every
> component in THE DATA, return a table: Component | Kind | Verdict (Reuse
> as-is / Validate then reuse / Rebuild clean) | Rationale (evidence-cited) |
> Conditions for reuse. Components you cannot judge from this data go in a
> "Skipped" list with the reason. Do not invent metrics or evidence; follow
> every grounded rule in the rubric.

---
*The same rubric powers orgspark's in-app AI pass — one judgment standard,
your choice of lane. Verdicts are advice: review them like you'd review a
colleague's, then carry them into the workbook's census sheets.*
`;
}
