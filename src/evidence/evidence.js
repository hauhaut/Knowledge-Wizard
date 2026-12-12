"use strict";

// Citations in answers: reading them, and the evidence view that opens a source at the passage. Their checks, marks and previews are
// in checks.js; the search for that passage and the words and figures a source holds in passages.js.

let pendingHandoff;
let citedStatement = "", evidenceMatch = null, partView = null; // partView: { source, page } of the cells or the moment of a transcript a citation opened in Sources

// A citation as the text writes it, in square brackets or, as models sometimes write it instead (glm-5.3-flash did), in parentheses:
// the source, then after a space, a comma or a colon the part it names: a page (p12, page 12, p. 12), a slide (s3, slide 3), a chapter
// (ch2, chapter 2), several of them as a list or a range (p1, p4; p1–p4; pp. 3-5; s2, s5; ch2–ch3; a part may repeat the unit) or
// cells of a sheet (Sales!B4, 'Q3 sales'!$B$4:$D$9, Sales!B4–D9, or whole columns, Sales!D:E, as models cite a figure taken from a
// column's statistics). A sheet's name in quotes may hold anything but a
// line break, with '' for an apostrophe; without them it is at most 31 characters, none of them the bracket pair's own. Every repeat
// is bounded, so text made to look like citations costs a few steps per bracket. Groups: source, unit, the numbers as written, sheet,
// cells; then the same five for parentheses. A time in a citation ([S1 1:10]) is player.js's (STAMPS).
const PART_UNIT = String.raw`p(?:p|ages?)?|s(?:lides?)?|ch(?:apters?)?`;
const citeForm = (close, notInName) => String.raw`(S[1-9]\d{0,3})(?:[\s,:]{1,8}(?:(${PART_UNIT})\.?\s{0,3}(\d{1,6}(?:(?:\s{0,3}[,;&–—-]\s{0,3}|\s{1,3}(?:and|to)\s{1,3})(?:(?:${PART_UNIT})\.?\s{0,3})?\d{1,6}){0,19})|('(?:[^'\n]|''){1,62}'|[^\s,:${notInName}\n][^${notInName}\n]{0,30}?)!(\$?[A-Za-z]{1,3}\$?\d{1,7}(?:\s{0,3}[:–-]\s{0,3}\$?[A-Za-z]{1,3}\$?\d{1,7})?|\$?[A-Za-z]{1,3}\s{0,3}[:–-]\s{0,3}\$?[A-Za-z]{1,3})))?${close}`;
const CITATION_MARK = new RegExp(String.raw`\[${citeForm("\\]", "\\[\\]")}|\(${citeForm("\\)", "()")}`, "g");

// the part a citation names, as citations write it (p3, s3, ch2, Sales!B4:D9, 1:10; several: p1, p4) or in words (page 3, slide 3,
// chapter 2, Sales!B4:D9, 1:10; several: pages 1 and 4); a moment of a transcript is { time, start, end } (player.js renderStamps)
const unitWord = source => ({ s: "slide", ch: "chapter" })[source.pageUnit] || "page";
const partName = (source, page, words) => Array.isArray(page) ? (words ? (page[0].time ? "" : unitWord(source) + "s ") + listed(page.map(part => part.time ?? part)) : page.map(part => partName(source, part)).join(", "))
  : typeof page === "string" ? page : page.time ?? (words ? `${unitWord(source)} ${page}` : (source.pageUnit || "p") + page);
// The text of a range of an answer, each citation in it a break ("\0"), where one statement ends: a citation's button (a time that
// renderStamps made a button of too), and one still text
const textOf = range => { const copy = range.cloneContents(); copy.querySelectorAll("button").forEach(b => b.replaceWith("\0")); return copy.textContent.replace(CITATION_MARK, "\0"); };

// What cited cells hold (sheet-digest.js sheetCells: { sent, cells, text }, or null), read once per source text, part and what an
// answer was sent of the text (sent: sentOf's stretches; none for all of it)
const cellReads = new Map();
function cellsOf(source, part, sent) {
  const key = source.id + "|" + part + "|" + (sent || ""), at = part.lastIndexOf("!");
  if (cellReads.get(key)?.text !== source.text) cellReads.set(key, { text: source.text, cells: sheetCells(source, part.slice(0, at), part.slice(at + 1), sent) });
  return cellReads.get(key).cells;
}
// What a request kept of a source it sent in part, as stretches [start, end) of its text: a turn's record of it (turn.read, budget.js)
// holds the stretches, or for a turn of 1.5 and before the characters sent from the start; a summary's usedChars is the latter
const readStretches = read => typeof read === "number" ? [[0, read]] : read;
// The stretches of a source's text an answer was written from, or undefined for all of it: what its request carried (a question's
// beginning and passages, a summary's usedChars unless it was made in parts) and what the model read of the rest (source-tools.js). A
// question whose request carried the source's summary of all of it (turn.whole: Summarize all of it before the question) had all of it.
function sentOf(el, source) {
  const turn = el.kwTurn, rec = recordOf(el), sent = readStretches(turn ? turn.read?.[source.ref] : rec === source && !rec.partsRead ? rec.usedChars : undefined);
  return sent && !turn?.whole?.includes(source.ref) && !(sent[0][0] === 0 && sent[0][1] >= source.text.length) ? [...sent, ...(turn?.library?.cut || []).filter(r => r.ref === source.ref).flatMap(r => r.ranges)] : undefined;
}

function renderCitations(element) {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT), nodes = [], groups = new Map();
  for (let node; (node = walker.nextNode());) if (!node.parentElement.closest("a,button,code,pre,svg,.vis-partial,.thinking,.answer-info")) nodes.push(node);
  for (const node of nodes) {
    const matches = [...node.textContent.matchAll(CITATION_MARK)];
    if (!matches.length) continue;
    const fragment = document.createDocumentFragment(); let offset = 0;
    for (const match of matches) {
      fragment.append(node.textContent.slice(offset, match.index)); offset = match.index + match[0].length;
      const [ref, unit, number, sheet, cells] = match[1] ? match.slice(1, 6) : match.slice(6, 11), source = workspace.sources.find(s => s.ref === ref);
      // what it names, in what its source is counted in, or nothing it has: 0 the whole source; a page (p0 the whole source), slide or
      // chapter by its number, several as a list of them, in the order written (a range is every one from its first to its last); cells
      // as "Sheet!B4:D9", of a sheet named in any case and a range sheetCells reads. A list or a range names parts 1 to totalPages, in one
      // unit: NaN stands for a part the source does not have, a range that runs backwards or one of three numbers.
      const unitOf = { p: "", s: "s", c: "ch" }[unit?.[0]], name = sheet?.trim().replace(/^['‘’]|['‘’]$/g, "").replace(/''/g, "'").toLowerCase();
      const parts = !unit ? [] : [...new Set(number.split(/\s*[,;&]\s*|\s+and\s+/).flatMap(item => {
        const [a, b = a, extra] = item.match(/\d+/g).map(Number);
        return extra === undefined && a <= b && b <= (source?.totalPages ?? 0) ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [NaN];
      }))], n = parts[0], oneUnit = (number?.match(/[a-z]+/g) || []).every(word => word === "and" || word === "to" || word[0] === unit[0]);
      const at = name && source?.sheets?.find(s => s.name.toLowerCase() === name), cited = at && `${at.name}!${cells.replace(/[\s$]/g, "").replace(/[–-]/, ":").toUpperCase()}`;
      const page = !source ? null : sheet ? (cited && cellsOf(source, cited) ? cited : null) : !unit ? 0 : unitOf !== (source.pageUnit || "") || !oneUnit ? null
        : parts.length > 1 ? (parts.every(k => k >= 1) ? parts : null) : n || (n === 0 && !unitOf ? 0 : null);
      if (page === null) { fragment.append(match[0]); continue; }
      const button = document.createElement("button"); button.className = "citation"; button.textContent = match[0];
      button.kwPart = { source, page }; fragment.append(button);
    }
    fragment.append(node.textContent.slice(offset)); node.replaceWith(fragment);
  }
  // What each citation vouches for, this pass's and each time of a recording or a video renderStamps (player.js) made a citation of: the
  // statement before it, or in a table the whole row, whose first cell often only names the source. Citations of one statement share
  // it: a figure it states may come from any of them. A block's text and a row's are read once for all the citations in them: read
  // again for each, a paragraph of 2,000 citations took 5 s to draw, and a streamed answer draws its last block at every frame.
  const blocks = new Map(), rows = new Map();
  for (const button of element.querySelectorAll("button.citation")) {
    if (!button.kwPart || button.kwCite) continue;
    const { source, page } = button.kwPart, block = button.parentElement.closest("p,li,blockquote,td") || button.parentElement;
    if (!blocks.has(block)) {
      // the block's text as textOf reads it, in runs between its buttons, a citation still text a break as well: the statement before a
      // citation is the last stretch of text before it, where what only joins two citations ("," "and") is not one; bare: after it the
      // block holds only citations, spaces and colons
      const runs = [""], buttons = [], before = new Map(), bare = new Map();
      (function read(node) { for (const child of node.childNodes) if (child.nodeType === Node.TEXT_NODE) runs[runs.length - 1] += child.data; else if (child.localName === "button") { buttons.push(child); runs.push(""); } else read(child); })(block);
      let last = "", empty = true;
      runs.forEach((run, i) => { if (i) before.set(buttons[i - 1], last); for (const part of run.replace(CITATION_MARK, "\0").split("\0").map(p => p.replace(/^[\s:;,.·–—-]+/, "").trim())) if (/[\p{L}\p{N}]/u.test(part.replace(/^(?:and|or)$/i, ""))) last = part; });
      for (let i = runs.length - 1; i; i--) bare.set(buttons[i - 1], empty &&= /^[\s:\0]*$/.test(runs[i].replace(CITATION_MARK, "\0")));
      blocks.set(block, { before, bare });
    }
    const before = blocks.get(block).before.get(button), quote = before.match(/[“"]([^”"]{8,})[”"]\s*$/)?.[1] || "";
    // a time that plays its video keeps its label and its click; a citation opens the part that holds the passage (heldPart)
    const label = button.getAttribute("aria-label") || `Inspect ${source.title}${page ? ", " + partName(source, page, true) : ""}`;
    button.setAttribute("aria-label", label);
    if (!button.classList.contains("timestamp")) button.addEventListener("click", () => inspectSource(source.ref, heldPart(button).part, quote, before));
    const row = block.closest("tr");
    if (row && !rows.has(row)) rows.set(row, [...row.cells].map(cell => { const all = document.createRange(); all.selectNodeContents(cell); return textOf(all).replaceAll("\0", " "); }).join(" ").replace(/\s+/g, " ").trim());
    const statement = row ? rows.get(row) : before;
    // a line that ends with its citations, not a sentence, and leads into the card, table, diagram or list after it ("Key figures
    // from the report [S1]:") cites all of that, not its own words
    const caption = block.localName === "p" && !block.closest(".visual") && blocks.get(block).bare.get(button)
      && !/[.!?]\s*$/.test(before) && !!block.nextElementSibling?.matches(".visual, .table-block, .code-block, pre, ul, ol");
    if (!groups.has(statement)) groups.set(statement, { statement, cites: [] });
    groups.get(statement).cites.push({ source, page });
    button.kwCite = { source, page, quote, statement, caption, label, group: groups.get(statement) }; // checked against its source once the answer is final (checkCitations)
  }
}
// streamed frames only add blocks; a final render revisits everything because attachments gain their [S#] after streaming
onRendered((el, { final, fresh }) => {
  (final ? [el] : fresh).forEach(renderCitations);
  if (final) checkCitations(el);
});

// Shows `ref` in Sources: at the page, slide or chapter numbered `page`, for cells ("Sheet!B4:D9") at their sheet, searched for the
// first cell's text, or at a moment of a transcript ({ time, start, end })
function inspectSource(ref, page = 0, quote = "", statement = "") {
  const source = workspace.sources.find(s => s.ref === ref);
  if (!source) return;
  partView = typeof page === "string" || page?.time ? { source, page } : null;
  source.pageView = partView ? 0 : page; $("sourceSelect").value = source.id;
  citedStatement = statement; $("sourceSearch").value = quote || (typeof page === "string" && cellsOf(source, page)?.cells[0]?.[1]) || statement;
  selectReader("sources"); renderSources(); $("sourceDetails").open = false;
  findEvidence(true);
}

function renderEvidence() {
  $("btnKeepHighlight").hidden = true;
  const source = workspace.sources.find(s => s.id === $("sourceSelect").value) || workspace.sources[0];
  // cited cells show their sheet's part of the text, looked through from their first row on: their text may also stand earlier, in
  // the statistics or another row; a cited moment shows what the transcript says then
  const view = source && partView?.source === source && !source.pageView ? partView.page : "", cells = typeof view === "string" ? view : "", sheet = cells && source.sheets?.find(s => s.name === cells.slice(0, cells.lastIndexOf("!")));
  const text = sheet ? source.text.slice(sheet.start, sheet.end) : view ? source.text.slice(view.start, view.end) : $("sourceText").textContent, query = $("sourceSearch").value;
  const row = sheet && cellsOf(source, cells)?.cells[0]?.[0].replace(/^[A-Z]+/, ""), from = row ? text.indexOf(`\n| ${row} | `) + 1 : 0;
  let match = from > 0 && findPassage(text.slice(from), query);
  if (match) match.at += from; else match = findPassage(text, query);
  $("sourceText").textContent = text;
  const preview = $("evidencePassage"); preview.textContent = "";
  $("evidencePreview").hidden = !source;
  const part = view || source?.pageView, named = part && partName(source, part, true);
  $("evidenceTitle").textContent = source ? `[${source.ref}] ${source.title}${named ? " · " + (cells || named[0].toUpperCase() + named.slice(1)) : ""}` : "";
  $("claimDetails").hidden = !citedStatement; $("citedClaim").textContent = citedStatement;
  $("btnOpenEvidence").hidden = !source?.url || (source.imported && source.url.startsWith("file:")); // a workspace file's local address is the sender's
  // a file a reader turned into text (a workbook, a deck, a document) opens as itself: no passage can be selected in it
  const file = !!source?.format && source.format !== "html";
  $("btnOpenEvidence").textContent = source?.pageView && !source.pageUnit ? "Open PDF page" : match && !file ? "Open on page" : "Open source page";
  evidenceMatch = source ? { source, page: part || 0, anchor: match && !file ? stripMarkdownMarks(text.slice(match.at, match.at + match.length)).trim().slice(0, 220) : "" } : null;
  if (!match) {
    $("passageKind").textContent = query ? "No matching passage" : "Source preview";
    $("evidenceMatchNote").textContent = previewImage(source) ? "View the supplied image above. This source includes visual evidence." : query ? "Try a shorter phrase or open the original source to check the statement in context." : "Select a citation or search for a phrase to see the surrounding passage here.";
    $("evidenceStatus").textContent = "";
    return;
  }
  const start = Math.max(0, match.at - 180, text.slice(0, match.at).trimEnd().lastIndexOf("\n") + 1);
  const after = text.slice(match.at + match.length).match(/^\s*[^\n]+/)?.[0] || "";
  const end = match.at + match.length + Math.min(240, after.length);
  const mark = document.createElement("mark"); mark.textContent = text.slice(match.at, match.at + match.length);
  preview.append((start ? "…" : "") + text.slice(start, match.at), mark, text.slice(match.at + match.length, end) + (end < text.length ? "…" : ""));
  $("passageKind").textContent = match.related ? "Related passage" : "Matched passage";
  $("evidenceMatchNote").textContent = match.related ? "Matched by shared wording. Check this passage against the cited statement." : "Highlighted in its surrounding source text.";
  $("evidenceStatus").textContent = "";
  if (!match.related) {
    const fullMark = document.createElement("mark"); fullMark.textContent = mark.textContent;
    $("sourceText").textContent = ""; $("sourceText").append(text.slice(0, match.at), fullMark, text.slice(match.at + match.length));
  }
}

function findEvidence(reveal = false) {
  renderEvidence();
  if (!reveal) return;
  const target = !evidenceMatch?.anchor && !$("imagePreview").hidden ? $("imagePreview") : $("evidencePreview");
  $("evidencePreview").focus({ preventScroll: true });
  target.scrollIntoView({ block: "start" });
}

function injHighlightPassage(pattern) {
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT), parts = [], chunks = [];
  let length = 0, previousBlock;
  for (let node; (node = walker.nextNode());) {
    if (node.nodeName === "BR") { chunks.push("\n"); length++; continue; }
    if (node.nodeType !== Node.TEXT_NODE) continue;
    const parent = node.parentElement;
    if (!parent || parent.closest("script,style,noscript,input,textarea") || !parent.getClientRects().length) continue;
    // words the page lays out apart stay apart, as in the Markdown: each CSS block starts a new line
    let block = parent;
    while (block !== document.body && /^(inline|contents)/.test(getComputedStyle(block).display)) block = block.parentElement;
    if (block !== previousBlock) { chunks.push("\n"); length++; previousBlock = block; }
    parts.push({ node, at: length }); chunks.push(node.textContent); length += node.textContent.length;
  }
  const match = new RegExp(pattern, "iu").exec(chunks.join(""));
  if (!match) return false;
  const start = parts.find(p => p.at <= match.index && p.at + p.node.length > match.index);
  const endAt = match.index + match[0].length, end = parts.find(p => p.at < endAt && p.at + p.node.length >= endAt);
  if (!start || !end) return false;
  const range = document.createRange(); range.setStart(start.node, match.index - start.at); range.setEnd(end.node, endAt - end.at);
  const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  start.node.parentElement.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  for (let parent = start.node.parentElement; parent; parent = parent.parentElement) {
    if (parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY)) {
      const rect = range.getClientRects()[0], box = parent.getBoundingClientRect();
      parent.scrollTop += rect.top - box.top - parent.clientHeight / 2;
    }
  }
  window.scrollBy({ top: range.getClientRects()[0].top - innerHeight / 2, behavior: "instant" });
  return true;
}

async function openEvidencePage() {
  const evidence = evidenceMatch;
  if (!evidence?.source.url || (evidence.source.imported && evidence.source.url.startsWith("file:"))) return;
  $("btnOpenEvidence").disabled = true;
  $("evidenceStatus").textContent = "Opening source…";
  try {
    const url = new URL(getPdfUrl(evidence.source.url) || evidence.source.url), base = url.href.split("#")[0];
    const pdf = evidence.source.kind === "pdf" || !!getPdfUrl(url.href);
    if (pdf && evidence.page) {
      const reader = new URL(chrome.runtime.getURL("src/sources/pdf-reader.html"));
      reader.search = new URLSearchParams({ url: base, page: evidence.page, title: evidence.source.title || "PDF" });
      const tab = await chrome.tabs.create({ url: reader.href });
      await chrome.windows.update(tab.windowId, { focused: true });
      $("evidenceStatus").textContent = "PDF reader opened.";
      return;
    }
    let tab = (await chrome.tabs.query({})).find(t => t.url?.split("#")[0] === base);
    if (tab) tab = await chrome.tabs.update(tab.id, { active: true });
    else tab = await chrome.tabs.create({ url: url.href });
    await chrome.windows.update(tab.windowId, { focused: true });
    if (evidence.anchor && !pdf) {
      for (let attempt = 0; attempt < 40; attempt++) {
        const current = await chrome.tabs.get(tab.id);
        if (current.status !== "loading") {
          if (current.url?.split("#")[0] !== base) throw new Error("The source page changed. The saved passage remains available here.");
          break;
        }
        if (attempt === 39) throw new Error("The page is still loading. Try Open on page again when it finishes.");
        await new Promise(resolve => setTimeout(resolve, 250));
      }
      const found = await run(tab.id, injHighlightPassage, [quotePattern(evidence.anchor)]);
      $("evidenceStatus").textContent = found ? "Passage selected on the original page." : "The page opened, but its current text does not contain this saved passage.";
      $("btnKeepHighlight").hidden = !found; keepHighlightTab = tab.id;
    } else $("evidenceStatus").textContent = "Opened the original source.";
  } catch (e) { $("evidenceStatus").textContent = "Could not show the passage on the page: " + e.message; }
  finally { $("btnOpenEvidence").disabled = false; }
}

function updateContextInfo() {
  const sources = workspace.sources.filter(s => s.included !== false), all = [...sources, ...attachments];
  const images = sourceImages(all).length;
  $("contextInfo").textContent = (all.length ? `Using ${all.length} source${all.length === 1 ? "" : "s"}${images ? " · " + images + " image" + (images === 1 ? "" : "s") : ""}` : workspace.sources.length ? "No sources included" : "Using the current page") + (workspace.localOnly ? " · local only" : "");
  $("contextInfo").title = all.map(s => (s.title || s.name) + (s.image?.capturedAt ? " · captured " + new Date(s.image.capturedAt).toLocaleString() : "")).join("\n");
  renderUsage();
}

async function openExpandedWorkspace(destination = "window") {
  if (aborter) { showError("Stop the current request before moving the workspace."); return; }
  const owner = workspace;
  try {
    workspace.id ||= crypto.randomUUID(); workspace.pageTabId ||= (await currentTab())?.id;
    await saveConversation();
    const data = await portableValue(workspaceSnapshot());
    if (workspace !== owner) return;
    const token = crypto.randomUUID(); pendingHandoff = { token, data };
    const url = chrome.runtime.getURL("src/panel/panel.html") + "?expanded=1&handoff=" + token;
    if (destination === "tab") await chrome.tabs.create({ url });
    else await chrome.windows.create({ url, type: "popup", width: 1200, height: 850 });
  } catch (e) { pendingHandoff = null; showError("Could not open workspace: " + e.message); }
}

function newWorkspace(clearLast = true) {
  clearTimeout(draftTimer);
  followUpAborter?.abort();
  workspace = { id: crypto.randomUUID(), sources: [], multi: true, localOnly: workspace.localOnly, pageTabId: EXPANDED ? workspace.pageTabId || conversationSource?.tabId : undefined };
  conversationSource = null; conversationTurns = []; chatMessages = []; copyLog = []; attachments = [];
  citedStatement = ""; partView = null; $("sourceSearch").value = ""; citeChecks.clear(); sourceTerms.clear(); cellReads.clear();
  $("thread").textContent = ""; $("chatInput").value = ""; $("workspaceName").value = $("workspaceInstructions").value = ""; $("contentNotice").hidden = true;
  if (clearLast) chrome.storage.local.set({ lastWorkspaceId: "" });
  renderAttachments(); renderWorkspace(); hideError(); selectReader("sources");
  resizeComposer();
}
