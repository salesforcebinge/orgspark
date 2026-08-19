// Minimal RFC-4180 CSV reader. Handles quoted fields (commas, newlines,
// escaped quotes), CRLF, and a UTF-8 BOM. Replaces Python's csv module.

export function parseCSVRecords(text) {
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // BOM (utf-8-sig)
  const records = [];
  let field = "";
  let record = [];
  let inQuotes = false;
  let i = 0;
  const push = () => { record.push(field); field = ""; };
  const endRecord = () => { push(); records.push(record); record = []; };
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"') { inQuotes = true; i++; continue; }
    if (c === ",") { push(); i++; continue; }
    if (c === "\r") { if (text[i + 1] === "\n") i++; endRecord(); i++; continue; }
    if (c === "\n") { endRecord(); i++; continue; }
    field += c; i++;
  }
  if (field !== "" || record.length) endRecord();
  return records;
}

// Header-row variant, mirroring csv.DictReader: each row becomes an object
// keyed by the header; short rows leave keys undefined, extra cells drop.
export function parseCSVObjects(text) {
  const records = parseCSVRecords(text);
  if (!records.length) return [];
  const header = records[0];
  return records.slice(1)
    .filter((r) => !(r.length === 1 && r[0] === "")) // skip blank lines
    .map((r) => {
      const row = {};
      header.forEach((h, idx) => { row[h] = r[idx]; });
      return row;
    });
}
