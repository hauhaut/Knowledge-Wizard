const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const corpus = require("../fixtures/library/corpus.cjs");
const { DAY, makeEntries, seed } = require("./library-util.cjs");

const byId = id => corpus.find(s => s.id === id);
const titles = page => page.locator("#libraryList .library-title").allTextContents();
const open = async (page, entries) => {
  await seed(page, entries);
  await page.locator("#btnLibrary").click();
  await page.locator("#libraryList li").first().waitFor();
};

test("the Library button lists what was saved, newest first, with filters built from it", async t => {
  const page = await openPanel(t);
  await open(page, makeEntries(Date.now() - 9 * DAY));
  assert.equal(await page.locator("#viewLibrary").isVisible(), true);
  const shown = await titles(page);
  assert.equal(shown.length, 30);
  assert.deepEqual(shown.slice(0, 3).map(s => s.replace(/ [A-Z][a-z]+$/, "")).sort(), ["Consideration and promissory estoppel in contract law (notes)", "The waggle dance of honey bees", "Volcanic ash and aviation: Eyjafjallajökull, 2010"].sort());
  assert.deepEqual(shown.slice(-3).map(s => s.replace(/ [A-Z][a-z]+$/, "")).sort(), ["Firing stoneware: cones, schedules and glaze fit", "How Mars rovers get their power", "Keeping a sourdough starter alive"].sort());
  assert.deepEqual(await page.locator("#libraryKind option").evaluateAll(o => o.map(x => x.value)), ["", "article", "file", "pdf", "video"]);
  assert.equal(await page.locator("#librarySite option").count(), new Set(corpus.map(s => s.site).filter(Boolean)).size + 1);
  assert.match(await page.locator("#libraryStatus").textContent(), /30 saved/);
});

test("a search ranks the passages, marks the words found and filters by kind, site and date", async t => {
  const page = await openPanel(t);
  await open(page, makeEntries(Date.now() - 9 * DAY - 3600000));
  await page.locator("#librarySearch").fill("pyrometric cones witness");
  await page.waitForFunction(() => document.querySelector("#libraryList .library-title")?.textContent.startsWith("Firing stoneware"));
  assert.equal((await titles(page))[0].startsWith("Firing stoneware"), true);
  const marked = await page.locator("#libraryList li").first().locator("mark").allTextContents();
  assert.ok(marked.map(m => m.toLowerCase()).includes("pyrometric") && marked.some(m => /^cones?$/i.test(m)), marked.join());
  assert.match(await page.locator("#libraryList li").first().locator(".library-meta").textContent(), /clayworks\.example/);

  await page.locator("#librarySearch").fill("");
  await page.locator("#libraryKind").selectOption("video");
  await page.waitForFunction(() => document.querySelectorAll("#libraryList li").length === 3);
  assert.deepEqual((await titles(page)).map(s => s.split(" ")[0]).sort(), ["How", "Sicilian", "The"]);
  await page.locator("#libraryKind").selectOption("");
  await page.locator("#librarySite").selectOption("homeenergy.example");
  await page.waitForFunction(() => document.querySelectorAll("#libraryList li").length === 2);
  await page.locator("#librarySite").selectOption("");
  await page.locator("#libraryDate").selectOption("7");
  await page.waitForFunction(() => document.querySelectorAll("#libraryList li").length === 21);
  await page.locator("#librarySearch").fill("zzzzzz");
  await page.waitForFunction(() => document.querySelectorAll("#libraryList li").length === 0);
  assert.match(await page.locator("#libraryEmpty").textContent(), /No matches/);
});

test("Add to workspace puts the whole saved text into the workspace as a source and saves it", async t => {
  const page = await openPanel(t);
  await open(page, makeEntries(Date.now() - 9 * DAY));
  await page.locator("#librarySearch").fill("pyrometric cones witness");
  await page.waitForFunction(() => document.querySelector("#libraryList .library-title")?.textContent.startsWith("Firing stoneware"));
  await page.getByRole("button", { name: "Add Firing stoneware: cones, schedules and glaze fit to workspace" }).click();
  await page.waitForFunction(() => workspace.sources.length === 1);
  assert.equal(await page.locator("#viewMain").isVisible(), true);
  const source = await page.evaluate(() => ({ ...workspace.sources[0], multi: workspace.multi }));
  assert.deepEqual([source.ref, source.status, source.kind, source.url, source.multi], ["S1", "loaded", "article", byId("kiln").url, true]);
  assert.equal(source.text, byId("kiln").text);
  assert.equal(await page.locator(".source-card").count(), 1);
  // the save is queued in the same step that lists the source (library-view.js libraryAddToWorkspace)
  assert.equal(await page.evaluate(async () => { await historyWrites; return (await storeHistory("get", workspace.id)).sources[0].text; }), byId("kiln").text);
});

test("History search reads the saved sources, not only titles, and shows the passage it matched", async t => {
  const page = await openPanel(t);
  await seed(page, makeEntries(Date.now() - 9 * DAY));
  await page.locator("#btnHistory").click();
  await page.waitForFunction(() => document.querySelectorAll(".history-item").length === 10);
  await page.locator("#historySearch").fill("pyrometric");
  await page.waitForFunction(() => document.querySelectorAll(".history-item").length === 1);
  assert.equal(await page.locator(".history-open").first().evaluate(b => b.firstChild.textContent), "Firing stoneware: cones, schedules and glaze fit");
  assert.deepEqual(await page.locator(".history-snippet mark").allTextContents(), ["pyrometric"]);
  await page.locator("#historySearch").fill("Fujita");
  // one result is also what the previous search showed, so the wait is for the new one
  await page.waitForFunction(() => document.querySelectorAll(".history-item").length === 1 && !document.querySelector(".history-open").textContent.startsWith("Firing stoneware"));
  assert.equal(await page.locator(".history-open").first().evaluate(b => b.firstChild.textContent), "The Enhanced Fujita scale for tornadoes");
  await page.locator("#historySearch").fill("qqqqqq");
  await page.waitForFunction(() => document.querySelectorAll(".history-item").length === 0);
  assert.equal(await page.locator("#historyEmpty").isVisible(), true);
});

// The sources that hold at least two of the title's words, worked out here from the texts without the index: only the kiln guide
// has pyrometric, cones and witness together
test("the tab's title and address alone say how many saved sources are related, and the page itself is not counted", async t => {
  const page = await openPanel(t);
  await seed(page, makeEntries(Date.now() - 9 * DAY));
  const words = ["pyrometric", "cones", "witness"];
  assert.deepEqual(corpus.filter(s => words.filter(w => new RegExp("\\b" + w + "\\b", "i").test(s.text)).length >= 2).map(s => s.id), ["kiln"]);
  const lookup = (title, url) => page.evaluate(([title, url]) => { testTabs[0].title = title; testTabs[0].url = url; return refreshTarget(); }, [title, url]);
  await page.evaluate(() => { window.injected = 0; const run = chrome.scripting.executeScript; chrome.scripting.executeScript = (...a) => { injected++; return run(...a); }; });
  await lookup("Pyrometric cones and the witness cone", "https://news.example/ceramics");
  await page.waitForFunction(() => !document.getElementById("libraryRelated").hidden, null, { timeout: 8000 });
  assert.equal(await page.locator("#libraryRelatedText").textContent(), "1 related in your library");
  assert.equal(await page.evaluate(() => injected), 0, "nothing was injected into the page");
  await lookup("Pyrometric cones and the witness cone", byId("kiln").url);
  await page.waitForFunction(() => document.getElementById("libraryRelated").hidden, null, { timeout: 8000 });
  await lookup("Pyrometric cones and the witness cone", "https://news.example/ceramics");
  await page.waitForFunction(() => !document.getElementById("libraryRelated").hidden, null, { timeout: 8000 });
  await page.locator("#btnRelated").click();
  assert.equal(await page.locator("#viewLibrary").isVisible(), true);
  await page.waitForFunction(() => document.querySelectorAll("#libraryList li").length === 1);
  assert.equal((await titles(page))[0].startsWith("Firing stoneware"), true);
  assert.notEqual(await page.locator("#librarySearch").inputValue(), "");
});

test("an empty library says so", async t => {
  const page = await openPanel(t);
  await page.locator("#btnLibrary").click();
  await page.locator("#libraryEmpty").waitFor();
  assert.match(await page.locator("#libraryEmpty").textContent(), /Nothing saved yet/);
  assert.equal(await page.locator("#libraryList li").count(), 0);
});
