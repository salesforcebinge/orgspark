// orgspark — the per-call consent gate. NOTHING is sent to Anthropic without
// this dialog being approved. Shows the model + price, the destination, a
// structured payload summary with an expandable EXACT request body, its
// SHA-256, the exact token count (or a labeled estimate), and worst-case cost.
// All org-derived strings render via textContent.

import { modelInfo, estimateCostUSD } from "../ai/client.js";

const usd = (x) => `$${x.toFixed(2)}`;

// opts: { purpose, model, payloadJson, inputTokens (null=unknown), roughTokens,
//         maxOutputTokens, sha256, offerAutoApproveVerifier }
// Resolves { approved: boolean, autoApproveVerifier: boolean }
export function requestConsent(opts) {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    overlay.className = "modal-overlay";
    const modal = document.createElement("div");
    modal.className = "modal";
    overlay.appendChild(modal);

    const h = document.createElement("h3");
    h.textContent = `AI call — ${opts.purpose}`;
    modal.appendChild(h);

    const m = modelInfo(opts.model);
    const rows = [
      ["Model", `${m.label} — $${m.inputPerMTok}/M input · $${m.outputPerMTok}/M output`],
      ["Destination", "api.anthropic.com — directly from your browser (the page's security policy blocks every other host)"],
      ["Input size", opts.inputTokens != null
        ? `${opts.inputTokens.toLocaleString()} tokens (exact, via count_tokens)`
        : `~${opts.roughTokens.toLocaleString()} tokens (worst-case estimate — nothing is sent to Anthropic before you approve; the exact count returns with the response and lands in the run log)`],
      ["Max output", `${opts.maxOutputTokens.toLocaleString()} tokens`],
      ["Cost", `up to ${usd(estimateCostUSD(opts.model, opts.inputTokens ?? opts.roughTokens, opts.maxOutputTokens))} (worst case; actuals land in the run log)`],
      ["Payload SHA-256", opts.sha256.slice(0, 32) + "…"],
    ];
    const dl = document.createElement("dl");
    dl.className = "consent-rows";
    for (const [k, v] of rows) {
      const dt = document.createElement("dt");
      dt.textContent = k;
      const dd = document.createElement("dd");
      dd.textContent = v;
      dl.append(dt, dd);
    }
    modal.appendChild(dl);

    const promise = document.createElement("p");
    promise.className = "hint";
    promise.textContent = "Your key stays in this browser and is sent only to Anthropic with this request. The payload contains derived signals and the assessment checklist — never raw records or credentials.";
    modal.appendChild(promise);

    const details = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = "Show the exact request payload";
    const pre = document.createElement("pre");
    pre.className = "payload-view";
    pre.textContent = opts.payloadJson;
    details.append(sum, pre);
    modal.appendChild(details);

    let autoCb = null;
    if (opts.offerAutoApproveVerifier) {
      const label = document.createElement("label");
      label.className = "remember";
      autoCb = document.createElement("input");
      autoCb.type = "checkbox";
      autoCb.checked = true;
      label.append(autoCb, " Auto-approve the paired verifier call for this domain (same data, skeptic pass)");
      modal.appendChild(label);
    }

    const bar = document.createElement("div");
    bar.className = "downloads";
    const send = document.createElement("button");
    send.className = "primary";
    send.style.marginTop = "0";
    send.textContent = "Send to Anthropic";
    const cancel = document.createElement("button");
    cancel.className = "ghost";
    cancel.textContent = "Cancel";
    bar.append(send, cancel);
    modal.appendChild(bar);

    const finish = (approved) => {
      overlay.remove();
      resolve({ approved, autoApproveVerifier: !!autoCb?.checked });
    };
    send.addEventListener("click", () => finish(true));
    cancel.addEventListener("click", () => finish(false));
    overlay.addEventListener("click", (e) => { if (e.target === overlay) finish(false); });

    document.body.appendChild(overlay);
  });
}
