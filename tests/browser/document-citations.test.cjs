// Citations of cells, slides and chapters ([S1 Summary!F3], [S2 s1], [S3 ch2]) in answers over sources read by the app's own readers
// from the fixtures: each is checked against the part it names, or stays text when the source has no such part; cells that were not
// sent are marked so; the preview shows the cells or the passage, and the citation opens the sheet, slide or chapter. Expected marks
// are worked by hand in the comments from what the fixtures hold: budget.xlsx reads as make-sheets.cjs budgetDigest says, orchard.pptx
// as make-slides.cjs ORCHARD.markdown says, and the book, the PDF and the small workbooks are written out below.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");
const { zip } = require("../fixtures/office/make-office.cjs");
const sheets = require("../fixtures/office/make-sheets.cjs");
const slides = require("../fixtures/office/make-slides.cjs");

const ROOT = resolve(__dirname, "../.."), src = require("../src.cjs"), { workbook, sheetXml, row, num, inline } = sheets;
// a file read as the panel reads it, by office.js and the reader of its format, as a source of the workspace
async function readSource(scripts, bytes, name, fields) {
  const ctx = vm.createContext({ Blob, File, DecompressionStream, TextDecoder, MessageChannel, performance, URL, console });
  for (const file of scripts) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return { ...structuredClone(await vm.runInContext("readDocumentFile", ctx)(new Blob([bytes]), name)), status: "loaded", prepared: true, ...fields };
}
const SHEETS = ["office.js", "sheet-digest.js", "sheets.js"], DECKS = ["office.js", "docx.js", "office-charts.js", "pptx.js"];
const paged = (texts, fields) => { let at = 0; return { text: texts.join("\n\n"), pages: texts.map((text, i) => { const p = { number: i + 1, start: at, text }; at += text.length + 2; return p; }), totalPages: texts.length, status: "loaded", ...fields }; };
// a sheet of an item and its cost below a header row
const costs = (name, item, cost) => ({ name, xml: sheetXml([row(1, [inline("A1", "Item"), inline("B1", "Cost")]), row(2, [inline("A2", item), num("B2", cost)])]) });
let fixtures;
const sources = () => fixtures ||= (async () => [
  await readSource(SHEETS, zip(sheets.budget(200000)), "budget.xlsx", { id: "budget", ref: "S1" }),
  await readSource(DECKS, readFileSync(resolve(ROOT, "tests/fixtures/office/orchard.pptx")), "orchard.pptx", { id: "deck", ref: "S2", url: "https://files.example/orchard.pptx" }),
  paged(["# Chapter 1: The light\n\nThe keeper climbs the tower at dusk and lights the lamp.", "# Chapter 2: The storm\n\nA storm drives the trawler Halcyon onto the north reef, and the keeper rows out with two lanterns.",
    "# Chapter 3: The rescue\n\nSeven fishermen are brought ashore before dawn."], { id: "book", ref: "S3", title: "The Rock Light", kind: "book", format: "epub", pageUnit: "ch" }),
  paged(["Page one is about tides.", "Page two is about the Sun.", "The Moon pulls the oceans twice a day."], { id: "pdf", ref: "S4", title: "Tides paper", url: "https://example.test/tides.pdf", kind: "pdf" }),
  await readSource(SHEETS, zip(workbook({ sheets: [{ name: "Summary", xml: sheetXml([row(1, [inline("A1", "Item"), inline("B1", "Cost")]), row(2, [inline("A2", "Ferries"), num("B2", 7700)]), row(3, [inline("A3", "Fuel"), num("B3", 2100)])]) }] })),
    "ferries.xlsx", { id: "ferries", ref: "S5" }),
  await readSource(SHEETS, zip(workbook({ sheets: [costs("O'Brien's costs", "Dredging", 5200), costs("Wow!", "Fireworks", 900), costs("Q3 (draft)", "Paint", 310)] })), "odd names.xlsx", { id: "odd", ref: "S6" }),
  await readSource(SHEETS, Buffer.from("Item,Cost\nRope,45\n"), "data [2].csv", { id: "csv", ref: "S7" }),
])();

// the answer `markdown` to a question over the fixture sources, once its citations are checked
async function answered(t, markdown, options) {
  const page = await openPanel(t, options);
  await page.evaluate(async ({ list, markdown }) => {
    testAnswers.push(markdown);
    workspace.sources = list; renderWorkspace(); selectReader("summary");
    document.getElementById("chatInput").value = "What do they say?"; await sendFollowUp();
    while ([...document.querySelectorAll(".chat-a .citation")].some(b => !b.kwChecked)) await new Promise(r => setTimeout(r, 10));
  }, { list: await sources(), markdown });
  return page;
}
const cites = page => page.locator(".chat-a .citation").evaluateAll(buttons => buttons.map(b => [b.textContent, b.dataset.check || null]));
const named = page => page.locator(".chat-a .citation").evaluateAll(buttons => buttons.map(b => b.getAttribute("aria-label").split(". ")[0]));

test("cells are checked against what was sent of them, a slide against its own text and notes, and a slide past the deck stays text", async t => {
  const page = await answered(t, [
    // F3 is Schools' total, 19.2M, in the row Schools and the column Total: every word and the figure
    "- Schools total 19.2M [S1 Summary!F3]",
    // C2:C200001 spans the rows not sent (32-199,996), so Amount's statistics line holds "sum 9,999,975,000"
    "- The amounts sum to 9,999,975,000 [S1 Transactions!C2:C200001]",
    // row 40,000 is one of the rows not sent, and C40000 alone does not span them
    "- A payment in the middle of the year went to Roads [S1 Transactions!C40000]",
    // thank, picking, crews, first: only in slide 1's speaker notes ("Thank the picking crews first."), not its title or subtitle
    "- Thank the picking crews first [S2 s1]",
    // slide 3 (prices by grade, its comments) holds none of thanks, go, picking, crews, first
    "- Thanks go to the picking crews first [S2 s3]",
    // the deck has 7 slides
    "- The closing slide thanks everyone [S2 s9]",
  ].join("\n"));
  assert.deepEqual(await cites(page), [["[S1 Summary!F3]", "matched"], ["[S1 Transactions!C2:C200001]", "matched"], ["[S1 Transactions!C40000]", "unsent"], ["[S2 s1]", "matched"], ["[S2 s3]", "unmatched"]]);
  assert.equal(await page.locator(".chat-a li").last().textContent(), "The closing slide thanks everyone [S2 s9]");
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 3 match · ✗ 2 not found");
  assert.equal(await page.locator(".chat-a .cite-summary").getAttribute("aria-label"), "Citation check: 3 match their source, 2 not found in their source");
  assert.equal(await page.locator(".chat-a .citation").nth(2).getAttribute("aria-label"), "Inspect Department budget 2026, Transactions!C40000. The cited cells were not sent to the model");
  assert.equal(await page.locator(".chat-a .citation").nth(2).evaluate(b => getComputedStyle(b, "::after").content), '"✗"');
  assert.deepEqual(await page.evaluate(() => CHECK_STATES.unsent), ["✗", "The cited cells were not sent to the model"]);
});

// A request that cuts the workbook's digest sends its beginning. Beside the small workbook, a shared limit of 2,000 characters more
// than that one's text leaves budget.xlsx 2,000 of its 3,216: the sheet Summary, and of Transactions the statistics, the line of
// labels and rows 2-12 (row 13 as far as "Parks"); rows 199,997-200,001 and the sheet Lookups are past the cut (sheets.test.cjs lays
// the digest out). Row 12 is 2026-01-11, Health, 79,190.50; Lookups!B1 is 20.0% beside "VAT rate".
test("cells past where the request cut the digest were not sent, until the model reads them from the rest", async t => {
  const [budget, , , , ferries] = await sources(), page = await openPanel(t);
  const ask = (answers, settings) => page.evaluate(async ({ list, answers, settings }) => {
    await saveCfg({ workspaceChars: 2000 + list[1].text.length, ...settings });
    testAnswers.push(...answers);
    if (!workspace.sources.length) { workspace.sources = list; workspace.multi = true; renderWorkspace(); selectReader("summary"); }
    document.getElementById("chatInput").value = "What do they say?"; await sendFollowUp();
    const last = [...document.querySelectorAll(".chat-a")].at(-1), request = testRequests.findLast(r => !r.body.messages.some(m => m.role === "tool")).body.messages[1].content;
    // the citations of the answer's own text: the line that names what the model read has a button of its own, which is not checked
    const cited = () => [...last.querySelectorAll(".citation")].filter(b => b.kwCite);
    while (cited().some(b => !b.kwChecked)) await new Promise(r => setTimeout(r, 10));
    return { read: conversationTurns.at(-1).read, carried: ["| 12 | 2026-01-11 | Health | 79,190.50 |", "| 13 | 2026-01-12 | Parks \n[Source truncated", "| 200001 |", "VAT rate"].map(text => request.includes(text)),
      cites: cited().map(b => [b.textContent, b.dataset.check || null]), info: [...last.querySelectorAll(".answer-read, .cite-summary")].map(e => e.textContent) };
  }, { list: [budget, ferries], answers, settings });
  assert.deepEqual(await ask([[
    "- Schools total 19.2M [S1 Summary!F3]",
    // "Amount" is the label of column C, and the figure is the cell's
    "- An amount of 79,190.50 was paid [S1 Transactions!C12]",
    "- A payment in the middle of the year went to Roads [S1 Transactions!C40000]",
    "- The next amount was 87,109.75 [S1 Transactions!C13]",
    "- The last payment went to Parks [S1 Transactions!B200001]",
    "- The VAT rate is 20.0% [S1 Lookups!B1]",
    "- Ferries cost 7,700 [S5 Summary!B2]",
  ].join("\n")]), { read: { S1: [[0, 2000]] }, carried: [true, true, false, false],
    cites: [["[S1 Summary!F3]", "matched"], ["[S1 Transactions!C12]", "matched"], ["[S1 Transactions!C40000]", "unsent"], ["[S1 Transactions!C13]", "unsent"], ["[S1 Transactions!B200001]", "unsent"], ["[S1 Lookups!B1]", "unsent"], ["[S5 Summary!B2]", "matched"]],
    info: ["[S1] Read: 2 of 3 sheets; “Transactions” in part · dated 2026-11-30", "Citations: ✓ 3 match · ✗ 4 not found"] });
  await page.locator(".chat-a .citation").nth(5).hover();
  await page.waitForFunction(() => document.querySelector("#quotePreview .quote-verdict")?.textContent === "✗ The cited cells were not sent to the model · [S1 Lookups!B1] Department budget 2026");
  assert.equal(await page.locator("#quotePreview .quote-passage").textContent(), "These cells are not in what was sent of the sheet. Select the citation to open the sheet.");
  // the model reads the sheet Lookups (characters 3,103-3,216 of the digest) and cites it, and a row it still has not been sent
  const call = { chunks: [{ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name: "read_source", arguments: JSON.stringify({ ref: "S1", part: "Lookups" }) } }] }, finish_reason: "tool_calls" }] }] };
  assert.deepEqual(await ask([call, "- The VAT rate is 20.0% [S1 Lookups!B1]\n- The last payment went to Parks [S1 Transactions!B200001]"], { sourceReads: true }), { read: { S1: [[0, 2000]] }, carried: [true, true, false, false],
    cites: [["[S1 Lookups!B1]", "matched"], ["[S1 Transactions!B200001]", "unsent"]], info: ["[S1] Read: 2 of 3 sheets; “Transactions” in part; also “Lookups” · dated 2026-11-30", "Citations: ✓ 1 match · ✗ 1 not found"] });
  assert.deepEqual(await page.evaluate(() => conversationTurns[1].library.cut), [{ ref: "S1", label: "“Lookups”", ranges: [[3103, 3216]] }]);
  // the first answer's marks are still its own, and both come back with the conversation
  const marks = () => page.locator(".chat-a .citation").evaluateAll(buttons => buttons.filter(b => b.kwCite).map(b => b.dataset.check));
  assert.deepEqual(await marks(), ["matched", "matched", "unsent", "unsent", "unsent", "unsent", "matched", "matched", "unsent"]);
  await page.reload();
  await page.waitForFunction(() => { const cited = [...document.querySelectorAll(".chat-a .citation")].filter(b => b.kwCite); return conversationTurns.length === 2 && cited.length === 9 && cited.every(b => b.kwChecked); });
  assert.deepEqual(await marks(), ["matched", "matched", "unsent", "unsent", "unsent", "unsent", "matched", "matched", "unsent"]);
});

// A summary's request carries the beginning of its source too: with a character limit of 2,000 the workbook's summary is written from
// the first 2,000 characters of the digest, without the sheet Lookups. Read in parts, a part takes 1,800 less the 161 characters a
// part inside Transactions is given first (that sheet's heading, 82, its line of labels, 55, the rule under it, 21, and their line
// breaks): the lines up to row 4 end at 1,629, so the parts are characters 1-1,629 and 1,630-3,216, the second under Transactions'
// heading and labels, and the summary from their notes is the third request. That summary was written from all of the digest.
test("a summary's cells are checked against what its request carried, and one made in parts against all of the digest", async t => {
  const [budget] = await sources(), page = await openPanel(t);
  const checked = () => page.waitForFunction(() => { const cited = [...document.querySelectorAll(".citation")].filter(b => b.kwCite); return !aborter && cited.length === 2 && cited.every(b => b.kwChecked); });
  const cited = () => page.locator(".citation").evaluateAll(buttons => buttons.filter(b => b.kwCite).map(b => [b.textContent, b.dataset.check || null]));
  await page.evaluate(async source => {
    await saveCfg({ maxChars: 2000 });
    testAnswers.push("- Schools total 19.2M [S1 Summary!F3]\n- The VAT rate is 20.0% [S1 Lookups!B1]");
    workspace.sources = [source]; renderWorkspace(); await runWorkspace();
  }, budget);
  await checked();
  assert.deepEqual(await cited(), [["[S1 Summary!F3]", "matched"], ["[S1 Lookups!B1]", "unsent"]]);
  assert.equal(await page.locator(".answer-read").textContent(), "Read: 2 of 3 sheets; “Transactions” in part · dated 2026-11-30");
  const before = await page.evaluate(() => { testAnswers.push("- Row 4 pays Health [S1 Transactions!B4]", "- The VAT rate is 20.0% [S1 Lookups!B1]", "- The VAT rate is 20.0% [S1 Lookups!B1]\n- The last payment went to Parks [S1 Transactions!B200001]"); return testRequests.length; });
  await page.getByRole("button", { name: "Summarize all of it (3 more requests to model.test, each billed)" }).click();
  await page.waitForFunction(n => testRequests.length === n + 3 && !aborter, before);
  const parts = await page.evaluate(n => testRequests.slice(n, n + 2).map(r => r.body.messages[1].content), before), text = budget.text;
  const second = parts.find(content => content.includes("This is part 2 of 2 of [S1] (characters 1,630–3,216)."));
  assert.ok(parts.some(content => content.includes("\n" + text.slice(0, 1629) + "\n\nThis is part 1 of 2 of [S1] (characters 1–1,629).")), parts[0].slice(-300));
  assert.ok(second.includes("[S1 Sheet!B4:D9].\n## Sheet “Transactions” · A1:D200001 · 200,000 rows · 35 sent, statistics over all\n| Row | A: Date | B: Department | C: Amount | D: Note |\n|---|---|---|---|---|\n| 5 | 2026-01-04 | Parks | 23,757.75 |  |\n"), second.slice(0, 500));
  assert.ok(second.includes(text.slice(1629) + "\n\nThis is part 2 of 2"), second.slice(-400));
  await checked();
  assert.deepEqual(await cited(), [["[S1 Lookups!B1]", "matched"], ["[S1 Transactions!B200001]", "matched"]]);
  assert.equal(await page.locator(".answer-read").textContent(), "Read: 3 sheets (1 hidden), in 2 parts; “Transactions”: 35 of 200,000 rows sent, statistics over all rows · dated 2026-11-30");
});

// A model cites a figure it took from a column's statistics by the whole column (seen in the live suite's answers). C:C is every row of
// column C: Amount's statistics line holds "sum 9,999,975,000", and neither it nor any cell sent holds 123,456,789, though it holds the
// statement's words ("figures": the cited text does not state the figure).
test("whole columns are cited too, and checked against their cells and their statistics", async t => {
  const page = await answered(t, ["- The amounts sum to 9,999,975,000 [S1 Transactions!C:C]", "- The amounts sum to 123,456,789 [S1 Transactions!C:C]"].join("\n"));
  assert.deepEqual(await cites(page), [["[S1 Transactions!C:C]", "matched"], ["[S1 Transactions!C:C]", "figures"]]);
  assert.match(await page.locator(".chat-a .citation").first().getAttribute("aria-label"), /^Inspect Department budget 2026, Transactions!C:C\./);
});

test("every form of a page, slide, chapter or cells citation is read, and names its part", async t => {
  const forms = {
    "Department budget 2026, Summary!F3": ["[S1 Summary!F3]", "(S1 Summary!F3)", "[S1, Summary!F3]", "[S1: Summary!F3]", "[S1 summary!f3]", "[S1 Summary!$F$3]", "[S1 'Summary'!F3]"],
    "Department budget 2026, Summary!B3:E3": ["[S1 Summary!B3:E3]", "[S1 Summary!B3–E3]", "[S1 Summary!B3-E3]", "[S1 Summary!$B$3 – $E$3]", "[S1 Summary!$B$3:$E$3]", "(S1 Summary!$B$3:$E$3)"],
    [`${slides.ORCHARD.title}, slide 1`]: ["[S2 s1]", "[S2 slide 1]", "[S2 s. 1]", "[S2, s1]", "[S2: slide 1]", "(S2 s1)"],
    "The Rock Light, chapter 2": ["[S3 ch2]", "[S3 chapter 2]", "[S3 ch. 2]", "(S3 ch2)"],
    "Tides paper, page 3": ["[S4 p3]", "[S4 page 3]", "[S4 p. 3]", "[S4, p3]", "[S4: p3]", "(S4 p3)"],
  };
  const page = await answered(t, Object.values(forms).flat().map((form, i) => `- Statement ${i} ${form}`).join("\n"));
  assert.deepEqual(await named(page), Object.entries(forms).flatMap(([part, list]) => list.map(() => "Inspect " + part)));
  // the $ signs of a cell reference are not a formula's; a formula beside a citation, and one between a letter and its neighbours, still is
  const mixed = await answered(t, "The share is $x^2$ of the total [S1 Summary!$B$3:$E$3], or ($y$) for H$_2$O [S1 Summary!F3].");
  assert.deepEqual(await mixed.locator(".chat-a .math").evaluateAll(list => list.map(m => m.dataset.tex)), ["x^2", "y", "_2"]);
  assert.deepEqual(await named(mixed), ["Inspect Department budget 2026, Summary!B3:E3", "Inspect Department budget 2026, Summary!F3"]);
});

test("a part the source does not have, or a unit it does not use, leaves the bracket as text", async t => {
  const text = ["[S1 s3]", "[S1 p3]", "[S1 Nowhere!A1]", "[S1 Summary!XFE1]", "[S1 Sheet!B4]", "[S2 p1]", "[S2 ch1]", "[S2 Summary!A1]", "[S2 s0]", "[S2 s8]",
    "[S3 s2]", "[S3 ch4]", "[S4 s3]", "[S4 ch1]", "[S4 p4]", "[S4 Summary!A1]", "[S9 s1]", "[S7 data!B2]"];
  const page = await answered(t, text.map(form => `- Not a citation ${form}`).join("\n"));
  assert.equal(await page.locator(".chat-a .citation").count(), 0);
  assert.deepEqual(await page.locator(".chat-a li").allTextContents(), text.map(form => `Not a citation ${form}`));
});

test("a wrong figure, other words or a header cell are judged by the same rules", async t => {
  const page = await answered(t, [
    // Schools and total are in F3's row and column, 19.5 is not its figure
    "- Schools total 19.5M [S1 Summary!F3]",
    // none of lunch, served, roof, noon
    "- Lunch is served on the roof at noon [S1 Summary!F3]",
    // B2 is the header cell Q1, sent as the column's label "B: Q1": not unsent, and Q1 is a third of q1, first, quarter
    "- Q1 is the first quarter [S1 Summary!B2]",
    // the second workbook's Summary!B2 is Ferries' cost, 7700 (ferries.xlsx below); the first's B3 is Schools' Q1, 4,800,000
    "- Ferries cost 7700 [S5 Summary!B2]",
    "- The ferry line cost 7700 [S1 Summary!B3]",
  ].join("\n"));
  assert.deepEqual(await cites(page), [["[S1 Summary!F3]", "figures"], ["[S1 Summary!F3]", "unmatched"], ["[S1 Summary!B2]", "matched"], ["[S5 Summary!B2]", "matched"], ["[S1 Summary!B3]", "unmatched"]]);
  assert.equal(await page.locator(".chat-a .citation").first().getAttribute("aria-label"), "Inspect Department budget 2026, Summary!F3. Figures the cited text does not state: 19.5");
});

test("sheet names with an apostrophe, an exclamation mark or brackets, quoted or not, a hidden slide and a chapter", async t => {
  const page = await answered(t, [
    "- Dredging cost 5200 [S6 'O''Brien''s costs'!B2]", "- Dredging was 5200 [S6 O'Brien's costs!B2]", "- Fireworks cost 900 [S6 'Wow!'!B2]", "- Fireworks were 900 [S6 Wow!!B2]",
    "- Paint cost 310 [S6 Q3 (draft)!B2]", "- Paint was 310 (S6 'Q3 (draft)'!B2)", "- Rope cost 45 [S7 'data [2]'!B2]",
    // slide 6 is hidden: "A second store would add 31,000", under "Backup: cold store costs"
    "- A second cold store would add 31,000 [S2 s6]",
    // chapter 2 holds keeper, rows, Halcyon, north and reef; chapter 3 none of keeper, rows, north, reef
    "- The keeper rows out to the Halcyon on the north reef [S3 ch2]", "- The keeper rows to the north reef [S3 ch3]",
  ].join("\n"));
  assert.deepEqual((await cites(page)).map(c => c[1]), [...Array(9).fill("matched"), "unmatched"]);
  assert.deepEqual((await named(page)).slice(0, 7), ["O'Brien's costs!B2", "O'Brien's costs!B2", "Wow!!B2", "Wow!!B2", "Q3 (draft)!B2", "Q3 (draft)!B2", "data [2]!B2"].map((part, i) => `Inspect ${i < 6 ? "odd names.xlsx" : "data [2].csv"}, ${part}`));
});

test("the model is given each slide and chapter under the citation it is asked to write, and a PDF's pages as before", async t => {
  const page = await answered(t, "- The Moon pulls the oceans twice a day [S4 p3]\n- “The Moon pulls the oceans twice a day.” [S4 p2]");
  assert.deepEqual(await cites(page), [["[S4 p3]", "matched"], ["[S4 p2]", "missing"]]);
  const sent = await page.evaluate(() => testRequests[0].body.messages.filter(m => m.role === "user").map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n"));
  for (const part of ["Cite cells as [S1 Sheet!B4] or [S1 Sheet!B4:D9].", "Cite slides as [S2 s3].\n[S2 s1]\n## Slide 1: Brannock Valley Orchards", "\n\n[S2 s6]\n## Slide 6: Backup: cold store costs (hidden)",
    "Cite chapters as [S3 ch2].\n[S3 ch1]\n# Chapter 1: The light", "\n\n[S3 ch2]\n# Chapter 2: The storm", "[S4 p1]\nPage one is about tides.\n\n[S4 p2]\nPage two is about the Sun."]) assert.ok(sent.includes(part), part);
  assert.doesNotMatch(sent, /\[S2 p\d|\[S3 p\d/);
});

test("the preview of a citation shows the cells it names, the first of a long range, and says when they were not sent", async t => {
  const page = await answered(t, ["- Schools total 19.2M [S1 Summary!F3]", "- The amounts sum to 9,999,975,000 [S1 Transactions!C2:C200001]",
    "- A payment in the middle of the year went to Roads [S1 Transactions!C40000]", "- Thank the picking crews first [S2 s1]"].join("\n"));
  const preview = page.locator("#quotePreview"), show = async (i, verdict) => {
    await page.locator(".chat-a .citation").nth(i).hover();
    await page.waitForFunction(v => document.querySelector("#quotePreview .quote-verdict")?.textContent === v, verdict);
    return preview.locator(".quote-passage").textContent();
  };
  assert.equal(await show(0, "✓ Its words and figures are in the cited text · [S1 Summary!F3] Department budget 2026"), "F3 = 19.2M");
  // the first six of the 35 amounts sent (rows 2-31 and 199,997-200,001), and Amount's statistics line
  assert.equal(await show(1, "✓ Its words and figures are in the cited text · [S1 Transactions!C2:C200001] Department budget 2026"),
    "C2 = 0.00\nC3 = 7,919.25\nC4 = 15,838.50\nC5 = 23,757.75\nC6 = 31,676.00\nC7 = 39,595.25\nand 29 more\n- C: Amount: 200,000 numbers: min 0, max 99,999.25, sum 9,999,975,000, mean 49,999.88");
  assert.equal(await show(2, "✗ The cited cells were not sent to the model · [S1 Transactions!C40000] Department budget 2026"), "These cells are not in what was sent of the sheet. Select the citation to open the sheet.");
  await show(3, `✓ Its words and figures are in the cited text · [S2 s1] ${slides.ORCHARD.title}`);
  assert.equal(await preview.locator("mark").textContent(), "Thank the picking crews first");
});

test("a citation opens the sheet at the cells' row with their text searched, or the slide or chapter it names", async t => {
  const page = await answered(t, ["- Schools total 19.2M [S1 Summary!F3]", "- The third row is for Roads [S1 Transactions!B3]", "- Thank the picking crews first [S2 s1]",
    "- The keeper rows out to the Halcyon on the north reef [S3 ch2]", "- The Moon pulls the oceans twice a day [S4 p3]"].join("\n"));
  const open = async i => { await page.locator(".chat-a .citation").nth(i).click(); await page.locator("#evidenceTitle").waitFor(); };
  const shown = () => page.evaluate(() => ({ source: $("sourceSelect").value, search: $("sourceSearch").value, title: $("evidenceTitle").textContent, text: $("sourceText").textContent,
    mark: $("evidencePassage").querySelector("mark")?.textContent, passage: $("evidencePassage").textContent, open: $("btnOpenEvidence").hidden ? null : $("btnOpenEvidence").textContent }));
  const section = (ref, name) => page.evaluate(([ref, name]) => { const s = workspace.sources.find(x => x.ref === ref), at = s.sheets.find(x => x.name === name); return s.text.slice(at.start, at.end); }, [ref, name]);
  await open(0);
  let now = await shown();
  assert.deepEqual({ ...now, passage: undefined }, { source: "budget", search: "19.2M", title: "[S1] Department budget 2026 · Summary!F3", text: await section("S1", "Summary"), mark: "19.2M", passage: undefined, open: null });
  assert.match(now.passage, /\| 3 \| Schools \| 4,800,000 \| 4,900,000 \| 4,700,000 \| 4,800,000 \| 19\.2M \|/);
  // "Roads" is first in the statistics line of column B; the cited cell is in row 3
  await page.locator("#tabSummary").click(); await open(1);
  now = await shown();
  assert.deepEqual([now.search, now.title, now.text === await section("S1", "Transactions"), now.mark], ["Roads", "[S1] Department budget 2026 · Transactions!B3", true, "Roads"]);
  assert.match(now.passage, /^…\| 3 \| 2026-01-02 \| Roads \| 7,919\.25 \|/);
  await page.locator("#tabSummary").click(); await open(2);
  now = await shown();
  assert.deepEqual([now.source, now.title, now.open, now.mark], ["deck", `[S2] ${slides.ORCHARD.title} · Slide 1`, "Open source page", "Thank the picking crews first"]);
  assert.equal(now.text, (await sources())[1].pages[0].text);
  assert.deepEqual(await page.evaluate(() => [$("pdfPageLabel").hidden, $("pdfPageLabel").firstChild.textContent, $("pdfPageSelect").value]), [false, "Slide", "1"]);
  await page.locator("#tabSummary").click(); await open(3);
  assert.deepEqual(await page.evaluate(() => [$("evidenceTitle").textContent, $("sourceText").textContent, $("pdfPageLabel").firstChild.textContent]),
    ["[S3] The Rock Light · Chapter 2", "# Chapter 2: The storm\n\nA storm drives the trawler Halcyon onto the north reef, and the keeper rows out with two lanterns.", "Chapter"]);
  await page.locator("#tabSummary").click(); await open(4);
  assert.deepEqual(await page.evaluate(() => [$("evidenceTitle").textContent, $("btnOpenEvidence").textContent]), ["[S4] Tides paper · Page 3", "Open PDF page"]);
  // the workbook's own Inspect shows all of it again
  await page.locator(".source-card").first().getByRole("button", { name: "Inspect" }).click();
  assert.deepEqual(await page.evaluate(() => [$("evidenceTitle").textContent, $("sourceText").textContent === workspace.sources[0].text]), ["[S1] Department budget 2026", true]);
});

test("the marks come back when the conversation is restored, and copies and exports keep each citation as the model wrote it", async t => {
  const answer = "- Schools total 19.2M [S1 'Summary'!$F$3]\n- A payment in the middle of the year went to Roads [S1 Transactions!C40000]\n- Thank the picking crews first (S2 s1)";
  const page = await answered(t, answer);
  const html = await page.evaluate(async () => [await exportClone(conversationRoot(), true), await exportClone(document.querySelector(".chat-a"), false)]);
  for (const text of html) { assert.doesNotMatch(text, /✓|✗|≈|not sent/); for (const form of ["[S1 'Summary'!$F$3]", "[S1 Transactions!C40000]", "(S2 s1)"]) assert.ok(text.includes(form.replace(/'/g, "&#39;")) || text.includes(form), form); }
  assert.ok((await page.evaluate(() => copyLog.join("\n"))).includes(answer));
  await page.reload();
  await page.waitForFunction(() => conversationTurns.length === 1 && document.querySelector(".chat-a .answer-info"));
  await page.waitForFunction(() => [...document.querySelectorAll(".chat-a .citation")].every(b => b.kwChecked));
  assert.deepEqual(await cites(page), [["[S1 'Summary'!$F$3]", "matched"], ["[S1 Transactions!C40000]", "unsent"], ["(S2 s1)", "matched"]]);
  assert.equal(await page.locator(".chat-a .cite-summary").textContent(), "Citations: ✓ 2 match · ✗ 1 not found");
});

test("a pinned answer lists the sources it cites by cells or slides, and a pinned passage names its slide", async t => {
  const page = await answered(t, "- Schools total 19.2M [S1 Summary!F3]\n- Thank the picking crews first [S2 s1]");
  await page.locator(".chat-a .answer-tools").getByRole("button", { name: "Pin to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  await page.locator(".chat-a .citation").nth(1).click();
  await page.locator("#btnPinPassage").click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 2));
  const notes = (await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()))).sort((a, b) => a.created - b.created);
  assert.ok(notes[0].md.endsWith(`---\nSources:\n- [S1] Department budget 2026\n- [S2] ${slides.ORCHARD.title} — https://files.example/orchard.pptx`), notes[0].md);
  assert.ok(notes[1].md.endsWith(`>\n> — [S2] ${slides.ORCHARD.title}, slide 1`), notes[1].md);
});

// Two versions of a deck: slide 2's fuel figure changed from 2,350,000 to 2,800,000
test("comparing two versions of a deck names the slide a change is on", async t => {
  const page = await openPanel(t);
  await page.evaluate(versions => {
    workspace = { id: "ws-decks", multi: true, nextRef: 2, sources: versions.map((texts, i) => {
      let at = 0;
      return { id: "v" + i, ref: "S" + (i + 1), title: `Q3 review v${i + 1}`, kind: "slides", format: "pptx", pageUnit: "s", totalPages: 2, status: "loaded", prepared: true, text: texts.join("\n\n"),
        pages: texts.map((text, n) => { const p = { number: n + 1, start: at, text }; at += text.length + 2; return p; }) };
    }) };
    renderWorkspace(); selectReader("sources");
  }, [["## Slide 1: Plan\n\nShip in March.", "## Slide 2: Costs\n\nFuel costs 2,350,000."], ["## Slide 1: Plan\n\nShip in March.", "## Slide 2: Costs\n\nFuel costs 2,800,000."]]);
  await page.click("#btnRedline");
  await page.click('#redlineForm button[type="submit"]');
  await page.locator("#redlineView").waitFor();
  assert.deepEqual(await page.$$eval(".redline-change", b => b.map(x => x.textContent)), ["slide 2 · “2,350,000.” → “2,800,000.”"]);
  await page.evaluate(() => testAnswers.push("Fuel rose."));
  await page.click("#btnExplainChanges");
  await page.waitForFunction(() => !aborter && document.querySelectorAll("#thread .turn").length === 1);
  assert.match(await page.evaluate(() => testRequests.at(-1).body.messages[1].content), /^1\. \(slide 2\) …/m);
});

// A megabyte of text built to make the citation pattern backtrack, in paragraphs beside a real citation: the citation pass over it
// (renderCitations, as every answer, card, summary and transcript gets) takes a fraction of a second
test("text full of what looks like citations is read for its citations without holding the panel", async t => {
  const page = await answered(t, "Schools total 19.2M [S1 Summary!F3].");
  const result = await page.evaluate(() => {
    const el = Object.assign(document.createElement("div"), { className: "markdown" });
    for (const unit of ["[S1 '", "[S1 a!", "(S1 ", "[S1 'x''", "[S1 S!$B$", "[S1 '!:–- ()'' ,!B4:", "[S1 " + "!".repeat(500), "[S1" + " ".repeat(500)])
      el.append(Object.assign(document.createElement("p"), { textContent: unit.repeat(Math.ceil(125000 / unit.length)) }));
    el.append(Object.assign(document.createElement("p"), { textContent: "Thank the picking crews first [S2 s1]." }));
    document.getElementById("sumBody").append(el);
    const started = performance.now();
    renderCitations(el);
    return { took: performance.now() - started, chars: el.textContent.length, buttons: [...el.querySelectorAll(".citation")].map(b => b.textContent) };
  });
  console.log(JSON.stringify({ chars: result.chars, renderCitationsMs: Math.round(result.took) }));
  assert.deepEqual(result.buttons, ["[S2 s1]"]);
  assert.ok(result.chars > 1000000 && (!process.env.TEST_BUDGETS || result.took < 500), `${result.chars} characters took ${Math.round(result.took)} ms`);
});

// What a citation vouches for, as 1.6.0 read it for each citation: the text of its block up to it and after it, each a copy of that
// part of the block (and of its row's cells in a table). The answer below has a paragraph of 300 cited statements, citations joined by
// "," and "and", a quote, a citation still text ([S9]: no such source), a nested list, a quote block, a caption line before a table and
// a table row of two cited cells. Read that way it made 300 × 2 copies for the paragraph alone; read once per block and per row, the
// only copies are the row's two cells, and every citation keeps its statement, quote and caption.
test("each block's text is read once for all its citations, and each still vouches for what it did", async t => {
  const page = await answered(t, "Schools total 19.2M [S1 Summary!F3].");
  const result = await page.evaluate(() => {
    const md = [Array.from({ length: 300 }, (_, i) => `Page ${i % 3 + 1} says tides turn ${i} times [S4 p${i % 3 + 1}]`).join(", ") + ".",
      "The keeper rows out with two lanterns [S3 ch2], [S3 ch3] and [S3 ch1]. Unknown words [S9] then tides [S4 p1][S4 p2].",
      "The paper says “The Moon pulls the oceans twice a day” [S4 p3].",
      "- The Moon pulls the oceans twice a day [S4 p3]\n  - Page two is about the Sun [S4 p2]:",
      "> Page one is about tides [S4 p1]",
      "Key figures from the ferries workbook [S5 Summary!B2]:",
      "| Item | Cost |\n|---|---|\n| Ferries [S5 Summary!A2] | 7,700 [S5 Summary!B2] |"].join("\n\n");
    const el = Object.assign(document.createElement("div"), { className: "chat-a markdown" });
    document.getElementById("thread").append(el);
    const clone = Range.prototype.cloneContents;
    let copies = 0;
    Range.prototype.cloneContents = function () { copies++; return clone.call(this); };
    try { renderInto(el, md, { final: true }); } finally { Range.prototype.cloneContents = clone; }
    const textOf = range => { const copy = range.cloneContents(); copy.querySelectorAll("button").forEach(b => b.replaceWith("\0")); return copy.textContent.replace(CITATION_MARK, "\0"); };
    const cited = [...el.querySelectorAll("button.citation")].filter(b => b.kwCite);
    const read = cited.map(button => {
      const block = button.parentElement.closest("p,li,blockquote,td") || button.parentElement, range = document.createRange(), tail = document.createRange(), row = block.closest("tr");
      range.selectNodeContents(block); range.setEndBefore(button); tail.selectNodeContents(block); tail.setStartAfter(button);
      const before = textOf(range).split("\0").map(part => part.replace(/^[\s:;,.·–—-]+/, "").trim()).filter(part => /[\p{L}\p{N}]/u.test(part.replace(/^(?:and|or)$/i, ""))).at(-1) || "";
      return { statement: row ? [...row.cells].map(cell => { const all = document.createRange(); all.selectNodeContents(cell); return textOf(all).replaceAll("\0", " "); }).join(" ").replace(/\s+/g, " ").trim() : before,
        quote: before.match(/[“"]([^”"]{8,})[”"]\s*$/)?.[1] || "",
        caption: block.localName === "p" && !block.closest(".visual") && /^[\s:\0]*$/.test(textOf(tail)) && !/[.!?]\s*$/.test(before) && !!block.nextElementSibling?.matches(".visual, .table-block, .code-block, pre, ul, ol") };
    });
    const kept = cited.map(b => ({ statement: b.kwCite.statement, quote: b.kwCite.quote, caption: b.kwCite.caption }));
    el.remove();
    return { copies, read, kept, captions: kept.filter(c => c.caption).length, quotes: kept.filter(c => c.quote).length, rows: kept.filter(c => c.statement === "Ferries 7,700").length };
  });
  assert.equal(result.kept.length, 300 + 5 + 1 + 2 + 1 + 1 + 2);
  assert.deepEqual(result.kept, result.read);
  assert.deepEqual([result.captions, result.quotes, result.rows], [1, 1, 2], "the caption line, the quote and the row's two cells");
  assert.equal(result.copies, 2, "the row's two cells, once");
});

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1240, "light"], [1240, "dark"]]) test(`the preview of cells and of a slide, and the evidence they open, fit ${width}px in the ${scheme} theme and pass accessibility checks`, async t => {
  const page = await answered(t, "- The amounts sum to 9,999,975,000 [S1 Transactions!C2:C200001]\n- A payment in the middle of the year went to Roads [S1 Transactions!C40000]\n- Thank the picking crews first [S2 s1]", { width, height: 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const check = async name => {
    assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), [], name);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, name);
    if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/document-citations-${name}-${width}-${scheme}.png` });
  };
  for (const [i, name] of [[0, "cells"], [1, "unsent"], [2, "slide"]]) {
    await page.locator(".chat-a .citation").nth(i).hover();
    await page.locator("#quotePreview .quote-verdict").waitFor();
    const box = await page.locator("#quotePreview").boundingBox();
    assert.ok(box.x >= 0 && box.x + box.width <= width, `${name}: ${JSON.stringify(box)}`);
    await check("preview-" + name);
  }
  for (const [i, name] of [[0, "cells"], [2, "slide"]]) {
    await page.locator("#tabSummary").click();
    await page.locator(".chat-a .citation").nth(i).click();
    await page.locator("#evidencePreview").waitFor();
    await check("evidence-" + name);
  }
});
