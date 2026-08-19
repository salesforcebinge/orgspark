// orgspark — browser → Anthropic API client (BYOK). Raw fetch by design:
// this is a no-build static page (CSP blocks CDNs), so the official SDK can't
// be loaded — the wire shapes below follow the current Messages API.
// The ONLY module that reads the key besides key-store. Requests carry the
// anthropic-dangerous-direct-browser-access header (the CORS opt-in for
// user-provided keys); the page CSP restricts connect-src to api.anthropic.com.

import { getKey } from "./key-store.js";

export const MODELS = [
  { id: "claude-opus-4-8", label: "Claude Opus 4.8 (recommended)", inputPerMTok: 5, outputPerMTok: 25 },
  { id: "claude-sonnet-5", label: "Claude Sonnet 5", inputPerMTok: 3, outputPerMTok: 15 },
  { id: "claude-haiku-4-5", label: "Claude Haiku 4.5 (cheap dry-run)", inputPerMTok: 1, outputPerMTok: 5 },
];
export const DEFAULT_MODEL = "claude-opus-4-8";
export const modelInfo = (id) => MODELS.find((m) => m.id === id) ?? MODELS[0];

export function estimateCostUSD(modelId, inputTokens, maxOutputTokens) {
  const m = modelInfo(modelId);
  return (inputTokens * m.inputPerMTok + maxOutputTokens * m.outputPerMTok) / 1_000_000;
}

const API = "https://api.anthropic.com";

function headers() {
  const key = getKey();
  if (!key) throw new Error("No API key connected — add one on the Connect page.");
  return {
    "content-type": "application/json",
    "x-api-key": key,
    "anthropic-version": "2023-06-01",
    "anthropic-dangerous-direct-browser-access": "true",
  };
}

// Exact input token count (free endpoint). Returns null on failure — callers
// fall back to a labeled estimate.
export async function countTokens({ model, system, messages }) {
  try {
    const res = await fetch(`${API}/v1/messages/count_tokens`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ model, system, messages }),
    });
    if (!res.ok) return null;
    return (await res.json()).input_tokens ?? null;
  } catch {
    return null;
  }
}

// Rough fallback when count_tokens is unavailable — labeled "estimate" in UI.
export const roughTokens = (text) => Math.ceil(text.length / 3.7);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Streaming message call. Adaptive thinking on models that support it; on
// refusal/max_tokens the caller gets a typed outcome, never silent truncation.
// onProgress(outputTokensSoFar) ticks during the stream.
export async function createMessage({ model, system, messages, schema, maxTokens = 16000, onProgress }) {
  const body = {
    model,
    max_tokens: maxTokens,
    stream: true,
    system,
    messages,
    output_config: { format: { type: "json_schema", schema } },
  };
  if (model.startsWith("claude-opus-4-8") || model.startsWith("claude-sonnet-5")) {
    body.thinking = { type: "adaptive" };
  }

  let attempt = 0;
  for (;;) {
    const res = await fetch(`${API}/v1/messages`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify(body),
    });

    if (res.status === 429 || res.status === 529 || res.status >= 500) {
      attempt += 1;
      if (attempt > 2) throw new Error(`Anthropic API ${res.status} after retries`);
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : 2 ** attempt * 1000);
      continue;
    }
    if (res.status === 401) throw new Error("Anthropic rejected the API key (401) — check it on the Connect page.");
    if (!res.ok) {
      const err = await res.json().catch(() => null);
      throw new Error(`Anthropic API ${res.status}: ${err?.error?.message ?? "request failed"}`);
    }
    return await readStream(res, onProgress);
  }
}

// Parse the SSE stream, accumulate text blocks, surface usage + stop_reason.
async function readStream(res, onProgress) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let text = "";
  let usage = { input_tokens: 0, output_tokens: 0 };
  let stopReason = null;
  let stopDetails = null;
  let model = null;

  const handle = (data) => {
    if (data.type === "message_start") {
      usage.input_tokens = data.message?.usage?.input_tokens ?? 0;
      model = data.message?.model ?? null;
    } else if (data.type === "content_block_delta" && data.delta?.type === "text_delta") {
      text += data.delta.text;
    } else if (data.type === "message_delta") {
      if (data.delta?.stop_reason) stopReason = data.delta.stop_reason;
      if (data.delta?.stop_details) stopDetails = data.delta.stop_details;
      if (data.usage?.output_tokens != null) {
        usage.output_tokens = data.usage.output_tokens;
        onProgress?.(usage.output_tokens);
      }
    }
  };

  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      if (!line.startsWith("data: ")) continue;
      const payload = line.slice(6).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        handle(JSON.parse(payload));
      } catch { /* partial/keepalive line — skip */ }
    }
  }

  if (stopReason === "refusal") {
    return { ok: false, refusal: true, stopDetails, usage, model };
  }
  if (stopReason === "max_tokens") {
    return { ok: false, truncated: true, usage, model };
  }
  let parsed = null;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, parseError: true, raw: text, usage, model };
  }
  return { ok: true, data: parsed, usage, model, stopReason };
}
