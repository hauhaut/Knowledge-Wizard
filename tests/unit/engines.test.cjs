// What each local engine tells us about its models, plus the saved choices the quick switch uses.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const lmstudio = require("../fixtures/lmstudio-models.json");   // GET /api/v0/models
const props = require("../fixtures/llamacpp-props.json");        // llama-server GET /props

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const routes = table => (url, options) => { const handler = table[new URL(url).pathname]; return handler ? (typeof handler === "function" ? handler(url, options) : Response.json(handler)) : new Response("", { status: 404 }); };
const sse = text => new Response(text + "data: [DONE]\n\n");
const BASE = "http://localhost:1234";

test("LM Studio: the REST list gives loaded context, image support and which models are loaded; embedding models are dropped", async () => {
  const h = panel({ route: routes({ "/v1/models": { data: lmstudio.data.map(m => ({ id: m.id, object: "model", owned_by: "organization_owner" })) }, "/api/v0/models": lmstudio }) });
  await h.run("loadCfg()");
  const found = plain(await h.run(`discover(${JSON.stringify(BASE)}, "")`));
  assert.equal(found.engine, "lmstudio");
  assert.deepEqual(found.models.map(m => [m.id, m.ctx, m.vision, m.loaded]), [
    ["tarn2.4-30b-a3b-vision", 262144, true, true],       // loaded first; vlm means image input; loaded_context_length is what is in use
    ["lark-3-12b-it-qat@q4_1", 262144, false, false],     // type llm
    ["lark-3-12b-it-qat@q5_k_m", 262144, true, false],
    ["ranger-2-llama-3.1-8b", 131072, false, false],
  ]);
});

test("llama.cpp: /props gives the running context and image support of the one model it serves", async () => {
  const h = panel({ route: routes({ "/v1/models": { data: [{ id: "tarn2.4-30b-a3b-vision", object: "model" }] }, "/props": props }) });
  await h.run("loadCfg()");
  const found = plain(await h.run(`discover("http://localhost:8080", "")`));
  assert.deepEqual([found.engine, found.models], ["llamacpp", [{ id: "tarn2.4-30b-a3b-vision", owner: "", ctx: 262144, vision: true }]]);
});

test("vLLM: /v1/models carries max_model_len", async () => {
  const h = panel({ route: routes({ "/v1/models": { data: [{ id: "glm", owned_by: "vllm", max_model_len: 131072 }] }, "/version": { version: "0.11.0" } }) });
  await h.run("loadCfg()");
  const found = plain(await h.run(`discover("http://localhost:8000", "")`));
  assert.deepEqual([found.engine, found.models[0].ctx], ["vllm", 131072]);
});

test("a discovered LM Studio model reports its context and vision through modelInfo, and Find models stores the engine", async () => {
  const h = panel({ route: routes({ "/v1/models": { data: lmstudio.data.map(m => ({ id: m.id })) }, "/api/v0/models": lmstudio }) });
  await h.run("loadCfg()");
  h.node("hosts").value = "localhost:1234";
  await h.run("scan()");
  const conn = plain(h.run('cfg.connections.find(c => c.base === "http://localhost:1234")'));
  assert.equal(conn.engine, "lmstudio");
  assert.deepEqual(plain(h.run(`modelInfo({ connectionId: ${JSON.stringify(conn.id)}, model: "tarn2.4-30b-a3b-vision" })`)), { contextTokens: 262144, vision: true, thinking: null, local: true, free: false });
});

// Find models with a key typed and a host without a port asks six ports (connections.js COMMON_PORTS). The key goes only to a server that
// turned a request away without it (401 or 403), as one that wants a key does: on 8000 every request, on 30000 all but the model list,
// which llama-server keeps open (its public endpoints: /health, /models, /v1/models). What else answers on those ports, a model server
// that wants no key or a web app, never sees it, and only the servers that asked keep it. A scan where none asked says so.
test("Find models sends a typed key only to a server that turned a request away without it", async () => {
  const KEY = "typed-secret-key", asked = [];
  const h = panel({ route: (url, { headers = {} }) => {
    const { origin, pathname } = new URL(url), keyed = headers.Authorization === "Bearer " + KEY;
    asked.push([origin + pathname, headers.Authorization || ""]);
    if (origin === "http://gpu.test:8000") return keyed ? Response.json(pathname === "/v1/models" ? { data: [{ id: "locked" }] } : {}) : new Response("", { status: 401 });
    if (origin === "http://gpu.test:30000") return pathname === "/v1/models" ? Response.json({ data: [{ id: "llama" }] }) : keyed ? (pathname === "/props" ? Response.json(props) : new Response("", { status: 404 })) : new Response("", { status: 401 });
    if (origin === "http://gpu.test:8080" || origin === "http://open.test:8080") return pathname === "/v1/models" ? Response.json({ data: [{ id: "open" }] }) : new Response("", { status: 404 });
    if (origin === "http://gpu.test:5000") return new Response("a web app", { status: 404 });
    throw new TypeError("Failed to fetch"); // nothing listens on 1234 or 11434
  } });
  await h.run("loadCfg()");
  h.node("hosts").value = "gpu.test"; h.node("apiKey").value = KEY;
  await h.run("scan()");
  assert.deepEqual([...new Set(asked.filter(([, auth]) => auth).map(([url]) => new URL(url).origin))].sort(), ["http://gpu.test:30000", "http://gpu.test:8000"]);
  assert.deepEqual(asked.filter(([url, auth]) => !auth && url.endsWith("/v1/models")).map(([url]) => url), [8000, 30000, 1234, 11434, 8080, 5000].map(port => `http://gpu.test:${port}/v1/models`));
  const saved = async () => { const secrets = plain(await h.secrets()); return plain(h.run("cfg.connections.filter(c => c.base.includes('.test'))")).map(c => [c.base, c.engine, secrets[c.id]?.apiKey ?? null]); };
  assert.deepEqual(await saved(), [["http://gpu.test:8000", "", KEY], ["http://gpu.test:30000", "llamacpp", KEY], ["http://gpu.test:8080", "", null]]);
  assert.equal(h.node("scanStatus").textContent, "found 3 server(s), 3 model(s)");
  asked.length = 0;
  h.node("hosts").value = "open.test:8080"; h.node("apiKey").value = KEY;
  await h.run("scan()");
  assert.deepEqual([asked.filter(([, auth]) => auth), (await saved()).at(-1), h.node("scanStatus").textContent], [[], ["http://open.test:8080", "", null], "found 1 server(s), 1 model(s); no server asked for a key, so it was not saved"]);
});

// ---- Ollama: POST /api/show (docs.ollama.com api: model_info, capabilities; thinking guide: thinking.values and default)
const OLLAMA_SHOW = thinking => ({ model_info: { "general.architecture": "llama", "llama.context_length": 8192 }, capabilities: ["completion", "vision"], thinking });
async function ollama(thinking) {
  const h = panel({ route: routes({ "/api/version": { version: "0.12.0" }, "/api/show": OLLAMA_SHOW(thinking) }), stored: { endpoint: "http://localhost:11434", model: "gpt-oss" } });
  await h.run("loadCfg()");
  await h.run('saveCfg({ catalogs: { [cfg.connections[0].id]: { at: 1, models: [{ id: "gpt-oss", owner: "", ctx: null }] } } })');
  await h.run("selectModel(cfg.connections[0].id, \"gpt-oss\")");
  await h.run("ensureLevels(cfg.selection)");
  return h;
}
test("Ollama named levels come from /api/show, with its context and image support", async () => {
  const h = await ollama({ values: ["low", "medium", "high"], default: "medium" });
  assert.deepEqual(plain(h.run("levelInfo(cfg.selection)")), { levels: ["low", "medium", "high"], off: false, def: "medium" });
  assert.deepEqual(plain(h.run("modelInfo(cfg.selection)")), { contextTokens: 8192, vision: true, thinking: "toggle", local: true, free: false });
  const sent = h.run('(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal, { level: "low" })); })()');
  await tick(); h.calls[0].resolve(sse(""));
  await sent;
  assert.deepEqual([h.calls[0].body.reasoning_effort, h.calls[0].body.chat_template_kwargs], ["low", undefined], "Ollama's OpenAI endpoint reads reasoning_effort");
});
test("Ollama on/off models offer On and Off, and no thinking is offered when the model has none", async () => {
  const toggle = await ollama({ values: [true, false], default: true });
  assert.deepEqual(plain(toggle.run("levelInfo(cfg.selection)")), { levels: ["on"], off: true, def: "on" });
  const none = await ollama({ values: [false] });
  assert.deepEqual(plain(none.run("levelInfo(cfg.selection)")), { levels: [], off: false, def: null });
});

// ---- saved choices behind the quick switch
test("selecting a model puts it first in the recent list without duplicates, keeping eight", async () => {
  const h = panel();
  await h.run("loadCfg()");
  await h.run(`(async () => { for (let i = 0; i < 10; i++) await selectModel(cfg.connections[0].id, "m" + i); await selectModel(cfg.connections[0].id, "m5"); })()`);
  assert.deepEqual(plain(h.run("cfg.recents.map(r => r.model)")), ["m5", "m9", "m8", "m7", "m6", "m4", "m3", "m2"]);
});
test("favorites toggle on and off", async () => {
  const h = panel();
  await h.run("loadCfg()");
  await h.run('toggleFavorite({ connectionId: cfg.connections[0].id, model: "a" })');
  await h.run('toggleFavorite({ connectionId: cfg.connections[0].id, model: "b" })');
  await h.run('toggleFavorite({ connectionId: cfg.connections[0].id, model: "a" })');
  assert.deepEqual(plain(h.run("cfg.favorites.map(f => f.model)")), ["b"]);
});

// ---- image limits: an adapter or connection kind declares what it accepts and the request is refused before it is sent
test("a connection kind with an image limit refuses an over-long request before sending it", async () => {
  const h = panel();
  await h.run("loadCfg()");
  h.run('IMAGE_LIMITS.local = { maxImages: 2, maxBytes: 100 }');
  const image = (n = 10) => ({ type: "image_url", image_url: { url: "data:image/png;base64," + "A".repeat(n) } });
  const send = images => h.run(`(async () => { try { for await (const d of chatStream({ messages: [{ role: "user", content: ${JSON.stringify(images)} }] }, new AbortController().signal)); return "sent"; } catch (e) { return e.message; } })()`);
  assert.match(await send([image(), image(), image()]), /accepts up to 2 images per request.*3/);
  assert.match(await send([image(200)]), /image is larger than 100 bytes/);
  assert.equal(h.calls.length, 0, "nothing was sent");
  const ok = send([image(), image()]);
  await tick(); h.calls[0].resolve(sse(""));
  assert.equal(await ok, "sent");
});
