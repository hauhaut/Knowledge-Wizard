// Two open views of one extension (the side panel and an expanded tab or window): one storage.local, one IndexedDB
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const LOCAL = { id: "local-1759a619", kind: "local", name: "localhost:8000", base: "http://localhost:8000" };
const HOSTED = { id: "openai-4064c3ed", kind: "openai", name: "Example", base: "https://api.example.com/v1" };
const KEY = JSON.stringify([HOSTED.id, "m"]);
// a vLLM server on localhost:8000 and a hosted API, each listing its models
const servers = url => {
  const u = new URL(url);
  if (u.pathname === "/v1/models" && u.port === "8000") return Response.json({ data: [{ id: "local-model", max_model_len: 262144 }] });
  if (u.pathname === "/v1/models" && u.host === "api.example.com") return Response.json({ data: [{ id: "m" }, { id: "m2" }] });
  return new Response("", { status: 404 });
};
const setUp = { cfgVersion: 1, followUps: "off", connections: [HOSTED], selection: { connectionId: HOSTED.id, model: "m" }, catalogs: { [HOSTED.id]: { at: Date.now(), models: [{ id: "m" }, { id: "m2" }] } } };

// Two views, with chrome.storage.onChanged delivered as the browser delivers it: to every view of the extension, the writer included
async function twoViews(stored = setUp, read = value => value) {
  const a = panel({ stored, route: servers }), b = panel({ stored: {}, extension: a.extension, route: servers });
  const local = b.chrome.storage.local = a.chrome.storage.local, { set, remove } = local;
  const { get } = local, notify = changes => { for (const h of [a, b]) for (const fn of h.events.storage || []) fn(read(structuredClone(changes)), "local"); };
  local.get = async keys => read(await get(keys));
  local.set = async patch => { await set(patch); notify(Object.fromEntries(Object.entries(patch).map(([key, newValue]) => [key, { newValue }]))); };
  local.remove = async keys => { await remove(keys); notify(Object.fromEntries([keys].flat().map(key => [key, {}]))); };
  await a.run("init()"); await b.run("init()");
  return { a, b, settle: async () => { for (let i = 0; i < 20; i++) await tick(); } };
}

test("a model's settings saved in one view survive a model picked in the other", async () => {
  const { a, b, settle } = await twoViews();
  await a.run("saveProfile(cfg.selection, { level: 'low', contextTokens: 100000 })");
  a.node("maxChars").value = "200000"; await a.node("maxChars").listeners.change();
  await settle();
  await b.run(`selectModel("${HOSTED.id}", "m2")`);
  await settle();
  const saved = a.store.modelProfiles[KEY];
  assert.deepEqual([saved.level, saved.contextTokens, saved.maxChars], ["low", 100000, 200000]);
  await b.run(`selectModel("${HOSTED.id}", "m")`); // and the view that picked it again uses them
  assert.deepEqual([b.run("cfg.maxChars"), b.node("maxChars").value, a.store.selectedMaxChars], [200000, 200000, 200000]);
});

test("a connection added in one view survives Find models and Check connection in the other, and the panel opens again", async () => {
  const { a, b, settle } = await twoViews({ cfgVersion: 1, followUps: "off" });
  b.node("hosts").value = "localhost:8000"; await b.node("btnScan").click(); // B finds the local server
  await settle();
  a.node("hostedKind").value = "custom"; a.node("hostedBase").value = HOSTED.base; a.node("hostedKey").value = "sk-example-000000";
  await a.node("btnAddHosted").click();
  await a.run(`selectModel("${HOSTED.id}", "m")`);
  await settle();
  await b.node("btnScan").click(); // Find models in the view opened before
  await b.run(`refreshModels(connectionOf("${LOCAL.id}"))`); // Check connection there
  await settle();
  assert.deepEqual(a.store.connections.map(c => c.id).sort(), [LOCAL.id, HOSTED.id]);
  assert.deepEqual([a.store.selection, b.run("cfg.model"), b.node("modelName").textContent], [{ connectionId: HOSTED.id, model: "m" }, "m", "m"]);
  const reopened = panel({ stored: structuredClone(a.store), extension: a.extension });
  await reopened.run("init()");
  assert.equal(reopened.run("cfg.model"), "m");
});

test("the first-open offer of a server on this machine gives up when another view set up a model meanwhile", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const a = panel({ stored: { cfgVersion: 1, followUps: "off" }, route: servers });
  await a.run("init()");
  const b = panel({ stored: {}, extension: a.extension, route: url => gate.then(() => servers(url)) });
  b.chrome.storage.local = a.chrome.storage.local; // no change events: the offer must not count on them
  await b.run("init()"); // its look for servers on this machine waits at the gate
  a.node("hostedKind").value = "custom"; a.node("hostedBase").value = HOSTED.base; a.node("hostedKey").value = "sk-example-000000";
  await a.node("btnAddHosted").click();
  await a.run(`selectModel("${HOSTED.id}", "m")`);
  release();
  for (let i = 0; i < 50; i++) await tick();
  assert.equal(b.node("firstFound").children.some(child => child?.listeners?.click), false);
  assert.deepEqual([a.store.connections.map(c => c.id), a.store.selection], [[HOSTED.id], { connectionId: HOSTED.id, model: "m" }]);
});

// What a stale view's write could leave behind in 1.3.0: a selection or a fallback that names a connection storage no longer holds.
// The panel still starts: Send, Summarize, the gear and History work, and the model chip offers what is left.
for (const [what, stored] of [
  ["the selection", { selection: { connectionId: "openai-4064c3ed", model: "gpt" } }],
  ["a fallback", { selection: { connectionId: LOCAL.id, model: "m" }, fallbacks: [{ connectionId: "openai-4064c3ed", model: "gpt" }] }],
]) test(`the panel starts when ${what} names a connection that is gone`, async () => {
  const h = panel({ stored: { cfgVersion: 1, followUps: "off", connections: [LOCAL], catalogs: { [LOCAL.id]: { at: 0, models: [{ id: "m" }] } }, ...stored } });
  await h.run("init()");
  for (const id of ["btnSend", "btnGo", "gear", "btnHistory"]) assert.equal(typeof h.node(id).listeners.click, "function", id);
});

// README, Fallback models and Settings: what one view saves is what the other uses. Two saves of one setting at the same moment, one in
// each view, are both kept: a fallback added here and one added there, a window learned here while the model list is refreshed there.
test("two views that save one setting at the same moment both keep their change", async () => {
  const { a, b, settle } = await twoViews();
  await Promise.all([a.run(`saveCfg({ fallbacks: [...cfg.fallbacks, { connectionId: "${HOSTED.id}", model: "m2" }] })`), b.run(`saveCfg({ fallbacks: [...cfg.fallbacks, { connectionId: "${HOSTED.id}", model: "m" }] })`)]);
  await Promise.all([a.run(`learnWindow({ connectionId: "${HOSTED.id}", model: "m2" }, 8192)`), b.run(`saveCfg({ catalogs: { ...cfg.catalogs, ["${HOSTED.id}"]: { ...cfg.catalogs["${HOSTED.id}"], models: [{ id: "m" }, { id: "m2" }, { id: "m3" }] } } })`)]);
  await settle();
  assert.deepEqual(a.store.fallbacks.map(f => f.model).sort(), ["m", "m2"]);
  assert.deepEqual([a.store.catalogs[HOSTED.id].seen, a.store.catalogs[HOSTED.id].models.map(m => m.id)], [{ m2: 8192 }, ["m", "m2", "m3"]]);
  assert.deepEqual([a.run("cfg.fallbacks.length"), b.run("cfg.fallbacks.length"), b.run(`cfg.catalogs["${HOSTED.id}"].seen`)], [2, 2, { m2: 8192 }]);
});

// Chrome hands a stored object back with its keys in alphabetical order, whatever order they were written in: a connection saved as
// { id, kind, name, base } is read, and heard in the change event, as { base, id, kind, name }. A view must still know its own save by
// it. One view removes a connection while the other adds one: the removed one stays removed and the added one is kept.
test("a connection removed in one view and one added in the other at the same moment are both kept, in a browser that sorts stored keys", async () => {
  const sorted = value => Array.isArray(value) ? value.map(sorted) : value && typeof value === "object" ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value;
  const { a, b, settle } = await twoViews({ ...setUp, connections: [HOSTED, LOCAL] }, sorted);
  const added = { id: "local-0c1d2e3f", kind: "local", name: "127.0.0.1:9", base: "http://127.0.0.1:9" };
  await Promise.all([a.run(`saveCfg({ connections: cfg.connections.filter(c => c.id !== "${LOCAL.id}") })`), b.run(`saveCfg({ connections: [...cfg.connections, ${JSON.stringify(added)}] })`)]);
  await settle();
  assert.deepEqual(a.store.connections.map(c => c.id).sort(), [HOSTED.id, added.id].sort());
  assert.deepEqual([a.run("cfg.connections.length"), b.run("cfg.connections.length")], [2, 2]);
});

// and what one view does twice in a row is not taken for another view's save: a fallback added and removed again at once stays removed
test("a fallback added and removed again at once in one view stays removed while the other view saves its own", async () => {
  const { a, b, settle } = await twoViews();
  await Promise.all([a.run(`saveCfg({ fallbacks: [{ connectionId: "${HOSTED.id}", model: "m2" }] }); saveCfg({ fallbacks: [] })`), b.run(`saveCfg({ fallbacks: [{ connectionId: "${HOSTED.id}", model: "m" }] })`)]);
  await settle();
  assert.deepEqual(a.store.fallbacks.map(f => f.model), ["m"]);
});

// A question asked in one view goes on with the model it was asked of, whatever the other view picks meanwhile: its retry after the
// server said it was too long, and the window that refusal named, belong to that model
test("a question keeps its model when another view picks another while it runs", async () => {
  const { a, b, settle } = await twoViews();
  b.run('workspace = { id: "w", multi: true, nextRef: 1, sources: [{ id: "s", ref: "S1", title: "Doc", url: "", kind: "article", status: "loaded", text: "Kiln text. ".repeat(50) }] }');
  b.node("chatInput").value = "What does it say?";
  const asked = b.run("sendFollowUp()");
  for (let i = 0; i < 400 && !b.calls.length; i++) await tick();
  await a.run(`selectModel("${HOSTED.id}", "m2")`);
  await settle();
  b.calls[0].resolve(new Response(JSON.stringify({ error: { type: "exceed_context_size_error", n_ctx: 8192, n_prompt_tokens: 9000 } }), { status: 400 }));
  for (let i = 0; i < 400 && b.calls.length < 2; i++) await tick();
  b.calls[1]?.resolve(new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "It says kilns." }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`));
  await asked;
  assert.deepEqual([b.calls[0].body.model, b.calls[1]?.body.model], ["m", "m"]);
  assert.deepEqual(a.store.catalogs[HOSTED.id].seen, { m: 8192 });
});

// Settings in one view while the other changes something: a key typed into a connection card and not saved yet stays where it was,
// the offer of a server found on this machine goes once the other view has set a model up, and the other view's audio, speech, search,
// library tool and embedding settings are shown here, with the line that says where audio and speech go
// the mocked DOM keeps the children a rebuild replaced, so the newest is the last one
const all = (el, match) => [...(match(el) ? [el] : []), ...(el?.children || []).flatMap(child => all(child, match))];

test("another view's change leaves a key half typed into a connection card where it was", async () => {
  const { a, b, settle } = await twoViews();
  a.run("renderServers()");
  const typed = all(a.node("servers"), el => el.type === "password").at(-1);
  typed.value = "sk-half-typed"; typed.listeners.input?.();
  await b.run(`saveCfg({ fallbacks: [{ connectionId: "${HOSTED.id}", model: "m2" }] })`);
  await settle();
  const now = all(a.node("servers"), el => el.type === "password").at(-1);
  assert.notEqual(now, typed, "the cards were drawn again");
  assert.equal(now.value, "sk-half-typed");
});

test("the offer of a server found on this machine goes when another view sets a model up after it was shown", async () => {
  const { a, b, settle } = await twoViews({ cfgVersion: 1, followUps: "off" });
  await settle();
  assert.equal(a.node("firstFound").hidden, false, "offered");
  b.node("hostedKind").value = "custom"; b.node("hostedBase").value = HOSTED.base; b.node("hostedKey").value = "sk-example-000000";
  await b.node("btnAddHosted").click();
  await b.run(`selectModel("${HOSTED.id}", "m")`);
  await settle();
  assert.equal(a.node("firstFound").hidden, true);
});

test("the audio, speech, search, library tool and embedding settings another view saves are shown here", async () => {
  const { a, b, settle } = await twoViews();
  a.node("audioKey").value = "typed-audio-key";
  await b.run('saveCfg({ audio: { preset: "", base: "https://api.groq.com/openai/v1", model: "whisper-large-v3", language: "" }, speech: { ...cfg.speech, engine: "server", base: "https://api.openai.com/v1", model: "tts-1", voices: ["alloy", ""] } })');
  await b.run('saveCfg({ search: { backend: "searxng", searxng: "http://localhost:8888" }, libraryTools: "local", libraryToolChars: 50000, embeddingModel: "nomic-embed" })');
  await settle();
  assert.deepEqual([a.node("audioBase").value, a.node("audioPrivacy").textContent, a.node("audioKey").value], ["https://api.groq.com/openai/v1", "Audio goes over the internet to api.groq.com. A local-only workspace refuses to send it.", "typed-audio-key"]);
  assert.deepEqual([a.node("speechBase").value, a.node("speechPrivacy").textContent], ["https://api.openai.com/v1", "Speech is made by api.openai.com (over the internet)."]);
  assert.deepEqual([a.node("searxngBase").value, a.node("libraryTools").value, a.node("libraryToolChars").value, a.node("embedModel").value], ["http://localhost:8888", "local", 50000, "nomic-embed"]);
});

// Settings → Library offers the servers on this machine or network for embeddings: one that another view adds is offered here at once
test("a local server another view adds is offered for embeddings in the Settings that are open here", async () => {
  const { a, b, settle } = await twoViews();
  a.node("viewSettings").hidden = false; a.run("renderEmbeddings()");
  assert.deepEqual(a.node("embedConnection").children.map(option => option.value), [], "the hosted connection is not offered");
  await b.run(`saveCfg({ connections: [...cfg.connections, ${JSON.stringify(LOCAL)}] })`);
  await settle();
  assert.deepEqual(a.node("embedConnection").children.map(option => [option.textContent, option.value]), [[LOCAL.name, LOCAL.id]]);
  assert.equal(a.node("embedStatus").textContent, "");
});

test("an audio overview and a Studio result asked again keep the model they were first asked of", async () => {
  const { a, b, settle } = await twoViews();
  b.run('workspace = { id: "w", multi: true, nextRef: 1, sources: [{ id: "s", ref: "S1", title: "Doc", url: "", kind: "article", status: "loaded", text: "Kiln text. ".repeat(50) }] }');
  const refused = () => new Response(JSON.stringify({ error: { message: "response_format is not supported" } }), { status: 400 });
  const answer = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  const twice = async (start, other, reply) => {
    const before = b.calls.length;
    start();
    for (let i = 0; i < 400 && b.calls.length === before; i++) await tick();
    await a.run(`selectModel("${HOSTED.id}", "${other}")`); // picked in the other view while the first attempt runs
    await settle();
    b.calls[before].resolve(refused());
    for (let i = 0; i < 400 && b.calls.length === before + 1; i++) await tick();
    b.calls[before + 1]?.resolve(answer(reply));
    for (let i = 0; i < 400 && b.run("aborter"); i++) await tick(); // the request is over
    return [b.calls[before].body.model, b.calls[before + 1]?.body.model];
  };
  assert.deepEqual(await twice(() => b.node("btnOverviewMake").listeners.click(), "m2", JSON.stringify({ title: "Kilns", turns: [{ host: "A", chapter: "", text: "Kilns [S1]." }] })), ["m", "m"]);
  assert.deepEqual(await twice(() => b.node("studioForm").listeners.submit({ preventDefault() {} }), "m", JSON.stringify({ cards: [{ front: "Kiln?", back: "Hot.", source: "S1" }] })), ["m2", "m2"]);
});
