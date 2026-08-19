// orgspark — the interactive "How it works" process map. A hand-rolled
// flowchart (no libraries — the CSP wouldn't allow one anyway): nodes on a
// CSS grid, SVG connectors computed from real element positions, a detail
// panel per node, and a guided tour. All content is static authored copy;
// everything renders via textContent.

const NODES = [
  { id: "org", row: 1, col: 2, kind: "start", title: "Your Salesforce org", chip: "untouched",
    lanes: [
      ["You do", "Nothing yet. The journey starts with your org exactly as it is."],
      ["You get", "A baseline worth knowing about — most orgs have weather nobody has read."],
      ["What happens next", "You collect evidence about it — read-only, on your machine."],
    ] },
  { id: "evidence", row: 2, col: 2, kind: "action", title: "Gather evidence", chip: "runs on YOUR machine",
    lanes: [
      ["You do", "Run the read-only script from the Evidence page (it describes your org first, shows every metadata type it found, and asks before retrieving). No CLI? Export from Org Check, or bring sfdx-hardis reports."],
      ["You get", "An orgspark-input/ folder on your disk: metadata (including the Agentforce family — bots, planners, topics, actions), vitals CSVs, record counts, an org-limits snapshot, optional code scans — plus package-discovered.xml, yours to keep."],
      ["What happens next", "Nothing, until you decide. This site hasn't seen a byte — there's no server to see it."],
    ] },
  { id: "claude", row: 2, col: 1, kind: "optional", title: "Connect Claude", chip: "optional · your key",
    lanes: [
      ["You do", "Paste your own Anthropic API key on the Connect page. Or don't — the free path works without it, and the Judgment pack runs the same reuse-vs-rebuild rubric on the claude.ai subscription you already have."],
      ["You get", "The in-app AI layer: per-domain Deep pass + reuse-vs-rebuild verdicts on flagged components, both consent-gated."],
      ["What happens next", "Still nothing. No call fires until you press a button — and even then a consent dialog shows the exact payload and cost first."],
    ] },
  { id: "sforg", row: 2, col: 3, kind: "optional", title: "Connect your org", chip: "optional · read-only",
    lanes: [
      ["You do", "Enter your My Domain + External Client App consumer key; log in via the Salesforce popup. (Sandbox first — and never an org you don't own without written authorization.)"],
      ["You get", "The live-scan banner on the Assess page: code, flows, validation rules, the setup vitals AND a full setup census (Experience Cloud, profiles & permission sets, endpoints, VF, static resources…) — read-only, call count disclosed before it runs."],
      ["What happens next", "The token lives in this tab and dies with it. Writes and metadata changes are impossible by construction — and your org and Claude never talk to each other."],
    ] },
  { id: "upload", row: 3, col: 2, kind: "action", title: "Upload", chip: "parsed in this tab",
    lanes: [
      ["You do", "Drag the folder (or files) onto the Assess page. Curious first? 'Try with sample data' runs the identical path on a bundled fake org."],
      ["You get", "A signal count within seconds — every file parsed into evidence rows by a Web Worker: metadata, queries, SARIF, Org Check, hardis, dependency scan, deep audit."],
      ["What happens next", "Signals wait in memory. A signal is one machine-extracted fact, not a verdict — judgment comes later, and you'll gate it."],
    ] },
  { id: "scope", row: 4, col: 2, kind: "action", title: "Scope", chip: "no data ≠ healthy",
    lanes: [
      ["You do", "Pick which domains to assess — all of them, or just what matters today."],
      ["You get", "A coverage map first: which of the 77 checks your evidence can feed, and which will honestly say 'no data' instead of faking a green."],
      ["What happens next", "The free assessment runs on exactly what you scoped. Nothing padded, nothing extrapolated."],
    ] },
  { id: "floor", row: 5, col: 2, kind: "action", title: "The free floor", chip: "deterministic",
    lanes: [
      ["You do", "Click once. No key, no account, no tokens."],
      ["You get", "Draft findings from the 77-check deterministic engine — each citing the exact signals behind it — plus the Dangeometer scorecard."],
      ["What happens next", "Nothing renders yet. Every draft finding must pass through you first."],
    ] },
  { id: "gate", row: 6, col: 2, kind: "decision", title: "Review gate", chip: "you own the truth",
    lanes: [
      ["You do", "Keep or kill each finding, evidence tables attached. With a key connected, ask the AI about any single finding — answered only from that finding's own evidence."],
      ["You get", "An approved set that is genuinely yours."],
      ["What happens next", "Keep → the report. Kill → the transparency log. The tool refuses to render around your judgment."],
    ] },
  { id: "rejected", row: 6, col: 3, kind: "artifact", title: "Transparency log", chip: "nothing vanishes",
    lanes: [
      ["You do", "Nothing — this happens automatically when you kill a finding or the verifier rejects one."],
      ["You get", "A visible record of every rejection and every auto-rejected invented citation, with reasons."],
      ["What happens next", "It ships inside the report and workbook — an assessment you can defend includes what it threw out."],
    ] },
  { id: "results", row: 7, col: 2, kind: "action", title: "The Dangeometer", chip: "your results",
    lanes: [
      ["You do", "Read the weather."],
      ["You get", "Your results: the Dangeometer, Well-Architected pillar bars /10, the Priority Matrix, the full component census (every audited item with its ✅/🟡/🔴 verdict — greens included) and the report previewed exactly as it downloads."],
      ["What happens next", "Take it as-is — or, with a key, send a domain through the AI deep pass."],
    ] },
  { id: "deep", row: 7, col: 1, kind: "optional", title: "AI deep pass", chip: "consent → assess → verify",
    lanes: [
      ["You do", "Pick a domain for the fitness Deep pass, or judge flagged components with reuse-vs-rebuild — each behind a consent dialog showing the exact payload + worst-case cost. No key? Download the Judgment pack and use your own Claude."],
      ["You get", "Architecture-fitness findings (Domain Assessor → Adversarial Verifier, invented citations auto-rejected) and per-component verdicts: Reuse as-is · Validate then reuse · Rebuild clean."],
      ["What happens next", "Findings flow BACK into the review gate; verdicts wait for your explicit approval before touching the census. Every call lands in runlog.json with model, payload hash and cost."],
    ] },
  { id: "downloads", row: 8, col: 2, kind: "action", title: "The De-Mutation kit", chip: "take it with you",
    lanes: [
      ["You do", "Download what you need: the self-contained report (with Inventory tab), the De-Mutation Workbook (.xlsx — Executive Dashboard, census sheets, previewed sheet by sheet), the regenerate-as prompt pack, the reuse-vs-rebuild Judgment pack, backlog CSVs, findings + signals JSON, the run log."],
      ["You get", "A decision-grade deliverable minted entirely in your browser — with the evidence trail to defend every line."],
      ["What happens next", "Close the tab and it's all gone from here. The files are the memory."],
    ] },
  { id: "delta", row: 8, col: 3, kind: "loop", title: "Next quarter: the delta", chip: "the loop",
    lanes: [
      ["You do", "Come back with fresh evidence and drag last time's findings.json in too."],
      ["You get", "The delta: what's new, what's actually fixed, what still lingers."],
      ["What happens next", "The loop is the product — assessment isn't an event, it's a cadence."],
    ] },
];

const EDGES = [
  { from: "org", to: "evidence", type: "main", label: "read-only" },
  { from: "evidence", to: "upload", type: "main", label: "drag the folder" },
  { from: "sforg", to: "upload", type: "opt", label: "live vitals merge", labelAt: 0.5, labelDx: 62, labelDy: 14 },
  { from: "upload", to: "scope", type: "main", label: "signals" },
  { from: "scope", to: "floor", type: "main" },
  { from: "floor", to: "gate", type: "main", label: "draft findings" },
  { from: "gate", to: "rejected", type: "opt", label: "kill" },
  { from: "gate", to: "results", type: "main", label: "keep" },
  { from: "results", to: "deep", type: "opt" },
  { from: "claude", to: "deep", type: "opt", label: "unlocks" },
  { from: "deep", to: "gate", type: "loop", label: "re-enters review", sides: ["top", "left"], bow: [-60, -40] },
  { from: "results", to: "downloads", type: "main" },
  { from: "downloads", to: "delta", type: "main" },
  { from: "delta", to: "upload", type: "loop", label: "next run", sides: ["right", "right"], bow: [230, 0] },
];

const TOUR = ["org", "evidence", "claude", "sforg", "upload", "scope", "floor",
  "gate", "rejected", "results", "deep", "downloads", "delta"];

const COLORS = { main: "#7c3aed", opt: "#64748b", loop: "#b45309" };

function anchor(rect, side) {
  const x = side === "left" ? rect.left : side === "right" ? rect.right : rect.left + rect.width / 2;
  const y = side === "top" ? rect.top : side === "bottom" ? rect.bottom : rect.top + rect.height / 2;
  return { x, y };
}

function autoSides(a, b) {
  const dx = (b.left + b.width / 2) - (a.left + a.width / 2);
  const dy = (b.top + b.height / 2) - (a.top + a.height / 2);
  if (Math.abs(dx) > Math.abs(dy)) return dx > 0 ? ["right", "left"] : ["left", "right"];
  return dy > 0 ? ["bottom", "top"] : ["top", "bottom"];
}

const CTRL = { left: [-34, 0], right: [34, 0], top: [0, -34], bottom: [0, 34] };

export function initFlowMap({ canvas, svg, detail, tourBar }) {
  const nodeEls = new Map();
  let active = null;
  let tourIdx = -1;

  // ---- nodes (authored in tour order so the mobile stack reads correctly) ----
  for (const id of TOUR) {
    const n = NODES.find((x) => x.id === id);
    const el = document.createElement("button");
    el.type = "button";
    el.className = `fnode fnode-${n.kind}`;
    el.style.gridRow = n.row;
    el.style.gridColumn = n.col;
    const t = document.createElement("b");
    t.textContent = n.title;
    const c = document.createElement("span");
    c.className = "fnode-chip";
    c.textContent = n.chip;
    el.append(t, c);
    el.addEventListener("click", () => select(n.id, true));
    canvas.appendChild(el);
    nodeEls.set(n.id, el);
  }

  // ---- detail panel ----
  function renderDetail(n) {
    detail.replaceChildren();
    const h = document.createElement("h3");
    h.textContent = n.title;
    const chip = document.createElement("span");
    chip.className = "j-trust";
    chip.textContent = n.chip;
    const head = document.createElement("div");
    head.className = "fdetail-head";
    head.append(h, chip);
    detail.appendChild(head);
    for (const [k, v] of n.lanes) {
      const b = document.createElement("b");
      b.textContent = k;
      const p = document.createElement("p");
      p.textContent = v;
      detail.append(b, p);
    }
  }

  function select(id, fromClick) {
    active = id;
    if (fromClick) tourIdx = TOUR.indexOf(id);
    for (const [nid, el] of nodeEls) el.classList.toggle("active", nid === id);
    renderDetail(NODES.find((n) => n.id === id));
    draw();
    updateTourBar();
  }

  // ---- connectors ----
  function draw() {
    const cw = canvas.clientWidth;
    if (!cw) return; // page hidden — redraw happens on next route/resize
    svg.setAttribute("viewBox", `0 0 ${cw} ${canvas.clientHeight}`);
    svg.replaceChildren();
    const defs = document.createElementNS("http://www.w3.org/2000/svg", "defs");
    for (const [k, color] of Object.entries(COLORS)) {
      const m = document.createElementNS("http://www.w3.org/2000/svg", "marker");
      m.setAttribute("id", `arr-${k}`);
      m.setAttribute("viewBox", "0 0 10 10");
      m.setAttribute("refX", "9");
      m.setAttribute("refY", "5");
      m.setAttribute("markerWidth", "7");
      m.setAttribute("markerHeight", "7");
      m.setAttribute("orient", "auto-start-reverse");
      const tip = document.createElementNS("http://www.w3.org/2000/svg", "path");
      tip.setAttribute("d", "M 0 0 L 10 5 L 0 10 z");
      tip.setAttribute("fill", color);
      m.appendChild(tip);
      defs.appendChild(m);
    }
    svg.appendChild(defs);

    const base = canvas.getBoundingClientRect();
    const rel = (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left - base.left, top: r.top - base.top, width: r.width, height: r.height,
        right: r.right - base.left, bottom: r.bottom - base.top };
    };

    for (const e of EDGES) {
      const a = rel(nodeEls.get(e.from));
      const b = rel(nodeEls.get(e.to));
      const sides = e.sides ?? autoSides(a, b);
      const p1 = anchor(a, sides[0]);
      const p2 = anchor(b, sides[1]);
      const [bx, by] = e.bow ?? [0, 0];
      const c1 = { x: p1.x + CTRL[sides[0]][0] + bx, y: p1.y + CTRL[sides[0]][1] + by };
      const c2 = { x: p2.x + CTRL[sides[1]][0] + bx, y: p2.y + CTRL[sides[1]][1] + by };
      const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
      path.setAttribute("d", `M ${p1.x} ${p1.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${p2.x} ${p2.y}`);
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", COLORS[e.type]);
      path.setAttribute("stroke-width", active && (e.from === active || e.to === active) ? "3" : "1.8");
      if (e.type !== "main") path.setAttribute("stroke-dasharray", "6 5");
      path.setAttribute("marker-end", `url(#arr-${e.type})`);
      path.setAttribute("opacity", !active || e.from === active || e.to === active ? "0.95" : "0.35");
      svg.appendChild(path);
      if (e.label) {
        const mid = path.getPointAtLength(path.getTotalLength() * (e.labelAt ?? 0.5));
        const txt = document.createElementNS("http://www.w3.org/2000/svg", "text");
        // Vertical edges get their label beside the line (tight rows leave no
        // headroom above the arrow); horizontal ones keep it above the middle.
        const vertical = sides[0] === "top" || sides[0] === "bottom";
        txt.setAttribute("x", (vertical ? mid.x + 8 : mid.x) + (e.labelDx ?? 0));
        txt.setAttribute("y", (vertical ? mid.y + 3 : mid.y - 6) + (e.labelDy ?? 0));
        txt.setAttribute("class", `flow-label${vertical ? " flow-label-side" : ""}`);
        txt.textContent = e.label;
        svg.appendChild(txt);
      }
    }
  }

  // ---- guided tour ----
  const prev = tourBar.querySelector("[data-tour=prev]");
  const next = tourBar.querySelector("[data-tour=next]");
  const counter = tourBar.querySelector("[data-tour=count]");
  function updateTourBar() {
    counter.textContent = tourIdx >= 0 ? `${tourIdx + 1} / ${TOUR.length}` : `${TOUR.length} stops`;
    prev.disabled = tourIdx <= 0;
    next.textContent = tourIdx < 0 ? "Walk me through ▸" : tourIdx >= TOUR.length - 1 ? "Start over" : "Next ▸";
  }
  next.addEventListener("click", () => {
    tourIdx = tourIdx >= TOUR.length - 1 ? 0 : tourIdx + 1;
    select(TOUR[tourIdx]);
    nodeEls.get(TOUR[tourIdx]).scrollIntoView({ block: "nearest", behavior: "smooth" });
  });
  prev.addEventListener("click", () => {
    if (tourIdx > 0) {
      tourIdx -= 1;
      select(TOUR[tourIdx]);
      nodeEls.get(TOUR[tourIdx]).scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  });

  new ResizeObserver(() => draw()).observe(canvas);
  select("org");
  return { redraw: draw };
}
