// orgspark — fetch setup vitals from the CONNECTED org: runs the assessment
// manifest's SOQL queries via REST/Tooling and turns the rows into the same
// signals the CSV path produces. Read-only by construction (GET query calls).
// Metadata retrieve + code scans stay on the script path — the browser can't
// speak Metadata API (no CORS) — and the UI says so honestly.

import { sfFetch } from "./oauth.js";
import { parseRows, SUPPORTED_QUERY_IDS, CENSUS_QUERY_IDS, limitsToSignals, parseRestLimits, emptyQueryInventory } from "../ingest/query.js";

const API = "v67.0";

// REST records carry an `attributes` object and nest relationship fields —
// flatten one level to the dotted keys the CSV handlers expect
// (e.g. ApexClassOrTrigger.Name).
export function flattenRecord(rec) {
  const out = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k === "attributes") continue;
    if (v && typeof v === "object" && !Array.isArray(v)) {
      for (const [k2, v2] of Object.entries(v)) {
        if (k2 === "attributes") continue;
        out[`${k}.${k2}`] = v2;
      }
    } else {
      out[k] = v;
    }
  }
  return out;
}

async function runQuery(q) {
  const base = q.api === "tooling" ? `/services/data/${API}/tooling/query` : `/services/data/${API}/query`;
  let url = `${base}?q=${encodeURIComponent(q.soql)}`;
  const records = [];
  for (;;) {
    const page = await sfFetch(url);
    records.push(...(page.records ?? []));
    if (page.done || !page.nextRecordsUrl) break;
    url = page.nextRecordsUrl;
  }
  return records.map(flattenRecord);
}

// Returns a signals envelope (sources: ["query"]) built from the live org.
export async function fetchVitals(manifest, org, onStatus) {
  const n = [1];
  const signals = [];
  const warnings = [];
  const inv = emptyQueryInventory();
  // field_inventory is served by the probe census live (FieldDefinition can't
  // be queried unfiltered via the API — the CSV path uses a different query).
  const queries = (manifest.queries ?? []).filter((q) =>
    SUPPORTED_QUERY_IDS.includes(q.id) && q.id !== "field_inventory" && !CENSUS_QUERY_IDS.has(q.id));
  for (const q of queries) {
    onStatus?.(`Querying ${q.id}…`);
    try {
      const rows = await runQuery(q);
      signals.push(...parseRows(q.id, rows, n, warnings, `${q.id} (live query)`, inv));
    } catch (e) {
      warnings.push(`query ${q.id} failed: ${e.message}`);
    }
  }
  // Org limits snapshot — same read-only GET family as the queries.
  onStatus?.("Reading org limits…");
  try {
    const limits = await sfFetch(`/services/data/${API}/limits`);
    signals.push(...limitsToSignals(parseRestLimits(limits), n, "limits (live)"));
  } catch (e) {
    warnings.push(`limits fetch failed: ${e.message}`);
  }
  onStatus?.(`Fetched ${signals.length} signals from ${queries.length} live queries + limits.`);
  return {
    meta: {
      org,
      generated: new Date().toISOString(),
      orgscope_version: "0.4",
      sources: ["query"],
    },
    signals,
    warnings,
    inventory: inv,
  };
}
