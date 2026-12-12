// Slide decks and charts with invented content for the slide and chart reader tests, built with the ZIP and package helpers of
// make-office.cjs, in the shapes PowerPoint writes: slides stored in another order than the deck shows them, placeholders, bullets at
// three levels, a table with merged cells, a chart, SmartArt, pictures, a group, speaker notes with their placeholders, legacy and
// modern comments, links. Every expected value in the tests comes from what is written here.
//   node tests/fixtures/office/make-slides.cjs     writes orchard.pptx next to this file
//   require("./make-slides.cjs")                     the builders, for the odd and hostile decks the tests make in memory
const fs = require("node:fs"), path = require("node:path");
const { zip, rels, contentTypes, core, esc, XML, TYPES, W, para: wordPara, run: wordRun, docxParts } = require("./make-office.cjs");

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const A = "http://schemas.openxmlformats.org/drawingml/2006/main", C = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const DGM = "http://schemas.openxmlformats.org/drawingml/2006/diagram", TABLE = "http://schemas.openxmlformats.org/drawingml/2006/table";
const P = `xmlns:a="${A}" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
const MS_REL = "http://schemas.microsoft.com/office/2018/10/relationships/", P188 = "http://schemas.microsoft.com/office/powerpoint/2018/8/main";
const CORE_REL = "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";

// ---------- shapes ----------
let shapeId = 2;
const cNvPr = (name, descr) => `<p:cNvPr id="${shapeId++}" name="${name}"${descr ? ` descr="${esc(descr)}"` : ""}/>`;
// a run: text, or { text, link } with the relationship id of its link
const run = r => typeof r === "string" ? `<a:r><a:rPr lang="en-GB" dirty="0"/><a:t>${esc(r)}</a:t></a:r>`
  : `<a:r><a:rPr lang="en-GB" dirty="0"><a:hlinkClick r:id="${r.link}"/></a:rPr><a:t>${esc(r.text)}</a:t></a:r>`;
// a paragraph: text, or { runs, lvl, bu } where bu is "none", "char" or "num"
function para(p) {
  const { runs, lvl = 0, bu } = typeof p === "string" ? { runs: [p] } : p;
  const marks = { none: "<a:buNone/>", char: '<a:buFont typeface="Arial"/><a:buChar char="•"/>', num: '<a:buAutoNum type="arabicPeriod"/>' }[bu] || "";
  return `<a:p>${lvl || marks ? `<a:pPr${lvl ? ` lvl="${lvl}"` : ""}>${marks}</a:pPr>` : ""}${runs.map(run).join("")}<a:endParaRPr lang="en-GB" dirty="0"/></a:p>`;
}
// ph: the placeholder's attributes ('type="title"', 'idx="1"'), or "" for a text box; paras null for a shape with no text body
const sp = (ph, paras, name = ph ? "Placeholder" : "TextBox") => `<p:sp><p:nvSpPr>${cNvPr(name)}<p:cNvSpPr${ph ? "" : ' txBox="1"'}/><p:nvPr>${ph ? `<p:ph ${ph}/>` : ""}</p:nvPr></p:nvSpPr><p:spPr/>` +
  (paras ? `<p:txBody><a:bodyPr/><a:lstStyle/>${paras.map(para).join("")}</p:txBody>` : "") + "</p:sp>";
const pic = (descr, rId, linked) => `<p:pic><p:nvPicPr>${cNvPr("Picture", descr)}<p:cNvPicPr><a:picLocks noChangeAspect="1"/></p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
  `<p:blipFill><a:blip r:${linked ? "link" : "embed"}="${rId}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill><p:spPr/></p:pic>`;
const frame = (uri, inner, name = "Frame") => `<p:graphicFrame><p:nvGraphicFramePr>${cNvPr(name)}<p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>` +
  `<p:xfrm><a:off x="0" y="0"/><a:ext cx="1" cy="1"/></p:xfrm><a:graphic><a:graphicData uri="${uri}">${inner}</a:graphicData></a:graphic></p:graphicFrame>`;
const chartFrame = rId => frame(C, `<c:chart xmlns:c="${C}" r:id="${rId}"/>`, "Chart");
const smartArtFrame = rIds => frame(DGM, `<dgm:relIds xmlns:dgm="${DGM}" r:dm="${rIds[0]}" r:lo="${rIds[1]}" r:qs="${rIds[2]}" r:cs="${rIds[3]}"/>`, "Diagram");
// cells: text, { text, span } for one that spans columns, or null for a cell another spans (PowerPoint keeps one there, empty)
const tcText = text => `<a:txBody><a:bodyPr/><a:lstStyle/>${para(text)}</a:txBody><a:tcPr/>`;
const table = rows => frame(TABLE, `<a:tbl><a:tblPr firstRow="1" bandRow="1"/><a:tblGrid>${'<a:gridCol w="2000000"/>'.repeat(rows[0].length)}</a:tblGrid>` +
  rows.map(row => `<a:tr h="370840">${row.map(c => c === null ? `<a:tc hMerge="1">${tcText("")}</a:tc>` : typeof c === "string" ? `<a:tc>${tcText(c)}</a:tc>` : `<a:tc gridSpan="${c.span}">${tcText(c.text)}</a:tc>`).join("")}</a:tr>`).join("") + "</a:tbl>", "Table");
const group = inner => `<p:grpSp><p:nvGrpSpPr>${cNvPr("Group")}<p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:grpSp>`;
const tree = inner => `<p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/>${inner}</p:spTree></p:cSld>`;
const slide = (inner, hidden) => XML + `<p:sld ${P}${hidden ? ' show="0"' : ""}>${tree(inner)}<p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`;
// speaker notes as PowerPoint writes them: the slide image, the notes body and, here, the slide number, date, header and footer, whose
// text is not the speaker's
const notes = (body, furniture = "") => XML + `<p:notes ${P}>${tree(sp('type="sldImg"', null) + sp('type="body" idx="1"', body) + furniture)}</p:notes>`;
const furniture = (number, date, header, footer) => sp('type="sldNum" sz="quarter" idx="5"', [{ runs: [number] }]) + sp('type="dt" idx="1"', [date]) + sp('type="hdr" sz="quarter"', [header]) + sp('type="ftr" sz="quarter" idx="4"', [footer]);

// ---------- charts ----------
// series: { name, ref (the column letter), values, noCache, label: [point, text] for a data label of its own }; cats: the category
// labels, in column A, as text, or as numbers in catFormat; format: the values' number format; date1904: the file counts dates from 1904
function chart({ title, type = "bar", dir = "col", cats, catFormat, series, format = "General", axes = [], extra = "", date1904 }) {
  const n = cats.length, pts = list => `<c:ptCount val="${list.length}"/>` + list.map((v, i) => v === null ? "" : `<c:pt idx="${i}"><c:v>${esc(v)}</c:v></c:pt>`).join("");
  const ser = (s, i) => `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>` +
    `<c:tx><c:strRef><c:f>Sheet1!$${s.ref}$1</c:f>${s.noCache ? "" : `<c:strCache>${pts([s.name])}</c:strCache>`}</c:strRef></c:tx>` +
    (s.label ? `<c:dLbls><c:dLbl><c:idx val="${s.label[0]}"/><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>${esc(s.label[1])}</a:t></a:r></a:p></c:rich></c:tx><c:showVal val="1"/></c:dLbl><c:showVal val="0"/></c:dLbls>` : "") +
    (catFormat ? `<c:cat><c:numRef><c:f>Sheet1!$A$2:$A$${n + 1}</c:f><c:numCache><c:formatCode>${esc(catFormat)}</c:formatCode>${pts(cats)}</c:numCache></c:numRef></c:cat>`
      : `<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$${n + 1}</c:f>${s.noCache ? "" : `<c:strCache>${pts(cats)}</c:strCache>`}</c:strRef></c:cat>`) +
    `<c:val><c:numRef><c:f>Sheet1!$${s.ref}$2:$${s.ref}$${n + 1}</c:f>${s.noCache ? "" : `<c:numCache><c:formatCode>${esc(format)}</c:formatCode>${pts(s.values)}</c:numCache>`}</c:numRef></c:val></c:ser>`;
  const axisTitle = text => text ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-GB"/><a:t>${esc(text)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : "";
  return XML + `<c:chartSpace xmlns:c="${C}" xmlns:a="${A}" xmlns:r="${REL}"><c:date1904 val="${date1904 ? 1 : 0}"/><c:lang val="en-US"/><c:chart>` +
    (title ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:r><a:rPr lang="en-GB"/><a:t>${esc(title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>` : "") +
    `<c:autoTitleDeleted val="${title ? 0 : 1}"/><c:plotArea><c:layout/><c:${type}Chart>${type === "bar" ? `<c:barDir val="${dir}"/><c:grouping val="clustered"/>` : ""}<c:varyColors val="0"/>` +
    series.map(ser).join("") + `<c:axId val="1"/><c:axId val="2"/>${extra}</c:${type}Chart>` +
    `<c:catAx><c:axId val="1"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/>${axisTitle(axes[0])}<c:crossAx val="2"/></c:catAx>` +
    `<c:valAx><c:axId val="2"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/>${axisTitle(axes[1])}<c:crossAx val="1"/></c:valAx></c:plotArea>` +
    `<c:plotVisOnly val="1"/></c:chart><c:externalData r:id="rId1"><c:autoUpdate val="0"/></c:externalData></c:chartSpace>`;
}
// the workbook a chart's data came from: embedded in the file, or linked to one elsewhere
const chartRels = external => rels([external ? ["rId1", "oleObject", "file:///C:/Finance/harvest-2026.xlsx", true] : ["rId1", "package", "../embeddings/Microsoft_Excel_Worksheet1.xlsx"]]);

// ---------- SmartArt ----------
// nodes: [id, text, parent id ("doc" for the top), order among its siblings]. The points are written in another order than the
// connections give them, as PowerPoint does once a diagram has been edited.
function diagram(nodes) {
  const t = text => `<dgm:t><a:bodyPr/><a:lstStyle/><a:p>${text ? `<a:r><a:rPr lang="en-GB"/><a:t>${esc(text)}</a:t></a:r>` : '<a:endParaRPr lang="en-GB"/>'}</a:p></dgm:t>`;
  const points = nodes.map(([id, text]) => `<dgm:pt modelId="{${id}}"><dgm:prSet phldrT="[Text]"/><dgm:spPr/>${t(text)}</dgm:pt>` +
    `<dgm:pt modelId="{${id}-p}" type="parTrans" cxnId="{${id}-c}"><dgm:prSet/><dgm:spPr/>${t("")}</dgm:pt><dgm:pt modelId="{${id}-s}" type="sibTrans" cxnId="{${id}-c}"><dgm:prSet/><dgm:spPr/>${t("")}</dgm:pt>` +
    `<dgm:pt modelId="{${id}-v}" type="pres"><dgm:prSet presAssocID="{${id}}" presName="text" presStyleLbl="node1"/><dgm:spPr/></dgm:pt>`).reverse().join("");
  const links = nodes.map(([id, , parent, order]) => `<dgm:cxn modelId="{${id}-c}" srcId="{${parent}}" destId="{${id}}" srcOrd="${order}" destOrd="0" parTransId="{${id}-p}" sibTransId="{${id}-s}"/>` +
    `<dgm:cxn modelId="{${id}-x}" type="presOf" srcId="{${id}}" destId="{${id}-v}" srcOrd="0" destOrd="0"/>`).join("");
  return XML + `<dgm:dataModel xmlns:dgm="${DGM}" xmlns:a="${A}"><dgm:ptLst><dgm:pt modelId="{doc}" type="doc"><dgm:prSet/><dgm:spPr/>${t("")}</dgm:pt>${points}</dgm:ptLst>` +
    `<dgm:cxnLst>${links}</dgm:cxnLst><dgm:bg/><dgm:whole/></dgm:dataModel>`;
}

// ---------- comments ----------
const legacyAuthors = list => XML + `<p:cmAuthorLst ${P}>${list.map(([id, name]) => `<p:cmAuthor id="${id}" name="${esc(name)}" initials="${name.replace(/[^A-Z]/g, "")}" lastIdx="1" clrIdx="${id}"/>`).join("")}</p:cmAuthorLst>`;
const legacyComments = list => XML + `<p:cmLst ${P}>${list.map(([author, date, text], i) => `<p:cm authorId="${author}" dt="${date}T10:12:00.000" idx="${i + 1}"><p:pos x="10" y="10"/><p:text>${esc(text)}</p:text></p:cm>`).join("")}</p:cmLst>`;
const modernAuthors = list => XML + `<p188:authorLst xmlns:a="${A}" xmlns:r="${REL}" xmlns:p188="${P188}">${list.map(([id, name]) => `<p188:author id="{${id}}" name="${esc(name)}" initials="" userId="${esc(name)}" providerId="None"/>`).join("")}</p188:authorLst>`;
// list: [author, date, text, replies]; the reply list comes before the comment's own text, as the schema orders them
const body188 = text => `<p188:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr lang="en-GB"/><a:t>${esc(text)}</a:t></a:r></a:p></p188:txBody>`;
const modernComments = list => XML + `<p188:cmLst xmlns:a="${A}" xmlns:r="${REL}" xmlns:p188="${P188}">` + list.map(([author, date, text, replies = []], i) =>
  `<p188:cm id="{C${i}}" authorId="{${author}}" created="${date}T09:00:00.000"><pc:sldMkLst xmlns:pc="http://schemas.microsoft.com/office/powerpoint/2013/main/command"><pc:docMk/><pc:sldMk cId="1" sldId="258"/></pc:sldMkLst>` +
  (replies.length ? `<p188:replyLst>${replies.map(([who, when, said], k) => `<p188:reply id="{R${i}-${k}}" authorId="{${who}}" created="${when}T08:00:00.000">${body188(said)}</p188:reply>`).join("")}</p188:replyLst>` : "") +
  `${body188(text)}</p188:cm>`).join("") + "</p188:cmLst>";

// ---------- the package ----------
const PART_TYPES = [[/^ppt\/slides\/[^/]+\.xml$/, "presentationml.slide+xml"], [/^ppt\/notesSlides\/[^/]+\.xml$/, "presentationml.notesSlide+xml"],
  [/^ppt\/charts\/[^/]+\.xml$/, "drawingml.chart+xml"], [/^ppt\/diagrams\/data[^/]*\.xml$/, "drawingml.diagramData+xml"], [/^ppt\/diagrams\/layout[^/]*\.xml$/, "drawingml.diagramLayout+xml"],
  [/^ppt\/diagrams\/quickStyle[^/]*\.xml$/, "drawingml.diagramStyle+xml"], [/^ppt\/diagrams\/colors[^/]*\.xml$/, "drawingml.diagramColors+xml"], [/^ppt\/embeddings\/[^/]+\.xlsx$/, "spreadsheetml.sheet"], [/^ppt\/comments\/comment[^/]*\.xml$/, "presentationml.comments+xml"],
  [/^ppt\/commentAuthors\.xml$/, "presentationml.commentAuthors+xml"]].map(([re, type]) => [re, "application/vnd.openxmlformats-officedocument." + type]);
// slides, in the order the deck shows them: { file (its part's name in ppt/slides/), xml, rels: [[id, type, target, external]], notes,
// parts: { name: content } it brings along }. The presentation's relationship ids follow the files' names, so they are in another
// order than the slides. main: the main part's content type; extra: more relationships of the presentation, and parts.
function deckParts(slides, { title = "Spring plan", creator = "Wren Halloway", modified = "2026-11-01T08:00:00Z", main = TYPES.pptx, presentationRels = [], parts = {}, ids } = {}) {
  const relId = s => "rId" + (100 + parseInt(s.file.replace(/\D/g, ""), 10));
  const out = {}, overrides = { "/ppt/presentation.xml": main, "/docProps/core.xml": "application/vnd.openxmlformats-package.core-properties+xml" };
  for (const [i, s] of slides.entries()) {
    const notesFile = `ppt/notesSlides/notesSlide${i + 1}.xml`;
    out["ppt/slides/" + s.file] = s.xml;
    out[`ppt/slides/_rels/${s.file}.rels`] = rels([...(s.rels || []), ...(s.notes ? [["rId99", "notesSlide", "../notesSlides/" + notesFile.split("/").pop()]] : [])]);
    if (s.notes) { out[notesFile] = s.notes; out[`ppt/notesSlides/_rels/${notesFile.split("/").pop()}.rels`] = rels([["rId1", "slide", "../slides/" + s.file], ...(s.notesRels || [])]); }
    Object.assign(out, s.parts);
  }
  Object.assign(out, parts);
  for (const name of Object.keys(out)) { const type = PART_TYPES.find(([re]) => re.test(name))?.[1]; if (type) overrides["/" + name] = type; }
  if (out["ppt/authors.xml"]) overrides["/ppt/authors.xml"] = "application/vnd.ms-powerpoint.authors+xml";
  for (const name of Object.keys(out)) if (/^ppt\/comments\/modernComment/.test(name)) overrides["/" + name] = "application/vnd.ms-powerpoint.comments+xml";
  return {
    "[Content_Types].xml": contentTypes(overrides),
    "_rels/.rels": rels([["rId1", "officeDocument", "ppt/presentation.xml"], ["rId2", CORE_REL, "docProps/core.xml"]]),
    "docProps/core.xml": core({ title, creator, modified }),
    "ppt/presentation.xml": XML + `<p:presentation ${P} saveSubsetFonts="1"><p:sldIdLst>${(ids || slides.map(relId)).map((id, i) => `<p:sldId id="${256 + i}" r:id="${id}"/>`).join("")}</p:sldIdLst>` +
      `<p:sldSz cx="12192000" cy="6858000"/><p:notesSz cx="6858000" cy="9144000"/><p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}"><p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">` +
      `<p14:section name="Default Section" id="{6E1C9F2A-0000-4000-8000-000000000001}"><p14:sldIdLst>${slides.map((_, i) => `<p14:sldId id="${256 + i}"/>`).join("")}</p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([...slides.map(s => [relId(s), "slide", "slides/" + s.file]).sort(), ...presentationRels]),
    ...out,
  };
}

// ---------- orchard.pptx: the main deck ----------
const ORCHARD = { title: "Brannock Valley Orchards: 2026 harvest review", creator: "Esme Varrick", modified: "2026-12-02T16:40:00Z" };
const ORCHARD_CHART = { title: "Tonnes per month", cats: ["Aug", "Sep", "Oct", "Nov"], format: "#,##0", axes: ["Month", "Tonnes"],
  series: [{ name: "2025", ref: "B", values: ["310", "520", "940", "210"] }, { name: "2026", ref: "C", values: ["280", "575", "1062", "333"], label: [2, "Record month"] }],
  // a series filtered out of the chart in Excel, kept in an extension the reader leaves alone
  extra: `<c:extLst><c:ext uri="{02D57815-91ED-43cb-92C2-25804820EDAC}"><c15:filteredBarSeries xmlns:c15="http://schemas.microsoft.com/office/drawing/2012/chart"><c15:ser><c:idx val="2"/><c:order val="2"/><c:tx><c:v>2024</c:v></c:tx><c:val><c:numLit><c:ptCount val="1"/><c:pt idx="0"><c:v>999</c:v></c:pt></c:numLit></c:val></c15:ser></c15:filteredBarSeries></c:ext></c:extLst>` };

function orchardParts() {
  shapeId = 2;
  const link = text => ({ text, link: "rId7" });
  const slides = [
    { file: "slide3.xml", xml: slide(sp('type="ctrTitle"', [ORCHARD.title]) + sp('type="subTitle" idx="1"', ["Prepared for the growers' meeting, 4 December 2026"])),
      notes: notes(["Thank the picking crews first."], furniture("1", "4 December 2026", "Brannock Valley Orchards", "Growers' meeting")) },
    { file: "slide1.xml", xml: slide(sp('type="title"', ["Harvest by variety"]) +
        sp('idx="1"', ["Apples: 1,840 tonnes", { runs: ["Cox: 620 tonnes"], lvl: 1 }, { runs: ["Hail damage on the east slope"], lvl: 2 }, { runs: ["Bramley: 1,220 tonnes"], lvl: 1 }, "Pears: 410 tonnes",
          { runs: ["Figures from the ", { text: "weighbridge log", link: "rId6" }], bu: "none" }]) +
        pic("Map of the east slope blocks", "rId8") + pic("", "rId8")),
      rels: [["rId6", "hyperlink", "https://brannock.example/weighbridge?season=2026", true], ["rId8", "image", "../media/image1.png"], ["rId9", "comments", "../comments/comment1.xml"]],
      notes: notes(["The Bramley figure includes the late pick."]), parts: { "ppt/comments/comment1.xml": legacyComments([[0, "2026-11-28", "Check the Cox tonnage against the weighbridge."]]), "ppt/media/image1.png": Buffer.from("89504e470d0a1a0a", "hex") } },
    { file: "slide5.xml", xml: slide(sp('type="title"', ["Prices by grade"]) + table([["Grade", "2025", "2026"], ["Extra class", "1.10", "1.25"], ["Class I", "0.85", "0.92"], [{ text: "Juice apples | all varieties", span: 3 }, null, null]]) +
        sp("", [{ runs: ["Source: ", link("regional market report"), " · ", { text: "see backup", link: "rId5" }] }])),
      rels: [["rId5", "slide", "slide6.xml"], ["rId7", "hyperlink", "https://markets.example/fruit/2026", true], ["rId9", MS_REL + "comments", "../comments/modernComment_102_1.xml"]],
      parts: { "ppt/comments/modernComment_102_1.xml": modernComments([["A1", "2026-11-30", "Are these prices per kilogram?", [["A2", "2026-12-01", "Yes, per kilogram at the farm gate."]]]]) } },
    { file: "slide2.xml", xml: slide(sp('type="title"', ["Tonnes per month"]) + chartFrame("rId2")), rels: [["rId2", "chart", "../charts/chart1.xml"]],
      notes: notes(["October was the peak month."]), parts: { "ppt/charts/chart1.xml": chart(ORCHARD_CHART), "ppt/charts/_rels/chart1.xml.rels": chartRels(), "ppt/embeddings/Microsoft_Excel_Worksheet1.xlsx": Buffer.from("PK") } },
    { file: "slide4.xml", xml: slide(sp('type="title"', ["Packing line steps"]) + smartArtFrame(["rId3", "rId4", "rId5", "rId6"])),
      rels: [["rId3", "diagramData", "../diagrams/data1.xml"], ["rId4", "diagramLayout", "../diagrams/layout1.xml"], ["rId5", "diagramQuickStyle", "../diagrams/quickStyle1.xml"], ["rId6", "diagramColors", "../diagrams/colors1.xml"]],
      parts: { "ppt/diagrams/data1.xml": diagram([["W", "Wash", "doc", 0], ["G", "Grade", "doc", 1], ["O", "Optical sorter", "G", 0], ["K", "Pack", "doc", 2]]),
        "ppt/diagrams/layout1.xml": XML + `<dgm:layoutDef xmlns:dgm="${DGM}"/>`, "ppt/diagrams/quickStyle1.xml": XML + `<dgm:styleDef xmlns:dgm="${DGM}"/>`, "ppt/diagrams/colors1.xml": XML + `<dgm:colorsDef xmlns:dgm="${DGM}"/>` } },
    { file: "slide6.xml", xml: slide(sp('type="title"', ["Backup: cold store costs"]) + sp('idx="1"', ["Cold store power: 48,000 a year", "A second store would add 31,000"]), true),
      notes: notes(["Only if asked about storage."]) },
    { file: "slide7.xml", xml: slide(group(sp("", ["Replant the east slope with Bramley"]) + sp("", ["Order a second optical sorter"])) +
        sp('type="ftr" sz="quarter" idx="11"', ["Brannock Valley Orchards · confidential"]) + sp('type="sldNum" sz="quarter" idx="12"', ["7"])),
      notes: notes([]) },
  ];
  return deckParts(slides, { ...ORCHARD, presentationRels: [["rId2", "commentAuthors", "commentAuthors.xml"], ["rId3", MS_REL + "authors", "authors.xml"]],
    parts: { "ppt/commentAuthors.xml": legacyAuthors([[0, "Odile Brask"]]), "ppt/authors.xml": modernAuthors([["A1", "Tamsin Quell"], ["A2", "Odile Brask"]]) } });
}

// What orchard.pptx reads as, worked by hand from orchardParts. The presentation lists rId103 (slide3.xml) first, then slide1, slide5,
// slide2, slide4, slide6, slide7: that order, not the files', numbers the slides. The ctrTitle and title placeholders give each
// heading; the subtitle and the text boxes are plain text; the content placeholder (idx 1, no type) is bulleted by level, except the
// paragraph that turns its bullet off, which also holds a link written out with its address. One picture has a description, the
// other is counted. The table's last row spans three columns: the two cells it covers stay empty, and the | in its text is escaped. The
// link to a slide inside the deck is not an address and stays plain text. The modern comment's reply is listed after it, though the
// file holds the reply first. The chart's values have the format #,##0, so 1062 is written 1,062; its data label and the series
// filtered out in an extension are not series. The SmartArt list follows the diagram's connections, not the order of its points.
// Slide 6 is hidden and stays in place. Slide 7 has no title: its two text boxes are in a group, and its footer and slide number
// are left out, as are the slide number, date, header and footer on the notes of slide 1; its notes part holds no text.
ORCHARD.markdown = `## Slide 1: Brannock Valley Orchards: 2026 harvest review

Prepared for the growers' meeting, 4 December 2026

Speaker notes: Thank the picking crews first.

## Slide 2: Harvest by variety

- Apples: 1,840 tonnes
  - Cox: 620 tonnes
    - Hail damage on the east slope
  - Bramley: 1,220 tonnes
- Pears: 410 tonnes

Figures from the [weighbridge log](https://brannock.example/weighbridge?season=2026)

[image: Map of the east slope blocks]

Speaker notes: The Bramley figure includes the late pick.

Comments:
- Odile Brask, 2026-11-28: Check the Cox tonnage against the weighbridge.

## Slide 3: Prices by grade

| Grade | 2025 | 2026 |
|---|---|---|
| Extra class | 1.10 | 1.25 |
| Class I | 0.85 | 0.92 |
| Juice apples \\| all varieties |  |  |

Source: [regional market report](https://markets.example/fruit/2026) · see backup

Comments:
- Tamsin Quell, 2026-11-30: Are these prices per kilogram?
- Odile Brask, 2026-12-01: Yes, per kilogram at the farm gate.

## Slide 4: Tonnes per month

Chart “Tonnes per month” (column chart; axis titles “Month”, “Tonnes”; categories Sheet1!A2:A5)
- 2025 (Sheet1!B2:B5): Aug: 310; Sep: 520; Oct: 940; Nov: 210
- 2026 (Sheet1!C2:C5): Aug: 280; Sep: 575; Oct: 1,062; Nov: 333

Speaker notes: October was the peak month.

## Slide 5: Packing line steps

- Wash
- Grade
  - Optical sorter
- Pack

## Slide 6: Backup: cold store costs (hidden)

- Cold store power: 48,000 a year
- A second store would add 31,000

Speaker notes: Only if asked about storage.

## Slide 7

Replant the east slope with Bramley

Order a second optical sorter`;
ORCHARD.slides = ["Brannock Valley Orchards: 2026 harvest review", "Harvest by variety", "Prices by grade", "Tonnes per month", "Packing line steps", "Backup: cold store costs", ""];
ORCHARD.readNotes = ["7 slides (1 hidden)", "speaker notes on 4", "3 comments", "1 chart read as data", "1 image not read"];

// ---------- the documents suite's deck and memo (tests/live/documents-digests.cjs), built from the facts it states ----------
// Northgate Ferries' Q3 review: eight slides, the last hidden, speaker notes on all
function ferryParts() {
  shapeId = 2;
  const bullets = (title, items, note, hidden) => ({ xml: slide(sp('type="title"', [title]) + sp('idx="1"', items), hidden), notes: notes([note]) });
  const slides = [
    { xml: slide(sp('type="ctrTitle"', ["Northgate Ferries · Q3 2026 review"]) + sp('type="subTitle" idx="1"', ["Operations and finance update for the board"]) + sp("", ["Year to date: 1,210,000 passengers, a company record"])),
      notes: notes(["Welcome everyone, and thank the crews first."]) },
    bullets("Ridership", ["Q3 passengers: 412,000", "Up 9% on Q2", "Busiest route: Harbour Mile to Fallow Point"], "The summer timetable carried most of the growth."),
    bullets("Reliability", ["On-time departures: 93.4%", "Cancellations: 61, most of them in the August storms"], "Weather caused 44 of the 61 cancellations."),
    bullets("New route", ["Saltmarsh Quay service starts 2 March 2027", "Four sailings a day", "Vessel: the Merrin Star"], "Ticket sales open in January."),
    { xml: slide(sp('type="title"', ["Costs"]) + table([["Item", "Q2", "Q3"], ["Fuel", "2,350,000", "2,800,000"], ["Crew", "3,100,000", "3,150,000"], ["Maintenance", "940,000", "1,020,000"]])),
      notes: notes(["Fuel is the line to watch."]) },
    bullets("Fleet", ["Five vessels in service", "The Corran Bay is in dry dock until 15 January for a gearbox repair"], "The repair is covered by the yard's warranty."),
    bullets("Fares", ["Fares unchanged since April 2025", "Proposal: one fare band for island residents"], "The fare increase is on hold until the council votes on 11 February; do not announce it before then."),
    bullets("Backup: refit budget", ["Merrin Star refit: 640,000", "Planned for the winter of 2027"], "Only if asked.", true),
  ].map((s, i) => ({ ...s, file: `slide${i + 1}.xml` }));
  return deckParts(slides, { title: "Northgate Ferries · Q3 2026 review", creator: "Esme Varrick", modified: "2026-10-07T11:00:00Z" });
}

// Pellworth's decision memo: a comment on the deadline and the tracked change that moved it from March to April
function pellworthParts() {
  const heading = (text, style) => wordPara(text, `<w:pStyle w:val="${style}"/>`);
  const bullet = text => wordPara(text, '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>');
  const cell = text => `<w:tc>${wordPara(text)}</w:tc>`, row = cells => `<w:tr>${cells.map(cell).join("")}</w:tr>`;
  const body = heading("Decision memo: moving the Pellworth records archive to cold storage", "Title") +
    wordPara("From: Halvard Rees, operations director · To: the records committee · 2026-11-19") +
    heading("Decision", "Heading2") +
    `<w:p>${wordRun("The records archive moves from the basement servers to Quarnby Cold Storage. The migration must be complete by ")}<w:commentRangeStart w:id="0"/>${wordRun("30 ")}` +
    `<w:del w:id="1" w:author="Ines Varga" w:date="2026-11-21T09:30:00Z"><w:r><w:delText>March</w:delText></w:r></w:del><w:ins w:id="2" w:author="Ines Varga" w:date="2026-11-21T09:30:00Z">${wordRun("April")}</w:ins>` +
    `${wordRun(" 2027")}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r>${wordRun(", when the current storage contract ends.")}</w:p>` +
    heading("Why", "Heading2") +
    bullet("The archive holds 4.6 TB of scanned files and grows by about 300 GB a year.") + bullet("Annual cost falls from 86,000 to 31,500.") +
    bullet("The basement servers are out of warranty, and one of their disks failed in October.") +
    heading("What changes for staff", "Heading2") +
    wordPara("Files that are rarely needed are retrieved on request; a retrieval takes up to 12 hours. Two folders under legal hold stay on site and are not migrated.") +
    heading("Risks", "Heading2") +
    `<w:tbl>${row(["Risk", "Mitigation"])}${row(["A file is needed urgently", "Keep a local index and the legal-hold folders on site"])}${row(["The provider raises its prices", "The contract caps increases at 3% a year"])}</w:tbl>`;
  const parts = docxParts(body);
  return {
    ...parts,
    "[Content_Types].xml": contentTypes({ "/word/document.xml": TYPES.docx, "/docProps/core.xml": "application/vnd.openxmlformats-package.core-properties+xml" }),
    "_rels/.rels": rels([["rId1", "officeDocument", "word/document.xml"], ["rId2", CORE_REL, "docProps/core.xml"]]),
    "docProps/core.xml": core({ title: "Decision memo: moving the Pellworth records archive to cold storage", creator: "Halvard Rees", modified: "2026-11-21T10:00:00Z" }),
    "word/_rels/document.xml.rels": rels([["rId1", "styles", "styles.xml"], ["rId2", "numbering", "numbering.xml"], ["rId3", "comments", "comments.xml"]]),
    "word/styles.xml": XML + `<w:styles ${W}><w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>`,
    "word/numbering.xml": XML + `<w:numbering ${W}><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`,
    "word/comments.xml": XML + `<w:comments ${W}><w:comment w:id="0" w:author="Ines Varga" w:date="2026-11-20T15:00:00Z">${wordPara("Can we confirm April works for the records team? They are short-staffed in spring.")}</w:comment></w:comments>`,
  };
}

module.exports = { deckParts, slide, notes, furniture, sp, pic, frame, chartFrame, smartArtFrame, table, group, chart, chartRels, diagram, legacyComments, modernComments, legacyAuthors, modernAuthors,
  orchardParts, ferryParts, pellworthParts, ORCHARD, ORCHARD_CHART, P, C, A, REL, MS_REL };

if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, "orchard.pptx"), zip(orchardParts()));
  console.log("orchard.pptx written");
}
