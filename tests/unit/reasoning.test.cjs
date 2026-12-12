// Reasoning levels: discovery, request mapping and headroom.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const { render } = require("../fixtures/glm-template.cjs");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));

// A vLLM server serving GLM-5.3-Flash: tests/fixtures/glm-template.cjs holds its template rules.
function mockVllm({ requests = [] } = {}) {
  const prompts = [];
  return (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    const body = JSON.parse(options.body);
    if (url.endsWith("/tokenize")) {
      prompts.push(render(body.chat_template_kwargs));
      return Response.json({ count: 9, max_model_len: 131072, tokens: [prompts.length - 1] });
    }
    return url.endsWith("/detokenize") ? Response.json({ prompt: prompts[body.tokens[0]] }) : new Response("", { status: 404 });
  };
}

// llama.cpp POST /apply-template returns { prompt }; this template names low, medium and high, renders anything else as medium
// (the gpt-oss convention) and ignores enable_thinking.
function mockApplyTemplate(name = effort => ["low", "medium", "high"].includes(effort) ? effort : "medium") {
  return (url, options) => url.endsWith("/apply-template")
    ? Response.json({ prompt: `<|start|>system<|message|>Reasoning: ${name(JSON.parse(options.body).chat_template_kwargs?.reasoning_effort ?? "medium")}<|end|>` })
    : new Response("", { status: 404 });
}

async function loaded(route, stored) {
  const h = panel({ route, stored });
  await h.run("loadCfg()");
  return h;
}
// the level probe for the selected model on a server of the given engine; returns what the profile cached
async function probe(h, engine, model = "glm-5.3-flash") {
  await h.run(`(async () => { cfg.connections[0].engine = ${JSON.stringify(engine)}; await selectModel(cfg.connections[0].id, ${JSON.stringify(model)}); })()`);
  await h.run("ensureLevels(cfg.selection)");
  const { levels, off, def } = plain(h.run("cfg.profiles[targetKey(cfg.selection)].probe"));
  return { levels, off, def };
}

// the lines captured from that live vLLM server, character for character (captured 2026-11-30)
test("the GLM template fixture reproduces the captured renders exactly", () => {
  const before = "[gMASK]<sop><|system|>Reasoning Effort: ", after = "<|user|>hi<|assistant|><think>";
  assert.equal(render(), before + "High" + after);
  for (const [effort, level] of [["low", "Low"], ["high", "High"], ["max", "Max"], ["medium", "Max"], ["xhigh", "Max"], ["whatever", "Max"]]) assert.equal(render({ reasoning_effort: effort }), before + level + after, effort);
  assert.equal(render({ enable_thinking: false }), before + "High" + after + "</think>");
});

test("vLLM level probe finds Off, Low, High (default) and Max from the rendered chat template, never Medium", async () => {
  const requests = [], h = await loaded(mockVllm({ requests }));
  assert.deepEqual(await probe(h, "vllm"), { levels: ["low", "high", "max"], off: true, def: "high" });
  const tokenize = requests.filter(r => r.url.endsWith("/tokenize")).map(r => r.body), kwargs = tokenize.map(b => b.chat_template_kwargs);
  assert.ok(tokenize.every(b => b.model === "glm-5.3-flash" && b.add_generation_prompt === true && JSON.stringify(b.messages) === '[{"role":"user","content":"hi"}]'));
  assert.equal(tokenize.length, 10, "no kwargs, enable_thinking false, seven named efforts and one value no template names");
  assert.ok(kwargs.some(k => !k) && kwargs.some(k => k?.enable_thinking === false));
  for (const effort of ["none", "minimal", "low", "medium", "high", "xhigh", "max"]) assert.ok(kwargs.some(k => k?.reasoning_effort === effort), effort);
  assert.ok(requests.filter(r => r.url.endsWith("/detokenize")).every(r => r.body.model === "glm-5.3-flash" && r.body.tokens.length === 1));
});

test("a template whose default is the fallback level (Hugging Face main: default Max, no enable_thinking) has no Off and defaults to Max", async () => {
  const h = await loaded((url, options) => {
    const effort = JSON.parse(options.body).chat_template_kwargs?.reasoning_effort;
    return url.endsWith("/apply-template") ? Response.json({ prompt: `Reasoning Effort: ${effort === "low" ? "Low" : effort === "high" ? "High" : "Max"}` }) : new Response("", { status: 404 });
  });
  assert.deepEqual(await probe(h, "llamacpp"), { levels: ["low", "high", "max"], off: false, def: "max" });
});

test("llama.cpp level probe reads /apply-template and keeps the levels the template names", async () => {
  const h = await loaded(mockApplyTemplate());
  assert.deepEqual(await probe(h, "llamacpp"), { levels: ["low", "medium", "high"], off: false, def: "medium" });
});

// llama-server's POST /apply-template with a ChatML template that opens a think block: every reasoning_effort renders like
// no kwargs, and enable_thinking:false closes the think block, so the model has Off and no levels
test("llama.cpp serving a ChatML think template offers Off and no effort levels", async () => {
  const prompt = off => "<|im_start|>user\nhi<|im_end|>\n<|im_start|>assistant\n<think>\n" + (off ? "\n</think>\n\n" : "");
  const h = await loaded((url, options) => url.endsWith("/apply-template")
    ? Response.json({ prompt: prompt(JSON.parse(options.body).chat_template_kwargs?.enable_thinking === false) }) : new Response("", { status: 404 }));
  assert.deepEqual(await probe(h, "llamacpp", "tarn2.4-30b-a3b-vision"), { levels: [], off: true, def: null });
});

test("a template that ignores reasoning kwargs offers no levels", async () => {
  const h = await loaded(mockApplyTemplate(() => "fixed"));
  assert.deepEqual(await probe(h, "llamacpp"), { levels: [], off: false, def: null });
});

test("a server with neither probe endpoint offers no levels", async () => {
  const h = await loaded();
  assert.deepEqual(await probe(h, "vllm"), { levels: [], off: false, def: null });
});

// ---- engine detection: each engine's own identity endpoint, from its docs ----
const ENGINES = {
  vllm: ["/version", { version: "0.11.0" }],                       // vLLM serves GET /version
  llamacpp: ["/props", { default_generation_settings: { n_ctx: 8192 }, total_slots: 1 }], // llama.cpp server README: GET /props
  lmstudio: ["/api/v0/models", { object: "list", data: [{ id: "m", state: "loaded", max_context_length: 4096 }] }], // LM Studio REST docs
  ollama: ["/api/version", { version: "0.12.0" }],                  // Ollama API: GET /api/version
};
for (const [engine, [path, json]] of Object.entries(ENGINES)) test(`engine detection recognizes ${engine}`, async () => {
  const h = await loaded(url => new URL(url).pathname === path ? Response.json(json) : new Response("<html>fallback page</html>", { status: 200 }));
  assert.equal((await h.run('detectEngine("http://localhost:8000", "")')).engine, engine);
});
test("engine detection leaves an unknown server unclassified", async () => {
  const h = await loaded(() => new Response("<html>not an inference server</html>", { status: 200 }));
  assert.equal((await h.run('detectEngine("http://localhost:8000", "")')).engine, "");
});

// ---- request mapping: each kind's spelling of a level, checked on the request body ----
const WIRE = [
  ["local Off", "local", "off", { chat_template_kwargs: { enable_thinking: false } }],
  ["local level", "local", "low", { chat_template_kwargs: { reasoning_effort: "low" } }],
  ["local on", "local", "on", { chat_template_kwargs: { enable_thinking: true } }],
  ["hosted OpenAI-compatible level", "openai", "high", { reasoning_effort: "high" }],
  ["hosted OpenAI-compatible Off", "openai", "off", { reasoning_effort: "none" }],
];
for (const [name, kind, level, expected] of WIRE) test(`thinking mapping: ${name}`, async () => {
  const h = await loaded();
  const probe = { levels: ["low", "high", "on"], off: true, def: null };
  await h.run(`(async () => {
    const conn = newConnection(${JSON.stringify(kind)}, "https://api.example.test/v1");
    await saveCfg({ connections: [...cfg.connections, conn], profiles: { [targetKey({ connectionId: conn.id, model: "m" })]: { probe: ${JSON.stringify(probe)} } } });
    globalThis.target = { connectionId: conn.id, model: "m" };
  })()`);
  const sent = h.run(`(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal, { target, level: ${JSON.stringify(level)} })); })()`);
  await tick(); h.calls[0].resolve(sse(""));
  await sent;
  const { chat_template_kwargs, reasoning_effort } = h.calls[0].body;
  assert.deepEqual({ ...(chat_template_kwargs && { chat_template_kwargs }), ...(reasoning_effort && { reasoning_effort }) }, expected);
});

// profile: probed levels plus the user's choice
const withProfile = async (profile, route) => {
  const h = await loaded(route);
  await h.run(`saveCfg({ profiles: { ...cfg.profiles, [targetKey(cfg.selection)]: ${JSON.stringify(profile)} } })`);
  return h;
};
const PROBED = { probe: { levels: ["low", "high", "max"], off: true, def: "high" } };
const sse = text => new Response(text + "data: [DONE]\n\n");

test("the saved level reaches the request: a level sends its kwargs, Off sends enable_thinking false, Default sends nothing", async () => {
  const h = await withProfile({ ...PROBED, level: "low" });
  const send = (opts = "{}") => { const p = h.run(`(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal, ${opts})); })()`); return tick().then(() => { h.calls.at(-1).resolve(sse("")); return p; }); };
  await send();
  await send('{ thinking: "off" }');
  await send('{ level: "max" }');
  await h.run('saveCfg({ profiles: { ...cfg.profiles, [targetKey(cfg.selection)]: { ...cfg.profiles[targetKey(cfg.selection)], level: "" } } })');
  await send();
  assert.deepEqual(h.calls.map(c => c.body.chat_template_kwargs), [{ reasoning_effort: "low" }, { enable_thinking: false }, { reasoning_effort: "max" }, undefined]);
});

// A prompt that asks for no thinking means "as little as this model allows". GLM-5.x on Z.AI has no Off; Low is its least
// (live 2026-12-01: glm-5.3-flash "Explain visually" took 5.6 s at Low against 46.4 s at its default Max).
test("thinking off on a model without Off uses its lowest level, not its default", async () => {
  const h = await withProfile({ probe: { levels: ["low", "high", "max"], off: false, def: "max" } });
  const p = h.run('(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal, { thinking: "off" })); })()');
  await tick(); h.calls[0].resolve(sse(""));
  await p;
  assert.deepEqual(h.calls[0].body.chat_template_kwargs, { reasoning_effort: "low" });
});

test("a saved level the model no longer offers is not sent", async () => {
  const h = await withProfile({ ...PROBED, level: "medium" });
  const p = h.run('(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal)); })()');
  await tick(); h.calls[0].resolve(sse(""));
  await p;
  assert.equal(h.calls[0].body.chat_template_kwargs, undefined);
});

test("a server that rejects chat_template_kwargs gets the request again without them, and remembers", async () => {
  const h = await withProfile({ ...PROBED, level: "low" });
  const send = () => h.run('(async () => { for await (const d of chatStream({ messages: [] }, new AbortController().signal)); })()');
  const first = send();
  await tick(); h.calls[0].resolve(new Response('{"error":{"message":"Unrecognized request argument supplied: chat_template_kwargs"}}', { status: 400 }));
  await tick(); h.calls[1].resolve(sse(""));
  await first;
  const second = send();
  await tick(); h.calls[2].resolve(sse(""));
  await second;
  assert.deepEqual(h.calls.map(c => c.body.chat_template_kwargs), [{ reasoning_effort: "low" }, undefined, undefined]);
});

// ---- headroom (Off 0, Low 8,000, High 32,000, Max 96,000, unknown 32,000)
for (const [name, profile, opts, expected] of [
  ["Off", { ...PROBED, level: "off" }, "{}", 0],
  ["Low", { ...PROBED, level: "low" }, "{}", 8000],
  ["High", { ...PROBED, level: "high" }, "{}", 32000],
  ["Max", { ...PROBED, level: "max" }, "{}", 96000],
  ["Default uses the matched level (High)", PROBED, "{}", 32000],
  ["Default on a server whose default is Max", { probe: { ...PROBED.probe, def: "max" } }, "{}", 96000],
  ["Default on an unprobed server", {}, "{}", 32000],
  ["a request override beats the profile", { ...PROBED, level: "low" }, '{ level: "max" }', 96000],
  ["an edited level value wins", { ...PROBED, level: "max", headroom: { max: 50000 } }, "{}", 50000],
  ["a level without a default value", { probe: { levels: ["on"], off: true, def: null }, level: "on" }, "{}", 32000],
]) test(`reasoning headroom: ${name}`, async () => {
  const h = await withProfile(profile);
  assert.equal(h.run(`reasoningHeadroom(cfg.selection, ${opts})`), expected);
});

test("a stream that ends inside reasoning explains which headroom was used and how to raise it", async () => {
  const h = await withProfile({ ...PROBED, level: "low" });
  const result = h.run('streamChat([], 5000, $("sumBody"), new AbortController().signal).then(() => "", e => e.message)');
  await tick();
  assert.equal(h.calls[0].body.max_tokens, 13000, "answer budget plus Low's 8,000 tokens");
  h.calls[0].resolve(sse('data: {"choices":[{"delta":{"reasoning_content":"thinking..."},"finish_reason":"length"}]}\n\n'));
  const message = await result;
  assert.match(message, /hidden reasoning/);
  assert.match(message, /8,000 extra thinking headroom/);
  assert.match(message, /raise.*headroom/i);
});
