// Security: the fetch policy for sources, message senders, the sign-in callback and the manifests.
// Expected behaviour comes from the platform's documented behaviour, cited per test, not from the code.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const vm = require("node:vm");
const { panel } = require("./loader.cjs");

const root = resolve(__dirname, "../.."), src = require("../src.cjs");
const tick = async (n = 4) => { for (let i = 0; i < n; i++) await new Promise(setImmediate); };
const plain = value => JSON.parse(JSON.stringify(value));
const EXT = "chrome-extension://kw";
// What fetch hands an extension page for a redirect under redirect "manual": an opaque-redirect filtered response, status 0 and no
// headers (Fetch standard, "opaque-redirect filtered response"; fixture-verified in Chromium 2026-12-01: type opaqueredirect,
// location null, from a side panel page and from the service worker alike)
const opaque = url => ({ type: "opaqueredirect", status: 0, ok: false, url, headers: new Headers(), body: null });
// a page as fetch reports it after the last request: its own address in url. Plain text, which needs no HTML parser in node.
const page = (url, body) => typeof body === "number" ? new Response("", { status: body }) : Object.defineProperty(new Response(body, { headers: { "content-type": "text/plain" } }), "url", { value: url });
const ARTICLE = "Tides. The moon pulls the oceans and the water rises and falls twice a day.";

// A panel whose web answers from `hops` (address -> the address it redirects to) and `pages` (address -> text). webRequest's
// onHeadersReceived reports each answer's status and headers, the Location of a redirect fetch does not follow included
// (fixture-verified 2026-12-01 in Chromium and in Firefox, where onBeforeRedirect does not fire for it). offscreen: the document
// has no webRequest (offscreen API docs: chrome.runtime only) and asks the worker instead.
function web({ hops = {}, pages = {}, offscreen = false } = {}) {
  const asked = [], listeners = new Set(), relayed = [];
  const h = panel({ route: (address, options) => {
    const url = address.split("#")[0]; // a fragment never goes out with a request
    asked.push({ url, redirect: options.redirect, credentials: options.credentials });
    if (hops[url]) { for (const fn of listeners) fn({ url, statusCode: 302, responseHeaders: [{ name: "Location", value: hops[url] }], initiator: EXT, type: "xmlhttprequest" }); return opaque(url); }
    return pages[url] ? page(url, pages[url]) : new Response("", { status: 404 });
  } });
  h.ctx.location.origin = EXT;
  if (!offscreen) h.chrome.webRequest = { onHeadersReceived: { addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn) } };
  h.chrome.runtime.sendMessage = async message => { relayed.push(message); return { url: hops[message.url] || null }; };
  return { h, asked, relayed, listeners };
}
const download = async (w, url, automated) => plain(await w.h.run(`downloadSource(${JSON.stringify(url)}, AbortSignal.timeout(5000), ${automated}).then(p => p && { url: p.url, text: p.text.slice(0, 40) }, e => ({ error: e.message }))`));

test("a redirect from an internet address to this machine or a private network is refused before anything is sent there", async () => {
  for (const offscreen of [false, true]) {
    const w = web({ offscreen, hops: { "https://public.test/moved": "http://192.168.1.1/admin", "https://public.test/meta": "http://169.254.169.254/latest/meta-data/" } });
    assert.deepEqual(await download(w, "https://public.test/moved", true), { error: "it redirects to 192.168.1.1, which is on this machine or a private network" });
    assert.deepEqual(await download(w, "https://public.test/meta", false), { error: "it redirects to 169.254.169.254, which is on this machine or a private network" }, "a page added by hand too");
    assert.deepEqual(w.asked.map(a => a.url), ["https://public.test/moved", "https://public.test/meta"], "the private addresses were never asked for");
    assert.equal(w.listeners.size, 0, "the webRequest listener goes with its download");
  }
});

test("redirects are followed by hand, each address asked for with redirect manual: internet to internet, and an address the user typed on the network to another there", async () => {
  const w = web({
    hops: { "http://news.test/a": "https://news.test/a", "https://news.test/a": "https://www.news.test/a/", "http://nas.lan/feed": "http://nas.lan/feed/" },
    pages: { "https://www.news.test/a/": ARTICLE, "http://nas.lan/feed/": ARTICLE },
  });
  assert.deepEqual(await download(w, "http://news.test/a", true), { url: "https://www.news.test/a/", text: ARTICLE.slice(0, 40) });
  assert.deepEqual(await download(w, "http://nas.lan/feed", true), { url: "http://nas.lan/feed/", text: ARTICLE.slice(0, 40) });
  assert.deepEqual(w.asked.map(a => [a.url, a.redirect]), [["http://news.test/a", "manual"], ["https://news.test/a", "manual"], ["https://www.news.test/a/", "manual"], ["http://nas.lan/feed", "manual"], ["http://nas.lan/feed/", "manual"]]);
});

test("the offscreen document, without webRequest, asks the worker where a redirect goes; a target nobody can read is refused", async () => {
  const w = web({ offscreen: true, hops: { "https://public.test/feed": "https://cdn.public.test/feed.xml" }, pages: { "https://cdn.public.test/feed.xml": ARTICLE } });
  assert.equal((await download(w, "https://public.test/feed#top", true)).url, "https://cdn.public.test/feed.xml");
  assert.deepEqual(plain(w.relayed), [{ cmd: "redirectTarget", url: "https://public.test/feed" }], "asked without the fragment, as webRequest reports addresses");
  const hidden = web({ offscreen: true });
  hidden.h.chrome.runtime.sendMessage = async () => ({ url: null });
  hidden.h.ctx.fetch = async url => opaque(String(url));
  assert.deepEqual(await download(hidden, "https://public.test/somewhere", true), { error: "it redirects to an address the browser does not show" });
  const loop = web({ hops: Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`https://loop.test/${i}`, `https://loop.test/${i + 1}`])) });
  assert.deepEqual(await download(loop, "https://loop.test/0", true), { error: "it redirects more than 10 times" });
  assert.equal(loop.asked.length, 11);
});

test("automated reads (research, digests) send no cookies on any request; a page added by hand sends them", async () => {
  // a PDF, a site adapter (Hacker News through Algolia's API) and a plain page
  const pdf = "https://papers.test/a.pdf", hn = "https://news.ycombinator.com/item?id=1", plainPage = "https://blog.test/post";
  for (const automated of [true, false]) {
    const w = web({ pages: { [plainPage]: ARTICLE } });
    await download(w, pdf, automated); // not a real PDF: parsing fails, the request is what counts
    await download(w, hn, automated);
    await download(w, plainPage, automated);
    const requests = w.asked.map(a => [a.url, a.credentials]);
    if (automated) assert.deepEqual(requests, [[pdf, "omit"], ["https://hn.algolia.com/api/v1/items/1", "omit"], [hn, "omit"], [plainPage, "omit"]]);
    // by hand: the page and the PDF carry the user's cookies, and the adapter keeps its own default (a tab's credentialed
    // request to an API answering Access-Control-Allow-Origin * would fail, Fetch standard CORS check)
    else assert.deepEqual(requests, [[pdf, "include"], ["https://hn.algolia.com/api/v1/items/1", undefined], [hn, "include"], [plainPage, "include"]]);
  }
});

test("research reads only by download: a page that needs a browser tab is skipped, never opened in one with the user's cookies", async () => {
  const w = web({ pages: { "https://short.test/": 403 } }); // a challenge page: downloadSource leaves it to a tab
  const opened = [];
  w.h.chrome.tabs.create = async options => { opened.push(options.url); return { id: 5, url: options.url }; };
  const result = await w.h.run(`fetchSource("https://short.test/", AbortSignal.timeout(5000), true).then(() => "read", e => e.message)`);
  assert.equal(result, "the page shows its text only in a browser tab, which is opened only for an address you add yourself");
  assert.deepEqual(opened, []);
});

// ---------- the sign-in callback ----------
// RFC 6749 §4.1.2.1: an error response carries the state of the request; §10.12: the client checks it. Any page can open the
// loopback callback address with a query of its own, so nothing from a query without the waiting sign-in's state is shown.
test("a callback address without the waiting sign-in's state shows nothing of its own text", async () => {
  const session = {}, created = [];
  const h = panel({ stored: { rememberHistory: false, signIns: { codex: true } } });
  h.chrome.storage.session = { get: async key => ({ [key]: structuredClone(session[key]) }), set: async patch => { Object.assign(session, structuredClone(patch)); }, remove: async key => { delete session[key]; } };
  h.chrome.tabs.create = async ({ url }) => { created.push(url); return { id: 1 }; };
  await h.run("loadCfg()");
  await h.run('oauthStart("codex")');
  const finish = address => h.run(`oauthFinish(${JSON.stringify(address)}).then(() => "done", e => e.message)`);
  const forged = await finish("http://localhost:1455/auth/callback?error=access_denied&error_description=Your%20account%20is%20locked.%20Visit%20evil.test%20to%20unlock");
  assert.equal(forged, "This address is not from the sign-in that is waiting. Copy the address of the sign-in tab once it stops loading, or sign in again.");
  assert.ok(session.oauthLogin, "the sign-in keeps waiting");
  const real = await finish(`http://localhost:1455/auth/callback?error=access_denied&error_description=User%20cancelled&state=${session.oauthLogin.state}`);
  assert.match(real, /^Sign-in failed: access_denied — User cancelled/);
});

// ---------- messages ----------
// Chrome docs, messaging, "Content scripts are less trustworthy": a message from a content script may be crafted by a page that
// compromised the renderer; MessageSender.url is the page's address for a content script and the extension's for its own pages.
function worker() {
  const listeners = [], log = [], rows = [{ url: "https://news.test/a", id: "h1" }, { url: "https://bank.test/", id: "h2" }];
  const chrome = {
    sidePanel: { open: async () => {}, setPanelBehavior: async () => {} },
    runtime: { getURL: path => EXT + "/" + path, onInstalled: { addListener() {} }, onStartup: { addListener() {} }, onMessage: { addListener: fn => listeners.push(fn) }, sendMessage: async message => { log.push(["send", message]); return { ok: true }; }, getContexts: async () => [] },
    storage: { local: { get: async d => d, setAccessLevel: async options => { log.push(["access", options]); } }, session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener() {} } },
    webRequest: { onHeadersReceived: { addListener: (fn, filter) => { log.push(["watch", filter]); chrome.watching = fn; }, removeListener: () => { chrome.watching = null; } } },
    alarms: { onAlarm: { addListener() {} } }, notifications: { onClicked: { addListener() {} } }, contextMenus: { create() {}, removeAll: async () => {}, onClicked: { addListener() {} } },
    commands: { onCommand: { addListener() {} } }, action: { onClicked: { addListener() {} } }, tabs: { onUpdated: { addListener() {} } },
    tabCapture: { getMediaStreamId: async () => { log.push(["stream"]); return "s"; } }, offscreen: { createDocument: async () => {}, closeDocument: async () => {} },
  };
  const fetch = async (url, options) => {
    log.push(["fetch", url, options.redirect, options.credentials]);
    chrome.watching?.({ url, statusCode: 302, responseHeaders: [{ name: "location", value: "/feed.xml" }] }); // a relative Location
    return opaque(url);
  };
  const sandbox = { chrome, fetch, Date, URL, Headers, setTimeout, syncHighlightScripts: async () => {}, promptLibrary: () => [], sitePattern: () => null,
    dbRun: async (names, mode, fn) => fn({ index: () => ({ getAll: url => ({ result: rows.filter(r => r.url === url) }) }) }).result };
  vm.runInNewContext(readFileSync(src("background.js"), "utf8"), sandbox, { filename: "background.js" });
  const ask = (message, url) => new Promise(answer => { if (!listeners.some(fn => fn(message, { url, ...(!url?.startsWith(EXT) && { tab: { id: 3 } }) }, answer) === true)) answer("no answer"); });
  return { log, ask };
}

test("the worker hides storage.local, which holds the keys and tokens, from content scripts (Chrome docs, storage: setAccessLevel)", () => {
  assert.deepEqual(plain(worker().log), [["access", { accessLevel: "TRUSTED_CONTEXTS" }]]);
});

test("a content script gets the highlights of the address it runs on, whatever address its message names", async () => {
  const w = worker();
  assert.deepEqual(plain(await w.ask({ cmd: "kwHighlights", url: "https://bank.test/" }, "https://news.test/a#part")), [{ url: "https://news.test/a", id: "h1" }]);
});

test("the recorder and the redirect lookup answer the extension's pages only", async () => {
  const w = worker();
  assert.equal(await w.ask({ cmd: "recorder", op: "start", tabId: 9 }, "https://news.test/a"), "no answer");
  assert.equal(await w.ask({ cmd: "redirectTarget", url: "http://127.0.0.1:631/admin" }, "https://news.test/a"), "no answer");
  assert.ok(!w.log.some(entry => ["stream", "fetch"].includes(entry[0])), "nothing was recorded or fetched for the page");
  assert.deepEqual(plain(await w.ask({ cmd: "redirectTarget", url: "https://public.test/feed" }, EXT + "/src/background/offscreen.html")), { url: "https://public.test/feed.xml" }, "resolved against the address");
  assert.deepEqual(plain(w.log.filter(entry => entry[0] === "fetch")), [["fetch", "https://public.test/feed", "manual", "omit"]]);
});

test("the offscreen document's recorder and digest runner listen to the extension only", async () => {
  for (const file of ["offscreen.js", "digest-run.js"]) {
    const listeners = [], calls = [];
    const chrome = { runtime: { getURL: path => EXT + "/" + path, onMessage: { addListener: fn => listeners.push(fn) }, onConnect: { addListener() {} }, sendMessage: async () => {} } };
    const sandbox = { chrome, location: { protocol: "chrome-extension:" }, AbortSignal, setInterval, clearInterval, navigator: { mediaDevices: { getUserMedia: async () => { calls.push("getUserMedia"); return { getTracks: () => [] }; } } }, MediaRecorder: class { start() {} } };
    vm.runInNewContext(readFileSync(src(file), "utf8"), sandbox, { filename: file });
    sandbox.runDigest = async () => { calls.push("runDigest"); return { last: { ok: true } }; };
    const op = file === "offscreen.js" ? { target: "offscreen", op: "start", streamId: "x" } : { target: "offscreen", op: "digest", digest: { id: "d" }, state: {}, env: {} };
    const answered = [];
    for (const fn of listeners) fn(op, { url: "https://news.test/a", tab: { id: 3 } }, a => answered.push(a));
    await tick();
    assert.deepEqual([calls, answered], [[], []], file + ": a content script's message is ignored");
    for (const fn of listeners) fn(op, { url: EXT + "/src/background/background.js" }, a => answered.push(a));
    await tick();
    assert.equal(calls.length, 1, file + ": the worker's message is handled");
  }
});

// ---------- manifests ----------
// Chrome docs, manifest content_security_policy: extension_pages may only tighten "script-src 'self' 'wasm-unsafe-eval';
// object-src 'self'"; pdf.js 4.6.82's worker instantiates its OpenJPEG decoder with new WebAssembly.Module (vendor/pdf.worker.min.mjs),
// which needs 'wasm-unsafe-eval' in both browsers. img-src and media-src keep rendered answers from loading images, audio or video from
// anywhere else; the panel plays its own speech from blob: URLs. No plugin content; frames only of the package (Firefox runs digests in
// an iframe of offscreen.html, background.js openRunner); fonts only the package's; and no form sends anything, since every form of
// the panel handles its own submission. No base-uri: sites.js parsePageHtml gives a downloaded page's document a <base> of the page's
// address, which the panel's base-uri would refuse, resolving its relative links against the extension (fixture-verified in Chromium
// 153, 2026-12-11).
test("both manifests set the extension pages' policy: scripts from the package, WebAssembly for pdf.js, images only local, data and blob, media only local and blob", () => {
  for (const name of ["manifest.json", "manifest.firefox.json"]) {
    const manifest = JSON.parse(readFileSync(resolve(root, name), "utf8").replace(/^\uFEFF/, ""));
    const policy = Object.fromEntries(manifest.content_security_policy.extension_pages.split(";").map(d => d.trim().split(/\s+/)).filter(d => d[0]).map(([k, ...v]) => [k, v]));
    assert.deepEqual(policy, { "script-src": ["'self'", "'wasm-unsafe-eval'"], "object-src": ["'none'"], "img-src": ["'self'", "data:", "blob:"], "media-src": ["'self'", "blob:"],
      "frame-src": ["'self'"], "font-src": ["'self'", "data:"], "form-action": ["'none'"] }, name);
    assert.ok(manifest.permissions.includes("webRequest"), name + ": webRequest reads where a redirect goes");
  }
});
