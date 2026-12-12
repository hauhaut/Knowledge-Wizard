// Tool calls through the three adapters (chatStream's deltas as tools extend them): req.tools in the OpenAI function schema and tool turns
// in req.messages go out in each API's shape; a tool call comes back as { tool: { id, name, arguments } } and fin "tool_calls",
// and what a provider needs to see again with the tool result as { replay }. Streams are in the documented shapes, in
// tests/fixtures/tool-streams.cjs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const streams = require("../fixtures/tool-streams.cjs");
const v1models = require("../fixtures/lmstudio-v1-models.json");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const sse = text => new Response(text, { headers: { "content-type": "text/event-stream" } });
const TOOLS = [{ type: "function", function: { name: "get_weather", description: "Weather in a place", parameters: { type: "object", properties: { location: { type: "string" } }, required: ["location"] } } }];
const TURNS = [
  { role: "user", content: "Weather in Oslo and Bergen?" },
  { role: "assistant", content: "Checking.", reasoning_content: "Two calls.", tool_calls: [{ id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"location":"Oslo"}' } }] },
  { role: "tool", tool_call_id: "call_1", content: "Oslo: 4 °C" },
];
// every delta of one chatStream call, or { error } with what the error carries
const collect = (h, req, opts = "{}") => h.run(`(async () => {
  const out = [];
  try { for await (const d of chatStream(${req}, new AbortController().signal, ${opts})) out.push(d); }
  catch (e) { out.push({ error: { message: e.message, status: e.status, toolsRefused: e.toolsRefused } }); }
  return out;
})()`).then(plain);
const tools = out => out.filter(d => d.tool).map(d => d.tool);
const fin = out => out.find(d => d.fin)?.fin;
const REQ = `{ messages: [{ role: "user", content: "Weather?" }], max_tokens: 100, tools: ${JSON.stringify(TOOLS)} }`;

// a local OpenAI-compatible server (the loader's default 0.9.3 config), answering its one chat request with `text`
async function chatTool(text, req = REQ) {
  const h = panel();
  await h.run("loadCfg()");
  const out = collect(h, req);
  while (!h.calls.length) await tick();
  h.calls[0].resolve(sse(text));
  return { out: await out, body: h.calls[0].body, h };
}

// ---- OpenAI chat completions ----
test("a streamed tool call is put together from its fragments and ends as tool_calls", async () => {
  const { out } = await chatTool(streams.CHAT_TOOL);
  assert.deepEqual(tools(out), [{ id: "call_Qm7Tz2Wx9Lr4Hc8Vb1Np6Ks3", name: "get_weather", arguments: '{"location":"Wrenmouth quay"}' }]);
  assert.equal(fin(out), "tool_calls");
  assert.equal(out.map(d => d.c || "").join(""), "");
});

test("parallel calls are told apart by index, whatever order their fragments come in", async () => {
  const { out } = await chatTool(streams.CHAT_PARALLEL);
  assert.deepEqual(tools(out), [{ id: "call_a", name: "get_weather", arguments: '{"location":"Oslo"}' }, { id: "call_b", name: "get_time", arguments: '{"city":"Oslo"}' }]);
});

test("an id and a name in separate deltas make one call, and a repeated name is not appended", async () => {
  const { out } = await chatTool(streams.CHAT_SPLIT);
  assert.deepEqual(tools(out), [{ id: "call_split", name: "get_weather", arguments: '{"location":"Rome"}' }]);
});

test("a server that numbers every call 0 starts the next call with a new id", async () => {
  const { out } = await chatTool(streams.CHAT_ZERO);
  assert.deepEqual(tools(out).map(t => [t.id, t.arguments]), [["call_1", '{"location":"Oslo"}'], ["call_2", '{"location":"Bergen"}']]);
});

test("a call that finishes with stop is still a tool call", async () => {
  const { out } = await chatTool(streams.CHAT_STOP);
  assert.deepEqual([tools(out).length, fin(out)], [1, "tool_calls"]);
});

test("tools and tool turns go out in the chat shape; reasoning_content and replay stay off a server other than Z.AI", async () => {
  const { body } = await chatTool(streams.CHAT_TOOL, `{ messages: ${JSON.stringify(TURNS)}, max_tokens: 100, tools: ${JSON.stringify(TOOLS)} }`);
  assert.deepEqual(body.tools, TOOLS);
  assert.deepEqual(body.messages, [TURNS[0], { role: "assistant", content: "Checking.", tool_calls: TURNS[1].tool_calls }, TURNS[2]]);
});

test("with tool use over (tool_choice none) the tool turns stay and no tools are offered", async () => {
  const { body } = await chatTool(streams.CHAT_TOOL, `{ messages: ${JSON.stringify(TURNS)}, max_tokens: 100, tools: ${JSON.stringify(TOOLS)}, tool_choice: "none" }`);
  assert.deepEqual(["tools" in body, "tool_choice" in body, body.messages.length], [false, false, 3]);
});

// docs.z.ai thinking-mode: the reasoning of a tool-call turn goes back with it (interleaved thinking)
test("Z.AI: reasoning then a whole call; the call's reasoning goes back on its assistant turn", async () => {
  const h = panel({ stored: { rememberHistory: false } });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" }); await saveCfg({ connections: [conn] }); await saveSecret(conn.id, "zai-key"); await selectModel(conn.id, "glm-5.4"); })()`);
  const pending = collect(h, `{ messages: ${JSON.stringify(TURNS)}, max_tokens: 100, tools: ${JSON.stringify(TOOLS)} }`);
  while (!h.calls.length) await tick();
  h.calls[0].resolve(sse(streams.ZAI_TOOL));
  const out = await pending;
  assert.equal(out.map(d => d.r || "").join(""), "The question is about the weather at Kelder. get_weather can answer it.");
  assert.deepEqual(tools(out), [{ id: "call_-5170298346617710432", name: "get_weather", arguments: '{"city": "Kelder"}' }]);
  assert.deepEqual([fin(out), out.find(d => d.usage).usage.prompt_tokens], ["tool_calls", 214]);
  assert.deepEqual(h.calls[0].body.messages[1], { role: "assistant", content: "Checking.", tool_calls: TURNS[1].tool_calls, reasoning_content: "Two calls." });
});

// A server that cannot take tools says so; the error is marked, and no saved fallback is tried, since another model would not
// change what this server can do
for (const [name, refusal, kind] of [["llama.cpp without --jinja", streams.LLAMACPP_REFUSAL, "local"], ["Ollama", streams.OLLAMA_REFUSAL, "local"], ["OpenRouter", streams.OPENROUTER_REFUSAL, "openrouter"]]) test(`${name}'s refusal of tools is marked and does not fall back`, async () => {
  const h = panel({ stored: { rememberHistory: false } });
  await h.run("loadCfg()");
  await h.run(`(async () => {
    const conn = newConnection(${JSON.stringify(kind)}, ${JSON.stringify(kind === "local" ? "http://localhost:8080" : "https://openrouter.ai/api/v1")});
    const other = newConnection("local", "http://localhost:9000");
    await saveCfg({ connections: [conn, other], fallbacks: [{ connectionId: other.id, model: "spare" }] }); await selectModel(conn.id, "m");
  })()`);
  const pending = collect(h, REQ);
  while (!h.calls.length) await tick();
  h.calls[0].resolve(new Response(refusal.body, { status: refusal.status }));
  const [out] = await pending;
  assert.equal(out.error.toolsRefused, true, out.error.message);
  await tick();
  assert.equal(h.calls.length, 1, "no fallback request");
});

// ---- Anthropic Messages ----
async function anthropic(text, req = REQ, model = "claude-heron-7-5") {
  const seen = [];
  const h = panel({ stored: { rememberHistory: false }, route: (url, options) => {
    if (!url.endsWith("/messages")) return new Response("", { status: 404 });
    seen.push(JSON.parse(options.body));
    return sse(text);
  } });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = newConnection("anthropic", "https://api.anthropic.com/v1", { name: "Anthropic" }); await saveCfg({ connections: [conn] }); await saveSecret(conn.id, "sk-ant-test"); await selectModel(conn.id, ${JSON.stringify(model)}); })()`);
  return { out: await collect(h, req), body: seen[0] };
}

test("Anthropic: text before the call is answer text, the input fragments make the call, and every block is kept for the replay", async () => {
  const { out } = await anthropic(streams.ANTHROPIC_TOOL);
  assert.equal(out.map(d => d.c || "").join(""), "Let me look up the weather in Wrenmouth first.");
  assert.deepEqual(tools(out), [{ id: "toolu_01Pz4Kw8Rt2Lm6Vq9Hx3Cb7N", name: "get_weather", arguments: '{"location": "Wrenmouth quay"}' }]);
  assert.deepEqual(out.filter(d => d.replay).map(d => d.replay), [
    { type: "text", text: "Let me look up the weather in Wrenmouth first." },
    { type: "tool_use", id: "toolu_01Pz4Kw8Rt2Lm6Vq9Hx3Cb7N", name: "get_weather", input: { location: "Wrenmouth quay" } },
  ]);
  assert.equal(fin(out), "tool_calls");
});

test("Anthropic: a thinking block is replayed with its signature, before the tool_use it led to", async () => {
  const { out } = await anthropic(streams.ANTHROPIC_THINKING_TOOL);
  assert.deepEqual(out.filter(d => d.replay).map(d => d.replay), [
    { type: "thinking", thinking: "Only the tool knows the weather at Kelder, so I call it.", signature: "Vx2Lk9Qw4Rt7Hm1Zc5Nb8Pd" },
    { type: "tool_use", id: "toolu_01Ws5Jd9Qk2Tx7Lr4Mh8Gv3B", name: "get_weather", input: { location: "Kelder" } },
  ]);
});

// agents-and-tools/tool-use (define tools, handle tool calls): tools are name, description and input_schema; a tool result is a
// tool_result block in the user turn after the call; tool_choice "none" keeps the tools defined while the history holds tool blocks
test("Anthropic: tools, tool turns and a replay go out as Messages blocks", async () => {
  const replay = [{ type: "thinking", thinking: "Two calls.", signature: "sig" }, { type: "tool_use", id: "call_1", name: "get_weather", input: { location: "Oslo" } }];
  const turns = [TURNS[0], { ...TURNS[1], replay }, TURNS[2], { role: "assistant", content: "", tool_calls: [{ id: "toolu_2", type: "function", function: { name: "get_weather", arguments: '{"location":"Bergen"}' } }] }, { role: "tool", tool_call_id: "toolu_2", content: "Bergen: 6 °C" }];
  const { body } = await anthropic(streams.ANTHROPIC_TOOL, `{ messages: ${JSON.stringify(turns)}, max_tokens: 2000, tools: ${JSON.stringify(TOOLS)}, tool_choice: "none" }`);
  assert.deepEqual(body.tools, [{ name: "get_weather", description: "Weather in a place", input_schema: TOOLS[0].function.parameters }]);
  assert.deepEqual(body.tool_choice, { type: "none" });
  assert.deepEqual(body.messages, [
    { role: "user", content: "Weather in Oslo and Bergen?" },
    { role: "assistant", content: replay },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: "Oslo: 4 °C" }] },
    { role: "assistant", content: [{ type: "tool_use", id: "toolu_2", name: "get_weather", input: { location: "Bergen" } }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_2", content: "Bergen: 6 °C" }] },
  ]);
});

// ---- OpenAI Responses (LM Studio's /v1/responses with a level; the Codex route shares the adapter) ----
async function responses(text, req = REQ) {
  const seen = [];
  const h = panel({ stored: { endpoint: "http://localhost:1234", model: "tarn2.4-30b-a3b-vision", rememberHistory: false }, route: (url, options) => {
    if (new URL(url).pathname === "/api/v1/models") return Response.json(v1models);
    if (!url.endsWith("/v1/responses")) return new Response("", { status: 404 });
    seen.push(JSON.parse(options.body));
    return sse(text);
  } });
  await h.run("loadCfg()");
  await h.run('saveCfg({ connections: cfg.connections.map(c => ({ ...c, engine: "lmstudio" })) })');
  await h.run("ensureLevels(cfg.selection)");
  return { out: await collect(h, req, '{ level: "on" }'), body: seen[0] };
}

test("Responses: a function_call item becomes the call, and the turn's items are kept for the replay", async () => {
  const { out } = await responses(streams.RESPONSES_CALL);
  assert.deepEqual(tools(out), [{ id: "call_5Tx8Kq1Wm", name: "get_weather", arguments: '{"location":"Kelder harbour"}' }]);
  assert.deepEqual(out.filter(d => d.replay).map(d => d.replay), [{ type: "function_call", id: "fc_5Tx8Kq1Wm", call_id: "call_5Tx8Kq1Wm", name: "get_weather", arguments: '{"location":"Kelder harbour"}' }]);
  assert.equal(fin(out), "tool_calls");
});

test("Responses: a reasoning item is replayed exactly as returned, before its call", async () => {
  const { out } = await responses(streams.RESPONSES_REASONED_CALL);
  assert.deepEqual(out.filter(d => d.replay).map(d => d.replay.type), ["reasoning", "function_call"]);
  assert.deepEqual(out.find(d => d.replay).replay, streams.REASONING_ITEM);
});

// API reference (responses create): function tools are flat { type, name, description, parameters }; a call goes back as a
// function_call item and its result as function_call_output; a call without its own item id gets the id fc_<call id>
test("Responses: tools, tool turns and a replay go out as input items", async () => {
  const replay = [streams.REASONING_ITEM, { type: "function_call", id: "fc_1", call_id: "call_1", name: "get_weather", arguments: '{"location":"Oslo"}' }];
  const turns = [TURNS[0], { ...TURNS[1], replay }, TURNS[2], { role: "assistant", content: "", tool_calls: [{ id: "call_2", type: "function", function: { name: "get_weather", arguments: '{"location":"Bergen"}' } }] }, { role: "tool", tool_call_id: "call_2", content: "Bergen: 6 °C" }];
  const { body } = await responses(streams.RESPONSES_CALL, `{ messages: ${JSON.stringify(turns)}, max_tokens: 100, tools: ${JSON.stringify(TOOLS)}, tool_choice: "none" }`);
  assert.deepEqual(body.tools, [{ type: "function", name: "get_weather", description: "Weather in a place", parameters: TOOLS[0].function.parameters }]);
  assert.equal(body.tool_choice, "none");
  assert.deepEqual(body.input, [
    { type: "message", role: "user", content: [{ type: "input_text", text: "Weather in Oslo and Bergen?" }] },
    ...replay,
    { type: "function_call_output", call_id: "call_1", output: "Oslo: 4 °C" },
    { type: "function_call", id: "fc_2", call_id: "call_2", name: "get_weather", arguments: '{"location":"Bergen"}' },
    { type: "function_call_output", call_id: "call_2", output: "Bergen: 6 °C" },
  ]);
});
