// orgspark — Salesforce org connect: OAuth 2.0 Authorization Code + PKCE for a
// PUBLIC client (External Client App, no secret — the code_verifier is the
// client's proof). Fully browser-direct: requires the org's one-time setup
// (ECA + CORS allowlist + "Enable CORS for OAuth endpoints"), documented on
// the Connect page. All calls target the org's My Domain, never
// login.salesforce.com. Tokens live in sessionStorage for this tab only.

const AUTH_KEY = "orgspark.sfAuth";
const PENDING_KEY = "orgspark.sfPending";
export const SCOPES = "api web refresh_token";

// --- PKCE primitives (RFC 7636, S256) ---
const b64url = (bytes) => btoa(String.fromCharCode(...bytes))
  .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");

export function randomVerifier() {
  const bytes = new Uint8Array(64);
  crypto.getRandomValues(bytes);
  return b64url(bytes); // 86 chars — within RFC 43..128
}

export async function challengeS256(verifier) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return b64url(new Uint8Array(digest));
}

// --- URL + wire shapes ---
export function normalizeMyDomain(input) {
  let v = (input ?? "").trim();
  if (!v) return null;
  if (!/^https?:\/\//.test(v)) v = `https://${v}`;
  const u = new URL(v);
  if (u.protocol !== "https:") return null;
  if (u.hostname === "login.salesforce.com" || u.hostname === "test.salesforce.com") return null; // My Domain required for CORS
  return `https://${u.hostname}`;
}

export function redirectUri() {
  return new URL("oauth/callback/", document.baseURI).href;
}

export function buildAuthUrl({ myDomain, clientId, redirect, state, challenge }) {
  const u = new URL(`${myDomain}/services/oauth2/authorize`);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("client_id", clientId);
  u.searchParams.set("redirect_uri", redirect);
  u.searchParams.set("scope", SCOPES);
  u.searchParams.set("state", state);
  u.searchParams.set("code_challenge", challenge);
  u.searchParams.set("code_challenge_method", "S256");
  return u.href;
}

// --- storage ---
export const getAuth = () => JSON.parse(sessionStorage.getItem(AUTH_KEY) ?? "null");
export const clearAuth = () => { sessionStorage.removeItem(AUTH_KEY); sessionStorage.removeItem(PENDING_KEY); };
const saveAuth = (a) => sessionStorage.setItem(AUTH_KEY, JSON.stringify(a));

// Identity from the token response's `id` URL: .../id/<orgId>/<userId>
export function parseIdentityUrl(idUrl) {
  const m = /\/id\/([a-zA-Z0-9]{15,18})\/([a-zA-Z0-9]{15,18})/.exec(idUrl ?? "");
  return m ? { orgId: m[1], userId: m[2] } : {};
}

async function tokenRequest(myDomain, params) {
  const res = await fetch(`${myDomain}/services/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(body.error_description ?? body.error
      ?? `token endpoint ${res.status} — is "Enable CORS for OAuth endpoints" ticked and this origin allowlisted?`);
  }
  return body;
}

// --- the login flow (popup + postMessage relay from oauth/callback/) ---
export function startLogin({ myDomain, clientId }) {
  return new Promise(async (resolve, reject) => {
    try {
      const verifier = randomVerifier();
      const state = randomVerifier().slice(0, 32);
      const challenge = await challengeS256(verifier);
      const redirect = redirectUri();
      sessionStorage.setItem(PENDING_KEY, JSON.stringify({ verifier, state, myDomain, clientId, redirect }));

      const popup = window.open(
        buildAuthUrl({ myDomain, clientId, redirect, state, challenge }),
        "orgspark-sf-login", "width=520,height=680",
      );
      if (!popup) { reject(new Error("Popup blocked — allow popups for this site and retry.")); return; }

      const timer = setInterval(() => {
        if (popup.closed) { cleanup(); reject(new Error("Login window closed before completing.")); }
      }, 800);

      const onMsg = async (e) => {
        if (e.origin !== window.location.origin) return;
        const d = e.data;
        if (!d || d.type !== "orgspark-oauth") return;
        cleanup();
        try {
          const pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) ?? "null");
          sessionStorage.removeItem(PENDING_KEY);
          if (d.error) throw new Error(d.error_description ?? d.error);
          if (!pending || d.state !== pending.state) throw new Error("State mismatch — login rejected (possible CSRF). Try again.");
          const tok = await tokenRequest(pending.myDomain, {
            grant_type: "authorization_code",
            code: d.code,
            client_id: pending.clientId,
            redirect_uri: pending.redirect,
            code_verifier: pending.verifier,
          });
          const auth = {
            accessToken: tok.access_token,
            refreshToken: tok.refresh_token ?? null,
            instanceUrl: tok.instance_url ?? pending.myDomain,
            myDomain: pending.myDomain,
            clientId: pending.clientId,
            identity: parseIdentityUrl(tok.id),
            issuedAt: new Date().toISOString(),
          };
          saveAuth(auth);
          resolve(auth);
        } catch (err) {
          reject(err);
        }
      };
      const cleanup = () => { clearInterval(timer); window.removeEventListener("message", onMsg); };
      window.addEventListener("message", onMsg);
    } catch (e) {
      reject(e);
    }
  });
}

async function refresh() {
  const a = getAuth();
  if (!a?.refreshToken) throw new Error("Session expired — reconnect the org.");
  const tok = await tokenRequest(a.myDomain, {
    grant_type: "refresh_token",
    refresh_token: a.refreshToken,
    client_id: a.clientId,
  });
  const next = { ...a, accessToken: tok.access_token, issuedAt: new Date().toISOString() };
  if (tok.refresh_token) next.refreshToken = tok.refresh_token;
  saveAuth(next);
  return next;
}

// Authenticated fetch against the connected org, with one auto-refresh on 401.
export async function sfFetch(path, { retryOn401 = true } = {}) {
  const a = getAuth();
  if (!a) throw new Error("No org connected.");
  const res = await fetch(`${a.instanceUrl}${path}`, {
    headers: { Authorization: `Bearer ${a.accessToken}` },
  });
  if (res.status === 401 && retryOn401) {
    await refresh();
    return sfFetch(path, { retryOn401: false });
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const msg = Array.isArray(body) ? body[0]?.message : body?.message;
    throw new Error(msg ?? `Salesforce API ${res.status} on ${path}`);
  }
  return res.json();
}
