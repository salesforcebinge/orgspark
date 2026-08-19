// orgspark — JSON schemas for structured outputs (output_config.format).
// The API guarantees responses validate against these — no fragile parsing.
// Structured-outputs rules: additionalProperties:false on every object, all
// listed properties required (optionality via null), enums OK, no min/max.

const LEVEL = { type: "string", enum: ["High", "Medium", "Low"] };

const FINDING = {
  type: "object",
  additionalProperties: false,
  required: ["id", "domain", "subdomain", "title", "observation", "evidence", "signals",
    "well_architected", "risk", "value", "effort", "priority", "timeline",
    "estimate_days", "recommendation", "business_benefit", "confidence",
    "check", "depends_on", "disposition", "fitness"],
  properties: {
    id: { type: "string", description: "F-<DOMAIN>-NNN, e.g. F-SV-001" },
    domain: { type: "string" },
    subdomain: { type: "string" },
    title: { type: "string" },
    observation: { type: "string", description: "One paragraph, business-framed: what and why it matters" },
    evidence: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["source", "ref"],
        properties: { source: { type: "string" }, ref: { type: "string" } },
      },
    },
    signals: { type: "array", items: { type: "string" }, description: "Signal ids cited — MUST be ids present in the provided signal data. At least one." },
    well_architected: {
      type: "object", additionalProperties: false,
      required: ["pillar", "antipattern", "capability"],
      properties: {
        pillar: { type: "string", enum: ["Trusted", "Easy", "Adaptable"] },
        antipattern: { type: "string" },
        capability: { type: ["string", "null"], description: "The Well-Architected capability/consideration this maps to, e.g. 'Secure / Sharing and Visibility' — from the provided WAF tree, or null" },
      },
    },
    risk: LEVEL, value: LEVEL, effort: LEVEL,
    priority: { type: "string", enum: ["P1", "P2", "P3"] },
    timeline: { type: "string", enum: ["ST", "LT"] },
    estimate_days: { type: "array", items: { type: "number" }, description: "[low, high] person-day band" },
    recommendation: { type: "string", description: "problem → business benefit → solution" },
    business_benefit: { type: "string" },
    confidence: { type: "string", enum: ["high", "medium", "low"] },
    check: { type: ["string", "null"], description: "checks catalog id this finding came from, or null" },
    depends_on: { type: "array", items: { type: "string" } },
    disposition: { type: ["string", "null"], enum: ["reuse", "remediate", "rebuild", "discover", null] },
    fitness: {
      type: ["object", "null"], additionalProperties: false,
      required: ["catalog_id", "rung", "justified_when_considered"],
      description: "Present when the finding is an architecture-fitness judgment from the Fitness Catalog",
      properties: {
        catalog_id: { type: "string", description: "FIT-* id from the fitness catalog" },
        rung: { type: "integer", description: "Fitness Ladder rung 3-5" },
        justified_when_considered: { type: "string", description: "How the catalog's justified-when nuance was weighed for THIS org" },
      },
    },
  },
};

export const ASSESSOR_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["findings", "coverage_gaps"],
  properties: {
    findings: { type: "array", items: FINDING },
    coverage_gaps: {
      type: "array",
      description: "Checks that could not be assessed — needs manual review or a scan not supplied. NEVER invented findings.",
      items: {
        type: "object", additionalProperties: false,
        required: ["check", "why"],
        properties: { check: { type: "string" }, why: { type: "string" } },
      },
    },
  },
};

export const VERIFIER_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdicts"],
  properties: {
    verdicts: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        required: ["finding_id", "verdict", "reason", "revised"],
        properties: {
          finding_id: { type: "string" },
          verdict: { type: "string", enum: ["keep", "revise", "kill", "merge"] },
          reason: { type: "string" },
          revised: { ...FINDING, type: ["object", "null"] },
        },
      },
    },
  },
};
