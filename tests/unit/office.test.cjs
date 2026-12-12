// Office documents read from their bytes (office.js, docx.js): the ZIP container, the XML scanner, what a file is and the message
// when it cannot be read, the bounds that keep a hostile file from taking the panel down, and Word documents. These run on Node's
// inflater; tests/browser/office.test.cjs reads the same files with the browser's. Every expected value comes from what the
// generator (tests/fixtures/office/make-office.cjs) or python-docx was given, worked by hand below, or from the message the
// reader promises the user.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const v8 = require("node:v8");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const office = require("../fixtures/office/make-office.cjs");
const { panel } = require("./loader.cjs");

const src = require("../src.cjs"), FIXTURES = resolve(__dirname, "../fixtures/office");
const MiB = 2 ** 20;

// office.js and docx.js alone, with what a browser gives them and nothing that reaches a network: no fetch, no XMLHttpRequest. A
// reader that tried to load anything would fail here.
function reader(globals = {}) {
  const ctx = vm.createContext({ Blob, File, DecompressionStream, TextDecoder, MessageChannel, performance, URL, console, ...globals });
  for (const file of ["office.js", "docx.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return { ctx, run: code => vm.runInContext(code, ctx) };
}
// the source as this file's own objects (the reader's come from its own context), so that deepEqual compares values
const read = (bytes, name, { signal, globals } = {}) => reader(globals).run("readDocumentFile")(new Blob([bytes]), name, signal).then(s => s && structuredClone(s));
const refused = (bytes, name, options) => read(bytes, name, options).then(() => "read", e => e.message);

const MEMO_TEXT = office.MEMO.markdown;
// budget.xlsx and a two-line CSV as the spreadsheet reader (sheets.js) gives them: in each, row 1 is the header (two cells, both
// text), and 4000000 under the General format is the number as stored
const BUDGET_TEXT = "Workbook budget.xlsx · 1 sheet\n\n## Sheet “Summary” · A1:B2 · 1 row · sent in full\n| Row | A: Department | B: Total |\n|---|---|---|\n| 2 | Bridges | 4000000 |";
const CSV_TEXT = "CSV data.csv · separated by ,\n\n## Sheet “data” · A1:B2 · 1 row · sent in full\n| Row | A: a | B: b |\n|---|---|---|\n| 2 | 1 | 2 |";

test("a Word document reads as Markdown with its notes, comments and tracked changes listed at the end", async () => {
  const source = await read(readFileSync(resolve(FIXTURES, "memo.docx")), "memo.docx");
  assert.equal(source.text, MEMO_TEXT);
  const headings = [["Larch Lane footbridge: decision memo", 1], ["Background", 1], ["Costs", 2], ["Decision", 1], ["Open questions", 3]];
  assert.deepEqual(source.outline, headings.map(([title, level]) => ({ title, level, at: MEMO_TEXT.indexOf("# " + title) - level + 1 })));
  assert.deepEqual({ ...source, text: undefined, outline: undefined }, {
    kind: "document", format: "docx", title: office.MEMO.title, byline: office.MEMO.creator, modified: "2026-11-30", totalChars: MEMO_TEXT.length, text: undefined, outline: undefined,
    readNotes: ["2 comments", "4 tracked changes (text shown accepted)", "1 image not read", "1 chart not read", "numbered lists shown as bullets", "equations shown as plain text", "headers and footers skipped"],
  });
  for (const absent of ["CONFIDENTIAL DRAFT", " PAGE ", "javascript:", "Memo.dotx"]) assert.ok(!source.text.includes(absent), absent);
});

test("a chart in a document is given to the chart reader when one is registered, after the paragraph that holds it", async () => {
  const { run } = reader();
  run(`OFFICE_READERS.chart = async (doc, part) => "Chart from " + part + ": " + doc.part(part).size + " bytes"`);
  const source = await run("readDocumentFile")(new Blob([readFileSync(resolve(FIXTURES, "memo.docx"))]), "memo.docx");
  const chartXml = office.memoParts()["word/charts/chart1.xml"];
  assert.ok(source.text.includes(`Load test results [chart: Load by cable]\n\nChart from word/charts/chart1.xml: ${Buffer.byteLength(chartXml)} bytes\n\n## Costs`), source.text);
  assert.deepEqual([...source.readNotes].filter(n => /chart/.test(n)), ["1 chart read as data"]);
});

// python-docx writes the parts its own way (its own style IDs, List Bullet and List Number through numbering in the styles, a
// gridSpan for the merged row, comments through its API). The expected text is built from what the script was given.
test("a Word document from another writer reads the same way", async () => {
  const c = JSON.parse(readFileSync(resolve(FIXTURES, "letter-python-docx.json"), "utf8"));
  const source = await read(readFileSync(resolve(FIXTURES, "letter-python-docx.docx")), "letter.docx");
  const [header, ...rows] = c.table;
  const expected = ["Document notes: 1 comment: listed at the end.", `# ${c.title}`, `# ${c.headings[0][1]}`, c.paragraphs[0], `## ${c.headings[1][1]}`, c.paragraphs[1],
    [...c.bullets, ...c.numbered].map(item => "- " + item).join("\n"), `# ${c.headings[2][1]}`,
    [`| ${header.join(" | ")} |`, "|---|---|---|", ...rows.map(r => `| ${r.join(" | ")} |`), `| ${c.merged} |  |  |`].join("\n"),
    `[image: ${c.image}]`, `## Comments\n\n- On “${c.comment.anchor}”: ${c.comment.author}, ${c.comment.date}: ${c.comment.text}`].join("\n\n");
  assert.equal(source.text, expected);
  assert.deepEqual([source.title, source.byline, source.modified, source.format, source.kind], [c.title, c.author, c.modified, "docx", "document"]);
  assert.deepEqual(source.readNotes, ["1 comment", "numbered lists shown as bullets"]);
});

// What each file is, by its bytes: a package's main part content type, a ZIP's mimetype, a compound file's directory
test("files of the other Office formats, archives and old binary files get a plain message; text files are left to their present path", async () => {
  const zipOf = parts => office.zip(parts);
  const files = [
    [readFileSync(resolve(FIXTURES, "budget.xlsx")), "budget.xlsx", "budget.xlsx is an Excel workbook, which Knowledge Wizard does not read."],
    [readFileSync(resolve(FIXTURES, "deck.pptx")), "deck.pptx", "deck.pptx is a PowerPoint presentation, which Knowledge Wizard does not read."],
    [zipOf({ mimetype: { data: "application/epub+zip", stored: true }, "OEBPS/content.opf": "<package/>" }), "novel.epub", "novel.epub is an EPUB book, which Knowledge Wizard does not read."],
    [zipOf({ mimetype: { data: "application/vnd.oasis.opendocument.text", stored: true }, "content.xml": "<office:document-content/>" }), "notes.odt", "notes.odt is an OpenDocument text, which Knowledge Wizard does not read."],
    [zipOf({ "photos/one.txt": "not an Office file" }), "photos.zip", "photos.zip is a ZIP archive. Unzip it and add the files inside."],
    [zipOf({ ...office.memoParts(), "[Content_Types].xml": office.contentTypes({ "/word/document.xml": "application/vnd.ms-excel.sheet.binary.macroEnabled.main" }) }), "binary.xlsb", "binary.xlsb is an Office file of a kind Knowledge Wizard does not read."],
    [office.cfb(["WordDocument", "1Table", "\u0005SummaryInformation"]), "old.doc", "old.doc is a Word 97–2003 file, which Knowledge Wizard does not read. Save it as .docx and add it again."],
    [office.cfb(["EncryptionInfo", "EncryptedPackage", "\u0006DataSpaces"]), "locked.docx", "locked.docx is password-protected. Open it, remove the password, and add it again."],
  ];
  for (const [bytes, name, message] of files) assert.equal(await refused(bytes, name), message, name);
  for (const [text, name] of [["a,b\n1,2\n", "data.csv"], ["plain notes", "notes.txt"], ["{}", "book.ipynb"], ["<p>hi</p>", "page.html"]]) assert.equal(await read(Buffer.from(text), name), null, name);
});

test("a reader registered for a format is called with the opened file, without any change to office.js", async () => {
  const { run } = reader();
  run(`OFFICE_READERS.xlsx = async doc => ({ kind: "spreadsheet", text: [doc.name, doc.format, doc.main, doc.properties.title ?? "-"].join(" ") })`);
  const source = structuredClone(await run("readDocumentFile")(new Blob([readFileSync(resolve(FIXTURES, "budget.xlsx"))]), "budget.xlsx"));
  assert.deepEqual(source, { title: "budget.xlsx", format: "xlsx", kind: "spreadsheet", text: "budget.xlsx xlsx xl/workbook.xml -", totalChars: 34 });
  run(`OFFICE_READERS.csv = async doc => ({ kind: "spreadsheet", text: "rows of " + doc.name })`);
  assert.equal((await run("readDocumentFile")(new Blob(["a,b\n"], { type: "text/csv" }), "export")).text, "rows of export", "a text format by its type");
});

// A compound file names its program in the streams at its top: WordDocument, Workbook (Book in Excel 5), PowerPoint Document. An
// embedded object keeps its own streams inside a storage further down, so a Word file holding a workbook is still a Word file. The
// file's name does not decide: a Word file named .xls is a Word file. A compound file of none of them (an Outlook message here) gets
// the message of an Office file of another kind.
test("an Office file of 1997–2003 is named by the program its own directory shows", async () => {
  // entry `at` of cfb()'s directory sector (which starts at byte 1024) made a storage (type 1) whose child is the entry after it
  const nest = (bytes, at) => { const b = Buffer.from(bytes), e = 1024 + at * 128; b[e + 66] = 1; b.writeInt32LE(-1, e + 72); b.writeInt32LE(at + 1, e + 76); return b; };
  const word = "a Word 97–2003 file, which Knowledge Wizard does not read. Save it as .docx and add it again.";
  const excel = "an Excel 97–2003 file, which Knowledge Wizard does not read. Save it as .xlsx and add it again.";
  const files = [
    [office.cfb(["WordDocument", "1Table", "\u0005SummaryInformation"]), "old.doc", `old.doc is ${word}`],
    [office.cfb(["Workbook", "\u0005SummaryInformation"]), "old.xls", `old.xls is ${excel}`],
    [office.cfb(["Book"]), "excel5.xls", `excel5.xls is ${excel}`],
    [office.cfb(["PowerPoint Document", "Current User", "Pictures"]), "old.ppt", "old.ppt is a PowerPoint 97–2003 file, which Knowledge Wizard does not read. Save it as .pptx and add it again."],
    [office.cfb(["WordDocument", "1Table"]), "renamed.xls", `renamed.xls is ${word}`],
    [nest(office.cfb(["WordDocument", "ObjectPool", "Workbook"]), 2), "report.doc", `report.doc is ${word}`],
    [nest(office.cfb(["Workbook", "MBD0001A2B3", "WordDocument"]), 2), "budget.xls", `budget.xls is ${excel}`],
    [office.cfb(["__substg1.0_0037001F", "__properties_version1.0"]), "mail.msg", "mail.msg is an Office file of a kind Knowledge Wizard does not read."],
  ];
  for (const [bytes, name, message] of files) assert.equal(await refused(bytes, name), message, name);
});

// The bounds: a file is refused, or stopped, before it can hold the panel's memory or time, each with the message the user sees
test("hostile files are refused with their messages", async () => {
  const parts = office.docxParts(office.para("Plain text.")), xml = office.XML, W = office.W, body = office.docxParts;
  const memo = readFileSync(resolve(FIXTURES, "memo.docx"));
  // the three parts of a document and 9,998 more: 10,001 in the end record
  const many = Object.fromEntries(Array.from({ length: 9998 }, (_, i) => [`word/media/p${i}.txt`, { data: "x", stored: true }]));
  const bomb = await office.spaces(600, Buffer.from(xml + `<w:document ${W}><w:body>`), Buffer.from("</w:body></w:document>"));
  const lie = await office.spaces(2, Buffer.from(xml + `<w:document ${W}><w:body>`), Buffer.from("</w:body></w:document>"));
  const cases = [
    [Buffer.concat([memo, Buffer.alloc(140 * MiB - memo.length)]), "big.docx", "big.docx is 140 MB; Knowledge Wizard reads files up to 100 MB."],
    [office.zip({ ...parts, ...many }), "many.docx", "many.docx holds 10,001 parts, more than 10,000."],
    [office.zip({ ...parts, "word/document.xml": { deflated: bomb } }), "bomb.docx", "bomb.docx has a part that unpacks to more than 256 MB."],
    [office.zip({ ...parts, "word/document.xml": { deflated: lie, declared: 4096 } }), "liar.docx", "liar.docx is not a well-formed Office file."],
    [office.zip(body(`<!DOCTYPE w:document [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><w:p><w:r><w:t>&b;</w:t></w:r></w:p>`)), "entities.docx", "entities.docx is not a well-formed Office file."],
    [office.zip({ ...parts, "word/document.xml": parts["word/document.xml"].replace("?>", `?><!DOCTYPE w:document [<!ENTITY a "x">]>`) }), "doctype.docx", "doctype.docx is not a well-formed Office file."],
    [office.zip(body("<w:sdt><w:sdtContent>".repeat(5000) + office.para("deep") + "</w:sdtContent></w:sdt>".repeat(5000))), "deep.docx", "deep.docx is not a well-formed Office file."],
    [memo.subarray(0, Math.floor(memo.length / 2)), "cut.docx", "cut.docx is not a well-formed Office file."],
    [office.zip(body(`<w:p><w:r><w:t>unclosed`)), "open.docx", "open.docx is not a well-formed Office file."],
    [office.zip({ ...parts, "word/document.xml": { data: parts["word/document.xml"], flags: 1 } }), "zipcrypto.docx", "zipcrypto.docx is password-protected. Open it, remove the password, and add it again."],
    [office.zip({ ...parts, "word/document.xml": { data: parts["word/document.xml"], stored: true, method: 12 } }), "bzip.docx", "bzip.docx uses a compression the browser cannot unpack."],
  ];
  for (const [bytes, name, message] of cases) assert.equal(await refused(bytes, name), message, name);
});

test("a file that unpacks to more than 512 MB in all is refused once it passes that, though each part is under 256 MB", async () => {
  const parts = office.memoParts(), head = tag => Buffer.from(office.XML + `<w:${tag} ${office.W}>`), tail = tag => Buffer.from(`</w:${tag}>`);
  // the reader reads the styles, the numbering and the document: 200 + 200 + 200 MiB of spaces
  const [styles, numbering, document] = await Promise.all([["styles", "styles"], ["numbering", "numbering"], ["document", "document"]].map(([, tag]) => office.spaces(200, head(tag), tail(tag))));
  const wide = office.zip({ ...parts, "word/styles.xml": { deflated: styles }, "word/numbering.xml": { deflated: numbering }, "word/document.xml": { deflated: document } });
  assert.equal(await refused(wide, "wide.docx"), "wide.docx unpacks to more than 512 MB.");
});

test("a read that runs past 30 s stops with a message, and Stop ends it at once", async () => {
  const memo = readFileSync(resolve(FIXTURES, "memo.docx"));
  let now = 0;
  const clock = { now: () => (now += 1000) }; // each look at the clock is a second later: the first parts pass, a later one is over the limit
  assert.equal(await refused(memo, "slow.docx", { globals: { performance: clock } }), "Reading slow.docx took longer than 30 s and was stopped.");
  const stop = new AbortController();
  stop.abort();
  assert.equal(await read(memo, "memo.docx", { signal: stop.signal }).then(() => "read", e => e.name), "AbortError");
  const midway = new AbortController(), large = office.zip(office.docxParts(office.para("A long paragraph of the memo. ".repeat(40)).repeat(20000)));
  const reading = read(large, "large.docx", { signal: midway.signal }).then(() => "read", e => e.name);
  setTimeout(() => midway.abort(), 5);
  assert.equal(await reading, "AbortError");
});

// 9,000 paragraphs of 1,000 characters. Each body paragraph counts its length and the blank line after it: 1,002. The 7,984th brings
// the count to 7,999,968; the 7,985th would pass 8,000,000, and keeps what the 30 left hold (8,000,000 - 7,999,968 - 2 for its blank
// line), as a table row does: 7,984 × 1,000 + 30 + 7,984 × 2 = 7,999,998 characters in 7,985 paragraphs, and the note says the rest was
// not read. One paragraph of 9,000,000 characters keeps its first 7,999,998, where it used to keep none. One of
// "a" and 4,500,000 emoji, two UTF-16 units each from the second on, would end at its 7,999,998th unit, the first half of an emoji, so
// it keeps 7,999,997: "a" and 3,999,998 emoji.
test("a document longer than 8,000,000 characters is read up to them, with a note", async () => {
  const line = "x".repeat(999) + ".";
  const source = await read(office.zip(office.docxParts(office.para(line).repeat(9000))), "long.docx");
  assert.equal(source.text.length, 7999998);
  assert.equal(source.text.split("\n\n").length, 7985);
  assert.ok(source.text.endsWith(`\n\n${"x".repeat(30)}`));
  assert.deepEqual(source.readNotes, ["text past 8,000,000 characters not read"]);
  const one = await read(office.zip(office.docxParts(office.para("y".repeat(9000000)))), "one.docx");
  assert.deepEqual([one.text.length, one.readNotes], [7999998, ["text past 8,000,000 characters not read"]]);
  const emoji = await read(office.zip(office.docxParts(office.para("a" + "😀".repeat(4500000)))), "emoji.docx");
  assert.deepEqual([emoji.text.length, emoji.text.isWellFormed()], [7999997, true]);
});

// A paragraph cut at the limit gives up its end to the footnotes the first line promises (they are not cut away with
// the rest): "See note[^1]" and 9,000,000 y, then the footnote, "## Footnotes" and "[^1]: " and its 28 characters, 50 with the blank line
// before it. The text is cut so that it fits: 8,000,000 in all, the footnote whole at the end. A heading the limit cuts is in the
// outline titled as the text holds it, at 62: after the first line (46), a blank line, "See note[^1]" and another. The body ends where
// the footnote's 50 begin, at 7,999,950, so the heading line is 7,999,888 characters: "# " and 7,999,886 H (the outline's title
// too, not the title from before the cut, 96 longer).
test("a paragraph or heading cut at the limit leaves room for the footnotes the first line promises, and a cut heading is in the outline", async () => {
  const note = "The gauge was moved in 1911.", tail = `\n\n## Footnotes\n\n[^1]: ${note}`;
  const parts = body => ({ ...office.docxParts(`<w:p>${office.run("See note")}<w:r><w:footnoteReference w:id="2"/></w:r></w:p>${body}`), "word/_rels/document.xml.rels": office.rels([["rId5", "footnotes", "footnotes.xml"]]),
    "word/footnotes.xml": office.XML + `<w:footnotes ${office.W}><w:footnote w:id="2">${office.para(note)}</w:footnote></w:footnotes>` });
  const long = await read(office.zip(parts(office.para("y".repeat(9000000)))), "long-note.docx");
  assert.equal(long.text.length, 8000000);
  assert.ok(long.text.startsWith("Document notes: 1 footnote: listed at the end.\n\nSee note[^1]\n\nyyy") && long.text.endsWith("y" + tail), long.text.slice(-80));
  assert.deepEqual(long.readNotes, ["text past 8,000,000 characters not read"]);
  const heading = await read(office.zip(parts(`<w:p><w:pPr><w:outlineLvl w:val="0"/></w:pPr>${office.run("H".repeat(9000000))}</w:p>`)), "long-heading.docx");
  assert.ok(heading.text.endsWith("H" + tail), heading.text.slice(-80));
  assert.deepEqual(heading.outline.map(e => [e.title.length, e.level, e.at]), [[7999886, 1, 62]]);
  // a paragraph holding a code fence of its own, cut inside it: the cut closes the fence, in room kept for it, so the footnote is not code
  const br = "<w:r><w:br/></w:r>", fenced = await read(office.zip(parts(`<w:p>${office.run("```js")}${br}${office.run("c".repeat(9000000))}${br}${office.run("```")}</w:p>`)), "fence.docx");
  assert.deepEqual([fenced.text.length, (fenced.text.match(/^```/gm) || []).length, fenced.text.endsWith("c\n```" + tail)], [8000000, 2, true]);
  // fences as CommonMark reads them: a line that starts with inline code is no fence, so a cut between two such
  // lines adds nothing; a tilde fence the cut leaves open is closed with its own tildes
  const inline = await read(office.zip(parts(`<w:p>${office.run("```ls``` lists the files")}${br}${office.run("c".repeat(9000000))}${br}${office.run("```pwd``` prints the folder")}</w:p>`)), "inline.docx");
  assert.ok(inline.text.endsWith("c" + tail), inline.text.slice(-80));
  const tilde = await read(office.zip(parts(`<w:p>${office.run("~~~~ js")}${br}${office.run("c".repeat(9000000))}${br}${office.run("~~~~")}</w:p>`)), "tilde.docx");
  assert.deepEqual([tilde.text.length <= 8000000, tilde.text.endsWith("c\n~~~~" + tail)], [true, true], tilde.text.slice(-80));
  // Word holds code a line a paragraph: a fence opened in a paragraph of its own, then 9,000 code paragraphs of 1,000, is closed by the
  // cut too; a fence line followed by a no-break space closes nothing (CommonMark allows only spaces and tabs)
  const lines = `<w:p>${office.run("```")}</w:p>${office.para("c".repeat(1000)).repeat(9000)}<w:p>${office.run("```")}</w:p>`;
  const paragraphs = await read(office.zip(parts(lines)), "code-lines.docx");
  assert.deepEqual([paragraphs.text.length <= 8000000, paragraphs.text.endsWith("c\n```" + tail)], [true, true], paragraphs.text.slice(-80));
  const nbsp = await read(office.zip(parts(`<w:p>${office.run("```")}${br}${office.run("x")}${br}${office.run("```\u00a0")}${br}${office.run("c".repeat(9000000))}${br}${office.run("```")}</w:p>`)), "nbsp.docx");
  assert.deepEqual([nbsp.text.length <= 8000000, nbsp.text.endsWith("c\n```" + tail)], [true, true], nbsp.text.slice(-80));
  // a line ends at "\n" alone, as in Markdown: "```" after U+2028 within a paragraph's line opens no fence, so the cut adds none
  const separator = await read(office.zip(parts(`<w:p>${office.run("Intro\u2028```")}${br}${office.run("c".repeat(9000000))}</w:p>`)), "separator.docx");
  assert.ok(separator.text.endsWith("c" + tail), separator.text.slice(-80));
});

// A table of 9,000 rows of one cell of 1,000 characters. A row is "| " + 1,000 + " |", 1,004 characters, and the first has the rule
// under it ("|---|" on its own line), 1,010; each further row adds a line break and 1,004. The table and the blank line after it
// may take 8,000,000: after the first row's 1,010 and that blank line's 2, 7,998,988 are left, which is 7,959 more rows of 1,005
// (7,998,795). So 7,960 rows are kept whole, 7,999,805 characters on 7,961 lines, where the whole table used to be left out and the
// text was empty. The 7,961st keeps what the 193 left hold: a line break, "| " and " |" leave 188 of its cell, 7,999,998 in all.
test("a table longer than 8,000,000 characters keeps the rows that fit, and of the next what the room holds, with the note", async () => {
  const cell = "x".repeat(1000), row = `<w:tr><w:tc><w:p><w:r><w:t>${cell}</w:t></w:r></w:p></w:tc></w:tr>`;
  const source = await read(office.zip(office.docxParts(`<w:tbl>${row.repeat(9000)}</w:tbl>`)), "table.docx");
  assert.deepEqual([source.text.length, source.text.split("\n").length, source.readNotes], [7999998, 7962, ["text past 8,000,000 characters not read"]]);
  assert.ok(source.text.startsWith(`| ${cell} |\n|---|\n| ${cell} |\n`) && source.text.endsWith(`\n| ${cell} |\n| ${"x".repeat(188)} |`));
});

// A row past the room after rows that fit keeps its cells up to where the room ends, as a first row does (it used to
// keep none). A header of ten e takes "| " + 10 + " |" and "\n|---|", 20, which leaves 7,999,978; a line break, "| " and " |" leave
// 7,999,973 of a second row's 8,500,000 f: 7,999,998 in all. A cell of "a" and 5,000,000 pipes is "a" and 5,000,000 "\|" once escaped,
// a backslash at every odd place and a pipe at every even one. First row of a table: 7,999,998 - 3 for "| " ... " |" and 7 for the
// rule leave 7,999,988, whose last would be the backslash of the pipe at 7,999,988, so the cell keeps 7,999,987: "a" and 3,999,993
// pipes, 7,999,997 in all. Second row after "| h |\n|---|" (11): 7,999,987 - 1 - 4 leave 7,999,982, again a backslash cut from its
// pipe, so 7,999,981: "a" and 3,999,990 pipes, 7,999,997 in all.
test("a later row past the room keeps what the room holds, and a cell is never cut between a backslash and the pipe it escapes", async () => {
  const table = rows => `<w:tbl>${rows.map(cells => `<w:tr>${cells.map(t => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
  const later = await read(office.zip(office.docxParts(table([["e".repeat(10)], ["f".repeat(8500000)]]))), "later.docx");
  assert.ok(later.text === `| ${"e".repeat(10)} |\n|---|\n| ${"f".repeat(7999973)} |`, later.text.slice(-40));
  assert.deepEqual([later.text.length, later.readNotes], [7999998, ["text past 8,000,000 characters not read"]]);
  const pipes = "a" + "|".repeat(5000000), first = await read(office.zip(office.docxParts(table([[pipes]]))), "pipes.docx");
  assert.ok(first.text === `| a${"\\|".repeat(3999993)} |\n|---|`, first.text.slice(-40));
  const second = await read(office.zip(office.docxParts(table([["h"], [pipes]]))), "pipes2.docx");
  assert.ok(second.text === `| h |\n|---|\n| a${"\\|".repeat(3999990)} |`, second.text.slice(-40));
  assert.deepEqual([first.text.length, second.text.length], [7999997, 7999997]);
});

// A table of one row longer than 8,000,000 characters: three cells of 3,000,000 a, b and c. The table and the blank line after it may
// take 8,000,000, so 7,999,998 for the table. "|" opens the row and "\n|" the rule under it; each cell adds " " + its text + " |" to the
// row and "---|" to the rule, 7 characters besides its text. a and b take 3,000,007 each: 3 + 6,000,014 = 6,000,017, which leaves
// 1,999,981, so c keeps 1,999,981 - 7 = 1,999,974 characters: 7,999,998 in all, where the text used to be empty. Then a first cell "ab"
// and a second of 4,500,000 emoji (two UTF-16 units each): after "| ab |" and "\n|---|", 7,999,998 - 12 - 7 = 7,999,979 are left for
// it, which would end inside an emoji, so it keeps 7,999,978 units, 3,999,989 emoji: 6 + 1 + 7,999,978 + 2 + 10 = 7,999,997.
test("a table whose one row is longer than 8,000,000 characters keeps its cells up to where the room ends, with the note", async () => {
  const cells = texts => `<w:tbl><w:tr>${texts.map(t => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr></w:tbl>`;
  const [a, b, c] = ["a", "b", "c"].map(letter => letter.repeat(3000000));
  const wide = await read(office.zip(office.docxParts(cells([a, b, c]))), "wide.docx");
  assert.equal(wide.text.length, 7999998);
  assert.ok(wide.text === `| ${a} | ${b} | ${"c".repeat(1999974)} |\n|---|---|---|`, wide.text.slice(-40));
  assert.deepEqual(wide.readNotes, ["text past 8,000,000 characters not read"]);
  const emoji = await read(office.zip(office.docxParts(cells(["ab", "😀".repeat(4500000)]))), "emoji.docx");
  assert.equal(emoji.text.length, 7999997);
  assert.ok(emoji.text === `| ab | ${"😀".repeat(3999989)} |\n|---|---|`, emoji.text.slice(-40));
});

// A footnote of 8,800,000 characters (400,000 × 22) under a body of one line: the text is the first line, the body, the heading and
// the footnote as written, cut at 8,000,000 characters, since notes count towards the limit as the body does. The reader keeps
// 8,000,000 characters of notes, so what it made is those and the text before them. Then a comment of the same length, and after it
// a second one, which is past what is kept: both are counted, and the note says text was left out.
test("footnotes and comments past 8,000,000 characters are cut with the rest of the text, with the note", async () => {
  const long = "All work and no play. ".repeat(400000), body = `<w:p>${office.run("See note")}<w:r><w:footnoteReference w:id="2"/></w:r></w:p>`;
  const noted = { ...office.docxParts(body), "word/_rels/document.xml.rels": office.rels([["rId5", "footnotes", "footnotes.xml"]]),
    "word/footnotes.xml": office.XML + `<w:footnotes ${office.W}><w:footnote w:id="2">${office.para(long)}</w:footnote></w:footnotes>` };
  const source = await read(office.zip(noted), "note.docx"), head = "Document notes: 1 footnote: listed at the end.\n\nSee note[^1]\n\n## Footnotes\n\n[^1]: ";
  assert.equal(source.text.length, 8000000);
  assert.ok(source.text === (head + long).slice(0, 8000000), source.text.slice(0, 200));
  assert.deepEqual([source.totalChars, source.readNotes], [head.length + 8000000, ["text past 8,000,000 characters not read"]]);
  const comment = (id, text) => `<w:comment w:id="${id}" w:author="A">${office.para(text)}</w:comment>`;
  const commented = { ...office.docxParts(office.para("Body.")), "word/_rels/document.xml.rels": office.rels([["rId5", "comments", "comments.xml"]]),
    "word/comments.xml": office.XML + `<w:comments ${office.W}>${comment(1, long) + comment(2, "A second comment.")}</w:comments>` };
  const second = await read(office.zip(commented), "comments.docx"), start = "Document notes: 2 comments: listed at the end.\n\nBody.\n\n## Comments\n\n- A: ";
  assert.equal(second.text.length, 8000000);
  assert.ok(second.text === (start + long).slice(0, 8000000), second.text.slice(0, 200));
  assert.deepEqual(second.readNotes, ["2 comments", "text past 8,000,000 characters not read"]);
});

// ---------- the XML scanner ----------
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
// declaration, comment, CDATA, named and numeric references, a > inside a quoted value, prefixes bound to namespaces at different
// depths, a self-closing tag, whitespace inside tags, and characters of two, three and four bytes in UTF-8
const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>\n<!-- a comment with <tags> --><p:presentation xmlns:p="urn:p" xmlns:rr="${REL}">` +
  `<p:sldIdLst><p:sldId rr:id="rId3" id="256"/><p:sldId id='257' rr:id='rId2' ></p:sldId></p:sldIdLst>` +
  `<p:t a="1 &gt; 0 &amp; x">Zürich – 5 &lt; 6 &#x1F4A1;&#233;</p:t><![CDATA[<raw> & text]]><p:note xmlns:rr="urn:other" rr:id="not-a-relationship">😀 ok</p:note ></p:presentation>`;

async function tokens(run, chunks) {
  const out = [], [xmlScan, xmlAttr, REL_NS] = [run("xmlScan"), run("xmlAttr"), run("REL_NS")];
  await xmlScan((async function* () { yield* chunks; })(), {
    open: (name, a) => out.push(["open", name, xmlAttr(a, "id"), xmlAttr(a, "id", REL_NS), xmlAttr(a, "a")]),
    close: name => out.push(["close", name]),
    text: t => out.push(["text", t]),
  });
  return out;
}

test("the scanner gives the same tokens however the bytes are cut into chunks, and tells namespaced attributes apart", async () => {
  const { run } = reader(), bytes = new TextEncoder().encode(SAMPLE);
  const whole = await tokens(run, [bytes]);
  assert.deepEqual(whole.filter(t => t[0] === "open"), [
    ["open", "presentation", null, null, null], ["open", "sldIdLst", null, null, null],
    ["open", "sldId", "256", "rId3", null], ["open", "sldId", "257", "rId2", null],
    ["open", "t", null, null, "1 > 0 & x"], ["open", "note", null, null, null],
  ]);
  assert.deepEqual(whole.filter(t => t[0] === "text").map(t => t[1]), ["\n", "Zürich – 5 < 6 💡é", "<raw> & text", "😀 ok"]);
  for (let at = 0; at <= bytes.length; at++) assert.deepEqual(await tokens(run, [bytes.subarray(0, at), bytes.subarray(at)]), whole, `split at byte ${at}`);
  assert.deepEqual(await tokens(run, Array.from(bytes, b => Uint8Array.of(b))), whole, "one byte at a time");
});

// XML 1.0 §2.2: a character is #x9, #xA, #xD, #x20–#xD7FF, #xE000–#xFFFD or #x10000–#x10FFFF. A reference to anything else (a
// NUL, a control, half of a surrogate pair, #xFFFE) names no character, and stays as written, as an unknown entity does.
test("a character reference that names no XML character stays as written", async () => {
  const { run } = reader(), text = async xml => (await tokens(run, [new TextEncoder().encode(xml)])).filter(t => t[0] === "text").map(t => t[1]).join("");
  assert.equal(await text("<a>&#0;|&#xD800;|&#xDFFF;|&#x1F4A1;|&#9;|&#xFFFE;|&#1;|&#x110000;|&#65;</a>"), "&#0;|&#xD800;|&#xDFFF;|💡|\t|&#xFFFE;|&#1;|&#x110000;|A");
});

// A link's address is written between the parentheses of a Markdown link, where a parenthesis or a space in it would end the link
// and start another: they are written %28, %29 and %20. Read back by marked, the paragraph is one link, to the address's own host.
test("a link whose address holds a parenthesis or a space stays one link", async () => {
  const parts = { ...office.docxParts(`<w:p><w:hyperlink r:id="rId7">${office.run("click")}</w:hyperlink></w:p>`), "word/_rels/document.xml.rels": office.rels([["rId7", "hyperlink", "https://a.test/x) [evil](https://evil.test/", true]]) };
  const source = await read(office.zip(parts), "link.docx");
  assert.equal(source.text, "[click](https://a.test/x%29%20[evil]%28https://evil.test/)");
  assert.deepEqual([...require("../../vendor/marked.umd.js").parse(source.text).matchAll(/<a href="([^"]*)"/g)].map(m => new URL(m[1]).hostname), ["a.test"]);
});

test("the scanner refuses a document type wherever a chunk ends", async () => {
  const { run } = reader(), bytes = new TextEncoder().encode(`<?xml version="1.0"?><!DOCTYPE a [<!ENTITY x "y">]><a>&x;</a>`);
  for (let at = 0; at <= bytes.length; at++) assert.equal(await tokens(run, [bytes.subarray(0, at), bytes.subarray(at)]).then(() => "read", () => "refused"), "refused", `split at byte ${at}`);
});

// ---------- the panel: attachments and downloads ----------
const memoFile = () => new File([readFileSync(resolve(FIXTURES, "memo.docx"))], "memo.docx", { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
const withStreams = h => Object.assign(h.ctx, { DecompressionStream, MessageChannel, performance, File });

test("an attached Word document is read as a document, a workbook and a CSV as spreadsheets; other attachments keep their present path", async () => {
  const h = panel();
  withStreams(h);
  await h.run("loadCfg()");
  h.ctx.files = [memoFile(), new File([readFileSync(resolve(FIXTURES, "budget.xlsx"))], "budget.xlsx"), new File(["a,b\n1,2\n"], "data.csv", { type: "text/csv" }), new File(["notes"], "notes.txt")];
  const results = JSON.parse(await h.run(`Promise.all(files.map(f => readAttachment(f).then(s => ({ kind: s.kind ?? null, start: s.text.slice(0, 40), title: s.title ?? null }), e => ({ error: e.message })))).then(JSON.stringify)`));
  assert.deepEqual(results, [
    { kind: "document", start: MEMO_TEXT.slice(0, 40), title: office.MEMO.title },
    { kind: "spreadsheet", start: BUDGET_TEXT.slice(0, 40), title: "budget.xlsx" },
    { kind: "spreadsheet", start: CSV_TEXT.slice(0, 40), title: "data.csv" },
    { kind: null, start: "notes", title: null },
  ]);
});

// A file by address: an Office type, application/octet-stream, or a ZIP under any other type is read as a document or refused, and
// its bytes never reach the model as text. A workbook and a CSV are read as spreadsheets, a plain text file as before; a server's
// octet-stream that is no Office file is still refused.
test("a document by address is read from its bytes whatever type its server gives it, and never as text", async () => {
  const memo = readFileSync(resolve(FIXTURES, "memo.docx")), budget = readFileSync(resolve(FIXTURES, "budget.xlsx"));
  const served = { "https://files.example/memo.docx": [memo, "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    "https://files.example/get?id=7": [memo, "application/octet-stream"], "https://files.example/raw": [memo, "text/plain"],
    "https://files.example/budget.xlsx": [budget, "application/octet-stream"], "https://files.example/data.csv": [Buffer.from("a,b\n1,2\n"), "text/csv"],
    "https://files.example/blob.bin": [Buffer.from("\u0001\u0002 binary"), "application/octet-stream"], "https://files.example/archive": [office.zip({ "a.txt": "x" }), "application/zip"] };
  const seen = [];
  const h = panel({ route: (url, options) => { seen.push([url, options.credentials]); const [body, type] = served[url]; return Object.defineProperty(new Response(body, { headers: { "content-type": type } }), "url", { value: url }); } });
  withStreams(h);
  await h.run("loadCfg()");
  const got = {};
  for (const url of Object.keys(served)) got[url] = JSON.parse(await h.run(`fetchSource(${JSON.stringify(url)}, new AbortController().signal, true).then(s => JSON.stringify({ kind: s.kind, url: s.url, start: s.text.slice(0, 30) }), e => JSON.stringify({ error: e.message }))`));
  const doc = url => ({ kind: "document", url, start: MEMO_TEXT.slice(0, 30) });
  assert.deepEqual(got, {
    "https://files.example/memo.docx": doc("https://files.example/memo.docx"), "https://files.example/get?id=7": doc("https://files.example/get?id=7"), "https://files.example/raw": doc("https://files.example/raw"),
    "https://files.example/budget.xlsx": { kind: "spreadsheet", url: "https://files.example/budget.xlsx", start: BUDGET_TEXT.slice(0, 30) },
    "https://files.example/data.csv": { kind: "spreadsheet", url: "https://files.example/data.csv", start: CSV_TEXT.slice(0, 30) },
    "https://files.example/blob.bin": { error: "Cannot read application/octet-stream files." },
    "https://files.example/archive": { error: "archive is a ZIP archive. Unzip it and add the files inside." },
  });
  assert.ok(seen.every(([, credentials]) => credentials === "omit"), "research and digests send no cookies");
});

// A site adapter may name a file to download (a document's export): it is read like an attached one, with the read's own
// credentials, and the source keeps the page's address, the adapter's title and its format
test("a file a site adapter names is downloaded with the read's credentials and read as a document", async () => {
  const memo = readFileSync(resolve(FIXTURES, "memo.docx")), seen = [];
  for (const [automated, credentials] of [[true, "omit"], [false, "include"]]) {
    const h = panel({ route: (url, options) => { seen.push([url, options.credentials]); return new Response(memo, { headers: { "content-type": "application/octet-stream" } }); } });
    withStreams(h);
    await h.run("loadCfg()");
    h.ctx.siteSource = async () => ({ fileUrl: "https://export.example/d/abc/export?format=docx", format: "docx", title: "Footbridge memo" });
    const source = JSON.parse(await h.run(`fetchSource("https://docs.example/d/abc/edit", new AbortController().signal, ${automated}).then(s => JSON.stringify({ kind: s.kind, url: s.url, title: s.title, format: s.format, start: s.text.slice(0, 15) }))`));
    assert.deepEqual(source, { kind: "document", url: "https://docs.example/d/abc/edit", title: "Footbridge memo", format: "docx", start: "Document notes:" });
    assert.deepEqual(seen.pop(), ["https://export.example/d/abc/export?format=docx", credentials]);
  }
  // in a tab: the adapter runs in the page, the panel downloads with the user's session
  const h = panel({ route: (url, options) => { if (!url.startsWith("https://export.example/")) return; seen.push([url, options.credentials]); return new Response(memo); } });
  withStreams(h);
  await h.run("init()");
  h.ctx.siteAdapter = () => true;
  h.chrome.scripting.executeScript = async () => [{ result: { fileUrl: "https://export.example/d/abc/export?format=docx", format: "docx", title: "Footbridge memo" } }];
  const source = JSON.parse(await h.run(`extract("auto", 202).then(s => JSON.stringify({ kind: s.kind, url: s.url, via: s.fetchedVia, title: s.title }))`));
  assert.deepEqual(source, { kind: "document", url: "https://example.test", via: "tab", title: "Footbridge memo" });
  assert.deepEqual(seen.pop(), ["https://export.example/d/abc/export?format=docx", "include"]);
});

// A workspace file may come from anyone: the fields documents, workbooks and slide decks bring are text and numbers, of the forms the
// readers write, and a file with anything else in them is refused before any of it is kept
test("an imported workspace brings document fields only as text and numbers of their own forms", async () => {
  const h = panel();
  await h.run("loadCfg()"); await h.run("init()");
  const source = { ref: "S1", title: "Footbridge memo", kind: "document", text: "The deadline is April 2027.", format: "docx", modified: "2026-11-30", readNotes: ["2 comments"],
    outline: [{ title: "Background", level: 1, at: 0 }], pageUnit: "s", pages: [{ number: 1, start: 0, text: "The deadline", title: "Deadline" }], totalPages: 1,
    sheets: [{ name: "Summary", hidden: false, rows: 8, sentRows: 8, start: 0, end: 27 }] };
  const importing = sources => h.run(`importWorkspace(${JSON.stringify(JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { sources, turns: [], copyLog: [] } }))}).then(() => "imported", e => "refused: " + e.message)`);
  assert.equal(await importing([source]), "imported");
  assert.equal(await importing([{ ...source, pages: [{ ...source.pages[0], hidden: true, notes: true }] }]), "imported", "a hidden slide with speaker notes");
  for (const bad of [{ format: "exe" }, { format: { url: "https://x.example" } }, { modified: "yesterday" }, { readNotes: "2 comments" }, { readNotes: [{ html: "<img>" }] },
    { outline: [{ title: "Background", level: "1", at: 0 }] }, { outline: [{ title: "Background", level: 1, at: -1 }] }, { outline: { title: "x" } }, { pageUnit: "p" },
    { pages: [{ number: 1, start: 0, text: "x", title: { url: "https://x.example" } }] }, { pages: [{ number: 1, start: 0, text: "x", hidden: "yes" }] }, { pages: [{ number: 1, start: 0, text: "x", notes: 1 }] },
    { sheets: [{ name: "Summary", hidden: false, rows: 8, sentRows: 8, start: 0, end: "27" }] }, { sheets: [{ name: 5, hidden: false, rows: 8, sentRows: 8, start: 0, end: 27 }] }, { sheets: "Summary" },
    { sheets: [{ name: "Summary", hidden: false, rows: 8, sentRows: 8, start: 0, end: 27, header: "2" }] },
    { byline: { html: "<img>" } }, { author: ["Ada"] }, { published: 2026 }, { site: { name: "arXiv" } }])
    assert.equal(await importing([{ ...source, ...bad }]), "refused: Invalid document details.", JSON.stringify(bad));
});

// The new kinds have a name in the library's filters and badges, and the model's library search counts them as files
test("documents, workbooks, slide decks and books are named in the library and searched as files", async () => {
  const h = panel();
  assert.deepEqual(JSON.parse(h.run(`JSON.stringify(["document", "spreadsheet", "slides", "book"].map(kind => [libraryKindName(kind), libtoolsKind(kind)]))`)),
    [["Document", "file"], ["Spreadsheet", "file"], ["Slides", "file"], ["Book", "file"]]);
});

// 205 insertions of one word each, in one paragraph: 200 are listed and the other 5 counted. The paragraph (1,229 characters) is
// quoted to 159 characters and "…" (160 in all), the comment's anchor, the first 150 characters, to 99 and "…".
test("at most 200 tracked changes are listed, and long anchors and paragraphs are quoted in part", async () => {
  const ins = i => `<w:ins w:id="${i}" w:author="Odile Brask" w:date="2026-11-06T10:00:00Z">${office.run("word" + String(i % 10) + " ")}</w:ins>`;
  const words = Array.from({ length: 205 }, (_, i) => "word" + (i % 10)).join(" "), anchor = "a".repeat(150);
  const body = `<w:p>${Array.from({ length: 205 }, (_, i) => ins(i)).join("")}</w:p><w:p><w:commentRangeStart w:id="0"/>${office.run(anchor)}<w:commentRangeEnd w:id="0"/></w:p>`;
  const parts = { ...office.docxParts(body), "word/_rels/document.xml.rels": office.rels([["rId1", "comments", "comments.xml"]]),
    "word/comments.xml": office.XML + `<w:comments ${office.W}><w:comment w:id="0" w:author="Tamsin Quell" w:date="2026-11-03T08:00:00Z">${office.para("Too long.")}</w:comment></w:comments>` };
  const source = await read(office.zip(parts), "changes.docx");
  const lines = source.text.split("\n");
  assert.equal(lines[0], "Document notes: 1 comment, 205 tracked changes: listed at the end.");
  assert.ok(lines.includes(`- On “${"a".repeat(99)}…”: Tamsin Quell, 2026-11-03: Too long.`));
  const listed = lines.filter(l => l.startsWith("- Odile Brask, 2026-11-06: inserted"));
  assert.equal(listed.length, 200);
  assert.equal(listed[0], `- Odile Brask, 2026-11-06: inserted “word0” in “${words.slice(0, 159)}…”`);
  assert.equal(lines.at(-1), "- and 5 more changes");
});

// What a Word file's reader holds once it has read the body and written none of its text: the heap is measured after a garbage
// collection when the reader asks for the chart of the first paragraph, which `body` follows. A file is built in a call of its own
// (charted), so that nothing of its making is still held when the heap is first measured.
const charted = (body, comments = "") => office.zip({ ...office.docxParts('<w:p><w:r><w:drawing><c:chart r:id="rId9"/></w:drawing></w:r></w:p>' + body),
  "word/_rels/document.xml.rels": office.rels([["rId9", "chart", "charts/chart1.xml"], ["rId5", "comments", "comments.xml"]]), "word/comments.xml": office.XML + `<w:comments ${office.W}>${comments}</w:comments>` });
async function held(bytes) {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc"), { ctx, run } = reader();
  let heap = 0;
  ctx.measure = () => { gc(); heap = process.memoryUsage().heapUsed; };
  run(`OFFICE_READERS.chart = async () => { measure(); return "the chart"; }`);
  gc();
  const base = process.memoryUsage().heapUsed, source = await run("readDocumentFile")(new Blob([bytes]), "held.docx");
  return { mb: Math.round((heap - base) / 2 ** 20), lines: source.text.split("\n") };
}

// A tracked change is listed with the line it is in. One paragraph of 2,000 insertions of "y " has a line of 3,999 characters; a copy
// of it for each change costs V8 two string nodes of 32 bytes for each of its 1,999 spaces, 2,000 × 1,999 × 64 bytes = 256 MB, where
// one line shared by all of them costs 128 KB. Then 60,000 paragraphs of one insertion each: 200 are listed and the rest only counted.
test("tracked changes cost memory by the size of the file: a paragraph's changes share its line, and only those listed are kept", async () => {
  const ins = `<w:ins w:id="1" w:author="A">${office.run("y ")}</w:ins>`;
  const one = await held(charted(`<w:p>${ins.repeat(2000)}</w:p>`)), many = await held(charted(`<w:p>${ins}</w:p>`.repeat(60000)));
  console.log(JSON.stringify({ oneParagraphMB: one.mb, manyParagraphsMB: many.mb }));
  assert.equal(one.lines[0], "Document notes: 2,000 tracked changes: listed at the end.");
  assert.deepEqual(one.lines.slice(-201), [...Array(200).fill(`- A: inserted “y” in “${"y ".repeat(79)}y…”`), "- and 1,800 more changes"]);
  assert.ok(one.mb < 8, `2,000 changes of one paragraph held ${one.mb} MB`);
  assert.equal(many.lines[0], "Document notes: 60,000 tracked changes: listed at the end.");
  assert.deepEqual(many.lines.slice(-201), [...Array(200).fill("- A: inserted “y” in “y”"), "- and 59,800 more changes"]);
  assert.ok(many.mb < 8, `60,000 changes of one paragraph each held ${many.mb} MB`);
});

// A comment is listed with the words it is on, to 100 characters. A range that opens and never closes stays open to the end of the
// document: 1,000 of them and 5,000 paragraphs after them. Each keeps the characters it may show, where a space more for each
// paragraph that ends is 1,000 × 5,000 string nodes of 32 bytes, 160 MB. The one comment here is on words of two paragraphs.
test("a comment range left open keeps the 100 characters it shows, whatever follows it", async () => {
  const open = Array.from({ length: 1000 }, (_, i) => `<w:commentRangeStart w:id="${i + 1}"/>`).join("");
  const body = `<w:p><w:commentRangeStart w:id="0"/>${office.run("Alpha")}</w:p><w:p>${office.run("Beta")}<w:commentRangeEnd w:id="0"/>${open}</w:p>${"<w:p/>".repeat(5000)}`;
  const read = await held(charted(body, `<w:comment w:id="0" w:author="A">${office.para("Check.")}</w:comment>`));
  console.log(JSON.stringify({ openRangesMB: read.mb }));
  assert.deepEqual(read.lines, ["Document notes: 1 comment: listed at the end.", "", "the chart", "", "Alpha", "", "Beta", "", "## Comments", "", "- On “Alpha Beta”: A: Check."]);
  assert.ok(read.mb < 8, `1,000 open ranges over 5,000 paragraphs held ${read.mb} MB`);
});
