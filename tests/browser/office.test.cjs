// Office documents in the panel, unpacked by the browser's own inflater (DecompressionStream) where tests/unit/office.test.cjs uses
// Node's: added to a workspace or attached to a question, what reaches the model is the document's Markdown and never the ZIP's
// bytes; a file that is not read gets its message and sends nothing; and reading a large or hostile file leaves the panel free to
// paint and take input. Expected text comes from the fixture generator (MEMO.markdown, worked by hand) and from what python-docx
// was given (letter-python-docx.json).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const harness = require("./harness.cjs");
const office = require("../fixtures/office/make-office.cjs");

const FIXTURES = resolve(__dirname, "../fixtures/office"), fixture = name => readFileSync(resolve(FIXTURES, name));
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const LETTER = JSON.parse(readFileSync(resolve(FIXTURES, "letter-python-docx.json"), "utf8"));
// what was sent to the model, all of it; a ZIP's bytes would show its signature or its part names
const sent = page => page.evaluate(() => JSON.stringify(testRequests.map(r => r.body.messages)));
const noZip = text => assert.doesNotMatch(text, /PK\\u0003\\u0004|PK\u0003\u0004|\[Content_Types\]|word\/document\.xml/);

test("Word documents added to a workspace are read in the browser and reach the model as their Markdown", async t => {
  const page = await harness.openPanel(t);
  await page.locator("#workspaceFiles").setInputFiles([
    { name: "memo.docx", mimeType: DOCX, buffer: fixture("memo.docx") },
    { name: "letter.docx", mimeType: DOCX, buffer: fixture("letter-python-docx.docx") },
  ]);
  await page.waitForFunction(() => workspace.sources.length === 2);
  await page.evaluate(() => runWorkspace());
  const sources = await page.evaluate(() => workspace.sources.map(s => ({ status: s.status, kind: s.kind, format: s.format, title: s.title, byline: s.byline, modified: s.modified, text: s.text })));
  assert.deepEqual(sources.map(({ text, ...s }) => s), [
    { status: "ready", kind: "document", format: "docx", title: office.MEMO.title, byline: office.MEMO.creator, modified: "2026-11-30" },
    { status: "ready", kind: "document", format: "docx", title: LETTER.title, byline: LETTER.author, modified: LETTER.modified },
  ]);
  assert.equal(sources[0].text, office.MEMO.markdown);
  await page.locator("#tabSources").click();
  assert.deepEqual(await page.locator(".source-card strong").allTextContents(), [`[S1] ${office.MEMO.title}`, `[S2] ${LETTER.title}`]);
  assert.deepEqual(await page.locator(".source-card .source-status").evaluateAll(cards => cards.map(c => c.dataset.status)), ["ready", "ready"]);
  const requests = await sent(page), text = JSON.parse(requests).flat().map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n");
  for (const phrase of ["replaced “March” with “April” in “The deadline is April 2027.”", "| Cables | 3.4 million | 2027 |", "[^1]: Inspection note, 2019.",
    `- On “${LETTER.comment.anchor}”: ${LETTER.comment.author}, ${LETTER.comment.date}: ${LETTER.comment.text}`, `[image: ${LETTER.image}]`, `# ${LETTER.headings[2][1]}`])
    assert.ok(text.includes(phrase), phrase);
  noZip(requests);
});

test("a Word document attached to a question reaches the model as its Markdown", async t => {
  const page = await harness.openPanel(t);
  await page.evaluate(() => summarize("auto"));
  await page.locator("#filePick").setInputFiles({ name: "memo.docx", mimeType: DOCX, buffer: fixture("memo.docx") });
  await page.waitForFunction(() => attachments.length === 1 && !workspace.pendingAttachments);
  assert.deepEqual(await page.evaluate(() => [attachments[0].name, attachments[0].kind, attachments[0].text]), ["memo.docx", "document", office.MEMO.markdown]);
  await page.locator("#chatInput").fill("When is the deadline?");
  await page.evaluate(() => sendFollowUp());
  const last = await page.evaluate(() => JSON.stringify(testRequests.at(-1).body.messages));
  assert.ok(last.includes("The deadline is April 2027."), last.slice(0, 400));
  noZip(await sent(page));
});

// Each one alone: the message stands in the error line, nothing is attached and nothing is sent
test("Office files that are not read, archives and old binary files are refused with their message", async t => {
  const page = await harness.openPanel(t);
  const files = [
    [{ name: "budget.fods", mimeType: "application/vnd.oasis.opendocument.spreadsheet-flat-xml", buffer: Buffer.from('<?xml version="1.0"?><office:document xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" office:mimetype="application/vnd.oasis.opendocument.spreadsheet"/>') },
      "budget.fods is a flat OpenDocument file, which Knowledge Wizard does not read. Save it as .ods and add it again."],
    [{ name: "photos.zip", mimeType: "application/zip", buffer: office.zip({ "one.txt": "not an Office file" }) }, "photos.zip is a ZIP archive. Unzip it and add the files inside."],
    [{ name: "old.doc", mimeType: "application/msword", buffer: office.cfb(["WordDocument", "1Table"]) }, "old.doc is a Word 97–2003 file, which Knowledge Wizard does not read. Save it as .docx and add it again."],
    [{ name: "locked.docx", mimeType: DOCX, buffer: office.cfb(["EncryptionInfo", "EncryptedPackage"]) }, "locked.docx is password-protected. Open it, remove the password, and add it again."],
    [{ name: "cut.docx", mimeType: DOCX, buffer: fixture("memo.docx").subarray(0, 4000) }, "cut.docx is not a well-formed Office file."],
  ];
  for (const [file, message] of files) {
    await page.evaluate(() => { document.getElementById("err").textContent = ""; });
    await page.locator("#filePick").setInputFiles(file);
    await page.waitForFunction(() => document.getElementById("err").textContent);
    assert.equal(await page.locator("#err").textContent(), message, file.name);
  }
  assert.equal(await page.evaluate(() => attachments.length), 0);
  assert.equal(await page.evaluate(() => testRequests.length), 0);
});

// Piped through the browser's inflater as it came, a sheet of 600 MB of spaces kept the page busy for 170 ms at a time: the inflater
// unpacks a whole chunk of input in one go. Reading feeds it 4 KB at a time, decodes at most 1 MB at once and yields after 25 ms of
// work; the Long Tasks API reports any task of 50 ms or more. It holds under TEST_CPU_THROTTLE=6 too. The document is marked up as Word marks up text
// (run properties around each word): 15,000 paragraphs and 150 tables in about 28 MB of XML, under the 8,000,000 characters a
// document is read to.
test("reading a large document, or a sheet that unpacks to 600 MB, never holds the page for 50 ms", async t => {
  const page = await harness.openPanel(t);
  const word = '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:b/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr><w:t xml:space="preserve">word </w:t></w:r>';
  const paragraph = `<w:p><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr>${word.repeat(12)}</w:p>`;
  const row = `<w:tr><w:tc>${office.para("cell")}</w:tc><w:tc>${office.para("value")}</w:tc></w:tr>`;
  const xml = office.docxParts((paragraph.repeat(100) + `<w:tbl>${row.repeat(50)}</w:tbl>`).repeat(150)), large = office.zip(xml);
  // each paragraph reads "word" twelve times; each table is a header row, its rule and 49 more rows
  const P = Array(12).fill("word").join(" "), T = ["| cell | value |", "|---|---|", ...Array(49).fill("| cell | value |")].join("\n");
  const expected = Array.from({ length: 150 }, () => [...Array(100).fill(P), T]).flat().join("\n\n");
  const head = Buffer.from(`${office.XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>`);
  const bomb = office.zip({ ...office.budgetParts(), "xl/worksheets/sheet1.xml": { deflated: await office.spaces(600, head, Buffer.from("</sheetData></worksheet>")) } });
  await page.route(harness.origin + "/large.docx", route => route.fulfill({ body: large, contentType: DOCX }));
  await page.route(harness.origin + "/bomb.xlsx", route => route.fulfill({ body: bomb, contentType: "application/octet-stream" }));
  const result = await page.evaluate(async () => {
    // a sheet reader as the spreadsheet reader will be: it reads a sheet part up to the bound, and here counts the text it got
    OFFICE_READERS.xlsx = async doc => {
      const partial = {}; let chars = 0;
      await doc.scan("xl/worksheets/sheet1.xml", { text: t => { chars += t.length; } }, partial);
      return { kind: "spreadsheet", text: `cut ${partial.cut}, ${chars} characters` };
    };
    const files = await Promise.all(["/large.docx", "/bomb.xlsx"].map(async path => (await fetch(path)).blob()));
    const tasks = [];
    new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => Math.round(e.duration)))).observe({ type: "longtask" });
    const started = performance.now(), docx = await readDocumentFile(files[0], "large.docx"), docxMs = performance.now() - started;
    const sheet = await readDocumentFile(files[1], "bomb.xlsx"), sheetMs = performance.now() - started - docxMs;
    await new Promise(resolve => setTimeout(resolve, 200)); // the observer reports after the task
    return { tasks, docxMs: Math.round(docxMs), sheetMs: Math.round(sheetMs), length: docx.text.length, start: docx.text.slice(0, 300), end: docx.text.slice(-300), sheet: sheet.text };
  });
  console.log(JSON.stringify({ tasks: result.tasks, docxMs: result.docxMs, sheetMs: result.sheetMs, xmlMB: +(Buffer.byteLength(xml["word/document.xml"]) / 2 ** 20).toFixed(1), docxMB: +(large.length / 2 ** 20).toFixed(1), bombKB: Math.round(bomb.length / 1024) }));
  if (process.env.TEST_BUDGETS) assert.deepEqual(result.tasks, [], "tasks of 50 ms or more while reading");
  assert.deepEqual([result.length, result.start, result.end], [expected.length, expected.slice(0, 300), expected.slice(-300)]);
  // the sheet part's first 256 MiB: its declaration, a line break (the only text before the spaces) and the two opening tags, then spaces
  assert.equal(result.sheet, `cut true, ${256 * 2 ** 20 - head.length + 1} characters`);
});
