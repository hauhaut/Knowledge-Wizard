// CSV and TSV files read into the spreadsheet digest (sheets.js, sheet-digest.js): the delimiter and the encoding a file is read by,
// its numbers and dates as written, its header, and where a damaged file stops. Expected values come from what the generator wrote
// (tests/fixtures/office/make-sheets.cjs, which sums what it writes), from values worked by hand in the comments, or from the
// messages the reader promises. Workbooks are in sheets.test.cjs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const sheets = require("../fixtures/office/make-sheets.cjs");

const src = require("../src.cjs"), { en } = sheets;

// the readers alone, with what a browser gives them and nothing that reaches a network: no fetch, no XMLHttpRequest
function reader(globals = {}) {
  const ctx = vm.createContext({ Blob, DecompressionStream, TextDecoder, MessageChannel, performance, URL, console, ...globals });
  for (const file of ["office.js", "sheet-digest.js", "sheets.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return code => vm.runInContext(code, ctx);
}
const read = (bytes, name, { type, globals, signal } = {}) => reader(globals)("readDocumentFile")(new Blob([bytes], { type }), name, signal).then(s => s && structuredClone(s));
const refused = (bytes, name, options) => read(bytes, name, options).then(() => "read", e => e.message);
const csv = (text, name, options) => read(Buffer.isBuffer(text) ? text : Buffer.from(text), name, options);

test("a CSV reads into the digest of one sheet named after the file, with quotes, its delimiter and its encoding", async () => {
  // RFC 4180: a quoted field keeps its delimiter and line break; a doubled quote is one. The header is row 1. A line break in a cell
  // is shown as a space, so the table stays one row per line.
  const quoted = await csv('Name,Qty,Price\r\nPen,3,2.50\r\n"Smith, J",12,"1,200.00"\r\n"say ""hi""\nthere",0,1\r\n', "orders.csv");
  assert.equal(quoted.text, `CSV orders.csv · separated by ,

## Sheet “orders” · A1:C4 · 3 rows · sent in full
| Row | A: Name | B: Qty | C: Price |
|---|---|---|---|
| 2 | Pen | 3 | 2.50 |
| 3 | Smith, J | 12 | 1,200.00 |
| 4 | say "hi" there | 0 | 1 |`);
  assert.deepEqual({ ...quoted, text: undefined, sheets: undefined, outline: undefined }, { title: "orders.csv", format: "csv", kind: "spreadsheet", totalChars: quoted.text.length, text: undefined, sheets: undefined, outline: undefined,
    readNotes: ["CSV", "3 rows", "sent in full", "separated by ,"] });
  // semicolons outnumber commas in the first lines: the European Excel CSV; windows-1252, since the bytes are not UTF-8 (é is 0xE9)
  const latin = await csv(Buffer.from("Café;Prix\nCrème brûlée;4,50\nThé;2\n", "latin1"), "carte.csv");
  assert.equal(latin.text, "CSV carte.csv · separated by ; · windows-1252\n\n## Sheet “carte” · A1:B3 · 2 rows · sent in full\n| Row | A: Café | B: Prix |\n|---|---|---|\n| 2 | Crème brûlée | 4,50 |\n| 3 | Thé | 2 |");
  // tabs in a .tsv, and tabs that are most of a .csv's delimiters; UTF-16 by its byte order mark
  const tabs = "Bay\tUnits\nNorth\t5\nSouth, East\t7\n", expected = name => `TSV ${name}.tsv · separated by tabs\n\n## Sheet “${name}” · A1:B3 · 2 rows · sent in full\n| Row | A: Bay | B: Units |\n|---|---|---|\n| 2 | North | 5 |\n| 3 | South, East | 7 |`;
  assert.equal((await csv(tabs, "bays.tsv")).text, expected("bays"));
  assert.equal((await csv(tabs, "bays.csv")).text, expected("bays").replace("TSV bays.tsv", "CSV bays.csv"));
  assert.equal((await csv(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(tabs, "utf16le")]), "wide.tsv")).text, expected("wide"));
  // a type alone names it a CSV
  assert.equal((await csv("a,b\n1,2\n", "export", { type: "text/csv" })).sheets[0].name, "export");
});

// ledger.csv: 600 rows; the amounts carry thousands commas, which count as numbers since the delimiter is not a comma; the dates are
// ISO, so they count as dates. Shown exactly as written.
test("a large CSV is profiled over every row, with numbers and dates as written", async () => {
  const { text, rows } = sheets.ledgerCsv(600), source = await csv(Buffer.from(text), "ledger.csv");
  const cents = rows.map(t => t.cents), sum = cents.reduce((a, b) => a + b, 0) / 100, dates = rows.map(t => t.date).sort();
  const count = values => [...values.reduce((m, v) => m.set(v, (m.get(v) || 0) + 1), new Map())].sort((a, b) => b[1] - a[1]);
  const shown = (t, i) => `| ${i + 2} | ${t.date} | ${t.department} | ${t.supplier.replace(/\n/g, " ")} | ${en(t.cents / 100, 2)} | ${t.approved} |`;
  const most = n => n.toLocaleString("en-US", { maximumFractionDigits: 2 }), listed = values => count(values).map(([v, n]) => `“${v.replace(/\n/g, " ")}” ${n}`).join(", ");
  assert.equal(source.text, `CSV ledger.csv · separated by ;

## Sheet “ledger” · A1:E601 · 600 rows · 35 sent, statistics over all
Columns (computed by Knowledge Wizard over all 600 rows):
- A: Date: 600 values; dates ${dates[0]} to ${dates.at(-1)}
- B: Department: 600 values; 3 distinct: ${listed(rows.map(t => t.department))}
- C: Supplier: 600 values; 4 distinct: ${listed(rows.map(t => t.supplier))}
- D: Amount: 600 numbers: min ${most(Math.min(...cents) / 100)}, max ${most(Math.max(...cents) / 100)}, sum ${most(sum)}, mean ${most(sum / 600)}
- E: Approved: 600 values; 2 distinct: ${listed(rows.map(t => t.approved))}
| Row | A: Date | B: Department | C: Supplier | D: Amount | E: Approved |
|---|---|---|---|---|---|
${[...rows.slice(0, 30).map(shown), ...rows.slice(-5).map((t, i) => shown(t, 595 + i))].join("\n")}
[Rows 32–596 not sent. The statistics above cover them.]`);
  assert.deepEqual(source.readNotes, ["CSV", "600 rows", "35 sent, statistics over all", "separated by ;"]);
  // with commas as the delimiter, 1,200.00 must have been quoted, and is not counted as a number
  const commas = await csv(["Item,Price", ...Array.from({ length: 600 }, (_, i) => i % 2 ? `x${i},2.50` : `x${i},"1,200.00"`)].join("\n"), "prices.csv");
  assert.ok(commas.text.includes("\n- B: Price: 600 values; 300 numbers: min 2.5, max 2.5, sum 750, mean 2.5; 300 texts, 1 distinct: “1,200.00” 300\n"), commas.text.slice(0, 500));
});

// A CSV separated by semicolons is a European Excel's: the comma is the decimal sign, and a point between groups of three digits
// separates thousands. Each column is 600 values, so that its statistics are written, and each figure is worked here by hand.
// Weights of 1,010 g to 7,000 g in steps of 10 g, written in kg: their sum is 600 × 1,000 + 10 × (600 × 601 / 2) = 2,403,000 g,
// so 2,403 kg, and their mean 2,403 / 600 = 4.005 kg. Prices: 400 of 2,5 and 200 of 1,250 are 1,000 + 250 = 1,250, mean 2.0833.
// Amounts: 300 of 1.250,50 and 300 of 12.500 are 375,150 + 3,750,000 = 4,125,150, mean 6,875.25. In a file separated by tabs the
// same 1,250 stays 1250 and 2,5 stays a text: 300 of 1,250 are 375,000.
test("in a CSV separated by semicolons the comma is the decimal sign and the point separates thousands", async () => {
  const column = (name, value, extension = "csv") => csv(["Artikel;" + name, ...Array.from({ length: 600 }, (_, i) => `A${i + 1};${value(i + 1)}`)].join("\r\n").replace(/;/g, extension === "csv" ? ";" : "\t") + "\r\n", "liste." + extension);
  const statistics = source => source.text.split("\n").find(line => line.startsWith("- B: "));
  const weights = await column("Gewicht kg", i => `${Math.floor((1000 + 10 * i) / 1000)},${String((1000 + 10 * i) % 1000).padStart(3, "0")}`);
  assert.equal(statistics(weights), "- B: Gewicht kg: 600 numbers: min 1.01, max 7, sum 2,403, mean 4.005");
  assert.ok(weights.text.includes("\n| 2 | A1 | 1,010 |\n"), "cells are shown as written");
  assert.equal(statistics(await column("Preis", i => i % 3 ? "2,5" : "1,250")), "- B: Preis: 600 numbers: min 1.25, max 2.5, sum 1,250, mean 2.083");
  assert.equal(statistics(await column("Betrag", i => i % 2 ? "1.250,50" : "12.500")), "- B: Betrag: 600 numbers: min 1,250.5, max 12,500, sum 4,125,150, mean 6,875.25");
  assert.equal(statistics(await column("Menge", i => i % 2 ? "1,250" : "2,5", "tsv")), "- B: Menge: 600 values; 300 numbers: min 1,250, max 1,250, sum 375,000, mean 1,250; 300 texts, 1 distinct: “2,5” 300");
});

// One column: a text over a number is the column's name, not one of its values. 300 of 0.2 and 300 of 0.1 are 60 + 30 = 90, mean
// 0.15. A list of texts keeps its first line as a row, since nothing says it is a name.
// A semicolon is also what pandas and R write between fields when asked to, and they keep the decimal point. The file says which it
// is: when what is read first holds a number that only a decimal point explains (2.5, 0.125, 1234.5) and none that only a decimal
// comma explains (2,5, 1.250,50), the point is its decimal sign and a comma between groups of three digits separates thousands, as
// in any other file. The 600 weights 1.010 to 7.000 sum to 2,403 (csv.test's test above); with one value of 2.5 that is 601 numbers,
// 2,405.5 and a mean of 4.0025. A file that shows neither is read as a European Excel's: 1.010 is 1010.
test("a CSV separated by semicolons whose numbers show a decimal point keeps the point as its decimal sign", async () => {
  const file = rows => csv(["id;value", ...rows].join("\n") + "\n", "export.csv"), statistics = source => source.text.split("\n").find(line => line.startsWith("- B: "));
  const weights = Array.from({ length: 600 }, (_, i) => `A${i + 1};${Math.floor((1010 + 10 * i) / 1000)}.${String((1010 + 10 * i) % 1000).padStart(3, "0")}`);
  assert.deepEqual([weights[0], weights[599]], ["A1;1.010", "A600;7.000"]);
  assert.equal(statistics(await file(["Z0;2.5", ...weights])), "- B: value: 601 numbers: min 1.01, max 7, sum 2,405.5, mean 4.002");
  assert.equal(statistics(await file([...weights, "Z0;2.5"])), "- B: value: 601 numbers: min 1.01, max 7, sum 2,405.5, mean 4.002", "wherever in what is read first the number stands");
  assert.equal(statistics(await file(weights)), "- B: value: 600 numbers: min 1,010, max 7,000, sum 2,403,000, mean 4,005");
  // 300 of 2.5 and 300 of 1,250 are 750 + 375,000
  assert.equal(statistics(await file(Array.from({ length: 600 }, (_, i) => `A${i};${i % 2 ? "1,250" : "2.5"}`))), "- B: value: 600 numbers: min 2.5, max 1,250, sum 375,750, mean 626.25");
  // one decimal comma among them and the file is a European Excel's again: 1,250 is 1.25, and 299 of 2.5 with one 2,5 are still 2.5 each
  assert.equal(statistics(await file(Array.from({ length: 600 }, (_, i) => `A${i};${i === 0 ? "2,5" : i % 2 ? "1,250" : "2.5"}`))), "- B: value: 600 numbers: min 1.25, max 2.5, sum 1,125, mean 1.875");
});

// What says which sign a file uses is its fields, not what a quoted text holds between semicolons: “see 1;2.5;3” is one field and no
// number. A quoted field that is a number is one: "2.5" beside 599 of 1.250 makes them 1.25 each, 2.5 + 748.75.
test("a quoted text that holds semicolons and numbers does not decide a file's decimal sign; a quoted number does", async () => {
  const file = first => csv(["id;value", ...Array.from({ length: 600 }, (_, i) => i ? `A${i};1.250` : first)].join("\n") + "\n", "export.csv"), statistics = source => source.text.split("\n").find(line => line.startsWith("- B: "));
  assert.equal(statistics(await file('"see 1;2.5;3";1.250')), "- B: value: 600 numbers: min 1,250, max 1,250, sum 750,000, mean 1,250");
  assert.equal(statistics(await file('A0;"2.5"')), "- B: value: 600 numbers: min 1.25, max 2.5, sum 751.25, mean 1.252");
  // a quote inside a field (a 3.5" disk) opens nothing, as the reader takes it: the 598 values of 2.5 between two such rows still say
  // the point is the decimal sign, so 1.005 is 1.005: 598 x 2.5 + 2 x 1.005 = 1,497.01
  const disks = await csv(["name;note;value", ...Array.from({ length: 600 }, (_, i) => i % 599 ? `A${i};x;2.5` : 'Disk 3.5";x;1.005')].join("\n") + "\n", "disks.csv");
  assert.equal(disks.text.split("\n").find(line => line.startsWith("- C: ")), "- C: value: 600 numbers: min 1.005, max 2.5, sum 1,497.01, mean 2.495");
});

test("a one-column CSV's header is its column's name, not a row", async () => {
  const tenths = await csv("n\n" + Array.from({ length: 600 }, (_, i) => i % 2 ? "0.1" : "0.2").join("\n") + "\n", "tenths.csv");
  assert.equal(tenths.text.split("\n").slice(0, 7).join("\n"), `CSV tenths.csv · separated by ,

## Sheet “tenths” · A1:A601 · 600 rows · 35 sent, statistics over all
Columns (computed by Knowledge Wizard over all 600 rows):
- A: n: 600 numbers: min 0.1, max 0.2, sum 90, mean 0.15
| Row | A: n |
|---|---|`);
  assert.deepEqual(tenths.readNotes, ["CSV", "600 rows", "35 sent, statistics over all", "separated by ,"]);
  assert.equal((await csv("Ash\nBirch\nCedar\n", "trees.csv")).text, "CSV trees.csv · separated by ,\n\n## Sheet “trees” · A1:A3 · 3 rows · sent in full\n| Row | A |\n|---|---|\n| 1 | Ash |\n| 2 | Birch |\n| 3 | Cedar |");
});

test("a CSV that leaves a quote open, or has a row over 1 MB, stops with the row", async () => {
  assert.equal(await refused(Buffer.from('a,b\n1,"open\n2,3\n'), "open.csv"), "open.csv: row 2 has an unclosed quote.");
  assert.equal(await refused(Buffer.from('a,b\n1,2\n"' + "x".repeat(1.1 * 2 ** 20) + "\n4,5\n"), "runaway.csv"), "runaway.csv: row 3 has an unclosed quote.");
  assert.equal(await refused(Buffer.from("a,b\n" + "y".repeat(1.1 * 2 ** 20) + "\n"), "long.csv"), "long.csv: row 2 is longer than 1 MB.");
  // the reading time and Stop hold for a CSV as for any file: each look at the clock is a second later here, and Stop ends it
  let now = 0;
  const large = Buffer.from(sheets.ledgerCsv(50000).text);
  assert.equal(await refused(large, "slow.csv", { globals: { performance: { now: () => (now += 1000) } } }), "Reading slow.csv took longer than 30 s and was stopped.");
  const stop = new AbortController(), reading = read(large, "ledger.csv", { signal: stop.signal }).then(() => "read", e => e.name);
  setTimeout(() => stop.abort(), 5);
  assert.equal(await reading, "AbortError");
});
