// orgspark — artifact downloads. Everything the user takes away is a Blob
// minted in their own browser; nothing round-trips anywhere.

export function download(filename, content, mime = "application/octet-stream") {
  const blob = content instanceof Blob ? content : new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const downloadJSON = (name, obj) =>
  download(name, JSON.stringify(obj, null, 2) + "\n", "application/json");
export const downloadHTML = (name, html) => download(name, html, "text/html");
export const downloadCSV = (name, csv) => download(name, csv, "text/csv");
export const downloadMD = (name, md) => download(name, md, "text/markdown");
export const downloadXLSX = (name, bytes) =>
  download(name, new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
