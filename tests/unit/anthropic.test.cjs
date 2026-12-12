// The Anthropic Messages adapter (llm-anthropic.js) with an API key: the model list, the request, thinking per model and
// the stream mapping. Streams and shapes are Anthropic's documented ones (tests/fixtures).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const stream = require("../fixtures/anthropic-stream.cjs");
const models = require("../fixtures/anthropic-models.json");

const plain = value => JSON.parse(JSON.stringify(value));
const sse = text => new Response(text, { headers: { "content-type": "text/event-stream" } });
const BASE = "https://api.anthropic.com/v1", PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
const REQ = '{ messages: [{ role: "user", content: "Question" }], max_tokens: 37000 }';

// An Anthropic connection with a key and the fixture's models; `answer` (SSE text, a Response or a function) on /v1/messages
async function anthropic(answer = stream.BASIC, model = "claude-heron-7-5") {
  const seen = [];
  const h = panel({ stored: { rememberHistory: false }, route: (url, options) => {
    if (url.startsWith("data:")) return fetch(url);
    seen.push({ url, headers: options.headers, body: options.body && JSON.parse(options.body) });
    if (url === BASE + "/models?limit=1000") return Response.json(models);
    if (url !== BASE + "/messages") return new Response("", { status: 404 });
    return typeof answer === "function" ? answer() : typeof answer === "string" ? sse(answer) : answer;
  } });
  h.ctx.createImageBitmap = async () => ({ width: 1, height: 1, close() {} }); // the browser decodes images; the tests' are 1 px
  await h.run("loadCfg()");
  await h.run(`(async () => {
    const conn = newConnection("anthropic", ${JSON.stringify(BASE)}, { name: "Anthropic" });
    await saveCfg({ connections: [conn] }); await saveSecret(conn.id, "sk-ant-test");
    await refreshModels(conn); await selectModel(conn.id, ${JSON.stringify(model)});
  })()`);
  seen.length = 0;
  return { h, seen };
}
const ask = (h, opts = "{}", req = REQ) => h.run(`(async () => {
  const out = [];
  try { for await (const d of chatStream(${req}, new AbortController().signal, ${opts})) out.push(d); }
  catch (e) { out.push({ error: { message: e.message, status: e.status, overflow: e.overflow, retryAfter: e.retryAfter, network: e.network } }); }
  return out;
})()`).then(plain);
const text = (out, key = "c") => out.map(d => d[key] || "").join("");

test("Anthropic is offered in the hosted connection list with its API base", async () => {
  const { h } = await anthropic();
  assert.deepEqual(plain(h.run("HOSTED.anthropic")), { kind: "anthropic", name: "Anthropic", base: BASE });
});

// ---- models: GET /v1/models (platform.claude.com, api/models/list) ----
test("the model list reads windows, output caps, image input, thinking types and effort levels", async () => {
  const { h } = await anthropic();
  const listed = plain(h.run("modelsOf(cfg.selection.connectionId)"));
  // tests/fixtures/anthropic-models.json: 14 models, newest first; the two 6.5 models have the smaller window
  assert.deepEqual(listed.map(m => m.id), ["claude-wren-7-2", "claude-moth-7-5", "claude-lark-7-5", "claude-heron-7-5", "claude-wren-7-1", "claude-heron-7", "claude-lark-7", "claude-wren-7", "claude-heron-6-8", "claude-heron-6-7", "claude-lark-6-6", "claude-heron-6-6", "claude-heron-6-5-20260203", "claude-moth-6-5-20260115"]);
  assert.deepEqual(listed.filter(m => /heron-7-5|6-5/.test(m.id)).map(m => [m.id, m.name, m.ctx, m.maxOut, m.vision, m.line, m.expires]), [["claude-heron-7-5", "Claude Heron 7.5", 1000000, 128000, true, "heron", undefined],
    ["claude-heron-6-5-20260203", "Claude Heron 6.5", 200000, 64000, true, "heron", "2027-03-15T20:00:00Z"], ["claude-moth-6-5-20260115", "Claude Moth 6.5", 200000, 64000, true, "moth", undefined]]);
  const info = id => plain(h.run(`levelInfo({ connectionId: cfg.selection.connectionId, model: ${JSON.stringify(id)} })`));
  // the list names no default effort, so none is claimed for a model that thinks on its own
  assert.deepEqual(info("claude-heron-7-5"), { levels: ["low", "medium", "high", "xhigh", "max"], off: false, def: null }, "always thinks");
  assert.deepEqual(info("claude-lark-7-5"), { levels: ["low", "medium", "high", "xhigh", "max"], off: true, def: null });
  assert.deepEqual(info("claude-heron-6-5-20260203"), { levels: ["low", "medium", "high"], off: true, def: "off" }, "6.5 thinks only when asked");
  assert.deepEqual(info("claude-moth-6-5-20260115"), { levels: ["on"], off: true, def: "off" }, "a budget switch without effort levels");
  assert.deepEqual(plain(h.run("modelInfo(cfg.selection)")), { contextTokens: 1000000, vision: true, thinking: "always", local: false, free: false });
});

test("the model list request sends the key as x-api-key with the API version", async () => {
  const { h, seen } = await anthropic();
  await h.run("refreshModels(connectionOf(cfg.selection.connectionId))");
  assert.equal(seen[0].url, BASE + "/models?limit=1000");
  assert.deepEqual([seen[0].headers["x-api-key"], seen[0].headers["anthropic-version"], "Authorization" in seen[0].headers], ["sk-ant-test", "2023-06-01", false]);
});

// ---- the request ----
// platform.claude.com api/messages: x-api-key, anthropic-version; system as text blocks; images as base64 sources.
// A browser sends anthropic-dangerous-direct-browser-access.
test("the request goes to /v1/messages with the key, the browser-access header, system blocks and base64 images", async () => {
  const { h, seen } = await anthropic();
  await ask(h, "{}", `{ max_tokens: 37000, messages: [
    { role: "system", content: "Use the sources." },
    { role: "user", content: [{ type: "text", text: "[S1] Page" }, { type: "image_url", image_url: { url: "data:image/png;base64,${PNG}", detail: "high" } }] },
    { role: "assistant", content: "Earlier answer" },
    { role: "user", content: "Question" }] }`);
  assert.equal(seen[0].url, BASE + "/messages");
  assert.deepEqual(plain(seen[0].headers), { "Content-Type": "application/json", "x-api-key": "sk-ant-test", "anthropic-version": "2023-06-01", "anthropic-dangerous-direct-browser-access": "true" });
  assert.deepEqual(seen[0].body, {
    model: "claude-heron-7-5", max_tokens: 37000, stream: true,
    system: [{ type: "text", text: "Use the sources." }],
    messages: [
      { role: "user", content: [{ type: "text", text: "[S1] Page" }, { type: "image", source: { type: "base64", media_type: "image/png", data: PNG } }] },
      { role: "assistant", content: "Earlier answer" },
      { role: "user", content: "Question" },
    ],
    thinking: { type: "adaptive", display: "summarized" },
  });
});

// Thinking per model (platform.claude.com build-with-claude/thinking and extended-thinking): adaptive models stream their
// reasoning only with display "summarized" (default "omitted" on Claude 5) and take an effort in output_config; Lark 7.5
// turns off with between_tools; older models think with a budget below max_tokens and at least 1,024, otherwise thinking
// is disabled; the request never exceeds max output.
const THINKING = [
  ["claude-heron-7-5", "", 37000, { thinking: { type: "adaptive", display: "summarized" } }],
  ["claude-heron-7-5", "max", 37000, { thinking: { type: "adaptive", display: "summarized" }, output_config: { effort: "max" } }],
  ["claude-lark-7-5", "off", 5000, { thinking: { type: "between_tools" } }],
  ["claude-heron-6-5-20260203", "", 5000, {}],
  ["claude-heron-6-5-20260203", "low", 13000, { thinking: { type: "enabled", budget_tokens: 8000 }, output_config: { effort: "low" } }],
  ["claude-moth-6-5-20260115", "on", 37000, { thinking: { type: "enabled", budget_tokens: 32000 } }],
  ["claude-moth-6-5-20260115", "on", 900, { thinking: { type: "disabled" } }],
  ["claude-moth-6-5-20260115", "off", 5000, { thinking: { type: "disabled" } }],
];
for (const [model, level, max, expected] of THINKING) test(`thinking for ${model} at ${level || "Default"} with ${max} tokens`, async () => {
  const { h, seen } = await anthropic(stream.BASIC, model);
  await ask(h, `{ level: ${JSON.stringify(level)} }`, `{ messages: [{ role: "user", content: "Q" }], max_tokens: ${max} }`);
  const { thinking, output_config } = seen[0].body;
  assert.deepEqual({ ...(thinking && { thinking }), ...(output_config && { output_config }) }, expected);
});

test("max_tokens is capped at the model's output limit", async () => {
  const { h, seen } = await anthropic(stream.BASIC, "claude-moth-6-5-20260115");
  await ask(h, "{}", '{ messages: [{ role: "user", content: "Q" }], max_tokens: 101000 }');
  assert.equal(seen[0].body.max_tokens, 64000);
});

test("a JSON schema request asks for output_config.format", async () => {
  const { h, seen } = await anthropic(stream.BASIC, "claude-heron-7-5");
  await ask(h, '{ level: "low", responseFormat: { type: "object" } }');
  // platform.claude.com structured outputs: output_config.format { type: "json_schema", schema } beside the effort
  assert.deepEqual(seen[0].body.output_config, { effort: "low", format: { type: "json_schema", schema: { type: "object" } } });
});

// ---- the stream ----
test("text deltas, the stop reason and usage from message_start and message_delta (streaming docs, basic example)", async () => {
  const { h } = await anthropic(stream.BASIC);
  const out = await ask(h);
  assert.equal(text(out), "Calm seas.");
  assert.equal(out.at(-1).fin, "stop");
  assert.deepEqual(out.at(-1).usage, { prompt_tokens: 31, completion_tokens: 9, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } });
  assert.equal(out[0].via.local, false);
});

test("thinking deltas are reasoning; the signature is not text (thinking docs, summarized trace)", async () => {
  const { h } = await anthropic(stream.THINKING);
  const out = await ask(h);
  assert.equal(text(out, "r"), stream.THOUGHT.join(""));
  assert.equal(text(out), "High water comes **12 h 25 min** apart at Kelder.");
  assert.equal(out.at(-1).usage, undefined, "this trace reports no usage");
});

test("cache reads and writes count in the prompt total (prompt-caching docs: total = read + creation + input_tokens)", async () => {
  const { h } = await anthropic(stream.CACHED);
  const out = await ask(h);
  assert.deepEqual(out.at(-1).usage, { prompt_tokens: 80042, completion_tokens: 26, prompt_tokens_details: { cached_tokens: 80000, cache_write_tokens: 0 } });
});

// api/messages StopReason: pause_turn and a full context window stop short of an answer, so they
// end like the output cap
for (const [reason, fin] of [["end_turn", "stop"], ["stop_sequence", "stop"], ["max_tokens", "length"], ["model_context_window_exceeded", "length"], ["pause_turn", "length"], ["refusal", "content_filter"]])
  test(`stop reason ${reason} finishes as ${fin}`, async () => {
    const { h } = await anthropic(stream.STOPPED(reason));
    assert.equal((await ask(h)).at(-1).fin, fin);
  });

test("an error event in the stream is a 529 that the fallback chain treats as overloaded", async () => {
  const { h } = await anthropic(stream.OVERLOADED);
  const { error } = (await ask(h)).at(-1);
  assert.deepEqual([error.status, error.message], [529, "529: Overloaded"]);
});

test("a stream that ends before message_stop is a failure", async () => {
  const { h } = await anthropic(stream.DROPPED);
  const out = await ask(h);
  assert.equal(text(out), "Half");
  assert.equal(out.at(-1).error.status, 500);
});

test("HTTP errors carry status, Retry-After and the parsed prompt-too-long overflow", async () => {
  const tooLong = stream.errorBody("invalid_request_error", "prompt is too long: 250000 tokens > 200000 maximum");
  const { h } = await anthropic(() => new Response(tooLong, { status: 400 }));
  const { error } = (await ask(h)).at(-1);
  assert.deepEqual([error.status, error.overflow], [400, { limit: 200000, requested: 250000 }]);
  const busy = await anthropic(() => new Response(stream.errorBody("rate_limit_error", "Number of request tokens has exceeded your per-minute rate limit"), { status: 429, headers: { "retry-after": "20" } }));
  const limited = (await ask(busy.h)).at(-1).error;
  assert.deepEqual([limited.status, limited.retryAfter], [429, 20]);
});
