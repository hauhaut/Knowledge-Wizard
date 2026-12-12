// Sign-in and token renewal (oauth.js) with the ChatGPT route's provider (codex-sub.js). Expected parameters are the Codex
// CLI's sign-in (its public client) and the OAuth RFCs; PKCE is checked with node:crypto, not with the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { panel, newExtension, viewOf } = require("./loader.cjs");

const plain = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(setImmediate);
const until = async check => { for (let i = 0; i < 200 && !check(); i++) await new Promise(r => setTimeout(r, 5)); assert.ok(check(), "never happened"); };
const TOKEN_URL = "https://auth.openai.com/oauth/token", REDIRECT = "http://localhost:1455/auth/callback";
// a JWT as the token endpoint hands it over: base64url header.payload.signature. The account id claim path is OpenAI's;
// exp is in seconds (RFC 7519, NumericDate)
const jwt = claims => [{ alg: "RS256" }, claims].map(part => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".") + ".signature";
const ACCOUNT = "acct-kw-1a2b";
const tokens = (n, { exp = 2000000000, account = ACCOUNT, refresh = true } = {}) => ({
  id_token: jwt({ ...(account && { "https://api.openai.com/auth": { chatgpt_account_id: account } }), exp }),
  access_token: jwt({ exp, n }), ...(refresh && { refresh_token: "refresh-" + n }),
});

// A panel whose token endpoint answers with `answer(fields)` (a token response, or a Response); posts records each form,
// created the tabs sign-in opened, session the extension's session storage. The route is allowed, as Settings stores it.
async function signInPanel(answer = () => tokens(1), stored = { rememberHistory: false, signIns: { codex: true } }) {
  const posts = [], created = [], session = {};
  const h = panel({ stored, route: async (url, options) => {
    if (url === "https://chatgpt.com/backend-api/codex/models?client_version=99.0.0") return Response.json(require("../fixtures/codex-models.json"));
    if (url !== TOKEN_URL) return new Response("", { status: 404 });
    const fields = Object.fromEntries(new URLSearchParams(options.body));
    posts.push({ fields, type: options.headers["Content-Type"] });
    await tick(); await tick(); // still answering while another view asks
    const out = await answer(fields);
    return out instanceof Response ? out : Response.json(out);
  } });
  h.chrome.storage.session = {
    get: async key => ({ [key]: structuredClone(session[key]) }),
    set: async patch => { Object.assign(session, structuredClone(patch)); },
    remove: async key => { delete session[key]; },
  };
  h.chrome.tabs.create = async ({ url }) => { created.push(url); return { id: 77 }; };
  await h.run("loadCfg()");
  return { h, posts, created, session };
}
const start = async s => { await s.h.run('oauthStart("codex")'); return new URL(s.created.at(-1)); };
const finish = (s, address) => s.h.run(`oauthFinish(${JSON.stringify(address)}).then(c => c && c.id, e => ({ error: e.message }))`);
// the codex pair in the secrets database, read with IndexedDB itself (tests/browser/secrets-util.cjs)
const stored = async s => (await s.h.secrets())?.[s.h.run('cfg.connections.find(c => c.kind === "codex")?.id')];

test("sign-in opens the authorize page with the Codex client's parameters and an S256 challenge of the stored verifier", async () => {
  const s = await signInPanel();
  const url = await start(s), login = s.session.oauthLogin;
  // the Codex CLI's authorize request: its client, scopes and flow parameters
  assert.equal(url.origin + url.pathname, "https://auth.openai.com/oauth/authorize");
  const params = Object.fromEntries(url.searchParams);
  assert.deepEqual({ ...params, code_challenge: undefined, state: undefined }, {
    response_type: "code", client_id: "app_EMoamEEZ73f0CkXaXp7hrann", redirect_uri: REDIRECT,
    scope: "openid profile email offline_access api.connectors.read api.connectors.invoke", code_challenge: undefined, code_challenge_method: "S256",
    id_token_add_organizations: "true", codex_cli_simplified_flow: "true", state: undefined, originator: "codex_cli_rs",
  });
  // RFC 7636 §4.1-4.2: a 43-character base64url verifier (32 random bytes), challenge = BASE64URL(SHA256(verifier))
  assert.match(login.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(params.code_challenge, createHash("sha256").update(login.verifier).digest("base64url"));
  assert.equal(params.state, login.state);
  assert.match(login.state, /^[A-Za-z0-9_-]{43}$/);
  const again = await start(s);
  assert.notEqual(again.searchParams.get("state"), params.state, "every sign-in has its own state and verifier");
});

test("the redirect address finishes sign-in: the code is exchanged with the verifier and the pair lives in secrets only", async () => {
  const s = await signInPanel();
  const url = await start(s), { verifier, state } = s.session.oauthLogin;
  const id = await finish(s, `${REDIRECT}?code=AUTH-CODE&scope=openid&state=${state}`);
  // a form-encoded authorization_code grant with the same redirect_uri and the verifier (RFC 6749 §4.1.3, RFC 7636 §4.5)
  assert.deepEqual(s.posts, [{ type: "application/x-www-form-urlencoded", fields: { grant_type: "authorization_code", code: "AUTH-CODE", redirect_uri: REDIRECT, client_id: "app_EMoamEEZ73f0CkXaXp7hrann", code_verifier: verifier } }]);
  assert.equal(createHash("sha256").update(s.posts[0].fields.code_verifier).digest("base64url"), url.searchParams.get("code_challenge"));
  const sent = tokens(1);
  assert.deepEqual(plain(await stored(s)), { access: sent.access_token, refresh: "refresh-1", expires: 2000000000 * 1000, accountId: ACCOUNT });
  assert.ok(!JSON.stringify(s.h.store).includes("refresh-1"), "tokens are kept in the secrets database only, never in storage.local");
  assert.equal(s.session.oauthLogin, undefined, "the waiting sign-in is done");
  assert.deepEqual(plain(s.h.run("cfg.connections.at(-1)")), { id, kind: "codex", name: "ChatGPT (Codex)", base: "https://chatgpt.com/backend-api/codex" });
  assert.equal(s.h.run("modelsOf(cfg.connections.at(-1).id).length"), 12, "the models the backend lists for the new sign-in (tests/fixtures/codex-models.json)");
});

test("a pasted query works too; another sign-in's state or a provider error is refused and the sign-in keeps waiting", async () => {
  const s = await signInPanel();
  await start(s);
  const { state } = s.session.oauthLogin;
  assert.match((await finish(s, `${REDIRECT}?code=X&state=not-this-one`)).error, /not from the sign-in that is waiting/);
  // error and error_description from the redirect (RFC 6749 §4.1.2.1)
  assert.match((await finish(s, `${REDIRECT}?error=access_denied&error_description=User%20cancelled&state=${state}`)).error, /^Sign-in failed: access_denied — User cancelled/);
  assert.equal(s.posts.length, 0);
  assert.ok(s.session.oauthLogin, "still waiting");
  assert.equal(typeof await finish(s, `code=PASTED&state=${state}`), "string");
  assert.equal(s.posts[0].fields.code, "PASTED");
});

test("the account id comes from the id token, else the access token; without one sign-in fails", async () => {
  const fromAccess = await signInPanel(() => ({ ...tokens(1, { account: null }), access_token: jwt({ exp: 2000000000, "https://api.openai.com/auth": { chatgpt_account_id: "acct-from-access" } }) }));
  await start(fromAccess);
  await finish(fromAccess, `${REDIRECT}?code=C&state=${fromAccess.session.oauthLogin.state}`);
  assert.equal((await stored(fromAccess)).accountId, "acct-from-access");
  const none = await signInPanel(() => tokens(1, { account: null }));
  await start(none);
  assert.match((await finish(none, `${REDIRECT}?code=C&state=${none.session.oauthLogin.state}`)).error, /no account id/);
  assert.equal((await none.h.secrets())?.[none.h.run('newConnection("codex", OAUTH.codex.base).id')], undefined);
});

// ---- renewal ----
const SIGNED_IN = (expires, n = 1) => ({ access: "access-" + n, refresh: "refresh-" + n, expires, accountId: ACCOUNT });
async function signedIn(answer, expires = Date.now() + 30000) {
  const s = await signInPanel(answer);
  await s.h.run(`(async () => { const conn = newConnection("codex", OAUTH.codex.base, { name: "ChatGPT (Codex)" }); await saveCfg({ connections: [conn] });
    await setSecrets({ [conn.id]: ${JSON.stringify(SIGNED_IN(expires))} }); globalThis.conn = conn; })()`);
  return s;
}
const access = (s, rejected) => s.h.run(`oauthAccess(conn${rejected ? ", " + JSON.stringify(rejected) : ""}).catch(e => ({ error: e.message, status: e.status }))`);

test("a token 60 s or less from expiry is renewed with a refresh_token grant and the rotated pair is saved", async () => {
  const s = await signedIn(() => tokens(2));
  const fresh = await access(s);
  assert.deepEqual(s.posts.map(p => p.fields), [{ grant_type: "refresh_token", refresh_token: "refresh-1", client_id: "app_EMoamEEZ73f0CkXaXp7hrann" }]);
  assert.equal(fresh, tokens(2).access_token);
  assert.deepEqual(plain(await stored(s)), { access: tokens(2).access_token, refresh: "refresh-2", expires: 2000000000 * 1000, accountId: ACCOUNT });
});

test("a renewal that returns no refresh token keeps the old one", async () => {
  const s = await signedIn(() => tokens(2, { refresh: false }));
  await access(s);
  assert.equal((await stored(s)).refresh, "refresh-1");
});

test("a token far from expiry is used as it is", async () => {
  const s = await signedIn(() => tokens(2), Date.now() + 3600e3);
  assert.equal(await access(s), "access-1");
  assert.equal(s.posts.length, 0);
});

test("a token a request was refused with is renewed even before its expiry", async () => {
  const s = await signedIn(() => tokens(2), Date.now() + 3600e3);
  assert.equal(await access(s, "access-1"), tokens(2).access_token);
  assert.equal(s.posts.length, 1);
});

test("two views renew one expired pair once: the second waits for the lock and uses the saved pair", async () => {
  const s = await signedIn(() => tokens(2));
  const other = viewOf(s.h); // one extension: one storage, one secrets database
  await other.run("loadCfg()");
  await other.run("globalThis.conn = cfg.connections[0]");
  const both = await Promise.all([access(s), other.run("oauthAccess(conn)")]);
  assert.equal(s.posts.length, 1, "one refresh_token grant");
  assert.deepEqual(both, [tokens(2).access_token, tokens(2).access_token]);
  assert.equal((await stored(s)).refresh, "refresh-2", "the rotated pair is the one saved");
});

test("a view holding the old pair uses the one another view renewed instead of spending the rotated refresh token", async () => {
  const s = await signedIn(() => tokens(2));
  // a view the renewal's message has not reached: same database, but it hears nothing
  const stale = viewOf(s.h, { ...s.h.extension, BroadcastChannel: newExtension().BroadcastChannel });
  await stale.run("loadCfg()");
  await stale.run("globalThis.conn = cfg.connections[0]");
  await access(s); // the first view renews; the stale view's copy of secrets still has refresh-1
  assert.equal(stale.run("secrets[conn.id].refresh"), "refresh-1");
  assert.equal(await stale.run("oauthAccess(conn)"), tokens(2).access_token);
  assert.equal(s.posts.length, 1);
});

// a 4xx other than 408 or 429 means the grant was replaced; 408, 429 and 5xx are worth waiting for
test("a refused renewal deletes the pair and asks to sign in again; 408, 429 and 5xx keep it", async () => {
  const gone = await signedIn(() => new Response('{"error":"invalid_grant","error_description":"Refresh token reused"}', { status: 400 }));
  const out = await access(gone);
  assert.equal(out.status, 401);
  assert.match(out.error, /Sign in again/);
  assert.equal(await stored(gone), undefined);
  for (const status of [408, 429, 503]) {
    const busy = await signedIn(() => new Response("busy", { status }));
    assert.equal((await access(busy)).status, status);
    assert.equal((await stored(busy)).refresh, "refresh-1");
  }
});

test("a key another view saves while a renewal is on the wire is kept", async () => {
  let other;
  const s = await signedIn(async () => { await other.run('saveSecret("other", "saved-meanwhile")'); return tokens(2); });
  other = viewOf(s.h);
  await other.run("loadCfg()");
  await access(s);
  assert.equal((await s.h.secrets()).other.apiKey, "saved-meanwhile");
  assert.equal((await stored(s)).refresh, "refresh-2");
});

test("signing out while a renewal is on the wire leaves the connection signed out", async () => {
  let s, signOut;
  s = await signedIn(async () => { signOut = s.h.run("oauthSignOut(conn)"); await tick(); return tokens(2); });
  await access(s);
  await signOut;
  assert.equal(await stored(s), undefined);
});

test("without a pair there is nothing to renew: sign in first", async () => {
  const s = await signInPanel();
  await s.h.run('(async () => { const conn = newConnection("codex", OAUTH.codex.base); await saveCfg({ connections: [conn] }); globalThis.conn = conn; })()');
  assert.match((await access(s)).error, /Sign in to ChatGPT \(Codex\)/);
});

// README, ChatGPT sign-in: the route is off until you switch it on. The switch is the one storage holds, whatever a view read earlier:
// with the side panel and an expanded tab open, the other view may have switched it off since
test("a view that still reads the route as allowed cannot finish, start or send once it is switched off in another view", async () => {
  const s = await signInPanel(() => tokens(1), { rememberHistory: false, signIns: { codex: true } });
  await start(s);
  const { state } = s.session.oauthLogin;
  const other = viewOf(s.h);
  await other.run("loadCfg()");
  await other.run("saveCfg({ signIns: { codex: false } })"); // this view hears nothing of it: its cfg still says the route is allowed
  assert.equal(s.h.run("cfg.signIns.codex"), true);
  assert.match((await finish(s, `${REDIRECT}?code=AUTH-CODE&state=${state}`)).error, /ChatGPT \(Codex\) sign-in is off/);
  assert.deepEqual([s.posts.length, await stored(s), s.session.oauthLogin], [0, undefined, undefined], "no code exchanged, no pair kept, nothing left waiting");
  assert.match(await s.h.run('oauthStart("codex").then(() => "started", e => e.message)'), /sign-in is off/);
  assert.equal(s.created.length, 1, "no second sign-in tab");
  // a pair kept while the switch is off (1.3.0 could keep one this way): no request carries it
  await s.h.run(`(async () => { const conn = newConnection("codex", OAUTH.codex.base, { name: "ChatGPT (Codex)" }); globalThis.conn = conn;
    await saveCfg({ connections: [conn], catalogs: { [conn.id]: { at: Date.now(), models: [{ id: "gpt-9-atlas" }] } }, selection: { connectionId: conn.id, model: "gpt-9-atlas" } });
    await setSecrets({ [conn.id]: ${JSON.stringify(SIGNED_IN(Date.now() + 3600e3))} }); })()`);
  const asked = await s.h.run('(async () => { try { for await (const d of chatStream({ messages: [{ role: "user", content: "hi" }], max_tokens: 100 }, new AbortController().signal)) {} return "answered"; } catch (e) { return e.message; } })()');
  assert.match(asked, /sign-in is off/);
  assert.equal(await s.h.run("refreshModels(conn)"), false);
  assert.deepEqual(s.h.other.filter(r => r.url.startsWith("https://chatgpt.com/")).map(r => r.url), []);
});

// The same while the code is being exchanged: a sign-in that comes back after the route was switched off keeps neither its pair nor its
// connection
test("a sign-in whose code exchange finishes after another view switched the route off keeps no pair and adds no connection", async () => {
  let other;
  const s = await signInPanel(async () => { await other.run("saveCfg({ signIns: { codex: false } })"); return tokens(1); });
  other = viewOf(s.h);
  await other.run("loadCfg()");
  await start(s);
  const { state } = s.session.oauthLogin;
  assert.match((await finish(s, `${REDIRECT}?code=AUTH-CODE&state=${state}`)).error, /ChatGPT \(Codex\) sign-in is off/);
  assert.equal(s.posts.length, 1, "the code was exchanged before the switch was read again");
  assert.deepEqual([await s.h.secrets(), s.h.store.connections, s.session.oauthLogin], [{}, [], undefined], "no pair, no connection, nothing left waiting");
});

test("signing out deletes the pair from the secrets database; another view's change to secrets reaches this view", async () => {
  const s = await signedIn(() => tokens(2), Date.now() + 3600e3);
  await s.h.run("oauthSignOut(conn)");
  assert.equal(await stored(s), undefined);
  assert.equal(s.h.run("secrets[conn.id]"), undefined);
  const other = viewOf(s.h);
  await other.run("loadCfg()");
  await other.run('saveSecret("other", "k")');
  await until(() => s.h.run("secrets.other?.apiKey") === "k");
  assert.deepEqual(plain(s.h.run("secrets")), { other: { apiKey: "k" } });
});
