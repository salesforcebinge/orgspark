// orgspark browser file intake — collects { path, file } pairs from drag-drop
// (webkitGetAsEntry, needed for directory drops) or a webkitdirectory input.
// Reading + parsing happens in the parser worker (see parser-worker.js), so the
// main thread never blocks on large artifacts.

function entryToFiles(entry, prefix) {
  return new Promise((resolve) => {
    if (entry.isFile) {
      entry.file((file) => resolve([{ path: prefix + entry.name, file }]), () => resolve([]));
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const all = [];
      const readBatch = () => {
        reader.readEntries(async (entries) => {
          if (!entries.length) {
            resolve(all);
            return;
          }
          for (const e of entries) {
            all.push(...(await entryToFiles(e, `${prefix + entry.name}/`)));
          }
          readBatch(); // readEntries returns at most ~100 per call — keep draining
        }, () => resolve(all));
      };
      readBatch();
    } else {
      resolve([]);
    }
  });
}

// DataTransfer (drop event) -> [{ path, file }]. Handles files AND directories.
export async function fromDataTransfer(dataTransfer) {
  const out = [];
  const items = [...(dataTransfer.items ?? [])];
  const entries = items
    .map((it) => it.webkitGetAsEntry?.())
    .filter(Boolean);
  if (entries.length) {
    for (const entry of entries) {
      out.push(...(await entryToFiles(entry, "")));
    }
    return out;
  }
  // Fallback: flat file list (no directory support in this browser)
  for (const file of dataTransfer.files ?? []) {
    out.push({ path: file.name, file });
  }
  return out;
}

// <input type="file" webkitdirectory multiple> -> [{ path, file }]
export function fromInput(inputEl) {
  return [...inputEl.files].map((file) => ({
    path: file.webkitRelativePath || file.name,
    file,
  }));
}

// Recognizes a previously downloaded orgspark/orgscope signals or findings
// envelope (the session-resume / delta tokens).
export function detectEnvelope(doc) {
  if (!doc || typeof doc !== "object" || !doc.meta) return null;
  if (Array.isArray(doc.signals)) return "signals";
  if (Array.isArray(doc.findings)) return "findings";
  return null;
}
