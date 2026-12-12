const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const signal = "new AbortController().signal";
// every provider the panel registered answers the question; the ones that have nothing for it return []
const provide = (h, question) => h.run(`Promise.all(questionSources.map(provide => provide(${JSON.stringify(question)}, ${signal}))).then(parts => parts.flat())`);
const plain = value => JSON.parse(JSON.stringify(value));

async function ready() {
  const h = panel();
  await h.run("loadCfg()");
  h.chrome.tabs.get = async id => { if (id === 99) throw new Error("No tab with id: 99"); return { id, url: "https://example.test/" + id, title: "Tab " + id }; };
  return h;
}

test("a question with no @ mention gets nothing from the mention provider, and a name that was never chosen from the list is only text", async () => {
  const h = await ready();
  h.run('mentionTokens.set("@Doc", { type: "tab", id: 7, title: "Doc" })');
  assert.deepEqual(plain(await provide(h, "what is @Nothing here?")), []);
});

test("the longest @title is read first, so \"@Doc 2\" is not also read as \"@Doc\"", async () => {
  const h = await ready();
  h.run('mentionTokens.set("@Doc", { type: "tab", id: 7, title: "Doc" }); mentionTokens.set("@Doc 2", { type: "tab", id: 8, title: "Doc 2" })');
  const one = plain(await provide(h, "compare @Doc 2 with the rest"));
  assert.equal(one.length, 1);
  assert.equal(one[0].url, "https://example.test");
  assert.equal(h.other.length, 0, "an open tab is read through the browser, never fetched");
  const both = await provide(h, "compare @Doc 2 with @Doc");
  assert.equal(both.length, 2);
});

test("a mention of a source of this workspace adds nothing to the question, and switches the source on if it was off", async () => {
  const h = await ready();
  h.run('workspace.sources = [{ id: "s1", ref: "S1", title: "Tides", url: "https://example.test/tides", status: "loaded", kind: "article", text: "Tides.", included: false }]; mentionTokens.set("@S1", { type: "source", id: "s1", title: "S1" })');
  assert.deepEqual(plain(await provide(h, "and @S1?")), []);
  assert.equal(h.run("workspace.sources[0].included"), true);
});

test("an open tab that is already a source is that source, not a second copy", async () => {
  const h = await ready();
  h.run('workspace.sources = [{ id: "s1", ref: "S1", title: "Tab 7", url: "https://example.test/7", status: "loaded", kind: "article", text: "Seven.", included: false }]; mentionTokens.set("@Tab 7", { type: "tab", id: 7, title: "Tab 7" })');
  assert.deepEqual(plain(await provide(h, "and @Tab 7?")), []);
  assert.equal(h.run("workspace.sources[0].included"), true);
});

test("a mention of a tab that has gone says so, so the question is not sent without it", async () => {
  const h = await ready();
  h.run('mentionTokens.set("@Gone", { type: "tab", id: 99, title: "Gone" })');
  await assert.rejects(provide(h, "what about @Gone"), /“Gone” is no longer open\. Take its @ mention out of the question, or open the page again\./);
});

test("a mention of a library document that is no longer saved says so", async () => {
  const h = await ready();
  h.run('mentionTokens.set("@Old note", { type: "library", id: "ws-1:a", title: "Old note" })');
  await assert.rejects(provide(h, "what about @Old note"), /“Old note” is no longer in your library\./);
});
