// OpenDocument files with invented content for the OpenDocument reader's tests, built with make-office.cjs's ZIP writer in the shapes
// LibreOffice writes: the mimetype stored first, a manifest, content.xml with its automatic styles, styles.xml with named styles and
// master pages, meta.xml, and charts and formulas as documents of their own (Object 1/content.xml). The memo, the workbook and the deck
// are the ones the Office fixtures hold (make-office.cjs, make-sheets.cjs, make-slides.cjs), written again the way OpenDocument says
// the same things. Every expected value in the tests comes from what is written here or there.
//   node tests/fixtures/office/make-odf.cjs     writes memo.odt, ledger.ods and orchard.odp next to this file
//   require("./make-odf.cjs")                    the builders, for the large and hostile files the tests make in memory
const fs = require("node:fs"), path = require("node:path");
const { zip, esc, XML, MEMO } = require("./make-office.cjs");
const { BUDGET_DEPARTMENTS, transaction } = require("./make-sheets.cjs");
const { ORCHARD, ORCHARD_CHART } = require("./make-slides.cjs");

const OASIS = name => `urn:oasis:names:tc:opendocument:xmlns:${name}:1.0`;
const NS = { office: OASIS("office"), style: OASIS("style"), text: OASIS("text"), table: OASIS("table"), draw: OASIS("drawing"), fo: OASIS("xsl-fo-compatible"), xlink: "http://www.w3.org/1999/xlink",
  dc: "http://purl.org/dc/elements/1.1/", meta: OASIS("meta"), number: OASIS("datastyle"), presentation: OASIS("presentation"), svg: OASIS("svg-compatible"), chart: OASIS("chart"),
  of: "urn:oasis:names:tc:opendocument:xmlns:of:1.2", officeooo: "http://openoffice.org/2009/office", calcext: "urn:org:documentfoundation:names:experimental:calc:xmlns:calcext:1.0" };
const XMLNS = Object.entries(NS).map(([p, u]) => `xmlns:${p}="${u}"`).join(" ");
const MIME = { odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation",
  chart: "application/vnd.oasis.opendocument.chart", formula: "application/vnd.oasis.opendocument.formula" };

// content.xml: its automatic styles and its body (office:text, office:spreadsheet or office:presentation)
const content = (automatic, body) => XML + `<office:document-content ${XMLNS} office:version="1.3"><office:automatic-styles>${automatic}</office:automatic-styles><office:body>${body}</office:body></office:document-content>`;
const metaXml = ({ title, creator, modified }) => XML + `<office:document-meta ${XMLNS} office:version="1.3"><office:meta><meta:generator>make-odf</meta:generator><dc:title>${esc(title)}</dc:title>` +
  `<meta:initial-creator>${esc(creator)}</meta:initial-creator><dc:creator>Someone Else</dc:creator><dc:date>${modified.replace(/Z$/, "")}</dc:date><meta:creation-date>2026-01-05T09:00:00</meta:creation-date></office:meta></office:document-meta>`;
// A file's entries. objects: { "Object 1": { type: "chart" | "formula", xml } }; encrypted: the manifest says every part is encrypted
function odfParts(kind, { automatic = "", body, styles = "", meta, objects = {}, parts = {}, encrypted = false }) {
  const entry = (full, type, more = "", inner = "") => `<manifest:file-entry manifest:full-path="${full}" manifest:media-type="${type}"${more}${inner ? `>${inner}</manifest:file-entry>` : "/>"}`;
  // as LibreOffice writes a part saved with a password: its checksum, cipher and key derivation
  const locked = '<manifest:encryption-data manifest:checksum-type="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0#sha256-1k" manifest:checksum="AAAA"><manifest:algorithm manifest:algorithm-name="http://www.w3.org/2001/04/xmlenc#aes256-cbc" manifest:initialisation-vector="AAAA"/>' +
    '<manifest:key-derivation manifest:key-derivation-name="PBKDF2" manifest:key-size="32" manifest:iteration-count="100000" manifest:salt="AAAA"/></manifest:encryption-data>';
  const out = {
    mimetype: { data: MIME[kind], stored: true },
    "META-INF/manifest.xml": XML + `<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">${entry("/", MIME[kind], ' manifest:version="1.3"')}` +
      entry("content.xml", "text/xml", encrypted ? ' manifest:size="2048"' : "", encrypted ? locked : "") + entry("styles.xml", "text/xml") + entry("meta.xml", "text/xml") +
      Object.entries(objects).map(([dir, o]) => entry(dir + "/", MIME[o.type]) + entry(dir + "/content.xml", "text/xml")).join("") + "</manifest:manifest>",
    "content.xml": content(automatic, body),
    "styles.xml": XML + `<office:document-styles ${XMLNS} office:version="1.3">${styles}</office:document-styles>`,
    "meta.xml": metaXml(meta),
  };
  for (const [dir, o] of Object.entries(objects)) out[dir + "/content.xml"] = o.xml;
  return Object.assign(out, parts);
}

// ---------- shared pieces ----------
const p = (text, style = "") => `<text:p${style && ` text:style-name="${style}"`}>${text}</text:p>`;
const t = text => esc(text);
const cell = (inner, attributes = "") => `<table:table-cell office:value-type="string"${attributes}>${inner.startsWith("<") ? inner : p(t(inner))}</table:table-cell>`;
const row = cells => `<table:table-row>${cells.join("")}</table:table-row>`;
const frame = (inner, { name = "Frame", cls, descr, title, anchor = "as-char" } = {}) => `<draw:frame draw:name="${name}"${cls ? ` presentation:class="${cls}"` : ""} text:anchor-type="${anchor}" svg:width="2cm" svg:height="1cm">` +
  inner + (title ? `<svg:title>${t(title)}</svg:title>` : "") + (descr ? `<svg:desc>${t(descr)}</svg:desc>` : "") + "</draw:frame>";
const image = (href = "Pictures/1.png") => `<draw:image xlink:href="${href}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`;
const object = dir => `<draw:object xlink:href="./${dir}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>`;
const box = paras => `<draw:text-box>${paras}</draw:text-box>`;
const list = (items, style) => `<text:list${style ? ` text:style-name="${style}"` : ""}>${items.map(i => `<text:list-item>${typeof i === "string" ? p(t(i)) : p(t(i[0])) + list(i[1])}</text:list-item>`).join("")}</text:list>`;
const listStyle = (name, numbered = []) => `<text:list-style style:name="${name}">${[1, 2, 3].map(l => numbered.includes(l)
  ? `<text:list-level-style-number text:level="${l}" style:num-format="1" style:num-suffix="."/>` : `<text:list-level-style-bullet text:level="${l}" text:bullet-char="•"/>`).join("")}</text:list-style>`;
const PNG = Buffer.from("89504e470d0a1a0a", "hex");

// A chart document: its type (chart:bar and others), whether its bars lie flat (vertical), its title and axis titles, its series
// ([name or null, values range, label cell or null]), its categories range, and the table of values it saved (local-table: the first
// row the series' names, each row after a category and its values)
function chartXml({ type = "bar", vertical = false, title, axes = [], series, categories, table }) {
  const cellOf = v => typeof v === "number" ? `<table:table-cell office:value-type="float" office:value="${v}" calcext:value-type="float"><text:p>${v}</text:p></table:table-cell>` : `<table:table-cell office:value-type="string"><text:p>${t(v ?? "")}</text:p></table:table-cell>`;
  const axisTitle = text => text ? `<chart:title><text:p>${t(text)}</text:p></chart:title>` : "";
  return XML + `<office:document-content ${XMLNS} office:version="1.3"><office:automatic-styles><style:style style:name="ch1" style:family="chart"><style:chart-properties chart:vertical="${vertical}"/></style:style></office:automatic-styles>` +
    `<office:body><office:chart><chart:chart chart:class="chart:${type}" svg:width="16cm" svg:height="9cm">${title ? `<chart:title><text:p>${t(title)}</text:p></chart:title>` : ""}` +
    `<chart:plot-area chart:style-name="ch1"><chart:axis chart:dimension="x" chart:name="primary-x">${axisTitle(axes[0])}${categories ? `<chart:categories table:cell-range-address="${categories}"/>` : ""}</chart:axis>` +
    `<chart:axis chart:dimension="y" chart:name="primary-y">${axisTitle(axes[1])}</chart:axis>` +
    series.map(([, values, label]) => `<chart:series chart:values-cell-range-address="${values}"${label ? ` chart:label-cell-address="${label}"` : ""} chart:class="chart:${type}"/>`).join("") + "</chart:plot-area>" +
    `<table:table table:name="local-table"><table:table-header-columns><table:table-column/></table:table-header-columns><table:table-columns><table:table-column table:number-columns-repeated="${series.length}"/></table:table-columns>` +
    `<table:table-header-rows>${row(table[0].map(cellOf))}</table:table-header-rows><table:table-rows>${table.slice(1).map(r => row(r.map(cellOf))).join("")}</table:table-rows></table:table>` +
    "</chart:chart></office:chart></office:body></office:document-content>";
}

// ---------- memo.odt: memo.docx written as OpenDocument ----------
// The same text, styles and notes: a Title paragraph; headings by outline level (Decision in a style of its own); a footnote and an
// endnote; a text box anchored to a paragraph; a picture with a description and one without; an empty chart with its description; a
// table with a cell spanning two rows, one spanning three columns and a nested table; a list whose second level is numbered and a list
// of its own; two comments on one word; tracked changes: March replaced by April, "regional " inserted, a sentence moved (which
// OpenDocument records as a deletion and an insertion), a paragraph struck, a formatting change; links to the web, to a bookmark and
// to javascript:; an equation, a page-number field and a date field; a line break; and a header.
function memoParts() {
  const region = (id, kind, author, day, deleted = "") => `<text:changed-region text:id="${id}" xml:id="${id}"><text:${kind}><office:change-info><dc:creator>${author}</dc:creator><dc:date>2026-11-${day}T10:00:00</dc:date></office:change-info>${deleted && p(t(deleted))}</text:${kind}></text:changed-region>`;
  const note = (id, cls, citation, text) => `<text:note text:id="${id}" text:note-class="${cls}"><text:note-citation>${citation}</text:note-citation><text:note-body>${p(t(text), cls === "footnote" ? "Footnote" : "Endnote")}</text:note-body></text:note>`;
  const comment = (name, author, day, text) => `<office:annotation office:name="${name}"><dc:creator>${author}</dc:creator><dc:date>2026-11-${day}T08:00:00</dc:date>${p(t(text))}</office:annotation>`;
  const body = "<office:text><text:tracked-changes text:track-changes=\"true\">" + region("ct1", "deletion", "Tamsin Quell", "02", "March") + region("ct2", "insertion", "Tamsin Quell", "02") +
    region("ct3", "insertion", "Odile Brask", "06") + region("ct4", "deletion", "Odile Brask", "07", "Lighting is out of scope.") + region("ct5", "insertion", "Odile Brask", "07") +
    region("ct6", "deletion", "Odile Brask", "08", "This paragraph was struck.") + region("ct7", "format-change", "Odile Brask", "05") + "</text:tracked-changes>" +
    '<text:sequence-decls><text:sequence-decl text:display-outline-level="0" text:name="Illustration"/></text:sequence-decls>' +
    p(t(MEMO.title), "Title") + '<text:h text:style-name="Heading_20_1" text:outline-level="1">Background</text:h>' +
    p(`Inspectors found corrosion in two cables${note("ftn1", "footnote", "1", "Inspection note, 2019.")} and the footbridge closed to cyclists.${note("edn1", "endnote", "i", "Cable survey, appendix C.")}`, "Standard") +
    p(`Callout follows.${frame(box(p("Callout: closed to cyclists since 2019")), { name: "Text Box 10", anchor: "paragraph" })}`) +
    p(`${frame(image("Pictures/anchor.png"), { name: "Picture 11", descr: "Photo of cable anchor 4" })} Anchor 4 after cleaning.${frame(image("Pictures/plain.png"), { name: "Picture 12" })}`) +
    p(`Load test results${frame(object("Object 1"), { name: "Chart 13", descr: "Load by cable" })}`) +
    '<text:h text:style-name="Heading_20_2" text:outline-level="2">Costs</text:h>' +
    `<table:table table:name="Costs"><table:table-column table:number-columns-repeated="3"/>${row([cell("Item"), cell("Cost"), cell("Year")])}` +
    row([cell("Cables", ' table:number-rows-spanned="2"'), cell("3.4 million"), cell("2027")]) + row(["<table:covered-table-cell/>", cell("0.6 million"), cell("2028")]) +
    row([cell("Total: 4.0 million | rounded", ' table:number-columns-spanned="3"'), '<table:covered-table-cell table:number-columns-repeated="2"/>']) +
    row([cell("Spans"), cell(`<table:table table:name="Spans">${row([cell("Phase"), cell("Span")])}${row([cell("East"), cell("40 m")])}</table:table>${p("")}`), "<table:table-cell/>"]) + "</table:table>" +
    '<text:h text:style-name="Memo_20_decision" text:outline-level="1">Decision</text:h><text:h text:style-name="Heading_20_3" text:outline-level="3">Open questions</text:h>' +
    list([["Close the east ramp first", ["Detour via Quarry Road"]]], "L1") + list(["Notify the rowing club"], "L2") + p("Not a list item") +
    p('<text:change-start text:change-id="ct7"/>Kept as body text<text:change-end text:change-id="ct7"/>') +
    p(`The ${comment("__Annotation__0", "Odile Brask", "03", "Confirm with the contractor.")}${comment("__Annotation__1", "Tamsin Quell", "04", "Agreed, I will call them.")}deadline` +
      '<office:annotation-end office:name="__Annotation__0"/><office:annotation-end office:name="__Annotation__1"/> is <text:change text:change-id="ct1"/><text:change-start text:change-id="ct2"/>April<text:change-end text:change-id="ct2"/> 2027.') +
    p('Funding comes from the <text:change-start text:change-id="ct3"/>regional <text:change-end text:change-id="ct3"/>transport fund.') +
    p('<text:change text:change-id="ct4"/>') + p('Scope: <text:change-start text:change-id="ct5"/>Lighting is out of scope.<text:change-end text:change-id="ct5"/>') + p('<text:change text:change-id="ct6"/>') +
    p('See the <text:a xlink:type="simple" xlink:href="https://tenders.example/larch-lane?lot=2">tender notice</text:a>, the <text:a xlink:type="simple" xlink:href="#Costs">costs</text:a> and ' +
      '<text:a xlink:type="simple" xlink:href="javascript:alert(1)">this link</text:a>.') +
    p(`Span ${frame(object("Object 2"), { name: "Object 2" })} metres.`) +
    p('Page <text:page-number text:select-page="current">2</text:page-number>, printed <text:date style:data-style-name="N37" text:date-value="2026-11-30">2026-11-30</text:date>') +
    p("Signed for the board &amp; council<text:line-break/>by the clerk") + "</office:text>";
  const style = (name, display, parent, outline) => `<style:style style:name="${name}" style:display-name="${display}" style:family="paragraph"${parent ? ` style:parent-style-name="${parent}"` : ""}${outline ? ` style:default-outline-level="${outline}"` : ""}/>`;
  const styles = "<office:styles>" + style("Standard", "Standard") + style("Heading", "Heading", "Standard") + style("Title", "Title", "Heading") + style("Heading_20_1", "Heading 1", "Heading", 1) +
    style("Heading_20_2", "Heading 2", "Heading", 2) + style("Heading_20_3", "Heading 3", "Heading", 3) + style("Memo_20_decision", "Memo decision", "Heading_20_1") + style("Footnote", "Footnote", "Standard") +
    '</office:styles><office:automatic-styles><style:page-layout style:name="pm1"/></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="pm1">' +
    "<style:header>" + p("CONFIDENTIAL DRAFT") + "</style:header></style:master-page></office:master-styles>";
  const equation = XML + '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block"><semantics><mrow><mi>L</mi><mo>=</mo><mn>40</mn></mrow><annotation encoding="StarMath 5.0">L=40</annotation></semantics></math>';
  return odfParts("odt", { automatic: listStyle("L1", [2]) + listStyle("L2"), body, styles, meta: { title: MEMO.title, creator: MEMO.creator, modified: MEMO.modified },
    objects: { "Object 1": { type: "chart", xml: XML + `<office:document-content ${XMLNS}><office:body><office:chart><chart:chart chart:class="chart:bar"><chart:plot-area/></chart:chart></office:chart></office:body></office:document-content>` },
      "Object 2": { type: "formula", xml: equation } },
    parts: { "Pictures/anchor.png": PNG, "Pictures/plain.png": PNG } });
}
// What OpenDocument cannot say as Word does: a move is a deletion where the text was and an insertion where it went
const MEMO_ODT_CHANGES = ["- Odile Brask, 2026-11-07: deleted “Lighting is out of scope.”", "- Odile Brask, 2026-11-07: inserted “Lighting is out of scope.” in “Scope: Lighting is out of scope.”"];

// ---------- ledger.ods: the spreadsheet digest's workbook (make-sheets.cjs budget) written as OpenDocument ----------
// The display text of every cell is written as the workbook's formats show it (#,##0, #,##0.0,,"M", 0.0%, yyyy-mm-dd, #,##0.00), beside
// the stored value. Formulas are written in OpenFormula (of:=SUM([.B3:.E3])), each in its own cell, as OpenDocument has no shared
// formulas. Notes are annotations. The merged title spans six columns over five covered cells. The chart's categories and values are
// the Summary's cells, with the values it saved in its own table. Each sheet ends with the empty rows and columns LibreOffice writes.
const en = (n, digits = 0) => n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const money = n => en(n / 1e6, 1) + "M";
function budgetOdsParts(count = 1000, { tail = '<table:table-row table:number-rows-repeated="1048567"><table:table-cell table:number-columns-repeated="1024"/></table:table-row>' } = {}) {
  const float = (v, shown, formula = "", note = "") => `<table:table-cell${formula && ` table:formula="${formula}"`} office:value-type="float" office:value="${v}" calcext:value-type="float">${note}${p(shown)}</table:table-cell>`;
  const percent = (v, shown, formula = "") => `<table:table-cell${formula && ` table:formula="${formula}"`} office:value-type="percentage" office:value="${v}" calcext:value-type="percentage">${p(shown)}</table:table-cell>`;
  const note = (author, text) => `<office:annotation><dc:creator>${author}</dc:creator><dc:date>2026-11-20T09:00:00</dc:date>${p(t(text))}</office:annotation>`;
  const total = BUDGET_DEPARTMENTS.reduce((n, [, q]) => n + q.reduce((a, b) => a + b, 0), 0), quarter = k => BUDGET_DEPARTMENTS.reduce((n, [, q]) => n + q[k], 0);
  const summary = [row([cell("2026 budget by department", ' table:number-columns-spanned="6" table:number-rows-spanned="1"'), '<table:covered-table-cell table:number-columns-repeated="5"/>']),
    row(["Department", "Q1", "Q2", "Q3", "Q4", "Total"].map(h => cell(h))),
    ...BUDGET_DEPARTMENTS.map(([name, q], i) => {
      const r = i + 3, sum = q.reduce((a, b) => a + b, 0);
      return row([cell(name), ...q.map((v, k) => float(v, en(v), "", r === 4 && k === 0 ? note("Ilsa Moor", "excludes VAT") : "")), float(sum, money(sum), `of:=SUM([.B${r}:.E${r}])`, r === 4 ? note("Odo Brenn", "includes the bridge levy") : "")]);
    }),
    row([cell("Total"), ...[0, 1, 2, 3].map(k => float(quarter(k), en(quarter(k)), `of:=SUM([.${"BCDE"[k]}3:.${"BCDE"[k]}7])`)), float(total, money(total), "of:=SUM([.F3:.F7])")]),
    row([cell("Schools share"), percent(19200000 / total, en(19200000 / total * 100, 1) + "%", "of:=[.F3]/[.F8]")])];
  const transactions = [row(["Date", "Department", "Amount", "Note"].map(h => cell(h)))];
  for (let i = 0; i < count; i++) {
    const x = transaction(i), day = new Date(Date.UTC(2026, 0, 1) + x.day * 864e5).toISOString().slice(0, 10);
    transactions.push(row([`<table:table-cell table:style-name="ce2" office:value-type="date" office:date-value="${day}" calcext:value-type="date">${p(day)}</table:table-cell>`, cell(x.department), float(x.amount, en(x.amount, 2)),
      ...(x.note ? [cell(x.note)] : [])]));
  }
  const shapes = `<table:shapes>${frame(object("Object 1"), { name: "Chart 1", anchor: "paragraph" }).replace("<draw:object", '<draw:object draw:notify-on-update-of-ranges="Summary.F3:Summary.F7"')}</table:shapes>`;
  const sheet = (name, style, rows, more = "") => `<table:table table:name="${name}" table:style-name="${style}">${more}<table:table-column table:number-columns-repeated="1024"/>${rows.join("")}${tail}</table:table>`;
  const body = "<office:spreadsheet>" + sheet("Summary", "ta1", summary, shapes) + sheet("Transactions", "ta1", transactions) +
    sheet("Lookups", "ta2", [row([cell("VAT rate"), percent(0.2, "20.0%")])]) +
    '<table:named-expressions><table:named-range table:name="TaxRate" table:base-cell-address="$Lookups.$A$1" table:cell-range-address="$Lookups.$B$1"/></table:named-expressions></office:spreadsheet>';
  const automatic = '<style:style style:name="ta1" style:family="table" style:master-page-name="Default"><style:table-properties table:display="true" style:writing-mode="lr-tb"/></style:style>' +
    '<style:style style:name="ta2" style:family="table" style:master-page-name="Default"><style:table-properties table:display="false" style:writing-mode="lr-tb"/></style:style>';
  const chart = chartXml({ vertical: true, title: "Budget by department", series: [[null, "Summary.F3:Summary.F7"]], categories: "Summary.A3:Summary.A7",
    table: [["", "Column 1"], ...BUDGET_DEPARTMENTS.map(([name, q]) => [name, q.reduce((a, b) => a + b, 0)])] });
  return odfParts("ods", { automatic, body, meta: { title: "Department budget 2026", creator: "Wenna Strand", modified: "2026-11-30T16:20:00Z" }, objects: { "Object 1": { type: "chart", xml: chart } } });
}

// ---------- orchard.odp: orchard.pptx written as OpenDocument ----------
// The same seven slides in the order the deck shows them (OpenDocument keeps them in that order). Titles in title frames, the subtitle,
// bullets at three levels in an outline frame's lists and a paragraph outside them, pictures with and without a description, a table
// with a cell spanning three columns, a link to a slide (plain text) and to the web, a chart whose values are in its own table, the
// packing steps as a list (OpenDocument has no SmartArt), a hidden slide, a group of two text shapes, a footer and a page number, speaker
// notes with their page number, date, header and footer, and comments (LibreOffice's annotations), a reply among them.
function orchardOdpParts() {
  const title = text => frame(box(p(t(text))), { name: "Title", cls: "title", anchor: "page" });
  const outline = inner => frame(box(inner), { name: "Outline", cls: "outline", anchor: "page" });
  const notes = (text, furniture = "") => `<presentation:notes draw:style-name="dp1"><draw:page-thumbnail draw:page-number="1" presentation:class="page"/>${frame(box(text ? p(t(text)) : ""), { name: "Notes", cls: "notes", anchor: "page" })}${furniture}</presentation:notes>`;
  const comment = (author, date, text) => `<officeooo:annotation svg:x="1cm" svg:y="1cm"><dc:creator>${author}</dc:creator><dc:date>${date}T10:12:00</dc:date>${p(t(text))}</officeooo:annotation>`;
  const page = (n, inner, hidden) => `<draw:page draw:name="page${n}" draw:style-name="${hidden ? "dp2" : "dp1"}" draw:master-page-name="Default">${inner}</draw:page>`;
  const furniture = frame(box(p("<text:page-number>1</text:page-number>")), { cls: "page-number", anchor: "page" }) + frame(box(p("4 December 2026")), { cls: "date-time", anchor: "page" }) +
    frame(box(p("Brannock Valley Orchards")), { cls: "header", anchor: "page" }) + frame(box(p("Growers' meeting")), { cls: "footer", anchor: "page" });
  const slides = [
    title(ORCHARD.title) + frame(box(p("Prepared for the growers' meeting, 4 December 2026")), { cls: "subtitle", anchor: "page" }) + notes("Thank the picking crews first.", furniture),
    title("Harvest by variety") + outline(list([["Apples: 1,840 tonnes", [["Cox: 620 tonnes", ["Hail damage on the east slope"]], "Bramley: 1,220 tonnes"]], "Pears: 410 tonnes"], "L1") +
      p('Figures from the <text:a xlink:href="https://brannock.example/weighbridge?season=2026">weighbridge log</text:a>')) +
      frame(image("Pictures/map.png"), { descr: "Map of the east slope blocks", anchor: "page" }) + frame(image("Pictures/map.png"), { anchor: "page" }) +
      comment("Odile Brask", "2026-11-28", "Check the Cox tonnage against the weighbridge.") + notes("The Bramley figure includes the late pick."),
    title("Prices by grade") + frame(`<table:table>${row([cell("Grade"), cell("2025"), cell("2026")])}${row([cell("Extra class"), cell("1.10"), cell("1.25")])}${row([cell("Class I"), cell("0.85"), cell("0.92")])}` +
      `${row([cell("Juice apples | all varieties", ' table:number-columns-spanned="3"'), '<table:covered-table-cell table:number-columns-repeated="2"/>'])}</table:table>`, { anchor: "page" }) +
      frame(box(p('Source: <text:a xlink:href="https://markets.example/fruit/2026">regional market report</text:a> · <text:a xlink:href="#page6">see backup</text:a>')), { anchor: "page" }) +
      comment("Tamsin Quell", "2026-11-30", "Are these prices per kilogram?") + comment("Odile Brask", "2026-12-01", "Yes, per kilogram at the farm gate."),
    title("Tonnes per month") + frame(object("Object 1"), { cls: "chart", anchor: "page" }) + notes("October was the peak month."),
    title("Packing line steps") + outline(list(["Wash", ["Grade", ["Optical sorter"]], "Pack"], "L1")),
    title("Backup: cold store costs") + outline(list(["Cold store power: 48,000 a year", "A second store would add 31,000"], "L1")) + notes("Only if asked about storage."),
    '<draw:g><draw:custom-shape draw:name="Box 1"><text:p>Replant the east slope with Bramley</text:p><draw:enhanced-geometry draw:type="rectangle"/></draw:custom-shape>' +
      frame(box(p("Order a second optical sorter")), { anchor: "page" }) + "</draw:g>" +
      frame(box(p("Brannock Valley Orchards · confidential")), { cls: "footer", anchor: "page" }) + frame(box(p("<text:page-number>7</text:page-number>")), { cls: "page-number", anchor: "page" }) + notes(""),
  ];
  const [aug, sep, oct, nov] = ORCHARD_CHART.cats, [s25, s26] = ORCHARD_CHART.series;
  const chart = chartXml({ title: ORCHARD_CHART.title, axes: ORCHARD_CHART.axes, categories: "local-table.$A$2:.$A$5",
    series: [[s25.name, "local-table.$B$2:.$B$5", "local-table.$B$1"], [s26.name, "local-table.$C$2:.$C$5", "local-table.$C$1"]],
    table: [["", s25.name, s26.name], ...[aug, sep, oct, nov].map((m, i) => [m, +s25.values[i], +s26.values[i]])] });
  const automatic = '<style:style style:name="dp1" style:family="drawing-page"/><style:style style:name="dp2" style:family="drawing-page"><style:drawing-page-properties presentation:visibility="hidden"/></style:style>' + listStyle("L1");
  return odfParts("odp", { automatic, body: `<office:presentation>${slides.map((s, i) => page(i + 1, s, i === 5)).join("")}</office:presentation>`,
    meta: { title: ORCHARD.title, creator: ORCHARD.creator, modified: ORCHARD.modified }, objects: { "Object 1": { type: "chart", xml: chart } }, parts: { "Pictures/map.png": PNG } });
}
// What OpenDocument says otherwise than PowerPoint: the chart's ranges name its own table, not a workbook (so they are not written), and
// its values carry no number format (1062, not 1,062)
const ORCHARD_ODP_CHART = `Chart “Tonnes per month” (column chart; axis titles “Month”, “Tonnes”)
- 2025: Aug: 310; Sep: 520; Oct: 940; Nov: 210
- 2026: Aug: 280; Sep: 575; Oct: 1062; Nov: 333`;

module.exports = { odfParts, content, chartXml, p, t, cell, row, frame, image, object, box, list, listStyle, memoParts, budgetOdsParts, orchardOdpParts, MEMO_ODT_CHANGES, ORCHARD_ODP_CHART, NS, XMLNS, MIME, en };

if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, "memo.odt"), zip(memoParts()));
  fs.writeFileSync(path.join(__dirname, "ledger.ods"), zip(budgetOdsParts(1000)));
  fs.writeFileSync(path.join(__dirname, "orchard.odp"), zip(orchardOdpParts()));
  console.log("memo.odt, ledger.ods, orchard.odp written");
}
