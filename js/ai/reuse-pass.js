// orgspark — reuse-vs-rebuild verdicts (the crown column). Judges FLAGGED
// census components against config/reuse-rubric.json — the rubric is a
// liftable artifact shared by this in-app pass and the downloadable judgment
// pack, so both lanes run the same judgment. Consent gate + run log as ever;
// verdicts are shown to the human for approval before they touch any artifact.

import { consentedCall } from "./deep-pass.js";

export const REUSE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts", "skipped"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["component", "kind", "verdict", "rationale", "conditions"],
        properties: {
          component: { type: "string" },
          kind: { type: "string" },
          verdict: { type: "string", enum: ["Reuse as-is", "Validate then reuse", "Rebuild clean"] },
          rationale: { type: "string" },
          conditions: { type: "string", description: "What must be verified/fixed for reuse; empty string for Rebuild clean" },
        },
      },
    },
    skipped: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["component", "reason"],
        properties: { component: { type: "string" }, reason: { type: "string" } },
      },
    },
  },
};

export const REUSE_CAP = 50;

// Flagged components across the judged census families, worst-first, capped.
export function flaggedComponents(inventory) {
  const pick = (rows, kind, map) => (rows ?? [])
    .filter((r) => r.flag && !r.flag.startsWith("✅"))
    .map((r) => ({ kind, ...map(r) }));
  const all = [
    ...pick(inventory?.apexClasses, "Apex class", (r) => ({ name: r.name, stats: { loc: r.loc, isTest: r.isTest, soqlInLoop: r.soqlInLoop, dmlInLoop: r.dmlInLoop, unbounded: r.unbounded, hardcodedIds: r.hardcodedIds }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.triggers, "Trigger", (r) => ({ name: r.name, stats: { object: r.object, loc: r.loc, hasHandler: r.hasHandler }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.flows, "Flow", (r) => ({ name: r.name, stats: { type: r.type, status: r.status, elements: r.elements, decisions: r.decisions, loops: r.loops, subflows: r.subflows, dml: r.dml }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.components, "Component", (r) => ({ name: r.name, stats: { kind: r.kind, loc: r.loc, hasTest: r.hasTest }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.validationRules, "Validation rule", (r) => ({ name: r.name, stats: { object: r.object, active: r.active, hasMessage: r.hasMessage }, issues: r.issues, flag: r.flag })),
  ];
  all.sort((a, b) => (a.flag.startsWith("🔴") ? 0 : 1) - (b.flag.startsWith("🔴") ? 0 : 1));
  return { components: all.slice(0, REUSE_CAP), truncated: Math.max(0, all.length - REUSE_CAP) };
}

export function buildReusePrompt({ rubric, components, relatedSignals, org }) {
  const system = `You are orgspark's reuse-vs-rebuild judge — a senior Salesforce architect deciding, per component, whether an implementation team should carry it forward.
THE RUBRIC (follow it exactly):
${JSON.stringify(rubric, null, 1)}
Non-negotiables: judge only from the data supplied; cite the strongest evidence in each rationale; components you cannot judge go in "skipped" with the reason.`;
  const user = JSON.stringify({
    org,
    components,
    related_signals: relatedSignals,
    instruction: "Return a verdict for every component listed (or place it in skipped with a reason).",
  });
  return { system, user };
}

// Returns { verdicts, skipped, cancelled? , error? }. Verdicts are NOT applied
// here — the caller shows them to the human first.
export async function runReusePass({ inventory, signals, rubric, org, model, onStatus }) {
  const { components, truncated } = flaggedComponents(inventory);
  if (!components.length) return { error: "no flagged components in the census — nothing to judge" };
  const names = new Set(components.map((c) => c.name));
  const relatedSignals = (signals ?? [])
    .filter((s) => names.has(s.evidence?.ref) || names.has((s.title ?? "").split("'")[1]))
    .slice(0, 200)
    .map((s) => ({ id: s.id, type: s.type, title: s.title, severity: s.raw_severity }));
  const p = buildReusePrompt({ rubric, components, relatedSignals, org });
  const r = await consentedCall({
    purpose: `Reuse-vs-rebuild verdicts — ${components.length} flagged component(s)${truncated ? ` (worst ${components.length} of ${components.length + truncated})` : ""}`,
    model, system: p.system, user: p.user, schema: REUSE_SCHEMA, onStatus,
  });
  if (r.cancelled) return { cancelled: true };
  if (!r.ok) return { error: r.refusal ? "the model declined" : r.truncated ? "output truncated — fewer components next time" : "response did not parse" };
  return { verdicts: r.data.verdicts ?? [], skipped: r.data.skipped ?? [], truncated };
}

// Apply APPROVED verdicts back onto census rows (adds .reuse to matching rows).
export function applyVerdicts(inventory, verdicts) {
  const key = (kind, name) => `${kind}|${name}`;
  const map = new Map(verdicts.map((v) => [key(v.kind, v.component), v]));
  const families = [
    ["apexClasses", "Apex class"], ["triggers", "Trigger"], ["flows", "Flow"],
    ["components", "Component"], ["validationRules", "Validation rule"],
  ];
  let applied = 0;
  for (const [fam, kind] of families) {
    for (const row of inventory?.[fam] ?? []) {
      const v = map.get(key(kind, row.name));
      if (v) {
        row.reuse = `✦ ${v.verdict}`;
        row.reuseRationale = v.rationale;
        row.reuseConditions = v.conditions ?? "";
        applied += 1;
      }
    }
  }
  return applied;
}
