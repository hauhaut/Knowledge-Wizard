// Shared by the site adapter tests (sites.test.cjs, google-files.test.cjs, google-docs.test.cjs): a page that runs sites.js and sites-google.js as a
// tab does, a panel that reads Google's files by address, and a fetch in each that answers from fixtures.
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const src = require("../src.cjs");
const { openPage, openPanel } = require("./harness.cjs");

// a plain page with sites.js, sites-google.js and the libraries extract() injects with it, and nothing of the panel
async function openSites(t, file = "highlight.html") {
  const page = await openPage(t, "/tests/fixtures/pages/" + file);
  for (const script of ["vendor/Readability.js", "vendor/turndown.js", "vendor/turndown-plugin-gfm.js", "sites.js", "sites-google.js"]) await page.addScriptTag({ path: src(script) });
  return page;
}
// Answers fetch from `routes` (url -> { status, headers, body or base64, url: the address it ended at after redirects, fail: the
// request fails as one the page may not read does }) and 404 elsewhere; window.fetched lists the requests in order
async function serve(page, routes) {
  await page.evaluate(routes => {
    window.fetched = [];
    window.fetch = async (url, init = {}) => {
      fetched.push({ url: String(url), accept: init.headers?.Accept, signalSeen: init.signal instanceof AbortSignal, credentials: init.credentials });
      const route = routes[String(url)];
      if (route?.fail) throw new TypeError("Failed to fetch");
      const body = route?.base64 ? Uint8Array.from(atob(route.base64), c => c.charCodeAt(0)) : route?.body;
      const res = route ? new Response(body, { status: route.status || 200, headers: route.headers }) : new Response("not found", { status: 404 });
      return Object.defineProperty(res, "url", { value: route?.url || String(url) });
    };
  }, routes);
}
const source = (page, url) => page.evaluate(url => siteSource(url, new AbortController().signal), url);
// A file as Google sends it: its type, and Content-Disposition naming the file in both forms, as gdown (the Drive downloader) reads it
const download = (bytes, type, name) => ({ base64: Buffer.from(bytes).toString("base64"), headers: { "content-type": type, "content-disposition": `attachment; filename="${name}"; filename*=UTF-8''${encodeURIComponent(name)}` } });
const sent = page => page.evaluate(() => fetched.map(f => [f.url, f.credentials]));

// In the panel (Add URL, research and digests, and the address of a tab read there): the checked download, hop by hop, with the read's
// credentials. `routes` as serve() takes them, plus `location` (a redirect) and `chunks` (that many 1 MB parts of a sheet's CSV rows).
async function googlePanel(t, routes) {
  const page = await openPanel(t);
  await page.evaluate(routes => {
    const harness = window.fetch;
    window.routes = routes; window.fetched = [];
    window.fetch = async (url, init = {}) => {
      url = String(url);
      if (url.startsWith("data:") || url.includes("model.test")) return harness(url, init);
      fetched.push({ url, credentials: init.credentials });
      const route = window.routes[url];
      if (!route) return new Response("not found", { status: 404, statusText: "Not Found" });
      if (route.location) return new Response(null, { status: 302, headers: { location: route.location } });
      // "abcdefghi,x\n" 87,381 times a part
      const part = new TextEncoder().encode("abcdefghi,x\n".repeat(87381)), parts = route.chunks;
      let given = 0;
      const body = parts ? new ReadableStream({ pull(c) { if (given++ === parts) c.close(); else c.enqueue(part); } })
        : route.base64 ? Uint8Array.from(atob(route.base64), c => c.charCodeAt(0)) : route.body;
      return Object.defineProperty(new Response(body, { status: route.status || 200, headers: route.headers }), "url", { value: route.url || url });
    };
    // stand-ins for the workbook, deck and CSV readers: what each was given
    OFFICE_READERS.xlsx = async doc => {
      const sheets = [];
      await doc.scan(doc.main, { open(tag, a) { if (tag === "sheet") sheets.push(xmlAttr(a, "name")); } });
      return { kind: "spreadsheet", text: "Sheets: " + sheets.join(", "), readNotes: ["1 sheet"] };
    };
    OFFICE_READERS.pptx = async doc => ({ kind: "slides", text: "Deck from " + doc.main });
    OFFICE_READERS.csv = async doc => ({ kind: "spreadsheet", text: `${doc.blob.size} bytes, ending ${JSON.stringify(await doc.blob.slice(-12).text())}` });
  }, routes);
  return page;
}
const route = (page, routes) => page.evaluate(routes => { window.routes = routes; window.fetched = []; }, routes);
// what an address added by hand (automated: by research or a digest) reads as, or the message it fails with
const add = (page, url, automated = false) => page.evaluate(([url, automated]) => fetchSource(url, new AbortController().signal, automated)
  .then(s => ({ kind: s.kind, format: s.format ?? null, title: s.title, site: s.site, url: s.url, text: s.text, readNotes: s.readNotes, via: s.fetchedVia }), e => ({ error: e.message })), [url, automated]);
// what Summarize reads in the panel's first tab, or the message it fails with
const summarize = page => page.evaluate(() => extract("auto", 1).then(s => ({ kind: s.kind, format: s.format ?? null, title: s.title, site: s.site, url: s.url, text: s.text, readNotes: s.readNotes, via: s.fetchedVia }), e => ({ error: e.message })));

// The tab of a Google Doc, Sheet or deck, at its own address: its page is the editor's as the browser has it (the fixture `file` in
// tests/fixtures/pages), and Google's answers to it are `routes` (url -> { status, headers, body, location }). A location is followed by
// the browser, and the request it makes fails in the page (Playwright passes no request made by a redirect it answered to a route, and
// openPage aborts it before it leaves the machine), as one to a sign-in page does in a signed-in tab, which CORS does not let read it.
// tab.asked lists what the page asked Google for.
async function googleTab(t, url, routes, file = "gdoc-editor.html") {
  const tab = await openPage(t, "/tests/fixtures/pages/" + file), address = url.split("#")[0];
  const editor = { body: readFileSync(resolve(__dirname, "../fixtures/pages", file), "utf8"), headers: { "content-type": "text/html; charset=utf-8" } };
  tab.asked = [];
  await tab.route(asked => /(^|\.)google(usercontent)?\.com$/.test(asked.hostname), request => {
    const asked = request.request().url(), answer = asked === address ? editor : routes[asked];
    if (asked !== address) tab.asked.push(asked);
    return request.fulfill(!answer ? { status: 404, body: "not found" } : answer.location ? { status: 302, headers: { location: answer.location } }
      : { status: answer.status || 200, headers: answer.headers, body: answer.body });
  });
  await tab.goto(url);
  return tab;
}
// A panel whose first tab, and the background tab it opens (id 99), is `tab`: chrome.scripting runs there what the extension injects,
// its functions as they are and its page scripts from the repository. The other tabs keep the harness's stub. `routes`: the panel's
// own answers (googlePanel).
async function bridgedPanel(t, tab, url, routes = {}) {
  const page = await googlePanel(t, routes);
  await page.exposeFunction("inTab", async (code, args, files) => {
    for (const file of files || []) await tab.addScriptTag({ path: resolve(__dirname, "../.." + file) });
    return code && tab.evaluate(([code, args]) => (0, eval)(`(${code})`)(...args), [code, args]);
  });
  await page.evaluate(url => {
    const stub = chrome.scripting.executeScript;
    testTabs[0].url = url; testTabs.push({ id: 99, windowId: 10, title: "", url, status: "complete" }); window.testRemovedTabs = [];
    chrome.scripting.executeScript = async ({ target, func, args = [], files }) => ![1, 99].includes(target.tabId) ? stub({ target, func, args })
      : files ? (await inTab(null, [], files), []) : [{ result: await inTab(String(func), args) }];
    Object.assign(chrome.tabs, { remove: async id => { testRemovedTabs.push(id); }, onUpdated: { addListener() {}, removeListener() {} } });
  }, url);
  return page;
}

module.exports = { openSites, serve, source, download, sent, googlePanel, route, add, summarize, googleTab, bridgedPanel };
