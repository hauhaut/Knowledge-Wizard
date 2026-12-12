const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The installed extension in Chromium: a highlight made on a page is marked again after a reload, because background.js registered
// highlights.js for that page's address and for no other, and it goes again when the highlight is deleted.
const PAGE = title => `<!doctype html><title>${title}</title><article><h1>${title}</h1><p>The following limit applies to production deployments.</p><p id="target">The server <strong>supports 250000 tokens</strong> per request.</p><p>Concurrent requests share the available cache.</p><p>${"Each request needs enough capacity for its input and generated answer. ".repeat(10)}</p></article>`;
const QUOTE = "The server supports 250000 tokens per request.";

async function launch(t) {
  const server = createServer((req, res) => {
    const path = req.url.split("?")[0];
    res.setHeader("Content-Type", path === "/v1/models" ? "application/json" : "text/html");
    res.end(path === "/v1/models" ? '{"data":[{"id":"fixture-model"}]}' : path === "/other" ? PAGE("Another report") : PAGE("Capacity report"));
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
  return { context, worker, panel, origin };
}
const marks = page => page.locator("mark.kw-highlight").allTextContents();
const registered = worker => worker.evaluate(() => chrome.scripting.getRegisteredContentScripts().then(scripts => scripts.map(s => [s.id, s.matches, s.js])));
const injected = (worker, url) => worker.evaluate(async url => {
  const [tab] = await chrome.tabs.query({ url });
  const [{ result }] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => !!globalThis.kwHighlightsLoaded });
  return result;
}, url);
const select = (page, exact) => page.evaluate(exact => {
  const target = document.getElementById("target"), range = document.createRange();
  range.setStart(target.firstChild, 0); range.setEnd(target.lastChild, target.lastChild.length);
  getSelection().removeAllRanges(); getSelection().addRange(range);
  return getSelection().toString() === exact;
}, exact);

test("a highlight is marked again after a reload on its page only, is searchable in the library, and goes when deleted", async t => {
  const { context, worker, panel, origin } = await launch(t);
  const page = await context.newPage(); await page.goto(origin + "/article");
  const originalText = await page.locator("article").evaluate(a => a.textContent);
  assert.equal(await select(page, QUOTE), true);
  const saved = await worker.evaluate(async url => { const [tab] = await chrome.tabs.query({ url }); return highlightSelection(tab.id, 0); }, origin + "/article");
  assert.deepEqual(saved.selector, { type: "TextQuoteSelector", exact: QUOTE, prefix: saved.selector.prefix, suffix: saved.selector.suffix });
  assert.match(saved.selector.prefix, /deployments\.$/);
  assert.match(saved.selector.suffix, /^Concurrent requests/);
  assert.deepEqual([saved.url, saved.title], [origin + "/article", "Capacity report"]);
  assert.equal((await marks(page)).join(""), QUOTE, "shown at once, across <strong>");
  assert.deepEqual(await registered(worker), [["kw-highlights", ["http://127.0.0.1/article*"], ["src/background/highlights.js"]]]);

  await page.reload();
  await page.waitForFunction(() => document.querySelector("mark.kw-highlight"));
  assert.equal((await marks(page)).join(""), QUOTE, "marked again by the registered content script");
  assert.deepEqual(await page.locator("mark.kw-highlight").evaluateAll(m => m.map(x => x.parentElement.tagName)), ["P", "STRONG", "P"]);
  assert.equal(await page.locator("article").evaluate(a => a.textContent), originalText, "marking changes no text");
  assert.equal(await injected(worker, origin + "/article"), true);

  const other = await context.newPage(); await other.goto(origin + "/other");
  assert.deepEqual(await marks(other), []);
  assert.equal(await injected(worker, origin + "/other"), false, "the script is not injected where there is no highlight");

  await panel.evaluate(() => libraryOpen());
  const hits = await panel.evaluate(() => libraryQuery("supports 250000 tokens").then(h => h.map(x => [x.kind, x.title, x.url])));
  assert.deepEqual(hits[0], ["highlight", "Capacity report", origin + "/article"]);

  await panel.locator("#btnLibrary").click();
  await panel.locator("#librarySearch").fill("250000 tokens");
  await panel.getByRole("button", { name: "Delete highlight: Capacity report" }).click();
  await panel.waitForFunction(() => !document.querySelector("#libraryList li"));
  await page.waitForFunction(() => !document.querySelector("mark.kw-highlight"));
  assert.deepEqual(await registered(worker), []);
  await page.reload();
  await page.waitForTimeout(500);
  assert.deepEqual(await marks(page), []);
});

// A page that loaded before the registration applied never runs it: one the browser restored or opened as it started, or one loaded
// while an update had dropped the registration (here it is taken away, and the page reloaded while the worker runs on). When the worker
// starts it writes the registration and gives the script to the tabs open at a highlighted address, so the page is marked without a
// reload; at its next start the page, which has the script by then, is given it again and keeps one mark per piece.
test("a page at a highlighted address that loaded without the content script is marked when the worker starts, once", async t => {
  const { context, worker, panel, origin } = await launch(t);
  const page = await context.newPage(); await page.goto(origin + "/article");
  assert.equal(await select(page, QUOTE), true);
  await worker.evaluate(async url => { const [tab] = await chrome.tabs.query({ url }); await highlightSelection(tab.id, 0); await chrome.scripting.unregisterContentScripts(); }, origin + "/article");
  await page.reload();
  assert.deepEqual([await marks(page), await injected(panel, origin + "/article")], [[], false], "loaded without the script");
  // The worker stops (the DevTools protocol), the registration goes, and an event the worker listens for starts it again. The
  // registration it writes as it starts says that it ran; Playwright's handle of the worker does not follow a restart, so the panel asks.
  const cdp = await context.newCDPSession(panel);
  await cdp.send("ServiceWorker.enable");
  const restart = async () => {
    await cdp.send("ServiceWorker.stopAllWorkers");
    await panel.evaluate(() => chrome.scripting.unregisterContentScripts());
    return panel.evaluate(async () => {
      await chrome.storage.local.set({ wake: Date.now() });
      for (let i = 0; i < 100 && !(await chrome.scripting.getRegisteredContentScripts()).length; i++) await new Promise(r => setTimeout(r, 50));
      return (await chrome.scripting.getRegisteredContentScripts()).map(s => [s.id, s.matches, s.js]);
    });
  };
  assert.deepEqual(await restart(), [["kw-highlights", ["http://127.0.0.1/article*"], ["src/background/highlights.js"]]], "the worker started");
  await page.waitForFunction(() => document.querySelector("mark.kw-highlight"), null, { timeout: 10000 });
  assert.equal((await marks(page)).join(""), QUOTE, "marked without a reload");
  assert.deepEqual(await restart(), [["kw-highlights", ["http://127.0.0.1/article*"], ["src/background/highlights.js"]]], "the worker started again");
  await page.waitForTimeout(300);
  assert.deepEqual(await marks(page), ["The server ", "supports 250000 tokens", " per request."], "given the script again: one mark per piece");
});

test("Keep highlight, offered after Open on page selected a passage, saves that passage", async t => {
  const { context, panel, origin, worker } = await launch(t);
  const page = await context.newPage(); await page.goto(origin + "/article");
  await panel.evaluate(async url => {
    await addTabSources(await chrome.tabs.query({ url }));
    const source = workspace.sources.at(-1);
    await prepareSource(source, new AbortController().signal); source.status = "loaded";
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), `“The server **supports 250000 tokens** per request.” [${source.ref}]`);
  }, origin + "/article");
  await panel.locator(".citation").click();
  assert.equal(await panel.locator("#btnKeepHighlight").isVisible(), false, "not before the passage is selected on the page");
  await panel.locator("#btnOpenEvidence").click();
  await panel.waitForFunction(() => document.getElementById("evidenceStatus").textContent.startsWith("Passage selected"));
  assert.equal(await panel.locator("#btnKeepHighlight").isVisible(), true);
  await panel.locator("#btnKeepHighlight").click();
  await panel.waitForFunction(() => document.getElementById("evidenceStatus").textContent.startsWith("Highlight kept"));
  assert.equal((await marks(page)).join(""), QUOTE);
  assert.deepEqual(await registered(worker), [["kw-highlights", ["http://127.0.0.1/article*"], ["src/background/highlights.js"]]]);
  const [stored] = await panel.evaluate(() => dbRun("highlights", "readonly", s => s.getAll()));
  assert.deepEqual([stored.selector.exact, stored.url, stored.title], [QUOTE, origin + "/article", "Capacity report"]);
  assert.equal(await panel.locator("#btnKeepHighlight").isVisible(), false);
});
