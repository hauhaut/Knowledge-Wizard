"use strict";

// ---------- streaming an answer ----------
// A stream that sends nothing for this long is dropped and its answer kept; a model's profile can set another number of seconds.
// The watch starts with the first data: a long prompt is legitimately silent while the server reads it.
const STALL_SECONDS = 120;
// A rate limit that asks for a longer wait than this is reported instead of slept through
const MAX_RETRY_SECONDS = 120;
// The model's reasoning in a block before the answer. While the model thinks (`live`) it is one line, "Thinking…", with the
// reasoning behind it for a reader who opens it, so that long reasoning does not fill the window; with Show the model's reasoning
// while it thinks on (Settings → Output) it is open as it is written. It folds when the answer starts. A kept reasoning that comes
// back with its answer (`text`) is folded under "Reasoning". The block is chrome at the start of the answer element, which
// renderMarkdown keeps; kwOwner is the record it belongs to, so a render of another answer drops it (turns.js).
function thinkingBlock(el, owner, text = "", live = false) {
  [...el.children].filter(c => c.kwChrome === "start").forEach(c => c.remove());
  const block = document.createElement("details"), head = document.createElement("summary"), body = document.createElement("div");
  Object.assign(block, { className: "thinking", open: live && !!cfg.showReasoning, kwChrome: "start", kwOwner: owner, kwHead: head, kwBody: body });
  head.textContent = live ? "Thinking…" : "Reasoning";
  body.className = "thinking-text";
  body.tabIndex = 0; // a box that scrolls takes the keyboard
  body.setAttribute("role", "group"); // a name belongs to a role (axe aria-prohibited-attr); a group is no landmark, so several answers may each have one
  body.setAttribute("aria-label", "Model reasoning");
  body.textContent = text;
  block.append(head, body);
  el.prepend(block);
  return block;
}
$("showReasoning").addEventListener("change", () => saveCfg({ showReasoning: $("showReasoning").checked }));
$("stallSeconds").addEventListener("change", () => cfg.selection && saveProfile(cfg.selection, { stallSeconds: $("stallSeconds").value.trim() === "" ? undefined : Math.max(5, Number($("stallSeconds").value) || STALL_SECONDS) }));

async function streamChat(messages, maxTok, el, signal, onPhase = setPhase, onUsage, startedAt = Date.now(), opts = {}) {
  let text = "", reasonChars = 0, fin = "", frame = null, usage, via, retried = false;
  const prefix = opts.prefix || ""; // an answer cut off earlier: it stays on screen in front of this stream's text and is part of what is returned
  let think, thought = "", unpainted = ""; // the reasoning block, the reasoning so far, and the part of it the block does not show yet
  const rec = recordOf(el);
  // a Continue carries on the answer and its reasoning: what the record keeps of it, or with Keep reasoning in history off, what its block
  // shows, which this stream's block replaces
  const earlier = prefix ? rec?.reasoning ?? [...el.children].find(c => c.kwChrome === "start")?.kwBody?.textContent ?? "" : "";
  opts = { localOnly: workspace.localOnly, target: cfg.selection, ...opts }; // the retry after a rate limit goes where the first request went
  const target = opts.target || cfg.selection, headroom = reasoningHeadroom(target, opts);
  const owner = workspace, model = target?.model || "", requestedAt = Date.now();
  const stopWatch = watchServer(connectionOf(target?.connectionId), text => { $("serverActivity").textContent = text; $("serverActivity").hidden = !text; });
  let firstTokenAt, firstAnswerAt;
  let reasonTokens, countedChars = 0;
  // the request runs under its own signal: the caller's Stop and the stall watch both abort it
  signal.throwIfAborted();
  const seconds = Number(target && profileOf(target).stallSeconds) || STALL_SECONDS, request = new AbortController();
  const stalled = Object.assign(new Error(`the model sent no data for ${seconds} s`), { stalled: true });
  const relay = () => request.abort(signal.reason);
  signal.addEventListener("abort", relay, { once: true });
  let silence;
  const paintReasoning = () => {
    const body = think.kwBody, atEnd = body.scrollHeight - body.scrollTop - body.clientHeight < 8, out = $("out"), follow = out.scrollHeight - out.scrollTop - out.clientHeight < 80;
    body.append(unpainted);
    unpainted = "";
    if (atEnd) body.scrollTop = body.scrollHeight;
    if (follow) out.scrollTop = out.scrollHeight; // the reader at the bottom keeps the reasoning in view, as renderInto does for the answer
  };
  try {
    for (;;) try {
      // a question that may use the library goes through libtools.js, which answers the model's tool calls in between
      for await (const d of (opts.library ? libtoolsAnswer : chatStream)({ messages, max_tokens: maxTok + headroom }, request.signal, opts)) {
        signal.throwIfAborted();
        clearTimeout(silence);
        silence = setTimeout(() => request.abort(stalled), seconds * 1000);
        if (d.restart) text = ""; // what the model wrote before it called a tool is not the answer
        if (d.c || d.r) { firstTokenAt ??= Date.now(); stopWatch(); }
        if (d.c) {
          firstAnswerAt ??= Date.now();
          onPhase("Writing…");
          // the answer starts: the block folds, open or not, and its line says how long the model thought. Once: a reader who opens it
          // after that keeps it open
          if (think && !think.kwThought) { think.kwThought = true; think.open = false; think.kwHead.textContent = "Thought for " + Math.max(1, Math.round((Date.now() - firstTokenAt) / 1000)) + " s"; }
          text += d.c;
        }
        if (d.r) { reasonChars += d.r.length; thought += d.r; unpainted += d.r; think ??= thinkingBlock(el, rec, "", true); }
        if ((d.c || d.r) && frame === null) frame = requestAnimationFrame(() => {
          frame = null;
          if (signal.aborted) return;
          if (unpainted) paintReasoning();
          if (text) renderInto(el, prefix + text, { streaming: true });
        });
        if (!text && reasonChars && (d.r || d.usage)) {
          const reported = [d.usage?.completion_tokens_details?.reasoning_tokens, d.usage?.reasoning_tokens, d.usage?.completion_tokens].find(n => Number.isFinite(n) && n > 0);
          if (reported !== undefined) { reasonTokens = reported; countedChars = reasonChars; }
          const estimated = reasonTokens === undefined || reasonChars > countedChars;
          const tokens = (reasonTokens || 0) + Math.ceil((reasonChars - countedChars) / 4);
          onPhase(`Thinking (${estimated ? "~" : ""}${tokens < 100 ? tokens : (tokens / 1000).toFixed(1) + "k"} tokens)…`);
        }
        if (d.fin) fin = d.fin;
        if (d.usage) usage = d.usage;
        via ??= d.via;
      }
      break;
    } catch (e) {
      signal.throwIfAborted();
      if (request.signal.reason === stalled) { fin ||= "stalled"; break; } // an answer that finished but never closed the stream is done
      // a rate limit that says when to come back, before anything was answered: wait in view, then ask once more. OpenRouter's
      // 429 for its shared upstream pool says nothing, and counts as 15 seconds.
      const wait = e.retryAfter ?? (e.status === 429 && /limit_source\W+upstream_provider_shared_pool/.test(e.detail || "") ? 15 : 0);
      if (retried || text || reasonChars || !(wait > 0 && wait <= MAX_RETRY_SECONDS)) throw e;
      retried = true;
      for (let until = Date.now() + wait * 1000, left; (left = until - Date.now()) > 0;) {
        onPhase(`Rate limited. Retrying in ${Math.ceil(left / 1000)} s…`);
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, Math.min(1000, left));
          signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
        });
      }
      onPhase("Waiting for model…");
    }
    signal.throwIfAborted();
    if (unpainted) paintReasoning();
    if (!text) {
      if (think) think.kwHead.textContent = "Thinking (no answer)";
      if (fin === "stalled") throw new Error(stalled.message + (reasonChars ? " while it was thinking, so there is no answer to keep" : "") + ".");
      if (reasonChars)
        throw new Error(
          `the model produced only hidden reasoning (${reasonChars.toLocaleString()} chars` +
            (fin === "length" ? `, hit max_tokens even with ${headroom.toLocaleString()} extra thinking headroom` : "") +
            ") — try again, pick a lower reasoning level, raise this level's headroom in Settings → Models & profiles, or use a non-reasoning model"
        );
      throw new Error("model returned nothing" + (fin ? ` (finish_reason: ${fin})` : ""));
    }
    // A Continue carries the same answer on: the reasoning of it stays, this stream's after it, kept in the record as the setting says.
    // Any other request replaces the answer, its reasoning with it, so a block left from the answer before goes when this one had none.
    const reasoning = [earlier, thought].filter(Boolean).join("\n\n");
    if (rec) { if (cfg.keepReasoning && reasoning) rec.reasoning = reasoning; else delete rec.reasoning; }
    if (think && prefix) think.kwBody.textContent = reasoning || thought;
    else if (!think) [...el.children].filter(c => c.kwChrome === "start" && !prefix).forEach(c => c.remove());
    if (workspace === owner) {
      workspace.lastUsage = { model, at: new Date().toISOString(), input: Number.isFinite(usage?.prompt_tokens) ? usage.prompt_tokens : null, output: Number.isFinite(usage?.completion_tokens) ? usage.completion_tokens : null, cost: Number.isFinite(usage?.cost) ? usage.cost : null, via, fin,
        timing: { preparationMs: requestedAt - startedAt, firstTokenMs: firstTokenAt - requestedAt, firstAnswerMs: firstAnswerAt - requestedAt, totalMs: Date.now() - startedAt } };
      if (rec) rec.usage = workspace.lastUsage;
      onUsage?.(workspace.lastUsage);
    }
    renderInto(el, prefix + text, { final: true }); // after the record has its usage: the footer reads it
    if (workspace === owner) renderUsage();
    // The prompt the server counted, over the characters sent, is this model's characters per token. Short prompts carry the
    // template's overhead and images add tokens that are not characters, so neither calibrates, nor a prompt with tool schemas.
    const answered = via ? { connectionId: via.connectionId, model: via.model } : target;
    if (usage?.prompt_tokens >= 2000 && !usage.tools && answered && !messages.some(m => Array.isArray(m.content) && m.content.some(p => p.type === "image_url"))) {
      const ratio = Math.round(10 * Math.min(8, Math.max(1.5, messageChars(messages) / usage.prompt_tokens))) / 10;
      if (ratio !== charsPerToken(answered)) saveProfile(answered, { charsPerToken: ratio });
    }
    return prefix + text;
  } catch (e) {
    // Stop, or a failure, while the model still thinks: its line says how the request ended, not that the model is thinking
    if (think?.kwHead.textContent === "Thinking…") think.kwHead.textContent = signal.aborted ? "Stopped while thinking" : "Failed while thinking";
    throw e;
  } finally {
    stopWatch();
    clearTimeout(silence);
    signal.removeEventListener("abort", relay);
    if (frame !== null) cancelAnimationFrame(frame);
  }
}
