// How a long source is cut into parts and what reading all of it in parts is offered as (parts.js partSplit and partsOffer), and the
// Read line of a summary made in parts; the runs themselves are in parts.test.cjs. Every expected value is worked out here from the
// test's own source: where its pages, headings, paragraphs and sentences start (the layout pdfParse gives a PDF: each page's text, a blank
// line between) and how many parts of a given size they make. Nothing expected is read from the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const plain = value => JSON.parse(JSON.stringify(value));

// pages laid out as pdfParse lays out a PDF's: each one's text, a blank line between, start where it begins in text
function paged(texts, fields) {
  let at = 0;
  const pages = texts.map((text, i) => { const page = { number: i + 1, start: at, text }; at += text.length + 2; return page; });
  return { ref: "S1", title: "Doc", text: texts.join("\n\n"), pages, ...fields };
}
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const spans = (h, source, size) => plain(h.run(`partSplit(${JSON.stringify(source)}, ${size})`));

// The harbour survey: 8 pages of 580 characters. With a character limit of 2,000 one summary request carries 2,000 of them and a part
// 1,800: a page and its blank line take 582, three pages 1,746 and four 2,328, so the parts are pages 1-3, 4-6 and 7-8, and reading it
// all takes 3 + 1 requests.
const FACT = "The tide at Kelder rises 4.6 metres twice a day.";
const SURVEY = Array.from({ length: 8 }, (_, i) => i === 6 ? FACT + " " + exactly(580 - FACT.length - 1, "Page 7 of the harbour survey") : exactly(580, `Page ${i + 1} of the harbour survey`));
const survey = (fields = {}) => paged(SURVEY, { id: "survey", title: "Harbour survey", url: "https://example.test/survey.pdf", kind: "pdf", status: "ready", pagesRead: 8, totalPages: 8,
  summary: "A cut summary [S1 p2].", usedChars: 2000, ...fields });

async function setup({ stored = {}, concurrency = 3, maxChars = 2000, source = survey() } = {}) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off", ...stored } });
  await h.run("init()");
  await h.run(`saveCfg({ maxChars: ${maxChars}, concurrency: ${concurrency} })`);
  h.ctx.src = source;
  h.run("workspace = { id: 'ws', sources: [src] }; conversationSource = src; conversationTurns = []; chatMessages = []; copyLog = []");
  return h;
}
test("parts end at pages, packed in order as many to a part as fit", async () => {
  const h = await setup();
  // five pages of 500: starts 0, 502, 1004, 1506, 2008, end 2508. Parts of 1,100: two pages (1,004) fit, three (1,506) do not
  const five = paged(Array.from({ length: 5 }, (_, i) => exactly(500, "Page " + (i + 1))));
  assert.deepEqual(spans(h, five, 1100), [[0, 1004], [1004, 2008], [2008, 2508]]);
  // a page with no text is no boundary
  const blank = paged(["a".repeat(500), "", "b".repeat(500)]);
  assert.deepEqual(spans(h, blank, 600), [[0, 504], [504, 1004]]);
});

test("without pages, parts end at Markdown headings of levels 1 to 3, else at blank lines", async () => {
  const h = await setup();
  const intro = "# Annual report\n\n" + exactly(300, "Intro") + "\n\n", ops = "## Operations\n\n" + exactly(400, "Ops") + "\n\n#### Detail\n\n" + exactly(200, "Detail") + "\n\n", money = "### Money\n\n" + exactly(500, "Money");
  const text = intro + ops + money, a = text.indexOf("## Operations"), b = text.indexOf("### Money");
  // the units are [0, a), [a, b) and [b, end): the level-4 heading inside the second is no boundary. A part the size of the first two
  // holds them both; one the size of the second holds one unit each
  assert.equal(a, intro.length); assert.equal(b - a, ops.length);
  assert.deepEqual(spans(h, { text }, intro.length + ops.length), [[0, b], [b, text.length]]);
  assert.deepEqual(spans(h, { text }, ops.length), [[0, a], [a, b], [b, text.length]]);
  // paragraphs: cut where the next one starts, after the blank line (one with spaces in it counts)
  const p = [exactly(300, "One"), exactly(300, "Two"), exactly(300, "Three")], prose = p[0] + "\n\n" + p[1] + "\n \t\n" + p[2];
  assert.deepEqual(spans(h, { text: prose }, 700), [[0, 606], [606, prose.length]]);
});

test("a stretch longer than a part is cut at blank lines, then at sentence ends, then at the part's size; parts still fill up", async () => {
  const h = await setup();
  // page 2 (three paragraphs of 400) is longer than a part of 1,000: its paragraphs start at 302 + 402 = 704 and 1,106. Page 1 (302 with
  // its blank line) and the first paragraph fill part 1 to 704; the other two (804) part 2; page 3 part 3
  const pages = paged([exactly(300, "First page"), [exactly(400, "Alpha"), exactly(400, "Beta"), exactly(400, "Gamma")].join("\n\n"), exactly(300, "Third page")]);
  assert.deepEqual(spans(h, pages, 1000), [[0, 704], [704, 1508], [1508, 1808]]);
  // one paragraph of ten sentences of 100 characters (99 and a space): parts of 450 end after the 4th and 8th sentence
  const sentence = i => exactly(99, "Sentence " + i) + " ", para = Array.from({ length: 10 }, (_, i) => sentence(i)).join("").trimEnd();
  assert.deepEqual(spans(h, { text: para }, 450), [[0, 400], [400, 800], [800, 999]]);
  // no boundary at all: cut at the size
  assert.deepEqual(spans(h, { text: "x".repeat(2500) }, 1000), [[0, 1000], [1000, 2000], [2000, 2500]]);
});

test("a stretch without blank lines is cut at its line ends before its sentence ends, and a file's Windows line breaks count as line breaks", async () => {
  const h = await setup();
  // a table of 40 rows of 49 characters and a line break, 1,999 in all: a part of 1,020 holds 20 rows (1,000), not 21 (1,050)
  const rows = Array.from({ length: 40 }, (_, i) => `| ${10 + i} | ${"x".repeat(40)} |`);
  assert.deepEqual(spans(h, { text: rows.join("\n") }, 1020), [[0, 1000], [1000, 1999]]);
  // a full stop and a space inside a row are no place to cut it: 40 rows of 50 and a line break, 20 to a part of 1,030
  const stops = Array.from({ length: 40 }, (_, i) => `| ${10 + i} | Harbour board. Northern district ${"x".repeat(8)} |`);
  assert.deepEqual(spans(h, { text: stops.join("\n") }, 1030), [[0, 1020], [1020, 2039]]);
  // four blocks of six lines of 28 characters, saved with CR LF: a block is 6 x 28 + 5 x 2 = 178 and starts 182 after the one before.
  // A part of 400 holds two blocks (364) and ends at the blank line, not after the first line of the third (394)
  const blocks = Array.from({ length: 4 }, (_, k) => Array.from({ length: 6 }, (_, j) => `entry ${k}-${j} amount ${1000 + k * 7 + j} crowns`).join("\r\n"));
  assert.deepEqual(spans(h, { text: blocks.join("\r\n\r\n") }, 400), [[0, 364], [364, 724]]);
  // prose with a line break after every 40 characters, as a PDF page reads, every third line ending its sentence: twelve lines are
  // 491 characters and a sentence ends at 123, 246 and 369. A part of 220 ends with a sentence at 123, not after the fifth line at 205
  const wrapped = Array.from({ length: 12 }, (_, i) => "word ".repeat(8).slice(0, 39) + (i % 3 === 2 ? "." : "s")).join("\n");
  assert.deepEqual(spans(h, { text: wrapped }, 220), [[0, 123], [123, 246], [246, 369], [369, 491]]);
  // one block longer than a part: its lines, 13 of 28 characters and their CR LF to a part of 400
  const long = Array.from({ length: 30 }, (_, j) => `entry 0-${j % 10} amount ${1000 + j} crowns`).join("\r\n");
  assert.deepEqual(spans(h, { text: long }, 400), [[0, 390], [390, 780], [780, 898]]);
});

test("text with no place to cut fills the part it starts in, and is never cut inside a character", async () => {
  const h = await setup();
  // a heading, then 2,500 characters without a break: three parts of 1,000, not a part for the heading alone
  assert.deepEqual(spans(h, { text: "## T\n\n" + "x".repeat(2500) }, 1000), [[0, 1000], [1000, 2000], [2000, 2506]]);
  // a letter and 1,500 emoji of two code units each: character 1,000 is the second half of one, so the first part ends at 999;
  // 1,999 and 2,999 are first halves, where a part may start
  assert.deepEqual(spans(h, { text: "a" + "😀".repeat(1500) }, 1000), [[0, 999], [999, 1999], [1999, 2999], [2999, 3001]]);
});

test("twelve parts are offered with what they cost; thirteen are refused with the number of requests they would take", async () => {
  // a part is 1,800 characters: pages of 1,798 with their blank line fill one each
  const pages = n => paged(Array.from({ length: n }, (_, i) => exactly(1798, "Page " + (i + 1))), { kind: "pdf", pagesRead: n, totalPages: n, usedChars: 2000 });
  const h = await setup();
  h.ctx.twelve = pages(12); h.ctx.thirteen = pages(13);
  assert.deepEqual(plain(h.run("partsOffer(twelve)")), { parts: 12, requests: 13, label: "Summarize all of it (13 more requests)" });
  assert.deepEqual(plain(h.run("partsOffer(thirteen)")), { why: "This source is too long to read in parts: it would take 14 requests." });
});

test("the Read line of a summary in parts, for pages, slides, chapters, sheets and characters; an answer's line ignores it", async () => {
  const h = await setup();
  const line = s => h.run(`readLine(${JSON.stringify(s)})`);
  const deck = paged(Array.from({ length: 24 }, (_, i) => `Slide ${i + 1}`), { pageUnit: "s", totalPages: 24, pagesRead: 24, partsRead: 3, modified: "2026-10-07" });
  deck.pages.forEach(p => { p.hidden = [8, 20].includes(p.number); p.notes = p.number > 2; });
  assert.equal(line(deck), "Read: all 24 slides (2 hidden) and their speaker notes, in 3 parts · dated 2026-10-07");
  assert.equal(line(paged(Array.from({ length: 12 }, (_, i) => `Chapter ${i + 1}`), { pageUnit: "ch", totalPages: 12, partsRead: 2 })), "Read: all 12 chapters, in 2 parts");
  assert.equal(line({ text: "x".repeat(1200000), partsRead: 5, usedChars: 1200000 }), "Read: all 1,200,000 characters, in 5 parts");
  const text = "## Sheet “Summary”\nA\n\n## Sheet “Transactions”\nB\n\n## Sheet “Lookups”\nC", at = name => text.indexOf(`## Sheet “${name}”`);
  const sheets = [{ name: "Summary", hidden: false, rows: 8, sentRows: 8, start: 0, end: at("Transactions") }, { name: "Transactions", hidden: false, rows: 200000, sentRows: 35, start: at("Transactions"), end: at("Lookups") },
    { name: "Lookups", hidden: false, rows: 2, sentRows: 2, start: at("Lookups"), end: text.length }];
  assert.equal(line({ text, sheets, partsRead: 2 }), "Read: 3 sheets, in 2 parts; “Transactions”: 35 of 200,000 rows sent, statistics over all rows");
  // a question that sent 1,000 characters of the source says so, whatever its summary read
  h.ctx.src.partsRead = 3; h.ctx.src.partsNotes = "Notes";
  assert.equal(h.run("readLine({ ...src, usedChars: 1000, partsRead: 0 })"), "Read: pages 1–2 of 8; page 2 in part");
});

test("a source whose whole text is not held is not offered the button: the line says what to do instead", async () => {
  const h = await setup();
  // a page its reader cut at 2,000 of 9,000 characters: 9,000 make 5 parts of 1,800, so it is not too long, only not held
  h.ctx.page = { ref: "S1", title: "Long page", kind: "article", text: "w".repeat(2000), totalChars: 9000, usedChars: 2000 };
  const raise = "Only the first 2,000 of its 9,000 characters were kept when it was read. To read all of it in parts, set Content character limit (Settings → Advanced) to 9,000 or more and ";
  assert.deepEqual(plain(h.run("partsOffer(page)")), { why: raise + "summarize it again." });
  h.run("workspace.multi = true");
  assert.deepEqual(plain(h.run("partsOffer(page)")), { why: raise + "remove it from the workspace and add it again." });
  // a file its reader stopped reading: no setting reads more of it
  assert.deepEqual(plain(h.run("partsOffer({ ...page, kind: 'document', format: 'docx' })")), { why: "Only the first 2,000 of its 9,000 characters were read from the file, the most a file is read to." });
  // a PDF read to page 4 of 8 (2,326 characters), its file not kept: 2,326 / 4 x 8 = 4,652 characters, 3 parts
  h.ctx.pdf = { ...survey(), text: SURVEY.join("\n\n").slice(0, 2000), pages: survey().pages.slice(0, 4), pagesRead: 4, totalChars: 2326 };
  assert.deepEqual(plain(h.run("partsOffer(pdf)")), { why: "The rest of this PDF cannot be read: its file is not kept here. To read all of it in parts, remove the PDF from the workspace and add it again." });
  h.run("workspace.multi = false");
  assert.deepEqual(plain(h.run("partsOffer(pdf)")), { why: "The rest of this PDF cannot be read: its file is not kept here. To read all of it in parts, open the PDF and summarize it again." });
  // with its file the count is worked out from the pages read, and says so
  assert.deepEqual(plain(h.run("partsOffer({ ...pdf, pdfBlob: new Blob(['%PDF']) })")), { parts: 3, requests: 4, label: "Summarize all of it (about 4 more requests)" });
  // a PDF whose pages read so far hold no text, cut by its page limit: what the rest holds is not known, so at least one request
  assert.deepEqual(plain(h.run("partsOffer({ ...pdf, text: '', pages: [], totalChars: 0, pagesRead: 2, pdfBlob: new Blob(['%PDF']) })")), { parts: 1, requests: 1, label: "Summarize all of it (about 1 more request)" });
  // too long, held or not
  h.ctx.huge = { ref: "S1", title: "Huge page", kind: "article", text: "w".repeat(2000), totalChars: 1200000, usedChars: 2000 };
  assert.deepEqual(plain(h.run("partsOffer(huge)")), { why: "This source is too long to read in parts: it would take about 668 requests." });
});
