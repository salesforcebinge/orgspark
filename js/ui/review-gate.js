// orgspark — the human review gate. "Human owns the truth": the report cannot
// render until every finding has been reviewed (keep/kill). Killed findings
// join the transparency log — never silently deleted. All org-derived strings
// render via textContent.

import { keyStatus } from "../ai/key-store.js";
import { askAboutFinding } from "../ai/ask.js";
import { DEFAULT_MODEL } from "../ai/client.js";

// Pure logic (node-testable): split draft findings by the kill-set.
export function applyReview(findings, killedIds) {
  const killed = new Set(killedIds);
  const approved = [];
  const rejected = [];
  for (const f of findings) {
    if (killed.has(f.id)) {
      rejected.push({ id: f.id, title: f.title, verdict: "human-kill", reason: "killed by the reviewer at the human gate" });
    } else {
      approved.push(f);
    }
  }
  return { approved, rejected };
}

export function renderReview(container, state, onApprove) {
  container.replaceChildren();
  const draft = state.draftFindings?.findings ?? [];
  const kills = new Set();

  const h = document.createElement("div");
  h.className = "subhead";
  h.textContent = `Review gate — ${draft.length} draft finding(s)`;
  container.appendChild(h);

  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "You own the truth: nothing reaches the report without your review. Toggle off anything you judge wrong or not worth reporting — kills go to the transparency log, not the void. Low-confidence findings deserve extra scrutiny.";
  container.appendChild(hint);

  const glossary = document.createElement("p");
  glossary.className = "hint";
  glossary.textContent = "What's a signal? One machine-extracted piece of evidence (an OWD value, a scan hit, a coverage number) — not necessarily a violation. A finding is the judgment about what its signals add up to; every finding must cite the evidence backing it.";
  container.appendChild(glossary);

  const list = document.createElement("div");
  list.className = "domain-grid";
  const counter = document.createElement("p");
  counter.className = "hint";

  const updateCounter = () => {
    counter.textContent = `${draft.length - kills.size} will be reported · ${kills.size} killed`;
  };

  for (const f of draft) {
    const row = document.createElement("div");
    row.className = "review-row";

    const top = document.createElement("label");
    top.className = "review-top";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = true;
    cb.addEventListener("change", () => {
      if (cb.checked) kills.delete(f.id);
      else kills.add(f.id);
      row.classList.toggle("killed", !cb.checked);
      updateCounter();
    });
    const title = document.createElement("b");
    title.textContent = f.title ?? "(untitled)";
    top.append(cb, title);

    const meta = document.createElement("span");
    meta.className = "domain-meta";
    const conf = f.confidence ?? "n/a";
    meta.textContent = `${f.domain}/${f.subdomain} · ${f.priority} · risk ${f.risk} · confidence ${conf}${f.fitness ? ` · fitness rung ${f.fitness.rung}` : ""}`;
    top.appendChild(meta);
    row.appendChild(top);

    const det = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = "Observation, evidence & recommendation";
    det.appendChild(sum);

    const obs = document.createElement("p");
    obs.textContent = f.observation ?? "";
    det.appendChild(obs);

    // Evidence table: one legible row per cited signal (resolved from the run's
    // signal data). Show up to 3 on screen; every one is in the downloads.
    const byId = new Map((state.signals?.signals ?? []).map((s) => [s.id, s]));
    const cited = f.signals ?? [];
    const table = document.createElement("table");
    table.className = "ev-table";
    const thead = document.createElement("thead");
    const hr = document.createElement("tr");
    for (const h of ["Signal", "Source", "Where", "What it says"]) {
      const th = document.createElement("th");
      th.textContent = h;
      hr.appendChild(th);
    }
    thead.appendChild(hr);
    table.appendChild(thead);
    const tbody = document.createElement("tbody");
    for (const id of cited.slice(0, 3)) {
      const s = byId.get(id);
      const tr = document.createElement("tr");
      for (const v of [id, s?.evidence?.source ?? "—", s?.evidence?.ref ?? "—", s?.title ?? "(not in this run's signal set)"]) {
        const td = document.createElement("td");
        td.textContent = String(v);
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    det.appendChild(table);
    if (cited.length > 3) {
      const more = document.createElement("p");
      more.className = "hint";
      more.textContent = `+ ${cited.length - 3} more signal(s) — all included in the downloaded report, findings.json and workbook.`;
      det.appendChild(more);
    }

    const rec = document.createElement("p");
    rec.className = "rec-line";
    rec.textContent = `Recommendation: ${f.recommendation ?? ""}`;
    det.appendChild(rec);
    if (f.fitness?.justified_when_considered) {
      const j = document.createElement("p");
      j.className = "hint";
      j.textContent = `Justified-when weighed: ${f.fitness.justified_when_considered}`;
      det.appendChild(j);
    }

    // Ask AI about this finding — one grounded question, consent-gated,
    // answered only from this finding's own evidence. Needs a connected key.
    if (keyStatus().connected) {
      const askBox = document.createElement("div");
      askBox.className = "ask-box";
      const qi = document.createElement("input");
      qi.type = "text";
      qi.placeholder = "Ask about this finding — e.g. \"how risky is deferring this a quarter?\"";
      const ab = document.createElement("button");
      ab.type = "button";
      ab.textContent = "Ask AI";
      const out = document.createElement("div");
      out.className = "ask-answer";
      out.hidden = true;
      ab.addEventListener("click", async () => {
        const question = qi.value.trim();
        if (!question) { qi.classList.add("input-error"); qi.focus(); return; }
        ab.disabled = true;
        out.hidden = false;
        out.replaceChildren();
        const status = document.createElement("p");
        status.className = "hint";
        status.textContent = "Waiting for your consent…";
        out.appendChild(status);
        try {
          const r = await askAboutFinding({
            finding: f, signals: state.signals?.signals ?? [], question,
            org: state.org, model: DEFAULT_MODEL,
            onStatus: (m) => { status.textContent = m; },
          });
          out.replaceChildren();
          if (r.cancelled) { out.hidden = true; return; }
          if (r.error) {
            const p = document.createElement("p");
            p.className = "hint";
            p.textContent = `Ask failed: ${r.error}`;
            out.appendChild(p);
            return;
          }
          const ans = document.createElement("p");
          ans.textContent = r.answer;
          out.appendChild(ans);
          if (r.caveats) {
            const cv = document.createElement("p");
            cv.className = "hint";
            cv.textContent = `What the evidence can't tell us: ${r.caveats}`;
            out.appendChild(cv);
          }
          const gr = document.createElement("p");
          gr.className = "hint";
          gr.textContent = r.groundedIn.length ? `Grounded in: ${r.groundedIn.join(", ")}` : "Grounded in the finding text only.";
          out.appendChild(gr);
        } finally {
          ab.disabled = false;
        }
      });
      qi.addEventListener("input", () => qi.classList.remove("input-error"));
      askBox.append(qi, ab);
      det.appendChild(askBox);
      det.appendChild(out);
    }
    row.appendChild(det);
    list.appendChild(row);
  }
  container.appendChild(list);
  updateCounter();
  container.appendChild(counter);

  const btn = document.createElement("button");
  btn.className = "primary";
  btn.textContent = "Approve & render the report";
  btn.addEventListener("click", () => onApprove([...kills]));
  container.appendChild(btn);

  if (!draft.length) {
    const none = document.createElement("p");
    none.className = "hint";
    none.textContent = "No findings to review — the report will show the Dangeometer only.";
    container.appendChild(none);
  }
}
