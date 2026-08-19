// orgspark — BYOK key handling. The ONLY module that touches the API key.
// Default: sessionStorage (forgotten when the tab closes). localStorage only
// via the explicit "remember on this device" opt-in. Never logged, never in
// URLs, never in artifacts; sent only to api.anthropic.com (CSP-enforced).

const KEY = "orgspark.apiKey";

export function getKey() {
  return sessionStorage.getItem(KEY) ?? localStorage.getItem(KEY) ?? "";
}

export function setKey(key, remember = false) {
  clearKey();
  if (!key) return;
  (remember ? localStorage : sessionStorage).setItem(KEY, key);
}

export function clearKey() {
  sessionStorage.removeItem(KEY);
  localStorage.removeItem(KEY);
}

export function isRemembered() {
  return localStorage.getItem(KEY) !== null;
}

export function keyStatus() {
  const k = getKey();
  if (!k) return { connected: false, label: "Not connected" };
  const masked = `${k.slice(0, 10)}…${k.slice(-4)}`;
  return {
    connected: true,
    label: `Connected (${masked}) — ${isRemembered() ? "remembered on this device" : "this tab only"}`,
  };
}
