// EPUB books and OpenDocument files in the panel, unpacked by the browser's own inflater and read with its own parser and Turndown:
// added to a workspace or attached to a question, what reaches the model is the book's chapters and the document's, workbook's or
// deck's text, never the ZIP's bytes; nothing a file names (pictures, styles, fonts, scripts, frames, objects, linked sections or data)
// is requested; the sources survive a workspace file; and reading a long chapter or a large content.xml leaves the panel free to paint.
// Expected text comes from the generators (worked by hand there: SALTMARSH.chapters, MEMO.markdown, budgetDigest, ORCHARD.markdown).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const harness = require("./harness.cjs");
const office = require("../fixtures/office/make-office.cjs");
const sheets = require("../fixtures/office/make-sheets.cjs");
const slides = require("../fixtures/office/make-slides.cjs");
const books = require("../fixtures/office/make-books.cjs");
const odf = require("../fixtures/office/make-odf.cjs");

const FIXTURES = resolve(__dirname, "../fixtures/office"), fixture = name => readFileSync(resolve(FIXTURES, name)), EPUB = "application/epub+zip";
// what was sent to the model as text: every message, or the user's only (the sources and the questions)
const sent = (page, role) => page.evaluate(role => testRequests.flatMap(r => r.body.messages.filter(m => !role || m.role === role))
  .map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n"), role);
const BOOK = books.bookPages(books.SALTMARSH.chapters).map(p => p.text).join("\n\n");
const MEMO_ODT = office.MEMO.markdown.replace("4 tracked changes", "5 tracked changes").replace(/^- Odile Brask, 2026-11-07: moved .*$/m, odf.MEMO_ODT_CHANGES.join("\n"));
const ORCHARD_ODP = slides.ORCHARD.markdown.replace(/Chart “Tonnes per month”[^]*?Nov: 333/, odf.ORCHARD_ODP_CHART);
const meta = { title: "Remote things", creator: "Ann Lee", modified: "2026-01-02T00:00:00" };
// A text and a workbook that name remote things in the ways OpenDocument can: a linked picture, a linked section, a linked object, a
// plugin, a floating frame, a form, a link, a background picture and a fill picture in its styles, a sheet linked to another file
const REMOTE_ODT = office.zip(odf.odfParts("odt", { meta, body: "<office:text>" +
  odf.p(`Before ${odf.frame(odf.image("http://img.remote.test/a.png"), { descr: "A remote picture" })}`) +
  `<text:section text:name="Linked"><text:section-source xlink:href="http://section.remote.test/s.odt" text:filter-name="writer8"/>${odf.p("Text kept in the file.")}</text:section>` +
  odf.p(`${odf.frame('<draw:object xlink:href="http://object.remote.test/o.ods" xlink:type="simple"/>')}Object after`) + odf.p('<text:a xlink:type="simple" xlink:href="http://link.remote.test/">a link</text:a>') +
  odf.p(odf.frame('<draw:plugin xlink:href="http://plugin.remote.test/p.swf" draw:mime-type="application/x-shockwave-flash"/>')) + odf.p(odf.frame('<draw:floating-frame xlink:href="http://frame.remote.test/"/>')) +
  '<office:forms><form:form xmlns:form="urn:oasis:names:tc:opendocument:xmlns:form:1.0" xlink:href="http://form.remote.test/"/></office:forms></office:text>',
  styles: '<office:styles><style:style style:name="Bg" style:family="paragraph"><style:paragraph-properties><style:background-image xlink:href="http://bg.remote.test/b.png" xlink:type="simple"/></style:paragraph-properties></style:style>' +
    '<draw:fill-image draw:name="F" xlink:href="http://fill.remote.test/f.png"/></office:styles>' }));
const REMOTE_ODS = office.zip(odf.odfParts("ods", { meta, body: '<office:spreadsheet><table:table table:name="Linked"><table:table-source xlink:href="http://data.remote.test/d.ods" table:mode="copy-all"/>' +
  `<table:table-row>${odf.cell("Name")}${odf.cell("Value")}</table:table-row><table:table-row>${odf.cell("kept")}<table:table-cell office:value-type="float" office:value="4"><text:p>4</text:p></table:table-cell></table:table-row></table:table></office:spreadsheet>` }));

test("books and OpenDocument files added to a workspace reach the model as their text, and nothing they name is fetched", async t => {
  const page = await harness.openPanel(t), requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.locator("#workspaceFiles").setInputFiles([
    { name: "saltmarsh.epub", mimeType: EPUB, buffer: fixture("saltmarsh.epub") }, { name: "memo.odt", mimeType: odf.MIME.odt, buffer: fixture("memo.odt") },
    { name: "ledger.ods", mimeType: odf.MIME.ods, buffer: fixture("ledger.ods") }, { name: "orchard.odp", mimeType: odf.MIME.odp, buffer: fixture("orchard.odp") },
    { name: "remote.odt", mimeType: odf.MIME.odt, buffer: REMOTE_ODT }, { name: "remote.ods", mimeType: "", buffer: REMOTE_ODS },
  ]);
  await page.waitForFunction(() => workspace.sources.length === 6);
  await page.evaluate(() => Promise.all(workspace.sources.map(s => prepareSource(s, new AbortController().signal))));
  assert.deepEqual(requests, [], "no request while the files are read");
  await page.evaluate(() => runWorkspace());
  assert.deepEqual(requests.filter(url => !url.startsWith(harness.origin + "/icons/") && url !== "http://model.test/metrics"), [], "nothing the files name, then or later");
  const sources = await page.evaluate(() => workspace.sources.map(s => ({ status: s.status, kind: s.kind, format: s.format, title: s.title, byline: s.byline, published: s.published ?? null, modified: s.modified,
    pageUnit: s.pageUnit ?? null, totalPages: s.totalPages ?? null, readNotes: s.readNotes, text: s.text })));
  assert.deepEqual(sources.map(({ text, ...s }) => s), [
    { status: "ready", kind: "book", format: "epub", title: books.SALTMARSH.title, byline: "Ione Vashti, Corran Tull", published: "2019-04-02", modified: "2026-11-20", pageUnit: "ch", totalPages: 5, readNotes: books.SALTMARSH.readNotes },
    { status: "ready", kind: "document", format: "odt", title: office.MEMO.title, byline: office.MEMO.creator, published: null, modified: "2026-11-30", pageUnit: null, totalPages: null,
      readNotes: ["2 comments", "5 tracked changes (text shown accepted)", "1 image not read", "1 chart not read", "numbered lists shown as bullets", "equations shown as plain text", "headers and footers skipped"] },
    { status: "ready", kind: "spreadsheet", format: "ods", title: "Department budget 2026", byline: "Wenna Strand", published: null, modified: "2026-11-30", pageUnit: null, totalPages: null,
      readNotes: ["Workbook", "3 sheets (1 hidden)", "“Transactions”: 35 of 1,000 rows sent, statistics over all", "11 formulas", "2 notes", "1 chart read as data"] },
    { status: "ready", kind: "slides", format: "odp", title: slides.ORCHARD.title, byline: slides.ORCHARD.creator, published: null, modified: "2026-12-02", pageUnit: "s", totalPages: 7, readNotes: slides.ORCHARD.readNotes },
    { status: "ready", kind: "document", format: "odt", title: "Remote things", byline: "Ann Lee", published: null, modified: "2026-01-02", pageUnit: null, totalPages: null, readNotes: ["1 embedded object not read"] },
    { status: "ready", kind: "spreadsheet", format: "ods", title: "Remote things", byline: "Ann Lee", published: null, modified: "2026-01-02", pageUnit: null, totalPages: null, readNotes: ["Workbook", "1 sheet"] },
  ]);
  // the book's Markdown is htmlToMarkdown's, as worked by hand in make-books.cjs: &nbsp;, &mdash; and the unclosed <br> included
  assert.deepEqual(sources.slice(0, 4).map(s => s.text), [BOOK, MEMO_ODT, sheets.budgetDigest(1000, "ledger.ods", true), ORCHARD_ODP]);
  assert.equal(sources[4].text, "Before [image: A remote picture]\n\nText kept in the file.\n\nObject after\n\n[a link](http://link.remote.test/)");
  assert.equal(sources[5].text, "Workbook remote.ods · 1 sheet · modified 2026-01-02 by Ann Lee\n\n## Sheet “Linked” · A1:B2 · 1 row · sent in full\n| Row | A: Name | B: Value |\n|---|---|---|\n| 2 | kept | 4 |");
  await page.locator("#tabSources").click();
  assert.deepEqual(await page.locator(".source-card strong").allTextContents(), [books.SALTMARSH.title, office.MEMO.title, "Department budget 2026", slides.ORCHARD.title, "Remote things", "Remote things"].map((t, i) => `[S${i + 1}] ${t}`));
  assert.deepEqual(await page.locator(".source-card .source-status").evaluateAll(cards => cards.map(c => c.dataset.status)), Array(6).fill("ready"));
  const text = await sent(page, "user");
  for (const phrase of ["Cite chapters as [S1 ch2].", "## Chapter 4: Signals", "She wrote in her log:  \nWind north-east", "Cape\u00a0Fell", "| 1851 | Abel Quell |",
    "inserted “Lighting is out of scope.” in “Scope: Lighting is out of scope.”", "Formulas: F3:F7 = SUM(B3:E3), copied down", "## Slide 6: Backup: cold store costs (hidden)", "- 2026: Aug: 280; Sep: 575; Oct: 1062; Nov: 333"])
    assert.ok(text.includes(phrase), phrase);
  assert.doesNotMatch(text, /PK\u0003\u0004|PK\\u0003\\u0004|META-INF|content\.xml|mimetype|<\/?(p|img|section|aside|table|script|style|link)\b/);
  assert.doesNotMatch(text.replace(/http:\/\/(link|register)\.remote\.test\/\w*/g, ""), /remote\.test/);
});

test("a book or an OpenDocument file attached to a question reaches the model as its text", async t => {
  const page = await harness.openPanel(t);
  await page.evaluate(() => summarize("auto"));
  await page.locator("#filePick").setInputFiles([{ name: "saltmarsh.epub", mimeType: EPUB, buffer: fixture("saltmarsh.epub") }, { name: "orchard.odp", mimeType: odf.MIME.odp, buffer: fixture("orchard.odp") }]);
  await page.waitForFunction(() => attachments.length === 2 && !workspace.pendingAttachments);
  assert.deepEqual(await page.evaluate(() => attachments.map(a => [a.name, a.kind, a.text])), [["saltmarsh.epub", "book", BOOK], ["orchard.odp", "slides", ORCHARD_ODP]]);
  await page.locator("#chatInput").fill("When was the jetty rebuilt?");
  await page.evaluate(() => sendFollowUp());
  const last = await page.evaluate(() => JSON.stringify(testRequests.at(-1).body.messages));
  assert.ok(last.includes("The jetty was rebuilt in 1902.") && last.includes("Speaker notes: October was the peak month."), last.slice(0, 400));
});

// A workspace file carries only the text and numbers these sources hold (portable.js): a book and the three OpenDocument kinds come back
// as they went, chapters, slides, sheets, outline and notes included
test("a book and OpenDocument sources survive a workspace file", async t => {
  const page = await harness.openPanel(t);
  await page.locator("#workspaceFiles").setInputFiles(["saltmarsh.epub", "memo.odt", "ledger.ods", "orchard.odp"].map(name => ({ name, mimeType: "", buffer: fixture(name) })));
  await page.waitForFunction(() => workspace.sources.length === 4);
  await page.evaluate(() => Promise.all(workspace.sources.map(s => prepareSource(s, new AbortController().signal))));
  const fields = ["kind", "format", "title", "byline", "published", "modified", "text", "totalChars", "pageUnit", "totalPages", "pages", "outline", "readNotes", "sheets"];
  const pick = list => list.map(s => Object.fromEntries(fields.map(f => [f, s[f] ?? null])));
  const before = await page.evaluate(() => workspace.sources.map(s => ({ ...s })));
  const file = await page.evaluate(async () => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) }));
  assert.equal(await page.evaluate(text => importWorkspace(text).then(() => "imported", e => e.message), file), "imported");
  const after = await page.evaluate(() => workspace.sources.map(s => ({ ...s, imported: s.imported })));
  assert.deepEqual(pick(after), pick(before));
  assert.ok(after.every(s => s.imported));
});

// One chapter of 5 MB (paragraphs, a list of 3,000 items and a table of 3,000 rows, which are cut into pieces between their items and
// rows), a text whose content.xml is 20 MB of paragraphs marked up as LibreOffice marks up text (a style around each word) and tables,
// and a workbook of 60,000 rows (a content.xml of about 25 MB). The Long Tasks API reports any task of 50 ms or more.
test("reading a 5 MB chapter or a 20 MB content.xml never holds the page for 50 ms", async t => {
  const page = await harness.openPanel(t);
  const para = i => `<p>Paragraph ${i} of the long chapter, with <em>a few words</em> set apart and a <a href="https://example.test/${i}">link</a> to a page on the web.</p>`;
  const paraMd = i => `Paragraph ${i} of the long chapter, with *a few words* set apart and a [link](https://example.test/${i}) to a page on the web.`;
  const half = 17000, ids = Array.from({ length: 3000 }, (_, i) => i);
  const body = `<section><h1>Long</h1>${Array.from({ length: half }, (_, i) => para(i)).join("")}<ul>${ids.map(i => `<li>Item ${i}</li>`).join("")}</ul>` +
    `<table><tr><td>Name</td><td>Value</td></tr>${ids.map(i => `<tr><td>r${i}</td><td>${i}</td></tr>`).join("")}</table>${Array.from({ length: half }, (_, i) => para(half + i)).join("")}</section>`;
  const chapter = books.chapter("Long", body), book = office.zip(books.bookParts({ title: "Long", items: [books.xhtml("c1", "Text/long.xhtml", chapter)], spine: ["c1"] }));
  // the chapter as htmlToMarkdown makes it of the whole: its heading, the paragraphs, the list, the table with its first row as header
  const expected = ["## Chapter 1: Long", "# Long", ...Array.from({ length: half }, (_, i) => paraMd(i)), ids.map(i => `-   Item ${i}`).join("\n"),
    ["| Name | Value |", "| --- | --- |", ...ids.map(i => `| r${i} | ${i} |`)].join("\n"), ...Array.from({ length: half }, (_, i) => paraMd(half + i))].join("\n\n");
  const span = '<text:span text:style-name="T1">word </text:span>', row = `<table:table-row>${odf.cell("cell")}${odf.cell("value")}</table:table-row>`;
  const textParts = odf.odfParts("odt", { meta, automatic: '<style:style style:name="T1" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>',
    body: `<office:text>${(`<text:p text:style-name="P1">${span.repeat(12)}</text:p>`.repeat(100) + `<table:table table:name="T">${row.repeat(50)}</table:table>`).repeat(300)}</office:text>` }), text = office.zip(textParts);
  const P = Array(12).fill("word").join(" "), T = ["| cell | value |", "|---|---|", ...Array(49).fill("| cell | value |")].join("\n");
  const textMd = Array.from({ length: 300 }, () => [...Array(100).fill(P), T]).flat().join("\n\n");
  const workbookParts = odf.budgetOdsParts(60000), workbook = office.zip(workbookParts), mb = xml => +(Buffer.byteLength(xml) / 2 ** 20).toFixed(1);
  for (const [path, bytes] of [["/long.epub", book], ["/large.odt", text], ["/large.ods", workbook]]) await page.route(harness.origin + path, route => route.fulfill({ body: bytes, contentType: "application/octet-stream" }));
  const result = await page.evaluate(async () => {
    const files = await Promise.all(["/long.epub", "/large.odt", "/large.ods"].map(async path => (await fetch(path)).blob()));
    const tasks = [], ms = [], out = [];
    new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => Math.round(e.duration)))).observe({ type: "longtask" });
    for (const [i, name] of ["long.epub", "large.odt", "large.ods"].entries()) { const started = performance.now(); out.push((await readDocumentFile(files[i], name)).text); ms.push(Math.round(performance.now() - started)); }
    await new Promise(resolve => setTimeout(resolve, 200)); // the observer reports after the task
    return { tasks, ms, out };
  });
  const sizes = { chapterMB: mb(chapter), odtContentMB: mb(textParts["content.xml"]), odsContentMB: mb(workbookParts["content.xml"]) };
  console.log(JSON.stringify({ tasks: result.tasks, epubMs: result.ms[0], odtMs: result.ms[1], odsMs: result.ms[2], ...sizes, epubKB: Math.round(book.length / 1024), odtKB: Math.round(text.length / 1024), odsKB: Math.round(workbook.length / 1024) }));
  if (process.env.TEST_BUDGETS) assert.deepEqual(result.tasks, [], "tasks of 50 ms or more while reading");
  // the table was cut into pieces, each of which starts with the header row again; with those repeats taken out it is the one table
  let first = true;
  const headers = result.out[0].split("\n\n| Name | Value |\n| --- | --- |\n").length - 1, joined = result.out[0].replace(/\n\n\| Name \| Value \|\n\| --- \| --- \|\n/g, m => first ? (first = false, m) : "\n");
  assert.ok(headers > 1, String(headers));
  assert.equal(joined, expected);
  assert.equal(result.out[1], textMd);
  assert.equal(result.out[2], sheets.budgetDigest(60000, "large.ods", true));
});
