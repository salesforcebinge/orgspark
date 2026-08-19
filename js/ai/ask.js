// orgspark — per-finding "ask about this": one grounded question about one
// finding, answered from that finding's own evidence. Same consent gate and
// run-log as every other call; the prompt forbids inventing signals, and the
// schema forces the model to separate answer from caveats.

import { consentedCall } from "./deep-pass.js";

const ANSWER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["answer", "grounded_in", "caveats"],
  properties: {
    answer: { type: "string", description: "Direct answer to the user's question about this finding" },
    grounded_in: { type: "array", items: { type: "string" }, description: "Signal ids from the supplied evidence the answer relies on" },
    caveats: { type: "string", description: "What the supplied evidence CANNOT tell us about this question (empty string if none)" },
  },
};

const SYSTEM = `You are orgspark's finding explainer — a Salesforce architect answering ONE question about ONE assessment finding.
Ground rules:
- Answer ONLY from the finding and evidence signals supplied. If the evidence cannot answer the question, say so in caveats — do not fill gaps from general knowledge without labeling it as general guidance.
- cite signal ids you used in grounded_in; never invent ids.
- Be concrete and practical — the reader is deciding whether/how to remediate.`;

export async function askAboutFinding({ finding, signals, question, org, model, onStatus }) {
  const byId = new Map((signals ?? []).map((s) => [s.id, s]));
  const evidence = (finding.signals ?? []).map((id) => {
    const s = byId.get(id);
    return s ? { id, type: s.type, title: s.title, detail: s.detail, severity: s.raw_severity, source: s.evidence?.source, ref: s.evidence?.ref } : { id, note: "not in this run's signal set" };
  });
  const user = JSON.stringify({
    org,
    finding: {
      id: finding.id, domain: finding.domain, title: finding.title,
      observation: finding.observation, recommendation: finding.recommendation,
      risk: finding.risk, priority: finding.priority,
      well_architected: finding.well_architected ?? null,
    },
    evidence,
    question,
  });
  const r = await consentedCall({
    purpose: `Ask about ${finding.id}: ${finding.title}`.slice(0, 80),
    model, system: SYSTEM, user, schema: ANSWER_SCHEMA, onStatus,
  });
  if (r.cancelled) return { cancelled: true };
  if (!r.ok) return { error: r.refusal ? "the model declined" : r.truncated ? "answer truncated" : "response did not parse" };
  return { answer: r.data.answer, groundedIn: r.data.grounded_in ?? [], caveats: r.data.caveats ?? "" };
}
