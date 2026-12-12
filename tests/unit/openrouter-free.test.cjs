// OpenRouter free models: a busy free model hands the request to another free one inside the same call.
// Docs (OpenRouter "Model Fallbacks"): a `models` array is tried in order and any error, rate limits included, moves to the next.
// Docs (OpenRouter "Free Models Router"): openrouter/free picks a free model that supports the request (image input included);
// listing only free models keeps the request free, a paid entry would be billed.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const catalog = require("../fixtures/openrouter-models.json");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const OPENROUTER = "https://openrouter.ai/api/v1";
const sse = (...chunks) => new Response(chunks.map(c => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n");
const SEDGE = "velm/sedge-4-31b-it:free"; // fixture: image + text input
const WREN = "marlowe/wren-3-1.7b:free"; // fixture: text input only
const LARKSPUR = "orrin-labs/larkspur-1:free"; // fixture: text + image input
const IMAGE = { type: "image_url", image_url: { url: "data:image/png;base64,iVBORw0KGgo=" } };

async function withOpenRouter() {
  const h = panel({ route: url => url === OPENROUTER + "/models" ? Response.json(catalog) : new Response("", { status: 404 }) });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("openrouter", ${JSON.stringify(OPENROUTER)}, { name: "OpenRouter" }); await saveCfg({ connections: [...cfg.connections, conn] }); await saveSecret(conn.id, "or-key"); await refreshModels(conn); globalThis.conn = conn; })()`);
  return h;
}

// sends one request and returns its body; `answer` is what the server streams back
async function send(h, model, { content = "Q", opts = {}, answer = [{ choices: [{ delta: { content: "A" } }] }] } = {}) {
  const out = h.run(`(async () => { const out = []; for await (const d of chatStream({ messages: [{ role: "user", content: ${JSON.stringify(content)} }], max_tokens: 50 }, new AbortController().signal, { target: { connectionId: conn.id, model: ${JSON.stringify(model)} }, ...${JSON.stringify(opts)} })) out.push(d); return out; })()`);
  while (!h.calls.length) await tick();
  const call = h.calls.at(-1);
  call.resolve(sse(...answer));
  return { body: call.body, out: plain(await out) };
}

test("a free model goes out with a saved free alternative and the free router behind it", async () => {
  const h = await withOpenRouter();
  await h.run(`saveCfg({ fallbacks: [{ connectionId: conn.id, model: ${JSON.stringify(WREN)} }] })`);
  const { body } = await send(h, SEDGE);
  assert.deepEqual(body.models, [SEDGE, WREN, "openrouter/free"]);
  assert.equal(body.model, SEDGE);
});

test("favorites, then recents supply the alternative when no fallback is saved", async () => {
  const h = await withOpenRouter();
  await h.run(`saveCfg({ favorites: [{ connectionId: conn.id, model: ${JSON.stringify(LARKSPUR)} }], recents: [{ connectionId: conn.id, model: ${JSON.stringify(WREN)} }] })`);
  assert.deepEqual((await send(h, SEDGE)).body.models, [SEDGE, LARKSPUR, "openrouter/free"]);
  await h.run("saveCfg({ favorites: [] })");
  assert.deepEqual((await send(h, SEDGE)).body.models, [SEDGE, WREN, "openrouter/free"]);
});

test("a paid model is never sent with a free list", async () => {
  const h = await withOpenRouter();
  await h.run(`saveCfg({ fallbacks: [{ connectionId: conn.id, model: ${JSON.stringify(WREN)} }] })`);
  assert.equal((await send(h, "quillfire/ostler-5.5")).body.models, undefined);
});

test("a paid model is never offered as the alternative", async () => {
  const h = await withOpenRouter();
  await h.run(`saveCfg({ fallbacks: [{ connectionId: conn.id, model: "quillfire/ostler-5.5" }] })`);
  assert.deepEqual((await send(h, SEDGE)).body.models, [SEDGE, "openrouter/free"]);
});

test("a request with an image only gets an alternative that reads images", async () => {
  const h = await withOpenRouter();
  await h.run(`saveCfg({ fallbacks: [{ connectionId: conn.id, model: ${JSON.stringify(WREN)} }, { connectionId: conn.id, model: ${JSON.stringify(LARKSPUR)} }] })`);
  const { body } = await send(h, SEDGE, { content: [{ type: "text", text: "What is in the picture?" }, IMAGE] });
  assert.deepEqual(body.models, [SEDGE, LARKSPUR, "openrouter/free"]);
});

test("no free list when the connection's setting is off, the caller forbids fallbacks, or the target is the free router", async () => {
  const h = await withOpenRouter();
  await h.run(`saveCfg({ fallbacks: [{ connectionId: conn.id, model: ${JSON.stringify(WREN)} }] })`);
  assert.equal((await send(h, SEDGE, { opts: { noFallback: true } })).body.models, undefined, "noFallback");
  assert.equal((await send(h, "openrouter/free")).body.models, undefined, "the router already picks among free models");
  await h.run("saveCfg({ connections: cfg.connections.map(c => c.id === conn.id ? { ...c, freePool: false } : c) })");
  assert.equal((await send(h, SEDGE)).body.models, undefined, "setting off");
});

test("the answer names the free model that actually answered", async () => {
  const h = await withOpenRouter();
  const served = "tarn/brindle-3.5-lightning:free";
  const { out } = await send(h, SEDGE, { answer: [{ model: served, choices: [{ delta: { content: "A" } }] }] });
  assert.equal(out[0].via.model, served);
  assert.deepEqual(out[0].via.fallback, { from: { connectionId: h.run("conn.id"), model: SEDGE }, reason: "busy" });
  assert.equal(h.run(`viaLabel(${JSON.stringify(out[0].via)})`), `${served} · OpenRouter · cloud · fallback: ${SEDGE} failed (busy)`);
});

test("a failed attempt's status from OpenRouter metadata becomes the reason", async () => {
  const h = await withOpenRouter();
  const metadata = { attempts: [{ provider: "Velm Cloud", status: 429 }, { provider: "Tarnworks", status: 200 }] };
  const { out } = await send(h, SEDGE, { answer: [{ model: WREN, openrouter_metadata: metadata, choices: [{ delta: { content: "A" } }] }] });
  assert.equal(out[0].via.model, WREN);
  assert.equal(out[0].via.fallback.reason, "429");
});

test("the model's own id, its id without :free or its canonical slug is not a fallback", async () => {
  const h = await withOpenRouter();
  for (const echoed of [SEDGE, "velm/sedge-4-31b-it", "velm/sedge-4-31b-it-20260203"]) {
    const { out } = await send(h, SEDGE, { answer: [{ model: echoed, choices: [{ delta: { content: "A" } }] }] });
    assert.deepEqual([out[0].via.model, out[0].via.fallback], [SEDGE, false], echoed);
  }
});

// An OpenRouter 429 for an upstream rate limit, in the shape the API sends it (without a remedy_hint)
const BUSY = '{"error":{"message":"Provider returned error","code":429,"metadata":{"raw":"velm/sedge-4-31b-it:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits: https://openrouter.ai/workspaces/example/byok","provider_name":"Velm Cloud","is_byok":false,"provider_error_code":"429","limit_source":"upstream_provider_shared_pool"}}}';

test("an upstream rate limit reads as one line naming the provider, and the raw body stays for parsers", async () => {
  const h = await withOpenRouter();
  const failed = h.run(`(async () => { try { for await (const d of chatStream({ messages: [{ role: "user", content: "Q" }], max_tokens: 50 }, new AbortController().signal, { target: { connectionId: conn.id, model: ${JSON.stringify(SEDGE)} } })); } catch (e) { return { message: e.message, status: e.status, detail: e.detail }; } })()`);
  while (!h.calls.length) await tick();
  h.calls[0].resolve(new Response(BUSY, { status: 429 }));
  const e = plain(await failed);
  assert.equal(e.message, "429 · Velm Cloud: velm/sedge-4-31b-it:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits: https://openrouter.ai/workspaces/example/byok");
  assert.equal(e.status, 429);
  assert.equal(e.detail, BUSY);
});

test("an error inside the stream with provider metadata reads the same way", async () => {
  const h = await withOpenRouter();
  const failed = h.run(`(async () => { try { for await (const d of chatStream({ messages: [{ role: "user", content: "Q" }], max_tokens: 50 }, new AbortController().signal, { target: { connectionId: conn.id, model: ${JSON.stringify(SEDGE)} }, noFallback: true })); } catch (e) { return e.message; } })()`);
  while (!h.calls.length) await tick();
  h.calls[0].resolve(sse(JSON.parse(BUSY)));
  assert.equal(await failed, "429 · Velm Cloud: velm/sedge-4-31b-it:free is temporarily rate-limited upstream. Please retry shortly, or add your own provider key to use your own limits: https://openrouter.ai/workspaces/example/byok");
});

// the setting lives on the OpenRouter card; finds the checkbox by its label text in the mocked DOM
function findLabel(node, text) {
  if (node?.children?.includes?.(text)) return node;
  for (const child of node?.children || []) { const hit = typeof child === "object" && findLabel(child, text); if (hit) return hit; }
  return null;
}

test("the OpenRouter card switches free-model rotation off and on", async () => {
  const h = await withOpenRouter();
  h.run("renderServers()");
  const label = findLabel(h.node("servers"), "When a free model is busy, let OpenRouter answer with another free model");
  assert.ok(label, "the card offers the setting");
  const box = label.children.find(c => c?.type === "checkbox");
  assert.equal(box.checked, true, "on by default");
  box.checked = false;
  await box.listeners.change();
  assert.equal(h.run("connectionOf(conn.id).freePool"), false);
});
