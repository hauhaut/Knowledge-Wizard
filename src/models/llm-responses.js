"use strict";

// ---------- OpenAI Responses adapter ----------
// openaiResponses serves the routes that speak the OpenAI Responses API: the ChatGPT subscription (codex-sub.js) and LM
// Studio's /v1/responses. A route says where the request goes and what it adds:
//   { post(body, signal) → Response, shape(body)? to add or change fields, images? { edge, bytes } to fit images to }
// The SSE reader, the HTTP error and image fitting here are shared with the Messages adapter (llm-anthropic.js).

// Both APIs name every event in its JSON `type`, so only data lines are read, and a frame without an event line reads the
// same. The text left at the end is parsed too.
async function* sseEvents(response) {
  const reader = response.body.getReader(), dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    buf += done ? dec.decode() : dec.decode(value, { stream: true });
    const lines = buf.split("\n");
    buf = done ? "" : lines.pop();
    for (const line of lines.map(l => l.trim()).filter(l => l.startsWith("data:"))) {
      const event = parseJson(line.slice(5).trim());
      if (event?.type) yield event;
    }
    if (done) return;
  }
}

// An HTTP failure carries what chatStream's errors carry: status, detail, overflow { limit, requested } and retryAfter. id: the
// connection asked, whose key is taken out of the text whatever its length
async function responseError(r, id) {
  const detail = redactSecrets(await r.text().catch(() => ""), id), wait = Number(r.headers.get("retry-after")), overflow = parseOverflow(detail);
  const err = Object.assign(new Error(`${r.status}: ${detail.slice(0, 400) || r.statusText}`), { status: r.status, detail });
  if (overflow) err.overflow = overflow;
  if (wait > 0) { err.retryAfter = wait; err.message += ` — retry in ${wait} s`; }
  return err;
}

// fetch rejects with a TypeError when the server cannot be reached; an abort stays an abort
async function postTo(base, post, body, signal) {
  try { return await post(body, signal); }
  catch (e) { throw e.name === "TypeError" ? Object.assign(new Error(`cannot reach ${new URL(base).host} (${e.message})`), { network: true }) : e; }
}

// An image for an API that caps its size: a data URL over the long edge or the byte limit is redrawn smaller and encoded
// again, PNG first for a PNG, then JPEG at falling quality
async function fitImage(url, { edge, bytes }) {
  if (!url.startsWith("data:")) return url;
  const blob = await (await fetch(url)).blob(), bitmap = await createImageBitmap(blob);
  const scale = Math.min(1, edge / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && blob.size <= bytes) { bitmap.close(); return url; }
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)));
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const [type, quality] of [...(blob.type === "image/png" ? [["image/png"]] : []), ...[0.8, 0.6, 0.4, 0.2].map(q => ["image/jpeg", q])]) {
    const out = await canvas.convertToBlob({ type, quality });
    if (out.size <= bytes) return (await readImage(out)).url;
  }
  throw new Error(`An image is larger than this provider accepts even at ${canvas.width} × ${canvas.height} pixels. Use a focused area of it.`);
}

// Chat messages as Responses input: system turns become the instructions, text parts input_text (output_text for the
// assistant), image parts input_image, fitted when the route has image limits (OpenAI API reference, responses create). A
// turn that called tools goes back as the items it streamed, reasoning before the calls it produced (stateless reasoning,
// OpenAI reasoning guide), else as function_call items with an fc_ item id; a tool result is a function_call_output.
async function responsesInput(messages, images) {
  const input = (await Promise.all(messages.filter(m => m.role !== "system").map(async m => m.role === "tool" ? [{ type: "function_call_output", call_id: m.tool_call_id, output: m.content }]
    : m.tool_calls ? m.replay || [...(m.content ? [{ type: "message", role: "assistant", content: [{ type: "output_text", text: m.content }] }] : []),
      ...m.tool_calls.map(c => ({ type: "function_call", id: "fc_" + c.id.replace(/^call_/, ""), call_id: c.id, name: c.function.name, arguments: c.function.arguments }))]
    : [{
      type: "message", role: m.role,
      content: await Promise.all((typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content).map(async p => p.type === "image_url"
        ? { type: "input_image", image_url: images ? await fitImage(p.image_url.url, images) : p.image_url.url }
        : { type: m.role === "assistant" ? "output_text" : "input_text", text: p.text })),
    }]))).flat();
  return { instructions: messages.filter(m => m.role === "system").map(m => m.content).join("\n\n"), input };
}

// The status a failure inside a 200 stream gets: the one the backend answers the same request with up front; any other
// code is a 500
const RESPONSE_FAILURES = { context_length_exceeded: 400, invalid_prompt: 400, rate_limit_exceeded: 429, insufficient_quota: 429, usage_limit_reached: 429 };

// Responses events as chatStream deltas. A message or reasoning summary that arrives only whole on
// output_item.done is sent then; a refusal is the answer and ends as content_filter; the terminal event carries finish and
// usage; a stream without one failed. A response that called functions (function calling guide, "Streaming": the whole
// item on output_item.done) ends as tool_calls, with every output item kept for the replay. id: as for responseError.
async function* readResponses(r, id) {
  let wrote = false, thought = false, refused = false;
  const items = [];
  for await (const e of sseEvents(r)) {
    if (e.type === "response.output_item.done" && e.item) items.push(e.item);
    if (e.type === "response.output_item.added") wrote = thought = false;
    else if ((e.type === "response.output_text.delta" || e.type === "response.refusal.delta") && e.delta) {
      wrote = true; refused ||= e.type === "response.refusal.delta";
      yield { c: e.delta };
    } else if ((e.type === "response.reasoning_summary_text.delta" || e.type === "response.reasoning_text.delta") && e.delta) {
      thought = true;
      yield { r: e.delta };
    } else if (e.type === "response.output_item.done" && e.item?.type === "message" && !wrote) {
      const parts = e.item.content || [], c = parts.map(p => p.text ?? p.refusal ?? "").join("");
      refused ||= parts.some(p => p.type === "refusal");
      if (c) yield { c };
    } else if (e.type === "response.output_item.done" && e.item?.type === "reasoning" && !thought) {
      const r = (e.item.summary || []).map(s => s.text).join("\n\n");
      if (r) yield { r };
    } else if (e.type === "response.completed" || e.type === "response.incomplete") {
      const reason = e.response?.incomplete_details?.reason || "", u = e.response?.usage, calls = items.filter(item => item.type === "function_call");
      for (const call of calls) yield { tool: { id: call.call_id, name: call.name, arguments: call.arguments || "{}" } };
      for (const item of calls.length ? items : []) yield { replay: item };
      yield { fin: refused || reason === "content_filter" ? "content_filter" : reason.includes("max_output_tokens") ? "length" : calls.length ? "tool_calls" : "stop",
        usage: u && { prompt_tokens: u.input_tokens, completion_tokens: u.output_tokens, reasoning_tokens: u.output_tokens_details?.reasoning_tokens, prompt_tokens_details: u.input_tokens_details } };
      return;
    } else if (e.type === "response.failed" || e.type === "error") {
      const failure = e.response?.error ?? e.error ?? e, status = RESPONSE_FAILURES[[failure.code, failure.type].find(code => code in RESPONSE_FAILURES)] ?? 500;
      const err = Object.assign(new Error(redactSecrets(`${status}: ${failure.message || "the response failed"}`, id)), { status, detail: redactSecrets(JSON.stringify(failure), id) }), overflow = parseOverflow(err.detail);
      if (overflow) err.overflow = overflow;
      throw err;
    }
  }
  throw Object.assign(new Error("500: the stream ended before the response was complete"), { status: 500 });
}

async function* openaiResponses({ conn, model }, req, signal, opts, extra, route) {
  const body = { model, ...(await responsesInput(req.messages, route.images)), stream: true, store: false };
  // OpenAI API reference (responses create, text.format)
  if (opts.responseFormat) body.text = { format: { type: "json_schema", name: "result", strict: true, schema: opts.responseFormat } };
  // function tools are flat in this API: { type, name, description, parameters } (function calling guide)
  if (req.tools) Object.assign(body, { tools: req.tools.map(({ function: f }) => ({ type: "function", name: f.name, description: f.description, parameters: f.parameters })) }, req.tool_choice && { tool_choice: req.tool_choice });
  route.shape?.(body);
  const r = await postTo(conn.base, route.post, body, signal);
  if (!r.ok) throw await responseError(r, conn.id);
  yield* readResponses(r, conn.id);
}

// LM Studio documents its reasoning setting on /v1/responses (reasoning.effort), not on chat completions
// (lmstudio-ai/docs 3_openai-compat/responses.md), so an LM Studio model with a chosen level goes there with that level; Default, and every other local server, keeps the chat completions request.
ADAPTERS.local = (target, req, signal, opts, extra) => {
  const t = { connectionId: target.conn.id, model: target.model }, level = target.conn.engine === "lmstudio" && resolveLevel(t, opts);
  if (!level) return openaiChat(target, req, signal, opts, extra);
  const temperature = req.temperature ?? (String(profileOf(t).temperature ?? "").trim() === "" ? undefined : Number(profileOf(t).temperature));
  return openaiResponses(target, req, signal, opts, extra, {
    shape: body => Object.assign(body, { reasoning: { effort: level }, max_output_tokens: req.max_tokens }, Number.isFinite(temperature) && { temperature }),
    post: (body, signal) => fetch(target.conn.base + "/v1/responses", { method: "POST", signal, headers: { "Content-Type": "application/json", ...bearer(secretOf(target.conn.id)) }, body: JSON.stringify(body, wellFormed) }),
  });
};
