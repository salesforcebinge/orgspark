// orgspark — the AI deep pass for one domain: Domain Assessor → mechanical
// citation check → Adversarial Verifier → surviving findings + rejected log.
// A consent gate precedes EVERY call. Every call lands in the run log.

import { createMessage, roughTokens } from "./client.js";
import { ASSESSOR_SCHEMA, VERIFIER_SCHEMA } from "./schema.js";
import { buildAssessorPrompt, buildVerifierPrompt, rejectInventedCitations } from "./prompts.js";
import { logCall, sha256 } from "./run-log.js";
import { requestConsent } from "../ui/consent-dialog.js";

const MAX_OUTPUT = 16000;

export async function consentedCall({ purpose, model, system, user, schema, offerAutoApproveVerifier, autoApproved, onStatus }) {
  const payloadJson = JSON.stringify({ system, user_message: JSON.parse(user) }, null, 2);
  const hash = await sha256(payloadJson);
  const messages = [{ role: "user", content: user }];
  // TRUST (v0.5, adversarial review): NOTHING is sent to Anthropic before consent —
  // not even a token count. The old flow called /count_tokens first, which put the
  // payload on the wire before the user approved it. Now the consent screen shows a
  // LOCAL worst-case estimate; the exact input-token count returns with the response
  // (usage) and lands in the run log. "Nothing leaves this tab until you approve" is
  // now literally true.
  const estTokens = roughTokens(system + user);

  let autoApproveVerifier = false;
  if (!autoApproved) {
    const consent = await requestConsent({
      purpose, model, payloadJson,
      inputTokens: null, roughTokens: estTokens,
      maxOutputTokens: MAX_OUTPUT, sha256: hash, offerAutoApproveVerifier,
    });
    if (!consent.approved) return { cancelled: true };
    autoApproveVerifier = consent.autoApproveVerifier;
  }

  onStatus?.(`${purpose} — running…`);
  const t0 = performance.now();
  let result;
  try {
    result = await createMessage({
      model, system, messages, schema, maxTokens: MAX_OUTPUT,
      onProgress: (n) => onStatus?.(`${purpose} — ${n.toLocaleString()} tokens generated…`),
    });
  } catch (e) {
    // Truncate the error text — an API error can echo the request body back, and
    // the run log must never reintroduce payload content it deliberately doesn't hold.
    logCall({ purpose, model, payloadHash: hash, inputTokens: estTokens, outputTokens: null, status: `error: ${String(e.message ?? "").slice(0, 160)}`, durationMs: Math.round(performance.now() - t0) });
    throw e;
  }
  logCall({
    purpose, model, payloadHash: hash,
    inputTokens: result.usage?.input_tokens ?? estTokens,
    outputTokens: result.usage?.output_tokens ?? null,
    status: result.ok ? "ok" : result.refusal ? "refusal" : result.truncated ? "max_tokens" : "parse_error",
    durationMs: Math.round(performance.now() - t0),
  });
  return { ...result, autoApproveVerifier };
}

// Returns { findings, rejected, coverageGaps, cancelled?, error? }
export async function runDeepPass({ domainCode, config, signalsDoc, scorecard, org, model, onStatus }) {
  const domainName = config.taxonomy.domains?.[domainCode]?.name ?? domainCode;
  const subdomains = config.taxonomy.domains?.[domainCode]?.subdomains ?? {};
  const domainSignals = signalsDoc.signals.filter((s) => s.domain === domainCode);
  if (!domainSignals.length) return { findings: [], rejected: [], coverageGaps: [], error: "no signals in this domain" };
  const checks = (config.checks.checks ?? []).filter((c) => c.domain === domainCode);
  const scorecardRows = (scorecard?.metrics ?? []).filter((m) => m.domain === domainCode);

  // --- Domain Assessor ---
  const ap = buildAssessorPrompt({
    domainCode, domainName, subdomains,
    signals: domainSignals, checks, scorecardRows,
    fitnessCatalog: config.fitness, waf: config.waf, org,
  });
  const assess = await consentedCall({
    purpose: `Deep pass: ${domainCode} — ${domainName}`,
    model, system: ap.system, user: ap.user, schema: ASSESSOR_SCHEMA,
    offerAutoApproveVerifier: true, onStatus,
  });
  if (assess.cancelled) return { cancelled: true };
  if (!assess.ok) return { error: assess.refusal ? "the model declined this request" : assess.truncated ? "output truncated (max_tokens) — try a smaller scope" : "response did not parse" };

  const raw = assess.data.findings ?? [];
  const coverageGaps = assess.data.coverage_gaps ?? [];
  const allIds = domainSignals.map((s) => s.id);
  const { kept, rejected: invented } = rejectInventedCitations(raw, allIds);
  const rejected = invented.map((r) => ({ id: r.finding.id, title: r.finding.title, verdict: "auto-reject", reason: r.reason }));
  if (!kept.length) return { findings: [], rejected, coverageGaps };

  // --- Adversarial Verifier ---
  const vp = buildVerifierPrompt({ findings: kept, signalIds: allIds, org });
  const verify = await consentedCall({
    purpose: `Adversarial verify: ${domainCode} — ${domainName}`,
    model, system: vp.system, user: vp.user, schema: VERIFIER_SCHEMA,
    autoApproved: assess.autoApproveVerifier, onStatus,
  });
  if (verify.cancelled) {
    // User skipped verification — findings pass through marked unverified.
    return { findings: kept.map((f) => ({ ...f, confidence: "low" })), rejected, coverageGaps, unverified: true };
  }
  if (!verify.ok) return { findings: kept, rejected, coverageGaps, unverified: true, error: "verifier failed — findings are UNVERIFIED" };

  const byId = new Map(kept.map((f) => [f.id, f]));
  const survivors = [];
  for (const v of verify.data.verdicts ?? []) {
    const f = byId.get(v.finding_id);
    if (!f) continue;
    byId.delete(v.finding_id);
    if (v.verdict === "keep") survivors.push(f);
    else if (v.verdict === "revise" && v.revised) survivors.push(v.revised);
    else rejected.push({ id: f.id, title: f.title, verdict: v.verdict, reason: v.reason });
  }
  // Findings the verifier didn't rule on survive (never silently dropped).
  survivors.push(...byId.values());

  onStatus?.(`Done: ${survivors.length} findings survived, ${rejected.length} rejected.`);
  return { findings: survivors, rejected, coverageGaps };
}
