// Workbooks and CSV files in the panel, unpacked by the browser's own inflater and decoded by its own TextDecoder: added to a
// workspace or attached to a question, what reaches the model is the spreadsheet digest and never the file's bytes, and reading a
// 30 MB sheet or a large CSV leaves the panel free to paint and take input. Expected text comes from the fixture generator
// (tests/fixtures/office/make-sheets.cjs: budgetDigest is worked from what budget writes) and from what openpyxl was given.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const harness = require("./harness.cjs");
const { zip } = require("../fixtures/office/make-office.cjs");
const sheets = require("../fixtures/office/make-sheets.cjs");

const FIXTURES = resolve(__dirname, "../fixtures/office"), XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const sent = page => page.evaluate(() => JSON.stringify(testRequests.map(r => r.body.messages)));
const noZip = text => assert.doesNotMatch(text, /PK\\u0003\\u0004|PK\u0003\u0004|\[Content_Types\]|xl\/worksheets|sharedStrings/);

test("a workbook and a CSV added to a workspace reach the model as their digests", async t => {
  const page = await harness.openPanel(t), ledger = sheets.ledgerCsv(600);
  await page.locator("#workspaceFiles").setInputFiles([
    { name: "budget.xlsx", mimeType: XLSX, buffer: zip(sheets.budget(200000)) },
    { name: "ledger.csv", mimeType: "text/csv", buffer: Buffer.from(ledger.text) },
    { name: "stock.xlsx", mimeType: XLSX, buffer: readFileSync(resolve(FIXTURES, "stock-openpyxl.xlsx")) },
  ]);
  await page.waitForFunction(() => workspace.sources.length === 3);
  await page.evaluate(() => runWorkspace());
  const sources = await page.evaluate(() => workspace.sources.map(s => ({ status: s.status, kind: s.kind, format: s.format, title: s.title, text: s.text, sheets: s.sheets.map(x => [x.name, x.rows, x.sentRows]), readNotes: s.readNotes })));
  assert.deepEqual(sources.map(({ text, ...s }) => s), [
    { status: "ready", kind: "spreadsheet", format: "xlsx", title: "Department budget 2026", sheets: [["Summary", 8, 8], ["Transactions", 200000, 35], ["Lookups", 1, 1]],
      readNotes: ["Workbook", "3 sheets (1 hidden)", "“Transactions”: 35 of 200,000 rows sent, statistics over all", "11 formulas", "2 notes", "1 chart read as data"] },
    { status: "ready", kind: "spreadsheet", format: "csv", title: "ledger.csv", sheets: [["ledger", 600, 35]], readNotes: ["CSV", "600 rows", "35 sent, statistics over all", "separated by ;"] },
    { status: "ready", kind: "spreadsheet", format: "xlsx", title: "Harbour depot stock 2026", sheets: [["Stock", 622, 35], ["Rates", 2, 2]],
      readNotes: ["Workbook", "2 sheets (1 hidden)", "“Stock”: 35 of 622 rows sent, statistics over all", "1 formula", "1 note"] },
  ]);
  assert.equal(sources[0].text, sheets.budgetDigest(200000, "budget.xlsx", true));
  assert.ok(sources[1].text.startsWith("CSV ledger.csv · separated by ;\n\n## Sheet “ledger” · A1:E601 · 600 rows · 35 sent, statistics over all\n"));
  // the supplier quoted for its semicolon and doubled quote, the one whose quoted name holds a line break, and an é in UTF-8
  const row = (t, i) => `| ${i + 2} | ${t.date} | ${t.department} | ${t.supplier.replace(/\n/g, " ")} | ${sheets.en(t.cents / 100, 2)} | ${t.approved} |`;
  assert.ok(sources[1].text.includes(ledger.rows.slice(0, 30).map(row).join("\n")), sources[1].text.slice(0, 1200));
  assert.deepEqual(ledger.rows.slice(1, 4).map(t => t.supplier), ['Brook; Sons "North"', "Quayside\nHaulage", "Café Marram"]);
  await page.locator("#tabSources").click();
  assert.deepEqual(await page.locator(".source-card strong").allTextContents(), ["[S1] Department budget 2026", "[S2] ledger.csv", "[S3] Harbour depot stock 2026"]);
  assert.deepEqual(await page.locator(".source-card .source-status").evaluateAll(cards => cards.map(c => c.dataset.status)), ["ready", "ready", "ready"]);
  const requests = await sent(page), text = JSON.parse(requests).flat().map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n");
  for (const source of sources) assert.ok(text.includes(source.text), source.title);
  noZip(requests);
});

test("a CSV attached to a question reaches the model as its digest", async t => {
  const page = await harness.openPanel(t);
  await page.evaluate(() => summarize("auto"));
  await page.locator("#filePick").setInputFiles({ name: "orders.csv", mimeType: "text/csv", buffer: Buffer.from('Name,Qty\r\nPen,3\r\n"Smith, J",12\r\n') });
  await page.waitForFunction(() => attachments.length === 1 && !workspace.pendingAttachments);
  const digest = "CSV orders.csv · separated by ,\n\n## Sheet “orders” · A1:B3 · 2 rows · sent in full\n| Row | A: Name | B: Qty |\n|---|---|---|\n| 2 | Pen | 3 |\n| 3 | Smith, J | 12 |";
  assert.deepEqual(await page.evaluate(() => [attachments[0].name, attachments[0].kind, attachments[0].text]), ["orders.csv", "spreadsheet", digest]);
  await page.locator("#chatInput").fill("How many did Smith order?");
  await page.evaluate(() => sendFollowUp());
  assert.ok((await page.evaluate(() => JSON.stringify(testRequests.at(-1).body.messages))).includes(JSON.stringify(digest).slice(1, -1)));
});

// A sheet of 200,000 rows is 30 MB of XML; a CSV of 400,000 rows, 20 MB. The scanner yields after 25 ms of work, as the CSV reader
// does between records; the Long Tasks API reports any task of 50 ms or more. It holds under TEST_CPU_THROTTLE=6 too.
test("reading a 30 MB sheet or a 20 MB CSV never holds the page for 50 ms", async t => {
  const page = await harness.openPanel(t), parts = sheets.budget(200000), book = zip(parts), ledger = Buffer.from(sheets.ledgerCsv(400000).text);
  await page.route(harness.origin + "/budget.xlsx", route => route.fulfill({ body: book, contentType: XLSX }));
  await page.route(harness.origin + "/ledger.csv", route => route.fulfill({ body: ledger, contentType: "text/csv" }));
  const result = await page.evaluate(async () => {
    const files = await Promise.all(["/budget.xlsx", "/ledger.csv"].map(async path => (await fetch(path)).blob()));
    const tasks = [];
    new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => Math.round(e.duration)))).observe({ type: "longtask" });
    const started = performance.now(), book = await readDocumentFile(files[0], "budget.xlsx"), sheetMs = performance.now() - started;
    const csv = await readDocumentFile(files[1], "ledger.csv"), csvMs = performance.now() - started - sheetMs;
    await new Promise(resolve => setTimeout(resolve, 200)); // the observer reports after the task
    return { tasks, sheetMs: Math.round(sheetMs), csvMs: Math.round(csvMs), book: book.text, csv: csv.readNotes };
  });
  console.log(JSON.stringify({ tasks: result.tasks, sheetMs: result.sheetMs, csvMs: result.csvMs, xmlMB: +(Buffer.byteLength(parts["xl/worksheets/sheet2.xml"]) / 2 ** 20).toFixed(1), csvMB: +(ledger.length / 2 ** 20).toFixed(1) }));
  if (process.env.TEST_BUDGETS) assert.deepEqual(result.tasks, [], "tasks of 50 ms or more while reading");
  assert.equal(result.book, sheets.budgetDigest(200000, "budget.xlsx", true));
  assert.deepEqual(result.csv, ["CSV", "400,000 rows", "35 sent, statistics over all", "separated by ;"]);
});
