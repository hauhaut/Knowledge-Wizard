"use strict";

// ---------- how much text fits ----------
// A request carries source text and the conversation so far, and leaves room inside the model's window for the answer, its
// reasoning and any images. Characters stand in for tokens through a ratio that starts at 3.0 (English prose runs near 4, code and
// numbers lower) and follows what the server counts for this model (usage.prompt_tokens, see streamChat), kept in its profile.
const CHARS_PER_TOKEN = 3.0, IMAGE_TOKENS = 2000, SPARE_TOKENS = 2000, MIN_BUDGET = 2000;
const ANSWER_TOKENS = { short: 2500, medium: 5000, detailed: 10000 };

// a length the table does not name (a workspace file's "constructor") is medium, not an Object property
const answerTokens = (length = cfg.length) => Object.hasOwn(ANSWER_TOKENS, length) ? ANSWER_TOKENS[length] : ANSWER_TOKENS.medium;
const charsPerToken = (t = cfg.selection) => (t && profileOf(t).charsPerToken) || CHARS_PER_TOKEN;
const messageChars = messages => messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : m.content.filter(p => p.type === "text").reduce((k, p) => k + p.text.length, 0)), 0);

// What a request carries, in order of priority: the system message (workspace.js workspaceSystem), the sources (up to their limit) and
// the material attached to the question, the source summaries, the question and the newest turn. The rest of the conversation takes
// what room is left, newest turns first, and the oldest are left out. `extra` is the characters of the question; `room` the characters
// the turns may take when a refusal has settled it, else what the window leaves; `prefs` the question's own Length and thinking (a
// prompt's), or a Studio request's own answer tokens and level (extract-table.js askStructured), whose answer and reasoning the request
// asks room for. Returns how many of the oldest turns are left out and the characters of source text that fit beside the rest.
function conversationFit(extra = 0, material = [], room, prefs) {
  const included = workspace.sources.filter(s => s.included !== false), images = sourceImages([...included, ...material]).length;
  const summaries = included.reduce((n, s) => n + (s.summary ? s.summary.length : 0), 0), system = workspaceSystem().length;
  const want = Math.min(sourceLimit(workspace.sources), readySources(workspace.sources).reduce((n, s) => n + s.text.length, 0)) + Math.min(Number(cfg.maxChars) || DEFAULTS.maxChars, material.reduce((n, m) => n + m.text.length, 0));
  const asked = { answer: prefs?.answer ?? answerTokens(prefs?.length), headroom: reasoningHeadroom(cfg.selection, { thinking: prefs?.thinking, level: prefs?.level }), images };
  room ??= fitChars(asked) - system - want - summaries - extra;
  let left = conversationTurns.length, kept = 0;
  while (left && (left === conversationTurns.length || kept + turnChars(conversationTurns[left - 1]) <= room)) kept += turnChars(conversationTurns[--left]);
  return { left, chars: fitChars({ ...asked, history: system + summaries + extra + kept }) };
}

// Characters of source text that fit: (window - answer - reasoning headroom - images - spare) x characters per token, less the conversation
function fitChars({ window = cfg.contextTokens, answer = answerTokens(), headroom = reasoningHeadroom(cfg.selection), images = 0, history = 0, cpt = charsPerToken() } = {}) {
  return Math.max(MIN_BUDGET, Math.floor((window - answer - headroom - images * IMAGE_TOKENS - SPARE_TOKENS) * cpt - history));
}

// One source summarized on its own: the character limit, or less when the window cannot hold that much beside the system message
const summaryChars = source => Math.min(Number(cfg.maxChars) || DEFAULTS.maxChars, fitChars({ images: sourceImages([source]).length, history: workspaceSystem().length }));

// All the text one question may carry: its sources and its attached material (`material`) beside the conversation it keeps
const questionChars = (question, material, prefs) => conversationFit(question.length, material, undefined, prefs).chars;

// ---------- when the server says it is too long ----------
// The characters of source text a refused request may carry instead. The refusal's numbers are in tokens: `limit` is the window and
// `requested` what the server counted. Every engine's wording is taken as the prompt alone; where it counted the answer too the
// result is smaller than it had to be, never larger. The window keeps a tenth in reserve beside the answer and its reasoning, and
// the excess is turned into characters at this request's own ratio. A refusal without numbers takes out half of what was sent. The
// oldest turns go first (req.kept: the sizes of the turns it carried, oldest first; the newest stays), and what they cannot give comes off
// the source text. Returns the characters of source text and, for a request that carried turns, the characters the turns may keep.
function overflowChars({ limit, requested }, req, used, headroom) {
  const kept = req.kept?.reduce((n, size) => n + size, 0) || 0, older = kept - (req.kept?.at(-1) || 0);
  const cut = limit && requested ? Math.max(requested - (0.9 * limit - req.max_tokens - headroom), 0.1 * requested) * messageChars(req.messages) / requested : (used + kept) / 2;
  const fromTurns = Math.min(cut, older);
  return { chars: Math.max(MIN_BUDGET, Math.floor(used - (cut - fromTurns))), room: req.kept && kept - fromTurns };
}

// A window that only a refusal revealed is kept where the server's own report would be (the catalog's `seen`), unless the user
// typed one or the server reports one now
function learnWindow(t, limit) {
  const catalog = cfg.catalogs[t.connectionId];
  if (limit && !profileOf(t).contextTokens && !catalogEntry(t)?.ctx && catalog?.seen?.[t.model] !== limit)
    saveCfg({ catalogs: { ...cfg.catalogs, [t.connectionId]: { ...catalog, seen: { ...catalog?.seen, [t.model]: limit } } } });
}

// One answer, streamed into `el` from `build(chars, room)`: a request (messages, max_tokens, used = the source characters in it) whose source
// text is limited to `chars`. A request with a conversation also says how many of its oldest turns it left out (left) and the sizes of
// those it carried (kept); `room`, which only a retry has, is the characters of conversation it may carry. A refusal for being too long
// rebuilds it from what the server said, and tries once more. The answer's record keeps how many turns it was asked without.
// onUsage (in the options): told the tokens and cost of the request that answered (stream.js)
async function streamFitted(build, chars, el, signal, onPhase, startedAt, { onUsage, ...opts } = {}) {
  opts = { target: cfg.selection, ...opts }; // the retry goes where the first attempt went, whatever another view picks meanwhile
  for (let attempt = 0, room; ; attempt++) {
    const req = build(chars, room);
    try {
      const answer = await streamChat(req.messages, req.max_tokens, el, signal, onPhase, onUsage, attempt ? Date.now() : startedAt, opts), rec = recordOf(el);
      if (rec && req.kept) { if (req.left) rec.left = req.left; else delete rec.left; }
      if (rec && req.read) { if (Object.keys(req.read).length) rec.read = req.read; else delete rec.read; }
      // what it cut, its summary of all of it carried; a Continue's answer holds the part before it too, so a source counts only when both
      // requests carried that summary
      if (rec && req.whole) { const whole = opts.prefix ? req.whole.filter(ref => rec.whole?.includes(ref)) : req.whole; if (whole.length) rec.whole = whole; else delete rec.whole; }
      return answer;
    } catch (e) {
      signal.throwIfAborted();
      if (attempt || !e.overflow) throw e;
      const target = opts.target || cfg.selection;
      ({ chars, room } = overflowChars(e.overflow, req, req.used, reasoningHeadroom(target, opts)));
      learnWindow(target, e.overflow.limit);
      const left = req.kept ? conversationFit(0, [], room).left : 0;
      onPhase(`Too long for this model${e.overflow.limit ? `'s window (${e.overflow.limit.toLocaleString()} tokens)` : ""}. Retrying with ${chars.toLocaleString()} characters of source text${left > req.left ? ` and ${plural(left, "earlier turn")} left out` : ""}…`);
    }
  }
}
