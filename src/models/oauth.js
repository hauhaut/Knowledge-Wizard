"use strict";

// ---------- subscription sign-in ----------
// A subscription route registers its provider in OAUTH[kind] (codex-sub.js); a build without the route's file offers no
// such sign-in. Knowledge Wizard signs in on its own grant, never with the tokens of a CLI or another app:
// refresh tokens rotate, so a shared grant signs one side out. PKCE runs in a normal tab; the provider
// redirects to a fixed loopback address that nothing serves, background.js records that address from tabs.onUpdated, and
// the panel exchanges the code (pasting the address does the same). Tokens { access, refresh, expires, accountId } live in
// secrets[connectionId] only.
const OAUTH = {};
DEFAULTS.signIns = {}; // kind -> true once the user allowed that route in Settings → Connections (off by default)
const oauthB64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
// One connection's pair changes under its own lock, across the panel, tabs and windows: renewal, sign-in and sign-out
const oauthLocked = (conn, fn) => navigator.locks.request("kw-oauth-" + conn.id, fn);
// Sign-in, its finish and every request refuse while the route is off, as storage holds the switch: another view may have turned it
// off since this one read cfg
async function oauthAllowed(kind) {
  const { signIns } = await chrome.storage.local.get({ signIns: {} });
  if (!signIns[kind]) throw new Error(`${OAUTH[kind].name} sign-in is off. Allow it under Settings → Connections → Sign in with a subscription.`);
}

// Sets or removes one connection's pair, as a change to the secrets as stored right now: only that entry is written, whatever
// other views saved meanwhile
async function oauthSave(conn, pair) {
  const stored = await kwSecretsRead();
  await setSecrets(Object.fromEntries(Object.entries({ ...stored, [conn.id]: pair }).filter(([, value]) => value)), stored);
}

// Opens the provider's sign-in page in a tab. The verifier and state are 32 random bytes each, the challenge their S256 hash
// (RFC 7636); the waiting sign-in lives in session storage, which the browser keeps in memory and never syncs.
async function oauthStart(kind) {
  await oauthAllowed(kind);
  const p = OAUTH[kind], random = () => oauthB64(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = random(), state = random(), url = new URL(p.authorize);
  const challenge = oauthB64(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  for (const [key, value] of Object.entries({ response_type: "code", client_id: p.client, redirect_uri: p.redirect, scope: p.scope, code_challenge: challenge, code_challenge_method: "S256", state, ...p.params })) url.searchParams.set(key, value);
  await chrome.storage.session.set({ oauthLogin: { kind, verifier, state, redirect: p.redirect } });
  await chrome.tabs.create({ url: url.href });
}

// POST to a provider's token endpoint, form-encoded as OpenAI's takes it
async function oauthPost(p, fields) {
  const r = await postTo(p.token, body => fetch(p.token, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body }), new URLSearchParams(fields));
  const detail = await r.text();
  if (!r.ok) throw Object.assign(new Error(`the ${p.name} sign-in server answered ${r.status}${detail ? ": " + redactSecrets(detail).slice(0, 300) : ""}`), { status: r.status });
  return JSON.parse(detail);
}

// Finishes the waiting sign-in from its redirect address, captured by background.js or pasted (the whole address or its
// query). The state must be the one this sign-in sent, an error response included (RFC 6749
// §4.1.2.1 returns the state with it): any page can open the loopback address with a query of its own, and its text must not
// show here. A provider error or another sign-in's address leaves it waiting. One view exchanges the code: the others find the
// sign-in done. Returns the connection.
function oauthFinish(address) {
  return navigator.locks.request("kw-oauth-sign-in", async () => {
    const { oauthLogin: login } = await chrome.storage.session.get("oauthLogin");
    if (!login) return null;
    const allowed = () => oauthAllowed(login.kind).catch(async e => { await chrome.storage.session.remove("oauthLogin"); throw e; }); // and it waits no more
    await allowed();
    const q = new URLSearchParams(address.trim().replace(/^[^?]*\?/, "").split("#")[0]), p = OAUTH[login.kind];
    if (q.get("state") !== login.state || !(q.get("code") || q.get("error"))) throw new Error("This address is not from the sign-in that is waiting. Copy the address of the sign-in tab once it stops loading, or sign in again.");
    if (q.get("error")) throw new Error(`Sign-in failed: ${q.get("error")}${q.get("error_description") ? " — " + q.get("error_description") : ""}. Sign in again.`);
    const conn = cfg.connections.find(c => c.kind === login.kind) || newConnection(login.kind, p.base, { name: p.name });
    const pair = p.pair(await oauthPost(p, { grant_type: "authorization_code", code: q.get("code"), redirect_uri: p.redirect, client_id: p.client, code_verifier: login.verifier }));
    // after a renewal still on the wire, so the new grant is the one kept; and not at all once the route was switched off meanwhile
    await oauthLocked(conn, async () => { await allowed(); await oauthSave(conn, pair); });
    await chrome.storage.session.remove("oauthLogin");
    if (!connectionOf(conn.id)) await saveCfg({ connections: [...cfg.connections, conn] });
    await refreshModels(conn);
    return conn;
  });
}

// A valid access token for a signed-in connection. Refresh tokens rotate, so one renewal runs at a time across the panel,
// tabs and windows (navigator.locks). It starts from the pair in storage, which another view may have renewed, and saves
// the new pair before anything uses it. rejected: the token a request was refused with (401). A refusal other than 408 or
// 429 means the grant is gone: the pair is deleted.
async function oauthAccess(conn, rejected) {
  await oauthAllowed(conn.kind);
  const p = OAUTH[conn.kind], usable = pair => pair?.access && pair.access !== rejected && !(pair.expires && pair.expires - p.early <= Date.now());
  if (usable(secrets[conn.id])) return secrets[conn.id].access;
  return oauthLocked(conn, async () => {
    const stored = await kwSecretsRead(), pair = stored[conn.id];
    if (usable(pair)) { secrets = stored; return pair.access; }
    if (!pair?.refresh) throw Object.assign(new Error(`Sign in to ${p.name} in Settings → Connections first.`), { status: 401 });
    let next;
    try { next = p.pair(await oauthPost(p, { grant_type: "refresh_token", refresh_token: pair.refresh, client_id: p.client }), pair); }
    catch (e) {
      if (!(e.status >= 400 && e.status < 500 && e.status !== 408 && e.status !== 429)) throw e;
      await oauthSave(conn);
      throw Object.assign(new Error(`${p.name} ended this sign-in (${e.message}). Sign in again in Settings → Connections.`), { status: 401 });
    }
    await oauthSave(conn, next);
    return next.access;
  });
}

// A request with the connection's token. A 401 renews the token once and sends the request again; headers(pair) adds what
// the route needs from the pair.
async function oauthFetch(conn, url, init, headers) {
  let token = await oauthAccess(conn);
  for (let retried = false; ; retried = true) {
    const r = await fetch(url, { ...init, headers: { ...headers(secrets[conn.id]), Authorization: "Bearer " + token } });
    if (r.status !== 401 || retried) return r;
    await r.body?.cancel();
    token = await oauthAccess(conn, token);
  }
}

// after a renewal still on the wire, which would otherwise save its pair again
const oauthSignOut = conn => oauthLocked(conn, () => oauthSave(conn));
