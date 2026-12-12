// The OpenAI Responses adapter (llm-responses.js) through LM Studio's /v1/responses route: where requests go, what they
// carry, and how each stream maps to chatStream deltas. Streams follow OpenAI's API reference
// (Responses streaming events; tests/fixtures/responses-stream.cjs); LM Studio's API shapes are from lmstudio-ai/docs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const frames = require("../fixtures/responses-stream.cjs");
const v1models = require("../fixtures/lmstudio-v1-models.json"); // GET /api/v1/models, shape of lmstudio-ai/docs 2_rest/list.md

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const sse = text => new Response(text, { headers: { "content-type": "text/event-stream" } });
const QWEN = "tarn2.4-30b-a3b-vision", REQ = '{ messages: [{ role: "user", content: "Question" }], max_tokens: 100 }';

// An LM Studio server at localhost:1234: its REST model list, and `answer` (an SSE text or a Response) on /v1/responses.
async function lmstudio(answer = frames.TEXT, model = QWEN) {
  const seen = [];
  const h = panel({ stored: { endpoint: "http://localhost:1234", model, rememberHistory: false }, route: (url, options) => {
    if (new URL(url).pathname === "/api/v1/models") return Response.json(v1models);
    if (!url.endsWith("/v1/responses")) return new Response("", { status: 404 });
    seen.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    if (typeof answer === "function") return answer();
    return typeof answer === "string" ? sse(answer) : answer;
  } });
  await h.run("loadCfg()");
  await h.run('saveCfg({ connections: cfg.connections.map(c => ({ ...c, engine: "lmstudio" })) })');
  await h.run("ensureLevels(cfg.selection)");
  return { h, seen };
}
// every delta of one chatStream call, or { error } with what the thrown error carries
const ask = (h, opts = '{ level: "on" }', req = REQ) => h.run(`(async () => {
  const out = [];
  try { for await (const d of chatStream(${req}, new AbortController().signal, ${opts})) out.push(d); }
  catch (e) { out.push({ error: { message: e.message, status: e.status, overflow: e.overflow, network: e.network } }); }
  return out;
})()`).then(plain);
const text = (out, key = "c") => out.map(d => d[key] || "").join("");

// ---- LM Studio's reasoning options ----
// LM Studio docs (2_rest/list.md): capabilities.reasoning lists allowed_options from off/on/low/medium/high and the default;
// a model without reasoning settings has no reasoning object.
for (const [model, expected] of [
  [QWEN, { levels: ["on"], off: true, def: "on" }],
  ["kestrel/kestrel-20b", { levels: ["low", "medium", "high"], off: false, def: "medium" }],
  ["lark-3-12b-it-qat@q4_1", { levels: [], off: false, def: null }],
]) test(`LM Studio levels for ${model} come from GET /api/v1/models`, async () => {
  const { h } = await lmstudio(frames.TEXT, model);
  assert.deepEqual(plain(h.run("levelInfo(cfg.selection)")), expected);
});

test("the level selector offers LM Studio's options", async () => {
  const { h } = await lmstudio();
  h.run("renderReasoning()");
  // the mock element keeps every render's options, so the last render is the tail
  assert.deepEqual(h.node("thinkLevel").children.slice(-3).map(o => [o.value, o.textContent]), [["", "Default (On)"], ["off", "Off"], ["on", "On"]]);
  assert.equal(h.node("thinkWrap").hidden, false);
});

// ---- where an LM Studio request goes ----
// LM Studio documents its reasoning setting on /v1/responses (reasoning.effort), not on chat
// completions, so a chosen level goes there and Default keeps today's chat completions request.
test("Default stays on chat completions; a chosen level goes to /v1/responses with reasoning.effort", async () => {
  const { h, seen } = await lmstudio();
  const plainAsk = ask(h, "{}");
  await tick();
  h.calls[0].resolve(sse('data: {"choices":[{"delta":{"content":"chat"}}]}\n\ndata: [DONE]\n\n'));
  assert.equal(text(await plainAsk), "chat");
  assert.equal(seen.length, 0);
  for (const level of ["off", "on"]) await ask(h, `{ level: ${JSON.stringify(level)} }`);
  assert.equal(h.calls.length, 1, "no further chat completions");
  assert.deepEqual(seen.map(s => [s.url, s.body.reasoning]), [["http://localhost:1234/v1/responses", { effort: "off" }], ["http://localhost:1234/v1/responses", { effort: "on" }]]);
});

test("a saved level takes the /v1/responses route too, and the answer says it came from this machine", async () => {
  const { h, seen } = await lmstudio();
  await h.run('saveProfile(cfg.selection, { level: "off" })');
  const out = await ask(h, "{}");
  assert.equal(seen[0].body.reasoning.effort, "off");
  assert.equal(out[0].via.local, true);
});

// OpenAI API reference (responses create): instructions, input message items with input_text / output_text / input_image,
// stream, store, max_output_tokens
test("the request carries instructions, input items, the output cap and the profile temperature", async () => {
  const { h, seen } = await lmstudio();
  await h.run('saveCfg({ temperature: "0.3" })');
  await ask(h, '{ level: "on" }', `{ max_tokens: 900, messages: [
    { role: "system", content: "Use the sources." },
    { role: "user", content: [{ type: "text", text: "[S1] Page" }, { type: "image_url", image_url: { url: "data:image/png;base64,AAAA", detail: "high" } }] },
    { role: "assistant", content: "Earlier answer" },
    { role: "user", content: "Question" }] }`);
  assert.deepEqual(seen[0].body, {
    model: QWEN, instructions: "Use the sources.", stream: true, store: false, max_output_tokens: 900, temperature: 0.3, reasoning: { effort: "on" },
    input: [
      { type: "message", role: "user", content: [{ type: "input_text", text: "[S1] Page" }, { type: "input_image", image_url: "data:image/png;base64,AAAA" }] },
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "Earlier answer" }] },
      { type: "message", role: "user", content: [{ type: "input_text", text: "Question" }] },
    ],
  });
  assert.equal(seen[0].headers["Content-Type"], "application/json");
});

test("a JSON schema request asks for text.format json_schema", async () => {
  const { h, seen } = await lmstudio();
  await ask(h, '{ level: "on", responseFormat: { type: "object", properties: { a: { type: "string" } } } }');
  // OpenAI API reference (responses create, text.format): type json_schema with a name, strict and the schema
  assert.deepEqual(seen[0].body.text, { format: { type: "json_schema", name: "result", strict: true, schema: { type: "object", properties: { a: { type: "string" } } } } });
});

// ---- the stream ----
test("text deltas, then finish and usage from response.completed", async () => {
  const { h } = await lmstudio(frames.TEXT);
  const out = await ask(h);
  assert.equal(text(out), "ok");
  assert.deepEqual(out.at(-1).fin, "stop");
  assert.deepEqual(out.at(-1).usage, { prompt_tokens: 2, completion_tokens: 1 });
  assert.ok(out[0].via, "the first yield names where the answer came from");
});

test("reasoning summary deltas are thinking, and the finished summary item does not repeat them", async () => {
  const { h } = await lmstudio(frames.REASONING);
  const out = await ask(h);
  assert.equal(text(out, "r"), frames.SUMMARY);
  assert.equal(text(out), "At 06:12.");
  assert.equal(out.at(-1).fin, "stop");
});

test("a reply sent whole in data-only frames is read", async () => {
  const { h } = await lmstudio(frames.DATA_ONLY);
  const out = await ask(h);
  assert.equal(text(out), "RIG-OK");
  assert.deepEqual(out.at(-1).usage, { prompt_tokens: 1200, completion_tokens: 12 });
});

test("a refusal item is shown as the answer and ends as content_filter", async () => {
  const { h } = await lmstudio(frames.REFUSAL);
  const out = await ask(h);
  assert.equal(text(out), frames.REFUSAL_TEXT);
  assert.equal(out.at(-1).fin, "content_filter");
});

test("a response the content filter cut ends as content_filter", async () => {
  const { h } = await lmstudio(frames.FILTERED);
  const out = await ask(h);
  assert.equal(text(out), "Part");
  assert.equal(out.at(-1).fin, "content_filter");
});

// OpenAI API reference: incomplete_details.reason max_output_tokens; usage input_tokens (cached ones included),
// input_tokens_details { cached_tokens, cache_write_tokens }, output_tokens_details.reasoning_tokens
test("a response cut at the output cap ends as length and reports reasoning and cache tokens", async () => {
  const { h } = await lmstudio(frames.CUT);
  const out = await ask(h);
  assert.equal(out.at(-1).fin, "length");
  assert.deepEqual(out.at(-1).usage, { prompt_tokens: 96, completion_tokens: 1210, reasoning_tokens: 958, prompt_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 } });
});

// ---- failures: each stream failure code gets the status the backend refuses the same request with up front ----
test("an error event for an over-long prompt is a 400 with an overflow", async () => {
  const { h } = await lmstudio(frames.CONTEXT_ERROR);
  const { error } = (await ask(h)).at(-1);
  assert.equal(error.status, 400);
  assert.deepEqual(error.overflow, { limit: null, requested: null });
  assert.match(error.message, /^400: Your input exceeds the context window of this model/);
});

test("response.failed with a rate-limit code is a 429; any other code is a 500", async () => {
  for (const [stream, status, message] of [[frames.RATE_FAILED, 429, "429: Rate limit reached for gpt-9-atlas. Please try again in 11.054s."], [frames.SERVER_FAILED, 500, "500: The server had an error processing your request."]]) {
    const { h } = await lmstudio(stream);
    const { error } = (await ask(h)).at(-1);
    assert.deepEqual([error.status, error.message], [status, message]);
  }
});

test("a stream that ends without a terminal event is a failure after the text it did send", async () => {
  const { h } = await lmstudio(frames.DROPPED);
  const out = await ask(h);
  assert.equal(text(out), "Half");
  assert.equal(out.at(-1).error.status, 500);
});

test("HTTP errors carry status, detail, overflow and Retry-After; an unreachable server is a network error", async () => {
  const body = '{"error":{"message":"The model has crashed without additional information. (Exit code: 1)"}}';
  const { h } = await lmstudio(() => new Response(body, { status: 503, headers: { "Retry-After": "7" } }));
  const { error } = (await ask(h)).at(-1);
  assert.deepEqual([error.status, error.message], [503, `503: ${body} — retry in 7 s`]);
  const down = await lmstudio(() => { throw new TypeError("Failed to fetch"); });
  assert.equal((await ask(down.h)).at(-1).error.network, true);
});
