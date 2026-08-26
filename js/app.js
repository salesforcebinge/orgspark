// orgspark app controller — the step flow:
//   1 Get Data → 2 Upload → 3 Inventory & Scope → 4 Results
// FREE mode: parsers (worker) → rules assessor → Dangeometer → report. No AI,
// no network beyond fetching the app's own static files.

import { state, loadConfig, saveSession, restoreSession } from "./store.js";
import { getLog, restoreLog } from "./ai/run-log.js";
import { fromDataTransfer, fromInput, detectEnvelope } from "./ingest/file-intake.js";
import { buildCoverage } from "./assess/coverage.js";
import { assess } from "./assess/rules-assessor.js";
import { build as buildScorecard } from "./assess/scorecard.js";
import { build as buildDelta } from "./assess/delta.js";
import { buildReportHtml, buildReportData } from "./assess/build-report.js";
import { renderInventory } from "./ui/inventory-view.js";
import { renderResults } from "./ui/report-view.js";
import { renderReview, applyReview } from "./ui/review-gate.js";
import { buildPackageXml, buildScript, OPTIONS } from "../scripts/handout.js";
import { download } from "./ui/download.js";
import { getKey, setKey, clearKey, isRemembered, keyStatus } from "./ai/key-store.js";
import { renderOrgConnect } from "./ui/org-connect.js";
import { getAuth, redirectUri } from "./sf/oauth.js";
import { mergeEnvelopes } from "./ingest/signals.js";
import { SUPPORTED_QUERY_IDS } from "./ingest/query.js";
import { initFlowMap } from "./ui/flow-map.js";

const $ = (id) => document.getElementById(id);
const steps = ["upload", "scope", "review", "results"];
const pages = ["assess", "get-data", "connect", "guide", "how", "about"];

function gotoPage(page) {
  if (!pages.includes(page)) page = "assess";
  for (const p of pages) $(`page-${p}`).hidden = p !== page;
  document.querySelectorAll("#pagenav a").forEach((a) =>
    a.classList.toggle("active", a.dataset.page === page));
  window.scrollTo(0, 0);
}

// The stepper is honest navigation: a step you've earned this session stays
// one click away (results survive page-hopping); an unearned step is disabled —
// you can return to results, never skip to them.
const STEP_HINT = {
  scope: "Runs after evidence is loaded",
  review: "Runs after the free assessment",
  results: "Opens after the review gate",
};
// Snapshot the run log alongside state on every save.
function persist() {
  state.runLog = getLog();
  saveSession();
}

function refreshStepper() {
  const earned = {
    upload: true,
    scope: !!state.signals,
    review: !!(state.draftFindings || state.findings),
    results: !!state.findings,
  };
  for (const s of steps) {
    const b = $(`nav-${s}`);
    b.disabled = !earned[s];
    b.title = earned[s] ? "" : STEP_HINT[s] ?? "";
  }
}

function goto(step) {
  for (const s of steps) {
    $(`step-${s}`).hidden = s !== step;
    $(`nav-${s}`).classList.toggle("active", s === step);
  }
  refreshStepper();
  persist();
  gotoPage("assess");
  location.hash = "assess";
}

function setStatus(msg) {
  $("upload-status").textContent = msg;
}

// ---- Step 1: Get Data ----
const OPTION_TAGS = {
  full: "recommended · needs sf CLI",
  sarif: "code lens · CLI + plugin",
  orgcheck: "no CLI needed",
};

function renderGetData(config) {
  const list = $("options");
  list.replaceChildren();

  // Accordion controls: one path open at a time, expand-all for the curious.
  const ctrl = document.createElement("div");
  ctrl.className = "ev-controls";
  const ctrlHint = document.createElement("span");
  ctrlHint.className = "hint";
  ctrlHint.textContent = "Three read-only paths — pick the one that fits.";
  const expandBtn = document.createElement("button");
  expandBtn.type = "button";
  expandBtn.className = "ghost";
  ctrl.append(ctrlHint, expandBtn);
  list.appendChild(ctrl);

  const cards = [];
  let bulk = false;
  const syncExpandLabel = () => {
    expandBtn.textContent = cards.every((c) => c.open) ? "Collapse all" : "Expand all";
  };
  expandBtn.addEventListener("click", () => {
    const openAll = !cards.every((c) => c.open);
    bulk = true;
    for (const c of cards) c.open = openAll;
    // toggle events are queued async — release the guard AFTER they've run.
    setTimeout(() => { bulk = false; syncExpandLabel(); }, 0);
  });

  let num = 0;
  for (const opt of OPTIONS) {
    num += 1;
    const d = document.createElement("details");
    d.className = "ev-option";
    // Accordions load collapsed by default — long text otherwise forces a scroll.
    d.addEventListener("toggle", () => {
      if (!bulk && d.open) {
        bulk = true;
        for (const c of cards) if (c !== d) c.open = false;
        setTimeout(() => { bulk = false; syncExpandLabel(); }, 0);
      }
      syncExpandLabel();
    });
    const sm = document.createElement("summary");
    const n = document.createElement("span");
    n.className = "start-num";
    n.textContent = String(num);
    const title = document.createElement("b");
    title.textContent = opt.label.split(" — ")[0].replace(" (recommended)", "");
    const tag = document.createElement("span");
    tag.className = "ev-tag";
    tag.textContent = OPTION_TAGS[opt.key] ?? "";
    sm.append(n, title, tag);
    d.appendChild(sm);
    const body = document.createElement("div");
    body.className = "ev-body";
    for (const [k, v] of [["What you run", opt.what], ["What it feeds", opt.why], ["Prereqs", opt.prereqs]]) {
      const lb = document.createElement("b");
      lb.className = "ev-label";
      lb.textContent = k;
      const p = document.createElement("p");
      p.textContent = v;
      body.append(lb, p);
    }
    d.appendChild(body);
    cards.push(d);
    if (opt.key === "full") {
      const ro = document.createElement("p");
      ro.className = "hint";
      ro.textContent = "Read-only guarantee: the script only retrieves and queries. Review it before running — that's the point of handing it to you. Run it against a sandbox where you can, and never against an org you don't own without written authorization.";
      body.appendChild(ro);
      const row = document.createElement("div");
      row.className = "downloads";
      const b1 = document.createElement("button");
      b1.textContent = "Download get-orgspark-data.sh";
      b1.addEventListener("click", () => download("get-orgspark-data.sh", buildScript(config.manifest), "text/x-shellscript"));
      const b2 = document.createElement("button");
      b2.textContent = "Download package.xml";
      b2.addEventListener("click", () => download("package.xml", buildPackageXml(config.manifest), "text/xml"));
      row.append(b1, b2);
      body.appendChild(row);

      // Curiosity, not furniture: what's inside package.xml lives behind a
      // Salesforce-style help icon — hover to peek, gone when you move away.
      const coreTypes = (config.manifest.metadata ?? []).filter((t) => t.tier === "core").map((t) => t.type).sort();
      const helpWrap = document.createElement("span");
      helpWrap.className = "help-wrap";
      const helpIcon = document.createElement("button");
      helpIcon.type = "button";
      helpIcon.className = "help-icon";
      helpIcon.setAttribute("aria-label", "What's inside package.xml");
      helpIcon.textContent = "ⓘ";
      const pop = document.createElement("div");
      pop.className = "help-pop";
      const popTitle = document.createElement("b");
      popTitle.textContent = `Inside package.xml — ${coreTypes.length} curated types, wildcard members, API v67`;
      pop.appendChild(popTitle);
      const ul = document.createElement("ul");
      for (const t of coreTypes) {
        const li = document.createElement("li");
        li.textContent = t;
        ul.appendChild(li);
      }
      pop.appendChild(ul);
      const popNote = document.createElement("p");
      popNote.textContent = "The safe curated floor. The script goes further: it describes your org and builds package-discovered.xml from every type it actually has — run ./get-orgspark-data.sh discover to stop right after that and retrieve it yourself.";
      pop.appendChild(popNote);
      helpWrap.append(helpIcon, pop);
      row.appendChild(helpWrap);
    }
    list.appendChild(d);
  }
  syncExpandLabel();
}

// Demo: load the bundled sample org through the EXACT same path as a real
// drag-drop (File objects → worker → parsers) — a product feature that is
// also the end-to-end test harness.
const SAMPLE_FILES = [
  "sample-code-analyzer.sarif.json",
  "sample-orgcheck.csv",
  "metadata/flows/OrderFlow.flow",
  "metadata/objects/CustomThing__c.object",
  "metadata/objects/Contact_Record__c/fields/FirstName__c.field",
  "metadata/objects/Contact_Record__c/fields/LastName__c.field",
  "metadata/objects/Contact_Record__c/fields/Email__c.field",
  "metadata/objects/Contact_Record__c/fields/Phone__c.field",
  "metadata/objects/Contact_Record__c/fields/MailingCity__c.field",
  "metadata/objects/Contact_Record__c/fields/Legacy_Id__c.field",
  "metadata/objects/Contact_Record__c/validationRules/Require_Email.validationRule",
  "metadata/objects/Contact_Record__c/validationRules/Require_Phone.validationRule",
  "metadata/flows/ContactRecordSync.flow",
  "metadata/permissionsets/PowerUser.permissionset",
  "metadata/profiles/Sales_Rep.profile",
  "metadata/profiles/System_Administrator.profile",
  "metadata-types.json",
  "metadata/aura/legacyWidget/legacyWidget.cmp",
  "metadata/bots/OrderConcierge/OrderConcierge.bot",
  "metadata/bots/PilotBotNobodyShipped/PilotBotNobodyShipped.bot",
  "metadata/classes/GoodOrderService.cls",
  "metadata/classes/GoodOrderServiceTest.cls",
  "metadata/classes/LegacyBillingBatch.cls",
  "metadata/flows/AccountAutoFlow.flow",
  "metadata/flows/AccountRegionFlow.flow",
  "metadata/flows/DraftIdeaFlow.flow",
  "metadata/flows/OldLeadProcess.flow",
  "metadata/genAiFunctions/AbandonedAction/AbandonedAction.genAiFunction",
  "metadata/genAiFunctions/CheckOrderStatus/CheckOrderStatus.genAiFunction",
  "metadata/genAiPlannerBundles/SupportAgent/SupportAgent.genAiPlannerBundle",
  "metadata/genAiPlugins/ExperimentTopic.genAiPlugin",
  "metadata/genAiPlugins/OrderStatus.genAiPlugin",
  "metadata/layouts/Account-Lean Layout.layout",
  "metadata/layouts/Case-Busy Layout.layout",
  "metadata/layouts/Opportunity-Mega Layout.layout",
  "metadata/lwc/orderCard/orderCard.html",
  "metadata/lwc/orderCard/orderCard.js",
  "metadata/objects/Account/fields/Score1__c.field",
  "metadata/objects/Account/validationRules/Require_Industry.validationRule",
  "metadata/objects/Case/fields/C10__c.field",
  "metadata/objects/Case/fields/C11__c.field",
  "metadata/objects/Case/fields/C12__c.field",
  "metadata/objects/Case/fields/C1__c.field",
  "metadata/objects/Case/fields/C2__c.field",
  "metadata/objects/Case/fields/C3__c.field",
  "metadata/objects/Case/fields/C4__c.field",
  "metadata/objects/Case/fields/C5__c.field",
  "metadata/objects/Case/fields/C6__c.field",
  "metadata/objects/Case/fields/C7__c.field",
  "metadata/objects/Case/fields/C8__c.field",
  "metadata/objects/Case/fields/C9__c.field",
  "metadata/objects/Case/validationRules/Case_Rule_1.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_10.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_11.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_2.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_3.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_4.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_5.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_6.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_7.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_8.validationRule",
  "metadata/objects/Case/validationRules/Case_Rule_9.validationRule",
  "metadata/sharingRules/Case.sharingRules",
  "metadata/triggers/AccountAfter.trigger",
  "metadata/triggers/AccountBefore.trigger",
  "metadata/triggers/CaseTrigger.trigger",
  "queries/admin_users.csv",
  "queries/apex_chars_classes.csv",
  "queries/apex_chars_triggers.csv",
  "queries/apex_coverage.csv",
  "queries/async_runs.csv",
  "queries/audit_trail.csv",
  "queries/cmdt_types.csv",
  "queries/custom_objects_map.csv",
  "queries/custom_settings.csv",
  "queries/custom_tabs.csv",
  "queries/dashboards.csv",
  "queries/duplicate_rules.csv",
  "queries/field_inventory.csv",
  "queries/flex_queue.csv",
  "queries/global_value_sets.csv",
  "queries/installed_packages.csv",
  "queries/matching_rules.csv",
  "queries/muting_permsets.csv",
  "queries/named_credentials.csv",
  "queries/networks.csv",
  "queries/org_limits.json",
  "queries/owd.csv",
  "queries/permsets_perms.csv",
  "queries/profile_owned.csv",
  "queries/profile_user_counts.csv",
  "queries/profiles_perms.csv",
  "queries/psa_counts.csv",
  "queries/psg_assign_counts.csv",
  "queries/psg_components.csv",
  "queries/psgs.csv",
  "queries/psl_licenses.csv",
  "queries/record_counts.json",
  "queries/record_types.csv",
  "queries/release_updates.csv",
  "queries/remote_sites.csv",
  "queries/role_hierarchy.csv",
  "queries/scheduled_jobs.csv",
  "queries/scontrols.csv",
  "queries/sharing_sets.csv",
  "queries/sites.csv",
  "queries/stale_users.csv",
  "queries/static_resources.csv",
  "queries/user_licenses.csv",
  "queries/vf_pages.csv",
  "queries/workflow_rules.csv",
];
async function loadSampleData() {
  setStatus("Loading sample org…");
  state.org = "SAMPLE-ORG";
  const pairs = await Promise.all(SAMPLE_FILES.map(async (p) => {
    const text = await fetch(`fixtures/${p}`).then((r) => r.text());
    return { path: `sample-input/${p}`, file: new File([text], p.split("/").pop()) };
  }));
  await handleFiles(pairs);
}

// ---- Org connect: fetch live setup vitals and merge with any uploads ----
// Once an org is connected, the action comes to the user: a banner right on
// the landing step. One click discloses the exact read-only call count, the
// next click runs. No hunting across pages.
function refreshOrgAffordances() {
  const banner = $("live-banner");
  if (!banner) return;
  const auth = getAuth();
  banner.hidden = !auth;
  banner.replaceChildren();
  if (!auth) return;
  banner.className = "live-banner";

  const line = document.createElement("p");
  const dot = document.createElement("span");
  dot.textContent = "🟢 ";
  const dom = document.createElement("b");
  dom.textContent = auth.myDomain.replace(/^https:\/\//, "");
  line.append(dot, dom, " is connected — assess it live, nothing to upload.");
  banner.appendChild(line);

  const bar = document.createElement("div");
  bar.className = "downloads";
  const deepBtn = document.createElement("button");
  deepBtn.className = "primary";
  deepBtn.textContent = "Run live scan — code, flows, vitals & setup census (read-only)";
  const vitalsBtn = document.createElement("button");
  vitalsBtn.textContent = "Vitals only (quick pulse)";
  bar.append(deepBtn, vitalsBtn);
  banner.appendChild(bar);
  const note = document.createElement("p");
  note.className = "hint";
  note.textContent = "Live scan covers Apex, triggers, flows, validation rules, record volumes (counts only), Agentforce agents & bots (if your org has them) + the full setup census. Code Analyzer depth, sharing-rule XML and agent graph checks still need the Evidence script — the coverage map will say so honestly.";
  banner.appendChild(note);

  const bannerProgress = () => {
    banner.replaceChildren();
    const line = document.createElement("p");
    line.setAttribute("aria-live", "polite");
    const txt = document.createElement("b");
    txt.textContent = "⏳ Starting…";
    line.appendChild(txt);
    banner.appendChild(line);
    return (m, isError) => {
      txt.textContent = (isError ? "❌ " : "⏳ ") + m;
      setStatus(m);
      if (isError) {
        const back = document.createElement("button");
        back.className = "ghost";
        back.textContent = "← Back";
        back.addEventListener("click", refreshOrgAffordances);
        banner.appendChild(back);
      }
    };
  };
  vitalsBtn.addEventListener("click", () => runLive({ deep: false, onProgress: bannerProgress() }));
  deepBtn.addEventListener("click", async () => {
    deepBtn.disabled = true;
    vitalsBtn.disabled = true;
    setStatus("Counting what a live scan would fetch…");
    try {
      const { deepScanCounts } = await import("./sf/deep-scan.js");
      const c = await deepScanCounts();
      banner.replaceChildren();
      const p = document.createElement("p");
      const capNote = c.flows > c.flowsFetched ? ` (first ${c.flowsFetched} of ${c.flows} flows — per-flow API cost)` : "";
      p.append(`Live scan will read: ${Math.min(c.classes, c.classCap)} Apex classes, ${c.triggers} triggers, ${c.flowsFetched} active flows${capNote}, ${c.vrs} validation rules + the setup census (Experience Cloud, profiles & permission sets, VF, static resources, endpoints, data-integrity rules, workflow rules, CMDTs) — about ${c.calls} read-only API calls. Nothing is written, nothing leaves this tab.`);
      banner.appendChild(p);
      const bar2 = document.createElement("div");
      bar2.className = "downloads";
      const go = document.createElement("button");
      go.className = "primary";
      go.textContent = "Start the live scan";
      const cancel = document.createElement("button");
      cancel.className = "ghost";
      cancel.textContent = "Cancel";
      bar2.append(go, cancel);
      banner.appendChild(bar2);
      cancel.addEventListener("click", refreshOrgAffordances);
      go.addEventListener("click", () => runLive({ deep: true, onProgress: bannerProgress() }));
      setStatus("");
    } catch (e) {
      setStatus(`Count failed: ${e.message}`);
      refreshOrgAffordances();
    }
  });
}

async function runLive({ deep, onProgress }) {
  const progress = onProgress ?? setStatus;
  const config = await loadConfig();
  const auth = getAuth();
  // A live scan assesses THE CONNECTED ORG. The bundled sample is a demo,
  // never evidence — it must not blend into (or label) a real org's results.
  if (state.org === "SAMPLE-ORG") {
    Object.assign(state, {
      files: [], signals: null, uploadEnvelope: null, liveRan: false,
      priorFindings: null, coverage: null,
      selectedDomains: null, draftFindings: null, findings: null,
      scorecard: null, delta: null, rejected: [], coverageGaps: [],
      aiDomains: new Set(),
    });
    setStatus("Sample results cleared — assessing the connected org fresh.");
  } else {
    // Same-session script evidence still merges in (the intended complement),
    // but downstream artifacts always rebuild: the review gate re-runs on the
    // new evidence, never on a previous run's approvals.
    Object.assign(state, {
      draftFindings: null, findings: null, scorecard: null, delta: null,
      rejected: [], coverageGaps: [], aiDomains: new Set(),
    });
  }
  if (auth?.myDomain) state.org = auth.myDomain.replace(/^https:\/\//, "");
  const { fetchVitals } = await import("./sf/vitals.js");
  progress(deep ? "Live scan starting…" : "Fetching setup vitals from the connected org…");
  try {
    // Re-scan semantics: every live scan rebuilds from the pre-live baseline
    // (uploaded evidence, if any) + FRESH org calls — never from a previous
    // merged result, which would duplicate signals and preserve stale rows.
    if (!state.liveRan) {
      // Only PRE-live evidence can be the baseline. The meta.live marker
      // guards against any envelope a live scan already contributed to
      // (e.g. restored from an older snapshot) posing as uploaded evidence.
      state.uploadEnvelope = state.signals && !state.signals.meta?.live ? state.signals : null;
    }
    state.liveRan = true;
    const envs = [];
    if (deep) {
      const { runDeepScan } = await import("./sf/deep-scan.js");
      envs.push(await runDeepScan(state.org, progress));
    }
    envs.push(await fetchVitals(config.manifest, state.org, progress));
    const merged = state.uploadEnvelope ? [state.uploadEnvelope, ...envs] : envs;
    state.signals = mergeEnvelopes(merged, state.org);
    state.signals.meta.live = true;
    const warnCount = envs.reduce((a, e) => a + (e.warnings?.length ?? 0), 0);
    progress(`Live ${deep ? "scan" : "vitals"} merged: ${state.signals.signals.length} total signals from ${state.signals.meta.sources.join(", ")}${warnCount ? ` (${warnCount} notes)` : ""}.`);
    state.coverage = buildCoverage(state.signals, config.checks, config.taxonomy);
    state.selectedDomains = null;
    renderInventory($("scope-body"), state, runFree);
    goto("scope");
  } catch (e) {
    if (onProgress) onProgress(`Live fetch failed: ${e.message}`, true);
    else { setStatus(`Live fetch failed: ${e.message}`); refreshOrgAffordances(); }
  }
}

// ---- Step 2: Upload ----
async function handleFiles(pairs) {
  if (!pairs.length) return;
  // Loose JSON files might be a previous run's artifacts (resume / delta).
  const rest = [];
  for (const p of pairs) {
    if (p.path.toLowerCase().endsWith(".json") && !p.path.includes("/") && !/sarif/i.test(p.path)) {
      try {
        const doc = JSON.parse(await p.file.text());
        const kind = detectEnvelope(doc);
        if (kind === "signals") {
          state.signals = doc;
          state.uploadEnvelope = null;
          state.liveRan = false;
          setStatus(`Resumed from ${p.path}: ${doc.signals.length} signals.`);
          continue;
        }
        if (kind === "findings") {
          state.priorFindings = doc;
          saveSession(); // survives a refresh even before any step transition
          setStatus(`Prior findings loaded from ${p.path} — delta enabled.`);
          continue;
        }
        rest.push(p);
      } catch {
        rest.push(p);
      }
    } else {
      rest.push(p);
    }
  }
  if (rest.length) {
    setStatus(`Parsing ${rest.length} file(s)…`);
    const worker = new Worker(new URL("./ingest/parser-worker.js", import.meta.url), { type: "module" });
    const envelope = await new Promise((resolve, reject) => {
      worker.onmessage = (ev) => {
        if (ev.data.type === "progress") setStatus(`Reading files… ${ev.data.read}/${ev.data.total}`);
        else if (ev.data.type === "done") resolve(ev.data.envelope);
        else reject(new Error(ev.data.message));
      };
      worker.postMessage({ files: rest, org: state.org });
    }).finally(() => worker.terminate());
    state.signals = envelope;
    state.uploadEnvelope = null;
    state.liveRan = false;
    const warn = envelope.warnings?.length ? ` (${envelope.warnings.length} notes)` : "";
    setStatus(`Parsed: ${envelope.signals.length} signals from ${envelope.meta.sources.join(", ")}${warn}.`);
  }
  if (state.signals) {
    const config = await loadConfig();
    state.coverage = buildCoverage(state.signals, config.checks, config.taxonomy);
    state.selectedDomains = null;
    renderInventory($("scope-body"), state, runFree);
    goto("scope");
  }
}

// ---- Step 4: Run + AI deep pass ----
const RANK = { Low: 1, Medium: 2, High: 3 };
const PRI = { P1: 0, P2: 1, P3: 2 };

// The review gate is mandatory: the report renders only from approved findings.
function enterReview() {
  renderReview($("review-body"), state, async (killedIds) => {
    const { approved, rejected } = applyReview(state.draftFindings.findings, killedIds);
    state.findings = { ...state.draftFindings, findings: approved };
    state.rejected = [...state.rejected, ...rejected];
    await renderReport();
  });
  goto("review");
}

async function renderReport() {
  if (!state.findings) { enterReview(); return; } // gate: no unreviewed report
  const config = await loadConfig();
  state.delta = state.priorFindings ? buildDelta(state.findings, state.priorFindings) : null;
  const template = await fetch("templates/report-template.html").then((r) => r.text());
  const inventory = state.signals?.inventory ?? null;
  const reportHtml = buildReportHtml(template, state.findings, state.scorecard, state.delta, config.taxonomy, inventory);
  const reportData = buildReportData(state.findings, state.scorecard, state.delta, config.taxonomy, inventory);
  renderResults($("results-body"), state, reportHtml, reportData, {
    onDeepPass: handleDeepPass,
    rubric: config.reuse,
    onReuse: async (onStatus) => {
      const { runReusePass } = await import("./ai/reuse-pass.js");
      const { DEFAULT_MODEL } = await import("./ai/client.js");
      return runReusePass({
        inventory: state.signals?.inventory ?? {},
        signals: state.signals?.signals ?? [],
        rubric: config.reuse,
        org: state.org,
        model: DEFAULT_MODEL,
        onStatus,
      });
    },
    onReuseApply: async (verdicts) => {
      const { applyVerdicts } = await import("./ai/reuse-pass.js");
      const applied = applyVerdicts(state.signals?.inventory ?? {}, verdicts);
      setStatus(`${applied} reuse verdict(s) written into the census — workbook and preview updated.`);
      persist();
      await renderReport();
    },
  });
  goto("results");
}

async function runFree() {
  const config = await loadConfig();
  const sel = state.selectedDomains;
  const scoped = {
    meta: { ...state.signals.meta, org: state.org },
    signals: state.signals.signals.filter((s) => sel.has(s.domain)),
  };
  state.draftFindings = assess(scoped);
  state.findings = null; // must pass the review gate
  const fullCard = buildScorecard({ ...state.signals, meta: scoped.meta }, config.scorecard);
  state.scorecard = { ...fullCard, metrics: fullCard.metrics.filter((m) => !m.domain || sel.has(m.domain)) };
  state.rejected = [];
  state.coverageGaps = [];
  state.aiDomains = new Set();
  enterReview();
}

async function handleDeepPass(domainCode, model, onStatus) {
  const config = await loadConfig();
  const { runDeepPass } = await import("./ai/deep-pass.js");
  const result = await runDeepPass({
    domainCode, config,
    signalsDoc: { ...state.signals, meta: { ...state.signals.meta, org: state.org } },
    scorecard: state.scorecard, org: state.org, model, onStatus,
  });
  if (result.cancelled) { onStatus("Cancelled — nothing was sent."); return; }
  if (result.error && !result.findings) { onStatus(`Could not complete: ${result.error}`); return; }

  // AI findings replace this domain's findings in a NEW DRAFT — which must
  // pass the review gate again before the report re-renders.
  const others = state.findings.findings.filter((f) => f.domain !== domainCode);
  const merged = [...others, ...(result.findings ?? [])];
  merged.sort((a, b) => (PRI[a.priority] - PRI[b.priority]) || (RANK[b.risk] - RANK[a.risk]));
  state.draftFindings = {
    ...state.findings,
    meta: { ...state.findings.meta, assessor: "rules+ai" },
    findings: merged,
  };
  state.findings = null;
  state.rejected = [...state.rejected, ...(result.rejected ?? [])];
  state.coverageGaps = [...state.coverageGaps, ...(result.coverageGaps ?? [])];
  state.aiDomains.add(domainCode);
  persist();
  if (result.unverified) onStatus(`${domainCode}: merged but UNVERIFIED (verifier skipped/failed) — review again.`);
  enterReview();
}

// ---- Connect page ----
// Connected state is visually loud: purple-tinted card, red disconnect, and
// the pre-connect guidance gets out of the way (it did its job).
function syncConnectStates() {
  const keyOn = keyStatus().connected;
  const orgOn = !!getAuth();
  document.querySelectorAll(".claude-extra").forEach((el) => { el.hidden = keyOn; });
  document.querySelectorAll(".org-extra").forEach((el) => { el.hidden = orgOn; });
  const cc = $("claude-connected");
  cc.hidden = !keyOn;
  if (keyOn) {
    const k = getKey() ?? "";
    $("cc-key").textContent = k ? `${k.slice(0, 10)}…${k.slice(-4)} — sent only to api.anthropic.com` : "connected";
    $("cc-storage").textContent = isRemembered()
      ? "remembered on this device (localStorage) — Forget key removes it"
      : "this tab only — gone when the tab closes";
    $("cc-go").textContent = state.findings
      ? "Open the deep pass (Results) →"
      : "Assess your org first — then the deep pass unlocks →";
  }
  // Accordion headers carry the status; connected sections are compact so they
  // stay open, unconnected (tall, guidance-heavy) sections collapse to a row.
  const chip = (id, on) => {
    const el = $(id);
    el.textContent = on ? "🟢 connected" : "not connected";
    el.classList.toggle("ev-tag-on", on);
  };
  chip("claude-chip", keyOn);
  chip("org-chip", orgOn);
  $("claude-acc").classList.toggle("connected", keyOn);
  $("org-acc").classList.toggle("connected", orgOn);
  // Collapsed by default; auto-expand only the connection that's actually active.
  $("claude-acc").open = keyOn;
  $("org-acc").open = orgOn;
}

function renderConnect() {
  const refresh = () => {
    const st = keyStatus();
    $("key-status").textContent = st.label;
    $("key-status").style.color = st.connected ? "var(--good)" : "";
    $("key-remember").checked = isRemembered();
    syncConnectStates();
  };
  $("key-input").addEventListener("input", () => $("key-input").classList.remove("input-error"));
  $("key-save").addEventListener("click", () => {
    const v = $("key-input").value.trim();
    if (!v.startsWith("sk-ant-")) {
      $("key-input").classList.add("input-error");
      $("key-input").focus();
      $("key-status").textContent = "That doesn't look like an Anthropic key (expected sk-ant-…). Nothing saved.";
      $("key-status").style.color = "var(--bad)";
      return;
    }
    setKey(v, $("key-remember").checked);
    $("key-input").value = "";
    refresh();
  });
  $("key-clear").addEventListener("click", () => { clearKey(); refresh(); });
  $("cc-go").addEventListener("click", () => {
    location.hash = "assess";
    goto(state.findings ? "results" : "upload");
  });
  refresh();

  // Org connect (Salesforce) — form/status panel + dynamic callback URL in the guide
  $("cb-url").textContent = redirectUri();
  renderOrgConnect($("org-connect-ui"), () => { refreshOrgAffordances(); syncConnectStates(); });
  syncConnectStates();
  // Self-truthful query list: only queries that actually produce signals.
  loadConfig().then((c) => {
    $("vitals-list").textContent = (c.manifest.queries ?? [])
      .filter((q) => SUPPORTED_QUERY_IDS.includes(q.id))
      .map((q) => q.id.replaceAll("_", " ")).join(", ");
  });
}

// ---- wiring ----
async function init() {
  const config = await loadConfig();
  renderGetData(config);
  renderConnect();

  for (const s of steps) {
    $(`nav-${s}`).addEventListener("click", () => goto(s));
  }
  const flow = initFlowMap({
    canvas: $("flow-canvas"),
    svg: $("flow-svg"),
    detail: $("flow-detail"),
    tourBar: document.querySelector(".flow-controls"),
  });
  const route = () => {
    const page = location.hash.replace("#", "") || "assess";
    gotoPage(page);
    // Connectors need real geometry — redraw once the page is actually visible.
    if (page === "how") requestAnimationFrame(() => flow.redraw());
  };
  window.addEventListener("hashchange", route);
  route();

  const drop = $("dropzone");
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", async (e) => {
    e.preventDefault();
    drop.classList.remove("over");
    handleFiles(await fromDataTransfer(e.dataTransfer));
  });
  $("file-input").addEventListener("change", (e) => handleFiles(fromInput(e.target)));
  $("dir-input").addEventListener("change", (e) => handleFiles(fromInput(e.target)));
  $("sample-btn").addEventListener("click", loadSampleData);
  $("sample-card").addEventListener("click", loadSampleData);
  refreshOrgAffordances();

  for (const s of steps) $(`step-${s}`).hidden = s !== "upload";
  $("nav-upload").classList.add("active");
  refreshStepper();

  // A refresh or browser tab-discard is not a lost run: rehydrate this tab's
  // snapshot and land on the furthest step the session had earned.
  if (restoreSession()) {
    if (state.runLog) restoreLog(state.runLog);
    if (state.signals) state.coverage = buildCoverage(state.signals, config.checks, config.taxonomy);
    setStatus(`Restored this tab's session — ${state.org}: ${state.signals?.signals.length ?? 0} signals.`);
    if (state.signals) renderInventory($("scope-body"), state, runFree);
    if (state.findings) await renderReport();
    else if (state.draftFindings) enterReview();
    else if (state.signals) goto("scope");
  }
}

init();
