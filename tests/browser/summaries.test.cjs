// What a summary or an answer says it read, the Sources card's reader notes and the page picker of slides and chapters. The sources are
// built by hand with the fields every reader writes; each expected line is worked out from that source (slides, sheets and rows sent of
// their totals, characters sent of the total).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { openPanel } = require("./harness.cjs");

const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
const DECK = "Read: all 24 slides (2 hidden) and their speaker notes · dated 2026-10-07";
const WORKBOOK = "Read: 3 sheets (1 hidden); “Transactions”: 35 of 200,000 rows sent, statistics over all rows · dated 2026-11-30";
const BOOK = "Read: all 12 chapters";
const NOTES = "Workbook · 3 sheets (1 hidden) · “Transactions”: 35 of 200,000 rows sent, statistics over all · 7 formulas · 1 chart read as data";

// A deck of 24 slides (8 and 20 hidden, notes on all but the first two), a workbook of three sheets (one hidden, one sampled), a book of
// 12 chapters, and optionally a page its reader cut at 2,000 of 9,000 characters
function workspaceOf(withLongPage) {
  const paged = (texts, fields) => { let at = 0; return { text: texts.join("\n\n"), pages: texts.map((text, i) => { const p = { number: i + 1, start: at, text }; at += text.length + 2; return p; }), ...fields }; };
  const loaded = { status: "loaded", prepared: true };
  const deck = paged(Array.from({ length: 24 }, (_, i) => `## Slide ${i + 1}: Point ${i + 1}\n\nWhat slide ${i + 1} says.\n\nSpeaker notes: what to add on slide ${i + 1}.`),
    { id: "deck", ref: "S1", title: "q3-review.pptx", url: "https://files.example/q3-review.pptx", kind: "slides", format: "pptx", pageUnit: "s", totalPages: 24, modified: "2026-10-07", readNotes: ["24 slides (2 hidden)", "speaker notes on 22"], ...loaded });
  deck.pages.forEach(p => { p.hidden = [8, 20].includes(p.number); p.notes = p.number > 2; });
  const book = paged(Array.from({ length: 12 }, (_, i) => `# Chapter ${i + 1}\n\nWhat happens in chapter ${i + 1}.`), { id: "book", ref: "S2", title: "The Lighthouse", kind: "book", format: "epub", pageUnit: "ch", totalPages: 12, ...loaded });
  const text = "Workbook budget.xlsx · 3 sheets (“Lookups” hidden)\n\n## Sheet “Summary” · 8 rows · sent in full\n| Row | A: Department | B: Total |\n|---|---|---|\n| 3 | Schools | 19.2M |\n\n" +
    "## Sheet “Transactions” · 200,000 rows · 35 sent, statistics over all\n| Row | A: Date | B: Amount |\n|---|---|---|\n| 2 | 2026-01-01 | 10 |\n\n## Sheet “Lookups” · hidden · 2 rows\n| Row | A | B |\n|---|---|---|\n| 1 | TaxRate | 0.2 |";
  const at = name => text.indexOf(`## Sheet “${name}”`);
  const sheet = { id: "sheet", ref: "S3", title: "budget.xlsx", kind: "spreadsheet", format: "xlsx", modified: "2026-11-30", text, ...loaded,
    sheets: [{ name: "Summary", hidden: false, rows: 8, sentRows: 8, start: at("Summary"), end: at("Transactions") }, { name: "Transactions", hidden: false, rows: 200000, sentRows: 35, start: at("Transactions"), end: at("Lookups") },
      { name: "Lookups", hidden: true, rows: 2, sentRows: 2, start: at("Lookups"), end: text.length }],
    readNotes: ["Workbook", "3 sheets (1 hidden)", "“Transactions”: 35 of 200,000 rows sent, statistics over all", "7 formulas", "1 chart read as data"] };
  const long = { id: "long", ref: "S4", title: "Annual report", url: "https://example.test/report", kind: "article", text: "The report says this. ".repeat(100).slice(0, 2000), totalChars: 9000, ...loaded };
  workspace = { id: "w", multi: true, nextRef: withLongPage ? 4 : 3, sources: [deck, book, sheet, ...(withLongPage ? [long] : [])] };
  conversationTurns = [];
  renderWorkspace();
}
async function summarized(t, options, withLongPage = false) {
  const page = await openPanel(t, options);
  await page.evaluate(workspaceOf, withLongPage);
  await page.evaluate(() => runWorkspace());
  await idle(page);
  return page;
}
const ask = async (page, question) => { await page.fill("#chatInput", question); await page.keyboard.press("Enter"); await idle(page); };

test("a summary says what was read of its source, under the summary", async t => {
  const page = await openPanel(t);
  await page.locator("#btnGo").click();
  await idle(page);
  // the test tab's text is "Source 1 full text. " (20 characters) 100 times
  assert.equal(await page.locator("#sumBody .answer-read").textContent(), "Read: all 2,000 characters");
});

test("each summary of a deck, a book and a workbook says which slides, chapters, sheets and rows were read, and the date", async t => {
  const page = await summarized(t);
  assert.deepEqual(await Promise.all(["deck", "book", "sheet"].map(id => page.locator(`#summary-${id} .answer-read`).textContent())), [DECK, BOOK, WORKBOOK]);
  // each request asked for that type's summary
  const asked = await page.evaluate(() => testRequests.map(r => r.body.messages[1].content));
  const of = title => asked.find(content => content.startsWith(`[S`) && content.includes(`] ${title}\n`));
  assert.match(of("q3-review.pptx"), /\nType: slides \(pptx\)\n[\s\S]*\nModified: 2026-10-07\nCite slides as \[S1 s3\]\.\n/);
  assert.match(of("q3-review.pptx"), /Summarize the supplied slide deck\. Produce .+ Cite slides as \[S1 s3\]\.$/s);
  assert.match(of("budget.xlsx"), /Summarize the supplied spreadsheet\. Produce .+ cite cells as \[S3 Sheet!B4\]; take whole-column figures from the column statistics\.$/s);
  assert.match(of("The Lighthouse"), /Summarize the supplied book\. Produce .+ citing chapters as \[S2 ch3\]\.$/s);
});

test("an answer that read a source in part says so under it, and again after a reload; one that read everything does not", async t => {
  const page = await summarized(t, {}, true);
  await ask(page, "What does the report say?");
  // the report's reader kept 2,000 of its 9,000 characters; the other sources went whole
  assert.deepEqual(await page.locator(".chat-a .answer-read").allTextContents(), ["[S4] Read: characters 1–2,000 of 9,000"]);
  await page.reload();
  await page.waitForFunction(() => document.querySelectorAll(".chat-a .answer-info").length === 1);
  assert.deepEqual(await page.locator(".chat-a .answer-read").allTextContents(), ["[S4] Read: characters 1–2,000 of 9,000"]);
  await page.evaluate(() => { workspace.sources = workspace.sources.filter(s => s.ref !== "S4"); renderWorkspace(); });
  await ask(page, "And the deck?");
  assert.equal(await page.locator(".chat-a").nth(1).locator(".answer-read").count(), 0);
});

test("the Markdown export lists what was read of each source", async t => {
  const page = await summarized(t);
  const [download] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => exportConversation())]);
  const text = readFileSync(await download.path(), "utf8");
  assert.ok(text.includes(`- [S1] q3-review.pptx — https://files.example/q3-review.pptx · ${DECK}\n- [S2] The Lighthouse · ${BOOK}\n- [S3] budget.xlsx · ${WORKBOOK}\n`), text.slice(0, 600));
});

test("a source's card shows what its reader counted, cut or skipped, on a line of its own", async t => {
  const page = await summarized(t);
  await page.locator("#tabSources").click();
  assert.deepEqual(await page.locator(".source-card").nth(2).locator(".source-status .hint").allTextContents(), [NOTES]);
  assert.deepEqual(await page.locator(".source-card").nth(0).locator(".source-status .hint").allTextContents(), ["24 slides (2 hidden) · speaker notes on 22"]);
});

test("the page picker lists slides and chapters by name, keeps its focus while used, and goes back to PDF pages", async t => {
  const page = await summarized(t);
  await page.evaluate(() => {
    workspace.sources.push({ id: "pdf", ref: "S4", title: "report.pdf", kind: "pdf", status: "loaded", text: "First page.\n\nSecond page.", pdfBlob: new Blob(["%PDF"], { type: "application/pdf" }),
      pages: [{ number: 1, start: 0, text: "First page." }, { number: 2, start: 13, text: "Second page." }], pagesRead: 2, totalPages: 2 });
  });
  await page.locator("#tabSources").click();
  const label = () => page.evaluate(() => document.getElementById("pdfPageLabel").firstChild.textContent);
  const options = () => page.locator("#pdfPageSelect option").allTextContents();
  const show = id => page.selectOption("#sourceSelect", id);
  await show("deck");
  assert.equal(await page.locator("#pdfPageLabel").isVisible(), true);
  assert.equal(await label(), "Slide");
  assert.deepEqual(await options(), ["All extracted text", ...Array.from({ length: 24 }, (_, i) => "Slide " + (i + 1))]);
  await page.focus("#pdfPageSelect");
  await page.selectOption("#pdfPageSelect", "2");
  assert.equal(await page.locator("#sourceText").textContent(), "## Slide 2: Point 2\n\nWhat slide 2 says.\n\nSpeaker notes: what to add on slide 2.");
  assert.equal(await page.evaluate(() => document.activeElement.id), "pdfPageSelect", "the list is not rebuilt under the keyboard");
  await show("book");
  assert.equal(await label(), "Chapter");
  assert.deepEqual((await options()).slice(0, 3), ["All extracted text", "Chapter 1", "Chapter 2"]);
  await show("sheet");
  assert.equal(await page.locator("#pdfPageLabel").isVisible(), false, "a workbook has no pages to pick");
  await show("pdf");
  assert.equal(await label(), "PDF page");
  assert.deepEqual(await options(), ["All extracted text", "Page 1", "Page 2"]);
});

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1240, "light"], [1240, "dark"]]) test(`the Read lines and the reader's notes fit ${width}px in the ${scheme} theme and pass accessibility checks`, async t => {
  const page = await summarized(t, { width, height: 800 }, true);
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await ask(page, "What does the report say about next year?");
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  for (const box of await page.locator(".answer-read").evaluateAll(lines => lines.map(l => l.getBoundingClientRect().toJSON()))) assert.ok(box.x >= 0 && box.right <= width, JSON.stringify(box));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEST_SHOTS) {
    await page.locator("#summary-sheet .answer-info").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.TEST_SHOTS}/read-summary-${width}-${scheme}.png` });
    await page.locator(".chat-a .answer-info").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.TEST_SHOTS}/read-answer-${width}-${scheme}.png` });
  }
  await page.locator("#tabSources").click();
  await page.selectOption("#sourceSelect", "deck");
  for (const box of await page.locator(".source-status .hint").evaluateAll(lines => lines.map(l => l.getBoundingClientRect().toJSON()))) assert.ok(box.x >= 0 && box.right <= width, JSON.stringify(box));
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  const picker = await page.locator("#pdfPageLabel").boundingBox();
  assert.ok(picker.x >= 0 && picker.x + picker.width <= width, JSON.stringify(picker));
  if (process.env.TEST_SHOTS) {
    await page.locator(".source-card").nth(2).scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.TEST_SHOTS}/sources-${width}-${scheme}.png` });
    await page.locator("#pdfPageLabel").scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.TEST_SHOTS}/picker-${width}-${scheme}.png` });
  }
});
