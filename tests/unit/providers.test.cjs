// Hosted connections: OpenAI-compatible presets and OpenRouter, checked against the invented catalog in tests/fixtures.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const catalog = require("../fixtures/openrouter-models.json");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const OPENROUTER = "https://openrouter.ai/api/v1";
const sse = (...chunks) => new Response(chunks.map(c => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n");

async function withOpenRouter(route = {}) {
  const h = panel({ route: (url, options) => url === OPENROUTER + "/models" ? Response.json(catalog) : route[new URL(url).pathname]?.(url, options) ?? new Response("", { status: 404 }) });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("openrouter", ${JSON.stringify(OPENROUTER)}, { name: "OpenRouter" }); await saveCfg({ connections: [...cfg.connections, conn] }); await saveSecret(conn.id, "or-key"); globalThis.conn = conn; })()`);
  return h;
}

// Expected values below come from reading the fixture records (and the OpenRouter docs for what each field means),
// not from running the parser: 24 records, of which the two Lyria models answer with audio and the :batch model has no chat endpoint.
const USABLE = ["keld/thistle-5-flash-preview:free", "marlowe/wren-3-1.7b:free", "orrin-labs/larkspur-1:free", "pellucid/cormorant-v1.0:free", "tarn/brindle-3.5-super-vl:free", "tarn/brindle-3.5-lightning:free", "tarn/brindle-3-ultra-550b-a55b:free", "tarn/brindle-3-nano-omni-30b-a3b-reasoning:free", "velm/sedge-4-26b-a4b-it:free", "velm/sedge-4-31b-it:free", "openrouter/free", "harrow/kestrel-mid-4.5", "quillfire/ostler-5", "dunmore/gorse-4.5", "quillfire/ostler-5.5", "nettlewood/rill-2.6-flash", "calloway-labs/loam-3.1-air-vl", "sorrel/eddy-65b-preview", "harrow/kestrel-top-4.8", "skerry/tern-3.8-omni-flash", "dunmore/gorse-5.2"];
const FREE = USABLE.slice(0, 11);
const FREE_VISION = ["orrin-labs/larkspur-1:free", "tarn/brindle-3.5-super-vl:free", "tarn/brindle-3-nano-omni-30b-a3b-reasoning:free", "velm/sedge-4-26b-a4b-it:free", "velm/sedge-4-31b-it:free", "openrouter/free"];

test("the OpenRouter catalog keeps chat models with text output and nothing else", async () => {
  const h = await withOpenRouter();
  const models = plain(await h.run("listModels(conn)"));
  assert.deepEqual(models.map(m => m.id), USABLE);
});

test("free means a :free suffix or zero prompt and completion price; vision and reasoning come from the catalog", async () => {
  const h = await withOpenRouter();
  const models = plain(await h.run("listModels(conn)"));
  assert.deepEqual(models.filter(m => m.free).map(m => m.id), FREE, "the openrouter/free router counts, the Lyria models do not");
  assert.deepEqual(models.filter(m => m.free && m.vision).map(m => m.id), FREE_VISION);
  assert.equal(models.filter(m => m.vision).length, 13);
  assert.equal(models.filter(m => m.reasoning).length, 20, "every usable model but the router describes its reasoning");
  const byId = Object.fromEntries(models.map(m => [m.id, m]));
  // tools: the entry's supported_parameters lists "tools"
  assert.deepEqual(byId["orrin-labs/larkspur-1:free"], { id: "orrin-labs/larkspur-1:free", name: byId["orrin-labs/larkspur-1:free"].name, slug: "orrin-labs/larkspur-1-20260831", ctx: 1048576, maxOut: 943718, vision: true, free: true, price: [0, 0], expires: null,
    reasoning: { mandatory: false, enabled: true, efforts: ["max", "xhigh", "high", "medium", "low", "minimal", "none"], def: "high" }, tools: true });
  assert.deepEqual([byId["quillfire/ostler-5"].ctx, byId["quillfire/ostler-5"].maxOut, byId["quillfire/ostler-5"].price, byId["quillfire/ostler-5"].expires], [400000, 128000, [1.5, 9], "2030-03-15"], "prices are USD per million tokens");
  assert.equal(byId["openrouter/free"].maxOut, null);
});

// OpenRouter docs (reasoning tokens, GET /models): supported_efforts lists highest first, "none" means reasoning can be off,
// mandatory hides the off control, default_effort preselects when reasoning is on, default_enabled says whether it is on by default.
const LEVELS = [
  ["quillfire/ostler-5.5", { levels: ["low", "medium", "high", "xhigh"], off: true, def: "medium" }],
  ["quillfire/ostler-5", { levels: ["minimal", "low", "medium", "high"], off: false, def: "medium" }],
  ["marlowe/wren-3-1.7b:free", { levels: [], off: false, def: null }],
  ["nettlewood/rill-2.6-flash", { levels: ["on"], off: true, def: null }],
  ["calloway-labs/loam-3.1-air-vl", { levels: ["on"], off: true, def: "on" }],
  ["sorrel/eddy-65b-preview", { levels: ["on"], off: true, def: "off" }],
  ["harrow/kestrel-top-4.8", { levels: ["low", "medium", "high", "xhigh", "max"], off: true, def: "off" }],
  ["dunmore/gorse-5.2", { levels: ["high", "xhigh"], off: true, def: "high" }],
  ["openrouter/free", { levels: [], off: false, def: null }],
];
for (const [id, expected] of LEVELS) test(`OpenRouter levels for ${id}`, async () => {
  const h = await withOpenRouter();
  await h.run(`(async () => { const models = await listModels(conn); await saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { at: 1, models } } }); })()`);
  assert.deepEqual(plain(h.run(`levelInfo({ connectionId: conn.id, model: ${JSON.stringify(id)} })`)), expected);
});

// the thinking field of modelInfo: toggle = reasoning can be switched, always = mandatory, none = no reasoning described
const INFO = [
  ["orrin-labs/larkspur-1:free", { contextTokens: 1048576, vision: true, thinking: "toggle", local: false, free: true }],
  ["quillfire/ostler-5", { contextTokens: 400000, vision: true, thinking: "always", local: false, free: false }],
  ["marlowe/wren-3-1.7b:free", { contextTokens: 262144, vision: false, thinking: "always", local: false, free: true }],
  ["openrouter/free", { contextTokens: 200000, vision: true, thinking: "none", local: false, free: true }],
];
for (const [id, expected] of INFO) test(`modelInfo for ${id}`, async () => {
  const h = await withOpenRouter();
  await h.run(`(async () => { const models = await listModels(conn); await saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { at: 1, models } } }); })()`);
  assert.deepEqual(plain(h.run(`modelInfo({ connectionId: conn.id, model: ${JSON.stringify(id)} })`)), expected);
});

test("a profile override wins over what the catalog reports", async () => {
  const h = await withOpenRouter();
  await h.run(`(async () => { const models = await listModels(conn); await saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { at: 1, models } } }); await saveProfile({ connectionId: conn.id, model: "quillfire/ostler-5" }, { contextTokens: 120000, visionCheck: { passed: false, at: "2026-11-30T00:00:00Z" } }); })()`);
  const info = plain(h.run('modelInfo({ connectionId: conn.id, model: "quillfire/ostler-5" })'));
  assert.deepEqual([info.contextTokens, info.vision], [120000, false]);
});

// OpenRouter docs: unified reasoning object; effort and enabled are separate forms, "none" turns reasoning off where supported
const WIRE = [
  ["a level", "quillfire/ostler-5.5", "high", { reasoning: { effort: "high" } }],
  ["Off on a model whose efforts include none", "quillfire/ostler-5.5", "off", { reasoning: { effort: "none" } }],
  ["Off on a toggle-only model", "sorrel/eddy-65b-preview", "off", { reasoning: { enabled: false } }],
  ["On for a toggle-only model", "sorrel/eddy-65b-preview", "on", { reasoning: { enabled: true } }],
];
for (const [name, id, level, expected] of WIRE) test(`OpenRouter thinking mapping: ${name}`, async () => {
  const h = await withOpenRouter();
  await h.run(`(async () => { const models = await listModels(conn); await saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { at: 1, models } } }); })()`);
  const sent = h.run(`(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal, { target: { connectionId: conn.id, model: ${JSON.stringify(id)} }, level: ${JSON.stringify(level)} })); })()`);
  await tick(); h.calls[0].resolve(sse());
  await sent;
  const { reasoning, reasoning_effort } = h.calls[0].body;
  assert.deepEqual({ reasoning }, expected);
  assert.equal(reasoning_effort, undefined, "the unified reasoning object replaces the top-level field");
});

test("an OpenRouter request names the serving provider, carries the key and reports the cost the API returns", async () => {
  const h = await withOpenRouter();
  const out = h.run('(async () => { const out = []; for await (const d of chatStream({ messages: [{ role: "user", content: "Q" }], max_tokens: 50 }, new AbortController().signal, { target: { connectionId: conn.id, model: "quillfire/ostler-5.5" } })) out.push(d); return out; })()');
  await tick();
  h.calls[0].resolve(sse({ choices: [{ delta: { content: "A" } }], provider: "Quillfire Cloud" }, { choices: [], usage: { prompt_tokens: 9, completion_tokens: 3, cost: 0.00042 } }));
  const result = plain(await out);
  const call = h.calls[0];
  assert.equal(call.url, OPENROUTER + "/chat/completions");
  assert.deepEqual([call.headers.Authorization, call.headers["X-OpenRouter-Metadata"]], ["Bearer or-key", "enabled"]);
  assert.deepEqual(call.body.stream_options, { include_usage: true });
  assert.deepEqual([result[0].via.provider, result.at(-1).usage.cost], ["Quillfire Cloud", 0.00042]);
});

test("an answer from a hosted route shows its cost, serving provider and a cloud label", async () => {
  const h = await withOpenRouter();
  await h.run('selectModel(conn.id, "quillfire/ostler-5.5")');
  const stream = h.run('streamChat([], 100, $("sumBody"), new AbortController().signal)');
  await tick();
  h.calls[0].resolve(sse({ choices: [{ delta: { content: "Answer" } }], provider: "Quillfire Cloud" }, { choices: [], usage: { prompt_tokens: 9, completion_tokens: 3, cost: 0.00042 } }));
  await stream;
  assert.match(h.node("tokenStats").textContent, /9 input · 3 output tokens · \$0\.00042$/);
  assert.equal(h.run("answerLabel()"), "quillfire/ostler-5.5 · OpenRouter via Quillfire Cloud · cloud");
});

// OpenRouter docs (limits, GET /key and /credits): response shapes copied from the API reference
test("key and credit status read GET /key and /credits", async () => {
  const h = await withOpenRouter({
    "/api/v1/key": () => Response.json({ data: { label: "sk-or-v1-...", limit: 100, limit_remaining: 75.5, usage: 24.5, usage_daily: 1.2, is_free_tier: false, free_model_daily_requests: { used: 3, limit: 50, remaining: 47 } } }),
    "/api/v1/credits": () => Response.json({ data: { total_credits: 110, total_usage: 24.5 } }),
  });
  assert.equal(await h.run("connectionStatusLine(conn)"), "Credit left $85.50 · key limit $75.50 of $100.00 left · 3 of 50 free-model requests used today");
});
test("key status says so when the key is rejected", async () => {
  const h = await withOpenRouter({ "/api/v1/key": () => new Response('{"error":{"message":"No auth credentials found","code":401}}', { status: 401 }) });
  assert.match(await h.run("connectionStatusLine(conn)"), /key was not accepted|could not read/i);
});

// ---- OpenAI-compatible presets (each base answered GET /models with 401 or 403 on 2026-11-30; Gemini's answers once a key is sent)
const PRESETS = { openai: "https://api.openai.com/v1", gemini: "https://generativelanguage.googleapis.com/v1beta/openai", deepseek: "https://api.deepseek.com", groq: "https://api.groq.com/openai/v1", mistral: "https://api.mistral.ai/v1", xai: "https://api.x.ai/v1", together: "https://api.together.xyz/v1", fireworks: "https://api.fireworks.ai/inference/v1", cerebras: "https://api.cerebras.ai/v1" };
test("OpenAI-compatible presets cover OpenAI, Gemini, DeepSeek, Groq, Mistral, xAI, Together, Fireworks and Cerebras", async () => {
  const h = panel();
  assert.deepEqual(Object.fromEntries(Object.entries(plain(h.run("OPENAI_PRESETS"))).map(([id, p]) => [id, p.base])), PRESETS);
});

test("an OpenAI-compatible connection lists /models with its key and reads each provider's context field", async () => {
  const h = panel({ route: (url, options) => url === "https://api.groq.com/openai/v1/models" && options.headers.Authorization === "Bearer groq-key" ? Response.json({ data: [{ id: "llama-3.3-70b", owned_by: "Meta", context_window: 131072 }, { id: "whisper-large-v3", owned_by: "OpenAI", context_window: 448 }] }) : new Response("", { status: 401 }) });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("openai", ${JSON.stringify(PRESETS.groq)}, { name: "Groq" }); await saveCfg({ connections: [...cfg.connections, conn] }); await saveSecret(conn.id, "groq-key"); globalThis.conn = conn; })()`);
  assert.deepEqual(plain(await h.run("listModels(conn)")), [{ id: "llama-3.3-70b", owner: "Meta", ctx: 131072 }, { id: "whisper-large-v3", owner: "OpenAI", ctx: 448 }]);
  assert.equal(await h.run("listModels({ ...conn, base: 'https://api.groq.com/other' })"), null, "an API that refuses lists nothing");
});

test("the OpenAI preset sends max_completion_tokens, other hosted APIs max_tokens", async () => {
  const h = panel();
  await h.run("loadCfg()");
  await h.run(`(async () => {
    const hosted = [newConnection("openai", ${JSON.stringify(PRESETS.openai)}, { preset: "openai" }), newConnection("openai", ${JSON.stringify(PRESETS.groq)}, { preset: "groq" })];
    await saveCfg({ connections: [...cfg.connections, ...hosted] }); globalThis.hosted = hosted;
  })()`);
  for (const i of [0, 1]) {
    const sent = h.run(`(async () => { for await (const d of chatStream({ messages: [], max_tokens: 700 }, new AbortController().signal, { target: { connectionId: hosted[${i}].id, model: "m" } })); })()`);
    await tick(); h.calls[i].resolve(sse());
    await sent;
  }
  assert.deepEqual(h.calls.map(c => [c.body.max_completion_tokens, c.body.max_tokens]), [[700, undefined], [undefined, 700]]);
});

// ---- Z.AI ----
const { models: ZAI_LISTED, quota: ZAI_QUOTA } = require("../fixtures/zai.cjs");
const ZAI = "https://api.z.ai/api/coding/paas/v4";

async function withZai(models = ZAI_LISTED) {
  const h = panel({ route: url => url === ZAI + "/models" && models ? Response.json({ object: "list", data: models })
    : url === "https://api.z.ai/api/monitor/usage/quota/limit" ? Response.json(ZAI_QUOTA) : new Response("", { status: 404 }) });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("zai", ${JSON.stringify(ZAI)}, { name: "Z.AI Coding Plan" }); await saveCfg({ connections: [...cfg.connections, conn] }); await saveSecret(conn.id, "zai-key"); globalThis.conn = conn;
    await saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { at: 1, models: await listModels(conn) } } }); })()`);
  return h;
}

const listed = h => plain(h.run("modelsOf(conn.id).filter(m => connListed(conn.id, m)).map(m => m.id)"));

// Every model the route offers, newest first. The route's own release dates (created) put them in this
// order: 5.4 on 2026-11-23, 5.3-flashx-legal on 11-02, the three of 08-13 as the route lists them, 5.2 on 06-16, 5.1 on 03-27,
// 5-turbo on 03-14, 5 on 02-10, 4.7 on 2025-12-21, 4.6 on 10-01, the two of 07-27 as listed.
test("Z.AI offers every model its list holds, newest first, each with its generation's window and thinking", async () => {
  const h = await withZai(), models = Object.fromEntries(plain(h.run("modelsOf(conn.id)")).map(m => [m.id, m]));
  assert.deepEqual(listed(h), ["glm-5.4", "glm-5.3-flashx-legal", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx", "glm-5.2", "glm-5.1", "glm-5-turbo", "glm-5", "glm-4.7", "glm-4.6", "glm-4.5", "glm-4.5-air"]);
  // docs.z.ai GLM-5.x: 1M context, 128K output; 5.3 and later think always, reasoning_effort low, high or max (default max)
  const always = { mandatory: true, enabled: true, efforts: ["max", "high", "low"], def: "max" }, toggle = { mandatory: false, enabled: true };
  for (const id of ["glm-5.4", "glm-5.3", "glm-5.3-flash", "glm-5.3-flashx", "glm-5.3-flashx-legal"]) assert.deepEqual(models[id], { id, owner: "z-ai", ctx: 1000000, maxOut: 131072, reasoning: always }, id);
  // GLM-5.2 can disable thinking (docs.z.ai thinking guide); 5 to 5.1 can only switch it; 4.x at the low end of its documented window
  assert.deepEqual(models["glm-5.2"], { id: "glm-5.2", owner: "z-ai", ctx: 1000000, maxOut: 131072, reasoning: { mandatory: false, enabled: true, efforts: ["max", "high", "low", "none"], def: "max" } });
  for (const id of ["glm-5.1", "glm-5-turbo", "glm-5"]) assert.deepEqual(models[id], { id, owner: "z-ai", ctx: 1000000, maxOut: 131072, reasoning: toggle }, id);
  for (const id of ["glm-4.7", "glm-4.6", "glm-4.5", "glm-4.5-air"]) assert.deepEqual(models[id], { id, owner: "z-ai", ctx: 128000, maxOut: null, reasoning: toggle }, id);
  assert.ok(Object.values(models).every(m => m.vision === undefined), "vision is not claimed by the list; the image check decides");
});

// A GLM newer than the docs describe is taken as the newest generation they do
test("a GLM newer than the docs is the newest generation; another family claims nothing; a list that cannot be read lists nothing", async () => {
  const at = created => ({ object: "model", owned_by: "z-ai", created });
  const newer = await withZai([...ZAI_LISTED, { id: "glm-6", ...at(1800000000) }, { id: "glm-5.10-flash", ...at(1799000000) }, { id: "cogview-4", ...at(1700000000) }, { id: "glm-3-turbo", ...at(1600000000) }, { id: "undated" }]);
  const models = Object.fromEntries(plain(newer.run("modelsOf(conn.id)")).map(m => [m.id, m])), always = { mandatory: true, enabled: true, efforts: ["max", "high", "low"], def: "max" };
  assert.deepEqual(models["glm-6"], { id: "glm-6", owner: "z-ai", ctx: 1000000, maxOut: 131072, reasoning: always });
  assert.deepEqual(models["glm-5.10-flash"], { id: "glm-5.10-flash", owner: "z-ai", ctx: 1000000, maxOut: 131072, reasoning: always }, "5.10 comes after 5.3");
  for (const id of ["cogview-4", "glm-3-turbo", "undated"]) assert.deepEqual(models[id], { id, owner: "z-ai", ctx: null, maxOut: null }, id);
  assert.deepEqual(listed(newer).slice(0, 3).concat(listed(newer).slice(-3)), ["glm-6", "glm-5.10-flash", "glm-5.4", "cogview-4", "glm-3-turbo", "undated"], "by release date, one without a date last");
  const offline = await withZai(null);
  assert.equal(await offline.run("listModels(conn)"), null);
  assert.deepEqual(listed(offline), []);
});

for (const [id, expected] of [
  ["glm-5.3", { levels: ["low", "high", "max"], off: false, def: "max" }],
  ["glm-5.2", { levels: ["low", "high", "max"], off: true, def: "max" }],
  ["glm-5.1", { levels: ["on"], off: true, def: "on" }],
]) test(`Z.AI levels for ${id}`, async () => {
  const h = await withZai();
  assert.deepEqual(plain(h.run(`levelInfo({ connectionId: conn.id, model: ${JSON.stringify(id)} })`)), expected);
});

test("Z.AI image support is unknown until the image-reading check passes", async () => {
  const h = await withZai();
  assert.equal(h.run('modelInfo({ connectionId: conn.id, model: "glm-5.3" }).vision'), null);
  await h.run('saveProfile({ connectionId: conn.id, model: "glm-5.3" }, { visionCheck: { passed: true, at: "2026-11-30T00:00:00Z" } })');
  assert.deepEqual(plain(h.run('modelInfo({ connectionId: conn.id, model: "glm-5.3" })')), { contextTokens: 1000000, vision: true, thinking: "always", local: false, free: false });
});

// docs.z.ai thinking guide: thinking.type enabled or disabled, reasoning_effort only takes effect while thinking is enabled
for (const [name, model, level, expected] of [
  ["a level", "glm-5.2", "high", { thinking: { type: "enabled" }, reasoning_effort: "high" }],
  ["Off", "glm-5.2", "off", { thinking: { type: "disabled" } }],
  ["On", "glm-5.1", "on", { thinking: { type: "enabled" } }],
]) test(`Z.AI thinking mapping: ${name}`, async () => {
  const h = await withZai();
  const sent = h.run(`(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal, { target: { connectionId: conn.id, model: ${JSON.stringify(model)} }, level: ${JSON.stringify(level)} })); })()`);
  await tick(); h.calls[0].resolve(sse());
  await sent;
  const { thinking, reasoning_effort } = h.calls[0].body;
  assert.deepEqual({ thinking, ...(reasoning_effort && { reasoning_effort }) }, expected);
});

test("Z.AI requests go to the coding route with the key, and assistant turns carry reasoning_content", async () => {
  const h = await withZai();
  const sent = h.run(`(async () => { for await (const d of chatStream({ messages: [{ role: "user", content: "Q" }, { role: "assistant", content: "A" }, { role: "assistant", content: "B", reasoning_content: "kept" }, { role: "user", content: "Q2" }], max_tokens: 99 }, new AbortController().signal, { target: { connectionId: conn.id, model: "glm-5.3" } })); })()`);
  await tick(); h.calls[0].resolve(sse());
  await sent;
  const call = h.calls[0];
  assert.deepEqual([call.url, call.headers.Authorization, call.body.max_tokens, call.body.stream_options], [ZAI + "/chat/completions", "Bearer zai-key", 99, { include_usage: true }]);
  assert.deepEqual(call.body.messages.map(m => m.reasoning_content), [undefined, "", "kept", undefined]);
});

test("Z.AI plan status reads the quota endpoint", async () => {
  const h = await withZai();
  assert.equal(await h.run("connectionStatusLine(conn)"), "Plan pro · token limit 1% used per 5 hours · tool calls 0 of 1,000 used per month");
});

test("the pay-as-you-go API is offered as its own provider", async () => {
  const h = panel();
  assert.deepEqual(plain(h.run("[HOSTED.zai.base, HOSTED.zaiapi.base, HOSTED.zaiapi.kind]")), [ZAI, "https://api.z.ai/api/paas/v4", "zai"]);
});
