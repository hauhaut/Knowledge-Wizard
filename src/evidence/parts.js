"use strict";

// ---------- a summary of all of a long source, in parts ----------
// A source too long for one summary request is cut, and its summary covers its beginning. When the user asks (each part is one more
// request, which a hosted model bills), it is read in parts that end where its pages, slides, chapters, headings or paragraphs do: one
// request writes the notes of each part, and one more makes the summary from all the notes. The notes cite the source as its text
// does, so the summary's citations are checked against the source itself. A source that turns out to fit one part is summarized
// whole, in one request.
const MAX_PARTS = 12;
// a blank line may hold spaces, and in a file saved on Windows each line break is CR LF
const PART_HEADING = /^(?=#{1,3} )/gm, PART_PARAGRAPH = /\n[ \t\r]*\n\s*/g, PART_LINE = /\n+/g, PART_SENTENCE = /[.!?…]["'”’)\]]*\s+/g;
const PART_STOP = /[.!?…]["'”’)\]]*[ \t\r]*\n+/g; // a line that ends its sentence

// What one part may carry: nine tenths of what one summary request carries for the selected model
const partSize = source => Math.floor(0.9 * summaryChars(source));
// Whether the source holds all of its text: every page read, and nothing left out by its reader
const partsWhole = source => !(source.pagesRead < source.totalPages) && (source.totalChars ?? source.text.length) <= source.text.length;

// What a part that starts inside a sheet's section at `at` is given before its text, so that its rows can be cited by their cells:
// the section's heading and, of its line of column labels and the rule under it, the lines that end before the part (a part that
// starts at the rule brings it). Within `room` characters: the heading alone when the labels do not fit beside it. "" anywhere
// else, and for a part that starts inside the heading.
function partLead(source, at, room = Infinity) {
  const sheet = source.sheets?.find(s => s.start < at && at < s.end);
  if (!sheet) return "";
  // the last of these is the line the part starts in, or "" when it starts with a line
  const lines = source.text.slice(sheet.start, at).split("\n"), labels = lines.findIndex(line => line.startsWith("| Row | "));
  if (lines.length < 2) return "";
  const labelled = labels > 0 && labels + 1 < lines.length ? lines.slice(labels, Math.min(labels + 2, lines.length - 1)) : [];
  return [[lines[0], ...labelled], [lines[0]]].map(kept => kept.join("\n") + "\n").find(lead => lead.length <= room) ?? "";
}

// Where the parts of a source's text start and end, [start, end) each, at most `size` characters: at its pages (slides, chapters) when
// it has them, else at its Markdown headings, else at its paragraphs, as many in order to a part as fit. A stretch longer than a part
// is cut at its paragraphs, then at the lines that end a sentence (a PDF page's text breaks its lines anywhere), then at any line's
// end (a table's rows, a transcript's lines), then at its sentence ends; text with none of them fills the part it starts in and is
// cut where the part is full, never inside a character. The parts of a workbook keep room for what partLead gives them, up to
// half a part.
function partSplit(source, size) {
  const { text } = source, ends = [];
  if (source.sheets?.length) size -= Math.min(size >> 1, Math.max(...source.sheets.map(s => partLead(source, s.end - 1).length)));
  const cuts = (re, from, to) => Array.from(text.slice(from, to).matchAll(re), m => from + m.index + m[0].length).filter(at => at > from && at < to);
  const pages = source.pages?.filter(p => p.text && p.start > 0 && p.start < text.length).map(p => p.start) || [];
  const headings = pages.length ? [] : cuts(PART_HEADING, 0, text.length);
  const refine = (from, to, level) => {
    if (to - from <= size) return void ends.push(to);
    const re = [PART_PARAGRAPH, PART_STOP, PART_LINE, PART_SENTENCE][level];
    if (!re) return void ends.push(to);
    [...cuts(re, from, to), to].reduce((start, end) => (refine(start, end, level + 1), end), from);
  };
  [...(pages.length ? pages : headings.length ? headings : cuts(PART_PARAGRAPH, 0, text.length)), text.length].reduce((start, end) => (refine(start, end, 0), end), 0);
  const parts = [];
  let start = 0, last = 0;
  for (const end of ends) {
    // a stretch that would not fit a part of its own goes on in this one
    if (end - start > size && end - last <= size) { parts.push([start, last]); start = last; }
    while (end - start > size) {
      const cut = start + size, inside = cut - 1 > start && (text.charCodeAt(cut) & 0xfc00) === 0xdc00 && (text.charCodeAt(cut - 1) & 0xfc00) === 0xd800;
      parts.push([start, cut - inside]); start = cut - inside;
    }
    last = end;
  }
  return [...parts, [start, last]];
}

// What the requests of a run cost, as its button says: hosted or on this machine or network, as an answer's footer tells them apart
// (viaLabel). A subscription (a sign-in, or the Z.AI Coding Plan, which has an address of its own) counts each request against the plan;
// any other hosted connection bills it.
function partsCost() {
  const t = cfg.selection, conn = t && connectionOf(t.connectionId), hosted = conn && !isLocalBase(conn.base), plan = hosted && (OAUTH[conn.kind] || /\/api\/coding\//.test(conn.base));
  return hosted ? ` to ${conn.name}${catalogEntry(t)?.free ? "" : plan ? ", each counted against your plan" : ", each billed"}` : "";
}

// What the footer offers under the summary of a cut source, for the selected model: the button's label, the parts and the requests it
// promises (a part each and the summary from their notes; one when it all fits one part), or why there is none. The count is exact for
// a source that holds all of its text; for a PDF whose later pages were not read yet it is worked out from the pages read, and says "about".
function partsOffer(source) {
  const size = partSize(source), whole = partsWhole(source), total = source.totalChars ?? source.text.length, num = n => n.toLocaleString(), about = whole ? "" : "about ";
  const parts = whole ? partSplit(source, size).length : Math.max(1, Math.ceil((source.pagesRead < source.totalPages ? total / source.pagesRead * source.totalPages : total) / size)), requests = parts + (parts > 1);
  if (parts > MAX_PARTS) return { why: `This source is too long to read in parts: it would take ${about}${num(requests)} requests.` };
  const again = workspace.multi ? "remove it from the workspace and add it again" : "summarize it again";
  if (!whole && !source.pdfBlob) return { why: source.kind === "pdf" ? `The rest of this PDF cannot be read: its file is not kept here. To read all of it in parts, ${workspace.multi ? "remove the PDF from the workspace and add it again" : "open the PDF and summarize it again"}.`
    : source.format ? `Only the first ${num(source.text.length)} of its ${num(total)} characters were read from the file, the most a file is read to.`
    : `Only the first ${num(source.text.length)} of its ${num(total)} characters were kept when it was read. To read all of it in parts, set Content character limit (Settings → Advanced) to ${num(total)} or more and ${again}.` };
  return { parts, requests, label: `Summarize all of it (${about}${plural(requests, "more request")}${partsCost()})` };
}

// A PDF whose later pages were not read is read again from its file first, as far as twelve parts of `size` carry and one character more,
// which tells a PDF that holds more
async function partsHold(source, signal, size) {
  if (partsWhole(source) || !source.pdfBlob) return;
  setPhase("Reading all of the PDF…");
  const { pdfBlob, ...read } = await pdfParse(await source.pdfBlob.arrayBuffer(), signal, MAX_PARTS * size + 1);
  Object.assign(source, read);
}

// Every part of `sources`, each { source, spans: its parts, size: the part size they were cut to }, as a source of its own for a request
// of its own: its text, its pages from 0, no pictures (the request after the parts carries those). i: its source's place in `sources`,
// k: its place among that source's parts (from 1), of: their number, range: what it covers, form: the citation its text gives.
function partSources(sources) {
  const num = x => x.toLocaleString();
  return sources.flatMap(({ source, spans, size }, i) => spans.map(([a, b], k) => {
    const ref = source.ref || "S1", unit = { s: "slide", ch: "chapter" }[source.pageUnit] || "page", pages = source.pages?.filter(p => p.text && p.start < b && p.start + p.text.length > a)
      .map(p => ({ ...p, start: Math.max(0, p.start - a), text: source.text.slice(Math.max(p.start, a), Math.min(p.start + p.text.length, b)) }));
    const first = pages?.[0]?.number, last = pages?.at(-1)?.number, lead = partLead(source, a, size >> 1);
    const part = { ...source, ref, text: lead + source.text.slice(a, b), lead: lead.length, pages, totalChars: undefined, pagesRead: undefined, totalPages: undefined, image: undefined, tiles: undefined, pageImages: undefined, compare: false,
      range: !first ? `characters ${num(a + 1)}–${num(b)}` : first === last ? `${unit} ${first}` : `${unit}s ${first}–${last}`, i, k: k + 1, of: spans.length };
    // the citation the part's text gives: its first page's marker, else the form its header names
    return { ...part, form: first ? sourceBody(part, 1).split("\n")[0] : source.sheets?.length ? `[${ref} Sheet!B4]` : source.media ? "[m:ss]" : `[${ref}]` };
  }));
}

// A part's request: the system message of every request about the sources, so a server's cached prefix serves, the part as its one
// source and the instruction after it. used: the characters of the source's text it carries, which the part's lead repeats.
function partRequest(part, chars, instruction, max_tokens) {
  const messages = sourceMessages([part], [chars]);
  if (typeof messages[1].content === "string") messages[1].content += "\n\n" + instruction;
  else messages[1].content.push({ type: "text", text: instruction }); // a Studio part that keeps its source's pictures (makeInParts)
  return { messages, max_tokens, used: Math.max(0, Math.min(part.text.length, chars) - part.lead) };
}

// Runs read(part, j, signal, onPhase) for every part (partSources), as many at once as the concurrency setting, under a signal of their
// own: Stop ends them all, and so does a part that fails twice. Returns what each read gave, in the parts' order.
async function partsRun(parts, signal, read) {
  const n = parts.length, at = Math.max(1, Math.min(4, Number(cfg.concurrency) || 3)), results = [], inner = new AbortController(), relay = () => inner.abort(signal.reason);
  let next = 0, done = 0;
  const progress = () => setPhase(`Part ${Math.min(done + 1, n)} of ${n}…`);
  signal.addEventListener("abort", relay, { once: true });
  progress();
  try {
    await Promise.all(Array.from({ length: Math.min(at, n) }, async () => {
      for (let j; (j = next++) < n;) {
        const once = () => read(parts[j], j, inner.signal, phase => /^(Too long|Rate limited)/.test(phase) ? setPhase(`Part ${j + 1} of ${n}: ${phase}`) : progress());
        try {
          // a part that fails is asked once more (one request more than the button said) before the run gives up what the others
          // wrote: of three runs measured on a hosted model, one lost ten requests to a part that came back as reasoning alone
          results[j] = await once().catch(e => { if (inner.signal.aborted) throw e; setPhase(`Part ${j + 1} of ${n} failed: asking once more…`); return once(); });
        } catch (e) {
          inner.abort();
          throw e.name === "AbortError" ? e : new Error(`Part ${j + 1} of ${n}: ${e.message}`);
        }
        done++; progress();
      }
    }));
  } finally { signal.removeEventListener("abort", relay); }
  return results;
}

// The notes of every part of `sources` (partSources), a request each that `ask(part, k, n)` words for its k-th part of n, each kept to
// what lets all of them fit in `room` characters. Returns, per source, its notes (its parts in order, each under its range) and the
// characters of its text they were made from.
async function partNotes(sources, signal, room, run, ask) {
  const parts = partSources(sources), used = [], tokens = Math.min(4000, Math.floor(room / parts.length / charsPerToken(run.target)));
  const notes = await partsRun(parts, signal, (part, j, inner, onPhase) => streamFitted(chars => {
    const req = partRequest(part, chars, ask(part, part.k, part.of), tokens);
    used[j] = req.used;
    return req;
  }, part.text.length, document.createElement("div"), inner, onPhase, Date.now(), run));
  return sources.map((_, i) => ({ body: parts.flatMap((part, j) => part.i === i ? [`### Part ${part.k}: ${part.range}\n\n${notes[j].trim()}`] : []).join("\n\n"),
    chars: parts.reduce((sum, part, j) => sum + (part.i === i ? used[j] : 0), 0) }));
}

// The notes of a source read in parts (its lead, then a section per part under its "### Part" heading) cut to `n` characters, for a
// request that has no more room for them (workspace.js sourceContext): the lead stays whole and every part keeps a share. The sections
// are fitted shortest first, each to its length or an equal share of what is left, so what short ones leave goes to the long ones. A
// section cut keeps its heading and the lines that fit, a note and its citation being a line; a part's result in JSON (Studio, makeInParts)
// keeps the items that fit, its longest list giving up its last items first, then its longest strings what they must. A lead longer
// than half of `n` (a source's title of thousands of characters) keeps that half and its blank line, and a room too small for the
// parts' headings ends the notes at `n`. Nothing is cut inside a character.
function fitNotes(text, n) {
  const upTo = (t, m) => t.slice(0, Math.max(0, m - /[\uD800-\uDBFF]/.test(t[m - 1] ?? "")));
  const starts = [...text.matchAll(/^### Part \d+: .*$/gm)].map(m => m.index), whole = text.slice(0, starts[0] ?? text.length), lead = whole.length > n / 2 ? upTo(whole, Math.floor(n / 2) - 2) + "\n\n" : whole;
  const sections = starts.map((a, k) => text.slice(a, starts[k + 1] ?? text.length)), fitted = [];
  let left = n - lead.length;
  for (const [i, k] of sections.map((_, k) => k).sort((x, y) => sections[x].length - sections[y].length).entries()) {
    const share = Math.floor(left / (sections.length - i)), section = sections[k];
    if (section.length <= share) fitted[k] = section;
    else {
      const head = section.slice(0, section.indexOf("\n\n") + 2), tail = section.endsWith("\n\n") ? "\n\n" : "", body = section.slice(head.length, section.length - tail.length), room = share - head.length - tail.length;
      let value = null;
      try { value = /^[[{]/.test(body) ? JSON.parse(body) : null; } catch { /* notes in words, cut at a line's end below */ }
      if (value && typeof value === "object") {
        // the longest list gives up its last items until the excess is covered or another list is longer, each measured once a round,
        // so a result of thousands of items takes a few rounds, not one a item
        const lists = v => v && typeof v === "object" ? [...(Array.isArray(v) && v.length ? [v] : []), ...Object.values(v).flatMap(lists)] : [];
        for (let size, all; (size = JSON.stringify(value).length) > room && (all = lists(value)).length;) {
          const sizes = all.map(list => JSON.stringify(list).length), at = sizes.indexOf(Math.max(...sizes)), next = Math.max(0, ...sizes.filter((_, j) => j !== at));
          for (let over = size - room, longest = sizes[at]; over > 0 && all[at].length && longest >= next;) { const gone = JSON.stringify(all[at].pop()).length + 1; over -= gone; longest -= gone; }
        }
        // what no list can shorten (a title of thousands of characters) loses the end of its longest strings, each ending "…"
        for (let size; (size = JSON.stringify(value).length) > room;) {
          let longest = null;
          (function find(v) { for (const [key, x] of Object.entries(v)) if (typeof x === "string") { if (x.length > (longest?.of[longest.key].length ?? 1)) longest = { of: v, key }; } else if (x && typeof x === "object") find(x); })(value);
          if (!longest) break;
          const string = longest.of[longest.key], shorter = upTo(string, Math.max(1, string.length - (size - room) - 1)) + "…";
          if (shorter.length >= string.length) break;
          longest.of[longest.key] = shorter;
        }
        fitted[k] = head + JSON.stringify(value) + tail;
      } else {
        // the lines that fit, or of a first line longer than the share, its words before it, short of a citation it would cut
        const end = body.lastIndexOf("\n", room), words = body.slice(0, Math.max(0, room - 1)), open = words.lastIndexOf("[");
        fitted[k] = head + (end > 0 ? body.slice(0, end) : (open > words.lastIndexOf("]") ? words.slice(0, open) : words).replace(/\s+\S*$/, "") + "…") + tail;
      }
    }
    left -= fitted[k].length;
  }
  const notes = lead + fitted.join("");
  return notes.length > n ? upTo(notes, n) : notes;
}

// The tokens and cost under an answer made in parts are the run's: every request's, or none where one of them reported none
function runUsage(rec, spent) {
  const total = key => spent.some(usage => usage[key] == null) ? null : spent.reduce((sum, usage) => sum + usage[key], 0);
  if (rec?.usage && spent.length > 1) rec.usage = workspace.lastUsage = { ...rec.usage, input: total("input"), output: total("output"), cost: total("cost") };
}


// The request that makes the summary from the notes of the parts (partsNotes): the source's own header, kind and pictures, the notes
// in place of its text, and the instruction of any summary of it. Notes longer than `chars` (a server that refused them as too long)
// are cut part by part (fitNotes), never from their end, which would leave the last parts out of a summary of all of the source.
const partsRequest = (source, chars) => ({ used: Math.min(source.partsNotes.length, chars),
  ...buildRequest({ ...source, text: source.partsNotes.length > chars ? fitNotes(source.partsNotes, chars) : source.partsNotes, pages: undefined, totalChars: undefined, pagesRead: undefined, totalPages: undefined }, chars, " The notes stand for the whole source; keep their citations.") });

// Reads `source` in parts and makes its summary from their notes, streamed into `el`, every request to the model selected now. Stop,
// or a part that fails, ends the run and leaves the summary it had. Returns false, having sent nothing, when the source takes more
// than `promised` requests or cannot be read in parts after all: a PDF read again turns out longer than twelve parts or than the
// count the button gave. The footer then says what it takes.
async function summarizeInParts(source, el, signal, promised = Infinity) {
  // every request of the run goes to the model selected now, and tells what it took
  const size = partSize(source), room = summaryChars(source), started = Date.now(), before = source.summary, ref = source.ref || "S1", spent = [], run = { target: cfg.selection, onUsage: usage => spent.push(usage) };
  await partsHold(source, signal, size);
  const spans = partsWhole(source) ? partSplit(source, size) : [], n = spans.length;
  if (!n || n > MAX_PARTS || n + (n > 1) > promised) return false;
  let block = "", used = 0;
  if (n > 1) {
    const [notes] = await partNotes([{ source, spans, size }], signal, room, run, (part, k) => `This is part ${k} of ${n} of [${ref}] (${part.range}). Write the notes a summary of the whole source will be made from: every claim, figure, name and date this part gives, one line each, each with its citation as the text gives it (${part.form}). No introduction, no conclusion, no drawing.`);
    block = `Notes on the ${n} parts of [${ref}] ${source.title || "?"}, in order:\n\n${notes.body}`; used = notes.chars;
    setPhase(`Combining the notes of ${n} parts…`);
  } else setPhase("Waiting for model…");
  let summary;
  try {
    const write = () => streamFitted(chars => block ? partsRequest({ ...source, partsNotes: block }, chars) : { ...buildRequest(source, chars), used: used = Math.min(source.text.length, chars) },
      block.length || room, el, signal, setPhase, started, run);
    // the notes cost a request each: the one that makes the summary from them is asked once more too before they are given up
    summary = await write().catch(e => { if (signal.aborted || !block) throw e; setPhase("The summary from the notes failed: asking once more…"); return write(); });
  } catch (e) { if (aborter?.signal === signal) restoreAnswer(el, before); throw e; } // a request another workspace replaced leaves that one alone
  Object.assign(source, { summary, usedChars: used, ...(block && { partsRead: n, partsNotes: block }) });
  source.summaryOf = summaryCovers(source); // the text it covered whole, if it did (workspace.js sourceContext)
  runUsage(recordOf(el), spent);
  syncLog();
  chatMessages = sourceContext().messages;
  answerFooter(el);
  checkCitations(el); // drawn while the source still said what the cut summary read: cells past that were sent after all (evidence.js sentOf)
  if (!workspace.multi) { const note = contentNote(source, source.usedChars); $("contentNotice").textContent = note ? "Source truncated: " + note : ""; $("contentNotice").hidden = !note; }
  $("stats").textContent = `${summary.length.toLocaleString()} chars · ${((Date.now() - started) / 1000).toFixed(1)}s · ${answerLabel()}`;
  await saveConversation();
  return true;
}

// ---------- an answer from all of a long source, in parts ----------
// A question whose request cut a source was answered from its beginning and the passages that bear on it (source-tools.js). A question
// that needs all of it (list every…, compare all…, how many times…) can be answered again, when the user asks, from all of each source
// the request cut: read in parts as a summary is, one request per part for what it holds on the question, with citations as its text
// gives them, then one that answers from those notes in place of the sources' text, beside the conversation before the question.
// The sources an answer's request (or a Studio result's, makeInParts) sent in part that can be read again: still in the workspace,
// ticked, and holding text
const answerSources = turn => Object.keys(turn.read || {}).map(ref => workspace.sources.find(s => s.ref === ref)).filter(s => s && s.included !== false && s.text);
// What the footer offers under the last answer whose request cut `sources`: a request per part of each and one for the answer from their
// notes, or why there is none (Summarize all of it's reasons, source by source, or too many parts in all). Studio's offer (makeOffer)
// names itself by `label`, and `after(parts)` is what follows the parts there.
function answerOffer(sources, label = "Answer from all of it", after = () => 1) {
  const offers = sources.map(partsOffer), why = offers.find(o => o.why)?.why, parts = offers.reduce((n, o) => n + (o.parts || 0), 0), requests = parts + after(parts), about = sources.some(s => !partsWhole(s)) ? "about " : "";
  if (why || parts > MAX_PARTS) return { why: why || `These sources are too long to read in parts: it would take ${about}${requests.toLocaleString()} requests.` };
  return { requests, label: `${label} (${about}${plural(requests, "more request")}${partsCost()})` };
}

// Answers `turn`, the last question, from all of each source its request cut, streamed into `el`, every request to the model selected
// now. Stop, or a part that fails twice, ends the run and leaves the answer it had. Returns false, having sent nothing, when the sources
// take more than `promised` requests or cannot be read in parts after all; the footer then says what it takes.
async function answerInParts(turn, el, signal, promised = Infinity) {
  const sources = answerSources(turn), ask = askOf(turn), started = Date.now(), before = turn.answer, spent = [], run = { target: cfg.selection, onUsage: usage => spent.push(usage) };
  // what the model selected now allows, fixed before anything is read: the part size of each source, the room of the answer's request, and
  // of what its sources may take there, what the notes get beside the other sources it carries (workspace.js sourceContext shares it out)
  const sizes = sources.map(partSize), chars = questionChars(ask, [], turn.prefs), ready = readySources(workspace.sources);
  const shares = shareOut(ready.map(s => sources.includes(s) ? Infinity : s.text.length), Math.min(sourceLimit(workspace.sources), chars)), room = ready.reduce((n, s, k) => n + (sources.includes(s) ? shares[k] : 0), 0);
  for (const [i, source] of sources.entries()) await partsHold(source, signal, sizes[i]);
  const spans = sources.map((s, i) => partsWhole(s) ? partSplit(s, sizes[i]) : []), total = spans.reduce((n, list) => n + list.length, 0);
  if (!sources.length || spans.some(list => !list.length) || total > MAX_PARTS || total + 1 > promised) return false;
  const notes = await partNotes(sources.map((source, i) => ({ source, spans: spans[i], size: sizes[i] })), signal, room, run, (part, k, n) => `This is part ${k} of ${n} of [${part.ref}] (${part.range}). `
    + `Write the notes an answer to the question below will be made from: everything this part says that bears on it, one line each, each with its citation as the text gives it (${part.form}). `
    + `If it says nothing that bears on it, write only: Nothing on this. No introduction, no conclusion, no drawing.\n\nQuestion: ${ask}`);
  const parts = Object.fromEntries(sources.map((s, i) => [s.ref, { parts: spans[i].length, chars: notes[i].chars,
    notes: `Notes on the ${plural(spans[i].length, "part")} of [${s.ref}] ${s.title || "?"} that bear on the question, in order. They stand for all of its text; keep their citations.\n\n${notes[i].body}` }]));
  setPhase(`Answering from the notes of ${plural(total, "part")}…`);
  // asked again without itself, as Regenerate asks; the notes cost a request each, so the answer from them is asked once more too
  conversationTurns.splice(conversationTurns.indexOf(turn), 1);
  let answer;
  try {
    const write = () => streamFitted((budget, turns) => turnRequest(ask, budget, { prefs: turn.prefs, room: turns, parts }), chars, el, signal, setPhase, started, run);
    answer = await write().catch(e => { if (signal.aborted) throw e; setPhase("The answer from the notes failed: asking once more…"); return write(); });
  } catch (e) {
    if (aborter?.signal === signal) { conversationTurns.push(turn); restoreAnswer(el, before); } // a request another workspace replaced leaves that one alone
    throw e;
  }
  turn.parts = parts;
  delete turn.library; // what the question searched and read was not given to this answer
  runUsage(turn, spent);
  commitTurn(turn, answer, el);
  $("stats").textContent = `${answer.length.toLocaleString()} chars · ${((Date.now() - started) / 1000).toFixed(1)}s · ${answerLabel()}`;
  await saveConversation();
  return true;
}

// ---------- a Studio result from all of the sources, in parts ----------
// A Studio result whose request cut a source was made from the beginning of it (extract-table.js askStructured). When the user asks, it
// is made again from all of the workspace's sources, read in parts as for a summary: a request per part for its share of the result in
// the kind's own schema (of the cards or questions asked, as many as its share of the characters, one at least), then the kind's merge
// (studio.js): code where the parts' items go together as they are, else one request that makes the result from what the parts gave,
// in place of the sources' text. The button says what that costs, as Answer from all of it does.
const makeOffer = output => answerOffer(readySources(workspace.sources), "Make from all of it", parts => +(parts > 1 && !STUDIO_KINDS[output.kind].merge));
const MAKE_MERGE = "The sources are given as what was made from each of their parts, in order. Make one result of the whole from them, as asked below: leave out what repeats, keep what covers all of the sources best, and copy each item's source and citations as they are.";

// Makes `output` again from all of the sources, every request to the model selected now, and puts the result in its place. Stop, or a
// part or the merge failing twice, leaves the result as it was. Returns false, having sent nothing, when the sources take more than
// `promised` requests or cannot be read in parts after all; the line under the result then says what it takes.
async function makeInParts(output, signal, promised = Infinity) {
  const kind = STUDIO_KINDS[output.kind], request = kind.request(output.values), sources = readySources(workspace.sources), owner = workspace, state = studioState(), target = cfg.selection;
  const sizes = sources.map(partSize);
  for (const [i, source] of sources.entries()) await partsHold(source, signal, sizes[i]);
  const spans = sources.map((s, i) => partsWhole(s) ? partSplit(s, sizes[i]) : []), n = spans.reduce((sum, list) => sum + list.length, 0);
  if (!sources.length || spans.some(list => !list.length) || n > MAX_PARTS || n + (n > 1 && !kind.merge) > promised) return false;
  const held = holdsPrivate(workspace.sources, conversationTurns);
  // a source read as one part keeps its pictures, as the request that cut the other sent them
  const parts = partSources(sources.map((source, i) => ({ source, spans: spans[i], size: sizes[i] }))).map(p => p.of > 1 ? p : { ...p, image: sources[p.i].image, tiles: sources[p.i].tiles, pageImages: sources[p.i].pageImages });
  // of the cards or questions asked, each part's share of the characters; what the rounding down leaves goes to the largest remainders
  const want = kind.fields.includes("count") ? output.values.count || kind.count : 0, own = parts.map(p => p.text.length - p.lead), total = own.reduce((a, b) => a + b, 0) || 1;
  const exact = own.map(size => want * size / total), shares = exact.map(Math.floor);
  for (const j of exact.map((_, j) => j).sort((x, y) => exact[y] - shares[y] - (exact[x] - shares[x]) || x - y).slice(0, want - shares.reduce((a, b) => a + b, 0))) shares[j]++;
  const ask = (part, j) => n < 2 ? request.ask : `This is ${part.of > 1 ? `part ${part.k} of ${part.of} of ` : ""}[${part.ref}] (${part.range}). The sources are read in ${n} requests, a part in each, `
    + `and what they give is put together into one result: make this part's share of it from this part alone.\n\n${kind.request({ ...output.values, count: Math.max(1, shares[j]) }).ask}`;
  const made = await partsRun(parts, signal, (part, j, inner, onPhase) => askStructured(ask(part, j), request.schema, inner, { maxTokens: kind.maxTokens, target, part, onPhase }));
  let last = made[0], value = kind.merge ? kind.merge(made.map(r => r.value)) : last.value;
  if (n > 1 && !kind.merge) {
    const label = kind.label.toLowerCase(), notes = Object.fromEntries(sources.map((s, i) => [s.ref, { notes: `Made from [${s.ref}] ${s.title || "?"}, part by part:\n\n`
      + parts.flatMap((p, j) => p.i === i ? [`### Part ${p.k}: ${p.range}\n\n${JSON.stringify(made[j].value)}`] : []).join("\n\n") }]));
    const merge = () => askStructured(`${MAKE_MERGE}\n\n${request.ask}`, request.schema, signal, { maxTokens: kind.maxTokens, target, parts: notes });
    setPhase(`Making the ${label} from ${n} parts…`);
    // the parts cost a request each: the merge is asked once more before they are given up
    last = await merge().catch(e => { if (signal.aborted) throw e; setPhase(`Making the ${label} from the parts failed: asking once more…`); return merge(); });
    value = last.value;
  }
  const data = kind.clean(value, request);
  // each source read in more than one part or less than whole, and the characters its parts carried (turns.js turnReadLines)
  const inParts = Object.fromEntries(sources.flatMap((s, i) => { const chars = parts.reduce((sum, p, j) => sum + (p.i === i ? made[j].used : 0), 0); return spans[i].length > 1 || chars < s.text.length ? [[s.ref, { parts: spans[i].length, chars }]] : []; }));
  const result = { id: crypto.randomUUID(), kind: output.kind, title: kind.title(data), data, mode: [...made, last].every(r => r.mode === "schema") ? "schema" : "instructed",
    truncated: [...made, last].some(r => r.truncated), via: last.via, ...(Object.keys(inParts).length && { parts: inParts }) };
  const at = state.outputs.indexOf(output);
  if (at < 0) state.outputs.unshift(result); else state.outputs[at] = result;
  if (held) owner.heldPrivate = true;
  if (workspace !== owner) return true; // another workspace is on screen now: the result waits in this one
  renderStudio();
  $("studioStatus").textContent = `Made ${result.title} from all of the sources.`;
  await saveConversation();
  return true;
}
