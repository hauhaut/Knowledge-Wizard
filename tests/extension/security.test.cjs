const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");
const { storedSecrets } = require("../browser/secrets-util.cjs");

// Security in the real extension: the fetch policy for automated reads, the storage access level and the extension pages'
// content security policy, in Chromium. One local server plays every host. The browser maps public.test and other.test to it
// (--host-resolver-rules), so they are names on the internet as far as the extension can tell (search.js privateAddress), while
// 127.0.0.1 is this machine. The server records every request with the cookies it carried.
const ATOM = readFileSync(resolve(__dirname, "../fixtures/feeds/leafcut-releases.atom"));
const ARTICLE = `<!doctype html><title>Locks</title><article><h1>Locks</h1>${"<p>A lock raises boats between two stretches of a canal at different levels.</p>".repeat(12)}</article>`;

// stored: more for storage.local before the panel first opens, as an earlier build left it
async function launch(t, stored = {}) {
  const seen = [];
  const site = createServer(async (req, res) => {
    const host = req.headers.host.split(":")[0], path = req.url;
    if (path !== "/favicon.ico") seen.push({ host, path, cookie: req.headers.cookie || "" }); // the signed-in tab asks for its icon whenever it likes
    const port = site.address().port;
    if (path === "/v1/chat/completions") { for await (const part of req) void part; res.setHeader("Content-Type", "text/event-stream"); return res.end('data: {"choices":[{"delta":{"content":"Digest [S1]."}}]}\n\ndata: [DONE]\n\n'); }
    if (path === "/set-cookie") { res.setHeader("Set-Cookie", "sid=signed-in; Path=/; SameSite=Lax"); return res.end("<p>signed in</p>"); }
    if (path === "/to-private") { res.writeHead(302, { Location: `http://127.0.0.1:${port}/secret` }); return res.end(); }
    if (path === "/to-public") { res.writeHead(301, { Location: `http://other.test:${port}/page` }); return res.end(); }
    if (path === "/feed-to-private") { res.writeHead(302, { Location: `http://127.0.0.1:${port}/feed.atom` }); return res.end(); }
    if (path === "/feed-moved") { res.writeHead(302, { Location: `http://other.test:${port}/feed.atom` }); return res.end(); }
    if (path === "/feed.atom") { res.setHeader("Content-Type", "application/atom+xml; charset=utf-8"); return res.end(ATOM); }
    if (path === "/page") { res.setHeader("Content-Type", "text/html"); return res.end(ARTICLE); }
    res.writeHead(404).end();
  });
  await new Promise(r => site.listen(0, "127.0.0.1", r));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const port = site.address().port, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--host-resolver-rules=MAP public.test 127.0.0.1, MAP other.test 127.0.0.1"] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(([endpoint, stored]) => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: true, followUps: "off", followUps: "off", ...stored }), [`http://127.0.0.1:${port}`, stored]);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  // the user is signed in at public.test: the browser holds a cookie for it
  const tab = await context.newPage();
  await tab.goto(`http://public.test:${port}/set-cookie`);
  seen.length = 0;
  return { context, worker, panel, tab, seen, port, base: `http://public.test:${port}` };
}

test("an automated read never follows a redirect to this machine, follows one on the internet, and sends no cookies; a page added by hand sends them", async t => {
  const { panel, seen, base, port } = await launch(t);
  const read = (url, automated) => panel.evaluate(([url, automated]) => fetchSource(url, AbortSignal.timeout(15000), automated).then(s => ({ url: s.url, text: s.text.slice(0, 40) }), e => ({ error: e.message })), [url, automated]);
  assert.deepEqual(await read(base + "/to-private", true), { error: `it redirects to 127.0.0.1:${port}, which is on this machine or a private network` });
  assert.ok(!seen.some(r => r.path === "/secret"), "nothing was sent to the private address");
  assert.deepEqual(await read(base + "/to-public", true), { url: `http://other.test:${port}/page`, text: "A lock raises boats between two stretche" });
  assert.deepEqual(seen.filter(r => r.host === "public.test").map(r => [r.path, r.cookie]), [["/to-private", ""], ["/to-public", ""]], "no cookies on automated reads");
  // added by hand: the page is read with the user's cookies, which is how signed-in pages are read
  assert.equal((await read(base + "/page", false)).url, base + "/page");
  assert.equal(seen.find(r => r.host === "public.test" && r.path === "/page").cookie, "sid=signed-in");
  assert.deepEqual(await read(base + "/to-private", false), { error: `it redirects to 127.0.0.1:${port}, which is on this machine or a private network` }, "a redirect to the network is refused for it too");
  assert.ok(!seen.some(r => r.path === "/secret"));
});

test("a digest in the offscreen document reads its feeds the same way: the worker reads the hidden redirect, a private target is never asked for", async t => {
  const { panel, seen, base, port } = await launch(t);
  await panel.evaluate(urls => saveCfg({ digests: [{ id: "d1", name: "Feeds", urls, searches: [], every: 1440, at: "07:00", prompt: "Summarize.", target: cfg.selection, localOnly: false, keep: 5, language: "English" }] }), [base + "/feed-to-private", base + "/feed-moved"]);
  assert.deepEqual(await panel.evaluate(() => chrome.runtime.sendMessage({ cmd: "digest", op: "run", id: "d1" })), { ok: true });
  let last;
  for (let i = 0; i < 300 && !last; i++) { last = await panel.evaluate(async () => (await chrome.storage.local.get("digest:d1"))["digest:d1"]?.last); if (!last) await new Promise(r => setTimeout(r, 100)); }
  assert.deepEqual(last.failures, [{ input: base + "/feed-to-private", error: `it redirects to 127.0.0.1:${port}, which is on this machine or a private network` }]);
  assert.equal(last.items, 10, "the feed behind the redirect on the internet was read");
  assert.ok(!seen.some(r => r.host === "127.0.0.1" && r.path === "/feed.atom"), "the private address was never asked for");
  assert.deepEqual([...new Set(seen.filter(r => r.host !== "127.0.0.1").map(r => r.cookie))], [""], "a digest sends no cookies");
});

test("a content script reads no key: storage.local holds none and is closed to it, and the keys' database and messages are the extension's own; extension pages load no remote image", async t => {
  // a key where an earlier build kept it: the panel, the first page to open, moves it into the extension's database
  const { context, worker, panel, seen, port } = await launch(t, { secrets: { moved: { apiKey: "sk-test-moved" } } });
  await panel.waitForFunction(() => secrets.moved?.apiKey === "sk-test-moved");
  const view = await context.newPage(); // a second page, as the expanded tab is
  await view.goto(panel.url());
  await view.waitForFunction(() => secrets.moved?.apiKey === "sk-test-moved");
  // a content script in the signed-in tab tries every way to the keys it has, listening while the panel saves one more
  const probe = worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "http://public.test/*" });
    const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: async () => {
      const heard = [], channel = new BroadcastChannel("knowledge-wizard-secrets");
      channel.onmessage = event => heard.push(event.data);
      const local = await chrome.storage.local.get(null).then(v => JSON.stringify(v), e => "refused: " + e.message);
      const db = await new Promise(resolve => { const open = indexedDB.open("knowledge-wizard-secrets"); open.onsuccess = () => resolve(open.result); open.onerror = () => resolve(null); });
      const stores = db ? [...db.objectStoreNames] : [];
      await new Promise(resolve => setTimeout(resolve, 1500));
      channel.close();
      return JSON.stringify({ local, stores, heard, origin: location.origin });
    } });
    return result;
  });
  await new Promise(resolve => setTimeout(resolve, 500));
  await panel.evaluate(() => saveSecret("probe", "sk-test-secret"));
  const fromPage = JSON.parse(await probe);
  assert.ok(!/sk-test-(moved|secret)/.test(JSON.stringify(fromPage)), JSON.stringify(fromPage));
  assert.deepEqual(fromPage, { local: "refused: Access to storage is not allowed from this context.", stores: [], heard: [], origin: `http://public.test:${port}` },
    "storage.local is refused; the database of that name is the page's own, new and empty; the extension's messages never reach it");
  // the extension's own pages have both keys, from its database (the second page hears of the panel's save); storage.local holds neither
  await view.waitForFunction(() => secretOf("probe") === "sk-test-secret" && secrets.moved.apiKey === "sk-test-moved");
  assert.deepEqual(Object.keys(await worker.evaluate(storedSecrets)).sort(), ["moved", "probe"]);
  assert.ok(!/sk-test-/.test(JSON.stringify(await worker.evaluate(() => chrome.storage.local.get(null)))), "storage.local holds no key");
  // img-src 'self' data: blob: (manifest content_security_policy): a remote image is refused before it is requested, a data image loads
  const loads = await panel.evaluate(async remote => {
    const load = src => new Promise(resolve => { const img = new Image(); img.onload = () => resolve("loaded"); img.onerror = () => resolve("refused"); img.src = src; });
    return [await load(remote), await load("data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw==")];
  }, `http://127.0.0.1:${port}/pixel.gif`);
  assert.deepEqual(loads, ["refused", "loaded"]);
  assert.ok(!seen.some(r => r.path === "/pixel.gif"));
});
