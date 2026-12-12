const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The installed extension in Chromium against a local site: pages it can download, pages that refuse downloads
// (only a navigating tab gets them), and pages that need their scripts to show any text.
const ARTICLE = `<!doctype html><title>Capacity report</title><article><h1>Capacity report</h1><p>The following limit applies to production deployments.</p><p>The server <strong>supports 250000 tokens</strong> per request.</p><p>${"Each request needs enough available capacity for its input and generated answer. ".repeat(6)}</p></article>`;
const SHELL = '<!doctype html><title>Capacity app</title><div id="root"></div><script>setTimeout(() => { document.getElementById("root").innerHTML = "<article><p>The app renders this paragraph late. ' + "It describes how the scheduler shares the cache between concurrent requests. ".repeat(5) + '</p></article>"; }, 700);</script>';

const STICKY = readFileSync(resolve(__dirname, "../fixtures/pages/sticky.html"), "utf8");
// Office files, each under its own type at /files/ and as a server's "some bytes" at /octet/
const OFFICE_FILES = { "memo.docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "budget.xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" };
const MEMO = require("../fixtures/office/make-office.cjs").MEMO;

async function launch(t) {
  const seen = [], requests = [], files = [];
  const server = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("Content-Type", "text/event-stream");
      return res.end('data: {"choices":[{"delta":{"content":"Summary"}}]}\n\ndata: [DONE]\n\n');
    }
    const office = /^\/(files|octet)\/([\w.]+)$/.exec(path);
    if (office && OFFICE_FILES[office[2]]) {
      files.push({ path, cookie: req.headers.cookie || "" });
      res.setHeader("Content-Type", office[1] === "files" ? OFFICE_FILES[office[2]] : "application/octet-stream");
      return res.end(readFileSync(resolve(__dirname, "../fixtures/office", office[2])));
    }
    seen.push({ path, dest: req.headers["sec-fetch-dest"] });
    res.setHeader("Content-Type", "text/html");
    if (path === "/guarded") {
      if (req.headers["sec-fetch-dest"] !== "document") return res.writeHead(403).end("Only browsers navigate here");
      await new Promise(resolve => setTimeout(resolve, 600));
      return res.end(ARTICLE.replace("Capacity report", "Guarded report"));
    }
    if (path === "/dead") return req.headers["sec-fetch-dest"] === "document" ? req.socket.destroy() : res.writeHead(403).end("Only browsers navigate here");
    res.end(path === "/article" ? ARTICLE : path === "/app" ? SHELL : path === "/sticky" ? STICKY : path === "/long" ? STICKY.replace(/\.band \{ height: 640px/, ".band { height: 3200px") : "");
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), origin);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  return { context, panel, origin, seen, requests, files };
}
const read = (panel, url) => panel.evaluate(url => fetchSource(url, new AbortController().signal).then(s => ({ title: s.title, text: s.text, via: s.fetchedVia, url: s.url })), url);
const tabsAt = (panel, url) => panel.evaluate(url => chrome.tabs.query({ url }).then(tabs => tabs.map(tab => ({ active: tab.active }))), url);

test("a page is downloaded and read as Markdown, with no tab opened", async t => {
  const { panel, origin, seen, context } = await launch(t);
  const pages = context.pages().length;
  const source = await read(panel, origin + "/article");
  assert.equal(source.via, "fetch");
  assert.equal(source.title, "Capacity report");
  assert.ok(source.text.includes("The server **supports 250000 tokens** per request."), source.text);
  assert.deepEqual(seen.filter(s => s.path === "/article"), [{ path: "/article", dest: "empty" }], "one download, not a navigation");
  assert.equal(context.pages().length, pages);
});

test("a server that only answers browsers is read in an inactive background tab that is closed afterwards", async t => {
  const { panel, origin, seen, context } = await launch(t);
  const pages = context.pages().length;
  const started = read(panel, origin + "/guarded");
  let tabs = [];
  for (let attempt = 0; attempt < 40 && !tabs.length; attempt++) { tabs = await tabsAt(panel, origin + "/guarded"); await new Promise(resolve => setTimeout(resolve, 50)); }
  assert.deepEqual(tabs, [{ active: false }], "the tab opens behind the one in use");
  const source = await started;
  assert.equal(source.via, "background-tab");
  assert.equal(source.title, "Guarded report");
  assert.ok(source.text.includes("The server **supports 250000 tokens** per request."), source.text);
  assert.deepEqual(seen.filter(s => s.path === "/guarded").map(s => s.dest), ["empty", "document"]);
  assert.deepEqual(await tabsAt(panel, origin + "/guarded"), []);
  assert.equal(context.pages().length, pages);
});

test("a page that no tab can load is an error, and its tab is closed", async t => {
  const { panel, origin, context } = await launch(t);
  const pages = context.pages().length;
  const message = await panel.evaluate(url => fetchSource(url, new AbortController().signal).then(() => "read", e => e.message), origin + "/dead");
  assert.equal(message, "The page could not be loaded.");
  assert.equal(context.pages().length, pages);
});

test("a page that renders its text with scripts is read after it has rendered", async t => {
  const { panel, origin } = await launch(t);
  const source = await read(panel, origin + "/app");
  assert.equal(source.via, "background-tab");
  assert.match(source.text, /The app renders this paragraph late\./);
  assert.deepEqual(await tabsAt(panel, origin + "/app"), []);
});

test("addresses added to a workspace are read when it summarizes, and the model gets their Markdown", async t => {
  const { panel, origin, requests } = await launch(t);
  await panel.evaluate(origin => addAddresses(`${origin}/article\n${origin}/guarded`), origin);
  await panel.evaluate(() => runWorkspace());
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.deepEqual(await panel.evaluate(() => workspace.sources.map(s => [s.ref, s.status, s.fetchedVia, s.title])), [["S1", "ready", "fetch", "Capacity report"], ["S2", "ready", "background-tab", "Guarded report"]]);
  assert.equal(requests.length, 2);
  for (const body of requests) assert.ok(body.messages[1].content.includes("The server **supports 250000 tokens** per request."));
  await panel.locator("#tabSources").click();
  assert.match(await panel.locator(".source-status .hint").nth(1).textContent(), /Read in a background tab/);
});

// Office files by address, in the installed extension, each served under its own type and as application/octet-stream: added by hand,
// and read as research reads a result (no cookies, fetchSource(url, signal, true)). The Word document reaches the model as its
// Markdown, the workbook as its digest; nothing decoded from a ZIP reaches the model.
test("Office files by address are read from their bytes whatever their type, and never sent as text", async t => {
  const { context, panel, origin, requests, files } = await launch(t);
  await context.addCookies([{ name: "session", value: "signed-in", url: origin }]);
  const urls = ["/files/memo.docx", "/octet/memo.docx", "/files/budget.xlsx", "/octet/budget.xlsx"].map(path => origin + path);
  await panel.evaluate(list => addAddresses(list.join("\n")), urls);
  await panel.evaluate(() => runWorkspace());
  // the two-row workbook's digest: row 1 is its header (two cells, both text), and 4000000 under General is the number as stored
  const digest = "Workbook budget.xlsx · 1 sheet\n\n## Sheet “Summary” · A1:B2 · 1 row · sent in full\n| Row | A: Department | B: Total |\n|---|---|---|\n| 2 | Bridges | 4000000 |";
  assert.deepEqual(await panel.evaluate(() => workspace.sources.map(s => [s.status, s.kind, s.title, s.error])),
    [["ready", "document", MEMO.title, ""], ["ready", "document", MEMO.title, ""], ["ready", "spreadsheet", "budget.xlsx", ""], ["ready", "spreadsheet", "budget.xlsx", ""]]);
  const contents = requests.map(body => body.messages[1].content);
  assert.deepEqual([contents.length, contents.filter(c => c.includes("replaced “March” with “April” in “The deadline is April 2027.”")).length, contents.filter(c => c.includes(digest)).length], [4, 2, 2]);
  const research = await panel.evaluate(list => Promise.all(list.map(url => fetchSource(url, new AbortController().signal, true).then(s => [s.kind, s.text.slice(0, 15)], e => e.message))), urls);
  assert.deepEqual(research, [["document", "Document notes:"], ["document", "Document notes:"], ["spreadsheet", "Workbook budget"], ["spreadsheet", "Workbook budget"]]);
  assert.deepEqual(files.map(f => f.cookie ? "cookie" : "none"), ["cookie", "cookie", "cookie", "cookie", "none", "none", "none", "none"], "added by hand with the session, research without");
  assert.doesNotMatch(JSON.stringify(requests), /PK\\u0003\\u0004|\[Content_Types\]|word\/document\.xml/);
});

// A workbook and a CSV by address, each under its own type and as application/octet-stream, added by hand and read as research reads a
// result: each reaches the model as its spreadsheet digest (make-sheets.cjs works ledger.xlsx's out by hand), and no ZIP bytes do
Object.assign(OFFICE_FILES, { "ledger.xlsx": OFFICE_FILES["budget.xlsx"], "ledger.csv": "text/csv" });
test("workbooks and CSV files by address reach the model as their spreadsheet digests", async t => {
  const { panel, origin, requests } = await launch(t), sheets = require("../fixtures/office/make-sheets.cjs");
  const urls = ["/files/ledger.xlsx", "/octet/ledger.xlsx", "/files/ledger.csv", "/octet/ledger.csv"].map(path => origin + path);
  await panel.evaluate(list => addAddresses(list.join("\n")), urls);
  await panel.evaluate(() => runWorkspace());
  const book = sheets.budgetDigest(1000, "ledger.xlsx", true), table = "CSV ledger.csv · separated by ;\n\n## Sheet “ledger” · A1:E601 · 600 rows · 35 sent, statistics over all\n";
  assert.deepEqual(await panel.evaluate(() => workspace.sources.map(s => [s.status, s.kind, s.format, s.title, s.text.slice(0, 40)])),
    [...urls.slice(0, 2).map(() => ["ready", "spreadsheet", "xlsx", "Department budget 2026", book.slice(0, 40)]), ...urls.slice(2).map(() => ["ready", "spreadsheet", "csv", "ledger.csv", table.slice(0, 40)])]);
  const contents = requests.map(body => body.messages[1].content);
  assert.deepEqual([contents.length, contents.filter(c => c.includes(book)).length, contents.filter(c => c.includes(table)).length], [4, 2, 2]);
  const research = await panel.evaluate(list => Promise.all(list.map(url => fetchSource(url, new AbortController().signal, true).then(s => [s.kind, s.sheets.length], e => e.message))), urls);
  assert.deepEqual(research, [["spreadsheet", 3], ["spreadsheet", 3], ["spreadsheet", 1], ["spreadsheet", 1]]);
  assert.doesNotMatch(JSON.stringify(requests), /PK\\u0003\\u0004|\[Content_Types\]|xl\/worksheets/);
});

// A slide deck by address, served under its own type and as application/octet-stream by a site of its own: added by hand, with the
// session, and read as research reads a result, without. It reaches the model slide by slide with its notes; nothing decoded from its
// ZIP does.
test("a slide deck by address is read slide by slide whatever its type, and never sent as text", async t => {
  const { ORCHARD } = require("../fixtures/office/make-slides.cjs"), deck = readFileSync(resolve(__dirname, "../fixtures/office/orchard.pptx")), files = [];
  const site = createServer((req, res) => {
    files.push(req.headers.cookie ? "cookie" : "none");
    res.setHeader("Content-Type", req.url.startsWith("/files/") ? "application/vnd.openxmlformats-officedocument.presentationml.presentation" : "application/octet-stream");
    res.end(deck);
  });
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const { context, panel, requests } = await launch(t), host = `http://127.0.0.1:${site.address().port}`, urls = [host + "/files/orchard.pptx", host + "/octet/orchard.pptx"];
  await context.addCookies([{ name: "session", value: "signed-in", url: host }]);
  await panel.evaluate(list => addAddresses(list.join("\n")), urls);
  await panel.evaluate(() => runWorkspace());
  assert.deepEqual(await panel.evaluate(() => workspace.sources.map(s => [s.status, s.kind, s.title, s.totalPages, s.pages.map(p => p.number).join()])),
    [["ready", "slides", ORCHARD.title, 7, "1,2,3,4,5,6,7"], ["ready", "slides", ORCHARD.title, 7, "1,2,3,4,5,6,7"]]);
  assert.equal(requests.length, 2);
  for (const body of requests) assert.ok(body.messages[1].content.includes("Speaker notes: October was the peak month."), body.messages[1].content.slice(0, 300));
  const research = await panel.evaluate(list => Promise.all(list.map(url => fetchSource(url, new AbortController().signal, true).then(s => [s.kind, s.text], e => e.message))), urls);
  assert.deepEqual(research, [["slides", ORCHARD.markdown], ["slides", ORCHARD.markdown]]);
  assert.deepEqual(files, ["cookie", "cookie", "none", "none"], "added by hand with the session, research without");
  assert.doesNotMatch(JSON.stringify(requests), /PK\\u0003\\u0004|\[Content_Types\]|ppt\/slides\//);
});

// pixel (x, y) of an image, as [r, g, b]
const pixel = (panel, image, x, y) => panel.evaluate(async ([url, x, y]) => {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob()), canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d"); ctx.drawImage(bitmap, x, y, 1, 1, 0, 0, 1, 1); bitmap.close();
  return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
}, [image.url, x, y]);

test("a full-page capture shows every screen in order, the sticky header and fixed footer once, and leaves the page as it was", async t => {
  const { context, panel, origin } = await launch(t);
  const page = await context.newPage();
  await page.goto(origin + "/sticky");
  await page.evaluate(() => scrollTo(0, 300));
  await page.bringToFront();
  const started = Date.now();
  const source = await panel.evaluate(async () => {
    const { tiles, tilesTotal, image } = await capturePage(null, new AbortController().signal, true);
    return { tiles, tilesTotal, first: image.url === tiles[0].url };
  });
  assert.ok(Date.now() - started >= 3 * 550, "three gaps between four screenshots");
  assert.deepEqual([source.tiles.map(tile => [tile.width, tile.height]), source.tilesTotal, source.first], [[[1280, 720], [1280, 720], [1280, 720], [1280, 460]], 4, true]);
  // the page is 60px of sticky header and four 640px bands; the viewport is 720px high, the footer 40px
  const RED = [204, 0, 0], BLUE = [0, 0, 204], TWO = [68, 136, 0], THREE = [0, 136, 68], FOUR = [0, 68, 136];
  const colours = async tile => [await pixel(panel, tile, 600, 10), await pixel(panel, tile, 600, tile.height - 5)]; // away from the text at the left
  assert.deepEqual(await colours(source.tiles[0]), [RED, BLUE], "the first screen has both");
  assert.deepEqual(await colours(source.tiles[1]), [TWO, THREE], "the second shows the page, not the header or footer again");
  assert.deepEqual(await colours(source.tiles[2]), [THREE, FOUR]);
  assert.deepEqual(await colours(source.tiles[3]), [FOUR, FOUR], "the last screen shows only the part that the third did not");
  assert.deepEqual(await pixel(panel, source.tiles[0], 2, 148), [0, 170, 0], "absolute furniture belongs to its screen");
  assert.deepEqual(await page.evaluate(() => [scrollY, ["head", "footer"].map(id => getComputedStyle(document.getElementById(id)).visibility), document.getElementById("head").getAttribute("style"), document.getElementById("footer").getAttribute("style"), document.querySelectorAll("[data-kw-style]").length]),
    [300, ["visible", "visible"], "visibility: visible", null, 0]);
  assert.equal(await panel.locator("#err").isVisible(), false);
});

test("a very long page stops at eight screenshots without tripping the browser's capture limit", async t => {
  const { context, panel, origin } = await launch(t);
  const page = await context.newPage();
  await page.goto(origin + "/long");
  await page.bringToFront();
  const source = await panel.evaluate(async () => { const { tiles, tilesTotal } = await capturePage(null, new AbortController().signal, true); return { count: tiles.length, tilesTotal }; });
  assert.deepEqual(source, { count: 8, tilesTotal: 18 });
});
