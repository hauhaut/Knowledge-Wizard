// OpenDocument files read from their bytes (odf.js, ods.js, with office.js and the shared digest): a text as a Word document, a
// spreadsheet into the spreadsheet digest, a presentation as a deck, each compared with the same content in its Office format and read
// by the Office readers in the same place; files from another writer (odfpy); and the hostile files, the repetition bomb first.
// Every expected value comes from what make-odf.cjs, the Office fixtures or odfpy were given, worked by hand below, or from the message
// the reader promises the user.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const v8 = require("node:v8");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const office = require("../fixtures/office/make-office.cjs");
const sheets = require("../fixtures/office/make-sheets.cjs");
const slides = require("../fixtures/office/make-slides.cjs");
const odf = require("../fixtures/office/make-odf.cjs");

const src = require("../src.cjs"), FIXTURES = resolve(__dirname, "../fixtures/office"), fixture = name => readFileSync(resolve(FIXTURES, name));

// every reader, with what a browser gives them and nothing that reaches a network: no fetch, no XMLHttpRequest, no Image
function reader(globals = {}) {
  const ctx = vm.createContext({ Blob, File, DecompressionStream, TextDecoder, TextEncoder, MessageChannel, performance, URL, console, ...globals });
  for (const file of ["office.js", "docx.js", "sheet-digest.js", "sheets.js", "office-charts.js", "pptx.js", "odf.js", "ods.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return ctx;
}
const readIn = (ctx, bytes, name) => vm.runInContext("readDocumentFile", ctx)(new Blob([bytes]), name).then(s => s && structuredClone(s));
const read = (bytes, name) => readIn(reader(), bytes, name);
const refused = (bytes, name) => read(bytes, name).then(() => "read", e => e.message);
const ods = (sheetsXml, automatic = "") => office.zip(odf.odfParts("ods", { automatic, body: `<office:spreadsheet>${sheetsXml}</office:spreadsheet>`, meta: { title: "T", creator: "Ann Lee", modified: "2026-01-02T00:00:00" } }));
const number = (v, shown = String(v), more = "") => `<table:table-cell office:value-type="float" office:value="${v}"${more}><text:p>${shown}</text:p></table:table-cell>`;
const text = (shown, more = "") => `<table:table-cell office:value-type="string"${more}><text:p>${shown}</text:p></table:table-cell>`;

// The same memo written by Word and as OpenDocument: one text but for the move, which OpenDocument records as a deletion where the
// sentence was and an insertion where it went, so there are five changes where Word lists four
test("an OpenDocument text reads as the same document in Word does", async () => {
  const ctx = reader(), odt = await readIn(ctx, fixture("memo.odt"), "memo.odt"), docx = await readIn(ctx, fixture("memo.docx"), "memo.docx");
  const asOdf = md => md.replace("4 tracked changes, 2 footnotes", "5 tracked changes, 2 footnotes").replace(/^- Odile Brask, 2026-11-07: moved .*$/m, odf.MEMO_ODT_CHANGES.join("\n"));
  assert.equal(odt.text, asOdf(office.MEMO.markdown));
  assert.equal(odt.text, asOdf(docx.text));
  assert.deepEqual(odt.outline, docx.outline);
  assert.deepEqual({ ...odt, text: undefined, outline: undefined }, {
    kind: "document", format: "odt", title: office.MEMO.title, byline: office.MEMO.creator, modified: "2026-11-30", totalChars: odt.text.length, text: undefined, outline: undefined,
    readNotes: docx.readNotes.map(n => n.replace("4 tracked changes", "5 tracked changes")),
  });
  for (const absent of ["CONFIDENTIAL DRAFT", "javascript:", "Object 1", "Pictures/", "Someone Else"]) assert.ok(!odt.text.includes(absent), absent);
});

// The workbook of the spreadsheet digest's description (make-sheets.cjs budget(1000)), as Excel and as OpenDocument: the same digest,
// its formulas grouped as Excel's shared formulas are, its chart read from the values it saved
test("an OpenDocument spreadsheet reads into the same digest as the Excel workbook", async () => {
  const ctx = reader(), sheet = await readIn(ctx, fixture("ledger.ods"), "ledger.ods"), xlsx = await readIn(ctx, fixture("ledger.xlsx"), "ledger.xlsx");
  assert.equal(sheet.text, sheets.budgetDigest(1000, "ledger.ods", true));
  assert.equal(sheet.text, xlsx.text.replace("Workbook ledger.xlsx", "Workbook ledger.ods"));
  // the name is one character shorter, so is every offset after it
  assert.deepEqual([sheet.sheets, sheet.outline, sheet.readNotes], [xlsx.sheets.map(s => ({ ...s, start: s.start - 1, end: s.end - 1 })), xlsx.outline.map(o => ({ ...o, at: o.at - 1 })), xlsx.readNotes]);
  assert.deepEqual([sheet.kind, sheet.format, sheet.title, sheet.byline, sheet.modified], ["spreadsheet", "ods", "Department budget 2026", "Wenna Strand", "2026-11-30"]);
});

// pages and outline as a deck's text shows them (as tests/unit/pptx.test.cjs works them out)
const pagesOf = md => [...md.matchAll(/^## Slide (\d+)(?:: (.*?))?( \(hidden\))?$/gm)].map((m, i, all) => {
  const body = md.slice(m.index, all[i + 1] ? all[i + 1].index - 2 : md.length);
  return { number: +m[1], start: m.index, text: body, ...(m[2] && { title: m[2] }), ...(m[3] && { hidden: true }), ...(/^Speaker notes: /m.test(body) && { notes: true }) };
});

// The deck as PowerPoint and as OpenDocument: one text but for the chart, whose ranges in OpenDocument name the chart's own table
// (not written) and whose values carry no number format, and the packing steps, a list in both (SmartArt in the one, a list in the other)
test("an OpenDocument presentation reads as the same deck", async () => {
  const ctx = reader(), deck = await readIn(ctx, fixture("orchard.odp"), "orchard.odp"), pptx = await readIn(ctx, fixture("orchard.pptx"), "orchard.pptx");
  const chart = /Chart “Tonnes per month”[^]*?Nov: 333/, md = slides.ORCHARD.markdown.replace(chart, odf.ORCHARD_ODP_CHART);
  assert.equal(deck.text, md);
  assert.equal(deck.text, pptx.text.replace(chart, odf.ORCHARD_ODP_CHART));
  assert.deepEqual(deck.pages, pagesOf(md));
  assert.deepEqual({ ...deck, text: undefined, pages: undefined }, { ...pptx, format: "odp", text: undefined, pages: undefined, totalChars: deck.text.length, outline: pptx.outline.map((o, i) => ({ ...o, at: deck.pages[i].start })) });
  // the footer, the notes' header and footer, the link to a slide; the notes' date is only the subtitle's
  for (const absent of ["confidential", "Growers' meeting", "#page6"]) assert.ok(!deck.text.includes(absent), absent);
  assert.equal(deck.text.split("4 December 2026").length, 2);
});

// odfpy writes its own way: its own namespace declarations and styles, a comment without a range, lists without numbering in the
// paragraph, a date cell, formulas in each cell, a hidden sheet by a named table style, a hidden slide by a drawing-page style. The
// expected text is built from what the script was given.
test("OpenDocument files from another writer read the same way", async () => {
  const c = JSON.parse(readFileSync(resolve(FIXTURES, "odfpy.json"), "utf8")), t = c.text, s = c.sheet, d = c.deck;
  const doc = await read(fixture("quay-odfpy.odt"), "quay.odt");
  const table = [`| ${t.table[0].join(" | ")} |`, "|---|---|", ...t.table.slice(1).map(r => `| ${r.join(" | ")} |`)].join("\n");
  assert.equal(doc.text, ["Document notes: 1 comment, 1 footnote: listed at the end.", `# ${t.headings[0][1]}`, t.paragraphs[0] + "[^1]", `## ${t.headings[1][1]}`,
    `${t.paragraphs[1]} See the [${t.link[0]}](${t.link[1]}).`, `# ${t.headings[2][1]}`, [...t.bullets, ...t.numbered].map(i => "- " + i).join("\n"), table,
    `## Footnotes\n\n[^1]: ${t.footnote}`, `## Comments\n\n- ${t.comment.author}, ${t.comment.date}: ${t.comment.text}`].join("\n\n"));
  assert.deepEqual([doc.title, doc.byline, doc.modified, doc.readNotes], [t.title, t.author, t.modified, ["1 comment", "numbered lists shown as bullets"]]);

  // the heights are numbers (4.8 written 4.8), the dates dates and the times text; row 1 is the header, two or more cells all text
  const sheet = await read(fixture("tides-odfpy.ods"), "tides.ods");
  assert.equal(sheet.text, `Workbook tides.ods · 2 sheets (“${s.hidden.name}” hidden) · modified ${s.modified} by ${s.author}\n\n` +
    `## Sheet “Tides” · A1:D5 · 4 rows · sent in full\n| Row | A: ${s.header[0]} | B: ${s.header[1]} | C: ${s.header[2]} | D: Centimetres |\n|---|---|---|---|---|\n` +
    s.rows.map(([day, time, height], i) => `| ${i + 2} | ${day} | ${time} | ${height.toFixed(1)} | ${Math.round(height * 100)} |`).join("\n") +
    `\nFormulas: D2:D5 = C2*100, copied down\nNotes: ${s.note[0]} (${s.note[1]}): ${s.note[2]}\n\n## Sheet “${s.hidden.name}” · hidden · A1 · 1 row · sent in full\nMerged: A1:B1\n| Row | A |\n|---|---|\n| 1 | ${s.hidden.cell} |`);
  assert.deepEqual(sheet.readNotes, ["Workbook", "2 sheets (1 hidden)", "4 formulas", "1 note"]);

  const deck = await read(fixture("moorings-odfpy.odp"), "moorings.odp");
  assert.equal(deck.text, d.slides.map((sl, i) => [`## Slide ${i + 1}: ${sl.title}${sl.hidden ? " (hidden)" : ""}`, sl.bullets.map(([b, level]) => "  ".repeat(level) + "- " + b).join("\n"),
    sl.notes && `Speaker notes: ${sl.notes}`].filter(Boolean).join("\n\n")).join("\n\n"));
  assert.deepEqual([deck.title, deck.readNotes], [d.title, ["3 slides (1 hidden)", "speaker notes on 2"]]);
});

// OpenDocument's own decompression bomb: a row or cell repeated past the sheet's edge. Empty, it costs nothing: the digest is handed
// no row for it (counted by wrapping the digest's row function). Not empty, it is read as the rows it stands for, up to the workbook's
// bounds of 1,000,000 rows or 5,000,000 cells, with a note, and the file's one repeated row stays one row in memory.
test("rows and cells repeated a million times cost nothing when empty and stop at the workbook's bounds when not", async () => {
  const ctx = reader();
  vm.runInContext("var rowsHanded = 0; const digestRow = sheetRow; sheetRow = (sheet, row, bounds) => { rowsHanded++; return digestRow(sheet, row, bounds); }", ctx);
  const head = `<table:table-row>${text("Name")}${text("Value")}</table:table-row>`;
  const empty = '<table:table-row table:number-rows-repeated="1048576"><table:table-cell table:number-columns-repeated="16384"/></table:table-row>';
  const bare = await readIn(ctx, ods(`<table:table table:name="Empty"><table:table-column table:number-columns-repeated="16384"/>${head}<table:table-row>${text("a")}${number(1)}<table:table-cell table:number-columns-repeated="16382"/></table:table-row>${empty}</table:table>`), "empty.ods");
  assert.equal(vm.runInContext("rowsHanded", ctx), 2);
  assert.equal(bare.text, "Workbook empty.ods · 1 sheet · modified 2026-01-02 by Ann Lee\n\n## Sheet “Empty” · A1:B2 · 1 row · sent in full\n| Row | A: Name | B: Value |\n|---|---|---|\n| 2 | a | 1 |");

  // a full row 1,048,576 times: the header and 999,999 of them make the workbook's 1,000,000 rows; the 1,000,001st stops the reading
  const full = await readIn(ctx, ods(`<table:table table:name="Full">${head}<table:table-row table:number-rows-repeated="1048576">${text("x")}${number(7)}<table:table-cell table:number-columns-repeated="16382"/></table:table-row>${empty}</table:table>`), "full.ods");
  assert.equal(vm.runInContext("rowsHanded", ctx), 2 + 1000001);
  assert.deepEqual([full.sheets[0].rows, full.sheets[0].sentRows, full.readNotes], [999999, 35, ["Workbook", "1 sheet", "“Full”: 35 of 999,999 rows sent, statistics over all", "reading stopped after 1,000,000 rows"]]);
  // 7 in each of 999,999 rows: 6,999,993
  assert.ok(full.text.includes("## Sheet “Full” · A1:B1000000 · 999,999 rows read, more not read · 35 sent, statistics over all read") && full.text.includes("- B: Value: 999,999 numbers: min 7, max 7, sum 6,999,993, mean 7"), full.text.slice(0, 600));

  // a full cell 16,384 columns wide, in a row 1,048,576 times: the header's 2 cells and 305 rows of 16,384 make 4,997,122 cells, and the
  // 306th row would pass 5,000,000
  const wide = await readIn(ctx, ods(`<table:table table:name="Wide">${head}<table:table-row table:number-rows-repeated="1048576">${number(1, "1", ' table:number-columns-repeated="16384"')}</table:table-row></table:table>`), "wide.ods");
  assert.deepEqual([wide.sheets[0].rows, wide.readNotes.at(-1)], [305, "reading stopped after 5,000,000 cells"]);
  // one cell repeated 20,000 times: 16,384 to column XFD, 3,616 past it
  const past = await read(ods(`<table:table table:name="Past">${head}<table:table-row>${number(1, "1", ' table:number-columns-repeated="20000"')}</table:table-row></table:table>`), "past.ods");
  assert.deepEqual(past.readNotes, ["Workbook", "1 sheet", "3,616 cells past column XFD not read"]);
});

// What a cell holds: its text as the file shows it, its stored value for the statistics; formulas as Excel writes them where a textual
// rule does it (the of: prefix, references in brackets, ; between arguments), left as written where it does not; hidden rows and columns
test("cells, formulas, hidden rows and columns read as the file gives them", async () => {
  const row = cells => `<table:table-row>${cells.join("")}</table:table-row>`, f = (formula, cell) => cell.replace("<table:table-cell", () => `<table:table-cell table:formula="${formula}"`);
  const source = await read(ods(`<table:table table:name="Kinds"><table:table-column/><table:table-column table:visibility="collapse"/><table:table-column table:number-columns-repeated="2"/>` +
    row([text("Kind"), text("Value"), text("Formula")]) +
    row([text("money"), number(12.5, "£12.50", ' office:value-type="currency" office:currency="GBP"').replace('office:value-type="float" ', ""), f("of:=IF([.B2]&gt;0;&quot;a;b&quot;;[$Sheet2.B3])", text("a;b"))]) +
    row([text("flag"), '<table:table-cell office:value-type="boolean" office:boolean-value="true"><text:p>TRUE</text:p></table:table-cell>', f("of:=SUM({1;2|3;4})", number(10))]) +
    row([text("time"), '<table:table-cell office:value-type="time" office:time-value="PT10H30M00S"><text:p>10:30</text:p></table:table-cell>', f("of:=SUM([.A1:Sheet2.B2])", number(0))]) +
    row([text("error"), '<table:table-cell office:value-type="string" office:string-value="" calcext:value-type="error" table:formula="of:=1/0"><text:p>#DIV/0!</text:p></table:table-cell>', f("of:=['file:///C:/x.ods'#$Sheet1.A1]", number(3))]) +
    `<table:table-row table:visibility="collapse">${text("when")}<table:table-cell office:value-type="date" office:date-value="2026-03-01T06:00:00"><text:p>01/03/2026 06:00</text:p></table:table-cell>${f("of:=[$'My sheet'.A1]+1", number(2))}</table:table-row>` +
    row([text("lines"), `<table:table-cell office:value-type="string"><text:p>one<text:s text:c="2"/>two</text:p><text:p>three</text:p></table:table-cell>`, '<table:table-cell table:formula="of:=NOW()"/>']) +
    "</table:table>"), "kinds.ods");
  // B: £12.50 is 12.5, TRUE is true, 10:30 is a duration of 10.5 hours, the error is an error, 2026-03-01 06:00 is a date; C: four numbers and a
  // text, the last formula has no saved value
  assert.equal(source.text, "Workbook kinds.ods · 1 sheet · modified 2026-01-02 by Ann Lee\n\n## Sheet “Kinds” · A1:C7 · 6 rows · 1 hidden row · 1 hidden column · sent in full\n" +
    "| Row | A: Kind | B: Value | C: Formula |\n|---|---|---|---|\n| 2 | money | £12.50 | a;b |\n| 3 | flag | TRUE | 10 |\n| 4 | time | 10:30 | 0 |\n| 5 | error | #DIV/0! | 3 |\n" +
    "| 6 | when | 01/03/2026 06:00 | 2 |\n| 7 | lines | one  two three | (no saved value) |\n" +
    "Formulas: C2 = IF(B2>0,\"a;b\",Sheet2!B3) · C3 = SUM({1;2|3;4}) · C4 = SUM([.A1:Sheet2.B2]) · B5 = 1/0 · C5 = ['file:///C:/x.ods'#$Sheet1.A1] · C6 = 'My sheet'!A1+1 · C7 = NOW()");
});

// A timesheet as LibreOffice saves it: a time cell holds a duration (PT30H15M00S), which may pass 24 hours. 600 weeks of 30 hours and
// 0 to 19 quarter hours, the numbers of sheets.test.cjs's timesheet: 19,425 hours in all, the least 30 and the most 34.75. The column
// is durations in hours, not dates in 1900.
test("an OpenDocument sheet's time cells are durations, counted in hours", async () => {
  const cell = i => { const minutes = 1800 + ((i + 1) % 20) * 15, h = Math.floor(minutes / 60), m = String(minutes % 60).padStart(2, "0"); return `<table:table-cell office:value-type="time" office:time-value="PT${h}H${m}M00S"><text:p>${h}:${m}</text:p></table:table-cell>`; };
  const source = await read(ods(`<table:table table:name="Hours"><table:table-row>${text("Week")}${text("Hours")}</table:table-row>${Array.from({ length: 600 }, (_, i) => `<table:table-row>${text("W" + (i + 1))}${cell(i)}</table:table-row>`).join("")}</table:table>`), "timesheet.ods");
  assert.ok(source.text.includes("\n- B: Hours: 600 durations in hours: min 30, max 34.75, sum 19,425, mean 32.38\n"), source.text.slice(0, 500));
  assert.ok(source.text.includes("\n| 2 | W1 | 30:15 |\n") && !/19\d\d-\d\d-\d\d/.test(source.text), source.text.slice(0, 700));
});

// A duration is written as ISO 8601 writes one: it may be less than nothing (-PT01H15M00S) and may count days (P1DT2H is 26 hours).
// 300 of 2.5 hours and 300 of -1.25 are 750 - 375 = 375, mean 0.625; 600 of a day and two hours are 15,600 hours. One that counts
// months has no length in hours and stays the text the cell shows.
test("an OpenDocument duration keeps its sign and its days, and one in months is a text", async () => {
  const timed = (value, shown) => `<table:table-cell office:value-type="time" office:time-value="${value}"><text:p>${shown}</text:p></table:table-cell>`;
  const rows = Array.from({ length: 600 }, (_, i) => `<table:table-row>${text("W" + (i + 1))}${i % 2 ? timed("-PT01H15M00S", "-1:15") : timed("PT02H30M00S", "2:30")}${timed("P1DT2H", "26:00")}${timed("P1M", "1 month")}</table:table-row>`);
  const source = await read(ods(`<table:table table:name="Spans"><table:table-row>${text("Week")}${text("Net")}${text("Days")}${text("Odd")}</table:table-row>${rows.join("")}</table:table>`), "spans.ods");
  const line = letter => source.text.split("\n").find(l => l.startsWith(`- ${letter}: `));
  assert.deepEqual([line("B"), line("C"), line("D")], ["- B: Net: 600 durations in hours: min -1.25, max 2.5, sum 375, mean 0.63", "- C: Days: 600 durations in hours: min 26, max 26, sum 15,600, mean 26",
    "- D: Odd: 600 values; 1 distinct: “1 month” 600"]);
});

test("hostile OpenDocument files are refused with their messages or read within their bounds", async () => {
  const memo = office.zip(odf.memoParts());
  // saved with a password: its manifest says how its parts are encrypted
  assert.equal(await refused(office.zip(odf.odfParts("odt", { body: "<office:text/>", meta: { title: "L", creator: "A", modified: "2026-01-01" }, encrypted: true })), "locked.odt"),
    "locked.odt is password-protected. Open it, remove the password, and add it again.");
  // the single-file forms
  const flat = Buffer.from(`${office.XML}<office:document ${odf.XMLNS} office:mimetype="application/vnd.oasis.opendocument.text"><office:body><office:text><text:p>Flat</text:p></office:text></office:body></office:document>`);
  assert.equal(await refused(flat, "notes.fodt"), "notes.fodt is a flat OpenDocument file, which Knowledge Wizard does not read. Save it as .odt and add it again.");
  assert.equal(await refused(flat, "budget.fods"), "budget.fods is a flat OpenDocument file, which Knowledge Wizard does not read. Save it as .ods and add it again.");
  // a text whose body is 600 MB of spaces, as its directory states it; a spreadsheet's is read to the bound, with a note
  const head = Buffer.from(odf.content("", "<office:text><text:p>Start</text:p>").replace(/<\/office:body>[^]*$/, "")), tail = Buffer.from("</office:text></office:body></office:document-content>");
  const parts = odf.odfParts("odt", { body: "<office:text/>", meta: { title: "B", creator: "A", modified: "2026-01-01" } });
  assert.equal(await refused(office.zip({ ...parts, "content.xml": { deflated: await office.spaces(600, head, tail) } }), "bomb.odt"), "bomb.odt has a part that unpacks to more than 256 MB.");
  const sheetHead = Buffer.from(odf.content("", `<office:spreadsheet><table:table table:name="Big"><table:table-row>${text("a")}${text("b")}</table:table-row><table:table-row>${text("c")}${number(1)}</table:table-row>`).replace(/<\/office:body>[^]*$/, ""));
  const big = await read(office.zip({ ...odf.odfParts("ods", { body: "<office:spreadsheet/>", meta: { title: "B", creator: "A", modified: "2026-01-01" } }), "content.xml": { deflated: await office.spaces(600, sheetHead, Buffer.from("</table:table></office:spreadsheet></office:body></office:document-content>")) } }), "big.ods");
  assert.deepEqual([big.sheets[0].rows, big.readNotes], [1, ["Workbook", "1 sheet", "“Big”: only its first 256 MB read"]]);
  // a document type, which OpenDocument parts never have
  assert.equal(await refused(office.zip({ ...odf.memoParts(), "content.xml": '<!DOCTYPE x [<!ENTITY a "aaaa">]><office:document-content/>' }), "dtd.odt"), "dtd.odt is not a well-formed Office file.");
  assert.equal(await refused(memo.subarray(0, 3000), "cut.odt"), "cut.odt is not a well-formed Office file.");
  // a text box in a text box: each paragraph after the one that anchors it, quoted once, as a Word document's are
  const boxes = await read(office.zip(odf.odfParts("odt", { meta: { title: "B", creator: "A", modified: "2026-01-01" },
    body: `<office:text>${odf.p("Outer" + odf.frame(odf.box(odf.p("Inner" + odf.frame(odf.box(odf.p("Deepest")))))))}</office:text>` })), "boxes.odt");
  assert.equal(boxes.text, "Outer\n\n> Inner\n\n> Deepest");
  // a parenthesis or a space in a link's address is written %28, %29 or %20, so that it does not end the Markdown link
  const linked = await read(office.zip(odf.odfParts("odt", { meta: { title: "L", creator: "A", modified: "2026-01-01" },
    body: `<office:text>${odf.p('<text:a xlink:href="https://a.test/x) [evil](https://evil.test/">click</text:a>')}</office:text>` })), "link.odt");
  assert.equal(linked.text, "[click](https://a.test/x%29%20[evil]%28https://evil.test/)");
});

// The text bound: a document of 8,400,000 characters of paragraphs is read to 8,000,000 and says so; a deck stops at the slide that passes it
test("OpenDocument texts and presentations are read to 8,000,000 characters", async () => {
  const para = `<text:p>${"word ".repeat(19)}word</text:p>`, n = Math.ceil(8400000 / 100);
  const doc = await read(office.zip(odf.odfParts("odt", { body: `<office:text>${para.repeat(n)}</office:text>`, meta: { title: "H", creator: "A", modified: "2026-01-01" } })), "huge.odt");
  assert.ok(doc.text.length <= 8000000 && doc.text.length > 7900000, String(doc.text.length));
  assert.deepEqual(doc.readNotes, ["text past 8,000,000 characters not read"]);
  const page = i => `<draw:page draw:name="p${i}">${odf.frame(odf.box(para.repeat(1000)), { cls: "outline", anchor: "page" })}</draw:page>`;
  const deck = await read(office.zip(odf.odfParts("odp", { body: `<office:presentation>${Array.from({ length: 90 }, (_, i) => page(i)).join("")}</office:presentation>`, meta: { title: "H", creator: "A", modified: "2026-01-01" } })), "huge.odp");
  assert.ok(deck.text.length <= 8000000 && deck.pages.length < 90, String(deck.pages.length));
  assert.equal(deck.readNotes.at(-1), "text past 8,000,000 characters not read");
});

// How far the heap grows while a text is read. The reader's clock moves 26 ms each time it is read, so the reader pauses at every
// chance, and the heap is measured there after a garbage collection. The text is built in a call of its own (odt), so that nothing
// of its making is still held when the heap is first measured.
const odt = body => office.zip(odf.odfParts("odt", { meta: { title: "C", creator: "A", modified: "2026-01-02" }, body: `<office:text>${body}</office:text>` }));
async function heapGrowth(bytes) {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc"), samples = [];
  class Measured extends MessageChannel { constructor() { super(); gc(); samples.push(process.memoryUsage().heapUsed); } }
  let now = 0;
  gc();
  const base = process.memoryUsage().heapUsed, source = await readIn(reader({ MessageChannel: Measured, performance: { now: () => (now += 26) } }), bytes, "held.odt");
  return { source, lines: source.text.split("\n"), samples: samples.length, mb: Math.round((Math.max(...samples) - base) / 2 ** 20) };
}

// One paragraph of 1,000 tracked insertions of "y ", as in the Word test (office.test.cjs): its line is 1,999 characters, the changes
// share it, 200 are listed and the rest counted. A copy of the line for each change is 1,000 × 999 spaces × 64 bytes = 64 MB.
test("an OpenDocument text's tracked changes share their paragraph's line, and only those listed are kept", async () => {
  const ids = Array.from({ length: 1000 }, (_, i) => "c" + i);
  const region = id => `<text:changed-region text:id="${id}"><text:insertion><office:change-info><dc:creator>A</dc:creator><dc:date>2026-01-02T10:00:00</dc:date></office:change-info></text:insertion></text:changed-region>`;
  const { lines, samples, mb } = await heapGrowth(odt(`<text:tracked-changes>${ids.map(region).join("")}</text:tracked-changes>${odf.p(ids.map(id => `<text:change-start text:change-id="${id}"/>y <text:change-end text:change-id="${id}"/>`).join(""))}`));
  console.log(JSON.stringify({ samples, mb }));
  assert.equal(lines[0], "Document notes: 1,000 tracked changes: listed at the end.");
  assert.deepEqual(lines.slice(-201), [...Array(200).fill(`- A, 2026-01-02: inserted “y” in “${"y ".repeat(79)}y…”`), "- and 800 more changes"]);
  assert.ok(samples > 5, "measured during the read");
  assert.ok(mb < 8, `1,000 changes of one paragraph held ${mb} MB`);
});

// A comment is listed with the words it is on, to 100 characters. 1,000 comments whose ranges never end, and 5,000 paragraphs after
// them: each keeps the characters it may show, where a space more for each paragraph that ends is 1,000 × 5,000 string nodes of 32
// bytes, 160 MB. The first comment's range ends after "Alpha"; the others are on no words.
test("an OpenDocument comment left open keeps the 100 characters it shows, whatever follows it", async () => {
  const comment = i => `<office:annotation office:name="a${i}"><dc:creator>A</dc:creator><text:p>c${i}</text:p></office:annotation>`;
  const body = odf.p(comment(0) + 'Alpha<office:annotation-end office:name="a0"/>' + Array.from({ length: 1000 }, (_, i) => comment(i + 1)).join("")) + "<text:p/>".repeat(5000);
  const { source, lines, samples, mb } = await heapGrowth(odt(body));
  console.log(JSON.stringify({ samples, mb }));
  assert.deepEqual(lines, ["Document notes: 1,001 comments: listed at the end.", "", "Alpha", "", "## Comments", "", "- On “Alpha”: A: c0", ...Array.from({ length: 1000 }, (_, i) => `- A: c${i + 1}`)]);
  assert.deepEqual(source.readNotes, ["1,001 comments"]);
  assert.ok(samples > 5, "measured during the read");
  assert.ok(mb < 8, `1,000 open comments over 5,000 paragraphs held ${mb} MB`);
});
