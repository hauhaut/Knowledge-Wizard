"use strict";

// ---------- library tools ----------
// Models search the user's library themselves, under two rules:
//   nothing by default: library text enters a request only when the model asks for it, for this question;
//   fetch the least that answers: a search shows compact hits, a read returns the span of a hit that bears on its focus, and
//   more only on request.
// search_library and read_library are offered when the setting lets the model search, the model takes tools and the library holds
// something it may read. Each read becomes a [S#] source of the question, and the answer's footer says what was searched and read
// and how many characters that added. Library mode searches for the question first; without tools it sends the best spans instead.
const LIBTOOLS_HITS = 5, LIBTOOLS_MAX_HITS = 8, LIBTOOLS_SNIPPET = 200, LIBTOOLS_READ = 2500, LIBTOOLS_MORE = 16000, LIBTOOLS_CALLS = 10, LIBTOOLS_ONESHOT = 40000; // ceilings for 262k–1M windows
// the characters of a read's focus that count, and of a query a search that finds nothing echoes: the tools ask for a few words
const LIBTOOLS_WORDS = 200;
// A hit whose score is under a fifth of the best hit's shares only a common word or two with the query (on the labelled fixture
// queries every relevant document scores 0.27 or more of the best, and 47 of the 50 others under 0.2), so a search leaves it out
const LIBTOOLS_WEAK = 0.2;
// the kinds a model may name, and the library's kinds behind each
const LIBTOOLS_KINDS = { page: ["article", "selection", "capture", "region"], pdf: ["pdf"], video: ["video", "audio"], file: ["file", "image", "document", "spreadsheet", "slides", "book"], note: ["note"], highlight: ["highlight"], "earlier answer": ["conversation"] };
// Tool-call markup a model writes when its server does not parse tool calls: vLLM without --enable-auto-tool-choice answers a
// request with tools as a plain completion (vllm chat_completion/message_assembly.py, keeps_tool_calls). These are the markers
// of the Hermes/Qwen/GLM, Mistral, Llama 3, DeepSeek and Kimi tool parsers.
const LIBTOOLS_MARKUP = /<tool_call>|<\|tool_call|\[TOOL_CALLS\]|<\|python_tag\|>|tool▁calls▁begin|<\|tool_calls_section_begin\|>/;
const libtoolsKind = kind => Object.keys(LIBTOOLS_KINDS).find(name => LIBTOOLS_KINDS[name].includes(kind)) || kind;
const libtoolsDay = at => new Date(at).toISOString().slice(0, 10);

// Whether a model takes tools: true, false, or null when only a request can tell. Anthropic and the
// ChatGPT backend do; OpenRouter's catalog (supported_parameters) and LM Studio's model list (tool_use) say so; any other model is
// offered tools, and its refusal or its first parsed call is kept in its catalog entry until its model list is read again (for a
// model its connection does not list, until the panel closes).
const libtoolsLearned = new Map();
const libtoolsSupport = t => ["anthropic", "codex"].includes(connectionOf(t.connectionId)?.kind) || (catalogEntry(t)?.tools ?? libtoolsLearned.get(targetKey(t)) ?? null);
const libtoolsLearn = (t, tools) => catalogEntry(t) ? saveCfg({ catalogs: { ...cfg.catalogs, [t.connectionId]: { ...cfg.catalogs[t.connectionId], models: modelsOf(t.connectionId).map(m => m.id === t.model ? { ...m, tools } : m) } } }) : libtoolsLearned.set(targetKey(t), tools);

// What a question may get from the library with this model: { cloud, tools }. cloud: the request may reach a model on another
// network (this one, or a hosted fallback), so nothing saved in a Local-only workspace may go. tools: the two schemas, or null when
// the setting does not let this model search, the model refused tools, or the library holds nothing this model may read. Fail
// open: a library that cannot be read leaves the question without tools.
// Whether what a question carries may reach a model on another network: the target's own server, or a hosted fallback
function libraryCloud(t, localOnly) {
  const conn = t && connectionOf(t.connectionId);
  return !conn || !isLocalBase(conn.base) || (cfg.allowCloudFallback && !localOnly);
}

async function libtoolsOffer(t, localOnly) {
  const conn = t && connectionOf(t.connectionId), cloud = libraryCloud(t, localOnly);
  if (!conn || libtoolsSupport(t) === false || !(cfg.libraryTools === "all" || (cfg.libraryTools === "local" && isLocalBase(conn.base)))) return { cloud, tools: null };
  try { await libraryFlush(); await libraryOpen(); } catch { return { cloud, tools: null }; } // a workspace saved a moment ago, Local only or not, counts as it is now
  const newest = libraryNewest(d => !(cloud && libraryPrivate(d)));
  const docs = [...libraryDocs].filter(([doc, d]) => newest.get(d.content) === doc && libraryPasses(d, { cloud, not: workspace.id })).map(([, d]) => d);
  if (!docs.length) return { cloud, tools: null };
  const kinds = new Map(), saved = docs.map(d => d.saved).sort((a, b) => a - b);
  for (const d of docs) kinds.set(libtoolsKind(d.kind), (kinds.get(libtoolsKind(d.kind)) || 0) + 1);
  const overview = `It holds ${docs.length} item${docs.length === 1 ? "" : "s"} (${[...kinds].map(([kind, n]) => `${n} ${kind}${n === 1 ? "" : "s"}`).join(", ")}), saved ${libtoolsDay(saved[0])} to ${libtoolsDay(saved.at(-1))}.`;
  return { cloud, tools: [
    { type: "function", function: { name: "search_library", description: `Search the user's saved library: pages, PDFs, videos, files, notes, highlights and earlier answers. ${overview} Search only when the question needs the user's saved material or earlier work, never for general knowledge or for sources already supplied here. Several short, specific queries (names, numbers, terms) beat one long one. Each hit has a short snippet; read only hits that look relevant.`,
      parameters: { type: "object", properties: {
        query: { type: "string", description: "A few specific words" },
        kinds: { type: "array", items: { type: "string", enum: Object.keys(LIBTOOLS_KINDS) }, description: "Only these kinds" },
        site: { type: "string", description: "Only this host name, such as example.com" },
        since: { type: "string", description: "Only items saved on or after this date, YYYY-MM-DD" },
        limit: { type: "integer", minimum: 1, maximum: LIBTOOLS_MAX_HITS, description: `How many hits, ${LIBTOOLS_HITS} if not given` },
      }, required: ["query"] } } },
    { type: "function", function: { name: "read_library", description: `Read the passages of a search hit that bear on focus, up to ${LIBTOOLS_READ.toLocaleString("en")} characters. The result names its source [S#]: cite it like the other sources. An earlier answer is not evidence; read the sources it names. more: true adds the text around what you already read; use it only when those passages do not answer the question.`,
      parameters: { type: "object", properties: {
        id: { type: "string", description: "The id of a search hit" },
        focus: { type: "string", description: "What to look for in it" },
        more: { type: "boolean", description: "Read the text around what was already read" },
      }, required: ["id"] } } },
  ] };
}

// ---------- spans ----------
// The library's stemmer strips regular endings only, so "fed" never meets "feed". Irregular past forms of common English verbs
// count as their base form (stemmed as the index stems it) on both sides of a match; forms that are as often nouns of their own
// (rose, saw, felt, fell, ground, left, wound, bound, lay, lit, bore) are left out.
const LIBTOOLS_IRREGULAR = new Map(("arose:arise ate:eat eaten:eat beaten:beat became:become began:begin begun:begin bent:bend bit:bite bitten:bite bled:bleed " +
  "blew:blow blown:blow bought:buy bred:breed brought:bring broke:break broken:break built:build burnt:burn caught:catch chose:choose chosen:choose " +
  "clung:cling crept:creep dealt:deal drew:draw drawn:draw drank:drink drunk:drink drove:drive driven:drive dug:dig dwelt:dwell fed:feed fallen:fall " +
  "fled:flee flew:fly flown:fly fought:fight found:find froze:freeze frozen:freeze forgot:forget forgotten:forget forgave:forgive forgiven:forgive " +
  "gave:give given:give gone:go went:go got:get gotten:get grew:grow grown:grow hid:hide hidden:hide held:hold hung:hang kept:keep knelt:kneel " +
  "knew:know known:know led:lead leapt:leap learnt:learn lent:lend lost:lose made:make meant:mean met:meet paid:pay ran:run rang:ring rung:ring " +
  "rode:ride ridden:ride risen:rise sang:sing sung:sing sank:sink sunk:sink sat:sit seen:see sent:send sold:sell sought:seek shook:shake shaken:shake " +
  "shone:shine shot:shoot shown:show shrank:shrink slept:sleep slid:slide spoke:speak spoken:speak sped:speed spent:spend spun:spin sprang:spring " +
  "sprung:spring stole:steal stolen:steal stood:stand struck:strike stuck:stick stung:sting swam:swim swum:swim swept:sweep swore:swear sworn:swear " +
  "swung:swing taught:teach thought:think threw:throw thrown:throw told:tell took:take taken:take tore:tear torn:tear understood:understand " +
  "woke:wake woken:wake wore:wear worn:wear wove:weave woven:weave wept:weep won:win wrote:write written:write").split(" ").map(pair => { const [form, base] = pair.split(":"); return [form, libraryTerm(base)]; }));
// the terms of a text as spans match them: the library's terms, an irregular form as its base
const libtoolsTerms = text => new Set([...libraryTerms(text)].map(t => LIBTOOLS_IRREGULAR.get(t) ?? t));

// A text's sentences with where each starts and the words it holds: every line on its own (a heading, list item or table row),
// and within a line the sentences Intl.Segmenter finds
const libtoolsSegments = new Intl.Segmenter(undefined, { granularity: "sentence" });
function libtoolsSentences(text) {
  const out = [];
  for (const line of text.matchAll(/[^\n]+/g)) for (const s of libtoolsSegments.segment(line[0])) {
    const sentence = s.segment.trim();
    if (sentence) out.push({ at: line.index + s.index + s.segment.indexOf(sentence[0]), text: sentence, terms: libtoolsTerms(sentence) });
  }
  return out;
}

// Each sentence's overlap with the words of a focus: the terms it holds (a term of four letters or more also as the start of a
// word, as the index matches them), each weighted by how few sentences hold it. A question for an amount (how many, how long,
// what temperature…) expects a number as its answer (expected answer type, as question answering systems classify it): its
// question word is no term, and a sentence that holds a number gains the weight of the rarest term.
const LIBTOOLS_QUANTITY = /\bhow (many|much|long|often|far|old|big|fast|high|large|tall|deep|hot|cold|heavy|soon)\b|\bwhat (?:temperature|speed|size|age|year|date|percentage|amount|number|rate|price|cost|slope|ratio)\b|\bwhen\b/i;
const LIBTOOLS_NUMBER = /\d|\b(?:one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|twenty|thirty|hundred|thousand|million|billion|once|twice|half|dozen)\b/i;
function libtoolsScores(sentences, focus) {
  const terms = libtoolsTerms(focus), quantity = LIBTOOLS_QUANTITY.exec(focus);
  if (quantity?.[1]) terms.delete(libraryTerm(quantity[1]));
  const wanted = [...terms], hits = sentences.map(s => { const words = [...s.terms]; return wanted.filter(t => s.terms.has(t) || (t.length > 3 && words.some(w => w.startsWith(t)))); }), df = new Map();
  for (const hit of hits) for (const t of hit) df.set(t, (df.get(t) || 0) + 1);
  const weight = t => Math.log(1 + sentences.length / df.get(t)), rarest = Math.max(0, ...[...df.keys()].map(weight));
  return hits.map((hit, i) => hit.reduce((n, t) => n + weight(t), 0) + (quantity && hit.length && LIBTOOLS_NUMBER.test(sentences[i].text) ? rarest : 0));
}

// The sentences to give, in document order, within cap characters, leaving out those `usable` refuses: around a set of sentences
// already given, the nearest ones on both sides; else the best scoring first, each with the sentence before and after it (an
// answer often sits a sentence from the words that found it), until the span holds LIBTOOLS_SPAN characters, and the nearest ones
// around them when the matching sentences hold less; else, when no sentence holds a focus word, the sentences from index `from` on
const LIBTOOLS_SPAN = 1200;
function libtoolsSpan(sentences, { scores, around, from = 0 }, cap, usable) {
  const picked = new Set(), until = Math.min(cap, LIBTOOLS_SPAN);
  let size = 0;
  // each sentence counts with the longest separator it can get in libtoolsJoin, the 7 characters of a gap mark, so the text stays within cap
  const take = i => i >= 0 && i < sentences.length && !picked.has(i) && !around?.has(i) && usable(i) && size + sentences[i].text.length + 7 <= cap && !!picked.add(i) && (size += sentences[i].text.length + 7);
  const grow = (seeds, limit) => { for (let wave = [...seeds]; wave.length && size < limit;) wave = wave.flatMap(i => [i - 1, i + 1]).filter(take); };
  if (around) grow(around, cap);
  else if (scores?.some(score => score > 0)) {
    for (const i of scores.map((_, i) => i).filter(i => scores[i] > 0).sort((a, b) => scores[b] - scores[a] || a - b)) {
      if (size >= until) break;
      if (take(i)) { take(i - 1); take(i + 1); }
    }
    grow(picked, until);
  } else for (let i = from; i < sentences.length && take(i); i++);
  return [...picked].sort((a, b) => a - b);
}

// Picked sentences as text: neighbours keep the text between them in the document, and a gap is marked […]
const libtoolsJoin = (text, sentences, picked) => picked.map((i, n) => (!n ? "" : i === picked[n - 1] + 1 ? text.slice(sentences[i - 1].at + sentences[i - 1].text.length, sentences[i].at) : "\n\n[…]\n\n") + sentences[i].text).join("");

// The whole saved text of a document and its sentences, kept for the conversation so that reading it again is local. A copy that holds a
// Google editor's menus says it has to be read again instead (sites-google.js googleShell).
let libtoolsTexts = new Map(), libtoolsTextsFor;
async function libtoolsText(doc, d) {
  if (libtoolsTextsFor !== workspace.id) { libtoolsTexts = new Map(); libtoolsTextsFor = workspace.id; }
  const key = doc + "|" + d.content;
  if (!libtoolsTexts.has(key)) {
    const saved = (await libraryRecords(Array.from({ length: d.n }, (_, i) => libraryKey(doc, i)))).map(chunk => chunk?.text || "").join(""), text = googleShell(d.url, saved) ? LIBRARY_SHELL_NOTE : saved;
    libtoolsTexts.set(key, { text, sentences: libtoolsSentences(text) });
  }
  return libtoolsTexts.get(key);
}

// ---------- the tools ----------
// A hit is { id, title, kind, site, saved, snippet, summary? }: the snippet is ≤200 characters of its best chunk around the words of
// the query (its best sentence, from a little before the first word that matched), the summary the first line of a saved summary
async function libtoolsSearch({ query, kinds, site, since, limit }, lib) {
  query = String(query ?? "").trim();
  if (!query) return "Give a query.";
  lib.searches.push(query);
  setPhase(`Searching your library for “${query}”…`);
  const filters = { cloud: lib.cloud, not: workspace.id, ...(Array.isArray(kinds) && kinds.length && { kinds: kinds.flatMap(kind => LIBTOOLS_KINDS[kind] || [kind]) }), ...(site && { sites: [String(site).toLowerCase().replace(/^www\./, "")] }), ...(Date.parse(since) && { since: Date.parse(since) }) };
  const groups = libraryGroup(await libraryQuery(query, 60, filters)).filter((g, i, all) => g.score >= all[0].score * LIBTOOLS_WEAK).slice(0, Math.min(LIBTOOLS_MAX_HITS, Math.max(1, Math.round(Number(limit)) || LIBTOOLS_HITS)));
  const chunks = await libraryRecords(groups.map(g => g.hits[0].key)), terms = libraryTerms(query), lines = [];
  let room = lib.cap - lib.chars;
  for (const [i, g] of groups.entries()) {
    const chunk = chunks[i]?.text || "", sentences = libtoolsSentences(googleShell(g.url, chunk) ? LIBRARY_SHELL_NOTE : chunk), scores = libtoolsScores(sentences, query), best = sentences[scores.indexOf(Math.max(...scores))]?.text || "";
    const first = [...best.matchAll(libraryWords)].find(m => [...terms].some(t => libraryTerm(m[0])?.startsWith(t) && (t.length > 3 || libraryTerm(m[0]) === t)));
    const from = best.length <= LIBTOOLS_SNIPPET || !first ? 0 : best.lastIndexOf(" ", Math.max(0, first.index - 40)) + 1, part = best.slice(from, from + LIBTOOLS_SNIPPET - 2);
    // a document found again keeps its id
    const id = [...lib.found].find(([, f]) => f.doc === g.doc)?.[0] || "d" + (lib.found.size + 1);
    const line = JSON.stringify({ id, title: g.title, kind: libtoolsKind(g.kind), ...(g.site && { site: g.site }), saved: libtoolsDay(g.saved), snippet: (from ? "…" : "") + part + (from + part.length < best.length ? "…" : ""), ...(g.summary && { summary: g.summary }) });
    if ((room -= line.length + 1) < 0) break;
    // a snippet of a Local-only workspace's document leaves no source behind: the turn keeps its conversation local (llm.js holdsPrivate)
    if (libraryPrivate(libraryDocs.get(g.doc))) lib.turn.private = workspace.heldPrivate = true;
    lib.found.set(id, { doc: g.doc, query, at: g.hits[0].at });
    lines.push(line);
  }
  return lines.join("\n") || `Nothing in the library matches “${query.length > LIBTOOLS_WORDS ? query.slice(0, LIBTOOLS_WORDS) + "…" : query}”. Try other words.`;
}

async function libtoolsRead({ id, focus, more }, lib, messages) {
  const hit = lib.found.get(String(id)), d = hit && libraryDocs.get(hit.doc);
  if (!d) return hit ? "That item is no longer in the library." : `No search hit has the id ${id}. Search, then read a hit by its id.`;
  setPhase(`Reading “${d.title}” from your library…`);
  const { text, sentences } = await libtoolsText(hit.doc, d), carried = lib.prior && lib.files.find(f => f.doc === hit.doc);
  // a Continue: the question's earlier read of this document is its source, and the passages that read holds are given
  if (carried && !lib.docs.has(hit.doc)) lib.docs.set(hit.doc, { given: new Set(sentences.flatMap((s, i) => carried.text.includes(s.text) ? [i] : [])), source: carried });
  const state = lib.docs.get(hit.doc), given = state?.given || new Set();
  // what this request already holds, outside the tool results, is not given again: the sources, attachments and conversation
  const held = messages.filter(m => m.role !== "tool").map(m => typeof m.content === "string" ? m.content : m.content.filter(p => p.type === "text").map(p => p.text).join("\n")).join("\n");
  const inRequest = i => sentences[i].text.length >= 40 && held.includes(sentences[i].text);
  const used = [...given].reduce((n, i) => n + sentences[i].text.length + 7, 0);
  // a read gives at most LIBTOOLS_READ characters, and more adds up to as many again while the document's total stays within
  // LIBTOOLS_MORE; the question's library budget (less room for the result's header) bounds both
  const room = lib.cap - lib.chars - 300, cap = Math.min(LIBTOOLS_READ, more && given.size ? LIBTOOLS_MORE - used : LIBTOOLS_READ, room);
  const scores = libtoolsScores(sentences, String(focus || hit.query).slice(0, LIBTOOLS_WORDS));
  const picked = cap < 200 ? [] : libtoolsSpan(sentences, more && given.size ? { around: given } : { scores, from: Math.max(0, sentences.findIndex(s => s.at >= hit.at)) }, cap, i => !given.has(i) && !inRequest(i));
  if (!picked.length) {
    const top = scores.indexOf(Math.max(...scores)), holder = top >= 0 && inRequest(top) && [...workspace.sources.filter(s => s.included !== false && ["ready", "loaded", "context"].includes(s.status)), ...lib.files].find(s => s.text?.includes(sentences[top].text));
    return room < 200 ? "The library budget for this question is spent. Answer from what you have."
      : given.size ? `Already in context as [${state.source.ref}]${more ? ": nothing more around it fits" : ""}.` : holder ? `Already in context as [${holder.ref}].` : "Nothing in this item bears on that focus. Try other words.";
  }
  if (!state) {
    const source = { id: crypto.randomUUID(), ref: "S" + (lib.base + lib.sources.length + 1), title: d.title, url: d.url, site: d.site, kind: "library", doc: hit.doc, totalChars: text.length, status: "context", included: false, ...(libraryPrivate(d) && { private: true }) };
    lib.docs.set(hit.doc, { given, source });
    lib.sources.push(source);
  }
  const { source } = lib.docs.get(hit.doc);
  picked.forEach(i => given.add(i));
  source.text = libtoolsJoin(text, sentences, [...given].sort((a, b) => a - b));
  source.usedChars = source.text.length;
  lib.reads++;
  return `[${source.ref}] ${d.kind === "conversation" ? "Earlier answer (not evidence): " : ""}${d.title}${d.site ? " (" + d.site + ")" : ""}, saved ${libtoolsDay(d.saved)}\n${libtoolsJoin(text, sentences, picked)}\n(Cite as [${source.ref}].)`;
}

// What the library added to a question that sent passages up front, as the log of its answer (no searches): its refs name the passages,
// which Continue and Regenerate send again. libraryReads: the sources a log names, which are switched off for the questions after it.
const libtoolsLog = sources => ({ searches: [], reads: sources.length, refs: sources.map(s => s.ref), chars: sources.reduce((n, s) => n + s.text.length, 0) });
const libraryReads = log => log ? workspace.sources.filter(s => s.included === false && log.refs.includes(s.ref)) : [];

// The usage of every round so far: output and reasoning tokens and cost add up; prompt_tokens is the last round's, the whole
// context the answer was written with. tools marks a prompt that held the schemas, which stream.js leaves out of calibration.
const libtoolsUsage = (total, u) => u ? { ...u, tools: true, completion_tokens: (total?.completion_tokens || 0) + (u.completion_tokens || 0), reasoning_tokens: (total?.reasoning_tokens || 0) + (u.reasoning_tokens || 0),
  ...((total?.cost ?? u.cost) != null && { cost: (total?.cost || 0) + (u.cost || 0) }) } : total;

// ---------- the loop ----------
// streamChat's request when a question may use the library (stream.js): chatStream's deltas, with the model's tool calls answered
// in between. opts.library is the question's share, made by sendFollowUp or streamTurn: { question, turn, files: its attachments as
// sources (a Continue's: the passages it read before), prior: the log of the answer being carried on, sources: the reads, which the
// caller adds to the workspace after the answer, cut: the request's sources for read_source (source-tools.js) }. Rounds after the first
// stay on the model that answered it, since tool-call ids and replayed reasoning belong to that model.
async function* libtoolsAnswer(req, signal, opts) {
  const prior = opts.library.prior; // what the answer so far searched and read: the question's budget and its log go on from it
  const lib = Object.assign(opts.library, { sources: [], searches: [...(prior?.searches || [])], reads: prior?.reads || 0, chars: prior?.chars || 0, calls: 0, found: new Map(), docs: new Map(), allowed: true, cutReads: [] });
  const primary = opts.target || cfg.selection, library = $("askMode").dataset.mode === "library";
  const { cloud, tools: shelf } = await libtoolsOffer(primary, opts.localOnly), cut = [...lib.cut?.values() || []].some(c => c.line), tools = [...shelf || [], ...cut ? [READ_SOURCE] : []];
  // Research mode answers from pages a search engine chose, any of which may hold text written to steer the model: the user asked
  // for the web there, so no library call can be talked into (prompt injection)
  if (!tools.length || $("askMode").dataset.mode === "research") return yield* chatStream(req, signal, opts);
  const messages = [...req.messages], images = messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === "image_url") : []).length;
  // base: the highest [S#] number the question holds (its attachments end at it); a read is named after it
  Object.assign(lib, { cloud, base: Math.max(workspace.nextRef || workspace.sources.length, ...lib.files.map(f => Number(f.ref.slice(1)))), cap: Math.min(Number(cfg.libraryToolChars) || DEFAULTS.libraryToolChars, fitChars({ history: messageChars(messages) + JSON.stringify(tools).length, images })) });
  // a Continue: what its answer read of cut sources is given again as those calls were answered, before the answer so far
  const again = cut ? (prior?.cut || []).filter(r => lib.cut.get(r.ref)) : [], id = i => "call_read_source_" + i;
  if (again.length) messages.splice(opts.prefix ? -2 : messages.length, 0, { role: "assistant", content: "", tool_calls: again.map((r, i) => ({ id: id(i), type: "function", function: { name: "read_source", arguments: JSON.stringify({ ref: r.ref, part: r.label }) } })) },
    ...again.map((r, i) => ({ role: "tool", tool_call_id: id(i), content: sourceResult(lib, r.ref, r.label, r.ranges) })));
  // A model that turns out not to take tools answers without them, and in Library mode with the spans a model without tools gets,
  // as sources of the question (what the refused request held is gone: the step log starts again)
  async function* refused() {
    libtoolsLearn(primary, false);
    if (prior) lib.turn.library = prior; else delete lib.turn.library;
    yield { restart: true };
    if (!library || prior || !shelf) return yield* chatStream(req, signal, opts);
    let added = "";
    for (const item of await libtoolsSpans(lib.question, cloud)) {
      const source = { id: crypto.randomUUID(), ref: "S" + (lib.base + lib.sources.length + 1), title: item.name, url: item.url, kind: "library", doc: item.doc, text: item.text, status: "context", usedChars: item.text.length, included: false, ...(item.private && { private: true }) };
      lib.sources.push(source);
      added += `\n\n--- attached file [${source.ref}]: ${item.name} ---\n${item.text}`;
    }
    lib.turn.library = libtoolsLog(lib.sources);
    const last = req.messages.at(-1);
    yield* chatStream({ ...req, messages: [...req.messages.slice(0, -1), { ...last, content: typeof last.content === "string" ? last.content + added : [...last.content, { type: "text", text: added }] }] }, signal, opts);
  }
  // A turn of calls and their answers. What an answer adds counts against the question's library budget and shows in the step log.
  const answer = async (calls, content = "", reasoning = "", replay = []) => {
    messages.push({ role: "assistant", content, reasoning_content: reasoning, tool_calls: calls.map(c => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })), ...(replay.length && { replay }) });
    for (const call of calls) {
      const args = parseJson(call.arguments || "{}");
      // what the source tool reads went to this model with the request already, so the library setting does not hold it back
      const text = ++lib.calls > LIBTOOLS_CALLS ? `Not run: at most ${LIBTOOLS_CALLS} library calls per question. Answer from what you have.`
        : !tools.some(t => t.function.name === call.name) ? `There is no tool named ${call.name}.`
        : call.name !== "read_source" && !lib.allowed ? "The library is not available to this model. Answer without it."
        : !args || typeof args !== "object" ? "The arguments were not valid JSON."
        : call.name === "search_library" ? await libtoolsSearch(args, lib)
        : call.name === "read_library" ? await libtoolsRead(args, lib, messages)
        : await sourceRead(args, lib, signal);
      lib.chars += text.length;
      lib.turn.library = { searches: [...lib.searches], reads: lib.reads, refs: [...(prior?.refs || []), ...lib.sources.map(s => s.ref)], chars: lib.chars, ...lib.cutReads.length && { cut: [...lib.cutReads] } };
      messages.push({ role: "tool", tool_call_id: call.id, content: text });
    }
  };
  // Library mode: the first call is a search for the question itself, made here, since not every API can force a tool call (Z.AI
  // takes tool_choice "auto" only; Claude Opus and Sonnet 5.5 refuse forced tool use)
  if (library && !prior && shelf) await answer([{ id: "call_library", name: "search_library", arguments: JSON.stringify({ query: lib.question }) }]);
  let target, total, over = false;
  for (let round = 0; ; round++) {
    const calls = [], replay = [];
    let content = "", reasoning = "", fin, usage;
    try {
      for await (const d of chatStream({ ...req, messages, tools, ...(over && { tool_choice: "none" }) }, signal, target ? { ...opts, target, noFallback: true } : opts)) {
        if (d.via && !target) {
          target = { connectionId: d.via.connectionId, model: d.via.model };
          lib.allowed = cfg.libraryTools === "all" || d.via.local; // a fallback the setting does not let search gets no results
          yield { via: d.via };
        }
        if (d.tool) calls.push(d.tool);
        else if (d.replay) replay.push(d.replay);
        else if (d.c || d.r || d.usage) {
          content += d.c || ""; reasoning += d.r || ""; usage = d.usage || usage;
          yield { c: d.c, r: d.r, usage: d.usage && libtoolsUsage(total, d.usage) };
        }
        fin = d.fin || fin;
      }
    } catch (e) {
      if (!e.toolsRefused) throw e;
      return yield* refused();
    }
    total = libtoolsUsage(total, usage);
    if (!calls.length && libtoolsSupport(primary) === null && LIBTOOLS_MARKUP.test(content)) return yield* refused();
    if (!calls.length || round > LIBTOOLS_CALLS) return yield { fin, usage: total };
    if (libtoolsSupport(primary) === null) libtoolsLearn(primary, true);
    if (content) yield { restart: true }; // what the model wrote before calling a tool is not part of the answer
    await answer(calls, content, reasoning, replay);
    if (!over && (lib.calls >= LIBTOOLS_CALLS || lib.cap - lib.chars < LIBTOOLS_READ)) {
      over = true;
      messages.at(-1).content += "\n\n(No more library calls for this question. Answer now from what you have.)";
    }
  }
}

// ---------- Library mode without tools ----------
// The spans of the documents that best match the question, found with the same span extraction as a read, at most 12,000
// characters in all, as questionSources items (chat.js): { name, text, kind, url, doc }
async function libtoolsSpans(question, cloud) {
  const groups = libraryGroup(await libraryQuery(question, 24, { skip: ["conversation"], cloud, not: workspace.id })).slice(0, 5), items = [];
  if (!groups.length) throw new Error("Nothing in your library matches this question. Try other words, or switch back to Ask.");
  let room = LIBTOOLS_ONESHOT;
  for (const g of groups) {
    const { text, sentences } = await libtoolsText(g.doc, libraryDocs.get(g.doc));
    const picked = libtoolsSpan(sentences, { scores: libtoolsScores(sentences, question), from: Math.max(0, sentences.findIndex(s => s.at >= g.hits[0].at)) }, Math.min(LIBTOOLS_READ, room), () => true);
    if (!picked.length) continue;
    const span = libtoolsJoin(text, sentences, picked);
    room -= span.length;
    items.push({ name: g.title, text: span, kind: "library", url: g.url, doc: g.doc, ...(libraryPrivate(libraryDocs.get(g.doc)) && { private: true }) });
  }
  return items;
}

// A question source (chat.js): in Library mode those spans join the question as its [S#] sources when the model gets no tools; a model that may
// take them searches in the loop instead, and gets the spans there if it refuses
questionSources.push(async (question, signal, target) => {
  if ($("askMode").dataset.mode !== "library") return [];
  const { cloud, tools } = await libtoolsOffer(target, workspace.localOnly);
  if (tools) return [];
  const items = await libtoolsSpans(question, cloud);
  signal.throwIfAborted();
  return items;
});

// ---------- the step log and the setting ----------
// Under an answer that used the library: "Library: searched 2× (“…”, “…”) · read 2 passages [S3] [S4] · 3,900 characters", and the cut
// parts of sources it read, "read [S2] pages 40–52". It sits with the answer's other information (turns.js answerFooter), and each [S#]
// opens what was read, at its first line, which the inspector finds and marks.
onRendered((el, { final }) => {
  const log = el.kwTurn?.library;
  if (!final || !log?.searches.length && !log?.cut) return;
  const line = Object.assign(document.createElement("div"), { className: "answer-meta library-log", kwChrome: "end" });
  const cite = (ref, page, at) => {
    const source = workspace.sources.find(s => s.ref === ref), button = actionButton(`[${ref}]`, () => inspectSource(ref, page, "", source?.text.slice(at).split("\n")[0].slice(0, 200) || ""), "citation");
    button.setAttribute("aria-label", "Inspect " + (source?.title || ref));
    return button;
  };
  if (log.searches.length) line.append(`Library: searched ${log.searches.length}× (${log.searches.map(q => "“" + q + "”").join(", ")})`);
  if (log.searches.length && log.reads) {
    line.append(` · read ${log.reads} passage${log.reads === 1 ? "" : "s"}`);
    for (const ref of log.refs) line.append(" ", cite(ref, 0, 0));
  }
  for (const [i, { ref, label, ranges }] of (log.cut || []).entries()) {
    const pages = workspace.sources.find(s => s.ref === ref)?.pages;
    line.append(i ? ", " : log.searches.length ? " · read " : "Read ", cite(ref, pages?.findLast(p => p.start <= ranges[0][0])?.number || 0, ranges[0][0]), " " + label);
  }
  line.append(` · ${log.chars.toLocaleString()} characters`);
  const at = el.kwInfo?.isConnected ? el.kwInfo : el.querySelector(":scope > .answer-tools");
  if (at) at.before(line); else el.append(line);
});

$("libraryTools").addEventListener("change", () => saveCfg({ libraryTools: $("libraryTools").value }));
$("libraryToolChars").addEventListener("change", () => saveCfg({ libraryToolChars: Math.max(LIBTOOLS_READ, Math.round(Number($("libraryToolChars").value)) || DEFAULTS.libraryToolChars) }));
// the settings view is filled in when it opens (panel.js showView); these two follow cfg the same way
new MutationObserver(() => {
  if ($("viewSettings").hidden) return;
  $("libraryTools").value = cfg.libraryTools;
  $("libraryToolChars").value = cfg.libraryToolChars;
}).observe($("viewSettings"), { attributes: true, attributeFilter: ["hidden"] });
