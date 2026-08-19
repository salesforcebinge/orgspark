// orgspark parser: Salesforce Code Analyzer (SARIF) -> signals envelope.
// Port of orgscope parsers/code_analyzer_parser.py, upgraded to be
// TAG-AUTHORITATIVE: Code Analyzer v5 embeds the rule's category tags
// (Security / Performance / ErrorProne / BestPractices / CodeStyle / Design /
// Documentation) and a 1-5 numeric severity in tool.driver.rules[].properties —
// those are read first; the keyword map remains the fallback for SARIF from
// other producers. Parsers DO NOT score Risk/Value/Effort — the assessor's job.

// Code Analyzer category tag -> (domain, subdomain, type)
const CATEGORY_TAG_MAP = {
  Security: ["SV", "SV-04", "security_violation"],
  Performance: ["PS", "PS-02", "performance_violation"],
  ErrorProne: ["CD", "CD-02", "apex_violation"],
  BestPractices: ["CD", "CD-02", "apex_violation"],
  CodeStyle: ["CD", "CD-02", "apex_violation"],
  Design: ["CD", "CD-02", "apex_violation"],
  Documentation: ["CD", "CD-02", "apex_violation"],
};
// Test-focused rules land in test_quality regardless of their category tag.
const TEST_RULE = /(unittest|assert|test)/i;
// Code Analyzer numeric severity: 1 Critical, 2 High, 3 Moderate, 4 Low, 5 Info
const NUM_SEVERITY = { 1: "high", 2: "high", 3: "medium", 4: "low", 5: "low" };

const KEYWORD_MAP = [
  [["sharing", "crud", "fls", "security", "secret", "hardcod", "xss", "soql injection"],
    ["SV", "SV-04", "security_violation"]],
  [["soql", "loop", "governor", "limit", "bulk", "performance"],
    ["PS", "PS-02", "performance_violation"]],
  [["test", "coverage", "assert"],
    ["CD", "CD-03", "test_quality"]],
  [["apiversion", "api version", "deprecat"],
    ["IA", "IA-05", "api_version_debt"]],
];
const DEFAULT_MAP = ["CD", "CD-02", "apex_violation"];

const LEVEL_SEVERITY = { error: "high", warning: "medium", note: "low", none: "low" };

function classify(ruleId, message) {
  const hay = `${ruleId} ${message}`.toLowerCase();
  for (const [keywords, mapping] of KEYWORD_MAP) {
    if (keywords.some((k) => hay.includes(k))) return mapping;
  }
  return DEFAULT_MAP;
}

// Tag-first classification; null when the SARIF carries no usable tags.
function classifyByTags(ruleMeta, ruleId) {
  const tags = ruleMeta?.properties?.category;
  if (!Array.isArray(tags)) return null;
  if (TEST_RULE.test(ruleId)) return ["CD", "CD-03", "test_quality"];
  for (const t of tags) {
    if (t in CATEGORY_TAG_MAP) return CATEGORY_TAG_MAP[t];
  }
  return null;
}

export function parseSarif(doc) {
  const signals = [];
  let n = 0;
  for (const run of doc.runs ?? []) {
    const tool = run.tool?.driver ?? {};
    const rules = {};
    const ruleMeta = {};
    for (const r of tool.rules ?? []) {
      rules[r.id ?? ""] = r.shortDescription?.text ?? r.name ?? "";
      ruleMeta[r.id ?? ""] = r;
    }
    for (const res of run.results ?? []) {
      n += 1;
      const ruleId = res.ruleId ?? "unknown";
      const msg = res.message?.text ?? "";
      const desc = rules[ruleId] ?? "";
      const [domain, subdomain, stype] =
        classifyByTags(ruleMeta[ruleId], ruleId) ?? classify(ruleId, `${msg} ${desc}`);
      const numSev = ruleMeta[ruleId]?.properties?.severity;
      const level = res.level ?? "warning";
      let ref = ruleId;
      const loc = res.locations ?? [];
      if (loc.length) {
        const pl = loc[0].physicalLocation ?? {};
        const uri = pl.artifactLocation?.uri ?? "";
        const line = pl.region?.startLine;
        ref = line ? `${uri}:${line}` : (uri || ruleId);
      }
      signals.push({
        id: `SIG-CA-${String(n).padStart(4, "0")}`,
        domain,
        subdomain,
        type: stype,
        title: (desc || msg || ruleId).slice(0, 120),
        detail: msg,
        metric: { value: 1, unit: "occurrences" },
        raw_severity: NUM_SEVERITY[numSev] ?? LEVEL_SEVERITY[level] ?? "medium",
        evidence: {
          source: "code-analyzer",
          artifact: "code-analyzer.sarif.json",
          ref,
          rule: ruleId,
        },
      });
    }
  }
  return signals;
}

export function parse(doc, org = "UNKNOWN-ORG") {
  return {
    meta: {
      org,
      generated: new Date().toISOString(),
      orgscope_version: "0.1",
      sources: ["code-analyzer"],
    },
    signals: parseSarif(doc),
  };
}
