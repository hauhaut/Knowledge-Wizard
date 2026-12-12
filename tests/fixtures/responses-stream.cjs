// OpenAI Responses stream sequences, as the ChatGPT Codex backend and the Responses API send them: the event names and
// shapes of OpenAI's API reference (Responses streaming events) with invented ids and text, never produced by Knowledge
// Wizard. frame() writes one server-sent event: an event line, a data line whose JSON `type` repeats the event name, and a blank line.
const frame = (name, data) => `event: ${name}\ndata: ${JSON.stringify({ type: name, ...data })}\n\n`;
const dataOnly = (name, data) => `data: ${JSON.stringify({ type: name, ...data })}\n\n`;

// a response's head (created, in_progress), one finished message item, and the completed response with its usage
const HEAD = ["response.created", "response.in_progress"].map(name => frame(name, { response: { id: "resp_rig", object: "response", status: "in_progress", output: [] } }));
const ITEM = { id: "msg_rig", type: "message", role: "assistant", status: "completed", content: [{ type: "output_text", text: "RIG-OK", annotations: [] }] };
const COMPLETED = { response: { id: "resp_rig", object: "response", status: "completed", output: [ITEM], usage: { input_tokens: 1200, output_tokens: 12, total_tokens: 1212 } } };
const failed = (code, message) => frame("response.failed", { response: { id: "resp_rig", object: "response", status: "failed", error: { code, message }, output: [] } });

// one text answer, event by event, its lines joined with newlines
const TEXT = [
  "event: response.output_item.added",
  'data: {"type":"response.output_item.added","item":{"id":"msg_1","type":"message","status":"in_progress","content":[],"role":"assistant"},"output_index":0,"sequence_number":0}',
  "",
  "event: response.content_part.added",
  'data: {"type":"response.content_part.added","content_index":0,"item_id":"msg_1","output_index":0,"part":{"type":"output_text","text":""},"sequence_number":1}',
  "",
  "event: response.output_text.delta",
  'data: {"type":"response.output_text.delta","content_index":0,"delta":"ok","item_id":"msg_1","output_index":0,"sequence_number":2}',
  "",
  "event: response.output_item.done",
  'data: {"type":"response.output_item.done","item":{"id":"msg_1","type":"message","status":"completed","content":[{"type":"output_text","text":"ok"}],"role":"assistant"},"output_index":0,"sequence_number":3}',
  "",
  "event: response.completed",
  'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","model":"gpt-9.2-quill","output":[{"type":"message","role":"assistant","content":[{"type":"output_text","text":"ok"}]}],"usage":{"input_tokens":2,"output_tokens":1}},"sequence_number":4}',
  "",
].join("\n");

// a reasoning summary streamed in two deltas, then the rest of the turn: the answer and the completed response
const SUMMARY_HEAD = "**Reading the tide table**\n\n", SUMMARY_TAIL = "The question is when high water comes at Kelder.", SUMMARY = SUMMARY_HEAD + SUMMARY_TAIL;
const REASONING = [
  "event: response.created",
  'data: {"type":"response.created","response":{"id":"resp_1","status":"in_progress","model":"gpt-9.2-quill","output":[]},"sequence_number":0}',
  "",
  "event: response.in_progress",
  'data: {"type":"response.in_progress","response":{"id":"resp_1","status":"in_progress","model":"gpt-9.2-quill","output":[]},"sequence_number":1}',
  "",
  "event: response.output_item.added",
  'data: {"type":"response.output_item.added","item":{"id":"rs_1","type":"reasoning","summary":[]},"output_index":0,"sequence_number":2}',
  "",
  "event: response.reasoning_summary_text.delta",
  `data: {"type":"response.reasoning_summary_text.delta","item_id":"rs_1","output_index":0,"summary_index":0,"delta":${JSON.stringify(SUMMARY_HEAD)},"sequence_number":3}`,
  "",
  "event: response.reasoning_summary_text.delta",
  `data: {"type":"response.reasoning_summary_text.delta","item_id":"rs_1","output_index":0,"summary_index":0,"delta":${JSON.stringify(SUMMARY_TAIL)},"sequence_number":4}`,
  "",
  "event: response.reasoning_summary_text.done",
  `data: {"type":"response.reasoning_summary_text.done","item_id":"rs_1","output_index":0,"summary_index":0,"text":${JSON.stringify(SUMMARY)},"sequence_number":5}`,
  "",
  "event: response.output_item.done",
  `data: {"type":"response.output_item.done","item":{"id":"rs_1","type":"reasoning","summary":[{"type":"summary_text","text":${JSON.stringify(SUMMARY)}}],"encrypted_content":"opaque-blob"},"output_index":0,"sequence_number":6}`,
  "",
  "event: response.output_item.added",
  'data: {"type":"response.output_item.added","item":{"id":"msg_1","type":"message","status":"in_progress","content":[],"role":"assistant"},"output_index":1,"sequence_number":7}',
  "",
  "event: response.output_text.delta",
  'data: {"type":"response.output_text.delta","content_index":0,"delta":"At 06:12.","item_id":"msg_1","output_index":1,"sequence_number":8}',
  "",
  "event: response.output_item.done",
  'data: {"type":"response.output_item.done","item":{"id":"msg_1","type":"message","status":"completed","content":[{"type":"output_text","text":"At 06:12."}],"role":"assistant"},"output_index":1,"sequence_number":9}',
  "",
  "event: response.completed",
  'data: {"type":"response.completed","response":{"id":"resp_1","status":"completed","model":"gpt-9.2-quill","output":[],"usage":{"input_tokens":2,"output_tokens":1}},"sequence_number":10}',
  "",
].join("\n");

// a reply sent whole in data-only frames, no deltas
const DATA_ONLY = dataOnly("response.output_item.done", { output_index: 0, item: ITEM }) + dataOnly("response.completed", COMPLETED);

// the error event the backend serves for an over-long prompt
const CONTEXT_ERROR = HEAD.join("") + frame("error", { code: "context_length_exceeded", message: "Your input exceeds the context window of this model. Please adjust your input and try again.", param: "input", sequence_number: 2 });
// a spent rate limit, and a failure with no status of its own
const RATE_FAILED = HEAD.join("") + failed("rate_limit_exceeded", "Rate limit reached for gpt-9-atlas. Please try again in 11.054s.");
const SERVER_FAILED = HEAD.join("") + failed("server_error", "The server had an error processing your request.");

// a refusal item, and a response the content filter cut
const REFUSAL_TEXT = "That is not something I can help with.";
const REFUSAL = HEAD.join("") + frame("response.output_item.done", { output_index: 0, item: { id: "msg_rig", type: "message", role: "assistant", status: "completed", content: [{ type: "refusal", refusal: REFUSAL_TEXT }] } })
  + frame("response.completed", { response: { ...COMPLETED.response, output: [] } });
const FILTERED = HEAD.join("") + frame("response.output_text.delta", { delta: "Part" }) + frame("response.incomplete", { response: { ...COMPLETED.response, status: "incomplete", incomplete_details: { reason: "content_filter" }, output: [] } });

// usage with cache and reasoning details as OpenAI's API reference gives it (responses create, the reasoning example), ended at
// the output cap (incomplete_details.reason "max_output_tokens", same page)
const USAGE = { input_tokens: 96, input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 }, output_tokens: 1210, output_tokens_details: { reasoning_tokens: 958 }, total_tokens: 1306 };
const CUT = HEAD.join("") + frame("response.output_text.delta", { delta: "Twelve gauges along the estuary" })
  + frame("response.incomplete", { response: { id: "resp_cut", status: "incomplete", incomplete_details: { reason: "max_output_tokens" }, output: [], usage: USAGE } });

// a stream the connection dropped after the head: it has no terminal event, so it failed
const DROPPED = HEAD.join("") + frame("response.output_text.delta", { delta: "Half" });

module.exports = { TEXT, REASONING, SUMMARY, DATA_ONLY, CONTEXT_ERROR, RATE_FAILED, SERVER_FAILED, REFUSAL, REFUSAL_TEXT, FILTERED, CUT, USAGE, DROPPED };
