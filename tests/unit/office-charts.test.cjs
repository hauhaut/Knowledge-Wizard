// Charts read as data (office-charts.js), here through Word documents, which hand each chart to the chart reader where it stands:
// the title, the type, each series' name, cells, categories and values as the file saved them, at most 10 series of 50 points, and
// nothing from a workbook the chart links to. Expected values come from what the chart was built with (make-slides.cjs), worked by
// hand where a number format turns them into what the chart shows.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const office = require("../fixtures/office/make-office.cjs");
const slides = require("../fixtures/office/make-slides.cjs");

const src = require("../src.cjs");

// office.js, docx.js and the chart reader, with nothing that reaches a network
function readerFor(files = ["office.js", "docx.js", "office-charts.js"]) {
  const ctx = vm.createContext({ Blob, File, DecompressionStream, TextDecoder, MessageChannel, performance, URL, console });
  for (const file of files) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return bytes => vm.runInContext("readDocumentFile", ctx)(new Blob([bytes]), "chart.docx").then(s => structuredClone(s));
}
const read = readerFor();
// a Word document that holds one chart and nothing else, so its text is the chart's
const C = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const withChart = (xml, chartRels) => office.zip({ ...office.docxParts(`<w:p><w:r><w:drawing><wp:inline><wp:docPr id="1" name="Chart 1"/><a:graphic><a:graphicData uri="${C}"><c:chart r:id="rId8"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`),
  "word/_rels/document.xml.rels": office.rels([["rId8", "chart", "charts/chart1.xml"]]), "word/charts/chart1.xml": xml, ...(chartRels && { "word/charts/_rels/chart1.xml.rels": chartRels }) });

// ORCHARD_CHART: a column chart (barChart with barDir col) with axis titles, two series of four months in columns B and C, values
// in #,##0 (1062 is shown 1,062); the data label "Record month" and the series filtered out in an extension are not series
const ORCHARD = `Chart “Tonnes per month” (column chart; axis titles “Month”, “Tonnes”; categories Sheet1!A2:A5)
- 2025 (Sheet1!B2:B5): Aug: 310; Sep: 520; Oct: 940; Nov: 210
- 2026 (Sheet1!C2:C5): Aug: 280; Sep: 575; Oct: 1,062; Nov: 333`;

test("a chart reads as its title, type, axes, and each series' cells, categories and values as the file saved them", async () => {
  const source = await read(withChart(slides.chart(slides.ORCHARD_CHART), slides.chartRels()));
  assert.equal(source.text, ORCHARD);
  assert.deepEqual(source.readNotes, ["1 chart read as data"]);
});

// 46023 is 2026-01-01 (25569, 1970-01-01, + 20454 days), 46054 is 31 days later and 46082 28 after that; in a file that counts from
// 1904 the same serials are 1,462 days later: 2030-01-02, 2030-02-02, 2030-03-02. 0.0% shows 0.426 as 42.6%; a saved
// 0.30000000000000004 is 0.3 to 15 digits; [$€-407]#,##0.00 groups thousands and keeps the saved decimals.
test("dates, percentages and grouped numbers read as the chart shows them, from the stored numbers", async () => {
  const dated = { cats: ["46023", "46054", "46082"], catFormat: "mmm\\-yy", series: [{ name: "Share", ref: "B", values: ["0.426", "0.30000000000000004", "1"] }], format: "0.0%", type: "line" };
  assert.equal((await read(withChart(slides.chart(dated)))).text, "Chart (line chart; categories Sheet1!A2:A4)\n- Share (Sheet1!B2:B4): 2026-01-01: 42.6%; 2026-02-01: 30%; 2026-03-01: 100%");
  assert.equal((await read(withChart(slides.chart({ ...dated, date1904: true })))).text, "Chart (line chart; categories Sheet1!A2:A4)\n- Share (Sheet1!B2:B4): 2030-01-02: 42.6%; 2030-02-02: 30%; 2030-03-02: 100%");
  const money = { cats: ["Fuel", "Crew"], series: [{ name: "Q3", ref: "B", values: ["2350000.5", "0.30000000000000004"] }], format: "[$€-407]#,##0.00", dir: "bar" };
  assert.equal((await read(withChart(slides.chart(money)))).text, "Chart (bar chart; categories Sheet1!A2:A3)\n- Q3 (Sheet1!B2:B3): Fuel: 2,350,000.5; Crew: 0.3");
});

// 12 series of 60 points each: 10 series are written, each with its first 50 points and the 10 others counted; 2 series are counted
test("at most 10 series of 50 points are written, and what is left out is counted", async () => {
  const cats = Array.from({ length: 60 }, (_, i) => `W${i + 1}`), letters = "BCDEFGHIJKLM";
  const series = Array.from({ length: 12 }, (_, s) => ({ name: `Line ${s + 1}`, ref: letters[s], values: cats.map((_, i) => String(s * 100 + i)) }));
  const expected = ["Chart “Weekly picks” (column chart; categories Sheet1!A2:A61)",
    ...series.slice(0, 10).map(s => `- ${s.name} (Sheet1!${s.ref}2:${s.ref}61): ${s.values.slice(0, 50).map((v, i) => `${cats[i]}: ${v}`).join("; ")}; and 10 more points`),
    "- and 2 more series"].join("\n");
  assert.equal((await read(withChart(slides.chart({ title: "Weekly picks", cats, series })))).text, expected);
});

// A chart whose file kept no values (no caches) still says what it plots; one linked to another workbook is read from the values it
// saved, and that workbook is never opened (this context has no fetch) nor named in the text
test("a chart with no saved values says so, and a linked workbook is never followed", async () => {
  const bare = { title: "Ridership", type: "line", cats: ["Q1", "Q2", "Q3", "Q4"], series: [{ name: "Passengers", ref: "B", values: [], noCache: true }] };
  assert.equal((await read(withChart(slides.chart(bare)))).text, "Chart “Ridership” (line chart; categories Sheet1!A2:A5)\n- Series 1 (Sheet1!B2:B5): no values saved in the file");
  const linked = await read(withChart(slides.chart(slides.ORCHARD_CHART), slides.chartRels(true)));
  assert.equal(linked.text, ORCHARD.replace("Sheet1!A2:A5)", "Sheet1!A2:A5; values as last saved from a linked workbook)"));
  assert.ok(!/Finance|harvest-2026/.test(JSON.stringify(linked)));
});

// A combination chart names both types; a scatter chart's points are x: y; a blank point is left out
test("combination and scatter charts read each series with its own type and points", async () => {
  const ser = (i, x, y, xs, ys) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:v>Series ${String.fromCharCode(65 + i)}</c:v></c:tx>` +
    `<c:${x}><c:numRef><c:f>Data!$A$2:$A$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/>${xs.map((v, k) => v == null ? "" : `<c:pt idx="${k}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:${x}>` +
    `<c:${y}><c:numRef><c:f>Data!$${"BC"[i]}$2:$${"BC"[i]}$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/>${ys.map((v, k) => v == null ? "" : `<c:pt idx="${k}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:${y}></c:ser>`;
  const space = plot => office.XML + `<c:chartSpace xmlns:c="${C}" xmlns:a="${slides.A}"><c:chart><c:plotArea><c:layout/>${plot}</c:plotArea></c:chart></c:chartSpace>`;
  const combo = space(`<c:barChart><c:barDir val="col"/>${ser(0, "cat", "val", [2024, 2025, 2026], [5, 7, 9])}</c:barChart><c:lineChart>${ser(1, "cat", "val", [2024, 2025, 2026], [1.5, null, 2.5])}</c:lineChart>`);
  assert.equal((await read(withChart(combo))).text, "Chart (column and line chart; categories Data!A2:A4)\n- Series A (Data!B2:B4): 2024: 5; 2025: 7; 2026: 9\n- Series B (Data!C2:C4): 2024: 1.5; 2026: 2.5");
  const scatter = space(`<c:scatterChart><c:scatterStyle val="lineMarker"/>${ser(0, "xVal", "yVal", [0.5, 1, 2], [10, 20, 40])}</c:scatterChart>`);
  assert.equal((await read(withChart(scatter))).text, "Chart (scatter chart; categories Data!A2:A4)\n- Series A (Data!B2:B4): 0.5: 10; 1: 20; 2: 40");
});

// memo.docx's chart part holds no chart; an attached deck's own chart reads with the deck (tests/unit/pptx.test.cjs)
test("a chart in the Word fixture reads as data where it stands, and a chart part with nothing in it is counted as not read", async () => {
  const chart = slides.chart({ title: "Load by cable", cats: ["Cable 1", "Cable 2", "Cable 3", "Cable 4"], axes: ["", "kN"], series: [{ name: "Test load", ref: "B", values: ["412", "398", "405", "377"] }] });
  const source = await read(office.zip({ ...office.memoParts(), "word/charts/chart1.xml": chart }));
  const table = `Chart “Load by cable” (column chart; axis titles “kN”; categories Sheet1!A2:A5)\n- Test load (Sheet1!B2:B5): Cable 1: 412; Cable 2: 398; Cable 3: 405; Cable 4: 377`;
  assert.equal(source.text, office.MEMO.markdown.replace("Load test results [chart: Load by cable]\n\n", `Load test results [chart: Load by cable]\n\n${table}\n\n`));
  assert.deepEqual(source.readNotes, ["2 comments", "4 tracked changes (text shown accepted)", "1 image not read", "1 chart read as data", "numbered lists shown as bullets", "equations shown as plain text", "headers and footers skipped"]);
  const empty = await read(readFileSync(resolve(__dirname, "../fixtures/office/memo.docx")));
  assert.equal(empty.text, office.MEMO.markdown);
  assert.ok(empty.readNotes.includes("1 chart not read"));
});
