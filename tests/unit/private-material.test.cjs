// Material saved in a Local-only workspace stays local after it was used (README, Local only): a conversation that drew on it never
// goes to a cloud model, and neither do its copies in the library or in another workspace
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const LOCAL = { id: "local-1", kind: "local", name: "Local", base: "http://localhost:8000" };
const CLOUD = { id: "cloud-1", kind: "openai", name: "Cloud", base: "https://api.openai.com/v1" };
const answer = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
const PRIVATE = { id: "s1", ref: "S2", title: "Glaze", url: "", kind: "pdf", text: "The zarquon glaze fires at cone 6 with a 20 minute hold.", totalChars: 56, status: "loaded", prepared: true, private: true };

async function setUp() {
  const h = panel({ stored: { cfgVersion: 1, rememberHistory: true, followUps: "off", libraryTools: "off", connections: [LOCAL, CLOUD], selection: { connectionId: LOCAL.id, model: "local-model" },
    catalogs: { [LOCAL.id]: { at: Date.now(), models: [{ id: "local-model" }] }, [CLOUD.id]: { at: Date.now(), models: [{ id: "gpt-test" }] } } } });
  await h.run("init()");
  await h.run("setSecrets({ 'cloud-1': { apiKey: 'sk-cloud-0123456789' } })");
  h.run(`workspace = { id: "ws-1", multi: true, nextRef: 2, sources: [{ id: "s2", ref: "S1", title: "Public page", url: "https://example.test/", kind: "article", status: "loaded", text: "Public text about kilns. ".repeat(6) }, ${JSON.stringify(PRIVATE)}] }`);
  return h;
}

async function ask(h, question) {
  const before = h.calls.length;
  h.node("chatInput").value = question;
  const asked = h.run("sendFollowUp()");
  for (let i = 0; i < 400 && h.calls.length === before; i++) await tick();
  h.calls[before]?.resolve(answer("The zarquon glaze fires at cone 6 [S2]."));
  await asked;
  return h.calls.slice(before).map(c => c.url);
}

// what the library stores for the workspace as saved: true keeps its saved conversation and notes from cloud models (the index
// itself needs the vendor scripts of a real page, so it is not saved here)
async function libraryFlag(h) {
  h.run("libraryPersistSoon = () => {}");
  await h.run("libraryFlag(workspaceSnapshot())");
  return h.run('dbRun("libraryIndex", "readonly", store => store.get("ws:ws-1")).then(record => record.localOnly)');
}

test("removing a private source keeps the answers made from it, and the workspace's library copies, local", async () => {
  const h = await setUp();
  assert.deepEqual(await ask(h, "How do I fire the glaze?"), ["http://localhost:8000/v1/chat/completions"]);
  h.run('workspace.sources = workspace.sources.filter(s => s.id !== "s1"); renderWorkspace()'); // the source's Remove button
  assert.equal(await libraryFlag(h), true);
  await h.run(`selectModel("${CLOUD.id}", "gpt-test")`);
  assert.deepEqual(await ask(h, "And what about porcelain?"), []);
  assert.match(h.node("err").textContent, /Local-only workspace/);
});

test("Regenerate and Continue keep their turn local once the private source is gone", async () => {
  const h = await setUp();
  await ask(h, "How do I fire the glaze?");
  h.run("delete conversationTurns[0].private"); // as 1.3.0 saved it
  const regenerated = h.run("regenerateLast()");
  for (let i = 0; i < 400 && h.calls.length === 1; i++) await tick();
  h.calls[1].resolve(answer("At cone 6, held 20 minutes [S2]."));
  await regenerated;
  h.run('workspace.sources = workspace.sources.filter(s => s.id !== "s1")');
  await h.run(`selectModel("${CLOUD.id}", "gpt-test")`);
  assert.deepEqual(await ask(h, "And porcelain?"), []);
  assert.equal(await libraryFlag(h), true);
});

// What was made from a private source stays as private once the source is removed: a workspace that held such material keeps its
// questions local for good, by every route its material can take
const PUBLIC = { id: "s2", ref: "S1", title: "Public page", url: "https://example.test/", kind: "article", status: "loaded", text: "Public text about kilns. ".repeat(6) };
const sse = (text, fin = "stop") => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: fin }] })}\n\ndata: [DONE]\n\n`);
async function holding(sources, route) {
  const h = panel({ route, stored: { cfgVersion: 1, rememberHistory: true, followUps: "off", libraryTools: "off", connections: [LOCAL, CLOUD], selection: { connectionId: LOCAL.id, model: "local-model" },
    catalogs: { [LOCAL.id]: { at: Date.now(), models: [{ id: "local-model" }] }, [CLOUD.id]: { at: Date.now(), models: [{ id: "gpt-test" }] } } } });
  await h.run("init()");
  await h.run("setSecrets({ 'cloud-1': { apiKey: 'sk-cloud-0123456789' } })");
  h.run(`workspace = { id: "ws-1", multi: true, nextRef: ${sources.length}, sources: ${JSON.stringify(sources)} }; renderWorkspace()`);
  return h;
}
const waitCall = async (h, before) => { for (let i = 0; i < 600 && h.calls.length === before; i++) await tick(); return h.calls[before]; };
async function asked(h, question, reply = "The zarquon glaze fires at cone 6 [S2].", fin = "stop") {
  const before = h.calls.length;
  h.node("chatInput").value = question;
  const going = h.run("sendFollowUp()");
  (await waitCall(h, before))?.resolve(sse(reply, fin));
  await going;
  return h.calls.slice(before).map(c => c.url);
}
const removeSource = (h, id) => h.run(`workspace.sources = workspace.sources.filter(s => s.id !== "${id}"); if (!workspace.sources.length) { conversationTurns = []; } workspace.multi = true; renderWorkspace(); saveConversation()`); // the source's Remove button
const toCloud = h => h.run(`selectModel("${CLOUD.id}", "gpt-test")`);
// the refusal says why, now that no private source is in sight, and what to do
const REFUSED = /^This workspace held material saved in a Local-only workspace, so it goes only to local models, and Cloud is not on this machine or network\. Choose a local model, or start a new workspace\.$/;

test("Continue on a cut-off answer made from a private source stays local after the source is removed, and says why", async () => {
  const h = await holding([PUBLIC, PRIVATE]);
  await asked(h, "How do I fire the glaze?", "The zarquon glaze fires at cone 6 and then", "length");
  await removeSource(h, "s1");
  await toCloud(h);
  const before = h.calls.length, going = h.run("continueAnswer(turnBox.get(conversationTurns[0]).a)"), call = await waitCall(h, before);
  call?.resolve(sse(" held 20 minutes."));
  await going;
  assert.equal(call?.url, undefined, "nothing was sent");
  assert.match(h.node("err").textContent, REFUSED);
});

test("an answer pinned to notes, and a Studio result, made from a private source stay local once the source is gone", async () => {
  const h = await holding([PRIVATE]);
  await asked(h, "How do I fire the glaze?");
  await h.run('notePin({ kind: "answer", title: "How do I fire the glaze?", md: "Q: How do I fire the glaze? " + conversationTurns[0].answer })');
  await removeSource(h, "s1");
  h.node("notesInclude").checked = true; await h.node("notesInclude").listeners.change();
  await toCloud(h);
  assert.deepEqual(await asked(h, "What do my notes say?"), []);
  assert.match(h.node("err").textContent, REFUSED);
  const studio = await holding([PRIVATE]);
  const before = studio.calls.length;
  studio.node("studioForm").listeners.submit({ preventDefault() {} });
  (await waitCall(studio, before)).resolve(sse(JSON.stringify({ cards: [{ front: "Glaze cone?", back: "Cone 6.", source: "S2" }] })));
  for (let i = 0; i < 400 && studio.run("aborter"); i++) await tick();
  assert.equal(studio.run("workspace.studio.outputs.length"), 1, "the flashcards were made");
  await removeSource(studio, "s1");
  studio.ctx.PUBLIC = PUBLIC;
  studio.run("workspace.sources.push(PUBLIC)");
  await toCloud(studio);
  assert.deepEqual(await asked(studio, "Anything else?"), []);
});

test("a kept audio overview made from a private source is not spoken by a hosted speech server once the source is gone", async () => {
  const spoken = [];
  const h = await holding([PUBLIC, PRIVATE], (url, options) => { if (/audio\/speech/.test(url)) { spoken.push(JSON.parse(options.body).input); return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "audio/mpeg" } }); } });
  const before = h.calls.length;
  h.node("btnOverviewMake").listeners.click();
  (await waitCall(h, before)).resolve(sse(JSON.stringify({ title: "Glazes", turns: [{ host: "A", chapter: "Firing", text: "The zarquon glaze fires at cone 6 [S2]." }] })));
  for (let i = 0; i < 400 && h.run("aborter"); i++) await tick();
  await h.node("btnOverviewSave").listeners.click();
  await removeSource(h, "s1");
  h.run('cfg.speech = { ...cfg.speech, engine: "server", base: "https://api.openai.com/v1", model: "tts-1", voices: ["alloy", "echo"] }');
  assert.throws(() => h.run("voiceTarget()"), /api\.openai\.com is not on this machine or network/);
  h.ctx.Audio = class { constructor() { setImmediate(() => this.onended?.()); } play() { return Promise.resolve(); } pause() {} };
  try { h.run("voicePlay(overviewUnits(overview), { from: 0, clips: overviewClips }).done.catch(() => {})"); } catch { /* refused before anything is sent */ }
  for (let i = 0; i < 100; i++) await tick();
  assert.deepEqual(spoken, []);
});

test("a workspace that held private material keeps its notes private in the library after the private answer is deleted", async () => {
  const h = await holding([PUBLIC, PRIVATE]);
  await asked(h, "How do I fire the glaze?");
  await removeSource(h, "s1");
  h.run("deleteTurn(conversationTurns[0])");
  assert.equal(await libraryFlag(h), true);
  assert.equal(h.run('libraryPrivate({ workspaceId: "ws-1" })'), true);
});

test("the workspace keeps that for good: saved, restored from History, exported and imported; a new workspace starts without it", async () => {
  const h = await holding([PUBLIC, PRIVATE]);
  await asked(h, "How do I fire the glaze?");
  await removeSource(h, "s1");
  assert.equal((await h.run('storeHistory("get", "ws-1")')).heldPrivate, true, "saved");
  h.run("newWorkspace()");
  assert.equal(h.run("!!workspace.heldPrivate"), false, "a new workspace starts without it");
  await h.run('restoreConversation("ws-1")');
  assert.equal(h.run("workspace.heldPrivate"), true, "restored");
  const file = JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: await h.run("portableValue(workspaceSnapshot())") });
  h.run("newWorkspace()");
  await h.run(`importWorkspace(${JSON.stringify(file)})`);
  assert.equal(h.run("workspace.heldPrivate"), true, "imported");
  await toCloud(h);
  assert.deepEqual(await asked(h, "And porcelain?"), []);
});

test("a workspace saved by 1.3.0 with a private source has its answers marked when restored, and stays local once the source goes", async () => {
  const h = await holding([PUBLIC]);
  await h.run(`storeHistory("put", { id: "old", title: "Glaze", updated: 1, sources: [${JSON.stringify(PUBLIC)}, ${JSON.stringify(PRIVATE)}], turns: [{ question: "How do I fire the glaze?", answer: "At cone 6 [S2]." }], messages: [], copyLog: [] })`);
  await h.run('restoreConversation("old")');
  assert.deepEqual([h.run("conversationTurns[0].private"), h.run("workspace.heldPrivate")], [true, true]);
  await removeSource(h, "s1");
  await toCloud(h);
  assert.deepEqual(await asked(h, "And porcelain?"), []);
});
