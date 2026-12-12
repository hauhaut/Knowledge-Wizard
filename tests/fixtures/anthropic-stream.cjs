// Anthropic Messages streams in the shapes Anthropic's documentation shows (platform.claude.com), with invented ids and text,
// never produced by Knowledge Wizard. Each event is an `event:` line and a `data:` line whose JSON repeats the type.
const frame = data => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`;
const start = usage => frame({ type: "message_start", message: { id: "msg_01Kv8Rw3Pq6Tz1Lx9Hn4Bc7Ds2", type: "message", role: "assistant", content: [], model: "claude-heron-7-5", stop_reason: null, stop_sequence: null, ...(usage && { usage }) } });
const text = (index, t) => frame({ type: "content_block_delta", index, delta: { type: "text_delta", text: t } });
const stop = (reason, usage) => frame({ type: "message_delta", delta: { stop_reason: reason, stop_sequence: null }, ...(usage && { usage }) }) + frame({ type: "message_stop" });

// build-with-claude/streaming, "Basic streaming request": usage 31 in, 1 out at the start, 9 out (cumulative) at the end
const BASIC = start({ input_tokens: 31, output_tokens: 1 }) + frame({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } })
  + frame({ type: "ping" }) + text(0, "Calm") + text(0, " seas.") + frame({ type: "content_block_stop", index: 0 }) + stop("end_turn", { output_tokens: 9 });

// build-with-claude/thinking, "Full streaming event trace for summarized thinking": thinking deltas, one signature delta
// before the block stops, then the text block
const THOUGHT = ["High water at Kelder is at 06:12 and again at 18:37.\n\n18:37 - 06:12", " = 12 h 25 min\n\nSo the two high waters are 12 h 25 min apart."];
const THINKING = start() + frame({ type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "", signature: "" } })
  + THOUGHT.map(t => frame({ type: "content_block_delta", index: 0, delta: { type: "thinking_delta", thinking: t } })).join("")
  + frame({ type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "Rk3pQ9vWm2Lx7Tc4Hs8Bn1Yd..." } }) + frame({ type: "content_block_stop", index: 0 })
  + frame({ type: "content_block_start", index: 1, content_block: { type: "text", text: "" } }) + text(1, "High water comes **12 h 25 min** apart at Kelder.")
  + frame({ type: "content_block_stop", index: 1 }) + stop("end_turn");

// build-with-claude/prompt-caching ("Tracking cache performance"): 80,000 tokens read from the cache, 0 written, 42 after
// the breakpoint; message_delta may repeat the input fields as 0, which do not replace the start's
const CACHED = start({ input_tokens: 42, cache_creation_input_tokens: 0, cache_read_input_tokens: 80000, output_tokens: 1 }) + text(0, "Cached")
  + stop("end_turn", { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 26 });

// a stream that ends on a given stop reason (api/messages: StopReason)
const STOPPED = reason => start({ input_tokens: 10, output_tokens: 1 }) + text(0, "Partial") + stop(reason, { output_tokens: 5 });

// build-with-claude/streaming ("Error events"): an overloaded error inside a 200 stream
const OVERLOADED = start({ input_tokens: 10, output_tokens: 1 }) + frame({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } });

// a connection dropped before message_stop
const DROPPED = start({ input_tokens: 10, output_tokens: 1 }) + text(0, "Half");

// api/errors: the body of an HTTP error; a prompt over the window is an invalid_request_error that reads
// "prompt is too long: N tokens > M maximum"
const errorBody = (type, message) => JSON.stringify({ type: "error", error: { type, message } });

module.exports = { BASIC, THINKING, THOUGHT, CACHED, STOPPED, OVERLOADED, DROPPED, errorBody };
