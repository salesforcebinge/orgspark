// orgspark parser: retrieved metadata files -> config/security/automation signals.
// Port of orgscope parsers/metadata_parser.py — behavior-identical (including the
// reference implementation's non-incrementing counter in extractObject; ids are
// re-assigned globally at merge time anyway, see signals.js).
//
// Input is an array of { path, text } (browser file intake or node walk) instead
// of a filesystem glob.

import { parseXML, findChildren, childText } from "./mini-xml.js";

const FLOW_API_MIN = 50.0;
// The dangerous-perms set from the field-proven assessment methodology:
// ModifyAll/ViewAll bypass sharing; ManageUsers and CustomizeApplication are
// escalation paths (grant-yourself-anything / change-the-rules).
// Salesforce's privileged-user permission set (2026 MFA enforcement definition).
const BROAD_PERMS = ["ModifyAllData", "ViewAllData", "ManageUsers", "CustomizeApplication", "AuthorApex"];
const DML_ELEMENTS = ["recordCreates", "recordUpdates", "recordDeletes"];
// external-more-open-than-internal is the real over-exposure signal (not
// external-ReadWrite alone, which mirrors internal when communities are off).
const OWD_RANK = { Private: 0, ControlledByParent: 0, Read: 1, ReadWrite: 2, FullAccess: 3 };

const basename = (p) => p.split("/").pop();
const stem = (p) => basename(p).split(".")[0];

function sig(n, domain, subdomain, stype, title, detail, sev, path, ref, rule) {
  return {
    id: `SIG-MD-${String(n).padStart(4, "0")}`,
    domain, subdomain, type: stype,
    title: title.slice(0, 120),
    detail,
    metric: { value: 1, unit: "items" },
    raw_severity: sev,
    evidence: { source: "metadata", artifact: basename(path), ref, rule },
  };
}

function extractObject(path, root, n) {
  const name = stem(path);
  const internal = childText(root, "sharingModel") ?? "";
  const external = childText(root, "externalSharingModel") ?? "";
  const ri = OWD_RANK[internal] ?? 0;
  const re = OWD_RANK[external] ?? 0;
  if (re > ri && re >= 1) {
    return [sig(n[0], "SV", "SV-03", "sharing",
      `${name}: external OWD (${external}) more open than internal (${internal})`,
      `${name} is more accessible externally (${external}) than internally (${internal}).`,
      external === "ReadWrite" ? "high" : "medium", path, name, "externalSharingModel")];
  }
  return [];
}

// Broad perms are EXPECTED on admin/integration principals — flagging them is
// noise. The risk is these perms on a NON-privileged principal.
const PRIVILEGED_HINTS = ["admin", "integration", "system", "automated", "api ", "data loader", "service account"];

function isPrivilegedName(name) {
  const lower = name.toLowerCase();
  return PRIVILEGED_HINTS.some((h) => lower.includes(h));
}

function extractPerms(path, root, n, kind) {
  const name = stem(path);
  if (isPrivilegedName(name)) return [];
  const out = [];
  for (const up of findChildren(root, "userPermissions")) {
    const pname = childText(up, "name");
    const enabled = childText(up, "enabled");
    if (BROAD_PERMS.includes(pname) && enabled === "true") {
      out.push(sig(n[0], "SV", "SV-02", "permission_model",
        `${kind} '${name}' grants ${pname} to a non-privileged principal`,
        `${kind} ${name} is not an admin/integration principal yet has ${pname}=true — `
        + "bypasses all sharing (privilege-escalation risk).",
        "high", path, name, pname));
      n[0] += 1;
    }
  }
  return out;
}

function extractFlow(path, root, n) {
  const name = stem(path);
  const out = [];
  const api = childText(root, "apiVersion");
  const status = childText(root, "status");
  if (api) {
    const v = Number(api);
    if (!Number.isNaN(v) && v < FLOW_API_MIN) {
      out.push(sig(n[0], "CD", "CD-01", "automation_debt",
        `Flow '${name}' on old API version ${api}`,
        `Flow apiVersion ${api} < ${FLOW_API_MIN} — behaviour/compat drift.`,
        "medium", path, name, "apiVersion"));
      n[0] += 1;
    }
  }
  if (status && status !== "Active") {
    out.push(sig(n[0], "CD", "CD-01", "flow_inactive",
      `Flow '${name}' latest version is ${status}`,
      `Latest retrieved version of '${name}' is ${status} — dead automation kept in the org.`,
      "low", path, name, "status"));
    n[0] += 1;
  }
  if (status === "Active") {
    const dmlNoFault = [];
    for (const tag of DML_ELEMENTS) {
      for (const el of findChildren(root, tag)) {
        if (!findChildren(el, "faultConnector").length) {
          dmlNoFault.push(childText(el, "name") || tag);
        }
      }
    }
    if (dmlNoFault.length) {
      out.push(sig(n[0], "CD", "CD-01", "automation_debt",
        `Flow '${name}' has DML without a fault path`,
        `Active flow; DML element(s) ${dmlNoFault.join(", ")} have no faultConnector — silent failures.`,
        "high", path, name, "missing-fault-path"));
      n[0] += 1;
    }
  }
  return out;
}

const CATEGORIES = [
  [[".object", ".object-meta.xml"], extractObject],
  [[".profile", ".profile-meta.xml"], (p, r, n) => extractPerms(p, r, n, "Profile")],
  [[".permissionset", ".permissionset-meta.xml"], (p, r, n) => extractPerms(p, r, n, "PermissionSet")],
  [[".flow", ".flow-meta.xml"], extractFlow],
];

// files: [{ path, text }] — category-ordered like the Python glob walk;
// sorted within a category for determinism. Returns { signals, warnings }.
export function walk(files) {
  const n = [1];
  const signals = [];
  const warnings = [];
  for (const [suffixes, fn] of CATEGORIES) {
    const seen = new Set();
    const matches = files
      .filter((f) => suffixes.some((s) => f.path.endsWith(s)))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    for (const f of matches) {
      if (seen.has(f.path)) continue;
      seen.add(f.path);
      try {
        signals.push(...fn(f.path, parseXML(f.text), n));
      } catch {
        warnings.push(`skipped unparseable ${f.path}`);
      }
    }
  }
  return { signals, warnings };
}

export function parse(files, org = "UNKNOWN-ORG") {
  const { signals, warnings } = walk(files);
  return {
    meta: {
      org,
      generated: new Date().toISOString(),
      orgscope_version: "0.4",
      sources: ["metadata"],
    },
    signals,
    warnings,
  };
}
