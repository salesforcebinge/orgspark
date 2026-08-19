// orgspark — AI run log (audit trail). Every AI call is recorded: what was
// sent (hash + summary), when, tokens, cost, outcome. Key material is
// structurally excluded — entries are built from redacted summaries only.
// Kept in memory; downloadable as runlog.json. Nothing persists to storage.

import { modelInfo } from "./client.js";

const entries = [];
const listeners = new Set();

export const onLogChange = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const notify = () => { for (const fn of listeners) fn(entries); };

export async function sha256(text) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function logCall({ purpose, model, payloadHash, inputTokens, outputTokens, status, durationMs }) {
  const m = modelInfo(model);
  const cost = ((inputTokens ?? 0) * m.inputPerMTok + (outputTokens ?? 0) * m.outputPerMTok) / 1_000_000;
  entries.push({
    at: new Date().toISOString(),
    purpose, model,
    payload_sha256: payloadHash,
    input_tokens: inputTokens ?? null,
    output_tokens: outputTokens ?? null,
    cost_usd: Math.round(cost * 10000) / 10000,
    status, duration_ms: durationMs,
  });
  notify();
  return entries[entries.length - 1];
}

export const getLog = () => [...entries];
// Rehydrate the audit trail from a session snapshot (refresh survival).
export const restoreLog = (saved) => {
  if (!Array.isArray(saved)) return;
  entries.length = 0;
  entries.push(...saved);
  notify();
};
export const sessionSpend = () => entries.reduce((a, e) => a + (e.cost_usd ?? 0), 0);
