// orgspark OAuth callback relay: hands the authorization code (and state)
// back to the opener page — same origin only — and closes. No secrets exist
// here: the code is single-use and only redeemable with the PKCE verifier the
// opener holds.
(function () {
  var q = new URLSearchParams(window.location.search);
  var payload = {
    type: "orgspark-oauth",
    code: q.get("code"),
    state: q.get("state"),
    error: q.get("error"),
    error_description: q.get("error_description"),
  };
  if (window.opener) {
    window.opener.postMessage(payload, window.location.origin);
    document.getElementById("msg").textContent = "Login complete — you can close this window.";
    setTimeout(function () { window.close(); }, 400);
  } else {
    document.getElementById("msg").textContent =
      "This page completes the org login. Open orgspark and use Connect — this window can be closed.";
  }
})();
