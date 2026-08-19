// orgspark — Inventory & Scope step. Shows what the uploaded artifacts can
// honestly feed (the coverage map) and lets the user scope the run by domain.
// All org-derived strings render via textContent — never innerHTML.

export function renderInventory(container, state, onRun) {
  container.replaceChildren();

  const h = document.createElement("div");
  h.className = "subhead";
  h.textContent = "Sources detected";
  container.appendChild(h);

  const chips = document.createElement("div");
  chips.className = "chips";
  for (const s of state.coverage.sources) {
    const c = document.createElement("span");
    c.className = "chip";
    c.textContent = s;
    chips.appendChild(c);
  }
  const sigTotal = document.createElement("span");
  sigTotal.className = "chip strong";
  sigTotal.textContent = `${state.signals.signals.length} signals`;
  chips.appendChild(sigTotal);
  if (state.priorFindings) {
    const d = document.createElement("span");
    d.className = "chip strong";
    d.textContent = "prior findings loaded → delta enabled";
    chips.appendChild(d);
  }
  container.appendChild(chips);

  const orgRow = document.createElement("div");
  orgRow.className = "org-row";
  const orgLabel = document.createElement("label");
  orgLabel.textContent = "Org label for the report: ";
  const orgInput = document.createElement("input");
  orgInput.type = "text";
  orgInput.value = state.org;
  orgInput.addEventListener("input", () => { state.org = orgInput.value.trim() || "MY-ORG"; });
  orgLabel.appendChild(orgInput);
  orgRow.appendChild(orgLabel);
  container.appendChild(orgRow);

  const h2 = document.createElement("div");
  h2.className = "subhead";
  h2.textContent = "Scope — domains in this assessment";
  container.appendChild(h2);

  const note = document.createElement("p");
  note.className = "hint";
  note.textContent = "Checks whose source wasn't supplied stay visibly \"no-data\" — orgspark never fakes coverage. Deselect a domain to leave it out of this run.";
  container.appendChild(note);

  const grid = document.createElement("div");
  grid.className = "domain-grid";
  const domains = Object.values(state.coverage.domains);
  if (!state.selectedDomains) {
    state.selectedDomains = new Set(domains.filter((d) => d.signal_count > 0).map((d) => d.code));
  }
  for (const d of domains) {
    const row = document.createElement("label");
    row.className = "domain-row" + (d.signal_count === 0 ? " empty" : "");
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = state.selectedDomains.has(d.code);
    cb.addEventListener("change", () => {
      if (cb.checked) state.selectedDomains.add(d.code);
      else state.selectedDomains.delete(d.code);
    });
    const name = document.createElement("b");
    name.textContent = `${d.code} — ${d.name}`;
    const meta = document.createElement("span");
    meta.className = "domain-meta";
    meta.textContent = `${d.signal_count} signals · ${d.checks_feedable}/${d.checks_total} checks feedable`;
    row.append(cb, name, meta);
    grid.appendChild(row);
  }
  container.appendChild(grid);

  const cov = state.coverage.summary;
  const covLine = document.createElement("p");
  covLine.className = "hint";
  covLine.textContent = `Catalog coverage this run: ${cov.feedable}/${cov.total} checks feedable, ${cov.no_data} without data (shown honestly in the report appendix).`;
  container.appendChild(covLine);

  const btn = document.createElement("button");
  btn.className = "primary";
  btn.textContent = "Run free assessment (no AI, nothing leaves this tab)";
  btn.addEventListener("click", onRun);
  container.appendChild(btn);
}
