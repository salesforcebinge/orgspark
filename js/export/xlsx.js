// orgspark — zero-dependency XLSX writer. An .xlsx is a ZIP of SpreadsheetML
// XML parts; we emit both by hand (STORE method, no compression) so the
// workbook download needs no library and works offline. Deterministic output:
// fixed ZIP timestamps, inline strings (no shared-string table).
//
// Input model (shared with the on-page workbook preview — single source of
// truth): { sheets: [{ name, rows: [[cell, ...], ...] }] } where a cell is a
// string, number, boolean, null or undefined. Row 0 is styled as the header.

// ---- CRC-32 (standard polynomial, table-driven) ----
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// ---- minimal ZIP (STORE) ----
const enc = new TextEncoder();
// Fixed DOS timestamp (2026-01-01 00:00) — keeps output byte-stable for tests.
const DOS_DATE = ((2026 - 1980) << 9) | (1 << 5) | 1;
const DOS_TIME = 0;

function u16(v) { return [v & 0xff, (v >> 8) & 0xff]; }
function u32(v) { return [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff]; }

export function buildZip(files) {
  // files: [{ path, bytes }]
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.path);
    const data = f.bytes;
    const crc = crc32(data);
    const local = new Uint8Array([
      0x50, 0x4b, 0x03, 0x04, ...u16(20), ...u16(0x0800), ...u16(0),
      ...u16(DOS_TIME), ...u16(DOS_DATE), ...u32(crc),
      ...u32(data.length), ...u32(data.length), ...u16(name.length), ...u16(0),
    ]);
    chunks.push(local, name, data);
    central.push({ name, crc, size: data.length, offset });
    offset += local.length + name.length + data.length;
  }
  const cdStart = offset;
  for (const e of central) {
    const hdr = new Uint8Array([
      0x50, 0x4b, 0x01, 0x02, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0),
      ...u16(DOS_TIME), ...u16(DOS_DATE), ...u32(e.crc),
      ...u32(e.size), ...u32(e.size), ...u16(e.name.length), ...u16(0), ...u16(0),
      ...u16(0), ...u16(0), ...u32(0), ...u32(e.offset),
    ]);
    chunks.push(hdr, e.name);
    offset += hdr.length + e.name.length;
  }
  chunks.push(new Uint8Array([
    0x50, 0x4b, 0x05, 0x06, ...u16(0), ...u16(0),
    ...u16(central.length), ...u16(central.length),
    ...u32(offset - cdStart), ...u32(cdStart), ...u16(0),
  ]));
  const total = chunks.reduce((a, c) => a + c.length, 0);
  const out = new Uint8Array(total);
  let pos = 0;
  for (const c of chunks) { out.set(c, pos); pos += c.length; }
  return out;
}

// ---- SpreadsheetML ----
// XML-escape + strip control chars Excel rejects (keep \t \n \r).
function esc(s) {
  return String(s)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function colRef(i) {
  let s = "";
  i += 1;
  while (i > 0) { i -= 1; s = String.fromCharCode(65 + (i % 26)) + s; i = Math.floor(i / 26); }
  return s;
}

export function sheetName(raw, taken) {
  let n = String(raw).replace(/[[\]:*?/\\]/g, " ").trim().slice(0, 31) || "Sheet";
  let candidate = n;
  let i = 2;
  while (taken.has(candidate)) candidate = `${n.slice(0, 28)} ${i++}`;
  taken.add(candidate);
  return candidate;
}

function cellXml(v, r, c, style) {
  if (v === null || v === undefined || v === "") return "";
  const ref = `${colRef(c)}${r + 1}`;
  const s = style ? ` s="${style}"` : "";
  if (typeof v === "number" && Number.isFinite(v)) return `<c r="${ref}"${s}><v>${v}</v></c>`;
  if (typeof v === "boolean") return `<c r="${ref}"${s} t="b"><v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}"${s} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
}

function sheetXml(rows, headerAt = 0) {
  const cols = [];
  const widths = [];
  for (const row of rows) {
    row.forEach((v, i) => {
      const len = v === null || v === undefined ? 0 : String(v).length;
      widths[i] = Math.max(widths[i] ?? 0, Math.min(len, 60));
    });
  }
  widths.forEach((w, i) => {
    cols.push(`<col min="${i + 1}" max="${i + 1}" width="${Math.max(10, w + 2)}" customWidth="1"/>`);
  });
  const body = rows.map((row, r) => {
    const style = r === headerAt ? 1 : r < headerAt && r === 0 ? 2 : 0;
    const cells = row.map((v, c) => cellXml(v, r, c, style)).join("");
    return `<row r="${r + 1}">${cells}</row>`;
  }).join("");
  const frozen = headerAt + 2;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<sheetViews><sheetView workbookViewId="0"><pane ySplit="${headerAt + 1}" topLeftCell="A${frozen}" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
${cols.length ? `<cols>${cols.join("")}</cols>` : ""}<sheetData>${body}</sheetData></worksheet>`;
}

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font>
<font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Calibri"/></font>
<font><b/><sz val="13"/><color rgb="FF3B2E75"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF7C3AED"/></patternFill></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf/></cellStyleXfs>
<cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" fillId="2" applyFont="1" applyFill="1"/><xf xfId="0" fontId="2" applyFont="1"/></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

// workbook: { sheets: [{ name, rows }] } → xlsx bytes (Uint8Array)
export function buildXlsx(workbook) {
  const taken = new Set();
  // Bible-style sheet anatomy: optional `pre` rows (title + summary line)
  // above the header row; the header row is styled + freeze-paned.
  const sheets = workbook.sheets.map((s) => ({
    name: sheetName(s.name, taken),
    rows: [...(s.pre ?? []), ...s.rows],
    headerAt: (s.pre ?? []).length,
  }));
  const n = sheets.length;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
${sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("\n")}
</Types>`;
  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;
  const wbXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets>${sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets>
</workbook>`;
  const wbRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("\n")}
<Relationship Id="rId${n + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;
  const files = [
    { path: "[Content_Types].xml", bytes: enc.encode(contentTypes) },
    { path: "_rels/.rels", bytes: enc.encode(rootRels) },
    { path: "xl/workbook.xml", bytes: enc.encode(wbXml) },
    { path: "xl/_rels/workbook.xml.rels", bytes: enc.encode(wbRels) },
    { path: "xl/styles.xml", bytes: enc.encode(STYLES) },
    ...sheets.map((s, i) => ({ path: `xl/worksheets/sheet${i + 1}.xml`, bytes: enc.encode(sheetXml(s.rows, s.headerAt)) })),
  ];
  return buildZip(files);
}
