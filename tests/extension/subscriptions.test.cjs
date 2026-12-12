const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { createHash } = require("node:crypto");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");
const frames = require("../fixtures/responses-stream.cjs");
const listed = require("../fixtures/codex-models.json");
const { storedSecrets } = require("../browser/secrets-util.cjs");

// The installed extension against a local stand-in for ChatGPT's sign-in and the Codex backend. Only the addresses of the authorize
// page, the token endpoint and the API change; the redirect stays the fixed http://localhost:1455/auth/callback, where nothing
// listens, so the extension has to read the code from the tab itself. The model list the stand-in serves is
// tests/fixtures/codex-models.json.
const jwt = claims => [{ alg: "RS256" }, claims].map(part => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".") + ".signature";
const TOKENS = n => ({ id_token: jwt({ exp: 2000000000, "https://api.openai.com/auth": { chatgpt_account_id: "acct-ext-9z8y" } }), access_token: jwt({ exp: 2000000000, n }), refresh_token: "refresh-" + n });

async function launch(t) {
  const seen = { authorize: [], token: [], api: [], lists: [] };
  let issued = 0;
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost"), chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    if (url.pathname === "/oauth/authorize") {
      // RFC 6749 §4.1.2: the authorization server sends the browser to redirect_uri with a code and the state it received
      seen.authorize.push(Object.fromEntries(url.searchParams));
      res.writeHead(302, { Location: `${url.searchParams.get("redirect_uri")}?code=CODE-${seen.authorize.length}&state=${encodeURIComponent(url.searchParams.get("state"))}` });
      return res.end();
    }
    if (url.pathname === "/oauth/token") {
      const fields = Object.fromEntries(new URLSearchParams(body));
      seen.token.push({ fields, type: req.headers["content-type"], origin: req.headers.origin });
      if (fields.grant_type === "refresh_token") await new Promise(done => setTimeout(done, 400)); // still answering when the other view asks
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(TOKENS(++issued)));
    }
    if (url.pathname === "/api/models") {
      seen.lists.push({ query: url.search, headers: req.headers });
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify(listed));
    }
    if (url.pathname === "/api/responses") {
      seen.api.push({ headers: req.headers, body: JSON.parse(body) });
      res.setHeader("Content-Type", "text/event-stream");
      return res.end(frames.TEXT);
    }
    res.writeHead(404).end();
  });
  await new Promise(done => server.listen(0, "127.0.0.1", done));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).host;
  await worker.evaluate(() => chrome.storage.local.set({ rememberHistory: false }));
  const openView = async () => {
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/src/panel/panel.html`);
    await page.evaluate(() => panelReady);
    await page.evaluate(origin => Object.assign(OAUTH.codex, { authorize: origin + "/oauth/authorize", token: origin + "/oauth/token", base: origin + "/api" }), origin);
    return page;
  };
  // allow the route, press Sign in, and wait for the tab background.js closes once it has read the redirect
  const signIn = async (panel, name, label) => {
    await panel.locator("#gear").click();
    await panel.locator("#subscriptions summary").click();
    const route = panel.locator(".subscription", { hasText: name });
    await route.getByLabel(`Allow ${name} sign-in`).check();
    const opened = context.waitForEvent("page");
    await route.getByRole("button", { name: `Sign in with ${label}` }).click();
    const tab = await opened;
    await panel.waitForFunction(name => [...document.querySelectorAll(".subscription")].find(r => r.textContent.includes(name))?.querySelector("[role=status]")?.textContent.startsWith("Signed in"), name, { timeout: 15000 });
    if (!tab.isClosed()) await tab.waitForEvent("close", { timeout: 5000 });
  };
  const ask = (panel, connectionId, model) => panel.evaluate(async ({ connectionId, model }) => {
    await selectModel(connectionId, model);
    let text = "";
    for await (const d of chatStream({ messages: [{ role: "user", content: "Question" }], max_tokens: 37000 }, new AbortController().signal, { noFallback: true })) text += d.c || "";
    return text;
  }, { connectionId, model });
  return { seen, id, worker, openView, signIn, ask };
}

test("ChatGPT: sign-in through a tab, the loopback redirect read, requests from the extension's own origin, one renewal across views", async t => {
  const { seen, id, worker, openView, signIn, ask } = await launch(t);
  const panel = await openView();
  await signIn(panel, "ChatGPT (Codex)", "ChatGPT");
  // PKCE checked with node:crypto: the verifier the extension sent hashes to the challenge of its authorize request
  assert.equal(seen.authorize[0].redirect_uri, "http://localhost:1455/auth/callback");
  assert.deepEqual(seen.token.map(x => [x.fields.grant_type, x.fields.code, x.type]), [["authorization_code", "CODE-1", "application/x-www-form-urlencoded"]]);
  assert.equal(createHash("sha256").update(seen.token[0].fields.code_verifier).digest("base64url"), seen.authorize[0].code_challenge);
  assert.equal(seen.token[0].origin, `chrome-extension://${id}`);
  const stored = await worker.evaluate(() => chrome.storage.local.get(null));
  const conn = stored.connections.find(c => c.kind === "codex");
  assert.deepEqual((await worker.evaluate(storedSecrets))[conn.id], { access: TOKENS(1).access_token, refresh: "refresh-1", expires: 2000000000 * 1000, accountId: "acct-ext-9z8y" });
  assert.ok(!JSON.stringify(stored).includes("refresh-1"), "storage.local never holds the tokens: the secrets database does");
  assert.deepEqual(await worker.evaluate(() => chrome.storage.session.get("oauthLogin")), {}, "the waiting sign-in is done");
  // The plan's models are read from the backend with the new sign-in (Chromium sends no Origin with an extension page's GET). The
  // route says "Signed in" as soon as the tokens are kept; the list is stored a moment later.
  const kept = await panel.evaluate(id => new Promise(resolve => { const look = async () => { const list = (await chrome.storage.local.get("catalogs")).catalogs?.[id]?.models; list ? resolve(list.length) : setTimeout(look, 50); }; look(); }), conn.id);
  assert.equal(kept, 12, "the list is kept in storage.local");
  assert.deepEqual(seen.lists.map(x => [x.query, x.headers.origin, x.headers.authorization, x.headers["chatgpt-account-id"], x.headers.originator]), [["?client_version=99.0.0", undefined, "Bearer " + TOKENS(1).access_token, "acct-ext-9z8y", "knowledge-wizard"]]);
  assert.equal(await panel.evaluate(id => modelsOf(id).length, conn.id), 12);

  // the extension page's own Origin, the browser's User-Agent (fetch cannot set one) and the account header
  assert.equal(await ask(panel, conn.id, "gpt-9-atlas"), "ok");
  const sent = seen.api[0];
  assert.deepEqual([sent.headers.origin, sent.headers.authorization, sent.headers["chatgpt-account-id"], sent.headers.originator], [`chrome-extension://${id}`, "Bearer " + TOKENS(1).access_token, "acct-ext-9z8y", "knowledge-wizard"]);
  assert.match(sent.headers["user-agent"], /Chrome\//);
  assert.equal("max_output_tokens" in sent.body, false);

  // two views, one expired pair: one refresh_token grant, both get the renewed token, the rotated pair is stored. The worker
  // expires the pair through the same database (history.js), and both views hear of it over the BroadcastChannel.
  const second = await openView();
  await worker.evaluate(async id => { const saved = await kwSecretsRead(); await kwSecretsWrite({ ...saved, [id]: { ...saved[id], expires: Date.now() - 1000 } }); }, conn.id);
  await Promise.all([panel, second].map(view => view.waitForFunction(id => secrets[id].expires < Date.now(), conn.id)));
  const renewed = await Promise.all([panel, second].map(view => view.evaluate(id => oauthAccess(connectionOf(id)), conn.id)));
  assert.deepEqual(renewed, [TOKENS(2).access_token, TOKENS(2).access_token]);
  assert.deepEqual(seen.token.filter(x => x.fields.grant_type === "refresh_token").map(x => x.fields.refresh_token), ["refresh-1"]);
  assert.equal((await worker.evaluate(storedSecrets))[conn.id].refresh, "refresh-2");
  assert.equal(await second.evaluate(id => secrets[id].refresh, conn.id), "refresh-2", "the other view holds the rotated pair too");
});
