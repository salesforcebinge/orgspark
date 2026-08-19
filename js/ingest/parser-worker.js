// orgspark parser worker — the whole ingest pipeline runs off the main thread.
// mini-xml.js (no DOMParser) makes every parser worker-safe, including metadata.
//
// postMessage in:  { files: [{ path, file }], org }
// postMessage out: { type: "progress", read, total } while reading,
//                  { type: "done", envelope } | { type: "error", message }

import { ingest } from "./signals.js";

self.onmessage = async (ev) => {
  const { files, org } = ev.data;
  try {
    const withText = [];
    let read = 0;
    for (const { path, file } of files) {
      withText.push({ path, text: await file.text() });
      read += 1;
      if (read % 25 === 0 || read === files.length) {
        self.postMessage({ type: "progress", read, total: files.length });
      }
    }
    const envelope = ingest(withText, org);
    self.postMessage({ type: "done", envelope });
  } catch (e) {
    self.postMessage({ type: "error", message: e.message });
  }
};
