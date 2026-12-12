// Workbooks and CSV files with invented content for the spreadsheet reader's tests, built with make-office.cjs's ZIP and package
// helpers. Every figure a test expects is counted or summed here from what is written, or worked by hand in a comment.
//   node tests/fixtures/office/make-sheets.cjs     writes ledger.xlsx and ledger.csv next to this file
//   require("./make-sheets.cjs")                     the builders, for the large and hostile files the tests make in memory
const fs = require("node:fs"), path = require("node:path");
const { zip, rels, contentTypes, core, esc, XML, TYPES } = require("./make-office.cjs");

const NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main", REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CORE_REL = "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
const SHEET = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml";
const en = (n, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const most = n => n.toLocaleString("en-US", { maximumFractionDigits: 2 });

// A workbook's parts. sheets: [{ name, xml, hidden ("hidden" or "veryHidden"), target (a part name, written as an absolute
// relationship target), rels, parts }]; strings: the shared strings, plain or as the XML inside <si>; formats: custom number formats
// { id: code }; xfs: the number format of each cell style, in the order cells name them by s; names: [[name, ref, attributes]]
function workbook({ sheets, strings = [], formats = {}, xfs = [0], names = [], date1904, properties, workbookRels = [], parts = {} }) {
  const target = (s, i) => s.target || `xl/worksheets/sheet${i + 1}.xml`;
  const out = {
    "[Content_Types].xml": contentTypes({ "/xl/workbook.xml": TYPES.xlsx, ...Object.fromEntries(sheets.map((s, i) => ["/" + target(s, i), SHEET])), "/docProps/core.xml": "application/vnd.openxmlformats-package.core-properties+xml",
      "/xl/sharedStrings.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml", "/xl/styles.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml" }),
    "_rels/.rels": rels([["rId1", "officeDocument", "xl/workbook.xml"], ...(properties ? [["rId2", CORE_REL, "docProps/core.xml"]] : [])]),
    "xl/workbook.xml": XML + `<workbook xmlns="${NS}" xmlns:r="${REL}"><workbookPr${date1904 ? ' date1904="1"' : ' date1904="false"'}/><sheets>` +
      sheets.map((s, i) => `<sheet name="${esc(s.name)}" sheetId="${i + 1}"${s.hidden ? ` state="${s.hidden}"` : ""} r:id="rId${i + 1}"/>`).join("") + "</sheets>" +
      (names.length ? `<definedNames>${names.map(([name, ref, more = ""]) => `<definedName name="${name}"${more}>${esc(ref)}</definedName>`).join("")}</definedNames>` : "") + "</workbook>",
    "xl/_rels/workbook.xml.rels": rels([...sheets.map((s, i) => [`rId${i + 1}`, "worksheet", s.target ? "/" + s.target : `worksheets/sheet${i + 1}.xml`]),
      ["rId90", "sharedStrings", "sharedStrings.xml"], ["rId91", "styles", "styles.xml"], ...workbookRels]),
    "xl/sharedStrings.xml": XML + `<sst xmlns="${NS}" count="${strings.length}" uniqueCount="${strings.length}">${strings.map(s => `<si>${s.startsWith("<") ? s : `<t xml:space="preserve">${esc(s)}</t>`}</si>`).join("")}</sst>`,
    // the second style in cellStyleXfs is a date: a reader that counted those styles with the cells' own would show a date where there is none
    "xl/styles.xml": XML + `<styleSheet xmlns="${NS}"><numFmts count="${Object.keys(formats).length}">${Object.entries(formats).map(([id, code]) => `<numFmt numFmtId="${id}" formatCode="${esc(code).replace(/"/g, "&quot;")}"/>`).join("")}</numFmts>` +
      `<cellStyleXfs count="2"><xf numFmtId="0"/><xf numFmtId="14"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.map(id => `<xf numFmtId="${id}" xfId="0" applyNumberFormat="1"/>`).join("")}</cellXfs></styleSheet>`,
  };
  if (properties) out["docProps/core.xml"] = core(properties);
  sheets.forEach((s, i) => {
    out[target(s, i)] = s.xml;
    if (s.rels) out[target(s, i).replace(/[^/]+$/, file => `_rels/${file}.rels`)] = rels(s.rels);
    Object.assign(out, s.parts);
  });
  return Object.assign(out, parts);
}

// cells: a number (s: its style), a shared string by index, an inline string, a formula with its saved value
const num = (ref, v, s) => `<c r="${ref}"${s ? ` s="${s}"` : ""}><v>${v}</v></c>`;
const str = (ref, i, s) => `<c r="${ref}" t="s"${s ? ` s="${s}"` : ""}><v>${i}</v></c>`;
const inline = (ref, text) => `<c r="${ref}" t="inlineStr"><is><t>${esc(text)}</t></is></c>`;
const sheetXml = (rows, { before = "", after = "" } = {}) => XML + `<worksheet xmlns="${NS}" xmlns:r="${REL}">${before}<sheetData>${rows.join("")}</sheetData>${after}</worksheet>`;
const row = (r, cells, attributes = "") => `<row r="${r}"${attributes}>${cells.join("")}</row>`;
// a sheet's comments: legacy notes [[ref, author, text]], whose text opens with the author's name as Excel writes it
const comments = notes => XML + `<comments xmlns="${NS}"><authors>${[...new Set(notes.map(n => n[1]))].map(a => `<author>${esc(a)}</author>`).join("")}</authors><commentList>` +
  notes.map(([ref, author, text], _, all) => `<comment ref="${ref}" authorId="${[...new Set(all.map(n => n[1]))].indexOf(author)}"><text><r><rPr><b/></rPr><t>${esc(author)}:</t></r><r><t xml:space="preserve">\n${esc(text)}</t></r></text></comment>`).join("") + "</commentList></comments>";
// a drawing that holds one chart, and the chart: a bar chart of cached values
const drawing = name => XML + `<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><xdr:twoCellAnchor><xdr:graphicFrame><xdr:nvGraphicFramePr><xdr:cNvPr id="2" name="${name}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>` +
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id="rId1"/></a:graphicData></a:graphic></xdr:graphicFrame></xdr:twoCellAnchor></xdr:wsDr>`;
const chart = (title, ref, labels, values) => XML + `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><c:chart><c:title><c:tx><c:rich><a:p><a:r><a:t>${esc(title)}</a:t></a:r></a:p></c:rich></c:tx></c:title><c:plotArea><c:barChart><c:ser><c:idx val="0"/>` +
  `<c:cat><c:strRef><c:f>${ref.replace(/F/g, "A")}</c:f><c:strCache>${labels.map((l, i) => `<c:pt idx="${i}"><c:v>${esc(l)}</c:v></c:pt>`).join("")}</c:strCache></c:strRef></c:cat>` +
  `<c:val><c:numRef><c:f>${ref}</c:f><c:numCache>${values.map((v, i) => `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>`).join("")}</c:numCache></c:numRef></c:val></c:ser></c:barChart></c:plotArea></c:chart></c:chartSpace>`;
const withChart = (title, sheetRef, labels, values) => ({
  rels: [["rId1", "drawing", "../drawings/drawing1.xml"], ["rId2", "comments", "../comments1.xml"]],
  parts: { "xl/drawings/drawing1.xml": drawing(title), "xl/drawings/_rels/drawing1.xml.rels": rels([["rId1", "chart", "../charts/chart1.xml"]]), "xl/charts/chart1.xml": chart(title, sheetRef, labels, values) },
});

// A summary sheet: a merged title in row 1, the header in row 2, a row per department with its four quarters and a total formula
// copied down (one shared formula), the totals of each quarter in row 8 (one shared formula copied right) and the first department's
// share in row 9. Styles: 1 #,##0, 4 #,##0.0,,"M" (millions), 3 0.0%.
function summarySheet(title, departments, sid) {
  const total = departments.reduce((n, [, q]) => n + q.reduce((a, b) => a + b, 0), 0), quarter = k => departments.reduce((n, [, q]) => n + q[k], 0);
  const rows = [row(1, [str("A1", sid(title))]), row(2, ["Department", "Q1", "Q2", "Q3", "Q4", "Total"].map((h, i) => str("ABCDEF"[i] + 2, sid(h))))];
  departments.forEach(([name, q], i) => {
    const r = i + 3, sum = q.reduce((a, b) => a + b, 0);
    rows.push(row(r, [str("A" + r, sid(name)), ...q.map((v, k) => num("BCDE"[k] + r, v, 1)),
      `<c r="F${r}" s="4">${i === 0 ? '<f t="shared" ref="F3:F7" si="0">SUM(B3:E3)</f>' : '<f t="shared" si="0"/>'}<v>${sum}</v></c>`]));
  });
  rows.push(row(8, [str("A8", sid("Total")), ...[0, 1, 2, 3, 4].map(k => `<c r="${"BCDEF"[k]}8" s="${k === 4 ? 4 : 1}">${k === 0 ? '<f t="shared" ref="B8:F8" si="1">SUM(B3:B7)</f>' : '<f t="shared" si="1"/>'}<v>${k === 4 ? total : quarter(k)}</v></c>`)]));
  rows.push(row(9, [str("A9", sid(departments[0][0] + " share")), `<c r="B9" s="3"><f>F3/F8</f><v>${departments[0][1].reduce((a, b) => a + b, 0) / total}</v></c>`]));
  return { xml: sheetXml(rows, { after: '<mergeCells count="1"><mergeCell ref="A1:F1"/></mergeCells><drawing r:id="rId1"/>' }), total };
}

// shared strings by first use: sid(text) is its index
function stringTable(first = []) {
  const list = [...first], at = new Map(list.map((s, i) => [s, i]));
  return { list, sid: s => at.get(s) ?? (at.set(s, list.length), list.push(s) - 1) };
}

// ---------- budget.xlsx: the workbook the spreadsheet digest is described with ----------
// Summary as above, with a threaded comment on B4 (and the placeholder note Excel keeps beside it), a note on F4 and a chart.
// Transactions: `count` rows of a date, a department, an amount and, every 50th row, a note, written with the x: prefix of the Open
// XML SDK and named by an absolute relationship target. Lookups: hidden, holding the named range TaxRate. styles.xml is stored.
const BUDGET_DEPARTMENTS = [["Schools", [4800000, 4900000, 4700000, 4800000]], ["Roads", [2400000, 2400000, 2400000, 2400000]], ["Health", [1800000, 1800000, 1800000, 1800000]],
  ["Parks", [1200000, 1200000, 1200000, 1200000]], ["Admin", [1075000, 1075000, 1075000, 1075000]]];
const DAY = 864e5, transaction = i => ({ day: i % 365, department: ["Schools", "Roads", "Health", "Parks"][i % 4], amount: ((i * 7919) % 100000) + 0.25 * (i % 4), note: i % 50 ? "" : `batch ${i / 50} & check` });

function budget(count = 200000) {
  // "Admin" is two runs of rich text beside a phonetic guide, which is not part of the text
  const { list: strings, sid } = stringTable(["Admin"]);
  strings[0] = '<r><rPr><b/></rPr><t>Ad</t></r><r><t>min</t></r><rPh sb="0" eb="1"><t>PHONETIC</t></rPh><phoneticPr fontId="0"/>';
  const summary = summarySheet("2026 budget by department", BUDGET_DEPARTMENTS, sid);
  const head = `<x:row r="1">${["Date", "Department", "Amount", "Note"].map((h, i) => `<x:c r="${"ABCD"[i]}1" t="s"><x:v>${sid(h)}</x:v></x:c>`).join("")}</x:row>`, body = [];
  for (let i = 0; i < count; i++) {
    const t = transaction(i), r = i + 2;
    body.push(`<x:row r="${r}"><x:c r="A${r}" s="2"><x:v>${46023 + t.day}</x:v></x:c><x:c r="B${r}" t="s"><x:v>${sid(t.department)}</x:v></x:c><x:c r="C${r}" s="5"><x:v>${t.amount}</x:v></x:c>` +
      (t.note ? `<x:c r="D${r}" t="inlineStr"><x:is><x:t>${esc(t.note)}</x:t></x:is></x:c>` : "") + "</x:row>");
  }
  const transactions = XML + `<x:worksheet xmlns:x="${NS}"><x:dimension ref="A1:D${count + 1}"/><x:sheetData>${head}${body.join("")}</x:sheetData></x:worksheet>`;
  const persons = XML + '<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><person displayName="Ilsa Moor" id="{6A1E0F2B-0000-4000-8000-000000000001}" userId="ilsa" providerId="None"/></personList>';
  const threaded = XML + '<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"><threadedComment ref="B4" dT="2026-11-20T09:00:00.00" personId="{6A1E0F2B-0000-4000-8000-000000000001}" id="{0F1E2D3C-0000-4000-8000-000000000002}"><text>excludes VAT</text></threadedComment></ThreadedComments>';
  const parts = workbook({
    strings, formats: { 164: '#,##0.0,,"M"', 165: "yyyy\\-mm\\-dd", 166: "0.0%" }, xfs: [0, 3, 14, 166, 164, 4],
    properties: { title: "Department budget 2026", creator: "Wenna Strand", modified: "2026-11-30T16:20:00Z" },
    names: [["TaxRate", "Lookups!$B$1"], ["_xlnm._FilterDatabase", "Transactions!$A$1:$D$5", ' localSheetId="1" hidden="1"']],
    workbookRels: [["rId92", "http://schemas.microsoft.com/office/2017/10/relationships/person", "persons/person.xml"]],
    parts: { "xl/persons/person.xml": persons },
    sheets: [
      { name: "Summary", xml: summary.xml, ...withChart("Budget by department", "Summary!$F$3:$F$7", BUDGET_DEPARTMENTS.map(d => d[0]), BUDGET_DEPARTMENTS.map(d => d[1].reduce((a, b) => a + b, 0))) },
      { name: "Transactions", xml: transactions, target: "xl/worksheets/sheet2.xml" },
      { name: "Lookups", hidden: "hidden", xml: sheetXml([row(1, [str("A1", sid("VAT rate")), num("B1", 0.2, 3)])]) },
    ],
  });
  parts["xl/worksheets/_rels/sheet1.xml.rels"] = rels([["rId1", "drawing", "../drawings/drawing1.xml"], ["rId2", "comments", "../comments1.xml"],
    ["rId4", "http://schemas.microsoft.com/office/2017/10/relationships/threadedComment", "../threadedComments/threadedComment1.xml"]]);
  parts["xl/comments1.xml"] = comments([["B4", "tc={0F1E2D3C-0000-4000-8000-000000000002}", "[Threaded comment]\n\nYour version of Excel allows you to read this threaded comment.\n\nComment:\n    excludes VAT"], ["F4", "Odo Brenn", "includes the bridge levy"]]);
  parts["xl/threadedComments/threadedComment1.xml"] = threaded;
  parts["xl/styles.xml"] = { data: parts["xl/styles.xml"], stored: true };
  return parts;
}

// What budget(count) reads as, worked by hand from what budget writes:
// - Summary's 8 rows are rows 1 and 3–9; row 2 is the header (the first of the first ten rows with two or more cells, all text). Row
//   1's merged title is a single cell, so it is shown as a row, not taken as the header. #,##0 groups thousands. #,##0.0,,"M" scales
//   by 1,000 for each trailing comma: 19,200,000 / 10^6 = 19.2 → 19.2M; Admin 4 × 1,075,000 = 4,300,000 → 4.3M; the total 45,100,000
//   → 45.1M. 0.0% on 19.2/45.1 = 0.42572… → 42.6%. The threaded comment on B4 stands for its placeholder note; F4's note drops the
//   author's name that opens it. The chart is counted, not read, while no chart reader is registered; with one (`charts`, as in the
//   panel) it follows the notes as the chart reader writes it: its title, its kind (a barChart with no direction is a bar chart), the
//   range of its categories, and its one series with its range and the values the chart saved, which carry no number format, each
//   after its category. Ranges are written without their $ signs. Formulas: the two shared
//   groups once each, B9 by itself.
// - Transactions: row 1 is the header, `count` rows below it. Dates are serials 46023 + day: 46023 is 2026-01-01 (25569 + 20454
//   days), so day k is 1 January 2026 plus k days. Amounts show #,##0.00. Statistics are summed here over every row written.
// - Lookups is hidden, last; its one row has a number, so it has no header row: columns are letters only. 0.2 under 0.0% is 20.0%.
function budgetDigest(count = 200000, name = "budget.xlsx", charts = false) {
  const chart = !charts ? "" : `
Charts:
Chart “Budget by department” (bar chart; categories Summary!A3:A7)
- Series 1 (Summary!F3:F7): ${BUDGET_DEPARTMENTS.map(d => `${d[0]}: ${d[1].reduce((a, b) => a + b, 0)}`).join("; ")}`;
  const t = Array.from({ length: count }, (_, i) => transaction(i)), amounts = t.map(x => x.amount), sum = amounts.reduce((a, b) => a + b, 0);
  const iso = day => new Date(Date.UTC(2026, 0, 1) + day * DAY).toISOString().slice(0, 10);
  const shown = (x, i) => `| ${i + 2} | ${iso(x.day)} | ${x.department} | ${en(x.amount, 2)} | ${x.note} |`;
  const departments = ["Schools", "Roads", "Health", "Parks"].map(d => [d, t.filter(x => x.department === d).length]).sort((a, b) => b[1] - a[1]);
  const notes = t.filter(x => x.note).length, low = list => list.reduce((a, b) => Math.min(a, b)), high = list => list.reduce((a, b) => Math.max(a, b)), days = t.map(x => x.day);
  return `Workbook ${name} · 3 sheets (“Lookups” hidden) · modified 2026-11-30 by Wenna Strand
Named ranges: TaxRate = Lookups!$B$1

## Sheet “Summary” · A1:F9 · 8 rows · sent in full
Merged: A1:F1
| Row | A: Department | B: Q1 | C: Q2 | D: Q3 | E: Q4 | F: Total |
|---|---|---|---|---|---|---|
| 1 | 2026 budget by department |  |  |  |  |  |
| 3 | Schools | 4,800,000 | 4,900,000 | 4,700,000 | 4,800,000 | 19.2M |
| 4 | Roads | 2,400,000 | 2,400,000 | 2,400,000 | 2,400,000 | 9.6M |
| 5 | Health | 1,800,000 | 1,800,000 | 1,800,000 | 1,800,000 | 7.2M |
| 6 | Parks | 1,200,000 | 1,200,000 | 1,200,000 | 1,200,000 | 4.8M |
| 7 | Admin | 1,075,000 | 1,075,000 | 1,075,000 | 1,075,000 | 4.3M |
| 8 | Total | 11,275,000 | 11,375,000 | 11,175,000 | 11,275,000 | 45.1M |
| 9 | Schools share | 42.6% |  |  |  |  |
Formulas: F3:F7 = SUM(B3:E3), copied down · B8:F8 = SUM(B3:B7), copied right · B9 = F3/F8
Notes: B4 (Ilsa Moor): excludes VAT · F4 (Odo Brenn): includes the bridge levy${chart}

## Sheet “Transactions” · A1:D${count + 1} · ${en(count)} rows · 35 sent, statistics over all
Columns (computed by Knowledge Wizard over all ${en(count)} rows):
- A: Date: ${en(count)} values; dates ${iso(low(days))} to ${iso(high(days))}
- B: Department: ${en(count)} values; 4 distinct: ${departments.map(([d, n]) => `“${d}” ${en(n)}`).join(", ")}
- C: Amount: ${en(count)} numbers: min ${most(low(amounts))}, max ${most(high(amounts))}, sum ${most(sum)}, mean ${most(sum / count)}
- D: Note: ${en(notes)} values; ${en(notes)} distinct
| Row | A: Date | B: Department | C: Amount | D: Note |
|---|---|---|---|---|
${[...t.slice(0, 30).map(shown), ...t.slice(-5).map((x, i) => shown(x, count - 5 + i))].join("\n")}
[Rows 32–${en(count - 4)} not sent. The statistics above cover them.]

## Sheet “Lookups” · hidden · A1:B1 · 1 row · sent in full
| Row | A | B |
|---|---|---|
| 1 | VAT rate | 20.0% |`;
}

// ---------- kelderwick-budget-2027.xlsx: the workbook of the documents suite (tests/live/documents.cjs) ----------
// The facts that suite checks: the 2027 total 47,700,000 (Summary!F8), Schools 20,800,000 and 43.6% of it (F3, B9), Roads' Q3 3,100,000
// (D4), Q3's 12,600,000 (D8), the note on F4 about the Millbrook bridge, 120,000 transactions summing to 47,312,960.75 of which 1,036
// were not approved, and the hidden levy rate of 2.15% (Rates!B2). The first 30 and last 5 transactions are written out below; the
// rest are drawn from a seeded generator so that every column's statistics come out as the suite states them.
const KELDERWICK_DEPARTMENTS = [["Schools", [5100000, 5250000, 5050000, 5400000]], ["Roads", [2400000, 2900000, 3100000, 2200000]], ["Health", [1850000, 1900000, 1950000, 2000000]],
  ["Parks", [900000, 1300000, 1450000, 750000]], ["Admin", [1050000, 1050000, 1050000, 1050000]]];
const KELDERWICK_SHOWN = `2027-01-04|Schools|Fendale Paper Co|124000|yes;2027-01-04|Roads|Ridgeway Asphalt|1860000|yes;2027-01-04|Health|Corley Medical Supply|341550|yes;2027-01-05|Parks|Hatchmere Landscaping|298000|yes
2027-01-05|Admin|Brightwell Office Systems|41275|yes;2027-01-05|Schools|Tamsin Catering|672000|yes;2027-01-05|Roads|Oakhurst Fuel|110840|yes;2027-01-06|Schools|Mallory Print Works|86500|no
2027-01-06|Health|Corley Medical Supply|1250|yes;2027-01-06|Roads|Ridgeway Asphalt|2431000|yes;2027-01-06|Admin|Fendale Paper Co|9620|yes;2027-01-07|Schools|Tamsin Catering|672000|yes
2027-01-07|Parks|Oakhurst Fuel|34410|yes;2027-01-07|Health|Brightwell Office Systems|187500|yes;2027-01-07|Schools|Fendale Paper Co|231060|yes;2027-01-08|Roads|Ridgeway Asphalt|995000|yes
2027-01-08|Schools|Mallory Print Works|142200|yes;2027-01-08|Admin|Oakhurst Fuel|20535|yes;2027-01-08|Health|Corley Medical Supply|706080|yes;2027-01-11|Parks|Hatchmere Landscaping|440000|no
2027-01-11|Schools|Tamsin Catering|672000|yes;2027-01-11|Roads|Oakhurst Fuel|127690|yes;2027-01-11|Schools|Brightwell Office Systems|319900|yes;2027-01-12|Health|Corley Medical Supply|51240|yes
2027-01-12|Admin|Mallory Print Works|64000|yes;2027-01-12|Roads|Ridgeway Asphalt|3188000|yes;2027-01-12|Schools|Fendale Paper Co|77825|yes;2027-01-13|Parks|Oakhurst Fuel|29000|yes
2027-01-13|Schools|Tamsin Catering|672000|yes;2027-01-13|Health|Brightwell Office Systems|204570|yes
2027-12-30|Roads|Ridgeway Asphalt|18422000|yes;2027-12-30|Schools|Tamsin Catering|672000|yes;2027-12-30|Admin|Brightwell Office Systems|193000|yes;2027-12-30|Health|Corley Medical Supply|431860|yes
2027-12-30|Parks|Hatchmere Landscaping|305000|yes`.split(/[;\n]/).map(line => { const [date, department, supplier, cents, approved] = line.split("|"); return { date, department, supplier, cents: +cents, approved }; });
const KELDERWICK = { count: 120000, cents: 4731296075, departments: { Schools: 52400, Roads: 26100, Health: 19800, Parks: 11300, Admin: 10400 }, suppliers: 2318, declined: 1036 };

const shuffle = (list, rng) => { for (let i = list.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [list[i], list[j]] = [list[j], list[i]]; } return list; };

// The 120,000 transactions: the 30 first and 5 last as written above, and between them 119,965 drawn so that the departments, the
// suppliers (2,318 names), the declined ones and the sum in cents come out exactly; amounts stay between the smallest (12.50) and the
// largest (184,220.00) written out, and dates run from 2027-01-13 to 2027-12-30
function kelderwickTransactions() {
  let seed = 2027; // mulberry32, as tests/live/documents.cjs draws its long reports
  const rng = () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const head = KELDERWICK_SHOWN.slice(0, 30), tail = KELDERWICK_SHOWN.slice(30), n = KELDERWICK.count - 35;
  const left = (total, pick) => total - KELDERWICK_SHOWN.filter(pick).length;
  const departments = shuffle(Object.entries(KELDERWICK.departments).flatMap(([d, total]) => Array(left(total, t => t.department === d)).fill(d)), rng);
  const approved = shuffle([...Array(left(KELDERWICK.declined, t => t.approved === "no")).fill("no"), ...Array(n).fill("yes")].slice(0, n), rng);
  const known = [...new Set(KELDERWICK_SHOWN.map(t => t.supplier))], places = [], firsts = ["Alder", "Bramble", "Copper", "Dunlin", "Elver", "Fennick", "Gorse", "Heron", "Ivel", "Juniper", "Kestrel", "Linnet", "Marram", "Nettle", "Osier", "Pipit", "Quarry", "Rowan", "Sedge", "Teasel", "Umber", "Vetch", "Wrenfield", "Yarrow"];
  for (const kind of ["Builders", "Supplies", "Hauliers", "Electrical", "Joinery", "Plumbing", "Stationers"]) for (const first of firsts) for (const second of ["brook", "combe", "dale", "field", "gate", "holm", "ley", "mere", "moor", "ridge", "stead", "thorpe", "wick", "worth", "bury"]) places.push(`${first}${second} ${kind}`);
  const fresh = places.slice(0, KELDERWICK.suppliers - known.length), all = [...known, ...fresh];
  const suppliers = shuffle([...fresh, ...Array.from({ length: n - fresh.length }, () => all[Math.floor(rng() * all.length)])], rng);
  const cents = Array.from({ length: n }, () => 1700 + Math.floor(rng() ** 4 * 187240)), target = KELDERWICK.cents - KELDERWICK_SHOWN.reduce((s, t) => s + t.cents, 0);
  const diff = target - cents.reduce((a, b) => a + b, 0), each = Math.trunc(diff / n), rest = diff - each * n;
  cents.forEach((c, i) => { cents[i] = c + each + (i < Math.abs(rest) ? Math.sign(rest) : 0); });
  if (cents.some(c => c < 1250 || c > 18422000) || cents.reduce((a, b) => a + b, 0) !== target) throw new Error("the drawn amounts miss their bounds or sum");
  const start = Date.UTC(2027, 0, 13), drawn = cents.map((c, i) => ({ date: new Date(start + Math.floor(i * 352 / n) * DAY).toISOString().slice(0, 10), department: departments[i], supplier: suppliers[i], cents: c, approved: approved[i] }));
  return [...head, ...drawn, ...tail];
}

function kelderwick() {
  const { list: strings, sid } = stringTable();
  const summary = summarySheet("Kelderwick 2027 budget by department", KELDERWICK_DEPARTMENTS, sid);
  const serial = date => 25569 + Date.parse(date) / DAY; // days since 1899-12-30, as Excel counts from 1900-03-01 on
  const rows = [row(1, ["Date", "Department", "Supplier", "Amount", "Approved"].map((h, i) => str("ABCDE"[i] + 1, sid(h))))];
  kelderwickTransactions().forEach((t, i) => {
    const r = i + 2;
    rows.push(row(r, [num("A" + r, serial(t.date), 2), str("B" + r, sid(t.department)), str("C" + r, sid(t.supplier)), num("D" + r, t.cents / 100, 5), str("E" + r, sid(t.approved))]));
  });
  const parts = workbook({
    strings, formats: { 164: '#,##0.0,,"M"', 166: "0.0%" }, xfs: [0, 3, 14, 166, 164, 4, 10],
    properties: { title: "Kelderwick 2027 budget", creator: "Mira Tolland", modified: "2026-11-18T10:05:00Z" },
    names: [["LevyRate", "Rates!$B$2"]],
    sheets: [
      { name: "Summary", xml: summary.xml, ...withChart("Budget by department", "Summary!$F$3:$F$7", KELDERWICK_DEPARTMENTS.map(d => d[0]), KELDERWICK_DEPARTMENTS.map(d => d[1].reduce((a, b) => a + b, 0))) },
      { name: "Transactions", xml: sheetXml(rows) },
      { name: "Rates", hidden: "hidden", xml: sheetXml([row(1, [str("A1", sid("Name")), str("B1", sid("Value"))]), row(2, [str("A2", sid("Levy rate")), num("B2", 0.0215, 6)]), row(3, [str("A3", sid("Reserve target")), num("B3", 1500000, 1)])]) },
    ],
  });
  parts["xl/comments1.xml"] = comments([["F4", "Owen Lark", "includes the Millbrook bridge resurfacing"]]);
  return parts;
}

// ---------- ledger.csv: a European Excel CSV ----------
// Semicolons, a UTF-8 byte order mark, CRLF line ends, amounts with thousands commas (numbers where the delimiter is not a comma), a
// supplier quoted because it holds the delimiter and a doubled quote, and one whose quoted name holds a line break. `count` rows.
function ledgerCsv(count = 600) {
  const suppliers = ["Fennick Joinery", 'Brook; Sons "North"', "Quayside\nHaulage", "Café Marram"], lines = ["Date;Department;Supplier;Amount;Approved"], rows = [];
  for (let i = 0; i < count; i++) {
    const cents = 1250 + ((i * 7919) % 250000), t = { date: new Date(Date.UTC(2026, 2, 1) + (i % 200) * DAY).toISOString().slice(0, 10), department: ["Schools", "Roads", "Parks"][i % 3], supplier: suppliers[i % 4], cents, approved: i % 9 ? "yes" : "no" };
    rows.push(t);
    lines.push([t.date, t.department, /[;"\n]/.test(t.supplier) ? `"${t.supplier.replace(/"/g, '""')}"` : t.supplier, en(cents / 100, 2), t.approved].join(";"));
  }
  return { text: "\ufeff" + lines.join("\r\n") + "\r\n", rows };
}

module.exports = { workbook, sheetXml, row, num, str, inline, comments, stringTable, budget, budgetDigest, kelderwick, kelderwickTransactions, KELDERWICK, ledgerCsv, NS, REL, en, BUDGET_DEPARTMENTS, transaction };

if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, "ledger.xlsx"), zip(budget(1000)));
  fs.writeFileSync(path.join(__dirname, "ledger.csv"), ledgerCsv().text.replace(/\r\n/g, "\n")); // fixtures are kept with LF line ends (.gitattributes)
  console.log("ledger.xlsx, ledger.csv written");
}
