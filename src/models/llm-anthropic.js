"use strict";

// ---------- Anthropic Messages adapter ----------
// An Anthropic API key (kind "anthropic") is the way to reach Claude.
const ANTHROPIC_VERSION = "2023-06-01"; // platform.claude.com api/versioning
// Images are fitted to 1568 px on the long edge, the vision guide's standard tier, and to 3.75 MB raw (5 MB of base64).
// An image costs ⌈w/28⌉ × ⌈h/28⌉ visual tokens: at most 3,136 at that size on Claude 4.7 and later, whose own caps are
// 2,576 px and 4,784 tokens; standard-tier models shrink it to at most 1,568. The Claude API takes 10 MB of base64 an
// image. At most 100 images a request, the guide's count for 200k-token windows; other models take 600, though the
// request size limit can come first.
const ANTHROPIC_IMAGES = { edge: 1568, bytes: 3.75 * 1024 * 1024 };
IMAGE_LIMITS.anthropic = { maxImages: 100 };
HOSTED.anthropic = { kind: "anthropic", name: "Anthropic", base: "https://api.anthropic.com/v1" };
// a browser sends anthropic-dangerous-direct-browser-access, as the SDK does with dangerouslyAllowBrowser
const anthropicKey = conn => ({ "x-api-key": secretOf(conn.id), "anthropic-version": ANTHROPIC_VERSION, "anthropic-dangerous-direct-browser-access": "true" });

// GET /v1/models (platform.claude.com api/models/list) lists each model's window, output cap, image input, the thinking types it
// takes, its effort levels, its line (opus, sonnet, haiku…) and when it retires. It names no default effort, so Default in the
// Think menu names none either.
MODEL_LISTS.anthropic = async conn => {
  const j = await fetchJson(conn.base + "/models?limit=1000", { headers: anthropicKey(conn), ms: 20000 });
  return Array.isArray(j?.data) ? j.data.map(m => {
    const caps = m.capabilities || {}, types = caps.thinking?.types || {}, off = types.disabled?.supported ? "disabled" : types.between_tools?.supported ? "between_tools" : null;
    const efforts = ["max", "xhigh", "high", "medium", "low"].filter(e => caps.effort?.[e]?.supported);
    return { id: m.id, name: m.display_name, ctx: m.max_input_tokens || null, maxOut: m.max_tokens || null, vision: m.capabilities ? !!caps.image_input?.supported : null,
      reasoning: caps.thinking?.supported ? { mandatory: !off, enabled: !!types.adaptive?.supported, efforts: [...efforts, ...(off ? ["none"] : [])], def: null } : null,
      wire: { adaptive: !!types.adaptive?.supported, off }, ...(m.line && { line: m.line }), ...(m.retires_at && { expires: m.retires_at }) };
  }) : null;
};

// Thinking on the wire (platform.claude.com build-with-claude/thinking and extended-thinking): an adaptive model streams its
// reasoning only with display "summarized" (Claude 5 defaults to "omitted") and takes the level as output_config.effort; an
// older model thinks with a budget below max_tokens and of at least 1,024, else thinking is disabled; Off is the model's
// own off block.
THINKING_WIRE.anthropic = (level, entry, budget) => {
  const wire = entry?.wire, effort = level && level !== "on" && level !== "off" ? { output_config: { effort: level } } : {};
  if (!wire) return {};
  if (level === "off") return wire.off ? { thinking: { type: wire.off } } : {};
  if (wire.adaptive) return { thinking: { type: "adaptive", display: "summarized" }, ...effort };
  if (!level) return {};
  return budget >= 1024 ? { thinking: { type: "enabled", budget_tokens: budget }, ...effort } : { thinking: { type: "disabled" } };
};

// Stop reasons that end short of an answer (api/messages StopReason; pause_turn is resumable), and the
// status of each error type (api/errors) for an error event inside a 200 stream
const CLAUDE_STOPS = { max_tokens: "length", model_context_window_exceeded: "length", pause_turn: "length", refusal: "content_filter", tool_use: "tool_calls" };
const CLAUDE_ERRORS = { invalid_request_error: 400, authentication_error: 401, permission_error: 403, not_found_error: 404, request_too_large: 413, rate_limit_error: 429, api_error: 500, overloaded_error: 529 };

ADAPTERS.anthropic = async function* ({ conn, model }, req, signal, opts) {
  const t = { connectionId: conn.id, model }, entry = catalogEntry(t), max_tokens = Math.min(req.max_tokens, entry?.maxOut || Infinity);
  // image parts become base64 image blocks (a remote URL a url source); turns of one role in a row are merged by the API (api/messages)
  const part = async p => {
    if (p.type !== "image_url") return { type: "text", text: p.text };
    const url = await fitImage(p.image_url.url, ANTHROPIC_IMAGES), data = url.match(/^data:([^;,]+);base64,(.*)$/s);
    return { type: "image", source: data ? { type: "base64", media_type: data[1], data: data[2] } : { type: "url", url } };
  };
  const system = req.messages.filter(m => m.role === "system").map(m => ({ type: "text", text: m.content }));
  // Tool turns (agents-and-tools/tool-use): an assistant turn goes back as the blocks it streamed, thinking first as thinking
  // with tools requires (build-with-claude/thinking), else as its text and tool_use blocks; a result is a tool_result block in the
  // user turn after it. tool_choice "none" keeps the tools defined, which a history with tool blocks needs.
  const body = {
    model, max_tokens, stream: true, ...(system.length && { system }),
    messages: await Promise.all(req.messages.filter(m => m.role !== "system").map(async m => m.role === "tool" ? { role: "user", content: [{ type: "tool_result", tool_use_id: m.tool_call_id, content: m.content }] }
      : m.tool_calls ? { role: "assistant", content: m.replay || [...(m.content ? [{ type: "text", text: m.content }] : []), ...m.tool_calls.map(c => ({ type: "tool_use", id: c.id, name: c.function.name, input: parseJson(c.function.arguments) || {} }))] }
      : { role: m.role, content: typeof m.content === "string" ? m.content : await Promise.all(m.content.map(part)) })),
    ...THINKING_WIRE.anthropic(resolveLevel(t, opts), entry, Math.min(reasoningHeadroom(t, opts), max_tokens - 1)),
    ...(req.tools && { tools: req.tools.map(({ function: f }) => ({ name: f.name, description: f.description, input_schema: f.parameters })) }),
    ...(req.tool_choice === "none" && { tool_choice: { type: "none" } }),
  };
  // platform.claude.com structured outputs: output_config.format, beside the effort
  if (opts.responseFormat) body.output_config = { ...body.output_config, format: { type: "json_schema", schema: opts.responseFormat } };
  const r = await postTo(conn.base, (body, signal) => fetch(conn.base + "/messages", { method: "POST", signal, headers: { "Content-Type": "application/json", ...anthropicKey(conn) }, body: JSON.stringify(body, wellFormed) }), body, signal);
  if (!r.ok) throw await responseError(r, conn.id);
  // Messages events as chatStream deltas: usage from message_start (input and cache) and
  // message_delta (cumulative output; its input fields count only above 0). The prompt total
  // is input + cache reads + cache writes (platform.claude.com prompt caching). A stream without message_stop failed.
  // Each content block is kept as it streams, so a turn that calls a tool can go back exactly as it came: text, thinking with its
  // signature, redacted thinking, and the tool_use whose input arrived as input_json_delta fragments (build-with-claude/streaming)
  let usage, fin = "stop";
  const blocks = [];
  for await (const e of sseEvents(r)) {
    const block = blocks[e.index];
    if (e.type === "message_start") usage = e.message?.usage && { ...e.message.usage };
    else if (e.type === "content_block_start") blocks[e.index] = { ...e.content_block, partial: "" };
    else if (e.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text) { if (block) block.text = (block.text ?? "") + e.delta.text; yield { c: e.delta.text }; }
    else if (e.type === "content_block_delta" && e.delta?.type === "thinking_delta" && e.delta.thinking) { if (block) block.thinking = (block.thinking ?? "") + e.delta.thinking; yield { r: e.delta.thinking }; }
    else if (e.type === "content_block_delta" && block && e.delta?.type === "signature_delta") block.signature = e.delta.signature;
    else if (e.type === "content_block_delta" && block && e.delta?.type === "input_json_delta") block.partial += e.delta.partial_json;
    else if (e.type === "content_block_stop" && block) {
      const { partial, ...done } = block;
      if (done.type === "tool_use") { done.input = parseJson(partial || "{}") || {}; yield { tool: { id: done.id, name: done.name, arguments: partial || "{}" } }; }
      if (done.type !== "text" || done.text) yield { replay: done };
    } else if (e.type === "message_delta") {
      fin = CLAUDE_STOPS[e.delta?.stop_reason] || "stop";
      if (e.usage) usage = { ...usage, ...Object.fromEntries(Object.entries(e.usage).filter(([key, n]) => key === "output_tokens" || n > 0)) };
    } else if (e.type === "message_stop") {
      const read = usage?.cache_read_input_tokens || 0, wrote = usage?.cache_creation_input_tokens || 0;
      yield { fin, usage: usage && { prompt_tokens: (usage.input_tokens || 0) + read + wrote, completion_tokens: usage.output_tokens, prompt_tokens_details: { cached_tokens: read, cache_write_tokens: wrote } } };
      return;
    } else if (e.type === "error") {
      const status = CLAUDE_ERRORS[e.error?.type] ?? 500;
      throw Object.assign(new Error(redactSecrets(`${status}: ${e.error?.message || "the stream failed"}`, conn.id)), { status, detail: redactSecrets(JSON.stringify(e.error), conn.id) });
    }
  }
  throw Object.assign(new Error("500: the stream ended before the answer was complete"), { status: 500 });
};
