// orgspark — reuse-vs-rebuild verdicts (the crown column). Judges FLAGGED
// census components against config/reuse-rubric.json — the rubric is a
// liftable artifact shared by this in-app pass and the downloadable judgment
// pack, so both lanes run the same judgment. Consent gate + run log as ever;
// verdicts are shown to the human for approval before they touch any artifact.

import { consentedCall } from "./deep-pass.js";

import { baselineReuse } from "../assess/census-builders.js";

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
// Custom objects join their OWD row (custom/managed/sharing) with their field
// row (fields, custom-%, VRs, flows, external IDs) into one judgeable unit —
// SK's ABUS pillar applied reuse-vs-rebuild to OBJECTS, not just code.
function customObjectsForReuse(inventory) {
  const fldBy = Object.fromEntries((inventory?.objectFields ?? []).map((o) => [o.name, o]));
  const namesBy = Object.fromEntries((inventory?.objectFieldNames ?? []).map((o) => [o.object, o.names]));
  return (inventory?.objectsOwd ?? [])
    .filter((o) => o.custom && !o.managed && o.flag && !o.flag.startsWith("✅"))
    .map((o) => {
      const f = fldBy[o.name] ?? {};
      return {
        kind: "Custom object", name: o.name, baseline: (f.customFields == null ? "Insufficient data — review" : baselineReuse(o.flag, o.issues)),
        stats: { customFields: f.customFields ?? null, customPct: f.customPct ?? null,
          validationRules: f.vrs ?? 0, flows: f.flows ?? 0, externalIds: f.extIds ?? 0,
          owdInternal: o.internal, owdExternal: o.external },
        fieldNames: namesBy[o.name] ?? undefined,
        issues: o.issues ?? [], flag: o.flag,
      };
    });
}

export function flaggedComponents(inventory) {
  const pick = (rows, kind, map) => (rows ?? [])
    .filter((r) => r.flag && !r.flag.startsWith("✅"))
    .map((r) => ({ kind, baseline: baselineReuse(r.flag, r.issues), ...map(r) }));
  const all = [
    ...pick(inventory?.apexClasses, "Apex class", (r) => ({ name: r.name, stats: { loc: r.loc, isTest: r.isTest, soqlInLoop: r.soqlInLoop, dmlInLoop: r.dmlInLoop, unbounded: r.unbounded, hardcodedIds: r.hardcodedIds }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.triggers, "Trigger", (r) => ({ name: r.name, stats: { object: r.object, loc: r.loc, hasHandler: r.hasHandler }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.flows, "Flow", (r) => ({ name: r.name, stats: { type: r.type, status: r.status, elements: r.elements, decisions: r.decisions, loops: r.loops, subflows: r.subflows, dml: r.dml }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.components, "Component", (r) => ({ name: r.name, stats: { kind: r.kind, loc: r.loc, hasTest: r.hasTest }, issues: r.issues, flag: r.flag })),
    ...pick(inventory?.validationRules, "Validation rule", (r) => ({ name: r.name, stats: { object: r.object, active: r.active, hasMessage: r.hasMessage }, issues: r.issues, flag: r.flag })),
    ...customObjectsForReuse(inventory),
  ];
  all.sort((a, b) => (a.flag.startsWith("🔴") ? 0 : 1) - (b.flag.startsWith("🔴") ? 0 : 1));
  return { components: all.slice(0, REUSE_CAP), truncated: Math.max(0, all.length - REUSE_CAP) };
}

export function buildReusePrompt({ rubric, components, relatedSignals, org }) {
  const system = `You are orgspark's reuse-vs-rebuild judge — a senior Salesforce architect deciding, per component, whether an implementation team should carry it forward.
THE RUBRIC (follow it exactly):
${JSON.stringify(rubric, null, 1)}
Each component carries a deterministic "baseline" verdict derived from WHAT MUST CHANGE (e.g. "Reuse — fix in place" for config, "Reuse with rework" for structural, "Insufficient data — review" when the shape wasn't captured). The free tier deliberately NEVER says "Rebuild" — a rebuild call needs judgment and must pass the review gate, so you (behind that gate) are the ONLY layer allowed to escalate to "Rebuild clean". Do so sparingly and only when the object's core IDENTITY is wrong for its role (e.g. a custom object that duplicates a standard Contact/Account/Case) — not for fixable config or bloat. CONFIRM the baseline when evidence agrees, OVERRIDE it when an architect would, and make the rationale explicitly about WHY. Never assert "bloat", "rebuild" or "unused" on absent data.
For Custom objects, fold DATA-MODEL judgment into the SAME verdict (do not invent a second one): using the field names supplied, weigh (a) custom-over-standard — do these fields replicate a standard object (Contact/Account/Opportunity/Case…) that would have served better?; (b) field bloat — would a child object or fewer fields fit the strategy?; (c) redundancy. Surface these as the rationale behind the one reuse verdict, framed as questions where intent is unknown ("was a standard object considered?"), never as accusations. CRITICAL: you have NOT seen record volumes, growth, skew, or field population — only the metadata shape. Reason from structure alone, never assert "bloat" or "unused" as fact; say what the shape suggests and what the architect should confirm against their actual data.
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
    ["objectsOwd", "Custom object"],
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
