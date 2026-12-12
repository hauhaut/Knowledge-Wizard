"use strict";

// ---------- LLM client ----------
// chatStream(req, signal, opts) is an async generator of { c, r, fin, usage, via }.
//   req   OpenAI-chat shaped: { messages (image_url parts allowed), max_tokens, temperature? }
//   opts  { target: { connectionId, model } (default: the selection), localOnly, responseFormat (JSON schema), noFallback }
//   c answer text, r reasoning text, fin "stop" | "length" | "content_filter" | "error",
//   usage { prompt_tokens, completion_tokens, reasoning_tokens?, cost? }, via { connectionId, model, local, fallback, provider? } on the
//   first yield; fallback is false, or { from: the target that failed, reason: its status or "network" } when a saved fallback answered.
// Errors carry status, detail, overflow { limit, requested } when the engine said so, and retryAfter (seconds) when sent.
// A connection kind that does not speak OpenAI chat registers its adapter in ADAPTERS; it has the same signature and yields.
// Tools: req.tools in the OpenAI function schema, req.tool_choice "none" once tool use is over (the tool turns stay);
// req.messages may hold assistant turns with tool_calls (and reasoning_content, and replay: what the adapter yielded for that turn)
// and tool turns { role: "tool", tool_call_id, content }. A call comes back as { tool: { id, name, arguments } } before fin
// "tool_calls", and what the provider needs to see again with the result as { replay }. A server that refuses tools throws an
// error marked toolsRefused, which never moves on to a fallback.
const streamOptionsByModel = new Map();
const kwargsRejected = new Set(); // targets whose server refused chat_template_kwargs; they are sent without
const ADAPTERS = {};
// connection kind -> { maxImages, maxBytes }: what its API accepts, so an over-long request is refused before it is sent
const IMAGE_LIMITS = {}; // consumed by: the image check in chatStream; each adapter declares its limits here
// how each connection kind spells "think at this level" on the wire
const THINKING_WIRE = {
  // Ollama's OpenAI endpoint reads reasoning_effort ("none" requests off; any named effort turns an on/off model on); other engines read template kwargs
  local: (level, entry, conn) => conn.engine === "ollama" ? { reasoning_effort: level === "off" ? "none" : level === "on" ? "medium" : level }
    : { chat_template_kwargs: level === "off" ? { enable_thinking: false } : level === "on" ? { enable_thinking: true } : { reasoning_effort: level } },
  openai: level => level === "on" ? {} : { reasoning_effort: level === "off" ? "none" : level },
  // docs.z.ai (thinking): thinking.type enabled or disabled; reasoning_effort only applies while thinking is enabled
  zai: level => ({ thinking: { type: level === "off" ? "disabled" : "enabled" }, ...(level === "off" || level === "on" ? {} : { reasoning_effort: level }) }),
  // OpenRouter docs (reasoning tokens): one reasoning object; effort "none" or enabled:false turn it off where allowed
  openrouter: (level, entry) => ({ reasoning: level === "off" ? (entry?.reasoning?.efforts?.includes("none") ? { effort: "none" } : { enabled: false }) : level === "on" ? { enabled: true } : { effort: level } }),
};
const FIN = { stop: "stop", length: "length", content_filter: "content_filter", error: "error" };
// What servers answer a request with tools they cannot take: llama.cpp without --jinja ("tools param requires --jinja flag",
// tools/server/server-common.cpp), older vLLM without --enable-auto-tool-choice ("\"auto\" tool choice requires ..."), Ollama for
// a model without tools ("... does not support tools"), OpenRouter when no endpoint of the model takes them ("No endpoints found
// that support tool use"), and APIs that list unsupported parameters
const TOOLS_REFUSED = /does not support tools|support tool use|tool[_ ]choice requires|tools param requires|(?:tools?|tool_choice)\W+(?:is|are) not supported|unsupported (?:parameter|field)\W+(?:tools|tool_choice)/i;

// Context-overflow messages copied from each engine's source or docs (tests/unit/llm.test.cjs lists them with sources).
// Pattern entries are [regex, group of the limit, group of the requested tokens].
const OVERFLOW_PATTERNS = [
  [/maximum context length is (\d+) tokens\. However, you requested (?:about )?(\d+) tokens/i, 1, 2],
  [/maximum context length is (\d+) tokens\. However, your messages resulted in (\d+) tokens/i, 1, 2],
  [/prompt \(length (\d+)\).*?maximum model length of (\d+)/i, 2, 1],
  [/maximum context length of (\d+) tokens\. You requested a total of (\d+) tokens/i, 1, 2],
  [/input \((\d+) tokens\) is longer than the model's context length \((\d+) tokens\)/i, 2, 1],
  [/prompt is too long[^0-9]*(\d+)\s*tokens?\s*>\s*(\d+)/i, 2, 1], // Anthropic: "prompt is too long: N tokens > M maximum"
];

const parseJson = text => { try { return JSON.parse(text); } catch { return null; } };

// OpenRouter wraps an upstream provider's error in metadata.raw, with the provider's name (a busy free model's 429, for one)
const llmErrorText = (status, error) => error?.metadata?.raw ? `${status} · ${[error.metadata.provider_name, error.metadata.raw].filter(Boolean).join(": ")}` : null;

// A model that no endpoint can serve under the privacy policy is flagged in its catalog ("deny" or "zdr"), so the picker says so
// and free rotation skips it; a later answer from it clears the flag (blocked undefined)
const setModelBlocked = (conn, model, blocked) => saveCfg({ catalogs: { ...cfg.catalogs, [conn.id]: { ...cfg.catalogs[conn.id], models: modelsOf(conn.id).map(m => m.id === model ? { ...m, blocked } : m) } } });

// { limit, requested } from an error body, nulls when the engine only says "too long", null when it is another error
function parseOverflow(detail) {
  const body = parseJson(detail), err = body?.error || body || {};
  if (err.type === "exceed_context_size_error") return { limit: err.n_ctx, requested: err.n_prompt_tokens };
  const text = String(err.message ?? detail);
  for (const [re, limit, requested] of OVERFLOW_PATTERNS) {
    const m = text.match(re);
    if (m) return { limit: Number(m[limit]), requested: Number(m[requested]) };
  }
  return err.code === "context_length_exceeded" || err.code === "1261" || /context window|prompt exceeds max length/i.test(text) ? { limit: null, requested: null } : null;
}

// A failure that moves on to the next saved model: the server is unreachable, slow (408), rate limited (429), failing (5xx) or
// overloaded. Other 4xx errors are about the request, so another model would fail the same way; except that an OpenRouter model
// that was retired answers 404 or 410.
const fallbackTrigger = (e, conn) => e.network || [408, 429].includes(e.status) || e.status >= 500 || /overloaded/i.test(e.detail || "") || (conn.kind === "openrouter" && [404, 410].includes(e.status));

// Whether a conversation holds what a Local-only workspace saved, wherever it sits now (it reaches only local models,
// whichever path it takes): a source copied from one, switched on or off, since the answers made from it stay in the conversation;
// or a question that used such material without keeping a source (a library search's snippets, libtools.js). chatStream keeps
// such a conversation local, library.js its saved copies, voice.js the voice that reads it. A workspace where anything was made from
// such material (an answer, an audio overview, a Studio result, a note) is marked heldPrivate for good: it stays local after that
// material and those answers are removed, since what was made from them may still be in its notes, overview or Studio results.
const holdsPrivate = (sources, turns = []) => sources.some(s => s.private) || turns.some(t => t.private);

async function* chatStream(req, signal, opts = {}) {
  const primary = opts.target || cfg.selection, conn = primary && connectionOf(primary.connectionId);
  if (!conn) throw new Error("Choose a model first.");
  const here = typeof workspace !== "undefined" ? workspace : null; // no workspace in the digest worker
  const shown = !!here && holdsPrivate(here.sources, conversationTurns), privateHere = shown || !!here?.heldPrivate;
  opts = privateHere ? { ...opts, localOnly: true } : opts;
  if (opts.localOnly && !isLocalBase(conn.base)) throw new Error(privateHere ? `${shown ? "This conversation used" : "This workspace held"} material saved in a Local-only workspace, so it goes only to local models, and ${conn.name} is not on this machine or network. Choose a local model, or start a new workspace.` : `This workspace is local-only, and ${conn.name} is not on this machine or network. Choose a local model.`);
  const limits = IMAGE_LIMITS[conn.kind], images = req.messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === "image_url").map(p => p.image_url.url) : []);
  if (limits && images.length > limits.maxImages) throw new Error(`This connection accepts up to ${limits.maxImages} images per request, and this request has ${images.length}.`);
  if (limits && images.some(url => url.length * 0.75 > limits.maxBytes)) throw new Error(`An image is larger than ${limits.maxBytes.toLocaleString()} bytes, which this connection accepts. Use a smaller image or a focused area.`);
  // A saved fallback answers only where the request may go: local servers always, hosted ones when cloud fallback is on or the
  // hosted connection is the one already chosen (an OpenRouter model rotating to the next free model), never in a local-only workspace.
  const allowed = f => { const c = connectionOf(f.connectionId); return c && targetKey(f) !== targetKey(primary) && !(opts.localOnly && !isLocalBase(c.base)) && (isLocalBase(c.base) || cfg.allowCloudFallback || c.id === conn.id); };
  const chain = [primary, ...(opts.noFallback ? [] : cfg.fallbacks.filter(allowed))];
  let failed;
  for (const [i, target] of chain.entries()) {
    const c = connectionOf(target.connectionId);
    const via = { connectionId: c.id, model: target.model, local: isLocalBase(c.base), fallback: i ? { from: failed.target, reason: failed.reason } : false };
    let first = true;
    try {
      for await (const d of (ADAPTERS[c.kind] || openaiChat)({ conn: c, model: target.model }, req, signal, opts, { via })) {
        if (first) { d.via = via; first = false; }
        yield d;
      }
      return;
    } catch (e) {
      if (!first || signal.aborted || i === chain.length - 1 || !fallbackTrigger(e, c)) throw e;
      failed = { target, reason: String(e.status ?? "network") };
    }
  }
}

// While a request waits for its first token, local engines that serve Prometheus metrics say how busy they are. The three
// numbers have different names per engine (vLLM docs: design/metrics.md; SGLang; llama.cpp server README). The line stays
// empty when /metrics is off, and polling stops after the first miss. Returns stop().
const METRICS = [
  ["vllm:num_requests_running", "vllm:num_requests_waiting", ["vllm:kv_cache_usage_perc", "vllm:gpu_cache_usage_perc"]],
  ["sglang:num_running_reqs", "sglang:num_queue_reqs", ["sglang:token_usage"]],
  ["llamacpp:requests_processing", "llamacpp:requests_deferred", []],
];
function watchServer(conn, show) {
  if (conn?.kind !== "local") return () => {};
  let stopped = false, visible = false;
  const stop = () => { if (!stopped) { stopped = true; clearInterval(timer); if (visible) show(""); } };
  const poll = async () => {
    if (stopped) return;
    const r = await fetch(conn.base + "/metrics", { headers: bearer(secretOf(conn.id)) }).catch(() => null);
    const text = r?.ok ? await r.text() : "";
    const value = name => { const m = text.match(new RegExp("^" + name + "(?:\\{[^}]*\\})?\\s+(\\S+)", "m")); return m ? Number(m[1]) : undefined; };
    const [running, queued, cache] = METRICS.find(([name]) => value(name) !== undefined) || [];
    if (stopped) return;
    if (!running) return stop();
    const kv = cache.map(value).find(n => n !== undefined);
    visible = true;
    show(`Server: ${value(running)} running · ${value(queued) ?? 0} queued${kv !== undefined ? ` · KV ${Math.round(kv * 100)}%` : ""}`);
  };
  const timer = setInterval(poll, 2000);
  poll();
  return stop;
}

// chat completions for local servers, OpenAI-compatible APIs, OpenRouter and Z.AI
async function* openaiChat({ conn, model }, req, signal, opts, { via }) {
  const key = targetKey({ connectionId: conn.id, model });
  // sampling params are omitted unless the request or the profile sets one, so the server applies the
  // model's generation_config defaults (e.g. DeepSeek's recommended temp 1.0 / top_p 1.0)
  const options = streamOptionsByModel.has(key) ? streamOptionsByModel.get(key) : { include_usage: true, ...(conn.kind === "local" && { continuous_usage_stats: true }) };
  const body = { model, stream: true, stream_options: options ? { ...options } : undefined, ...req };
  const temperature = String(profileOf({ connectionId: conn.id, model }).temperature ?? "").trim();
  if (body.temperature === undefined && temperature !== "" && Number.isFinite(Number(temperature))) body.temperature = Number(temperature);
  const level = resolveLevel({ connectionId: conn.id, model }, opts);
  if (level && !kwargsRejected.has(key)) Object.assign(body, THINKING_WIRE[conn.kind]?.(level, catalogEntry({ connectionId: conn.id, model }), conn));
  // Z.AI expects assistant turns to carry reasoning_content (empty when a turn has none), and a tool-call
  // turn's own reasoning goes back with it (docs.z.ai thinking-mode, interleaved thinking). Other servers get neither field, nor the
  // replay only the Messages and Responses adapters read. Once tool use is over, the tools go: Z.AI takes tool_choice "auto" only.
  body.messages = body.messages.map(({ reasoning_content, replay, ...m }) => conn.kind === "zai" && m.role === "assistant" ? { ...m, reasoning_content: reasoning_content ?? "" } : m);
  if (body.tool_choice === "none") { delete body.tools; delete body.tool_choice; }
  const maxField = OPENAI_PRESETS[conn.preset]?.maxField;
  if (maxField && body.max_tokens !== undefined) { body[maxField] = body.max_tokens; delete body.max_tokens; }
  if (opts.responseFormat) body.response_format = { type: "json_schema", json_schema: { name: "result", strict: true, schema: opts.responseFormat } };
  // Privacy: OpenRouter requests never reach providers that store or train on prompts, and this is never
  // relaxed. OpenRouter provider selection docs: data_collection "deny" excludes providers that may store data. ZDR guide:
  // provider.zdr true routes only to zero-data-retention endpoints and fails when none remain; it is the connection's stricter switch.
  if (conn.kind === "openrouter") body.provider = { ...body.provider, data_collection: "deny", ...(conn.zdr && { zdr: true }) };
  const hasImages = req.messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === "image_url"));
  // OpenRouter docs "Model Fallbacks": a `models` list is tried in order, and any error (a rate limit included) moves to the next.
  // "Free Models Router": openrouter/free picks a free model that supports the request, image input included. Only free entries
  // go in, because a paid one would be billed, and at most 3, the cap OpenRouter documents for the fallbacks it maps to `models`.
  const plainId = id => id.replace(/:free$/, ""), own = new Set([model, plainId(model), catalogEntry({ connectionId: conn.id, model })?.slug].filter(Boolean));
  if (conn.kind === "openrouter" && !opts.noFallback && conn.freePool !== false && model !== "openrouter/free" && catalogEntry({ connectionId: conn.id, model })?.free) {
    const usable = t => t.connectionId === conn.id && t.model !== model && t.model !== "openrouter/free" && catalogEntry(t)?.free && !catalogEntry(t).blocked && (!hasImages || catalogEntry(t).vision);
    const models = [model, [...cfg.fallbacks, ...cfg.favorites, ...cfg.recents].find(usable)?.model, catalogEntry({ connectionId: conn.id, model: "openrouter/free" }) && "openrouter/free"].filter(Boolean);
    if (models.length > 1) body.models = models;
  }
  const url = conn.base + (conn.kind === "local" ? "/v1" : "") + "/chat/completions";
  let r, detail;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      r = await fetch(url, { method: "POST", signal, headers: { "Content-Type": "application/json", ...bearer(secretOf(conn.id)), ...(conn.kind === "openrouter" && { "X-OpenRouter-Metadata": "enabled" }) }, body: JSON.stringify(body, wellFormed) });
      if (r.ok) break;
      detail = redactSecrets(await r.text().catch(() => ""), conn.id);
      if (body.tools && [400, 404, 422, 500].includes(r.status) && TOOLS_REFUSED.test(detail)) throw Object.assign(new Error(`${conn.name} does not take tools for ${model}`), { toolsRefused: true, detail });
      const rejection = attempt < 2 && [400, 422].includes(r.status) ? detail : ""; // only these statuses say "unsupported parameter"
      if (body.chat_template_kwargs && /chat_template_kwargs/i.test(rejection)) {
        delete body.chat_template_kwargs;
        kwargsRejected.add(key);
      } else if (body.stream_options && /stream_options|include_usage|continuous_usage_stats/i.test(rejection)) {
        if (/continuous_usage_stats/i.test(rejection) && body.stream_options.continuous_usage_stats) delete body.stream_options.continuous_usage_stats;
        else delete body.stream_options;
        streamOptionsByModel.set(key, body.stream_options ? { ...body.stream_options } : null);
      } else break;
    }
  } catch (e) {
    if (e.name !== "TypeError") throw e;
    const origin = new URL(conn.base).protocol + "//*/*";
    const granted = !IS_FIREFOX || (await chrome.permissions.contains({ origins: [origin] }).catch(() => true));
    throw Object.assign(new Error(`cannot reach ${conn.base} (${e.message})` + (granted ? "" : " — grant 'Access your data for all websites' in about:addons → Knowledge Wizard → Permissions")), { network: true });
  }
  if (!r.ok) {
    const failure = parseJson(detail);
    // OpenRouter router metadata docs, "No Providers Available (404)": the provider filters (here the privacy rule) removed every
    // endpoint before submission, attempt 0. A model the catalog no longer lists is retired, not blocked.
    const policy = conn.kind === "openrouter" && r.status === 404 && !!catalogEntry({ connectionId: conn.id, model }) &&
      (failure?.openrouter_metadata?.attempt === 0 || /no allowed providers|data policy|zero data retention|no endpoints found/i.test(failure?.error?.message || ""));
    const err = new Error(policy ? `No provider for ${model} meets your privacy setting (${conn.zdr ? "zero data retention" : "no storing or training on prompts"}).`
      : (llmErrorText(r.status, failure?.error) || `${r.status}: ${detail.slice(0, 400) || r.statusText}`) +
        (hasImages && [400, 415, 422].includes(r.status) ? " — This request includes images. Check that the selected model and server accept image input and this number of images." : ""));
    if (policy) { err.policy = true; await setModelBlocked(conn, model, conn.zdr ? "zdr" : "deny"); }
    err.status = r.status;
    err.detail = detail;
    const overflow = parseOverflow(detail), wait = Number(r.headers.get("retry-after"));
    if (overflow) err.overflow = overflow; // consumed by: the overflow retry (budget.js, overview.js)
    if (wait > 0) { err.retryAfter = wait; err.message += ` — retry in ${wait} s`; } // consumed by: the retry after a rate limit (stream.js)
    throw err;
  }
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "", called = false;
  // Tool calls as they stream: the id and the name may come in separate deltas, the name whole (assigned, not appended),
  // and a server that numbers every call 0 (Ollama) starts the next one with a new id or name. They are complete when the
  // choice finishes, whatever finish reason a server gives then.
  const calls = [];
  const finished = function* () { for (const c of calls.splice(0)) if (c.name) { called = true; yield { tool: { id: c.id || "call_" + crypto.randomUUID().slice(0, 8), name: c.name, arguments: c.arguments || "{}" } }; } };
  read: while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") break read;
      const chunk = parseJson(data);
      if (!chunk) continue; // keep-alive or partial line
      if (chunk.error) throw Object.assign(new Error(redactSecrets(llmErrorText(chunk.error.code ?? 502, chunk.error) || `${chunk.error.code ?? 502}: ${chunk.error.message ?? "stream error"}`, conn.id)), { status: Number(chunk.error.code) || 502, detail: redactSecrets(JSON.stringify(chunk.error), conn.id) });
      // OpenRouter names the serving provider with X-OpenRouter-Metadata
      const meta = chunk.openrouter_metadata;
      via.provider ??= chunk.provider || meta?.endpoints?.available?.find(e => e.selected)?.provider || meta?.attempts?.findLast(a => a.status >= 200 && a.status < 300)?.provider || undefined;
      // with a free list, the answering model can be another one; its own id, the id without :free or its canonical slug is not
      if (body.models && chunk.model && via.model === model && !own.has(chunk.model) && !own.has(plainId(chunk.model))) {
        const failed = meta?.attempts?.find(a => a.status >= 400)?.status;
        via.model = chunk.model;
        via.fallback ||= { from: { connectionId: conn.id, model }, reason: failed ? String(failed) : "busy" };
      }
      const ch = chunk.choices?.[0] || {}, delta = ch.delta || {};
      // reasoning_details repeats reasoning on OpenRouter, so it only counts when no plain field carries the text
      const reasoning = delta.reasoning_content || delta.reasoning || delta.reasoning_details?.map(x => x.text ?? x.summary ?? "").join("");
      if ((delta.content || reasoning) && via.model === model && catalogEntry({ connectionId: conn.id, model })?.blocked) await setModelBlocked(conn, model, undefined);
      for (const t of delta.tool_calls || []) {
        let call = calls.findLast(c => c.index === t.index);
        if (!call || (t.id && call.id && t.id !== call.id) || (t.function?.name && call.name && t.function.name !== call.name)) calls.push(call = { index: t.index, id: "", name: "", arguments: "" });
        if (t.id) call.id = t.id;
        if (t.function?.name) call.name = t.function.name;
        call.arguments += t.function?.arguments || "";
      }
      if (ch.finish_reason) yield* finished();
      if (delta.content || reasoning || ch.finish_reason || chunk.usage)
        yield { c: delta.content, r: reasoning || undefined, fin: ch.finish_reason ? (called ? "tool_calls" : FIN[ch.finish_reason] || "stop") : undefined,
          usage: chunk.usage && { ...chunk.usage, reasoning_tokens: chunk.usage.reasoning_tokens ?? chunk.usage.completion_tokens_details?.reasoning_tokens } };
    }
  }
  if (calls.length) { yield* finished(); yield { fin: "tool_calls" }; } // the stream ended without a finish reason after its calls
}
