// SANDBOX PROTOTYPE — a quiet, dismissible corner nudge pointing first-time
// visitors at the bundled sample. Self-contained: injects its own styles +
// element, self-initializes on import. NOT wired into prod.
//
// Rules (SK): subtle, corner-only, one-time (per session), instantly
// dismissible, never on Assess, and NEVER while an assessment/report is in
// flight (don't nag someone mid-workflow).

import { state, subscribe } from "../store.js";

const NUDGE_PAGES = new Set(["get-data", "connect", "guide", "how"]);
const DISMISS_KEY = "orgspark.nudge.dismissed.v1";

const currentPage = () => location.hash.replace(/^#/, "") || "assess";

// "Actively assessing or processing reports" → any run has been started.
const assessmentActive = () =>
  !!(state.signals || state.findings || state.draftFindings || (state.files && state.files.length));

const shouldShow = () =>
  !sessionStorage.getItem(DISMISS_KEY) &&
  NUDGE_PAGES.has(currentPage()) &&
  !assessmentActive();

function build() {
  const style = document.createElement("style");
  style.textContent = `
    .sample-nudge{position:fixed;right:20px;bottom:20px;z-index:60;max-width:300px;
      background:var(--card,#fff);border:1px solid var(--violet-100,#ede9fe);
      border-left:4px solid var(--violet-600,#7c3aed);border-radius:12px;
      box-shadow:0 8px 28px rgba(15,23,42,.16);padding:14px 34px 14px 16px;
      font-size:13px;line-height:1.5;color:var(--ink-2,#334155);
      opacity:0;transform:translateY(10px);pointer-events:none;
      transition:opacity .22s ease,transform .22s ease;}
    .sample-nudge.show{opacity:1;transform:none;pointer-events:auto;}
    .sample-nudge b{color:var(--ink,#0f172a);}
    .sample-nudge a{color:var(--violet-600,#7c3aed);font-weight:700;text-decoration:none;}
    .sample-nudge a:hover{text-decoration:underline;}
    .sample-nudge .x{position:absolute;top:7px;right:9px;border:0;background:none;
      font-size:15px;line-height:1;color:var(--muted,#94a3b8);cursor:pointer;padding:3px;}
    .sample-nudge .x:hover{color:var(--ink,#0f172a);}
    @media (max-width:520px){.sample-nudge{right:12px;left:12px;bottom:12px;max-width:none;}}
    @media (prefers-reduced-motion:reduce){.sample-nudge{transition:none;}}
  `;
  document.head.appendChild(style);

  const el = document.createElement("aside");
  el.className = "sample-nudge";
  el.setAttribute("role", "note");
  el.innerHTML =
    `<button class="x" type="button" aria-label="Dismiss">✕</button>` +
    `<b>First time here?</b> The <a href="#assess">sample org</a> runs the whole ` +
    `assessment in one click — no CLI, no org, nothing to install.`;
  document.body.appendChild(el);

  const dismiss = () => { sessionStorage.setItem(DISMISS_KEY, "1"); el.classList.remove("show"); };
  el.querySelector(".x").addEventListener("click", dismiss);
  el.querySelector("a").addEventListener("click", dismiss); // taking the action = done nudging
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && el.classList.contains("show")) dismiss(); });
  return el;
}

function start() {
  const el = build();
  const update = () => el.classList.toggle("show", shouldShow());
  window.addEventListener("hashchange", update);
  subscribe(update);              // re-check when a run starts/finishes
  setTimeout(update, 450);        // let the first paint settle
}

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
else start();
