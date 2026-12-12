// OpenRouter privacy: prompts never reach providers that store or train on them.
// Docs (OpenRouter provider selection): provider.data_collection "deny" excludes providers that may store data.
// Docs (OpenRouter ZDR guide): provider.zdr true routes only to zero-data-retention endpoints and fails when none remain.
// Docs (OpenRouter router metadata, "No Providers Available (404)"): when provider filters remove every endpoint before submission the
// answer is a 404 whose top-level openrouter_metadata.attempt is 0.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const catalog = require("../fixtures/openrouter-models.json");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const OPENROUTER = "https://openrouter.ai/api/v1";
const sse = (...chunks) => new Response(chunks.map(c => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n");
const SEDGE = "velm/sedge-4-31b-it:free";
const WREN = "marlowe/wren-3-1.7b:free";
const LARKSPUR = "orrin-labs/larkspur-1:free";
const PAID = "quillfire/ostler-5.5";
// the shape of the docs' "No Providers Available (404)" example
const NO_PROVIDERS = '{"error":{"code":404,"message":"No allowed providers are available for the selected model. Providers serving quillfire/ostler-mini: quillfire, but your request\'s provider.only preference permits only: tarnworks."},"openrouter_metadata":{"requested":"quillfire/ostler-mini","strategy":"direct","attempt":0,"endpoints":{"total":1,"available":[{"provider":"Quillfire Cloud","model":"quillfire/ostler-mini","selected":false}]}}}';

async function withOpenRouter(route = url => url === OPENROUTER + "/models" ? Response.json(catalog) : new Response("", { status: 404 })) {
  const h = panel({ route });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("openrouter", ${JSON.stringify(OPENROUTER)}, { name: "OpenRouter" }); await saveCfg({ connections: [...cfg.connections, conn] }); await saveSecret(conn.id, "or-key"); await refreshModels(conn); globalThis.conn = conn; })()`);
  return h;
}

const ask = (h, model, opts = {}) => h.run(`(async () => { try { const out = []; for await (const d of chatStream({ messages: [{ role: "user", content: "Q" }], max_tokens: 50 }, new AbortController().signal, { target: { connectionId: conn.id, model: ${JSON.stringify(model)} }, ...${JSON.stringify(opts)} })) out.push(d); return { out }; } catch (e) { return { message: e.message, status: e.status, policy: e.policy }; } })()`);

async function send(h, model, { opts = {}, answer = [{ choices: [{ delta: { content: "A" } }] }], response } = {}) {
  const before = h.calls.length, result = ask(h, model, opts);
  while (h.calls.length === before) await tick();
  const call = h.calls.at(-1);
  call.resolve(response || sse(...answer));
  return { body: call.body, result: plain(await result) };
}

const blockedOf = (h, model) => h.run(`catalogEntry({ connectionId: conn.id, model: ${JSON.stringify(model)} })?.blocked`);
const setZdr = (h, on) => h.run(`saveCfg({ connections: cfg.connections.map(c => c.id === conn.id ? { ...c, zdr: ${on} } : c) })`);

// the mocked DOM keeps children and textContent: find a node by its text
function findText(node, text) {
  if (typeof node === "string") return node.includes(text) ? node : null;
  if (String(node?.textContent || "").includes(text)) return node;
  for (const child of node?.children || []) { const hit = findText(child, text); if (hit) return hit; }
  return null;
}
function findLabel(node, text) {
  if (node?.children?.some?.(c => typeof c === "string" && c.includes(text))) return node;
  for (const child of node?.children || []) { const hit = typeof child === "object" && findLabel(child, text); if (hit) return hit; }
  return null;
}

test("every OpenRouter request stays on providers that do not store or train on prompts", async () => {
  const h = await withOpenRouter();
  await h.run(`saveCfg({ fallbacks: [{ connectionId: conn.id, model: ${JSON.stringify(WREN)} }] })`);
  const free = await send(h, SEDGE);
  assert.deepEqual(free.body.models, [SEDGE, WREN, "openrouter/free"], "the free list goes out");
  assert.deepEqual(free.body.provider, { data_collection: "deny" }, "and carries the same privacy rule");
  const paid = await send(h, PAID);
  assert.equal(paid.body.models, undefined);
  assert.deepEqual(paid.body.provider, { data_collection: "deny" });
});

test("the zero data retention switch adds zdr to the request", async () => {
  const h = await withOpenRouter();
  await setZdr(h, true);
  assert.deepEqual((await send(h, PAID)).body.provider, { data_collection: "deny", zdr: true });
  assert.deepEqual((await send(h, SEDGE)).body.provider, { data_collection: "deny", zdr: true });
});

test("other connection kinds send no provider object", async () => {
  const h = panel();
  await h.run("loadCfg()");
  const result = h.run(`(async () => { for await (const d of chatStream({ messages: [{ role: "user", content: "Q" }], max_tokens: 50 }, new AbortController().signal)); })()`);
  while (!h.calls.length) await tick();
  assert.equal(h.calls[0].body.provider, undefined);
  h.calls[0].resolve(sse({ choices: [{ delta: { content: "A" } }] }));
  await result;
});

test("a model no provider can serve under the policy is named, flagged, labelled and skipped by free rotation", async () => {
  const h = await withOpenRouter();
  const { result } = await send(h, SEDGE, { opts: { noFallback: true }, response: new Response(NO_PROVIDERS, { status: 404 }) });
  assert.equal(result.message, `No provider for ${SEDGE} meets your privacy setting (no storing or training on prompts).`);
  assert.equal(result.status, 404);
  assert.equal(result.policy, true);
  assert.equal(blockedOf(h, SEDGE), "deny");

  h.run("renderServers()");
  const rowOf = (node, id) => node?.children?.some?.(c => c?.textContent === id) ? node : (node?.children || []).map(c => typeof c === "object" && rowOf(c, id)).find(Boolean) || null;
  assert.match(String(findText(rowOf(h.node("servers"), SEDGE), "blocked by your privacy setting")?.textContent), /blocked by your privacy setting/, "the picker says the model is blocked");
  assert.equal(findText(rowOf(h.node("servers"), WREN), "blocked by your privacy setting"), null, "and only that model");

  await h.run(`saveCfg({ fallbacks: [{ connectionId: conn.id, model: ${JSON.stringify(SEDGE)} }, { connectionId: conn.id, model: ${JSON.stringify(WREN)} }] })`);
  assert.deepEqual((await send(h, LARKSPUR)).body.models, [LARKSPUR, WREN, "openrouter/free"], "the blocked model is not offered as the alternative");
});

test("with zero data retention on, the message and the flag say so", async () => {
  const h = await withOpenRouter();
  await setZdr(h, true);
  const { result } = await send(h, PAID, { opts: { noFallback: true }, response: new Response(NO_PROVIDERS, { status: 404 }) });
  assert.equal(result.message, `No provider for ${PAID} meets your privacy setting (zero data retention).`);
  assert.equal(blockedOf(h, PAID), "zdr");
});

test("switching zero data retention clears every flag on the connection", async () => {
  const h = await withOpenRouter();
  await send(h, SEDGE, { opts: { noFallback: true }, response: new Response(NO_PROVIDERS, { status: 404 }) });
  await send(h, PAID, { opts: { noFallback: true }, response: new Response(NO_PROVIDERS, { status: 404 }) });
  assert.deepEqual([blockedOf(h, SEDGE), blockedOf(h, PAID)], ["deny", "deny"]);
  h.run("renderServers()");
  const label = findLabel(h.node("servers"), "Zero data retention only");
  assert.ok(label, "the card offers the switch");
  const box = label.children.find(c => c?.type === "checkbox");
  assert.equal(box.checked, false, "off by default");
  box.checked = true;
  await box.listeners.change();
  assert.equal(h.run("connectionOf(conn.id).zdr"), true);
  assert.deepEqual([blockedOf(h, SEDGE), blockedOf(h, PAID)], [undefined, undefined]);
});

test("a later answer from the flagged model clears its flag", async () => {
  const h = await withOpenRouter();
  await send(h, SEDGE, { opts: { noFallback: true }, response: new Response(NO_PROVIDERS, { status: 404 }) });
  assert.equal(blockedOf(h, SEDGE), "deny");
  await send(h, SEDGE, { opts: { noFallback: true }, answer: [{ model: SEDGE, choices: [{ delta: { content: "A" } }] }] });
  assert.equal(blockedOf(h, SEDGE), undefined);
});

test("a 404 for a model the catalog no longer lists is not a privacy block", async () => {
  const h = await withOpenRouter();
  const gone = "retired/model-x:free";
  const { result } = await send(h, gone, { opts: { noFallback: true }, response: new Response('{"error":{"code":404,"message":"No endpoints found for retired/model-x:free."}}', { status: 404 }) });
  assert.equal(result.policy, undefined);
  assert.doesNotMatch(result.message, /privacy setting/);
});

// Two hand-made catalogs. Public: 2 paid chat models, 2 :free chat models, the free router, a music model (text + audio out) and a
// model without a chat endpoint. The account sees one paid, one :free and the router. Hidden chat models, counted by hand:
// a/paid-2 and b/free-2:free → 2 models, 1 free. The music model and the chat-less model are not chat models in either list.
const model = (id, prompt, extra = {}) => ({ id, name: id, canonical_slug: id, context_length: 131072, architecture: { input_modalities: ["text"], output_modalities: ["text"] },
  endpoints: ["/api/v1/chat/completions"], pricing: { prompt, completion: prompt }, top_provider: { max_completion_tokens: 8192 }, expiration_date: null, reasoning: null, ...extra });
const PUBLIC = { data: [model("a/paid-1", "0.000001"), model("a/paid-2", "0.000002"), model("b/free-1:free", "0"), model("b/free-2:free", "0"), model("openrouter/free", "0"),
  model("d/music", "0", { architecture: { input_modalities: ["text"], output_modalities: ["text", "audio"] } }), model("e/batch-only", "0.000001", { endpoints: ["/api/v1/responses"] })] };
const ACCOUNT = { data: PUBLIC.data.filter(m => ["a/paid-1", "b/free-1:free", "openrouter/free"].includes(m.id)) };

test("the card states how many public models the account's settings hide", async () => {
  const requests = [];
  const h = await withOpenRouter((url, options) => {
    if (url !== OPENROUTER + "/models") return new Response("", { status: 404 });
    const keyed = !!options?.headers?.Authorization;
    requests.push(keyed ? "account" : "public");
    return Response.json(keyed ? ACCOUNT : PUBLIC);
  });
  assert.deepEqual(requests.sort(), ["account", "public"], "the public catalog is read without the key");
  assert.deepEqual(plain(h.run("cfg.catalogs[conn.id].hidden")), { count: 2, free: 1 });
  h.run("renderServers()");
  assert.ok(findText(h.node("servers"), "2 models (1 free) are hidden by your OpenRouter account's privacy or guardrail settings."));
});

test("without a key the catalog is the public one and nothing is reported hidden", async () => {
  const requests = [];
  const h = panel({ route: (url, options) => { requests.push(options?.headers?.Authorization ? "account" : "public"); return Response.json(PUBLIC); } });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("openrouter", ${JSON.stringify(OPENROUTER)}, { name: "OpenRouter" }); await saveCfg({ connections: [...cfg.connections, conn] }); await refreshModels(conn); globalThis.conn = conn; })()`);
  assert.deepEqual(requests, ["public"]);
  assert.equal(h.run("cfg.catalogs[conn.id].hidden"), undefined);
});
