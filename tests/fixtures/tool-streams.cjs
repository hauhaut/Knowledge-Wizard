// Tool-call streams in the shapes each provider documents (the pages cited below), with invented ids and content, never produced by
// Knowledge Wizard.
const chat = choice => ({ id: "chatcmpl-kw7Rq2", object: "chat.completion.chunk", created: 1781712000, model: "gpt-9.2-quill", choices: [{ index: 0, finish_reason: null, ...choice }] });
const sse = chunks => chunks.map(c => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n";

// OpenAI function calling guide (developers.openai.com/api/docs/guides/function-calling, "Streaming", Chat Completions): the
// first delta of a call carries its index, id, type and name with empty arguments; later deltas carry the index and argument
// fragments with id, name and type null; the last chunk says finish_reason "tool_calls".
const ARGS = ['{"', "loca", 'tion":"', "Wren", "mouth", " quay", '"}'];
const CHAT_TOOL = sse([
  chat({ delta: { role: "assistant", content: null, tool_calls: [{ index: 0, id: "call_Qm7Tz2Wx9Lr4Hc8Vb1Np6Ks3", type: "function", function: { name: "get_weather", arguments: "" } }] } }),
  ...ARGS.map(a => chat({ delta: { tool_calls: [{ index: 0, id: null, type: null, function: { name: null, arguments: a } }] } })),
  chat({ delta: {}, finish_reason: "tool_calls" }),
]);

// Two calls in one turn, told apart by index (the same guide: "index" orders parallel calls), their fragments interleaved
const CHAT_PARALLEL = sse([
  chat({ delta: { tool_calls: [{ index: 0, id: "call_a", type: "function", function: { name: "get_weather", arguments: "" } }, { index: 1, id: "call_b", type: "function", function: { name: "get_time", arguments: "" } }] } }),
  chat({ delta: { tool_calls: [{ index: 1, function: { arguments: '{"city":' } }, { index: 0, function: { arguments: '{"location":' } }] } }),
  chat({ delta: { tool_calls: [{ index: 0, function: { arguments: '"Oslo"}' } }, { index: 1, function: { arguments: '"Oslo"}' } }] } }),
  chat({ delta: {}, finish_reason: "tool_calls" }),
]);

// id and name arrive in separate deltas, and a server that repeats the name on a later delta must not build
// "get_weatherget_weather"
const CHAT_SPLIT = sse([
  chat({ delta: { tool_calls: [{ index: 0, id: "call_split" }] } }),
  chat({ delta: { tool_calls: [{ index: 0, function: { name: "get_weather" } }] } }),
  chat({ delta: { tool_calls: [{ index: 0, function: { name: "get_weather", arguments: '{"location":"Rome"}' } }] } }),
  chat({ delta: {}, finish_reason: "tool_calls" }),
]);

// servers that number every parallel call 0 (LAN Ollama, some /v1 servers) start the second call with another id at the
// same index
const CHAT_ZERO = sse([
  chat({ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"location":"Oslo"}' } }] } }),
  chat({ delta: { tool_calls: [{ index: 0, id: "call_2", type: "function", function: { name: "get_weather", arguments: '{"location":"Bergen"}' } }] } }),
  chat({ delta: {}, finish_reason: "tool_calls" }),
]);

// a server that sends complete tool_calls and still reports finish_reason "stop" (common on /v1 servers)
const CHAT_STOP = sse([
  chat({ delta: { tool_calls: [{ index: 0, id: "call_stop", type: "function", function: { name: "get_weather", arguments: '{"location":"Lima"}' } }] } }),
  chat({ delta: {}, finish_reason: "stop" }),
]);

// docs.z.ai guides/capabilities/function-calling and thinking-mode: with thinking on, reasoning_content streams first; without
// tool_stream the call arrives whole in one delta; usage comes in the last chunk
const ZAI_TOOL = sse([
  { id: "20261204kw0001", created: 1781712000, model: "glm-5.4", choices: [{ index: 0, delta: { role: "assistant", reasoning_content: "The question is about the weather at Kelder. " } }] },
  { id: "20261204kw0001", created: 1781712000, model: "glm-5.4", choices: [{ index: 0, delta: { reasoning_content: "get_weather can answer it." } }] },
  { id: "20261204kw0001", created: 1781712000, model: "glm-5.4", choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: "call_-5170298346617710432", type: "function", function: { name: "get_weather", arguments: '{"city": "Kelder"}' } }] } }] },
  { id: "20261204kw0001", created: 1781712000, model: "glm-5.4", choices: [{ index: 0, finish_reason: "tool_calls", delta: { role: "assistant", content: "" } }], usage: { prompt_tokens: 214, completion_tokens: 27, total_tokens: 241 } },
]);

// Refusals of a request that carries tools, in each server's own words:
// llama.cpp tools/server/server-common.cpp (master, 2026-11-30): without --jinja, std::runtime_error("tools param requires
// --jinja flag"), which the server answers as a 500 server_error
const LLAMACPP_REFUSAL = { status: 500, body: JSON.stringify({ error: { code: 500, message: "tools param requires --jinja flag", type: "server_error" } }) };
// Ollama, for a model whose template has no tools: 400 "<model> does not support tools"
const OLLAMA_REFUSAL = { status: 400, body: JSON.stringify({ error: { message: "registry.ollama.ai/library/gemma3:latest does not support tools", type: "api_error", param: null, code: null } }) };
// OpenRouter provider routing, when no endpoint of the model takes tools: 404 "No endpoints found that support tool use"
const OPENROUTER_REFUSAL = { status: 404, body: JSON.stringify({ error: { message: "No endpoints found that support tool use. To learn more about provider routing, visit: https://openrouter.ai/docs/provider-routing", code: 404 } }) };

// platform.claude.com build-with-claude/streaming, "Streaming request with tool use": a text block, then a tool_use
// block whose input arrives as input_json_delta fragments, then stop_reason "tool_use"
const frame = data => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const ANTHROPIC_TOOL = [
  { type: "message_start", message: { id: "msg_01Hb6Wq3Ly8Tr2Kc5Nz9Vd4F", type: "message", role: "assistant", model: "claude-heron-7", stop_sequence: null, usage: { input_tokens: 418, output_tokens: 3 }, content: [], stop_reason: null } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "ping" },
  ...["Let", " me", " look", " up", " the", " weather", " in", " Wren", "mouth", " first", "."].map(text => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })),
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_01Pz4Kw8Rt2Lm6Vq9Hx3Cb7N", name: "get_weather", input: {} } },
  ...["", '{"loc', 'ation": "Wren', "mouth", ' quay"}'].map(partial_json => ({ type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json } })),
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 71 } },
  { type: "message_stop" },
].map(frame).join("");

// build-with-claude/thinking ("Thinking with tool use"): a summarized thinking block with its signature before the tool_use
// block; the thinking block must go back unchanged with the tool result
const ANTHROPIC_THINKING_TOOL = [
  { type: "message_start", message: { id: "msg_01", type: "message", role: "assistant", model: "claude-heron-7-5", content: [], stop_reason: null, usage: { input_tokens: 300, output_tokens: 1 } } },
  { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: "Only the tool knows the weather at Kelder, so I call it." } },
  { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "Vx2Lk9Qw4Rt7Hm1Zc5Nb8Pd" } },
  { type: "content_block_stop", index: 0 },
  { type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "toolu_01Ws5Jd9Qk2Tx7Lr4Mh8Gv3B", name: "get_weather", input: {} } },
  { type: "content_block_delta", index: 1, delta: { type: "input_json_delta", partial_json: '{"location": "Kelder"}' } },
  { type: "content_block_stop", index: 1 },
  { type: "message_delta", delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 40 } },
  { type: "message_stop" },
].map(frame).join("");

// OpenAI function calling guide, "Streaming" (Responses): output_item.added with the function_call item,
// function_call_arguments.delta fragments, .done, output_item.done with the whole item; then the terminal event
const RESPONSES_CALL = [
  '{"type":"response.output_item.added","response_id":"resp_5Tx8Kq1Wm","output_index":0,"item":{"type":"function_call","id":"fc_5Tx8Kq1Wm","call_id":"call_5Tx8Kq1Wm","name":"get_weather","arguments":""}}',
  ...['{\\"', "loca", 'tion\\":\\"', "Kel", "der", " harbour", '\\"}'].map(d => `{"type":"response.function_call_arguments.delta","response_id":"resp_5Tx8Kq1Wm","item_id":"fc_5Tx8Kq1Wm","output_index":0,"delta":"${d}"}`),
  '{"type":"response.function_call_arguments.done","response_id":"resp_5Tx8Kq1Wm","item_id":"fc_5Tx8Kq1Wm","output_index":0,"arguments":"{\\"location\\":\\"Kelder harbour\\"}"}',
  '{"type":"response.output_item.done","response_id":"resp_5Tx8Kq1Wm","output_index":0,"item":{"type":"function_call","id":"fc_5Tx8Kq1Wm","call_id":"call_5Tx8Kq1Wm","name":"get_weather","arguments":"{\\"location\\":\\"Kelder harbour\\"}"}}',
  '{"type":"response.completed","response":{"id":"resp_5Tx8Kq1Wm","status":"completed","usage":{"input_tokens":74,"output_tokens":22}}}',
].map(line => "data: " + line + "\n\n").join("");

// OpenAI reasoning guide ("Preserve reasoning without stored responses"): with store false, the reasoning item carries
// encrypted_content and goes back exactly as returned, before the call it produced
const REASONING_ITEM = { id: "rs_kw7", type: "reasoning", summary: [{ type: "summary_text", text: "Look up the weather first." }], encrypted_content: "opaque-reasoning-7" };
const RESPONSES_REASONED_CALL = [
  { type: "response.output_item.done", output_index: 0, item: REASONING_ITEM },
  { type: "response.output_item.done", output_index: 1, item: { type: "function_call", id: "fc_9", call_id: "call_9", name: "get_weather", arguments: '{"location":"Oslo"}' } },
  { type: "response.completed", response: { id: "resp_9", status: "completed", usage: { input_tokens: 90, output_tokens: 30 } } },
].map(e => "data: " + JSON.stringify(e) + "\n\n").join("");

module.exports = { CHAT_TOOL, CHAT_PARALLEL, CHAT_SPLIT, CHAT_ZERO, CHAT_STOP, ZAI_TOOL, LLAMACPP_REFUSAL, OLLAMA_REFUSAL, OPENROUTER_REFUSAL, ANTHROPIC_TOOL, ANTHROPIC_THINKING_TOOL, RESPONSES_CALL, RESPONSES_REASONED_CALL, REASONING_ITEM, sse };
