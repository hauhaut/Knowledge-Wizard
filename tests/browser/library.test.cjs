const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const corpus = require("../fixtures/library/corpus.cjs");
const queries = require("../fixtures/library/queries.cjs");

const { DAY, makeEntries, seed: seedWith, ask, sources } = require("./library-util.cjs");

const BASE = 1764000000000;
const entries = makeEntries(BASE);
const seed = (page, list = entries) => seedWith(page, list);
// counts the reads of the saved conversations a start makes, which only a rebuild needs
const countReads = page => page.evaluate(async () => {
  let reads = 0; const original = storeHistory;
  storeHistory = (...args) => { reads++; return original(...args); };
  await libraryOpen();
  storeHistory = original;
  return reads;
});

test("retrieval oracle: recall@5 over thirty sources and fifteen queries labelled before the code existed", async t => {
  const page = await openPanel(t);
  await seed(page);
  let recall = 0, inBest = 0, inWindow = 0, answers = 0;
  for (const { q, relevant } of queries) {
    const hits = await ask(page, q), top = sources(hits).slice(0, 5), ids = Object.keys(relevant);
    recall += ids.filter(id => top.includes(id)).length / ids.length;
    for (const [id, phrase] of Object.entries(relevant)) {
      if (!phrase) continue;
      answers++;
      const text = corpus.find(s => s.id === id).text, found = hits.filter(h => h.sourceId === id);
      if (!found.length) continue;
      inBest += text.slice(found[0].at, found[0].at + found[0].length).includes(phrase);
      inWindow += text.slice(Math.max(0, found[0].at - 1500), found[0].at + found[0].length + 1500).includes(phrase);
    }
    t.diagnostic(`${ids.every(id => top.includes(id)) ? "found  " : "MISSED "} ${q} -> ${top.join(", ")}`);
  }
  t.diagnostic(`recall@5 = ${(recall / queries.length).toFixed(3)} (${recall} of ${queries.length}); answer in the best chunk ${inBest}/${answers}, within a chunk of it ${inWindow}/${answers}`);
  assert.ok(recall / queries.length >= 0.9, `recall@5 ${recall / queries.length}`);
  assert.ok(inWindow / answers >= 0.9, `answer within a chunk of the best hit: ${inWindow}/${answers}`);
});

test("results have the shape libraryQuery documents, chunk offsets match the source, and scores are ranked", async t => {
  const page = await openPanel(t);
  await seed(page);
  const hits = await ask(page, "stoneware glaze cone", 3);
  assert.equal(hits.length, 3);
  for (const h of hits) {
    assert.deepEqual(["key", "workspaceId", "sourceId", "title", "at", "length", "score"].filter(k => !(k in h)), []);
    assert.ok(corpus.find(s => s.id === h.sourceId).text.length >= h.at + h.length);
  }
  assert.deepEqual(hits.map(h => h.score), [...hits.map(h => h.score)].sort((a, b) => b - a));
  assert.equal(hits[0].sourceId, "kiln");
  assert.equal(hits[0].workspaceId, "ws-0");
  assert.deepEqual(await ask(page, "the of and"), [], "a query of nothing but stop words finds nothing");
});

test("identical text saved twice is one result, the newest copy", async t => {
  const page = await openPanel(t);
  await seed(page, [...entries, { ...entries[0], id: "ws-copy", updated: BASE + 20 * DAY, sources: [{ ...entries[0].sources[0], id: "kiln-again" }] }]);
  const kiln = await ask(page, "pyrometric cones witness cone");
  assert.deepEqual([...new Set(kiln.filter(h => h.sourceId.startsWith("kiln")).map(h => h.doc))], ["ws-copy:kiln-again"]);
  assert.ok(sources(await ask(page, "heating")).includes("kiln-again") && !sources(await ask(page, "heating")).includes("kiln"));
});

test("kind, site and date narrow a search, and skip leaves whole kinds out", async t => {
  const page = await openPanel(t);
  await seed(page);
  assert.deepEqual(sources(await ask(page, "air leaks heating", 50, { kinds: ["video"] })), []);
  assert.deepEqual(sources(await ask(page, "kilometre", 50, { kinds: ["video"] })).sort(), ["aqueduct", "bees"]);
  assert.deepEqual(sources(await ask(page, "heating", 50, { sites: ["homeenergy.example"] })).sort(), ["heatpump", "insulation"]);
  assert.ok(sources(await ask(page, "heating")).includes("kiln"));
  assert.ok(!sources(await ask(page, "stoneware glaze cone kiln", 50, { since: BASE + DAY })).includes("kiln"));
  assert.deepEqual(sources(await ask(page, "cone kiln", 50, { skip: ["article"] })), [], "skip removes whole kinds");
});

test("a saved conversation is searchable after the next flush, replaced when its source changes, and gone when removed or deleted", async t => {
  const page = await openPanel(t);
  const state = (text, extra = []) => page.evaluate(async ([text, extra]) => {
    workspace.id ||= "w1";
    workspace.sources = [{ id: "a", ref: "S1", title: "Kiln notes", url: "https://x.example/kiln", kind: "article", text, status: "ready" }, ...extra];
    await saveConversation(); await libraryFlush();
  }, [text, extra]);
  await page.evaluate(() => libraryOpen());
  await state("The glost firing reaches cone 6.\n\nZirconium opacifier makes the glaze white.");
  assert.deepEqual((await ask(page, "zirconium opacifier")).map(h => [h.title, h.workspaceId]), [["Kiln notes", "w1"]]);
  await state("Feed the sourdough starter twice a day.");
  assert.deepEqual(await ask(page, "zirconium"), []);
  assert.equal((await ask(page, "sourdough starter")).length, 1);
  assert.equal(await page.evaluate(() => dbRun("library", "readonly", s => s.count())), 1, "the replaced chunks were deleted, not kept beside the new ones");
  await state("Feed the sourdough starter twice a day.", [{ id: "b", ref: "S2", title: "Bees", url: "", kind: "file", text: "The waggle dance tells distance.", status: "loaded" }]);
  assert.deepEqual(sources(await ask(page, "waggle dance")), ["b"]);
  await page.evaluate(async () => { workspace.sources = workspace.sources.filter(s => s.id === "b"); await saveConversation(); await libraryFlush(); });
  assert.deepEqual(await ask(page, "sourdough starter"), [], "a source removed from the workspace leaves the library");
  assert.deepEqual(sources(await ask(page, "waggle dance")), ["b"]);
  await page.locator("#btnHistory").click();
  await page.locator(".history-delete").click();
  await page.waitForFunction(() => !document.querySelector(".history-item"));
  assert.deepEqual(await ask(page, "waggle dance"), []);
  assert.equal(await page.evaluate(() => dbRun("library", "readonly", s => s.count())), 0);
});

test("a conversation's summaries and answers are searchable as one document, and library excerpts in it are not indexed again", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    await libraryOpen();
    workspace = { id: "w2", sources: [{ id: "a", ref: "S1", title: "Hurricanes", url: "https://x.example/h", kind: "article", text: "Winds of 157 mph rate Category 5.", summary: "Category 5 means catastrophic damage.", status: "ready" },
      { id: "l", ref: "S2", title: "Excerpt", kind: "library", text: "Winds of 157 mph rate Category 5 and more excerpt words", status: "context" }] };
    conversationTurns = [{ question: "Which storm wrecked New Orleans?", content: "q", answer: "Katrina flooded New Orleans through its levees." }];
    await saveConversation(); await libraryFlush();
  });
  const chat = await ask(page, "levees Katrina");
  assert.deepEqual(chat.map(h => [h.kind, h.title, h.sourceId]), [["conversation", "Hurricanes", ""]]);
  assert.deepEqual((await ask(page, "excerpt words")).map(h => h.kind), [], "kind library is a view of the library, not new material");
  assert.deepEqual([...new Set((await ask(page, "catastrophic damage category")).map(h => h.kind))].sort(), ["article", "conversation"]);
});

test("the index is saved and loaded without reading the conversations; one that is out of date is rebuilt from the chunk store; one made by other rules from the conversations", async t => {
  const page = await openPanel(t);
  await seed(page);
  const before = sources(await ask(page, "congestion control bandwidth"));
  await page.reload();
  assert.equal(await countReads(page), 0, "loaded from the saved index");
  assert.deepEqual(sources(await ask(page, "congestion control bandwidth")), before);

  // a write that the panel never saved the index for, as when it is closed first
  await page.evaluate(async () => {
    await libraryUpdateEntry({ id: "ws-late", title: "Late", updated: 1, sources: [{ id: "late", title: "Late source", kind: "article", text: "Quokkas live on Rottnest Island.", url: "" }], turns: [] });
    libraryDirty = false;
  });
  await page.reload();
  assert.equal(await countReads(page), 0, "out of date: rebuilt from the chunk store");
  assert.deepEqual(sources(await ask(page, "quokkas rottnest")), ["late"]);
  assert.deepEqual(sources(await ask(page, "congestion control bandwidth")), before);

  await page.evaluate(() => dbRun("libraryIndex", "readwrite", s => s.put({ id: "rev", n: 1, v: 0 })));
  await page.reload();
  assert.ok(await countReads(page) > 0, "made by other rules: rebuilt from the conversations");
  assert.deepEqual(await ask(page, "quokkas rottnest"), [], "the late write was never a saved conversation");
  assert.deepEqual(sources(await ask(page, "congestion control bandwidth")), before);
});

test("the saved index is MiniSearch's own serialization in slices, and it loads back identical", async t => {
  const page = await openPanel(t);
  await seed(page);
  const saved = await page.evaluate(async () => {
    const main = await dbRun("libraryIndex", "readonly", s => s.get("main")), chunks = await dbRun("library", "readonly", s => s.getAll());
    return { own: JSON.parse(JSON.stringify(libraryIndex)), sliced: { ...JSON.parse(main.head), index: main.parts.flatMap(part => JSON.parse(part)) },
      parts: main.parts.length, slices: Math.ceil(libraryIndex.termCount / LIBRARY_SLICE), whole: JSON.stringify(libraryIndex),
      stored: chunks.reduce((n, c) => n + c.text.length, 0) + main.head.length + main.parts.reduce((n, part) => n + part.length, 0), usage: (await storageUsage()).library };
  });
  assert.deepEqual(saved.sliced, saved.own, "head and slices together are what toJSON writes");
  assert.ok(saved.parts >= 2, `the fixture spans more than one slice (${saved.parts})`);
  assert.equal(saved.parts, saved.slices);
  assert.equal(saved.usage, saved.stored, "Settings > Storage counts the chunks and the saved index as they are stored");
  await page.reload();
  assert.equal(await countReads(page), 0);
  // the tree lists terms in the order they went in, so the reference is MiniSearch's own loader given the same index
  const back = await page.evaluate(whole => ({ sliced: JSON.stringify(libraryIndex), own: JSON.stringify(MiniSearch.loadJSON(whole, LIBRARY_ENGINE)) }), saved.whole);
  assert.equal(back.sliced, back.own, "loaded slice by slice, it is the index MiniSearch.loadJSON makes");
  const byTerm = js => ({ ...js, index: [...js.index].sort((a, b) => (a[0] < b[0] ? -1 : 1)) });
  assert.deepEqual(byTerm(JSON.parse(back.sliced)), byTerm(saved.own), "the same postings as before the reload");
});

test("a save another view made reaches this view's next search, and an index that misses one is never saved as current", async t => {
  const page = await openPanel(t);
  await seed(page);
  // the expanded tab saves a workspace: its chunk and the count it moved are in the store, this view's index has neither
  const otherView = () => page.evaluate(() => dbRun(["library", "libraryIndex"], "readwrite", (chunks, meta) => {
    chunks.put({ key: "ws-tab:quokka#0000", doc: "ws-tab:quokka", i: 0, at: 0, length: 32, text: "Quokkas live on Rottnest Island.", workspaceId: "ws-tab", sourceId: "quokka", kind: "article", title: "Quokkas", url: "", site: "", saved: 1, content: "c", sig: "c" });
    const rev = meta.get("rev");
    rev.onsuccess = () => meta.put({ ...rev.result, n: rev.result.n + 1 });
  }));
  await otherView();
  assert.deepEqual(sources(await ask(page, "quokkas rottnest")), ["quokka"]);
  const saved = await page.evaluate(async () => (await dbRun("libraryIndex", "readonly", s => s.get("main"))).n);
  await otherView();
  await page.evaluate(() => { libraryDirty = true; return libraryPersist(); });
  assert.equal(await page.evaluate(async () => (await dbRun("libraryIndex", "readonly", s => s.get("main"))).n), saved, "this view's index misses the second save, so it is not saved");
});

test("Rebuild brings the library back from the saved conversations, and drops what no conversation holds", async t => {
  const page = await openPanel(t);
  await seed(page);
  const before = sources(await ask(page, "kiln cone firing glaze"));
  // the library stores are lost, one workspace is deleted and one source is rewritten, all without the library being told
  await page.evaluate(async entry => {
    await dbRun(["library", "libraryIndex"], "readwrite", (a, b) => { a.clear(); b.clear(); });
    await storeHistory("delete", "ws-0");
    await storeHistory("put", { ...entry, revision: undefined, sources: [{ ...entry.sources[0], text: "Quokkas live on Rottnest Island." }, ...entry.sources.slice(1)] });
  }, entries[1]);
  await page.evaluate(() => libraryRebuild());
  assert.ok(before.includes("kiln"));
  assert.ok(!sources(await ask(page, "kiln cone firing glaze")).includes("kiln"), "its workspace was deleted");
  assert.deepEqual(sources(await ask(page, "quokkas rottnest")), ["gil"], "the rebuilt index is the one that is searched");
  assert.ok(!sources(await ask(page, "global interpreter lock")).includes("gil"));
  assert.equal(await page.evaluate(() => libraryDocs.size), 27);
});

test("highlights are library documents of kind highlight, and follow the highlights store", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => libraryOpen());
  const quote = { type: "TextQuoteSelector", exact: "The server supports 250000 tokens per request.", prefix: "", suffix: "" };
  await page.evaluate(selector => dbRun("highlights", "readwrite", s => s.put({ id: "h1", url: "https://example.test/report", title: "Capacity report", created: 5, selector })).then(libraryAfterChange), quote);
  assert.deepEqual((await ask(page, "250000 tokens")).map(h => [h.kind, h.title, h.url, h.site, h.saved, h.workspaceId]), [["highlight", "Capacity report", "https://example.test/report", "example.test", 5, ""]]);
  await page.evaluate(() => dbRun("highlights", "readwrite", s => s.delete("h1")).then(libraryAfterChange));
  assert.deepEqual(await ask(page, "250000 tokens"), []);
});

test("a search that starts while a saved conversation is being added waits for it", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => libraryOpen());
  const hits = await page.evaluate(async () => {
    workspace.id = "busy";
    workspace.sources = [{ id: "a", ref: "S1", title: "Quokkas", kind: "article", text: "Quokkas live on Rottnest Island.", status: "ready" }];
    await saveConversation();
    const flushing = libraryFlush(); // started, not finished
    const found = await libraryQuery("quokkas rottnest");
    await flushing;
    return found.map(h => h.title);
  });
  assert.deepEqual(hits, ["Quokkas"]);
});
