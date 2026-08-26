// orgspark — Results step. The in-page preview IS the downloadable artifact,
// rendered in a sandboxed iframe (srcdoc, allow-scripts only — no same-origin
// access, so report content can never touch the app page or storage).

import { downloadJSON, downloadHTML, downloadCSV, downloadMD, downloadXLSX } from "./download.js";
import { toCSV } from "../assess/backlog.js";
import { build as buildExec } from "../assess/exec-summary.js";
import { MODELS, DEFAULT_MODEL } from "../ai/client.js";
import { keyStatus } from "../ai/key-store.js";
import { getLog, sessionSpend, onLogChange } from "../ai/run-log.js";
import { buildForecast } from "../assess/forecast.js";
import { buildWorkbook } from "../export/workbook.js";
import { buildXlsx } from "../export/xlsx.js";
import { buildPromptPack } from "../export/prompt-pack.js";
import { buildJudgmentPack } from "../export/judgment-pack.js";
import { flaggedComponents } from "../ai/reuse-pass.js";
import { FORMULA } from "../assess/waf-scores.js";

// Plain language on screen; the weather brand lives in the deliverables where
// it has room to explain itself.
const PLAIN_VERDICT = { sunny: "Healthy", partly: "Mostly healthy", cloudy: "Needs attention", storm: "At risk", orgnado: "Critical" };

export function renderResults(container, state, reportHtml, reportData, { onDeepPass, onReuse, onReuseApply, rubric } = {}) {
  container.replaceChildren();

  const s = state.scorecard.summary;
  const fc = buildForecast(state.findings, state.scorecard);
  const F = state.findings.findings;
  const p1 = F.filter((f) => f.priority === "P1").length;

  // Workbook model is built once and feeds the hero, the preview and the
  // .xlsx download — one source of truth.
  const wb = buildWorkbook(state, { runLog: getLog() });

  // ---- Results hero: verdict · Dangeometer bar · WAF pillar bars ----
  const hero = document.createElement("div");
  hero.className = "results-hero";

  const zone = (label) => {
    const z = document.createElement("div");
    z.className = "rh-zone";
    const l = document.createElement("b");
    l.className = "rh-label";
    l.textContent = label;
    z.appendChild(l);
    return z;
  };

  const zv = zone("Verdict");
  const big = document.createElement("span");
  big.className = `rh-verdict rh-${fc.level}`;
  big.textContent = PLAIN_VERDICT[fc.level] ?? fc.label;
  zv.appendChild(big);
  const sub = document.createElement("p");
  sub.textContent = `${F.length} finding(s) · ${p1} critical (P1)`;
  zv.appendChild(sub);
  const inv = state.signals?.inventory;
  if (inv) {
    const all = Object.values(inv).flat();
    if (all.length) {
      const clean = all.filter((r) => (r.flag ?? "").startsWith("✅")).length;
      const cen = document.createElement("p");
      cen.className = "hint";
      cen.textContent = `${all.length} components audited — ${clean} clean, ${all.length - clean} flagged. Every one has a row in the workbook.`;
      zv.appendChild(cen);
    }
  }
  hero.appendChild(zv);

  const zd = zone("Dangeometer — deterministic vitals");
  const segs = [
    ["green", s.green, "healthy"], ["amber", s.amber, "watch"],
    ["red", s.red, "at risk"], ["nodata", s["no-data"], "no data"],
  ].filter(([, v]) => v > 0);
  const total = segs.reduce((a, [, v]) => a + v, 0) || 1;
  const track = document.createElement("div");
  track.className = "rh-bar";
  for (const [tone, v] of segs) {
    const seg = document.createElement("span");
    seg.className = `rh-seg rh-seg-${tone}`;
    seg.style.width = `${(100 * v) / total}%`;
    track.appendChild(seg);
  }
  zd.appendChild(track);
  const legend = document.createElement("p");
  legend.className = "hint";
  legend.textContent = segs.map(([, v, name]) => `${v} ${name}`).join(" · ");
  zd.appendChild(legend);
  hero.appendChild(zd);

  const zw = zone("Well-Architected pillars — score /10");
  zw.title = FORMULA;
  for (const p of wb.waf) {
    const row = document.createElement("div");
    row.className = "waf-row";
    const name = document.createElement("span");
    name.className = "waf-name";
    name.textContent = p.pillar;
    const wtrack = document.createElement("span");
    wtrack.className = "waf-track";
    const fill = document.createElement("span");
    fill.className = `waf-fill waf-fill-${p.status}`;
    fill.style.width = p.score === null ? "0%" : `${p.score * 10}%`;
    wtrack.appendChild(fill);
    const val = document.createElement("span");
    val.className = "waf-val";
    val.textContent = p.score === null ? "not assessed" : `${p.score}`;
    row.append(name, wtrack, val);
    row.title = `${p.findings} finding(s) · domains ${p.domains.join(", ")}`;
    zw.appendChild(row);
  }
  hero.appendChild(zw);
  container.appendChild(hero);

  // ---- Two rooms: the working toolkit, and the report as a full landscape ----
  const tabBar = document.createElement("div");
  tabBar.className = "results-tabs";
  const mkTab = (label, active) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = active ? "results-tab active" : "results-tab";
    b.textContent = label;
    return b;
  };
  const tabA = mkTab("Downloads & Toolkit", true);
  const tabW = mkTab(`The Workbook (${wb.sheets.length} sheets)`, false);
  const tabB = mkTab("Full Report", false);
  tabBar.append(tabA, tabW, tabB);
  container.appendChild(tabBar);
  const toolkitPanel = document.createElement("div");
  const workbookPanel = document.createElement("div");
  const reportPanel = document.createElement("div");
  workbookPanel.hidden = true;
  reportPanel.hidden = true;
  container.append(toolkitPanel, workbookPanel, reportPanel);
  let wbRendered = false;
  const showTab = (which) => {
    toolkitPanel.hidden = which !== "a";
    workbookPanel.hidden = which !== "w";
    reportPanel.hidden = which !== "b";
    tabA.classList.toggle("active", which === "a");
    tabW.classList.toggle("active", which === "w");
    tabB.classList.toggle("active", which === "b");
    if (which === "w" && !wbRendered) { wbRendered = true; showSheet(0); }
  };
  tabA.addEventListener("click", () => showTab("a"));
  tabW.addEventListener("click", () => showTab("w"));
  tabB.addEventListener("click", () => showTab("b"));

  // ---- Downloads: the three that matter up front, the rest one click away ----
  const bar = document.createElement("div");
  bar.className = "downloads";
  const primary = [
    ["Workbook (.xlsx)", () => downloadXLSX(`${state.org}-de-mutation-workbook.xlsx`, buildXlsx(wb))],
    ["Report (.html)", () => downloadHTML(`${state.org}-orgspark-report.html`, reportHtml)],
    ["Regenerate-as prompt pack (.md)", () => downloadMD(`${state.org}-prompt-pack.md`, buildPromptPack(state, wb.waf, wb.forecast))],
  ];
  const more = [
    ["De-Mutation Plan (Jira CSV)", () => downloadCSV(`${state.org}-de-mutation-plan-jira.csv`, toCSV(state.findings.findings, "jira"))],
    ["findings.json", () => downloadJSON(`${state.org}-findings.json`, state.findings)],
    ["signals.json", () => downloadJSON(`${state.org}-signals.json`, state.signals)],
    ["De-Mutation Plan (generic CSV)", () => downloadCSV(`${state.org}-de-mutation-plan.csv`, toCSV(state.findings.findings, "generic"))],
    ["Exec summary (.md)", () => downloadMD(`${state.org}-EXEC-SUMMARY.md`, buildExec(state.findings, state.scorecard, state.delta))],
    ["runlog.json (AI audit)", () => downloadJSON(`${state.org}-runlog.json`, getLog())],
  ];
  const mkBtn = ([label, fn], cls) => {
    const b = document.createElement("button");
    if (cls) b.className = cls;
    b.textContent = label;
    b.addEventListener("click", fn);
    return b;
  };
  bar.append(...primary.map((x, i) => mkBtn(x, i === 0 ? "primary" : "")));
  toolkitPanel.appendChild(bar);
  const moreBox = document.createElement("details");
  moreBox.className = "dl-more";
  const moreSum = document.createElement("summary");
  moreSum.textContent = `More downloads (${more.length})`;
  moreBox.appendChild(moreSum);
  const moreBar = document.createElement("div");
  moreBar.className = "downloads";
  moreBar.append(...more.map((x) => mkBtn(x)));
  moreBox.appendChild(moreBar);
  toolkitPanel.appendChild(moreBox);

  // ---- The Workbook tab: every sheet rendered, the most detailed view ----
  const wbBox = document.createElement("div");
  wbBox.className = "wb-preview wb-open";
  const wbHead = document.createElement("p");
  wbHead.className = "hint";
  wbHead.style.padding = "12px 16px 0";
  wbHead.textContent = "Every sheet of the .xlsx, rendered — exactly what the Workbook download contains. Pick a sheet:";
  wbBox.appendChild(wbHead);
  const tabs = document.createElement("div");
  tabs.className = "wb-tabs";
  const tableWrap = document.createElement("div");
  tableWrap.className = "wb-table-wrap";
  const ROW_CAP = 200;
  const showSheet = (idx) => {
    [...tabs.children].forEach((b, i) => b.classList.toggle("active", i === idx));
    const sheet = wb.sheets[idx];
    tableWrap.replaceChildren();
    (sheet.pre ?? []).forEach((preRow, i) => {
      const text = (preRow ?? []).filter(Boolean).join(" ");
      if (!text) return;
      const cap = document.createElement("p");
      cap.className = i === 0 ? "wb-cap wb-cap-title" : "wb-cap";
      cap.textContent = text;
      tableWrap.appendChild(cap);
    });
    const table = document.createElement("table");
    table.className = "ev-table wb-table";
    sheet.rows.slice(0, ROW_CAP + 1).forEach((row, r) => {
      const tr = document.createElement("tr");
      for (const cell of row) {
        const td = document.createElement(r === 0 ? "th" : "td");
        td.textContent = cell === null || cell === undefined ? "" : String(cell);
        tr.appendChild(td);
      }
      table.appendChild(tr);
    });
    tableWrap.appendChild(table);
    if (sheet.rows.length > ROW_CAP + 1) {
      const more = document.createElement("p");
      more.className = "hint";
      more.textContent = `Showing ${ROW_CAP} of ${sheet.rows.length - 1} rows — the download has all of them.`;
      tableWrap.appendChild(more);
    }
  };
  const aiHeader = (sheet) => (sheet.rows?.[0] ?? []).some((h) => String(h).startsWith("✦ AI"));
  const anyAiSheet = wb.sheets.some(aiHeader);
  if (anyAiSheet) {
    const legend = document.createElement("p");
    legend.className = "hint";
    legend.style.padding = "0 16px";
    legend.innerHTML = 'Sheets marked <b style="color:var(--violet-700)">✦</b> carry the AI reuse-vs-rebuild verdicts, shown <i>next to</i> each engine verdict. The AI layer only annotates and refines — it never changes the deterministic Dangeometer grade, and every verdict passed your review gate.';
    wbBox.appendChild(legend);
  }
  wb.sheets.forEach((s, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = aiHeader(s) ? "wb-tab wb-tab-ai" : "wb-tab";
    b.textContent = aiHeader(s) ? `✦ ${s.name}` : s.name;
    b.addEventListener("click", () => showSheet(i));
    tabs.appendChild(b);
  });
  wbBox.appendChild(tabs);
  wbBox.appendChild(tableWrap);
  workbookPanel.appendChild(wbBox);


  // ---- The AI layer: one unmistakable zone for everything AI-powered ----
  if (onDeepPass) {
    const aiZone = document.createElement("details");
    aiZone.className = "ai-zone";
    // Expanded by default (SK: the judgment lane must be visible, not folded).
    aiZone.open = true;
    const zoneHead = document.createElement("summary");
    zoneHead.className = "ai-zone-head";
    const badge = document.createElement("span");
    badge.className = "ai-badge";
    badge.textContent = "✦ AI layer";
    const zoneTitle = document.createElement("b");
    zoneTitle.textContent = "Judgment on top of the evidence";
    const zoneSub = document.createElement("span");
    zoneSub.className = "hint";
    zoneSub.textContent = "Optional · your key or your own subscription · consent before every call · everything returns through your review";
    zoneHead.append(badge, zoneTitle, zoneSub);
    aiZone.appendChild(zoneHead);

    // Shared AI-busy lock: while any call runs, every call-triggering control is
    // disabled and a spinner shows — but downloads and the report/workbook tabs
    // stay usable so the wait isn't dead time (SK 2026-08-19).
    const aiControls = new Set();
    let aiBusy = false;
    const setAiBusy = (on, activeBtn) => {
      aiBusy = on;
      for (const c of aiControls) if (c !== activeBtn) c.disabled = on;
      aiZone.classList.toggle("ai-busy", on);
      if (activeBtn) {
        activeBtn.classList.toggle("btn-spinner", on);
        activeBtn.disabled = false; // keep the active one alive to show its spinner label
      }
    };

    const head = document.createElement("div");
    head.className = "subhead";
    head.textContent = "Deep pass — the Architecture Fitness Framework";
    aiZone.appendChild(head);

    const panel = document.createElement("div");
    panel.className = "connect-card";
    const ks = keyStatus();
    if (!ks.connected) {
      const p = document.createElement("p");
      p.append("The findings above are the deterministic rules floor. Connect your Claude key to run the fitness deep pass — per domain, with a consent gate before every call. ");
      const a = document.createElement("a");
      a.href = "#connect";
      a.textContent = "Connect Claude →";
      p.appendChild(a);
      panel.appendChild(p);
    } else {
      const intro = document.createElement("p");
      intro.className = "hint";
      intro.textContent = "Refines the rules-floor findings for a domain with architect judgment (over-engineering, wrong-tool, missed capabilities), then adversarially verifies them. You approve the exact payload and cost before each call.";
      panel.appendChild(intro);

      const modelRow = document.createElement("label");
      modelRow.className = "org-row";
      modelRow.textContent = "Model: ";
      const sel = document.createElement("select");
      sel.className = "model-select";
      for (const m of MODELS) {
        const o = document.createElement("option");
        o.value = m.id;
        o.textContent = `${m.label} — $${m.inputPerMTok}/$${m.outputPerMTok} per MTok`;
        if (m.id === DEFAULT_MODEL) o.selected = true;
        sel.appendChild(o);
      }
      modelRow.appendChild(sel);
      panel.appendChild(modelRow);
      aiControls.add(sel);

      const status = document.createElement("p");
      status.className = "hint";
      status.setAttribute("aria-live", "polite");

      const row = document.createElement("div");
      row.className = "downloads";
      for (const code of state.selectedDomains) {
        const b = document.createElement("button");
        const done = state.aiDomains.has(code);
        b.textContent = done ? `${code} ✓ re-run` : `Deep pass: ${code}`;
        aiControls.add(b);
        b.addEventListener("click", async () => {
          if (aiBusy) return;
          const label = b.textContent;
          setAiBusy(true, b);
          b.textContent = `${code} — working…`;
          try {
            await onDeepPass(code, sel.value, (msg) => { status.textContent = msg; });
          } catch (e) {
            status.textContent = `Error: ${e.message}`;
          } finally {
            setAiBusy(false, b);
            b.textContent = label;
          }
        });
        row.appendChild(b);
      }
      panel.appendChild(row);
      panel.appendChild(status);

      const spend = document.createElement("p");
      spend.className = "hint";
      const renderSpend = () => {
        const log = getLog();
        spend.textContent = log.length
          ? `Session AI spend: $${sessionSpend().toFixed(4)} across ${log.length} call(s) — full audit in runlog.json below.`
          : "No AI calls made this session.";
      };
      renderSpend();
      onLogChange(renderSpend);
      panel.appendChild(spend);
    }
    aiZone.appendChild(panel);

    // ---- Reuse-vs-rebuild verdicts: the crown column, two lanes ----
    const flagged = flaggedComponents(state.signals?.inventory ?? {});
    if (flagged.components.length) {
      const rh = document.createElement("div");
      rh.className = "subhead";
      rh.textContent = `Reuse-vs-rebuild verdicts — ${flagged.components.length} flagged component(s)`;
      aiZone.appendChild(rh);
      const rp = document.createElement("div");
      rp.className = "connect-card";
      const intro = document.createElement("p");
      intro.className = "hint";
      intro.textContent = "Per-component judgment: Reuse as-is · Validate then reuse · Rebuild clean — from the open rubric, grounded in each component's own census row and evidence. Two lanes, one judgment standard. No API key? Download the Judgment pack (.md) — the rubric, your census data, and instructions in one file — and paste it into the claude.ai plan you already have; verdicts come back through your approval either way.";
      rp.appendChild(intro);

      const laneBar = document.createElement("div");
      laneBar.className = "downloads";
      const packBtn = document.createElement("button");
      packBtn.textContent = "Judgment pack (.md) — use YOUR Claude/AI subscription";
      packBtn.addEventListener("click", () => downloadMD(`${state.org}-judgment-pack.md`, buildJudgmentPack(state, rubric)));
      laneBar.appendChild(packBtn);

      if (keyStatus().connected && onReuse) {
        const judgeBtn = document.createElement("button");
        judgeBtn.className = "primary";
        judgeBtn.textContent = `Judge in-app (BYOK) — ${flagged.components.length} component(s)`;
        laneBar.insertBefore(judgeBtn, packBtn);
        const rStatus = document.createElement("p");
        rStatus.className = "hint";
        rStatus.setAttribute("aria-live", "polite");
        const out = document.createElement("div");
        aiControls.add(judgeBtn);
        judgeBtn.addEventListener("click", async () => {
          if (aiBusy) return;
          const jlabel = judgeBtn.textContent;
          setAiBusy(true, judgeBtn);
          judgeBtn.textContent = `Judging ${flagged.components.length} component(s)…`;
          out.replaceChildren();
          try {
            const res = await onReuse((m) => { rStatus.textContent = m; });
            if (res.cancelled) { rStatus.textContent = "Cancelled."; return; }
            if (res.error) { rStatus.textContent = `Reuse pass failed: ${res.error}`; return; }
            rStatus.textContent = `${res.verdicts.length} verdict(s), ${res.skipped.length} skipped. Review below — nothing is applied until you approve.`;
            const list = document.createElement("div");
            for (const v of res.verdicts) {
              const row = document.createElement("p");
              row.className = "reuse-row";
              const b = document.createElement("b");
              b.textContent = `${v.verdict === "Reuse as-is" ? "✅" : v.verdict === "Rebuild clean" ? "🔴" : "🟡"} ${v.verdict} — ${v.component} (${v.kind}). `;
              row.append(b, v.rationale + (v.conditions ? ` Conditions: ${v.conditions}` : ""));
              list.appendChild(row);
            }
            for (const sk of res.skipped) {
              const row = document.createElement("p");
              row.className = "hint";
              row.textContent = `◌ skipped ${sk.component} — ${sk.reason}`;
              list.appendChild(row);
            }
            const approveBar = document.createElement("div");
            approveBar.className = "downloads";
            const ok = document.createElement("button");
            ok.className = "primary";
            ok.textContent = "Approve — write verdicts into the census";
            ok.addEventListener("click", async () => {
              await onReuseApply(res.verdicts);
              const nAI = res.verdicts.length;
              out.replaceChildren();
              const done = document.createElement("div");
              done.className = "reuse-done";
              done.innerHTML =
                `<p><b>✦ ${nAI} reuse verdict${nAI === 1 ? "" : "s"} written into the census.</b></p>`
                + '<p class="hint">Where to see them: open <b>The Workbook</b> tab — the sheets marked <b style="color:var(--violet-700)">✦</b> now carry two new columns beside each engine verdict — <b>✦ AI — Reuse Decision</b> and <b>✦ AI — Rationale / Conditions</b>. The <b>Full Report</b> inventory shows the same, and both re-download with the verdicts baked in.</p>';
              const again = document.createElement("div");
              again.className = "downloads";
              const wbBtn = document.createElement("button");
              wbBtn.className = "primary";
              wbBtn.textContent = "Open The Workbook →";
              wbBtn.addEventListener("click", () => tabW.click());
              const retry = document.createElement("button");
              retry.className = "ghost";
              retry.textContent = "Re-run the reuse pass";
              retry.addEventListener("click", () => { out.replaceChildren(); rStatus.textContent = ""; judgeBtn.click(); });
              again.append(wbBtn, retry);
              done.appendChild(again);
              out.appendChild(done);
              rStatus.textContent = "";
            });
            const nope = document.createElement("button");
            nope.className = "ghost";
            nope.textContent = "Discard";
            nope.addEventListener("click", () => { out.replaceChildren(); rStatus.textContent = "Discarded — nothing was applied."; });
            approveBar.append(ok, nope);
            out.append(list, approveBar);
          } finally {
            setAiBusy(false, judgeBtn);
            judgeBtn.textContent = jlabel;
          }
        });
        rp.append(laneBar, rStatus, out);
      } else {
        const noKey = document.createElement("p");
        noKey.className = "hint";
        noKey.append("The in-app lane (with consent gates) needs a connected API key — or skip the key entirely: the judgment pack runs the identical rubric on the claude.ai plan you already have.");
        rp.append(laneBar, noKey);
      }
      aiZone.appendChild(rp);
    }
    toolkitPanel.appendChild(aiZone);

    // Transparency: rejected findings + coverage gaps
    if (state.rejected.length || state.coverageGaps.length) {
      const th = document.createElement("div");
      th.className = "subhead";
      th.textContent = "Challenged & rejected (transparency log)";
      toolkitPanel.appendChild(th);
      const list = document.createElement("div");
      list.className = "connect-card";
      for (const r of state.rejected) {
        const p = document.createElement("p");
        p.className = "hint";
        p.textContent = `✗ [${r.verdict}] ${r.title} — ${r.reason}`;
        list.appendChild(p);
      }
      for (const g of state.coverageGaps) {
        const p = document.createElement("p");
        p.className = "hint";
        p.textContent = `◌ coverage gap [${g.check}] — ${g.why}`;
        list.appendChild(p);
      }
      toolkitPanel.appendChild(list);
    }
  }


  const hint = document.createElement("p");
  hint.className = "hint";
  hint.textContent = "Preview below is byte-identical to the downloaded report — self-contained, offline-safe, shareable. Keep findings.json to enable delta on your next run.";
  reportPanel.appendChild(hint);

  // Preview = the real template loaded as a same-origin document (so its
  // inline render script is NOT governed by this page's strict CSP — srcdoc
  // would inherit it), fed the exact run data via postMessage. Sandboxed:
  // scripts only, opaque origin, no access back to this page or storage.
  const frame = document.createElement("iframe");
  frame.className = "report-frame";
  frame.setAttribute("sandbox", "allow-scripts");
  frame.src = "templates/report-template.html";
  frame.addEventListener("load", () => {
    frame.contentWindow.postMessage({ type: "orgspark-report", ...reportData }, "*");
  });
  reportPanel.appendChild(frame);
}
