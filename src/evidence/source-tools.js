"use strict";

// ---------- the passages of a cut source sent with a question ----------
// A source too long for a question's request goes as its beginning and, from the rest, the passages that bear on the question, in the
// same request and for every model. Its text is cut into parts of at most PASSAGE_CHARS characters where its pages, headings and
// paragraphs end (parts.js partSplit), and each part is scored as a read of the library scores a sentence (libtools.js libtoolsScores:
// the question's words it holds, each weighted by how few parts hold it, and a number where the question asks for an amount); parts
// under a fifth of the best one's score are left out, as a search leaves out weak hits (LIBTOOLS_WEAK). The best of those past the
// first half of the source's share take at most half of it; the beginning takes the rest, and a passage it reaches joins it, so a
// question nothing further on bears on gets the beginning alone. Measured offline on three long reports (thirty
// planted facts, the same with four sentences restating each question elsewhere, and the library fixture's fifteen labelled queries
// spread through 670,000 characters), parts of 4,000 held the answer in all 75 cases on a share of 80,000 characters and of 250,000;
// windows of a sentence and its neighbours missed 2 of the 15 queries whatever their budget, and 8,000 missed with less than half.
const PASSAGE_CHARS = 4000, PASSAGE_MARK = 40; // a passage's marker line, at most
const passageParts = new WeakMap(); // source -> { text, parts }: its parts and their terms, made once for its text
const sentChars = sent => sent.reduce((n, [a, b]) => n + b - a, 0);

// The stretches [start, end) of `source`'s text a question's request carries within `share` characters: its beginning first
function sourcePassages(source, question, share) {
  const { text } = source;
  if (!question || share >= text.length) return [[0, Math.min(share, text.length)]];
  let held = passageParts.get(source);
  if (held?.text !== text) passageParts.set(source, held = { text, parts: partSplit(source, PASSAGE_CHARS).map(([a, b]) => { const part = text.slice(a, b).trimEnd(); return { a, b: a + part.length, text: part, terms: libtoolsTerms(part) }; }) });
  const scores = libtoolsScores(held.parts, question), best = Math.max(0, ...scores), half = Math.floor(share / 2);
  let left = share - half, picked = [];
  for (const i of scores.map((_, i) => i).filter(i => scores[i] > 0 && scores[i] >= LIBTOOLS_WEAK * best).sort((x, y) => scores[y] - scores[x] || x - y)) {
    // a part among a sheet's rows goes with the sheet's heading and column labels (partLead), which its marker is then. The first part
    // that does not fit ends the passages: a smaller one of the same score further on would take the beginning's place for nothing
    const a = Math.max(held.parts[i].a, half), b = held.parts[i].b, cost = b - a + Math.max(PASSAGE_MARK, partLead(source, a).length);
    if (b <= a) continue;
    if (cost > left) break;
    picked.push([a, b, cost]); left -= cost;
  }
  let head = 0;
  for (;;) {
    head = Math.max(head, share - picked.reduce((n, p) => n + p[2], 0));
    const reached = picked.filter(([a]) => a <= head);
    if (!reached.length) break;
    head = Math.max(head, ...reached.map(([, b]) => b)); picked = picked.filter(([a]) => a > head);
  }
  return [[0, head], ...picked.map(([a, b]) => [a, b]).sort((x, y) => x[0] - y[0])];
}

// What a request carries of a source sent as `sent`: its beginning (sourceBody), then each passage under its place: its page's (slide's,
// chapter's) marker, the heading and column labels of the sheet it is in, or its characters
function sourceText(s, sent) {
  const ref = s.ref || "S1", n = x => x.toLocaleString("en"), rest = sent.slice(1);
  if (!rest.length) return sourceBody(s, sent[0][1]);
  const pieces = ([a, b]) => s.pages.filter(p => p.text && p.start < b && p.start + p.text.length > a).map(p => ({ number: p.number, start: 0, text: s.text.slice(Math.max(a, p.start), Math.min(b, p.start + p.text.length)) }));
  const passages = s.pages?.length ? sourceBody({ ...s, pages: rest.flatMap(pieces) }, Infinity) : rest.map(([a, b]) => (partLead(s, a) || `[${ref}] characters ${n(a + 1)}–${n(b)}\n`) + s.text.slice(a, b)).join("\n\n");
  return `${sourceBody(s, sent[0][1])}\n\n[Passages of ${ref} from past this point that bear on the question, each under its place in the source]\n\n${passages}`;
}

// ---------- reading the cut part of a source ----------
// A source too long for a request is cut, and the model gets its beginning. When a question needs more of it, a model that takes tools
// reads it with read_source: an entry of its outline, a page, slide, chapter or character range, a sheet, or the passages of the text not
// supplied that bear on a focus. Only sources of this question can be read, and they went to this model already; a PDF's later pages
// come from the copy kept of it. A read is text of its source, under the source's own page markers, so citations of it are checked
// like any other; it counts against the question's library budget and its ten calls (libtools.js), and the answer's footer names it.
const SOURCE_READ = 5000; // characters one read gives
// What a question that may read keeps free in its window: a source's 16,000 characters, its outline line, the tools and their calls
const SOURCE_ROOM = LIBTOOLS_MORE + 8000;
const OUTLINE_ENTRIES = 60, OUTLINE_CHARS = 3000;
const READ_SOURCE = { type: "function", function: { name: "read_source",
  description: `Read a part of a supplied source that was cut to fit, at most ${SOURCE_READ.toLocaleString("en")} characters a call. Each cut source lists its outline and what was supplied, after its text. Read only what the question needs: name a part, or give a focus to find it in the text that was not supplied.`,
  parameters: { type: "object", properties: {
    ref: { type: "string", description: "The source, such as S2" },
    part: { type: "string", description: "An outline entry by its number or title, pages 40-52, slides 10-14, chapters 2-3, characters 300000-305000, or a sheet name" },
    focus: { type: "string", description: "What to look for in it" },
  }, required: ["ref"] } } };
const SOURCE_RANGE = /^(pages?|pp?\.?|slides?|s|chapters?|ch\.?|characters?|chars?)?\s*(\d[\d,]*)\s*(?:(?:-|–|—|to)\s*(\d[\d,]*))?$/;

// Whether a question's request may offer read_source: when the setting allows it, not in Research mode, whose pages a search engine
// chose, and to a model that takes tools
const sourceTool = t => cfg.sourceReads && $("askMode").dataset.mode !== "research" && libtoolsSupport(t) !== false;
$("sourceReads").addEventListener("change", () => saveCfg({ sourceReads: $("sourceReads").checked }));
const sourceUnit = s => s.pages?.length ? { s: "slide", ch: "chapter" }[s.pageUnit] || "page" : "character";
const pageOf = (s, at) => s.pages.findLast(p => p.start <= at) || s.pages[0];
// a title or a part as a message names it, within n characters
const clipped = (text, n) => text.length > n ? text.slice(0, n - 1) + "…" : text;
const listed = items => items.length > 1 ? items.slice(0, -1).join(", ") + " and " + items.at(-1) : items[0];
// [a, b) less the stretches of `held`
const minus = (a, b, held) => held.reduce((out, [x, y]) => out.flatMap(([p, q]) => y <= p || x >= q ? [[p, q]] : [[p, x], [y, q]].filter(([u, v]) => v > u)), [[a, b]]);

// Its outline: its reader's (headings, a PDF's own outline, slide titles), else its sheets, its pages' titles, or its Markdown headings
function sourceEntries(s) {
  if (s.outline?.length) return s.outline;
  if (s.sheets?.length) return s.sheets.map(sheet => ({ title: sheet.name, level: 1, at: sheet.start }));
  if (s.pages?.some(p => p.title)) return s.pages.filter(p => p.title).map(p => ({ title: p.title, level: 1, page: p.number, at: p.start }));
  return Array.from(s.text.matchAll(/^(#{1,3}) +(\S.*)$/gm), m => ({ title: m[2].trim(), level: m[1].length, at: m.index }));
}

// The entries the outline line lists, numbered as it numbers them: the shallowest levels that fit in 60 (the top one at least), then
// those of the next level; within 60 entries and 3,000 characters, those from where the supplied text ends on first, then those
// before it, nearest first
function sourceShown(s, used) {
  const all = sourceEntries(s), levels = [...new Set(all.map(e => e.level))].sort((a, b) => a - b);
  const depth = levels.findLast(l => all.filter(e => e.level <= l).length <= OUTLINE_ENTRIES) ?? levels[0], deeper = levels[levels.indexOf(depth) + 1] ?? depth;
  const list = all.filter(e => e.level <= deeper).map((entry, i) => ({ entry, start: entry.page && s.pages?.length ? s.pages.find(p => p.number === entry.page)?.start ?? Infinity : entry.at,
    label: `${i + 1} ${clipped(entry.title, 80)}${entry.page && s.pages?.length ? ` (${{ s: "s", ch: "ch" }[s.pageUnit] || "p"}${entry.page})` : ""}` }));
  const cut = list.findLastIndex(e => e.start < used), shown = [], rank = i => [list[i].entry.level > depth, i < cut, Math.abs(i - Math.max(cut, 0))];
  let size = 0;
  for (const i of list.map((_, i) => i).sort((a, b) => { const [x, y] = [rank(a), rank(b)]; return x[0] - y[0] || x[1] - y[1] || x[2] - y[2]; })) {
    if (shown.length >= OUTLINE_ENTRIES || size + list[i].label.length + 3 > OUTLINE_CHARS) break;
    shown.push(i); size += list[i].label.length + 3;
  }
  shown.sort((a, b) => a - b);
  const text = shown.map((i, k) => (i > (k ? shown[k - 1] + 1 : 0) ? "… · " : "") + list[i].label).join(" · ") + (shown.at(-1) < list.length - 1 ? " · …" : "");
  return { list, cut, text };
}

// Where what a source holds past the stretches `held` starts: its page (slide, chapter), the one after those read when it holds no
// more, or its character, counted from 1
function sourceNext(s, held) {
  const free = minus(0, s.text.length, held);
  if (!s.pages?.length) return (free[0]?.[0] ?? s.text.length) + 1;
  const at = free.map(([a, b]) => a + s.text.slice(a, b).search(/\S/)).find((x, i) => x >= free[i][0]);
  return at === undefined ? (s.pagesRead ?? s.pages.at(-1).number) + 1 : pageOf(s, at).number;
}

// The line after the text of a cut source, in a request that offers read_source: its outline and what of it the request supplied, in its
// own unit (its beginning, to `used`, and `passages` passages of the rest); "" when nothing more of it can be read
function sourceOutline(s, used, passages = 0) {
  if (!(used < s.text.length || (s.pdfBlob && s.pagesRead < s.totalPages))) return "";
  const { list, cut, text } = sourceShown(s, used), unit = sourceUnit(s), also = passages ? `; also ${plural(passages, "passage")} on the question` : "";
  const supplied = readLine({ ...s, usedChars: used, partsRead: 0, published: undefined, modified: undefined, pageImages: undefined, tiles: undefined, image: undefined }).slice("Read: ".length);
  if (list.length) return `Outline: ${text}; supplied above: ${supplied}${unit === "character" && !s.sheets?.length && cut >= 0 ? `, ending in ${list[cut].label}` : ""}${also}.`;
  const next = sourceNext(s, [[0, used]]), last = unit === "character" ? Math.min(s.text.length, used + SOURCE_READ) : Math.min(next + 9, s.totalPages ?? s.pages.at(-1).number);
  return `No outline; supplied above: ${supplied}${also}. Read the rest by ${unit}s, such as ${unit}s ${next}-${last}, or by a focus.`;
}

// A read's result, and what it adds to the question's record of reads (lib.cutReads, for its footer and its Continue): the stretches
// [a, b) of the source's text, under their page markers where it has pages, a gap marked […] where it has none
function sourceResult(lib, ref, label, ranges, more = "") {
  const c = lib.cut.get(ref), s = c.source;
  const text = s.pages?.length ? sourceBody({ ...s, ref, pages: ranges.map(([a, b]) => ({ number: pageOf(s, a).number, start: 0, text: s.text.slice(a, b) })) }, Infinity)
    : ranges.map(([a, b]) => s.text.slice(a, b)).join("\n\n[…]\n\n");
  c.given = [...c.given || [], ...ranges];
  c.spent = (c.spent || 0) + text.length;
  lib.cutReads.push({ ref, label, ranges });
  return `[${ref}] ${s.title || "?"}, ${label} (cut from the request above)\n${text}${more}`;
}

// read_source. lib.cut maps each source of the request to { source, used: the characters of its beginning supplied, sent: the stretches
// supplied (the beginning and the passages), line: its outline line, "" when it cannot be read }, and keeps what this question's reads
// gave of each (given, spent)
async function sourceRead({ ref, part, focus }, lib, signal) {
  const readable = [...lib.cut].filter(([, c]) => c.line).map(([r]) => r), n = x => x.toLocaleString("en");
  const named = /^\W*S?\s*([1-9]\d*)\b/i.exec(String(ref ?? ""))?.[1], c = named && lib.cut.get("S" + named);
  if (!named) return `Name the source by its ref; the sources cut to fit are ${listed(readable)}.`;
  ref = "S" + named;
  if (!c) return `There is no source ${ref} in this question; the sources cut to fit are ${listed(readable)}.`;
  const s = c.source, unit = sourceUnit(s), paged = unit !== "character", total = s.totalPages ?? s.pages?.at(-1).number, length = s.text.length;
  if (!c.line) return c.used < (s.totalChars ?? length) ? `Nothing more of ${ref} can be read here: all of its text that was kept is supplied above.` : `${ref} was supplied whole above; the sources cut to fit are ${listed(readable)}.`;
  const room = lib.cap - lib.chars - 300, cap = Math.min(SOURCE_READ, LIBTOOLS_MORE - (c.spent || 0), room);
  if (room < 200) return "The library budget for this question is spent. Answer from what you have.";
  if (cap < 200) return `The ${n(LIBTOOLS_MORE)} characters ${ref} may add to one question are used up; answer from what you have.`;
  const held = [...c.sent, ...c.given || []], wanted = String(part ?? "").trim(), find = String(focus ?? "").trim().slice(0, LIBTOOLS_WORDS);
  const span = (a, b) => a === b ? `${unit} ${a}` : `${unit}s ${a}–${b}`;
  // the part: an outline entry by its title, its number or the start of its title, else a range; with no part, what follows the text
  // supplied (ten pages at most) or, with a focus, all of it (to: the end of its text once a PDF's later pages are read)
  let pages, from = 0, to, entry, byChars = !paged;
  if (wanted) {
    const { list, text } = sourceShown(s, c.used), entries = sourceEntries(s), norm = t => t.toLowerCase().replace(/[“”"'‘’]/g, "").replace(/\s+/g, " ").trim();
    const asked = norm(wanted).replace(/^(?:sheet|section|entry|part)\s+(?=\S)/, ""), number = /^(?:#|no\.?\s*)?(\d+)(?:\.?\s+\D.*)?$/.exec(asked)?.[1], range = SOURCE_RANGE.exec(asked);
    const exact = entries.filter(e => [norm(wanted), asked].includes(norm(e.title))), starts = entries.filter(e => norm(e.title).startsWith(asked));
    const matches = exact.length ? exact : number ? [list[number - 1]?.entry].filter(Boolean) : range ? null : starts.length ? starts : entries.filter(e => norm(e.title).includes(asked));
    if (matches?.length > 1) return `“${clipped(wanted, 80)}” names ${matches.length} entries of ${ref}'s outline: ${listed(matches.map(e => list.find(l => l.entry === e)?.label ?? e.title))}; name one by its number.`;
    if (matches?.length === 0) return `${ref} has no part “${clipped(wanted, 80)}”: ${list.length ? `its outline is ${text}` : "it has no outline"}, and its ${paged ? `${unit}s run 1–${total}` : `text runs to character ${n(length)}`}.`;
    if (matches) {
      entry = matches[0];
      const next = entries.slice(entries.indexOf(entry) + 1).find(e => e.level <= entry.level);
      if (entry.page && paged) pages = [entry.page, Math.max(entry.page, next?.page ? next.page - 1 : total)];
      else [from, to] = [entry.at, next?.at];
    } else {
      const [a, b] = [range[2], range[3] ?? range[2]].map(x => Number(x.replace(/,/g, ""))).sort((x, y) => x - y);
      byChars = /^char/.test(range[1] || "") || (!range[1] && !paged);
      if (byChars && a > length) return `${ref} has characters 1–${n(length)}: character ${n(a)} is past its end.`;
      if (byChars) [from, to] = [Math.max(0, a - 1), Math.min(b, length)];
      else if (!paged) return `${ref} has no pages: name an outline entry, characters such as characters ${c.used + 1}-${Math.min(length, c.used + SOURCE_READ)}, or a focus.`;
      else if (a > total) return `${ref} has ${unit}s 1–${total}: ${unit} ${a} is past its end.`;
      else pages = [Math.max(1, a), Math.min(b, total)];
    }
  } else if (!find && paged) { const first = sourceNext(s, held); pages = [first, Math.min(total, first + 9)]; }
  // a PDF's pages past those read so far come from its file, within the time a file may take to read and Stop
  const last = pages ? pages[1] : find && !wanted ? Infinity : 0;
  if (s.pdfBlob && (s.pagesRead || 0) < Math.min(last, s.totalPages)) {
    setPhase(`Reading ${pages ? span(...pages) : "the rest"} of “${s.title}” from its PDF…`);
    try {
      const { pdfBlob, ...more } = await pdfParse(await s.pdfBlob.arrayBuffer(), AbortSignal.any([signal, AbortSignal.timeout(OFFICE_TIME_MS)]),
        Math.min(READ_MAX_CHARS, last === Infinity ? READ_MAX_CHARS : Math.max(length + 1, Math.ceil(3 * last * length / Math.max(1, s.pagesRead)))));
      if (more.pagesRead > (s.pagesRead || 0)) Object.assign(s, more);
    } catch (e) {
      if (signal.aborted) throw e;
      return e.name === "TimeoutError" ? `Reading ${ref} ${pages ? span(...pages) : "to its end"} from its PDF took longer than ${OFFICE_TIME_MS / 1000} s and was stopped.` : `The PDF of ${ref} could not be read again: ${e.message}`;
    }
  }
  setPhase(`Reading ${ref}, “${s.title}”…`);
  to ??= s.text.length;
  if (pages) {
    const inside = s.pages.filter(p => p.number >= pages[0] && p.number <= pages[1] && p.text);
    if (!inside.length) return pages[0] <= (s.pagesRead ?? total) ? `${ref} ${span(...pages)} have no text to read.` : `${ref} ${span(...pages)} could not be read from its PDF${s.pdfBlob ? "" : ", which is not kept here"}; answer from what you have.`;
    [from, to] = [inside[0].start, inside.at(-1).start + inside.at(-1).text.length];
  }
  // what is left to give: the stretch less what the request and earlier reads hold, page by page where the source has pages
  const free = minus(from, to, held).flatMap(([a, b]) => paged ? s.pages.filter(p => p.text && p.start < b && p.start + p.text.length > a).map(p => [Math.max(a, p.start), Math.min(b, p.start + p.text.length)]) : [[a, b]])
    .filter(([a, b]) => s.text.slice(a, b).trim());
  const ranges = [];
  if (find && (!wanted || free.reduce((sum, [a, b]) => sum + b - a, 0) > cap)) {
    // the passages that bear on the focus, scored and picked as a read of the library picks them; of a sentence that the supplied
    // text or an earlier read ends in, the rest
    const sentences = libtoolsSentences(s.text.slice(from, to)).map(x => ({ ...x, at: x.at + from })), scores = libtoolsScores(sentences, find);
    const rest = i => { const x = sentences[i].at, y = x + sentences[i].text.length, within = free.find(([a, b]) => x < b && y > a); return within && [Math.max(x, within[0]), Math.min(y, within[1])]; };
    const usable = i => !!rest(i);
    if (!scores.some((score, i) => score > 0 && usable(i))) return scores.some(score => score > 0) ? `Already supplied above: what ${ref} says on “${find}” is in the request.` : `Nothing in ${ref} matches “${find}”; try other words, or name a part.`;
    for (const i of libtoolsSpan(sentences, { scores }, cap - 200, usable)) {
      const [a, b] = rest(i), prev = ranges.at(-1);
      if (prev && !s.text.slice(prev[1], a).trim() && (!paged || pageOf(s, prev[0]) === pageOf(s, a))) prev[1] = b; else ranges.push([a, b]);
    }
    let on = "";
    if (!ranges.length) {
      // every passage that matches is longer than a read (a caption line without stops, a line of data): the best of them, from the
      // word at most 200 characters before its first word of the focus to the last word that fits. A window under 400 characters may
      // end before that word, or be empty: the read then says what is used up, as a read with nothing left does
      if (cap < 600) return room < LIBTOOLS_MORE - (c.spent || 0) ? "The library budget for this question is spent. Answer from what you have." : `The ${n(LIBTOOLS_MORE)} characters ${ref} may add to one question are used up; answer from what you have.`;
      const [a, b] = rest(scores.reduce((best, score, i) => score > 0 && usable(i) && !(score <= scores[best]) ? i : best, -1)), terms = [...libtoolsTerms(find)];
      let hit = 0;
      for (const m of s.text.slice(a, b).matchAll(libraryWords)) { const word = libraryTerm(m[0]); if (word && terms.some(t => word === t || (t.length > 3 && word.startsWith(t)))) { hit = m.index; break; } }
      const space = s.text.indexOf(" ", a + hit - 200), start = hit <= 200 ? a : space >= 0 && space < a + hit ? space + 1 : a + hit - 200;
      const end = Math.min(b, start + cap - 200), stop = end < b ? s.text.lastIndexOf(" ", end) : end;
      ranges.push([start, stop > start ? stop : end]);
      if (ranges[0][1] < b) on = `\n(The passage goes on. Read on with characters ${ranges[0][1] + 1}-${Math.min(b, ranges[0][1] + SOURCE_READ)}.)`;
    }
    return sourceResult(lib, ref, `passages on “${clipped(find, 60)}”`, ranges, on);
  }
  if (!free.length) return `Already supplied above; the text of ${ref} not yet supplied starts at ${unit} ${n(sourceNext(s, held))}.`;
  // as much as the read may give, ending after a sentence or a line where it has to stop inside one
  let left = cap;
  for (const [a, b] of free) {
    const mark = paged ? ref.length + 12 : ranges.length ? 7 : 0, end = Math.min(b, a + left - mark);
    if (left - mark < 100) break;
    const stop = Math.max(...["\n", ". ", "? ", "! "].map(mark => s.text.lastIndexOf(mark, end - 1) + (mark === "\n" ? 0 : 1)));
    ranges.push([a, end < b && stop > a + (end - a) / 2 ? stop : end]);
    left -= ranges.at(-1)[1] - a + mark;
    if (ranges.at(-1)[1] < b) break;
  }
  // where to read on, when the read stopped short and the source may still add to the question
  const stopped = ranges.at(-1)[1], rest = free.find(([, b]) => b > stopped), on = rest && Math.max(rest[0], stopped), gave = ranges.reduce((sum, [a, b]) => sum + b - a, 0);
  const name = (a, b) => byChars ? `characters ${n(a + 1)}–${n(b)}` : span(pageOf(s, a).number, pageOf(s, b - 1).number);
  const more = !rest || LIBTOOLS_MORE - (c.spent || 0) - gave < 200 ? ""
    : byChars ? `\n(Read on with characters ${on + 1}-${Math.min(to, on + SOURCE_READ)}.)` : `\n(Read on with ${unit}s ${pageOf(s, on).number}-${pages?.[1] ?? pageOf(s, to - 1).number}.)`;
  return sourceResult(lib, ref, entry ? `“${entry.title}”${byChars ? "" : ", " + name(ranges[0][0], stopped)}` : name(ranges[0][0], stopped), ranges, more);
}
