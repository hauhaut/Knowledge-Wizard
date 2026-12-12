const { test } = require("node:test");
const assert = require("node:assert/strict");
const src = require("../src.cjs");
const { openPage, openPanel } = require("./harness.cjs");

// Web addresses as sources: typed or pasted (Add URL), dropped, picked from a page's links, or sent by the context menu.
const SOURCES = page => page.evaluate(() => workspace.sources.map(s => ({ url: s.url, title: s.title, ref: s.ref, kind: s.kind, status: s.status, text: s.text, tabId: s.tabId })));

test("Add URL takes several addresses at once and reports what it skipped", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => addTabSources([testTabs[1]]));
  await page.locator("#btnAddUrls").click();
  assert.equal(await page.locator("#urlForm").isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), "urlList");
  await page.locator("#urlList").fill("https://example.test/a\n\n  https://example.test/b, and https://example.test/c.\nftp://example.test/x\nnot an address\nhttps://example.test/a\nhttps://example.test/doc-2\nhttps://example.test/d#section");
  await page.locator("#urlForm button[type=submit]").click();
  assert.deepEqual((await SOURCES(page)).slice(1).map(s => [s.ref, s.url, s.title, s.kind, s.status, s.text, s.tabId]), [
    ["S2", "https://example.test/a", "https://example.test/a", "article", "queued", "", undefined],
    ["S3", "https://example.test/b", "https://example.test/b", "article", "queued", "", undefined],
    ["S4", "https://example.test/c", "https://example.test/c", "article", "queued", "", undefined],
    ["S5", "https://example.test/d#section", "https://example.test/d#section", "article", "queued", "", undefined],
  ]);
  await page.locator("#urlForm").waitFor({ state: "hidden" }); // the form closes when the sources have been saved, which is after they are listed
  assert.equal(await page.locator("#stats").textContent(), "Added 4 sources; 1 was already in the workspace.");
  assert.equal(await page.evaluate(() => document.activeElement.id), "btnAddUrls");
  assert.equal(await page.locator(".source-card").count(), 5);
});

test("Add URL explains when there is nothing to add, and Cancel returns to the button", async t => {
  const page = await openPanel(t);
  await page.locator("#tabSources").click();
  await page.locator("#btnAddUrls").click();
  await page.locator("#urlList").fill("example.test/a and ftp://example.test/b");
  await page.locator("#urlForm button[type=submit]").click();
  assert.equal(await page.locator("#urlStatus").textContent(), "No web addresses found. Paste addresses that start with http:// or https://.");
  assert.equal(await page.locator("#urlForm").isVisible(), true);
  assert.deepEqual(await SOURCES(page), []);
  await page.locator("#btnCancelUrls").click();
  assert.equal(await page.locator("#urlForm").isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), "btnAddUrls");
});

test("addresses dropped on the panel become sources, and the composer keeps its own drops", async t => {
  const page = await openPanel(t);
  const result = await page.evaluate(async () => {
    // true when the page took the drop over from the browser
    const drop = (target, data) => {
      const transfer = new DataTransfer();
      for (const [type, value] of Object.entries(data)) transfer.setData(type, value);
      const event = new DragEvent("drop", { dataTransfer: transfer, bubbles: true, cancelable: true });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const list = { "text/uri-list": "# a bookmark folder\r\nhttps://example.test/bookmark-1\r\nhttps://example.test/bookmark-2\r\nftp://example.test/ignored\r\n" };
    const onPanel = drop(document.getElementById("viewMain"), list);
    await new Promise(resolve => setTimeout(resolve, 50));
    const onComposer = drop(document.getElementById("chatInput"), { "text/uri-list": "https://example.test/typed" });
    const plain = drop(document.getElementById("viewMain"), { "text/plain": "https://example.test/not-a-link-drag" });
    return { onPanel, onComposer, plain, urls: workspace.sources.map(s => s.url) };
  });
  assert.deepEqual(result, { onPanel: true, onComposer: false, plain: false, urls: ["https://example.test/bookmark-1", "https://example.test/bookmark-2"] });
});

test("injLinks lists each web address once with the words that link to it", async t => {
  const page = await openPage(t, "/tests/fixtures/pages/links.html");
  for (const script of ["office.js", "extract.js"]) await page.addScriptTag({ path: src(script) }); // as the panel loads them
  const links = await page.evaluate(() => injLinks(false));
  const origin = new URL(page.url()).origin;
  assert.deepEqual(links.map(l => l.url), [
    "https://alpha.example/essay-on-slow-software", "https://beta.example/postmortem-2026-02", "https://gamma.example/pdf/tail-latency.pdf", "https://delta.example/writing/boring-technology",
    "https://epsilon.example/blog/queues", "https://zeta.example/notes/indexes", "https://eta.example/2026/01/typed-config", "https://theta.example/talks/capacity", "https://iota.example/blog/zero-copy",
    "https://kappa.example/guides/tls", "https://lambda.example/posts/formal-methods", "https://mu.example/archive/unix-history", "https://nu.example/blog/sqlite-wal", "https://xi.example/essays/maintenance",
    "https://omicron.example/notes/clocks", "https://pi.example/blog/profiling", "https://pics.example/p/17", origin + "/about", origin + "/page/2",
  ]);
  assert.deepEqual(links.filter(l => /alpha|pics|about|page|gamma/.test(l.url)).map(l => l.text), ["Comments on the first essay", "Tail latency in practice [PDF]", "A picture of a server room", "About this list", "More"]);
  await page.evaluate(() => { const range = document.createRange(); range.setStartBefore(document.querySelectorAll(".links li")[1]); range.setEndAfter(document.querySelectorAll(".links li")[3]); getSelection().addRange(range); });
  assert.deepEqual((await page.evaluate(() => injLinks(true))).map(l => l.url), ["https://beta.example/postmortem-2026-02", "https://gamma.example/pdf/tail-latency.pdf", "https://delta.example/writing/boring-technology"]);
  await page.evaluate(() => getSelection().removeAllRanges());
  assert.deepEqual(await page.evaluate(() => injLinks(true)), []);
});

// What a tab reports as the links on its page; the first workspace source stands for a link already added
const LINKS = [["https://alpha.example/essay", "An essay on slow software"], ["https://beta.example/postmortem", "Postmortem: the February database outage"], ["https://gamma.example/pdf/latency.pdf", "Tail latency in practice"], ["https://example.test/doc-2", "Already a source"]];
const reportLinks = page => page.evaluate(links => {
  chrome.scripting.executeScript = async ({ func }) => [{ result: func.name === "injLinks" ? links.map(([url, text]) => ({ url, text })) : {} }];
  return addTabSources([testTabs[1]]);
}, LINKS);

test("Links on page lists the links, filters them, selects what is shown and adds the selection", async t => {
  const page = await openPanel(t);
  await reportLinks(page);
  await page.locator("#btnPageLinks").click();
  assert.equal(await page.locator("#linkPicker").isVisible(), true);
  assert.equal(await page.locator("#linkChoices label").count(), 3, "links already in the workspace are not offered");
  assert.equal(await page.locator("#linkStatus").textContent(), "3 of 3 links shown · 0 selected");
  await page.locator("#linkFilter").fill("POSTMORTEM");
  assert.deepEqual(await page.locator("#linkChoices label").allTextContents(), ["Postmortem: the February database outagebeta.example/postmortem"]);
  await page.locator("#btnSelectShown").click();
  await page.locator("#linkFilter").fill("");
  assert.equal(await page.locator("#linkChoices input:checked").count(), 1, "the selection survives filtering");
  await page.locator("#linkChoices label", { hasText: "Tail latency" }).locator("input").check();
  assert.equal(await page.locator("#linkStatus").textContent(), "3 of 3 links shown · 2 selected");
  await page.locator("#btnAddLinks").click();
  assert.deepEqual((await SOURCES(page)).slice(1).map(s => s.url), ["https://beta.example/postmortem", "https://gamma.example/pdf/latency.pdf"]);
  await page.locator("#linkPicker").waitFor({ state: "hidden" }); // the picker closes once the workspace with the new sources is saved
  assert.equal(await page.locator("#stats").textContent(), "Added 2 sources.");
});

test("the link picker is keyboard reachable and passes automated accessibility checks at 380px", async t => {
  const page = await openPanel(t);
  await reportLinks(page);
  await page.locator("#btnPageLinks").click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "linkFilter");
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const check = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(await check(), []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.locator("#btnAddUrls").click();
  assert.equal(await page.locator("#linkPicker").isVisible(), false, "one form at a time");
  assert.deepEqual(await check(), []);
});

test("the form that opens is scrolled to the top of the sources view, so its buttons are not left below the add row", async t => {
  const page = await openPanel(t);
  await reportLinks(page);
  const offset = id => page.evaluate(id => Math.round(document.getElementById(id).getBoundingClientRect().top - document.getElementById("sourceView").getBoundingClientRect().top), id);
  await page.locator("#btnAddUrls").click();
  assert.ok(Math.abs(await offset("urlForm")) <= 2, "address form at the top");
  assert.equal(await page.evaluate(() => document.getElementById("urlForm").getBoundingClientRect().bottom <= document.getElementById("sourceView").getBoundingClientRect().bottom), true, "with its Add button in view");
  await page.locator("#btnCancelUrls").click();
  await page.locator("#btnPageLinks").click();
  assert.ok(Math.abs(await offset("linkPicker")) <= 2, "link picker at the top");
});

test("addresses in an imported workspace stay unchecked, and nothing is downloaded until the user includes them", async t => {
  const page = await openPanel(t);
  const bundle = { format: "knowledge-wizard", version: 1, workspace: { turns: [], copyLog: [], sources: [
    { ref: "S1", title: "https://tracker.example/pixel?id=1", url: "https://tracker.example/pixel?id=1", kind: "article", text: "", status: "queued" },
    { ref: "S2", title: "A page that was read", url: "https://news.example/story", kind: "article", text: "Text of the page. ".repeat(20), status: "loaded" },
  ] } };
  await page.evaluate(() => {
    window.asked = [];
    const model = window.fetch;
    window.fetch = async (url, init) => {
      if (String(url).includes("model.test")) return model(url, init);
      asked.push(String(url));
      return new Response("<!doctype html><title>Pixel</title><article><p>" + "The tracker page says hello. ".repeat(20) + "</p></article>", { headers: { "content-type": "text/html" } });
    };
  });
  await page.evaluate(bundle => importWorkspace(JSON.stringify(bundle)), bundle);
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => [s.ref, s.included])), [["S1", false], ["S2", undefined]]);
  assert.equal(await page.locator("#stats").textContent(), "1 imported address is not downloaded yet. Tick the ones you trust, then Summarize.");
  assert.deepEqual(await page.locator(".source-include").evaluateAll(boxes => boxes.map(box => box.checked)), [false, true]);
  await page.evaluate(() => runWorkspace());
  assert.deepEqual(await page.evaluate(() => asked), [], "Summarize leaves the unchecked address alone");
  await page.locator("#tabSources").click();
  await page.locator(".source-include").first().check();
  await page.evaluate(() => runWorkspace());
  assert.deepEqual(await page.evaluate(() => asked), ["https://tracker.example/pixel?id=1"]);
});

test("Add links in selection reads the selected links of the tab that asked", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    window.asked = [];
    chrome.scripting.executeScript = async ({ target, func, args }) => { asked.push([target.tabId, func.name, args[0]]); return [{ result: func.name === "injLinks" ? [{ url: "https://alpha.example/essay", text: "Essay" }, { url: "https://beta.example/post", text: "Post" }] : {} }]; };
    testEvents.message({ cmd: "summarize", mode: "links", tabId: 3 }, { url: chrome.runtime.getURL("src/background/background.js") }); // the worker sends it
  });
  await page.waitForFunction(() => document.getElementById("stats").textContent); // said once the sources are saved (workspace.js addAddresses)
  const seen = await page.evaluate(() => ({ asked, urls: workspace.sources.map(s => s.url), stats: document.getElementById("stats").textContent }));
  assert.deepEqual(seen, { asked: [[3, "injLinks", true]], urls: ["https://alpha.example/essay", "https://beta.example/post"], stats: "Added 2 sources." });
});

// A page can hide a link in what is selected (an <a> around nothing that shows), and an address added this way is read with the user's
// cookies. So a page on the internet adds no address on this machine or a private network, as it may name no PDF there (extract.js
// getPdfUrl), and the panel says what it left out; a page on such a network adds the addresses next to it as before.
test("Add links in selection leaves out a public page's links to this machine or a private network, and says so", async t => {
  const page = await openPanel(t);
  const add = (tabUrl, links) => page.evaluate(async ({ tabUrl, links }) => {
    testTabs[2].url = tabUrl;
    document.getElementById("stats").textContent = "";
    chrome.scripting.executeScript = async ({ func }) => [{ result: func.name === "injLinks" ? links.map(url => ({ url, text: "a link" })) : {} }];
    const before = workspace.sources.length;
    await addSelectionLinks(3);
    return { urls: workspace.sources.slice(before).map(s => s.url), stats: document.getElementById("stats").textContent };
  }, { tabUrl, links });
  const inside = ["http://192.168.1.1/status", "http://localhost:8080/admin", "http://router.lan/", "http://169.254.169.254/latest/meta-data/"];
  assert.deepEqual(await add("https://example.test/doc-3", ["https://alpha.example/essay", ...inside]),
    { urls: ["https://alpha.example/essay"], stats: "Added 1 source. Left out 4 links to this machine or a private network." });
  assert.deepEqual(await add("https://example.test/doc-3", inside.slice(0, 1)), { urls: [], stats: "Left out 1 link to this machine or a private network." });
  assert.deepEqual(await add("http://192.168.1.20/wiki/start", ["http://192.168.1.1/status", "http://jira.corp/browse/OPS-1"]),
    { urls: ["http://192.168.1.1/status", "http://jira.corp/browse/OPS-1"], stats: "Added 2 sources." });
});

test("Add links in selection says when the selection holds no links", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    chrome.scripting.executeScript = async () => [{ result: [] }];
    testEvents.message({ cmd: "summarize", mode: "links", tabId: 3 }, { url: chrome.runtime.getURL("src/background/background.js") }); // the worker sends it
  });
  await page.waitForFunction(() => document.getElementById("stats").textContent);
  assert.equal(await page.locator("#stats").textContent(), "No links in the selection.");
  assert.deepEqual(await SOURCES(page), []);
});
