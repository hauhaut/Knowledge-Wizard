"use strict";

// Checking the citations evidence.js reads, each against the text it names once its answer is final: their marks, the counts in the
// answer's footer, the figures in no source, and the passage shown on hover and focus. Passages are looked up in passages.js.

// ---------- citation checks ----------
// Once an answer is final, each citation is checked against the text it names: the source, the page, slide (with its speaker notes)
// or chapter it names, all those it lists as one text, what a transcript says at the time it names, or the cells it names as what was
// sent of them (sheetCells). A quoted one, “…” [S1], says those words are in that source: ✓ the words themselves, ≈ only a passage
// that shares most of them, ✗ nothing (findPassage). One without a quote names the statement before it, and its check is looser: ✓
// the cited text holds enough of the statement's words (SHARED_MIN) and every figure it states, or a source cited with it does, ≈ it
// states a figure none of them has, ✗ they hold few of its words. Shared words do not prove that a source says what the statement
// says: ✓ says the matter is there to read, ≈ and ✗ say what deserves a look. The source, a page, slide, chapter or moment is checked
// against what the model was sent of it; one it was sent nothing of, as cells it was sent nothing of, is ✗ whatever the statement: it cites
// what it never saw, whether the digest left the cells' rows out or the request cut the text before them (sentOf). Results are kept
// per source, part, what was sent and the words checked, with the texts they were made from: a recapture keeps the source and can
// keep the length of its text, and a check of the old text is not one of the new.
const citeChecks = new Map();
const CHECK_STATES = {
  found: ["✓", "Quote found"], related: ["≈", "Quote matched loosely: only a related passage"], missing: ["✗", "Quote not found"],
  matched: ["✓", "Its words and figures are in the cited text"], figures: ["≈", "Figures the cited text does not state"], unmatched: ["✗", "Few of its words are in the cited text"],
  unsent: ["✗", "The cited cells were not sent to the model"], "unsent text": ["✗", "The cited text was not sent to the model"],
};
// and those of parts not sent, in the source's own unit: "unsent page", "unsent pages", … "unsent moments"
for (const unit of ["page", "slide", "chapter", "moment"]) for (const s of ["", "s"]) CHECK_STATES[`unsent ${unit}${s}`] = ["✗", `The cited ${unit}${s} ${s ? "were" : "was"} not sent to the model`];
// the footer's three counts: [mark, its word in the line, what it says in the line read aloud]
const CHECK_COUNTS = [["✓", "match", "match their source"], ["≈", "partly", "match partly"], ["✗", "not found", "not found in their source"]];
// The text a citation names (0: the source's, cells: cellsOf's, several parts: each one's a blank line apart); of the source, a page,
// slide, chapter or moment only what `sent` holds when it is given (sentOf's stretches), the pieces a blank line apart
function quoteText(source, page, sent) {
  if (typeof page === "string") return cellsOf(source, page, sent)?.text;
  if (Array.isArray(page)) return page.map(part => quoteText(source, part, sent)).filter(Boolean).join("\n\n");
  if (!page) return !sent ? source.text : sent.map(([a, b]) => source.text.slice(a, b)).filter(Boolean).join("\n\n");
  const part = page.time ? { start: page.start, text: source.text.slice(page.start, page.end) } : source.pages?.find(p => p.number === page);
  return part && (!sent ? part.text : sent.map(([a, b]) => source.text.slice(Math.max(a, part.start), Math.min(b, part.start + part.text.length))).filter(Boolean).join("\n\n"));
}
const citeKey = ({ source, page, quote, statement, caption, group, sent }) => [source.id, JSON.stringify(page), sent || "", quote ? "q:" + quote : caption ? "caption" : "s:" + statement, quote ? "" : group.cites.map(c => c.source.id + ":" + JSON.stringify(c.page) + ":" + (c.sent || "")).join(",")].join("|");
// the citations of an answer that can be checked: an image, or a PDF page without text, has nothing to check against; cells are
// checked even when nothing of theirs was sent
const citeCites = el => [...el.querySelectorAll("button.citation")].filter(b => b.kwCite && (typeof b.kwCite.page === "string" || quoteText(b.kwCite.source, b.kwCite.page)));

// A statement is ✗ when its sources hold under a fifth of its words, counted once it has three. tests/live/citation-check.cjs replayed
// the 898 saved answers of local GLM-5.3-Flash and Z.AI glm-5.4 to the scenarios of tests/live/quality.cjs, which had no other source:
// of 5,784 statements checked against the source each was written from, 7.3% are ✗, nearly all of them remarks about the answer itself
// ("Notice how…", "Verdict: …"), and 10.5% ≈, nearly all figures the model worked out (a difference, a share). Checked against another
// scenario's source instead, 94% are ✗ and 3.1% ✓. The first rule, a third of the words from two words on, marked 15% of the faithful
// ones ✗.
const SHARED_MIN = 0.2;

// What checking a citation finds: { state, shared (the part of the statement's words its sources hold), absent (the figures none of
// them has) }, or null with nothing to check it by. A quote's check also finds the passage; a statement's passage is looked for when
// its preview opens (showQuotePreview). A citation of a whole source its request cut is checked against what was sent of it: a quote
// found, or a statement whose words and figures are all there, only past that cites what the model was never sent, as a page not sent
// does; anything less keeps its own mark.
function citeCheck(cite) {
  const check = citeMatch(cite);
  if (cite.page || !cite.sent || !/^(missing|unmatched)$/.test(check?.state)) return check;
  const whole = citeMatch({ ...cite, sent: undefined, group: cite.group && { cites: cite.group.cites.map(c => ({ ...c, sent: undefined })) } });
  return /^(found|matched)$/.test(whole?.state) ? { state: "unsent text" } : check;
}
function citeMatch({ source, page, quote, statement, caption, group, sent }) {
  if (quote) { const match = findPassage(quoteText(source, page, sent), quote); return { match, state: !match ? "missing" : match.related ? "related" : "found" }; }
  if (caption) return null;
  const terms = [...new Set(checkTerms(statement))], figures = new Map([...stripMarkdownMarks(statement).matchAll(FIGURE)].map(m => [figureKey(m[0]), m[0]]));
  if (terms.length < 2 && !figures.size) return null;
  const held = group.cites.map(c => termsOf(c.source, c.page, c.sent)), shared = terms.filter(t => held.some(h => h.words.has(t))).length / (terms.length || 1);
  const absent = [...figures].filter(([, shown]) => !figureKeys(shown).some(key => held.some(h => h.figures.has(key)))).map(([, shown]) => shown);
  // under three words that carry content, few of them in the text proves nothing either way
  const state = shared >= SHARED_MIN ? (absent.length ? "figures" : "matched") : terms.length >= 3 ? "unmatched" : absent.length ? "figures" : null;
  return state && { shared, absent, state };
}

// Figures of an answer that cites which no source of the workspace holds: worked out by the model, or not from the sources at all.
// Marked with the CSS Custom Highlight API, which draws on the text without changing the answer's elements, so copies and exports
// carry no trace of it. A figure here is one of two or more digits, a decimal or a percentage: a lone digit is usually a count of
// steps or items. Cards and tables are left out: their figures are checked by the citations of their rows and items.
const unsourcedMarks = new Highlight();
CSS.highlights.set("unsourced", unsourcedMarks);
function markUnsourced(el) {
  // a range whose text left the page has collapsed to where it was (live ranges follow removals)
  for (const range of unsourcedMarks) if (range.collapsed || el.contains(range.startContainer)) unsourcedMarks.delete(range);
  el.kwUnsourced = 0;
  if (!el.querySelector("button.citation")) return;
  const held = workspace.sources.filter(s => s.text).map(s => termsOf(s, 0).figures);
  for (const block of el.querySelectorAll("p, li")) {
    if (block.closest(".visual, table, .thinking, .answer-info, .answer-actions, .answer-tools")) continue;
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      // a nested list's items are blocks of their own
      if (node.parentElement.closest("p, li") !== block || node.parentElement.closest("code, a, button")) continue;
      for (const m of node.textContent.matchAll(FIGURE)) {
        if (m[0].replace(/\D/g, "").length < 2 && !/^\s?(?:%|percent)/.test(node.textContent.slice(m.index + m[0].length))) continue;
        if (figureKeys(m[0]).some(key => held.some(figures => figures.has(key)))) continue;
        const range = new Range(); range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
        unsourcedMarks.add(range); el.kwUnsourced++;
      }
    }
  }
}

// Checks each citation, a stretch at a time so that a source of a million characters does not freeze the panel. The figures of every
// source, which markUnsourced looks for, are read first, a piece at a time: all of them in one go held the panel for a second at the
// first cited answer over twenty million characters, and so did one source of twenty million read whole.
async function checkCitations(el) {
  let sliceStart = Date.now();
  const pause = async () => { showCiteSummary(el); await new Promise(resolve => setTimeout(resolve)); sliceStart = Date.now(); };
  if (el.querySelector("button.citation")) for (const source of workspace.sources) if (source.text) for (const _ of readTerms(source, 0)) if (Date.now() - sliceStart > 30) await pause();
  markUnsourced(el);
  for (const button of citeCites(el)) {
    const cite = button.kwCite;
    for (const c of [cite, ...cite.group.cites]) c.sent = sentOf(el, c.source); // read now: the record has what its request carried once the answer is whole
    const key = citeKey(cite), texts = (cite.quote ? [cite] : cite.group.cites).map(c => quoteText(c.source, c.page, c.sent));
    // cells, or a page, slide, chapter or moment (all those it lists), of which the model was sent nothing
    const cells = typeof cite.page === "string", parts = [cite.page].flat(), unsent = cells ? cellsOf(cite.source, cite.page, cite.sent)?.sent === false : cite.page && !quoteText(cite.source, cite.page, cite.sent);
    if (!citeChecks.get(key)?.texts.every((text, i) => text === texts[i])) citeChecks.set(key, { texts, check: !unsent ? citeCheck(cite) : { state: cells ? "unsent" : `unsent ${parts[0].time ? "moment" : unitWord(cite.source)}${parts.length > 1 ? "s" : ""}` } });
    const check = button.kwCheck = citeChecks.get(key).check;
    button.kwChecked = true;
    if (check) {
      button.dataset.check = check.state;
      button.setAttribute("aria-label", `${cite.label}. ${CHECK_STATES[check.state][1]}${check.absent?.length ? ": " + check.absent.join(", ") : ""}`);
      if (!button.kwPreview) {
        button.kwPreview = true;
        for (const type of ["pointerenter", "focus"]) button.addEventListener(type, () => showQuotePreview(button));
        for (const type of ["pointerleave", "blur"]) button.addEventListener(type, () => { previewTimer = setTimeout(hideQuotePreview, 200); });
        button.addEventListener("click", hideQuotePreview);
        button.addEventListener("keydown", event => { if (event.key === "Escape") hideQuotePreview(); });
      }
    }
    if (Date.now() - sliceStart > 30) await pause();
  }
  showCiteSummary(el);
}

// The "Citations: …" line in an answer's footer, null when the answer cites nothing; showCiteSummary keeps it current as checks finish,
// and hidden while it has nothing to say (the figures in no source may be counted after the footer is drawn)
function citeSummary(el) {
  if (!el.querySelector("button.citation")) return null;
  el.kwSummary = Object.assign(document.createElement("div"), { className: "answer-meta cite-summary" });
  el.kwSummary.setAttribute("role", "status");
  el.kwSummary.title = "✓ the cited text holds the words and figures · ≈ only loosely, or not the figures · ✗ few of the words. A figure underlined with dots is in none of the sources: worked out by the model, or from elsewhere.";
  showCiteSummary(el);
  return el.kwSummary;
}
function showCiteSummary(el) {
  if (!el.kwSummary) return;
  const cites = citeCites(el), done = cites.every(b => b.kwChecked), unsourced = el.kwUnsourced ? plural(el.kwUnsourced, "figure") + " in no source" : "";
  const counts = CHECK_COUNTS.map(([mark, word, spoken]) => [mark, word, spoken, cites.filter(b => b.dataset.check && CHECK_STATES[b.dataset.check][0] === mark).length]).filter(c => c[3]);
  el.kwSummary.hidden = done && !counts.length && !unsourced; // every citation too short to check, and every figure in a source
  el.kwSummary.textContent = !done ? "Checking citations…" : "Citations: " + [...counts.map(([mark, word, , n]) => `${mark} ${n} ${word}`), unsourced].filter(Boolean).join(" · ");
  el.kwSummary.setAttribute("aria-label", !done ? "Checking citations" : "Citation check: " + [...counts.map(([, , spoken, n]) => `${n} ${spoken}`), unsourced].filter(Boolean).join(", "));
}

// ---------- the passage behind a quote, on hover and focus ----------
// One popover, shared: the verdict, and the passage with the quoted words marked, or the cited cells. It stays while the pointer is on
// it, and Escape closes it.
let previewBox, previewTimer;
function hideQuotePreview() {
  clearTimeout(previewTimer);
  previewBox?.hidePopover();
  document.querySelectorAll("[aria-describedby=quotePreview]").forEach(b => b.removeAttribute("aria-describedby"));
}
// The part of a citation that holds the passage its check found (a statement's is looked for when first asked, here), and where that
// part's text starts and ends in the citation's text (quoteText): for a citation of one part, that part and all of its text; for one of
// several, the first it names when no passage was found
function heldPart(button) {
  const { source, page, statement, sent } = button.kwCite, check = button.kwCheck;
  if (check && !("match" in check) && typeof page !== "string") check.match = findPassage(quoteText(source, page, sent) || "", statement);
  let start = 0;
  if (Array.isArray(page) && check?.match) for (const part of page) {
    const length = quoteText(source, part, sent)?.length;
    if (!length) continue;
    if (check.match.at < start + length) return { part, start, end: start + length };
    start += length + 2;
  }
  return { part: [page].flat()[0], start: 0, end: Infinity };
}

function showQuotePreview(button) {
  clearTimeout(previewTimer);
  const { source, page, quote, sent } = button.kwCite, check = button.kwCheck, { state, absent } = check, text = quoteText(source, page, sent);
  const cells = typeof page === "string" && cellsOf(source, page, sent), held = heldPart(button), { match } = check;
  if (!previewBox) {
    previewBox = Object.assign(document.createElement("div"), { id: "quotePreview", className: "quote-preview" });
    previewBox.setAttribute("popover", "manual");
    previewBox.setAttribute("role", "tooltip");
    previewBox.addEventListener("pointerenter", () => clearTimeout(previewTimer));
    previewBox.addEventListener("pointerleave", hideQuotePreview);
    document.addEventListener("keydown", event => { if (event.key === "Escape") hideQuotePreview(); }); // dismissible without moving the pointer (WCAG 1.4.13)
    $("viewMain").append(previewBox); // inside the main landmark; the popover itself is drawn above everything
  }
  const passage = Object.assign(document.createElement("p"), { className: "quote-passage" });
  if (cells) {
    // the cells as the sheet shows them, the first six of a longer range, and the statistics of their columns when the range spans
    // the rows that were not sent
    const shown = cells.cells.slice(0, 6).map(([ref, value]) => `${ref} = ${value}`), more = cells.cells.length - shown.length;
    passage.textContent = [...shown, ...more > 0 ? [`and ${more} more`] : [], ...text.split("\n").filter(line => /^- [A-Z]{1,3}: /.test(line))].join("\n")
      || (cells.sent ? "The cited cells are empty." : "These cells are not in what was sent of the sheet. Select the citation to open the sheet.");
  } else if (state.startsWith("unsent ")) passage.textContent = "The cited text is not in what the model was sent of the source. Select the citation to read it in Sources.";
  else if (match) {
    // around the passage, within the part that holds it
    const from = Math.max(held.start, match.at - 90), end = match.at + match.length, last = Math.min(held.end, text.length), stop = Math.min(last, end + 70), shown = Math.min(match.length, 240), mark = document.createElement("mark");
    mark.textContent = text.slice(match.at, match.at + shown) + (shown < match.length ? "…" : "");
    passage.append((from > held.start ? "…" : "") + text.slice(from, match.at), mark, text.slice(end, stop) + (stop < last ? "…" : ""));
  } else passage.textContent = quote ? "No passage in this source has these words. Select the citation to look for the statement itself, or open the source." : "No one passage of this source holds most of the statement's words. Select the citation to search the source, or open it.";
  previewBox.textContent = "";
  previewBox.dataset.check = state;
  previewBox.append(Object.assign(document.createElement("p"), { className: "quote-verdict", textContent: `${CHECK_STATES[state].join(" ")}${absent?.length ? ": " + absent.join(", ") : ""} · [${source.ref}${page ? " " + partName(source, match ? held.part : page) : ""}] ${source.title}` }), passage);
  button.setAttribute("aria-describedby", "quotePreview");
  previewBox.showPopover();
  const at = button.getBoundingClientRect(), box = previewBox.getBoundingClientRect(), above = at.top - 6 - box.height;
  previewBox.style.left = Math.max(8, Math.min(at.left, innerWidth - box.width - 8)) + "px";
  previewBox.style.top = (at.bottom + 6 + box.height > innerHeight - 8 && above > 8 ? above : at.bottom + 6) + "px";
}
