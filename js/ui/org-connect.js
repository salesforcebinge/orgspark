// orgspark — org-connect UI: the My Domain + Consumer Key form, the login
// popup trigger, and the connected-org status panel. All org-derived strings
// render via textContent.

import { startLogin, getAuth, clearAuth, normalizeMyDomain, redirectUri } from "../sf/oauth.js";

const FORM_KEY = "orgspark.sfForm"; // remembered form inputs (NOT tokens)

export function renderOrgConnect(container, onChange) {
  container.replaceChildren();
  const auth = getAuth();

  if (auth) {
    const panel = document.createElement("div");
    panel.className = "org-status";
    const rows = [
      ["Status", "🟢 Connected"],
      ["My Domain", auth.myDomain],
      ["Instance", auth.instanceUrl],
      ["Org Id", auth.identity?.orgId ?? "—"],
      ["User Id", auth.identity?.userId ?? "—"],
      ["Connected at", auth.issuedAt],
      ["Token scope", "this tab only — gone when the tab closes"],
      ["Now unlocked", "the live scan banner on the Assess page — code, flows & vitals, read-only (runs only when you start it)"],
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
    panel.appendChild(dl);
    const bar = document.createElement("div");
    bar.className = "downloads";
    const run = document.createElement("button");
    run.className = "primary";
    run.textContent = "Run the live scan →";
    run.addEventListener("click", () => { location.hash = "assess"; });
    bar.appendChild(run);
    const dis = document.createElement("button");
    dis.className = "ghost btn-danger";
    dis.textContent = "Disconnect";
    dis.addEventListener("click", () => {
      clearAuth();
      renderOrgConnect(container, onChange);
      onChange?.();
    });
    bar.appendChild(dis);
    panel.appendChild(bar);
    container.appendChild(panel);
    return;
  }

  const saved = JSON.parse(localStorage.getItem(FORM_KEY) ?? "{}");
  const form = document.createElement("div");

  const mkRow = (labelText, placeholder, value) => {
    const label = document.createElement("label");
    label.className = "org-row";
    label.append(`${labelText} `);
    const input = document.createElement("input");
    input.type = "text";
    input.placeholder = placeholder;
    input.value = value ?? "";
    input.spellcheck = false;
    input.addEventListener("input", () => input.classList.remove("input-error"));
    label.appendChild(input);
    form.appendChild(label);
    return input;
  };
  const flagError = (input) => {
    input.classList.add("input-error");
    input.focus();
  };
  const domainInput = mkRow("My Domain URL:", "yourcompany.my.salesforce.com", saved.myDomain);
  const keyInput = mkRow("Consumer Key (from your External Client App):", "3MVG9…", saved.clientId);

  const status = document.createElement("p");
  status.className = "hint";
  status.setAttribute("aria-live", "polite");

  const bar = document.createElement("div");
  bar.className = "downloads";
  const btn = document.createElement("button");
  btn.className = "primary";
  btn.style.marginTop = "0";
  btn.textContent = "Connect org (login popup)";
  btn.addEventListener("click", async () => {
    const myDomain = normalizeMyDomain(domainInput.value);
    const clientId = keyInput.value.trim();
    if (!myDomain && !clientId) {
      keyInput.classList.add("input-error");
      flagError(domainInput);
      status.textContent = "Both fields are needed: the org's My Domain URL and the External Client App's Consumer Key.";
      return;
    }
    if (!myDomain) { flagError(domainInput); status.textContent = "Enter the org's My Domain URL (not login.salesforce.com — CORS requires My Domain)."; return; }
    if (!clientId) { flagError(keyInput); status.textContent = "Enter the External Client App's Consumer Key."; return; }
    localStorage.setItem(FORM_KEY, JSON.stringify({ myDomain, clientId }));
    btn.disabled = true;
    status.textContent = "Opening Salesforce login…";
    try {
      const auth = await startLogin({ myDomain, clientId });
      status.textContent = `Connected to ${auth.instanceUrl}.`;
      renderOrgConnect(container, onChange);
      onChange?.();
    } catch (e) {
      status.textContent = `Connect failed: ${e.message}`;
    } finally {
      btn.disabled = false;
    }
  });
  bar.appendChild(btn);
  form.appendChild(bar);
  form.appendChild(status);
  container.appendChild(form);
}
