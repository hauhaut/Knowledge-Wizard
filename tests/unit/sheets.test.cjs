// Workbooks (.xlsx, .xlsm) read into the spreadsheet digest (sheets.js, sheet-digest.js): the overview first, every value as the
// cell shows it, statistics over every row read, the rows that fit, and a check of cited cells against what was sent. CSV and TSV
// files are in csv.test.cjs.
// Expected values come from what the generators wrote (tests/fixtures/office/make-sheets.cjs, which sums what it writes), from what
// openpyxl was given (stock-openpyxl.json), from values worked by hand in the comments, or from the messages the reader promises.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const v8 = require("node:v8");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const office = require("../fixtures/office/make-office.cjs");
const sheets = require("../fixtures/office/make-sheets.cjs");
const { WORKBOOK } = require("../live/documents-digests.cjs");

const src = require("../src.cjs"), FIXTURES = resolve(__dirname, "../fixtures/office");
const { zip, XML } = office, { workbook, sheetXml, row, num, str, inline, en } = sheets;
const FILES = ["office.js", "sheet-digest.js", "sheets.js"];

// the readers alone, with what a browser gives them and nothing that reaches a network: no fetch, no XMLHttpRequest
function reader(globals = {}, edit = s => s) {
  const ctx = vm.createContext({ Blob, DecompressionStream, TextDecoder, MessageChannel, performance, URL, console, ...globals });
  for (const file of FILES) vm.runInContext(edit(readFileSync(src(file), "utf8")), ctx, { filename: file });
  return { ctx, run: code => vm.runInContext(code, ctx) };
}
// setup: code run in the readers' context before the file is read
const read = (bytes, name, { type, globals, edit, signal, setup = "0" } = {}) => { const { run } = reader(globals, edit); run(setup); return run("readDocumentFile")(new Blob([bytes], { type }), name, signal).then(s => s && structuredClone(s)); };
const refused = (bytes, name, options) => read(bytes, name, options).then(() => "read", e => e.message);
const section = (source, name) => { const s = source.sheets.find(x => x.name === name); return source.text.slice(s.start, s.end); };

test("a workbook reads as a digest: the overview first, values as Excel shows them, statistics over every row", async () => {
  const source = await read(zip(sheets.budget(200000)), "budget.xlsx");
  assert.equal(source.text, sheets.budgetDigest(200000));
  const { text, sheets: list, outline, ...fields } = source;
  assert.deepEqual(fields, { title: "Department budget 2026", byline: "Wenna Strand", modified: "2026-11-30", format: "xlsx", kind: "spreadsheet", totalChars: text.length,
    readNotes: ["Workbook", "3 sheets (1 hidden)", "“Transactions”: 35 of 200,000 rows sent, statistics over all", "11 formulas", "2 notes", "1 chart not read"] });
  assert.deepEqual(list.map(({ start, end, ...s }) => s), [{ name: "Summary", hidden: false, rows: 8, sentRows: 8, header: 2 }, { name: "Transactions", hidden: false, rows: 200000, sentRows: 35, header: 1 }, { name: "Lookups", hidden: true, rows: 1, sentRows: 1 }]);
  // each sheet's section runs from its heading to the blank line before the next
  for (const s of list) assert.match(text.slice(s.start, s.end), new RegExp(`^## Sheet “${s.name}”[^]*[^\\n]$`));
  assert.deepEqual(list.map(s => text[s.end] ?? "end"), ["\n", "\n", "end"]);
  assert.deepEqual(outline, list.map(s => ({ title: s.name, level: 1, at: s.start })));
  for (const absent of ["PHONETIC", "Threaded comment", "_xlnm", "Odo Brenn:"]) assert.ok(!text.includes(absent), absent);
});

test("a chart in a sheet goes to the chart reader when one is registered", async () => {
  const { run } = reader();
  run(`OFFICE_READERS.chart = async (doc, part) => "“Budget by department” from " + part + ", " + doc.part(part).size + " bytes"`);
  const parts = sheets.budget(40), source = await run("readDocumentFile")(new Blob([zip(parts)]), "budget.xlsx");
  assert.ok(source.text.includes(`F4 (Odo Brenn): includes the bridge levy\nCharts: “Budget by department” from xl/charts/chart1.xml, ${Buffer.byteLength(parts["xl/charts/chart1.xml"])} bytes\n\n## Sheet “Transactions”`), source.text.slice(0, 1500));
  assert.ok(source.readNotes.includes("1 chart read as data"));
  // a chart sheet: listed by its name, with its chart, or counted when no chart reader is registered
  const book = workbook({ sheets: [{ name: "Data", xml: sheetXml([row(1, [num("A1", 3)])]) }] }), drawn = parts["xl/drawings/drawing1.xml"];
  book["xl/workbook.xml"] = book["xl/workbook.xml"].replace("</sheets>", '<sheet name="Chart1" sheetId="2" r:id="rId9"/></sheets>');
  book["xl/_rels/workbook.xml.rels"] = book["xl/_rels/workbook.xml.rels"].replace("</Relationships>", `<Relationship Id="rId9" Type="${sheets.REL}/chartsheet" Target="chartsheets/sheet1.xml"/></Relationships>`);
  Object.assign(book, { "xl/chartsheets/sheet1.xml": XML + `<chartsheet xmlns="${sheets.NS}" xmlns:r="${sheets.REL}"><drawing r:id="rId1"/></chartsheet>`,
    "xl/chartsheets/_rels/sheet1.xml.rels": office.rels([["rId1", "drawing", "../drawings/drawing1.xml"]]), "xl/drawings/drawing1.xml": drawn,
    "xl/drawings/_rels/drawing1.xml.rels": office.rels([["rId1", "chart", "../charts/chart1.xml"]]), "xl/charts/chart1.xml": parts["xl/charts/chart1.xml"] });
  const charted = await run("readDocumentFile")(new Blob([zip(book)]), "chart.xlsx");
  assert.equal(charted.text.split("\n\n").at(-1), `## Chart sheet “Chart1”\nCharts: “Budget by department” from xl/charts/chart1.xml, ${Buffer.byteLength(parts["xl/charts/chart1.xml"])} bytes`);
  const unread = await read(zip(book), "chart.xlsx");
  assert.deepEqual([unread.text.split("\n\n").at(-1), unread.readNotes], ["## Chart sheet “Chart1”", ["Workbook", "2 sheets", "1 chart not read"]]);
});

// One value per row in column B, under the cell style the comment names. Dates: serial 46023 is 2026-01-01 (25569 + 20454 days, and
// 25569 is 1970-01-01). Serials below 60 are a day later than that count, since Excel's 1900 system counts a 29 February 1900 that
// never was, at serial 60. A fraction of a serial is the time of day: 0.75 is 18:00. Formats: a trailing comma divides by 1,000 (two
// by a million), % multiplies by 100, the decimals are those the code gives, [$€-407] is the euro sign, quoted text is kept.
const VALUES = [
  ["serial 46023, yyyy-mm-dd", num("B2", 46023, 1), "2026-01-01"],
  ["serial 1", num("B3", 1, 1), "1900-01-01"],
  ["serial 59: 31 January plus 28 days", num("B4", 59, 1), "1900-02-28"],
  ["serial 60, the day that never was", num("B5", 60, 1), "1900-02-29"],
  ["serial 61", num("B6", 61, 1), "1900-03-01"],
  ["46023.75, yyyy-mm-dd hh:mm", num("B7", 46023.75, 2), "2026-01-01 18:00"],
  ["0.5, h:mm:ss", num("B8", 0.5, 3), "12:00:00"],
  ["1234.5, [$€-407]#,##0.00", num("B9", 1234.5, 4), "€1,234.50"],
  ['1234, "USD "#,##0', num("B10", 1234, 5), "USD 1,234"],
  ["1234, $#,##0", num("B11", 1234, 6), "$1,234"],
  ['125000, #,##0,"K"', num("B12", 125000, 7), "125K"],
  ["12345, 0.00E+00", num("B13", 12345, 8), "1.23E+04"],
  ['19200000, #,##0.0,,"M"', num("B14", 19200000, 9), "19.2M"],
  ["19.2/45.1, 0.0%", num("B15", 19.2 / 45.1, 10), "42.6%"],
  ["-1234.5, #,##0.00", num("B16", -1234.5, 11), "-1,234.50"],
  ["4800000, #,##0", num("B17", 4800000, 12), "4,800,000"],
  ["0.1 + 0.2 as stored, General: 15 significant digits", num("B18", "0.30000000000000004"), "0.3"],
  ["4800000, General", num("B19", 4800000), "4800000"],
  ["1234, text format", num("B20", 1234, 13), "1234"],
  ["46023, built-in date 14", num("B21", 46023, 14), "2026-01-01"],
  ["46023.5, built-in date and time 22", num("B22", 46023.5, 15), "2026-01-01 12:00"],
  ["46054, mmm-yy: 46023 + 31 days", num("B23", 46054, 16), "2026-02-01"],
  ["true", '<c r="B24" t="b"><v>1</v></c>', "TRUE"],
  ["false", '<c r="B25" t="b"><v>0</v></c>', "FALSE"],
  ["an error", '<c r="B26" t="e"><v>#DIV/0!</v></c>', "#DIV/0!"],
  ["a formula saved without its value", '<c r="B27"><f>NOW()</f></c>', "(no saved value)"],
  ["a formula's text", '<c r="B28" t="str"><f>"Re"&amp;"ady"</f><v>Ready</v></c>', "Ready"],
  ["rich inline text and a phonetic guide", '<c r="B29" t="inlineStr"><is><r><t xml:space="preserve">Rich </t></r><r><rPr><i/></rPr><t>text</t></r><rPh sb="0" eb="1"><t>RICH</t></rPh></is></c>', "Rich text"],
  ["an ISO date cell", '<c r="B30" t="d"><v>2026-03-14T00:00:00</v></c>', "2026-03-14"],
  ["a shared text past the table", str("B31", 99), ""],
  ["a pipe and a line break", str("B32", 2), "a \\| b c"],
  ["400 characters", str("B33", 3), "x".repeat(300) + "…"],
  ["an array formula's saved value", '<c r="B34"><f t="array" ref="B34">SUM(B17:B19*2)</f><v>19200000</v></c>', "19200000"],
  // elapsed time (ECMA-376 18.8.31): [h], [m] and [s] count hours, minutes and seconds past 24 and 60; a stored 1 is a day
  ["1.5 days of hours, built-in 46 [h]:mm:ss", num("B35", 1.5, 17), "36:00:00"],
  ["a quarter day, built-in 46", num("B36", 0.25, 17), "6:00:00"],
  ["2.5 days of hours, [h]:mm", num("B37", 2.5, 18), "60:00"],
  ["0.0625 day is 90 minutes, [mm]:ss", num("B38", 0.0625, 19), "90:00"],
  ["a quarter day, [hh]:mm", num("B39", 0.25, 20), "06:00"],
  ["0.0625 day is 5400 seconds, [s]", num("B40", 0.0625, 21), "5400"],
  ["1.5, h:mm is the time of day", num("B41", 1.5, 22), "12:00"],
  // 1.25 / 86,400 of a day is 1.25 seconds; half a day less than nothing is 12 hours less, as Excel shows it in the 1904 system
  ["1.25 seconds, [s].00", num("B42", 1.25 / 86400, 23), "1.25"],
  ["minus half a day of hours, [h]:mm", num("B43", -0.5, 18), "-12:00"],
];
const VALUE_FORMATS = { 164: "yyyy-mm-dd", 165: "yyyy-mm-dd hh:mm", 166: "h:mm:ss", 167: "[$€-407]#,##0.00", 168: '"USD "#,##0', 169: "$#,##0", 170: '#,##0,"K"', 171: "0.00E+00", 172: '#,##0.0,,"M"', 173: "0.0%", 174: "mmm-yy",
  175: "[h]:mm", 176: "[mm]:ss", 177: "[hh]:mm", 178: "[s]", 179: "[s].00" };
const VALUE_STYLES = [0, 164, 165, 166, 167, 168, 169, 170, 171, 172, 173, 4, 3, 49, 14, 22, 174, 46, 175, 176, 177, 178, 20, 179];

test("cell values read as Excel shows them, each for the reason in its row", async () => {
  // column B comes before column A in each row: cells are placed by their references, not their order
  const rows = [row(1, [inline("A1", "Cell"), inline("B1", "Shows")]), ...VALUES.map(([what, cell], i) => row(i + 2, [cell, inline("A" + (i + 2), what)]))];
  const parts = workbook({ strings: ["Cell", "Shows", "a | b\nc", "x".repeat(400)], formats: VALUE_FORMATS, xfs: VALUE_STYLES, sheets: [{ name: "Values", xml: sheetXml(rows) }] });
  const source = await read(zip(parts), "values.xlsx");
  assert.equal(source.text, ["Workbook values.xlsx · 1 sheet", "", `## Sheet “Values” · A1:B${VALUES.length + 1} · ${VALUES.length} rows · sent in full`,
    "| Row | A: Cell | B: Shows |", "|---|---|---|", ...VALUES.map(([what, , shows], i) => `| ${i + 2} | ${what} | ${shows} |`),
    `Formulas: B27 = NOW() · B28 = "Re"&"ady" · B34 = {SUM(B17:B19*2)}`].join("\n"));
  assert.deepEqual(source.readNotes, ["Workbook", "1 sheet", "3 formulas", "1 cell with a missing shared text shown empty"]);
});

// Excel's 1904 date system starts at 1904-01-01 = serial 0, 1,462 days after the 1900 system's serial 0: so 44561 + 1462 = 46023 is
// 2026-01-01. Statistics give dates in the same system.
test("a workbook in the 1904 date system shows its dates from 1904", async () => {
  const rows = [row(1, [inline("A1", "Day"), inline("B1", "Note")]), ...Array.from({ length: 600 }, (_, i) => row(i + 2, [num("A" + (i + 2), 44561 + i, 1), inline("B" + (i + 2), "n" + (i % 3))]))];
  const source = await read(zip(workbook({ date1904: true, xfs: [0, 14], sheets: [{ name: "Days", xml: sheetXml(rows) }] })), "days.xlsx");
  assert.ok(source.text.includes("\n- A: Day: 600 values; dates 2026-01-01 to 2027-08-23\n"), source.text.slice(0, 600)); // 44561 + 599 = 2026-01-01 + 599 days
  assert.ok(source.text.includes("\n| 2 | 2026-01-01 | n0 |\n| 3 | 2026-01-02 | n1 |\n"));
});

// A timesheet: 600 weeks of 30 hours and 0 to 19 quarter hours, stored as days under [h]:mm. Excel shows week 1 (30 h 15 min) as
// 30:15, and the column is hours, not dates: the statistics count them in the unit the format counts, and say so. Minutes in all are
// 600 × 1,800 + 15 × 30 × (0 + … + 19) = 1,080,000 + 85,500 = 1,165,500, so 19,425 hours, mean 32.375; the least is 30 and the most
// 34.75 (34 h 45 min).
test("hours under an elapsed-time format are shown as Excel shows them, and counted as hours with their sum", async () => {
  const rows = [row(1, [inline("A1", "Week"), inline("B1", "Hours")]), ...Array.from({ length: 600 }, (_, i) => row(i + 2, [inline("A" + (i + 2), "W" + (i + 1)), num("B" + (i + 2), (1800 + ((i + 1) % 20) * 15) / 1440, 1)]))];
  const source = await read(zip(workbook({ formats: { 164: "[h]:mm" }, xfs: [0, 164], sheets: [{ name: "Hours", xml: sheetXml(rows) }] })), "timesheet.xlsx");
  assert.ok(source.text.includes("\n- B: Hours: 600 durations in hours: min 30, max 34.75, sum 19,425, mean 32.38\n"), source.text.slice(0, 500));
  assert.ok(source.text.includes("\n| 2 | W1 | 30:15 |\n| 3 | W2 | 30:30 |\n") && source.text.includes("\n| 601 | W600 | 30:00 |\n"), source.text.slice(0, 700));
  assert.ok(!/19\d\d-\d\d-\d\d/.test(source.text), "no date of 1900");
});

// A column that holds durations and plain numbers says how many of its numbers are durations: 300 cells of 1.25 days under [h]:mm
// (30 hours each) and 300 plain 7s are 600 numbers, 9,000 + 2,100 = 11,100, mean 18.5.
test("a column of durations and plain numbers says how many are durations", async () => {
  const rows = [row(1, [inline("A1", "Week"), inline("B1", "Mixed")]), ...Array.from({ length: 600 }, (_, i) => row(i + 2, [inline("A" + (i + 2), "W" + (i + 1)), i % 2 ? num("B" + (i + 2), 7) : num("B" + (i + 2), 1.25, 1)]))];
  const source = await read(zip(workbook({ formats: { 164: "[h]:mm" }, xfs: [0, 164], sheets: [{ name: "Mixed", xml: sheetXml(rows) }] })), "mixed.xlsx");
  assert.ok(source.text.includes("\n- B: Mixed: 600 numbers, 300 of them durations in hours: min 7, max 30, sum 11,100, mean 18.5\n"), source.text.slice(0, 500));
});

// Layout: row 1's merged title is one cell, so the header is row 3 (the first of the first ten rows with two or more cells, all text);
// B3:C3 is one label over two columns; A4:A6 is one team over three rows, which each row carries. Row 5 is hidden; of the hidden
// columns D and J–XFD, only D lies in the sheet. Booked: row 1's two texts would be the header by that rule, but the table part says
// row 2 heads A2:C4.
test("merged labels repeat, merged groups fill down, hidden rows and columns are counted, and a table names its header", async () => {
  const layout = sheetXml([
    row(1, [inline("A1", "Depot rota")]),
    row(3, [inline("A3", "Team"), inline("B3", "Shift"), inline("D3", "Notes"), inline("E3", "Hours")]),
    row(4, [inline("A4", "Blue"), inline("B4", "Early"), inline("C4", "06:00"), inline("D4", "keys at gate"), num("E4", 8)]),
    row(5, [inline("B5", "Late"), inline("C5", "14:00"), num("E5", 8)], ' hidden="1"'),
    row(6, [inline("B6", "Night"), inline("C6", "22:00"), num("E6", 10)]),
    row(7, [inline("A7", "Green"), inline("B7", "Early"), inline("C7", "06:00"), num("E7", 7.5)]),
  ], { before: '<cols><col min="4" max="4" width="0" hidden="1"/><col min="10" max="16384" hidden="1"/></cols>', after: '<mergeCells count="3"><mergeCell ref="A1:E1"/><mergeCell ref="B3:C3"/><mergeCell ref="A4:A6"/></mergeCells>' });
  const booked = sheetXml([row(1, [inline("A1", "Wing"), inline("B1", "East")]), row(2, [inline("A2", "Room"), inline("B2", "Seats"), inline("C2", "Booked by")]),
    row(3, [inline("A3", "Larch"), num("B3", 12), inline("C3", "Tobin Reed")]), row(4, [inline("A4", "Ash"), num("B4", 6)])], { after: '<tableParts count="1"><tablePart r:id="rId1"/></tableParts>' });
  const table = XML + `<table xmlns="${sheets.NS}" id="1" name="Rooms" displayName="Rooms" ref="A2:C4" headerRowCount="1"><tableColumns count="3"><tableColumn id="1" name="Room"/><tableColumn id="2" name="Seats"/><tableColumn id="3" name="Booked by"/></tableColumns></table>`;
  const parts = workbook({ sheets: [{ name: "Layout", xml: layout }, { name: "Booked", xml: booked, rels: [["rId1", "table", "../tables/table1.xml"]], parts: { "xl/tables/table1.xml": table } }] });
  const source = await read(zip(parts), "rota.xlsx");
  assert.equal(source.text, `Workbook rota.xlsx · 2 sheets

## Sheet “Layout” · A1:E7 · 5 rows · 1 hidden row · 1 hidden column · sent in full
Merged: A1:E1, B3:C3, A4:A6
| Row | A: Team | B: Shift | C: Shift | D: Notes | E: Hours |
|---|---|---|---|---|---|
| 1 | Depot rota |  |  |  |  |
| 4 | Blue | Early | 06:00 | keys at gate | 8 |
| 5 | Blue | Late | 14:00 |  | 8 |
| 6 | Blue | Night | 22:00 |  | 10 |
| 7 | Green | Early | 06:00 |  | 7.5 |

## Sheet “Booked” · A1:C4 · 3 rows · sent in full
| Row | A: Room | B: Seats | C: Booked by |
|---|---|---|---|
| 1 | Wing | East |  |
| 3 | Larch | 12 | Tobin Reed |
| 4 | Ash | 6 |  |`);
});

// openpyxl writes inline strings, a table, a formula with no saved value, explicit visible states, and dates as 1904 serials it
// computed itself. Expected: worked from what the script was given. Rows: the title (1), 620 items and the total row; row 2 is the
// header (the table's). The first 30 rows sent are row 1 and rows 3–31; the last 5 are rows 619–623. Statistics cover rows 3–623.
test("a workbook from another writer (openpyxl, 1904 dates, a table, an unsaved total) reads the same way", async () => {
  const c = JSON.parse(readFileSync(resolve(FIXTURES, "stock-openpyxl.json"), "utf8"));
  const source = await read(readFileSync(resolve(FIXTURES, "stock-openpyxl.xlsx")), "stock.xlsx");
  const items = c.rows, total = 3 + items.length, line = (r, cells) => `| ${r} | ${cells.join(" | ")} |`;
  const item = (x, i) => line(i + 3, [x[0], x[1], x[2], x[3], en(x[4], 2)]);
  const units = items.map(x => x[3]), costs = items.map(x => x[4]), dates = items.map(x => x[2]).sort(), bays = ["North", "South", "East"].map(b => [b, items.filter(x => x[1] === b).length]).sort((a, b) => b[1] - a[1]);
  const most = n => n.toLocaleString("en-US", { maximumFractionDigits: 2 }), sum = list => list.reduce((a, b) => a + b, 0);
  assert.equal(source.text, `Workbook stock.xlsx · 2 sheets (“Rates” hidden) · modified ${c.modified} by ${c.author}
Named ranges: ${c.name[0]} = ${c.name[1]}

## Sheet “Stock” · A1:E${total} · ${en(items.length + 2)} rows · 1 hidden row · 1 hidden column · 35 sent, statistics over all
Merged: A1:E1
Columns (computed by Knowledge Wizard over all ${en(items.length + 1)} rows):
- A: Item: ${en(items.length + 1)} values; ${en(items.length + 1)} distinct
- B: Bay: ${en(items.length)} values; 3 distinct: ${bays.map(([b, n]) => `“${b}” ${n}`).join(", ")}
- C: Received: ${en(items.length)} values; dates ${dates[0]} to ${dates.at(-1)}
- D: Units: ${en(items.length)} numbers: min ${Math.min(...units)}, max ${Math.max(...units)}, sum ${en(sum(units))}, mean ${most(sum(units) / units.length)}
- E: Unit cost: ${en(items.length)} numbers: min ${most(Math.min(...costs))}, max ${most(Math.max(...costs))}, sum ${most(sum(costs))}, mean ${most(sum(costs) / costs.length)}
| Row | A: Item | B: Bay | C: Received | D: Units | E: Unit cost |
|---|---|---|---|---|---|
${[line(1, [c.heading, "", "", "", ""]), ...items.slice(0, 29).map(item), ...items.slice(-4).map((x, i) => item(x, items.length - 4 + i)), line(total, [c.total, "", "", "(no saved value)", ""])].join("\n")}
[Rows 32–${total - 5} not sent. The statistics above cover them.]
Formulas: D${total} = SUM(D3:D${total - 1})
Notes: ${c.note.cell} (${c.note.author}): ${c.note.text}

## Sheet “Rates” · hidden · A1:B3 · 2 rows · sent in full
| Row | A: ${c.rates[0][0]} | B: ${c.rates[0][1]} |
|---|---|---|
| 2 | ${c.rates[1][0]} | 3.5% |
| 3 | ${c.rates[2][0]} | 250 |`);
  assert.deepEqual([source.title, source.byline, source.modified], [c.title, c.author, c.modified]);
});

// The budget rule: sheets of up to 500 rows go in full; while the digest is over its target the largest full sheet becomes its
// profile and a sample; then rows are dropped from the end, and every sheet keeps its line and its profile.
test("a digest over its target turns the largest full sheets into samples, then drops rows from the end", async () => {
  const sheetOf = (n, label) => sheetXml([row(1, [inline("A1", "Item"), inline("B1", "Count")]), ...Array.from({ length: n }, (_, i) => row(i + 2, [inline("A" + (i + 2), `${label} ${i}`), num("B" + (i + 2), i)]))]);
  const bytes = zip(workbook({ sheets: [{ name: "Big", xml: sheetOf(400, "big") }, { name: "Mid", xml: sheetOf(120, "mid") }, { name: "Small", xml: sheetOf(20, "small") }] }));
  const at = maxChars => read(bytes, "three.xlsx", { globals: { cfg: { maxChars } } });
  const sent = source => source.sheets.map(s => s.sentRows);
  const full = await at(8000000);
  assert.deepEqual(sent(full), [400, 120, 20]);
  const one = await at(full.text.length - 1);
  assert.deepEqual(sent(one), [35, 120, 20], "the largest full sheet first");
  assert.ok(one.text.length <= full.text.length - 1);
  const two = await at(one.text.length - 1);
  assert.deepEqual(sent(two), [35, 35, 20]);
  const smallRows = section(two, "Small").split("\n").filter(l => /^\| \d+ \|/.test(l)).reduce((n, l) => n + l.length + 1, 0);
  const three = await at(two.text.length - smallRows / 4);
  assert.deepEqual(sent(three).slice(0, 2), [35, 35], "rows go from the last sheet first");
  assert.ok(sent(three)[2] < 20 && sent(three)[2] > 0, String(sent(three)));
  assert.ok(three.text.length <= two.text.length - smallRows / 4);
  const none = await at(1);
  assert.deepEqual(sent(none), [0, 0, 0]);
  for (const name of ["Big", "Mid", "Small"]) assert.match(section(none, name), new RegExp(`^## Sheet “${name}” · A1:B\\d+ · \\d+ rows · 0 sent, statistics over all\\nColumns \\(computed by Knowledge Wizard over all \\d+ rows\\):\\n- A: Item: `));
  assert.ok(none.readNotes.includes("“Small”: 0 of 20 rows sent, statistics over all"));
});

// ---------- bounds and hostile files ----------
test("hostile and odd workbooks: a sheet of 600 MB, a missing sheet, strict namespaces, 20,000 cells in a row, parts that are never opened", async () => {
  const head = Buffer.from(XML + `<worksheet xmlns="${sheets.NS}"><sheetData>`), tail = Buffer.from("</sheetData></worksheet>");
  const big = workbook({ sheets: [{ name: "Big", xml: "" }] });
  big["xl/worksheets/sheet1.xml"] = { deflated: await office.spaces(600, head, tail) };
  const bigSource = await read(zip(big), "bomb.xlsx");
  assert.equal(bigSource.text, "Workbook bomb.xlsx · 1 sheet\n\n## Sheet “Big” · empty · only its first 256 MB read");
  assert.deepEqual(bigSource.readNotes, ["Workbook", "1 sheet", "“Big”: only its first 256 MB read"]);

  const missing = workbook({ sheets: [{ name: "Here", xml: sheetXml([row(1, [num("A1", 1)])]) }, { name: "Gone", xml: "" }] });
  delete missing["xl/worksheets/sheet2.xml"];
  const gone = await read(zip(missing), "gone.xlsx");
  assert.equal(gone.text, "Workbook gone.xlsx · 2 sheets\n\n## Sheet “Here” · A1 · 1 row · sent in full\n| Row | A |\n|---|---|\n| 1 | 1 |\n\n## Sheet “Gone” · missing from the file");
  assert.ok(gone.readNotes.includes("“Gone” missing from the file"));

  // strict Open XML: other namespaces for the sheet and the relationships, the same local names
  const STRICT = "http://purl.oclc.org/ooxml/spreadsheetml/main", STRICT_REL = "http://purl.oclc.org/ooxml/officeDocument/relationships";
  const strict = workbook({ sheets: [{ name: "Strict", xml: XML + `<worksheet xmlns="${STRICT}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Strict</t></is></c><c r="B1"><v>2</v></c></row></sheetData></worksheet>` }] });
  strict["xl/workbook.xml"] = XML + `<workbook xmlns="${STRICT}" xmlns:rel="${STRICT_REL}" conformance="strict"><sheets><sheet name="Strict" sheetId="1" rel:id="rId1"/></sheets></workbook>`;
  strict["xl/_rels/workbook.xml.rels"] = office.rels([["rId1", STRICT_REL + "/worksheet", "worksheets/sheet1.xml"]]);
  assert.equal((await read(zip(strict), "strict.xlsx")).text, "Workbook strict.xlsx · 1 sheet\n\n## Sheet “Strict” · A1:B1 · 1 row · sent in full\n| Row | A | B |\n|---|---|---|\n| 1 | Strict | 2 |");

  // 20,000 cells in a row: a sheet has 16,384 columns (A to XFD), and cells past them are not read
  const wide = await read(zip(workbook({ sheets: [{ name: "Wide", xml: sheetXml([`<row r="1">${"<c><v>7</v></c>".repeat(20000)}</row>`]) }] })), "wide.xlsx");
  assert.match(wide.text, /^Workbook wide\.xlsx · 1 sheet\n\n## Sheet “Wide” · A1:XFD1 · 1 row · sent in full\n\| Row \| A \| B \| /);
  assert.equal(wide.text.split("\n").at(-1), `| 1 | ${Array(16384).fill("7").join(" | ")} |`);
  assert.ok(wide.readNotes.includes("3,616 cells past column XFD not read"));

  // links to other workbooks, macros, data connections and pivot caches are never opened: here each is a part no reader would accept
  const linked = workbook({ sheets: [{ name: "Linked", xml: sheetXml([row(1, [num("A1", 5)])]) }], workbookRels: [["rId80", "externalLink", "externalLinks/externalLink1.xml"],
    ["rId81", "http://schemas.microsoft.com/office/2006/relationships/vbaProject", "vbaProject.bin"], ["rId82", "connections", "connections.xml"], ["rId83", "pivotCacheDefinition", "pivotCache/pivotCacheDefinition1.xml"]] });
  for (const part of ["xl/externalLinks/externalLink1.xml", "xl/vbaProject.bin", "xl/connections.xml", "xl/pivotCache/pivotCacheDefinition1.xml"]) linked[part] = '<!DOCTYPE x [<!ENTITY a "a">]><x>&a;</x>';
  const links = await read(zip(linked), "linked.xlsm");
  assert.equal(links.text, "Workbook linked.xlsm · 1 sheet\n\n## Sheet “Linked” · A1 · 1 row · sent in full\n| Row | A |\n|---|---|\n| 1 | 5 |");
  assert.deepEqual(links.readNotes, ["Workbook", "1 sheet", "links to other workbooks not followed", "macros not read", "data connections not used", "pivot tables read from their cells"]);
});

// The bounds of one workbook: 1,000,000 rows and 5,000,000 cells. Rows of one number each, 0 to 999 over and over: the first
// 1,000,000 sum to 1,000 × (0 + … + 999) = 1,000 × 499,500 = 499,500,000. A sheet after the bound is not read.
test("a workbook is read to 1,000,000 rows and 5,000,000 cells, and the statistics say they cover what was read", async () => {
  const many = Array.from({ length: 1000001 }, (_, i) => `<row><c><v>${i % 1000}</v></c></row>`).join("");
  const long = await read(zip(workbook({ sheets: [{ name: "Long", xml: sheetXml([many]) }, { name: "After", xml: sheetXml([row(1, [num("A1", 1)])]) }] })), "long.xlsx");
  assert.equal(long.text.split("\n").slice(0, 6).join("\n"), `Workbook long.xlsx · 2 sheets

## Sheet “Long” · A1:A1000000 · 1,000,000 rows read, more not read · 35 sent, statistics over all read
Columns (computed by Knowledge Wizard over all 1,000,000 rows read):
- A: 1,000,000 numbers: min 0, max 999, sum 499,500,000, mean 499.5
| Row | A |`);
  assert.ok(long.text.includes("\n| 1000000 | 999 |\n[Rows 31–999,995 not sent. The statistics above cover them.]\n\n## Sheet “After” · not read: reading stopped at the workbook's first 1,000,000 rows"), long.text.slice(-400));
  assert.deepEqual(long.readNotes, ["Workbook", "2 sheets", "“Long”: 35 of 1,000,000 rows sent, statistics over all", "reading stopped after 1,000,000 rows", "“After” not read"]);
  // 1,000 rows of 5,000 cells are 5,000,000; the row after them is not read
  const cells = await read(zip(workbook({ sheets: [{ name: "Cells", xml: sheetXml([Array.from({ length: 1001 }, () => `<row>${"<c><v>1</v></c>".repeat(5000)}</row>`).join("")]) }] })), "cells.xlsx");
  assert.match(cells.text, /\n## Sheet “Cells” · A1:GJH1000 · 1,000 rows read, more not read · 35 sent, statistics over all read\n/);
  assert.ok(cells.readNotes.includes("reading stopped after 5,000,000 cells"));
});

// How far the heap grows while a file is read: measured after a garbage collection at each of the reader's pauses, and when it asks
// for a sheet's chart, which is when it holds all that the workbook's sheets share
async function heapGrowth(bytes, name, edit) {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc"), samples = [], sample = () => { gc(); samples.push(process.memoryUsage().heapUsed); };
  class Measured extends MessageChannel { constructor() { super(); sample(); } }
  gc();
  const base = process.memoryUsage().heapUsed, source = await read(bytes, name, { globals: { MessageChannel: Measured, sample }, edit, setup: `OFFICE_READERS.chart = async () => (sample(), "the chart")` });
  return { source, samples: samples.length, mb: Math.round((Math.max(...samples) - base) / 2 ** 20) };
}

// While a sheet of 200,000 rows is read, rows are not kept, only the first ones and the last five, so the heap stays within a bound
// that keeping every row would pass many times over (the same reader made to keep every row is checked against it too).
test("memory stays flat while a sheet of 200,000 rows is read", async () => {
  const bytes = zip(sheets.budget(200000)), measured = ({ samples, mb }) => ({ samples, mb });
  const flat = measured(await heapGrowth(bytes, "budget.xlsx")), all = measured(await heapGrowth(bytes, "budget.xlsx", s => s.replace("if (sheet.head.length < SHEET_FULL_ROWS) sheet.head.push(row);", "sheet.head.push(row);")));
  console.log(JSON.stringify({ flat, keepingEveryRow: all }));
  assert.ok(flat.samples > 10, "measured during the read");
  assert.ok(flat.mb < 48, `heap grew by ${flat.mb} MB`);
  assert.ok(all.mb >= 48, `keeping every row grows it by ${all.mb} MB, which the bound would catch`);
});

// A workbook's lists are kept as far as they are shown. 300,000 notes written from the last row up: the 200 listed are those of A1
// to A200, the first by cell, and the others are counted; 500 on one cell of a second sheet are listed in the file's order. Kept
// whole, the notes are 300,000 objects of some 120 bytes, 36 MB. Then a table of 3,000,000 empty shared texts between two that cells
// use: an empty one takes no room, a cell that names one is empty, and only the cell that names a text past the table counts as
// missing it. Kept whole, the table is 3,000,000 entries of 8 bytes, 24 MB.
test("a workbook's notes and its empty shared texts are counted, and only what is shown is kept", async () => {
  const note = (ref, text) => `<comment ref="${ref}" authorId="0"><text><t>${text}</t></text></comment>`, one = sheetXml([row(1, [num("A1", 1)])]);
  const part = list => XML + `<comments xmlns="${sheets.NS}"><authors><author>A</author></authors><commentList>${list.join("")}</commentList></comments>`;
  // each file is built in a call of its own, so that nothing of its making is still held when the heap is first measured
  const notes = () => zip(workbook({ sheets: [
    { name: "Up", xml: one, rels: [["rId1", "comments", "../comments1.xml"]], parts: { "xl/comments1.xml": part(Array.from({ length: 300000 }, (_, i) => note("A" + (300000 - i), "n" + (300000 - i)))) } },
    { name: "One", xml: one, rels: [["rId1", "comments", "../comments2.xml"]], parts: { "xl/comments2.xml": part(Array.from({ length: 500 }, (_, i) => note("B2", "t" + i))) } }] }));
  const noted = await heapGrowth(notes(), "notes.xlsx");
  assert.equal(section(noted.source, "Up").split("\n").at(-1), `Notes: ${Array.from({ length: 200 }, (_, k) => `A${k + 1} (A): n${k + 1}`).join(" · ")} · and 299800 more`);
  assert.equal(section(noted.source, "One").split("\n").at(-1), `Notes: ${Array.from({ length: 200 }, (_, k) => `B2 (A): t${k}`).join(" · ")} · and 300 more`);
  assert.ok(noted.source.readNotes.includes("300,500 notes"), String(noted.source.readNotes));
  // the sheet has a chart, so that the heap is measured while the sheet is read, with the table whole. The cells name texts 0,
  // 3,000,001, 1,500,000 and 3,000,002: with a text after the empty ones the table holds 3,000,002, without it 3,000,001
  const drawn = { rels: [["rId1", "drawing", "../drawings/drawing1.xml"]], parts: { "xl/drawings/_rels/drawing1.xml.rels": office.rels([["rId1", "chart", "../charts/chart1.xml"]]),
    "xl/drawings/drawing1.xml": XML + `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${sheets.REL}"><c:chart r:id="rId1"/></xdr:wsDr>` } };
  const cells = sheetXml([row(1, [str("A1", 0), str("B1", 3000001), str("C1", 1500000), str("D1", 3000002), num("E1", 7)])]);
  const texts = last => zip(workbook({ sheets: [{ name: "S", xml: cells, ...drawn }], parts: { "xl/sharedStrings.xml": XML + `<sst xmlns="${sheets.NS}"><si><t>Head</t></si>${"<si/>".repeat(3000000)}${last}</sst>` } }));
  const sheet = (b, missing) => [`Workbook strings.xlsx · 1 sheet\n\n## Sheet “S” · A1:E1 · 1 row · sent in full\n| Row | A | B | C | D | E |\n|---|---|---|---|---|---|\n| 1 | Head | ${b} |  |  | 7 |\nCharts: the chart`,
    ["Workbook", "1 sheet", "1 chart read as data", `${missing} with a missing shared text shown empty`]];
  const shared = await heapGrowth(texts("<si><t>Tail</t></si>"), "strings.xlsx"), empty = await heapGrowth(texts(""), "strings.xlsx");
  assert.deepEqual([shared.source.text, shared.source.readNotes], sheet("Tail", "1 cell"));
  assert.deepEqual([empty.source.text, empty.source.readNotes], sheet("", "2 cells"));
  console.log(JSON.stringify({ notes: { samples: noted.samples, mb: noted.mb }, sharedTexts: { samples: shared.samples, mb: shared.mb }, emptyToTheEnd: { samples: empty.samples, mb: empty.mb } }));
  assert.ok(noted.samples > 2 && shared.samples > 2 && empty.samples > 2, "measured during the reads");
  assert.ok(noted.mb < 8, `300,000 notes held ${noted.mb} MB`);
  assert.ok(shared.mb < 8 && empty.mb < 8, `3,000,000 empty shared texts held ${shared.mb} MB, and ${empty.mb} MB with none after them`);
});

// ---------- citations of cells ----------
// sheetCells(source, sheet, range): the sheet by name in any case, the cells of the range that were sent with their column labels
// and each row's first text, the statistics of its columns when the range spans the rows not sent, and each number divided by a
// thousand, a million and a billion where that is 1 or more (so "4.8 million" is checked against 4,800,000).
test("a cited cell range is checked against the cells sent, and against the statistics when it spans the rows not sent", async () => {
  const { run } = reader(), source = await run("readDocumentFile")(new Blob([zip(sheets.budget(200000))]), "budget.xlsx"), cells = (...a) => structuredClone(run("sheetCells")(source, ...a));
  const f3 = cells("Summary", "F3");
  assert.deepEqual([f3.sent, f3.cells], [true, [["F3", "19.2M"]]]);
  for (const word of ["Total", "Schools", "19.2M"]) assert.ok(f3.text.includes(word), word);
  const row3 = cells("summary", "$B$3–E3");
  assert.deepEqual(row3.cells, [["B3", "4,800,000"], ["C3", "4,900,000"], ["D3", "4,700,000"], ["E3", "4,800,000"]]);
  for (const scaled of ["4800", "4.8", "4.9", "4.7"]) assert.ok(row3.text.split(/\s+/).includes(scaled), scaled);
  const amounts = cells("Transactions", "C2:C200001");
  assert.ok(amounts.sent && amounts.text.includes("- C: Amount: 200,000 numbers: min 0, max 99,999.25, sum 9,999,975,000, mean 49,999.88"), amounts.text.slice(0, 300));
  assert.equal(amounts.cells.length, 35);
  assert.ok(amounts.text.split(/\s+/).includes("10"), "9,999,975,000 is 10 billion to three decimals");
  assert.deepEqual(cells("Transactions", "C40000"), { sent: false, cells: [], text: "C: Amount" });
  assert.deepEqual(cells("Transactions", "B2:B3").cells, [["B2", "Schools"], ["B3", "Roads"]]);
  assert.equal(run("sheetCells")(source, "Nowhere", "A1"), null);
  assert.equal(run("sheetCells")(source, "Summary", "not a range"), null);
});

// The header row has no "| <row> |" line: its cells are the column labels ("B: Q1"), which were sent. Summary's header is row 2 and
// Transactions' row 1 (make-sheets.cjs budgetDigest); Lookups has none, so its row 1 is a row like any other.
test("a cited header cell holds its column's label, which was sent, in its place among the rows", async () => {
  const { run } = reader(), source = await run("readDocumentFile")(new Blob([zip(sheets.budget(2000))]), "budget.xlsx"), cells = (...a) => structuredClone(run("sheetCells")(source, ...a));
  assert.deepEqual(structuredClone(source.sheets).map(s => [s.name, s.header]), [["Summary", 2], ["Transactions", 1], ["Lookups", undefined]]);
  assert.deepEqual(cells("Summary", "B2"), { sent: true, cells: [["B2", "Q1"]], text: "B: Q1" });
  assert.deepEqual(cells("Summary", "A1:B3").cells, [["A1", "2026 budget by department"], ["A2", "Department"], ["B2", "Q1"], ["A3", "Schools"], ["B3", "4,800,000"]]);
  assert.deepEqual(cells("Transactions", "C1"), { sent: true, cells: [["C1", "Amount"]], text: "C: Amount" });
  assert.deepEqual(cells("Lookups", "A1").cells, [["A1", "VAT rate"]]);
  assert.deepEqual(cells("Summary", "B20"), { sent: false, cells: [], text: "B: Q1" }, "a row below the sheet is not its header");
});

// Whole columns, as a model cites a figure it took from a column's statistics ("[S1 Transactions!D:E]" in the live suite's answers):
// every row of them. So they hold what the same columns hold when cited by all their rows, which the tests above check by hand.
test("cited whole columns are every row of them: the cells sent, and the statistics over the rows that were not", async () => {
  const { run } = reader(), source = await run("readDocumentFile")(new Blob([zip(sheets.budget(200000))]), "budget.xlsx"), cells = (...a) => structuredClone(run("sheetCells")(source, ...a));
  const amounts = cells("Transactions", "C:C");
  assert.deepEqual(amounts, cells("Transactions", "C1:C200001"));
  assert.ok(amounts.sent && amounts.text.includes("- C: Amount: 200,000 numbers: min 0, max 99,999.25, sum 9,999,975,000, mean 49,999.88"), amounts.text.slice(0, 300));
  assert.deepEqual(amounts.cells[0], ["C1", "Amount"]);
  assert.deepEqual(cells("transactions", "$B – $C"), cells("Transactions", "B1:C200001"));
  assert.deepEqual(cells("Summary", "b:c"), cells("Summary", "B1:C9999999"));
  for (const range of ["B:", ":C", "B", "B4:C", "B:C4", "B:C:D"]) assert.equal(run("sheetCells")(source, "Summary", range), null, range);
});

// A request that cut the digest carried only stretches of it, [start, end) each: the fourth argument. budget.xlsx's digest is 3,216
// characters (make-sheets.cjs budgetDigest): Summary is characters 127-971; of Transactions (973-3101) the statistics end at 1,412, the
// line of column labels is 1,413-1,468, row 12 is 1,930-1,973, row 13 starts at 1,974 with "| 13 | 2026-01-12 | Parks " up to 2,000,
// rows 199,997-200,001 are 2,803-3,040 and the line naming the rows not sent is 3,041-3,101; Lookups is 3,103-3,216.
test("cited cells are those in the stretches of the digest the request carried, a row cut by it up to its last whole cell", async () => {
  const { run } = reader(), source = await run("readDocumentFile")(new Blob([zip(sheets.budget(200000))]), "budget.xlsx"), cells = (...a) => structuredClone(run("sheetCells")(source, ...a));
  assert.deepEqual([source.text.length, source.text.slice(1974, 2000)], [3216, "| 13 | 2026-01-12 | Parks "]);
  const first = [[0, 2000]];
  assert.deepEqual(cells("Summary", "F3", first), cells("Summary", "F3"));
  assert.deepEqual(cells("Transactions", "C12", first), cells("Transactions", "C12"));
  assert.deepEqual(cells("Transactions", "C12", first).cells, [["C12", "79,190.50"]]);
  assert.deepEqual(cells("Transactions", "A13:D13", first).cells, [["A13", "2026-01-12"]], "Parks may go on past the cut");
  // its text is the column's label, the row's first text and 2026 in thousands, all of which were sent
  assert.deepEqual(cells("Transactions", "C13", first), { sent: false, cells: [], text: "C: Amount\n2026-01-12\n2 2.03 2.026" });
  assert.deepEqual(cells("Transactions", "C200001").cells, [["C200001", "92,081.75"]]);
  assert.deepEqual(cells("Transactions", "C200001", first), { sent: false, cells: [], text: "C: Amount" });
  assert.deepEqual(cells("Lookups", "B1").cells, [["B1", "20.0%"]]);
  assert.deepEqual(cells("Lookups", "B1", first), { sent: false, cells: [], text: "" });
  // the statistics were carried, and the range spans the rows the digest leaves out: rows 2-12 and the statistics of the column
  const amounts = cells("Transactions", "C:C", first);
  assert.deepEqual(amounts.cells.map(([ref]) => ref), ["C1", ...Array.from({ length: 11 }, (_, i) => "C" + (i + 2))]);
  assert.ok(amounts.text.includes("sum 9,999,975,000") && !amounts.text.includes("92,081.75"), amounts.text.slice(0, 400));
  // what the model read of the rest (source-tools.js) is carried too: the sheet Lookups, or rows without the line of their labels
  assert.deepEqual(cells("Lookups", "B1", [[0, 2000], [3103, 3216]]), cells("Lookups", "B1"));
  // a read that goes on from the cut gives the rest of row 13: stretches that touch or overlap are one, in whatever order they come
  for (const stretches of [[[0, 2000], [2000, 3216]], [[2000, 3216], [0, 2000]], [[0, 2000], [1990, 2100]]]) assert.deepEqual(cells("Transactions", "C13", stretches), cells("Transactions", "C13"), JSON.stringify(stretches));
  // a stretch that starts inside a row whose start was not sent gives no cell of that row: the model was not told which row it is
  assert.deepEqual(cells("Transactions", "C13", [[0, 1900], [2000, 2100]]).cells, []);
  const tail = cells("Transactions", "C200001", [[0, 1000], [2803, 3041]]);
  assert.deepEqual([tail.sent, tail.cells, tail.text.includes("Amount")], [true, [["C200001", "92,081.75"]], false]);
  assert.deepEqual(cells("Transactions", "C:C", [[0, 1000], [2803, 3041]]).cells.map(([ref]) => ref), ["C199997", "C199998", "C199999", "C200000", "C200001"]);
});

// The documents suite's workbook (tests/live/documents-digests.cjs) is this reader's digest of kelderwick-budget-2027.xlsx, and holds
// the facts the suite checks, as the generator summed them
test("the documents suite's workbook digest is what the reader makes of the workbook built from its facts", async () => {
  const source = await read(zip(sheets.kelderwick()), "kelderwick-budget-2027.xlsx");
  assert.equal(source.text, WORKBOOK);
  const k = sheets.KELDERWICK;
  for (const fact of ["| 8 | Total | 11,300,000 | 12,400,000 | 12,600,000 | 11,400,000 | 47.7M |", "| 3 | Schools | 5,100,000 | 5,250,000 | 5,050,000 | 5,400,000 | 20.8M |", "| 9 | Schools share | 43.6% |",
    "| 4 | Roads | 2,400,000 | 2,900,000 | 3,100,000 | 2,200,000 | 10.6M |", "F4 (Owen Lark): includes the Millbrook bridge resurfacing", `sum ${en(k.cents / 100, 2)}`,
    `“no” ${en(k.declined)}`, `${en(k.suppliers)} distinct`, "| 2 | Levy rate | 2.15% |"]) assert.ok(WORKBOOK.includes(fact), fact);
  assert.deepEqual(source.sheets.map(({ start, end, header, ...s }) => s), [{ name: "Summary", hidden: false, rows: 8, sentRows: 8 }, { name: "Transactions", hidden: false, rows: 120000, sentRows: 35 }, { name: "Rates", hidden: true, rows: 2, sentRows: 2 }]);
});
