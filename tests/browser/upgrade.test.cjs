const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const harness = require("./harness.cjs");
const { openPanel } = harness;
const corpus = require("../fixtures/library/corpus.cjs");

// Conversations saved by 0.9.3 live in IndexedDB "knowledge-wizard" version 1. This runs 0.9.3's own
// history functions (workspace.js of the 0.9.3 sources, kept in tests/fixtures/legacy) in a page, so the database under test was made by the code
// that made those, then opens it with this build in the same browser profile.
const workspaceJs = readFileSync(resolve(__dirname, "../fixtures/legacy/workspace-0.9.3.js"), "utf8");
const history093 = workspaceJs.slice(workspaceJs.indexOf("function historyDB()"), workspaceJs.indexOf("async function renderHistory()"));
assert.ok(history093.includes("function storeHistory") && history093.includes("async function saveConversation"));

const text = id => corpus.find(s => s.id === id).text;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP4z8Dwn4EBCBgYGAAZ0wMBHsDpbgAAAABJRU5ErkJggg==";
// What 0.9.3 held in memory when it saved: the workspace, its conversation and attachments
const STATES = [
  { workspace: { id: "ws-kiln", name: "Firing notes", sources: [{ id: "k1", ref: "S1", title: "Firing stoneware", url: "https://clayworks.example/guides/firing-stoneware", kind: "article", site: "clayworks.example", text: text("kiln"), summary: "## Summary\n\nCone 6 is 1,222 °C [S1].", status: "ready", usedChars: text("kiln").length }] },
    turns: [{ question: "What cone for stoneware?", content: "What cone for stoneware?", answer: "Cone 6, about 1,222 °C [S1]." }, { question: "And the cooling?", content: "And the cooling?", answer: "Do not open the lid above 90 °C [S1]." }],
    messages: [{ role: "system", content: "Answer using the sources." }, { role: "assistant", content: "Cone 6 is 1,222 °C [S1]." }], copyLog: ["## Summary", "**Q: What cone for stoneware?**", "Cone 6, about 1,222 °C [S1]."], attachments: [] },
  { workspace: { id: "ws-multi", multi: true, nextRef: 3, sources: [
    { id: "m1", ref: "S1", title: "Hurricane categories", url: "https://weatherdesk.example/storms/saffir-simpson", kind: "article", text: text("hurricane"), summary: "Category 5 starts at 157 mph.", status: "ready" },
    { id: "m2", ref: "S2", title: "PREDIMED", url: "https://nutritionjournal.example/articles/predimed.pdf", kind: "pdf", text: text("predimed"), pages: [{ number: 1, start: 0, text: text("predimed").slice(0, 900) }, { number: 2, start: 900, text: text("predimed").slice(900) }], totalPages: 2, pagesRead: 2, pdfBlob: { $blob: "%PDF-1.4 stand-in for the downloaded file", type: "application/pdf" }, summary: "A randomized trial.", status: "ready" },
    { id: "m3", ref: "S3", title: "How the Romans built aqueducts", url: "https://history-channel.example/watch/roman-aqueducts", kind: "video", text: text("aqueduct"), langName: "English", summary: "", status: "loaded" }] },
    turns: [{ question: "Compare S1 and S2", content: "Compare S1 and S2", answer: "They study different things [S1] [S2]." }], messages: [], copyLog: ["Category 5 starts at 157 mph.", "**Q: Compare S1 and S2**", "They study different things [S1] [S2]."], attachments: [] },
  { workspace: { id: "ws-capture", sources: [{ id: "c1", ref: "S1", title: "Orders dashboard", url: "https://dash.example/orders", kind: "capture", text: "", image: { url: PNG, width: 2, height: 2, capturedAt: "2026-11-01T10:00:00.000Z" }, summary: "Orders: 42", status: "ready" }] },
    turns: [], messages: [], copyLog: ["Orders: 42"], attachments: [] },
  { workspace: { id: "ws-attach", sources: [{ id: "a1", ref: "S1", title: "Go goroutines", url: "https://gonotes.example/concurrency/goroutines", kind: "article", text: text("go"), summary: "Goroutines start with 2 KB stacks.", status: "ready" }], draft: "next: channels" },
    turns: [{ question: "What changed in Go 1.22?", content: "What changed in Go 1.22?\n\n--- attached file [S2]: notes.txt ---\nloop variables", answer: "Each iteration has its own copy [S1]." }],
    messages: [], copyLog: ["Goroutines start with 2 KB stacks."], attachments: [{ name: "notes.txt", kind: "file", text: "loop variables per iteration" }] },
  { workspace: { id: "ws-draft", sources: [], draft: "an unfinished thought about heat pumps" }, turns: [], messages: [], copyLog: [], attachments: [] },
];

// Runs in a page: every object store, every record, Blobs read back as text. Opens at whatever version the database is.
const DUMP = `async () => {
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open("knowledge-wizard"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const plain = async value => {
    if (value instanceof Blob) return { blob: value.size, type: value.type, text: await value.text() };
    if (Array.isArray(value)) return Promise.all(value.map(plain));
    if (value && typeof value === "object") return Object.fromEntries(await Promise.all(Object.entries(value).map(async ([k, v]) => [k, await plain(v)])));
    return value;
  };
  const out = { version: db.version, stores: [...db.objectStoreNames].sort() };
  for (const name of ["conversations", "history"]) out[name] = (await plain(await new Promise(resolve => { const r = db.transaction(name).objectStore(name).getAll(); r.onsuccess = () => resolve(r.result); }))).sort((a, b) => a.id < b.id ? -1 : 1);
  db.close();
  return out;
}`;

// The library's own database: its version and stores
const LIBRARY_DUMP = `async () => {
  const db = await new Promise((resolve, reject) => { const r = indexedDB.open("knowledge-wizard-library"); r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const out = { version: db.version, stores: [...db.objectStoreNames].sort() };
  db.close();
  return out;
}`;

// 0.9.3's history functions, run as they were in its panel; save() stores one in-memory state with 0.9.3's saveConversation
const PROGRAM_093 = `
  let historyDatabase, draftTimer, historyWrites = Promise.resolve();
  let workspace, chatMessages = [], copyLog = [], conversationTurns = [], attachments = [];
  const cfg = { rememberHistory: true, model: "glm-5.3-flash" };
  const $ = id => ({ value: id === "inputMode" ? "auto" : "" });
  const chrome = { storage: { local: { set: async () => {} } } };
  const showError = message => { throw new Error(message); };
  ${history093}
  return { historyDB, storeHistory, async save(state) { workspace = state.workspace; conversationTurns = state.turns; chatMessages = state.messages; copyLog = state.copyLog; attachments = state.attachments; await saveConversation(); } };`;

// Opens a bare page of the same origin, saves STATES with 0.9.3's saveConversation and returns what it left in the database
async function writeVersion1(context) {
  const page = await context.newPage();
  await page.goto(harness.origin + "/src/panel/theme.css");
  const program = PROGRAM_093;
  const dumped = await page.evaluate(async ({ program, states, dump }) => {
    const revive = value => value?.$blob ? new Blob([value.$blob], { type: value.type }) : Array.isArray(value) ? value.map(revive) : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, revive(v)])) : value;
    const old = new Function(program)();
    for (const state of states) await old.save(revive(state));
    (await old.historyDB()).close();
    return eval(`(${dump})`)();
  }, { program, states: STATES, dump: DUMP });
  await page.close();
  return dumped;
}

test("the database 0.9.3 wrote is version 1 with its two stores and five saved workspaces", async t => {
  let v1;
  await openPanel(t, { beforeLoad: async context => { v1 = await writeVersion1(context); } });
  assert.equal(v1.version, 1);
  assert.deepEqual(v1.stores, ["conversations", "history"]);
  assert.deepEqual(v1.conversations.map(c => c.id), ["ws-attach", "ws-capture", "ws-draft", "ws-kiln", "ws-multi"]);
  assert.deepEqual(v1.history.map(h => [h.id, h.title, h.count]), [["ws-attach", "Go goroutines", 1], ["ws-capture", "Orders dashboard", 1], ["ws-draft", "an unfinished thought about heat pumps", 0], ["ws-kiln", "Firing notes", 1], ["ws-multi", "Hurricane categories", 3]]);
  assert.equal(v1.conversations.find(c => c.id === "ws-multi").sources[1].pdfBlob.text, "%PDF-1.4 stand-in for the downloaded file");
});

test("this build keeps 0.9.3's database at version 1 with every record as written, and keeps the library in its own database", async t => {
  let v1;
  const page = await openPanel(t, { beforeLoad: async context => { v1 = await writeVersion1(context); } });
  await page.evaluate(async () => { await historyDB(); await libraryDB(); });
  const after = await page.evaluate(`(${DUMP})()`);
  assert.equal(after.version, 1);
  assert.deepEqual(after.stores, ["conversations", "history"]);
  assert.deepEqual(after.conversations, v1.conversations);
  assert.deepEqual(after.history, v1.history);
  assert.deepEqual(await page.evaluate(`(${LIBRARY_DUMP})()`), { version: 1, stores: ["handles", "highlights", "library", "libraryIndex", "notes"] });
  await page.reload();
  await page.evaluate(async () => { await historyDB(); await libraryDB(); });
  const again = await page.evaluate(`(${DUMP})()`);
  assert.deepEqual([again.version, again.stores, again.conversations, again.history], [1, ["conversations", "history"], v1.conversations, v1.history], "a second open changes nothing");
});

test("every upgraded conversation is listed in History and restores with its sources, turns, image and draft", async t => {
  const page = await openPanel(t, { beforeLoad: async context => { await writeVersion1(context); } });
  await page.locator("#btnHistory").click();
  await page.waitForFunction(() => document.querySelectorAll(".history-open").length === 5);
  assert.deepEqual(await page.locator(".history-open").evaluateAll(buttons => buttons.map(b => b.firstChild.textContent).sort()),
    ["Firing notes", "Go goroutines", "Hurricane categories", "Orders dashboard", "an unfinished thought about heat pumps"]);
  const restored = await page.evaluate(async () => {
    const out = {};
    for (const id of ["ws-kiln", "ws-multi", "ws-capture", "ws-attach", "ws-draft"]) {
      await restoreConversation(id);
      out[id] = { id: workspace.id, refs: workspace.sources.map(s => s.ref), turns: conversationTurns.map(t => t.question), thread: [...document.querySelectorAll("#thread .chat-q")].map(q => q.textContent),
        summary: document.getElementById("sumBody").textContent, draft: document.getElementById("chatInput").value, attached: attachments.map(a => a.name),
        image: workspace.sources[0]?.image?.url, pdf: await workspace.sources[1]?.pdfBlob?.text(), error: document.getElementById("err").hidden ? "" : document.getElementById("err").textContent };
    }
    return out;
  });
  assert.deepEqual(Object.values(restored).map(r => r.error), ["", "", "", "", ""]);
  assert.deepEqual(restored["ws-kiln"].turns, ["What cone for stoneware?", "And the cooling?"]);
  assert.deepEqual(restored["ws-kiln"].thread, ["What cone for stoneware?", "And the cooling?"]);
  assert.match(restored["ws-kiln"].summary, /Cone 6 is 1,222 °C/);
  assert.deepEqual(restored["ws-multi"].refs, ["S1", "S2", "S3"]);
  assert.equal(restored["ws-multi"].pdf, "%PDF-1.4 stand-in for the downloaded file");
  assert.equal(restored["ws-capture"].image, PNG);
  assert.equal(restored["ws-attach"].draft, "next: channels");
  assert.deepEqual(restored["ws-attach"].attached, ["notes.txt"]);
  assert.equal(restored["ws-draft"].draft, "an unfinished thought about heat pumps");
});

// Rollback oracle: after this build saved a conversation and filled the library, notes and highlights, 0.9.3's own history code
// opens the database and lists and reads back every conversation, including the one this build saved.
test("after this build saved conversations, library, notes and highlights, 0.9.3 still lists and restores every conversation", async t => {
  let context;
  const page = await openPanel(t, { beforeLoad: async c => { context = c; await writeVersion1(c); } });
  await page.evaluate(async () => {
    workspace = { id: "ws-new", name: "Saved by 1.0", sources: [{ id: "n1", ref: "S1", title: "Heat pumps", url: "https://energy.example/heat-pumps", kind: "article", text: "A heat pump moves heat instead of making it; a COP of 3 means 3 kWh of heat per kWh of electricity.", summary: "COP 3 [S1].", status: "ready" }] };
    conversationTurns = [{ question: "What does COP 3 mean?", content: "What does COP 3 mean?", answer: "3 kWh of heat per kWh of electricity [S1]." }];
    copyLog = ["COP 3 [S1]."];
    await saveConversation();
    await libraryOpen(); await libraryFlush();
    await noteSave({ id: "note-1", workspaceId: "ws-new", created: Date.now(), url: "", kind: "note", md: "Check the COP at -7 °C." });
    await saveHighlight({ url: "https://energy.example/heat-pumps", selector: { type: "TextQuoteSelector", exact: "moves heat", prefix: "A heat pump ", suffix: " instead" }, title: "Heat pumps" });
  });
  assert.ok(await page.evaluate(async () => (await dbRun("notes", "readonly", s => s.getAll())).length === 1 && (await dbRun("highlights", "readonly", s => s.getAll())).length === 1), "1.0 data is in place");

  const old = await context.newPage();
  await old.goto(harness.origin + "/src/panel/theme.css");
  const read = await old.evaluate(async program => {
    const v093 = new Function(program)();
    const list = await v093.storeHistory("getAll");
    const entries = [];
    for (const { id } of list) entries.push(await v093.storeHistory("get", id));
    const db = await v093.historyDB(), version = db.version;
    db.close();
    return { version, ids: list.map(h => h.id).sort(), titles: entries.map(e => [e.id, e.title]).sort(), newEntry: entries.find(e => e.id === "ws-new") };
  }, PROGRAM_093);
  await old.close();
  assert.equal(read.version, 1);
  assert.deepEqual(read.ids, ["ws-attach", "ws-capture", "ws-draft", "ws-kiln", "ws-multi", "ws-new"]);
  assert.deepEqual(read.titles, [["ws-attach", "Go goroutines"], ["ws-capture", "Orders dashboard"], ["ws-draft", "an unfinished thought about heat pumps"], ["ws-kiln", "Firing notes"], ["ws-multi", "Hurricane categories"], ["ws-new", "Saved by 1.0"]]);
  assert.equal(read.newEntry.sources[0].text, "A heat pump moves heat instead of making it; a COP of 3 means 3 kWh of heat per kWh of electricity.");
  assert.deepEqual(read.newEntry.turns.map(turn => turn.answer), ["3 kWh of heat per kWh of electricity [S1]."]);
});

test("one transaction never spans the history and library databases", async t => {
  const page = await openPanel(t);
  const result = await page.evaluate(async () => ({
    mixed: await dbRun(["conversations", "notes"], "readonly", () => {}).then(() => "ran", e => e.message),
    history: await dbRun("history", "readonly", s => s.getAll()).then(list => Array.isArray(list), e => e.message),
    library: await dbRun(["library", "libraryIndex"], "readonly", (a, b) => [a.count(), b.count()]).then(counts => counts.length, e => e.message),
  }));
  assert.match(result.mixed, /span the history and library databases/);
  assert.equal(result.history, true);
  assert.equal(result.library, 2);
});

test("the library index is built from the upgraded conversations, and building it leaves them as they were", async t => {
  let v1;
  const page = await openPanel(t, { beforeLoad: async context => { v1 = await writeVersion1(context); } });
  await page.evaluate(() => libraryOpen());
  // sources with text and one conversation document per workspace that has a summary or an answer: kiln 1+1, multi 3+1, capture 0+1, attach 1+1, draft 0
  assert.deepEqual(await page.evaluate(() => [...libraryDocs.keys()].sort()), ["ws-attach:a1", "ws-attach:chat", "ws-capture:chat", "ws-kiln:chat", "ws-kiln:k1", "ws-multi:chat", "ws-multi:m1", "ws-multi:m2", "ws-multi:m3"]);
  const found = (q, kinds) => page.evaluate(([q, kinds]) => libraryQuery(q, 10, { kinds }).then(hits => [...new Set(hits.map(h => JSON.stringify([h.workspaceId, h.sourceId, h.kind])))].map(s => JSON.parse(s))), [q, kinds]);
  assert.deepEqual(await found("pyrometric cones witness", ["article"]), [["ws-kiln", "k1", "article"]]);
  assert.deepEqual(await found("Category 5 157 mph", ["article"]), [["ws-multi", "m1", "article"]]);
  assert.deepEqual((await found("Orders dashboard", ["conversation"])), [["ws-capture", "", "conversation"]]);
  assert.deepEqual((await found("loop variable iteration copy", ["conversation"]))[0], ["ws-attach", "", "conversation"]);
  const after = await page.evaluate(`(${DUMP})()`);
  assert.deepEqual([after.conversations, after.history], [v1.conversations, v1.history]);
});
