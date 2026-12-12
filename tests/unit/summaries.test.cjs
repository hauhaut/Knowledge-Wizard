// Summaries fitted to the kind of source, and the line that says what was read. The labels and sentences are written out here in full,
// not taken from the code; every expected "Read:" line is worked out from the test's own source (pages read of the total, rows sent of
// the total).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const plain = value => JSON.parse(JSON.stringify(value));
const FOCUS = {
  spreadsheet: ["spreadsheet", "Say what the workbook is for and what each sheet holds, then the totals, extremes and trends its figures show. Copy figures exactly as the cells show them and cite cells as [S1 Sheet!B4]; take whole-column figures from the column statistics."],
  slides: ["slide deck", "Follow the deck's order, give each slide's point once, and add what the speaker notes say that the slides do not. Cite slides as [S1 s3]."],
  document: ["document", "Follow the document's sections, and say what its comments and tracked changes ask for or change, if it has any."],
  book: ["book", "Give the book's argument or story chapter by chapter, citing chapters as [S1 ch3]."],
  thread: ["thread", "Give the opening post's question or claim, the main positions in the replies with the support each has (points where shown), and what the thread settles, if anything."],
  paper: ["paper", "Give the question, the method, the main results with their numbers, and the limitations the authors state."],
  code: ["code file", "Say what the code does, its main parts, inputs and outputs, and anything that looks unfinished or risky."],
  capture: ["page capture", "Name each panel, chart or table, its values with units and the time shown, and say which values are unreadable."],
};
const TIMESTAMPS = "Anchor each key point with its [m:ss] timestamp from the transcript.";
// one source of each type, as its reader leaves it
const TYPED = {
  spreadsheet: { kind: "spreadsheet", format: "xlsx", url: "https://files.example/budget.xlsx" },
  slides: { kind: "slides", format: "pptx", pageUnit: "s", url: "https://files.example/q3.pptx" },
  document: { kind: "document", format: "docx", url: "https://files.example/memo.docx" },
  book: { kind: "book", format: "epub", pageUnit: "ch", url: "https://files.example/novel.epub" },
  thread: { kind: "article", site: "Hacker News", url: "https://news.example/item?id=48120355" },
  paper: { kind: "article", site: "arXiv", url: "https://papers.example/abs/2612.04417" },
  code: { kind: "article", site: "GitHub", url: "https://code.example/harbor-tools/fieldsync/blob/main/src/sync/upload.js" },
  capture: { kind: "capture", url: "https://grid-ops.example/d/overview" },
};

const source = fields => ({ ref: "S1", title: "Doc", text: "Water rises twice a day.", ...fields });
const request = (h, s, budget = 1e6) => plain(h.run(`buildRequest(${JSON.stringify(s)}, ${budget})`));
// the instruction a summary request ends with, after the source
const instruction = (h, s, budget) => { const content = request(h, s, budget).messages[1].content; return content.slice(content.lastIndexOf("\n\nSummarize the supplied ") + 2); };
const shapeOf = h => /^Summarize the supplied article\. Produce (.+)\.$/s.exec(instruction(h, source({ kind: "article", url: "https://example.test/a" })))[1];
const readLine = (h, s) => h.run(`readLine(${JSON.stringify(s)})`);

// pages laid out as pdfParse lays out a PDF's: each one's text, a blank line between, start where it begins in text
function paged(texts, fields) {
  let at = 0;
  const pages = texts.map((text, i) => { const page = { number: i + 1, start: at, text }; at += text.length + 2; return page; });
  return { ref: "S1", title: "Doc", text: texts.join("\n\n"), pages, ...fields };
}
const numbered = (n, word) => Array.from({ length: n }, (_, i) => `${word} ${i + 1}: what this part says, in a sentence or two.`);

test("each type of source is summarized with its own label and its focus sentence after the shape", async () => {
  const h = panel();
  await h.run("init()");
  const shape = shapeOf(h);
  for (const [type, fields] of Object.entries(TYPED)) {
    const [label, sentence] = FOCUS[type];
    assert.equal(instruction(h, source(fields)), `Summarize the supplied ${label}. Produce ${shape}. ${sentence}`, type);
  }
  // video and audio keep the line they had
  assert.equal(instruction(h, source({ kind: "video", lang: "en", url: "https://talks.example/keynote" })), `Summarize the supplied video. Produce ${shape}. ${TIMESTAMPS}`);
  assert.equal(instruction(h, source({ kind: "audio" })), `Summarize the supplied audio. Produce ${shape}. ${TIMESTAMPS}`);
  // the citation forms name the source the summary is of
  assert.ok(instruction(h, source({ ...TYPED.slides, ref: "S3" })).endsWith("Cite slides as [S3 s3]."));
});

test("the type comes from the source's kind, site and address, never from its text", async () => {
  const h = panel();
  await h.run("init()");
  const label = fields => /^Summarize the supplied (.+?)\. Produce /.exec(instruction(h, source(fields)))[1];
  const cases = [
    [{ kind: "article", site: "Reddit", url: "https://forum.example/t/1" }, "thread"],
    [{ kind: "article", url: "https://www.reddit.com/r/boating/comments/abc123/ferry_times/" }, "thread"],
    [{ kind: "article", url: "https://news.ycombinator.com/item?id=48120355" }, "thread"],
    [{ kind: "article", site: "GitHub", url: "https://github.com/o/r/issues/12" }, "thread"],
    [{ kind: "article", url: "https://github.com/o/r/pull/7" }, "thread"],
    [{ kind: "article", site: "GitHub", url: "https://code.example/o/r/issues/12" }, "thread"],
    [{ kind: "article", url: "https://arxiv.org/abs/2401.04088" }, "paper"],
    [{ kind: "pdf", url: "https://arxiv.org/pdf/2401.04088" }, "paper"],
    [{ kind: "article", url: "https://arxiv.org/html/2401.99999v1" }, "paper"],
    [{ kind: "article", site: "arXiv", url: "https://papers.example/abs/1" }, "paper"],
    [{ kind: "article", url: "https://github.com/o/r/blob/main/src/a.js", site: "GitHub" }, "code file"],
    [{ kind: "article", site: "GitHub", url: "https://code.example/o/r/blob/main/a.js" }, "code file"],
    [{ kind: "region", url: "https://grid-ops.example/d/overview" }, "page capture"],
    // a repository, a listing, a /blob/ path no reader called GitHub's, and a page that only reads like a thread are none of these
    [{ kind: "article", site: "GitHub", url: "https://github.com/o/r" }, "article"],
    [{ kind: "article", url: "https://github.com/o/r/tree/main" }, "article"],
    [{ kind: "article", url: "https://arxiv.org/list/cs.CL/recent" }, "article"],
    [{ kind: "article", url: "https://example.test/o/r/blob/main/a.js" }, "article"],
    [{ kind: "article", url: "https://example.test/post", text: "Ask HN: is it worth it? 120 points. Replies: the main positions were… Abstract. Method. Results." }, "article"],
    [{ kind: "pdf", url: "https://example.test/report.pdf" }, "pdf"],
    [{ kind: "file" }, "file"],
  ];
  for (const [fields, want] of cases) assert.equal(label(fields), want, JSON.stringify(fields));
});

test("each type's sentence goes with its entry: without it, that type is summarized as it was before", async () => {
  const h = panel();
  await h.run("init()");
  const shape = shapeOf(h);
  h.run("for (const type of Object.keys(SUMMARY_FOCUS)) if (type !== 'video' && type !== 'audio') delete SUMMARY_FOCUS[type]");
  for (const fields of Object.values(TYPED)) assert.equal(instruction(h, source(fields)), `Summarize the supplied ${fields.kind}. Produce ${shape}.`, fields.kind);
});

test("only a source that was cut asks the model to end by saying what the summary does not cover", async () => {
  const h = panel();
  await h.run("init()");
  const shape = shapeOf(h), cut = note => ` Only part of the source was supplied (${note}): end with one sentence saying what the summary does not cover.`;
  const long = source({ kind: "article", url: "https://example.test/a", text: "w".repeat(10000) });
  assert.equal(instruction(h, long, 4000), `Summarize the supplied article. Produce ${shape}.${cut("using 4,000 of 10,000 extracted characters")}`);
  assert.equal(instruction(h, long, 10000), `Summarize the supplied article. Produce ${shape}.`, "a source that fits adds nothing");
  const pdf = paged(numbered(3, "Page"), { kind: "pdf", url: "https://example.test/r.pdf", pagesRead: 3, totalPages: 5 });
  assert.equal(instruction(h, pdf), `Summarize the supplied pdf. Produce ${shape}.${cut("read 3 of 5 PDF pages")}`);
  // after the type's own sentence
  const deck = paged(numbered(4, "Slide"), { ...TYPED.slides });
  assert.equal(instruction(h, deck, 30), `Summarize the supplied slide deck. Produce ${shape}. ${FOCUS.slides[1]}${cut(`using 30 of ${deck.text.length} extracted characters`)}`);
});

test("the Read line says which pages of a PDF were read, of how many, and the date", async () => {
  const h = panel();
  await h.run("init()");
  // read in part, up to a page's end: the first 180 of 412 pages
  const part = paged(numbered(180, "Page"), { kind: "pdf", pagesRead: 180, totalPages: 412, modified: "2024-03-01" });
  assert.equal(readLine(h, part), "Read: pages 1–180 of 412 · dated 2024-03-01");
  // the character limit stopped the reader inside page 180: its text is longer than what was kept
  assert.equal(readLine(h, { ...part, totalChars: part.text.length + 500, modified: undefined }), "Read: pages 1–180 of 412; page 180 in part");
  // read whole
  const whole = paged(numbered(12, "Page"), { kind: "pdf", pagesRead: 12, totalPages: 12 });
  assert.equal(readLine(h, whole), "Read: all 12 pages");
  assert.equal(readLine(h, paged(["Only page."], { kind: "pdf", pagesRead: 1, totalPages: 1 })), "Read: its one page");
  // read whole, then cut by the request: inside page 5, at its last character, in the blank line after it, at page 6's first
  const five = whole.pages[4], six = whole.pages[5];
  assert.equal(readLine(h, { ...whole, usedChars: five.start + 3 }), "Read: pages 1–5 of 12; page 5 in part");
  assert.equal(readLine(h, { ...whole, usedChars: five.start + five.text.length }), "Read: pages 1–5 of 12");
  assert.equal(readLine(h, { ...whole, usedChars: five.start + five.text.length + 1 }), "Read: pages 1–5 of 12");
  assert.equal(readLine(h, { ...whole, usedChars: six.start }), "Read: pages 1–5 of 12");
  assert.equal(readLine(h, { ...whole, usedChars: 3 }), "Read: page 1 of 12; page 1 in part");
  // pages sent as pictures: a scanned PDF has no text, and a page with text can go as a picture as well
  const scan = { kind: "pdf", text: "", pagesRead: 9, totalPages: 9, pages: Array.from({ length: 9 }, (_, i) => ({ number: i + 1, start: 0, text: "" })), pageImages: [{ number: 3, image: {} }, { number: 7, image: {} }] };
  assert.equal(readLine(h, scan), "Read: pages 3, 7 as images");
  assert.equal(readLine(h, { ...whole, pageImages: [{ number: 3, image: {} }] }), "Read: all 12 pages and page 3 as an image");
});

// A PDF whose first and last pages hold no text: "" at 0, "Page two is about the Sun." (26) at 2, "The Moon pulls the oceans twice a
// day." (38) at 30, "" at 70; 70 characters. The request (sourceBody) carries the pages with text that start before its budget: at 1
// or 2 characters none (page 2 starts at 2), at 3 page 2's first character, and from 68, where page 3 ends, on all the text there is,
// as at 70: what is left out of it is the blank line before the empty page 4.
test("the Read line names only what the request carried of a PDF whose first and last pages hold no text", async () => {
  const h = panel();
  await h.run("init()");
  const gaps = paged(["", "Page two is about the Sun.", "The Moon pulls the oceans twice a day.", ""], { kind: "pdf", pagesRead: 4, totalPages: 4 });
  const body = budget => h.run(`sourceBody(${JSON.stringify(gaps)}, ${budget})`);
  assert.deepEqual([gaps.text.length, body(1), body(2), body(3)], [70, "", "", "[S1 p2]\nP"]);
  assert.equal(body(68), body(70));
  assert.equal(readLine(h, { ...gaps, usedChars: 1 }), "Read: none of its 70 characters");
  assert.equal(readLine(h, { ...gaps, usedChars: 2 }), "Read: none of its 70 characters");
  assert.equal(readLine(h, { ...gaps, usedChars: 3 }), "Read: pages 1–2 of 4; page 2 in part");
  assert.equal(readLine(h, { ...gaps, usedChars: 67 }), "Read: pages 1–3 of 4; page 3 in part");
  for (const used of [68, 69, 70]) assert.equal(readLine(h, { ...gaps, usedChars: used }), "Read: all 4 pages", String(used));
});

test("the Read line counts the characters of a page that was cut and of one that fits", async () => {
  const h = panel();
  await h.run("init()");
  const page = { ref: "S1", title: "Long page", kind: "article", url: "https://example.test/long" };
  // cut by what the window leaves: 262,144 tokens give (262,144 - 5,000 - 32,000 - 2,000) x 3.0 = 669,432 characters
  assert.equal(readLine(h, { ...page, text: "x".repeat(1200000), usedChars: 669432 }), "Read: characters 1–669,432 of 1,200,000");
  // cut by the reader at the 1,000,000-character limit
  assert.equal(readLine(h, { ...page, text: "x".repeat(1000000), totalChars: 1200000 }), "Read: characters 1–1,000,000 of 1,200,000");
  // fits: a source of today, with none of the new fields
  assert.equal(readLine(h, { ...page, text: "x".repeat(8214), usedChars: 8214 }), "Read: all 8,214 characters");
  assert.equal(readLine(h, { ...page, text: "x".repeat(8214) }), "Read: all 8,214 characters", "no request has carried it yet");
  assert.equal(readLine(h, { ...page, text: "x".repeat(8214), usedChars: 1e6, published: "2025-04-02" }), "Read: all 8,214 characters · dated 2025-04-02");
  // captures and pictures
  assert.equal(readLine(h, { ...page, kind: "capture", text: "x".repeat(3456), image: { width: 1, height: 1 } }), "Read: all 3,456 characters and the image");
  assert.equal(readLine(h, { ...page, kind: "capture", text: "x".repeat(3456), image: { width: 1, height: 1 }, tiles: [{}, {}, {}], tilesTotal: 7 }), "Read: all 3,456 characters and 3 screenshots");
  assert.equal(readLine(h, { ...page, kind: "image", text: "", image: { width: 1, height: 1 } }), "Read: the image");
  assert.equal(readLine(h, { ...page, text: "" }), "", "nothing read yet, nothing to say");
  // a question whose attached files took all the room sends none of a source's text
  assert.equal(readLine(h, { ...page, text: "x".repeat(500), usedChars: 0 }), "Read: none of its 500 characters");
});

test("an answer keeps which of its sources and attached files it read in part, and how much of each", async () => {
  const tick = () => new Promise(setImmediate), sse = content => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
  const h = panel();
  await h.run("init()");
  // S1 was cut by its reader at 5,000 of 9,000 characters; S2 fits
  h.ctx.sources = [{ id: "a", ref: "S1", title: "Cut page", url: "https://example.test/a", status: "loaded", kind: "article", text: "x".repeat(5000), totalChars: 9000 },
    { id: "b", ref: "S2", title: "Short page", url: "https://example.test/b", status: "loaded", kind: "article", text: "Water rises." }];
  h.run("workspace = { id: 'w', multi: true, sources }; conversationTurns = []; chatMessages = []");
  const ask = async (question, n) => {
    h.node("chatInput").value = question;
    const asked = h.run("sendFollowUp()");
    while (h.calls.length < n) await tick();
    h.calls.at(-1).resolve(sse("Because."));
    await asked;
  };
  await ask("Why?", 1);
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 5000]] });
  // an attached file over the 3,000-character limit goes as its first 3,000 characters, and becomes S3
  h.run("cfg.maxChars = 3000; attachments = [{ name: 'notes.txt', kind: 'file', text: 'y'.repeat(7000) }]");
  await ask("And?", 2);
  assert.deepEqual(plain(h.run("conversationTurns[1].read")), { S1: [[0, 5000]], S3: [[0, 3000]] });
  assert.equal(h.run("readLine({ ...workspace.sources.find(s => s.ref === 'S3'), usedChars: conversationTurns[1].read.S3[0][1] })"), "Read: characters 1–3,000 of 7,000");
  // nothing cut: the turn keeps nothing
  h.run("cfg.maxChars = 1000000; workspace.sources = workspace.sources.filter(s => s.ref !== 'S1')");
  await ask("Then?", 3);
  assert.equal(h.run("'read' in conversationTurns[2]"), false);
});

test("the Read line of a slide deck counts its hidden slides and says when their speaker notes were read", async () => {
  const h = panel();
  await h.run("init()");
  // 24 slides; 8 and 20 are hidden; the first two have no speaker notes
  const deck = paged(numbered(24, "## Slide"), { kind: "slides", format: "pptx", pageUnit: "s", totalPages: 24 });
  deck.pages.forEach(p => { if ([8, 20].includes(p.number)) p.hidden = true; if (p.number > 2) p.notes = true; });
  assert.equal(readLine(h, deck), "Read: all 24 slides (2 hidden) and their speaker notes");
  // cut inside slide 12: slides 1 to 12, of which slide 8 is hidden
  assert.equal(readLine(h, { ...deck, usedChars: deck.pages[11].start + 5 }), "Read: slides 1–12 of 24 (1 hidden) and their speaker notes; slide 12 in part");
  // cut after slide 2: no hidden slide and no notes among those read
  assert.equal(readLine(h, { ...deck, usedChars: deck.pages[2].start }), "Read: slides 1–2 of 24");
  const bare = paged(numbered(24, "## Slide"), { kind: "slides", pageUnit: "s", totalPages: 24 });
  assert.equal(readLine(h, bare), "Read: all 24 slides");
});

test("the Read line of a workbook says how many sheets were read, the hidden ones, and the rows of a sampled sheet", async () => {
  const h = panel();
  await h.run("init()");
  const sections = ["## Sheet “Summary” · A1:F9 · 8 rows · sent in full\n| Row | A | B |", "## Sheet “Transactions” · A1:D200001 · 200,000 rows · 35 sent\n| Row | A | B |\n" + "| 2 | x | y |\n".repeat(35),
    "## Sheet “Lookups” · hidden · A1:B3 · 2 rows · sent in full\n| Row | A | B |"];
  const text = "Workbook budget.xlsx · 3 sheets\n\n" + sections.join("\n\n");
  const at = name => text.indexOf(`## Sheet “${name}”`);
  const sheets = [{ name: "Summary", hidden: false, rows: 8, sentRows: 8, start: at("Summary"), end: at("Transactions") }, { name: "Transactions", hidden: false, rows: 200000, sentRows: 35, start: at("Transactions"), end: at("Lookups") },
    { name: "Lookups", hidden: false, rows: 2, sentRows: 2, start: at("Lookups"), end: text.length }];
  const book = { ref: "S1", title: "budget.xlsx", kind: "spreadsheet", format: "xlsx", text, sheets };
  assert.equal(readLine(h, book), "Read: 3 sheets; “Transactions”: 35 of 200,000 rows sent, statistics over all rows");
  const hidden = { ...book, sheets: sheets.map(s => s.name === "Lookups" ? { ...s, hidden: true } : s) };
  assert.equal(readLine(h, hidden), "Read: 3 sheets (1 hidden); “Transactions”: 35 of 200,000 rows sent, statistics over all rows");
  // the request stopped before the hidden sheet's section, then inside the sampled sheet's
  assert.equal(readLine(h, { ...hidden, usedChars: at("Lookups") }), "Read: 2 of 3 sheets; “Transactions”: 35 of 200,000 rows sent, statistics over all rows");
  assert.equal(readLine(h, { ...hidden, usedChars: at("Transactions") + 80 }), "Read: 2 of 3 sheets; “Transactions” in part");
  assert.equal(readLine(h, { ...hidden, modified: "2026-11-30" }), "Read: 3 sheets (1 hidden); “Transactions”: 35 of 200,000 rows sent, statistics over all rows · dated 2026-11-30");
});

test("the Read line of a book counts chapters", async () => {
  const h = panel();
  await h.run("init()");
  const book = paged(numbered(24, "# Chapter"), { kind: "book", format: "epub", pageUnit: "ch", totalPages: 24 });
  assert.equal(readLine(h, book), "Read: all 24 chapters");
  assert.equal(readLine(h, { ...book, usedChars: book.pages[11].start + 10 }), "Read: chapters 1–12 of 24; chapter 12 in part");
});

test("a source's header names its format, its date and how to cite its slides, cells or chapters", async () => {
  const h = panel();
  await h.run("init()");
  const head = s => { const content = plain(h.run(`sourceMessages([${JSON.stringify(s)}], [1e6])`))[1].content; return content.slice(0, content.indexOf("\n" + s.text.slice(0, 12))); };
  assert.equal(head({ ref: "S1", title: "budget.xlsx", kind: "spreadsheet", format: "xlsx", url: "", byline: "Ana Ruiz", modified: "2026-11-30", text: "Workbook budget.xlsx", sheets: [{ name: "Summary", rows: 1, sentRows: 1, start: 0, end: 20 }] }),
    "[S1] budget.xlsx\nType: spreadsheet (xlsx)\nURL: local file\nAuthor: Ana Ruiz\nModified: 2026-11-30\nCite cells as [S1 Sheet!B4] or [S1 Sheet!B4:D9].");
  assert.equal(head({ ref: "S2", title: "q3.pptx", kind: "slides", format: "pptx", pageUnit: "s", url: "https://files.example/q3.pptx", text: "Slide text" }),
    "[S2] q3.pptx\nType: slides (pptx)\nURL: https://files.example/q3.pptx\nCite slides as [S2 s3].");
  assert.equal(head({ ref: "S1", title: "Novel", kind: "book", format: "epub", pageUnit: "ch", text: "Chapter text" }),
    "[S1] Novel\nType: book (epub)\nURL: local file\nCite chapters as [S1 ch2].");
  // a source of today reads as it did
  assert.equal(head({ ref: "S1", title: "Tides", kind: "article", url: "https://example.test/tides", site: "Example", published: "2025-04-02", byline: "Ada", text: "The tide rises." }),
    "[S1] Tides\nType: article\nURL: https://example.test/tides\nAuthor: Ada\nSite: Example\nPublished: 2025-04-02");
});

// The deck the slide reader makes of orchard.pptx (tests/fixtures/office/make-slides.cjs: seven slides, the sixth hidden, speaker notes
// on four, modified 2026-12-02): all of it fits, so the line names every slide, the hidden one and the notes.
test("the Read line of a deck the slide reader read names its slides, the hidden one and the speaker notes", async () => {
  const { readFileSync } = require("node:fs"), { resolve } = require("node:path");
  const h = panel();
  Object.assign(h.ctx, { DecompressionStream, MessageChannel, performance, File });
  await h.run("loadCfg()");
  h.ctx.deck = new File([readFileSync(resolve(__dirname, "../fixtures/office/orchard.pptx"))], "orchard.pptx");
  assert.equal(await h.run(`readDocumentFile(deck, "orchard.pptx").then(readLine)`), "Read: all 7 slides (1 hidden) and their speaker notes · dated 2026-12-02");
});
