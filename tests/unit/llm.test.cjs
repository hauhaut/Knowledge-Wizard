// Protocol tests for chatStream: each mock replays a stream shape from the provider's own docs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const sse = (...chunks) => new Response(chunks.map(c => "data: " + (typeof c === "string" ? c : JSON.stringify(c)) + "\n\n").join(""), { headers: { "content-type": "text/event-stream" } });
const delta = (d, extra = {}) => ({ choices: [{ delta: d, finish_reason: null }], ...extra });

// Runs chatStream to completion against the pending request(s) the test answers through h.calls.
async function stream(h, answer, opts = "{}", req = '{ messages: [{ role: "user", content: "Question" }], max_tokens: 100 }') {
  const pending = h.run(`(async () => { const out = []; for await (const d of chatStream(${req}, new AbortController().signal, ${opts})) out.push(d); return out; })()`);
  await tick();
  await answer(h.calls);
  return plain(await pending);
}
async function loaded(options) { const h = panel(options); await h.run("loadCfg()"); return h; }

// ---- overflow parsing: real error strings from each engine's source or docs ----
const OVERFLOWS = [
  // OpenAI docs, error code context_length_exceeded (prompt + completion)
  ["OpenAI", '{"error":{"message":"This model\'s maximum context length is 8192 tokens. However, you requested 8500 tokens (4500 in the messages, 4000 in the completion). Please reduce the length of the messages or completion.","type":"invalid_request_error","param":"messages","code":"context_length_exceeded"}}', { limit: 8192, requested: 8500 }],
  ["OpenAI, input only", '{"error":{"message":"This model\'s maximum context length is 128000 tokens. However, your messages resulted in 200000 tokens. Please reduce the length of the messages.","code":"context_length_exceeded"}}', { limit: 128000, requested: 200000 }],
  // OpenRouter docs (errors and debugging): "about" precedes the estimate
  ["OpenRouter", '{"error":{"message":"This endpoint\'s maximum context length is 131072 tokens. However, you requested about 140000 tokens (100000 of text input, 40000 in the output). Please reduce the length of either one, or use the \\"middle-out\\" transform to compress your prompt automatically.","code":400}}', { limit: 131072, requested: 140000 }],
  // vLLM v1 input_processor._validate_prompt_len, and the pre-v1 serving_engine wording shared with OpenAI
  ["vLLM v1", '{"object":"error","message":"The decoder prompt (length 150000) is longer than the maximum model length of 131072. Make sure that `max_model_len` is no smaller than the number of text tokens.","type":"BadRequestError","param":null,"code":400}', { limit: 131072, requested: 150000 }],
  ["vLLM prompt plus output", '{"object":"error","message":"The decoder prompt (length 131072) plus the number of requested output tokens (at least 1) is longer than the maximum model length of 131072. Make sure that `max_model_len` is no smaller than the number of text tokens (prompt + requested output tokens).","code":400}', { limit: 131072, requested: 131072 }],
  ["vLLM pre-v1", '{"object":"error","message":"This model\'s maximum context length is 32768 tokens. However, you requested 40000 tokens (30000 in the messages, 10000 in the completion). Please reduce the length of the messages or completion.","type":"BadRequestError","code":400}', { limit: 32768, requested: 40000 }],
  // SGLang tokenizer_manager.py: total check and input check
  ["SGLang total", "Requested token count exceeds the model's maximum context length of 131072 tokens. You requested a total of 140000 tokens: 100000 tokens from the input messages and 40000 tokens for the completion. Please reduce the number of tokens in the input messages or the completion to fit within the limit.", { limit: 131072, requested: 140000 }],
  ["SGLang input", "The input (150000 tokens) is longer than the model's context length (131072 tokens).", { limit: 131072, requested: 150000 }],
  // llama.cpp server-task.cpp: n_prompt_tokens and n_ctx ride in the error object
  ["llama.cpp", '{"error":{"code":400,"message":"request (150000 tokens) exceeds the available context size (131072 tokens), try increasing it","type":"exceed_context_size_error","n_prompt_tokens":150000,"n_ctx":131072}}', { limit: 131072, requested: 150000 }],
  // Z.AI coding endpoint, captured live 2026-11-30 with an oversized prompt: it reports no numbers
  ["Z.AI", '{"error":{"code":"1261","message":"Prompt exceeds max length"}}', { limit: null, requested: null }],
  ["OpenAI window wording", '{"error":{"message":"Your input exceeds the context window of this model. Please adjust your input and try again.","code":"context_length_exceeded"}}', { limit: null, requested: null }],
];
for (const [engine, detail, expected] of OVERFLOWS) test(`overflow errors from ${engine} carry the parsed limits`, async () => {
  const h = await loaded();
  assert.deepEqual(plain(h.run(`parseOverflow(${JSON.stringify(detail)})`)), expected);
});

test("errors that are not context overflows carry no overflow", async () => {
  const h = await loaded();
  for (const detail of ['{"error":{"message":"Invalid API key","code":401}}', "model not found", "Rate limit reached for gpt-4 on tokens per min (TPM): Limit 30000, Used 25000, Requested 10000."])
    assert.equal(h.run(`parseOverflow(${JSON.stringify(detail)})`), null, detail);
});

test("HTTP errors carry status, detail, parsed overflow and Retry-After", async () => {
  const h = await loaded();
  const detail = OVERFLOWS[0][1];
  const outcome = h.run('chatStream({ messages: [] }, new AbortController().signal).next().then(() => null, e => ({ status: e.status, detail: e.detail, overflow: e.overflow, retryAfter: e.retryAfter, message: e.message }))');
  await tick();
  h.calls[0].resolve(new Response(detail, { status: 400, headers: { "Retry-After": "12" } }));
  const error = plain(await outcome);
  assert.deepEqual([error.status, error.detail, error.overflow, error.retryAfter], [400, detail, { limit: 8192, requested: 8500 }, 12]);
  assert.match(error.message, /^400: /);
});

test("a server that echoes the request's key in its error does not get the key shown", async () => {
  const h = await loaded();
  h.run('secrets[cfg.selection.connectionId] = { apiKey: "sk-echoed-1234567890" }');
  const outcome = h.run('chatStream({ messages: [] }, new AbortController().signal).next().then(() => null, e => ({ detail: e.detail, message: e.message }))');
  await tick();
  assert.equal(h.calls[0].headers.Authorization, "Bearer sk-echoed-1234567890", "the request did carry the key");
  h.calls[0].resolve(new Response("Unauthorized. Received headers: Authorization: Bearer sk-echoed-1234567890", { status: 401 }));
  const error = plain(await outcome);
  assert.equal(JSON.stringify(error).includes("sk-echoed"), false, JSON.stringify(error));
  assert.match(error.message, /Bearer \[key\]/);
});

// ---- the OpenAI-chat stream ----
test("chunks normalize to {c, r, fin, usage} and the first yield names where the answer came from", async () => {
  const h = await loaded();
  const out = await stream(h, calls => calls[0].resolve(sse(
    delta({ role: "assistant" }), delta({ reasoning_content: "Think" }), delta({ content: "Answer" }),
    { choices: [{ delta: {}, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 12, completion_tokens: 7, completion_tokens_details: { reasoning_tokens: 3 } } },
    "[DONE]")));
  assert.deepEqual(out.map(d => [d.c, d.r, d.fin]), [[undefined, "Think", undefined], ["Answer", undefined, undefined], [undefined, undefined, "stop"], [undefined, undefined, undefined]]);
  assert.deepEqual(out.at(-1).usage, { prompt_tokens: 12, completion_tokens: 7, completion_tokens_details: { reasoning_tokens: 3 }, reasoning_tokens: 3 });
  const conn = plain(h.run("cfg.connections[0]"));
  assert.deepEqual(out[0].via, { connectionId: conn.id, model: "test-model", local: true, fallback: false });
  assert.ok(out.slice(1).every(d => !d.via), "via is on the first yield only");
});

test("reasoning arrives as reasoning_content, reasoning or OpenRouter reasoning_details, counted once", async () => {
  const h = await loaded();
  // OpenRouter docs (reasoning tokens): streaming deltas carry reasoning_details of type reasoning.text, reasoning.summary or reasoning.encrypted
  const out = await stream(h, calls => calls[0].resolve(sse(
    delta({ reasoning_content: "A" }), delta({ reasoning: "B" }),
    delta({ reasoning_details: [{ type: "reasoning.text", text: "C" }, { type: "reasoning.encrypted", data: "ZZZ" }] }),
    delta({ reasoning_details: [{ type: "reasoning.summary", summary: "D" }] }),
    delta({ reasoning: "E", reasoning_details: [{ type: "reasoning.text", text: "E" }] }),
    delta({ content: "Done" }))));
  assert.equal(out.map(d => d.r || "").join(""), "ABCDE");
  assert.equal(out.map(d => d.c || "").join(""), "Done");
});

test("usage carries OpenRouter cost, and the serving provider comes from OpenRouter metadata", async () => {
  const h = await loaded();
  // the serving provider is the chunk's provider, else openrouter_metadata's selected endpoint, else its last successful attempt
  const metadata = { endpoints: { available: [{ provider: "Other", selected: false }, { provider: "DeepInfra", selected: true }] } };
  const out = await stream(h, calls => calls[0].resolve(sse(
    delta({ content: "Hi" }, { openrouter_metadata: metadata }),
    { choices: [], usage: { prompt_tokens: 5, completion_tokens: 2, cost: 0.00042 } })));
  assert.equal(out.at(-1).usage.cost, 0.00042);
  assert.equal(out[0].via.provider, "DeepInfra");
  const direct = await stream(h, calls => calls[1].resolve(sse(delta({ content: "Hi" }, { provider: "Chutes" }))));
  assert.equal(direct[0].via.provider, "Chutes");
});

test("finish reasons normalize to stop, length, content_filter or error", async () => {
  const h = await loaded();
  for (const [wire, fin] of [["stop", "stop"], ["length", "length"], ["content_filter", "content_filter"], ["tool_calls", "stop"], ["function_call", "stop"], ["error", "error"]]) {
    const out = await stream(h, calls => calls.at(-1).resolve(sse({ choices: [{ delta: { content: "x" }, finish_reason: wire }] })));
    assert.equal(out.at(-1).fin, fin, wire);
  }
});

test("an error chunk in the stream becomes a thrown error with status and detail", async () => {
  const h = await loaded();
  // OpenRouter docs (errors): mid-stream errors arrive as a data event with an error object and finish_reason "error"
  const outcome = h.run('(async () => { try { for await (const d of chatStream({ messages: [] }, new AbortController().signal)); return null; } catch (e) { return { status: e.status, message: e.message }; } })()');
  await tick();
  h.calls[0].resolve(sse({ error: { code: 502, message: "Provider disconnected" }, choices: [{ delta: { content: "" }, finish_reason: "error" }] }));
  assert.deepEqual(plain(await outcome), { status: 502, message: "502: Provider disconnected" });
});

// ---- per-connection requests ----
test("a request goes to its connection with that connection's key, model and API path", async () => {
  const h = await loaded();
  await h.run(`(async () => {
    const local = cfg.connections[0], hosted = newConnection("openai", "https://api.example.test/v1", { name: "Example" });
    await saveCfg({ connections: [...cfg.connections, hosted] });
    await saveSecret(hosted.id, "hosted-key"); await saveSecret(local.id, "local-key");
    globalThis.ids = { local: local.id, hosted: hosted.id };
  })()`);
  const ids = plain(h.ctx.ids);
  await stream(h, calls => calls[0].resolve(sse(delta({ content: "a" }))));
  await stream(h, calls => calls[1].resolve(sse(delta({ content: "b" }))), `{ target: { connectionId: ${JSON.stringify(ids.hosted)}, model: "hosted-model" } }`);
  await stream(h, calls => calls[2].resolve(sse(delta({ content: "c" }))), "{}");
  assert.deepEqual(h.calls.map(c => [c.url, c.body.model, c.headers.Authorization]), [
    ["http://localhost:8000/v1/chat/completions", "test-model", "Bearer local-key"],
    ["https://api.example.test/v1/chat/completions", "hosted-model", "Bearer hosted-key"],
    ["http://localhost:8000/v1/chat/completions", "test-model", "Bearer local-key"],
  ]);
});

test("a server without a key gets no Authorization header", async () => {
  const h = await loaded();
  await stream(h, calls => calls[0].resolve(sse(delta({ content: "a" }))));
  assert.equal("Authorization" in h.calls[0].headers, false);
});

test("stream option fallbacks are remembered per connection and model", async () => {
  const h = await loaded({ stored: { endpoint: "http://localhost:8000", model: "model-a" } });
  await h.run(`(async () => { const other = newConnection("local", "http://localhost:9000"); await saveCfg({ connections: [...cfg.connections, other] }); globalThis.other = other.id; })()`);
  const target = (id, model) => `{ target: { connectionId: ${JSON.stringify(id)}, model: ${JSON.stringify(model)} } }`;
  const first = h.run("cfg.connections[0].id");
  // the server rejects continuous_usage_stats once for model-a, so model-a on this connection drops it for good
  await stream(h, calls => { calls[0].resolve(new Response("Unknown field stream_options.continuous_usage_stats", { status: 422 })); return tick().then(() => calls[1].resolve(sse(delta({ content: "a" })))); }, target(first, "model-a"));
  await stream(h, calls => calls[2].resolve(sse(delta({ content: "a" }))), target(first, "model-a"));
  await stream(h, calls => calls[3].resolve(sse(delta({ content: "b" }))), target(first, "model-b"));
  await stream(h, calls => calls[4].resolve(sse(delta({ content: "c" }))), target(h.ctx.other, "model-a"));
  assert.deepEqual(h.calls.map(c => c.body.stream_options), [
    { include_usage: true, continuous_usage_stats: true }, { include_usage: true }, { include_usage: true },
    { include_usage: true, continuous_usage_stats: true }, { include_usage: true, continuous_usage_stats: true },
  ]);
});

test("hosted APIs start without the vLLM-only continuous usage option", async () => {
  const h = await loaded();
  await h.run(`(async () => { const hosted = newConnection("openai", "https://api.example.test/v1"); await saveCfg({ connections: [...cfg.connections, hosted] }); globalThis.hosted = hosted.id; })()`);
  await stream(h, calls => calls[0].resolve(sse(delta({ content: "a" }))), `{ target: { connectionId: ${JSON.stringify(h.ctx.hosted)}, model: "m" } }`);
  assert.deepEqual(h.calls[0].body.stream_options, { include_usage: true });
});

test("each target uses its own profile temperature, and responseFormat becomes a JSON schema request", async () => {
  const h = await loaded();
  await h.run(`(async () => {
    const other = newConnection("local", "http://localhost:9000");
    await saveCfg({ temperature: "0.7", connections: [...cfg.connections, other], profiles: { ...cfg.profiles, [targetKey({ connectionId: other.id, model: "m" })]: { temperature: "0.2" } } });
    globalThis.other = other.id;
  })()`);
  await stream(h, calls => calls[0].resolve(sse(delta({ content: "{}" }))), '{ responseFormat: { type: "object", properties: { a: { type: "string" } } } }');
  await stream(h, calls => calls[1].resolve(sse(delta({ content: "{}" }))), `{ target: { connectionId: ${JSON.stringify(h.ctx.other)}, model: "m" } }`);
  assert.deepEqual(h.calls.map(c => c.body.temperature), [0.7, 0.2]);
  assert.deepEqual(h.calls[0].body.response_format, { type: "json_schema", json_schema: { name: "result", strict: true, schema: { type: "object", properties: { a: { type: "string" } } } } });
  assert.equal(h.calls[1].body.response_format, undefined);
});

test("local-only requests refuse a model that is not on this machine or network", async () => {
  const h = await loaded({ stored: { endpoint: "https://api.example.com", model: "m" } });
  const outcome = h.run('(async () => { try { for await (const d of chatStream({ messages: [] }, new AbortController().signal, { localOnly: true })); return "sent"; } catch (e) { return e.message; } })()');
  assert.match(await outcome, /local-only/);
  assert.equal(h.calls.length, 0, "nothing left the machine");
});
