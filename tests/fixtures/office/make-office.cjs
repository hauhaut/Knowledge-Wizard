// Office files with invented content for the reader tests. Node writes the ZIPs with its own deflate (zlib), a different
// implementation from the browser's inflater, and the XML in the shapes Word and the Open XML SDK write: prefixed names, an absolute
// relationship target, a stored entry, an entry with a data descriptor, a ZIP64 extra field and a ZIP64 end record. Every expected
// value in the tests comes from what is written here.
//   node tests/fixtures/office/make-office.cjs     writes memo.docx, budget.xlsx and deck.pptx next to this file
//   require("./make-office.cjs")                     the builders, for the hostile files the tests make in memory
// A new format: write its parts as a { name: xml } object (contentTypes and rels below build the package files), zip() it, and add
// it to the files written at the end.
const zlib = require("node:zlib"), fs = require("node:fs"), path = require("node:path");

// entries: { name: content } where content is a string, a Buffer, or { data, stored, descriptor, zip64, flags, method, declared, deflated }
//   stored: method 0 · descriptor: sizes after the data (flag 3) · zip64: sizes in a ZIP64 extra field · flags, method: as given
//   declared: the uncompressed size the directory states · deflated: data already compressed (with crc and size of the original)
// zip64End: a ZIP64 end record and locator before the end record
function zip(entries, { zip64End = false } = {}) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, value] of Object.entries(entries)) {
    const e = Buffer.isBuffer(value) || typeof value === "string" ? { data: value } : value;
    const raw = e.deflated ? null : Buffer.from(e.data), method = e.method ?? (e.stored ? 0 : 8);
    const data = e.deflated ? e.deflated.data : method === 8 ? zlib.deflateRawSync(raw) : raw;
    const crc = e.deflated ? e.deflated.crc : zlib.crc32(raw), size = e.declared ?? (e.deflated ? e.deflated.size : raw.length);
    const flags = 0x0800 | (e.descriptor ? 8 : 0) | (e.flags || 0), nameBuf = Buffer.from(name, "utf8");
    const extra = e.zip64 ? Buffer.alloc(20) : Buffer.alloc(0);
    if (e.zip64) { extra.writeUInt16LE(1, 0); extra.writeUInt16LE(16, 2); extra.writeBigUInt64LE(BigInt(size), 4); extra.writeBigUInt64LE(BigInt(data.length), 12); }
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(e.zip64 ? 45 : 20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
    if (!e.descriptor) { local.writeUInt32LE(crc, 14); local.writeUInt32LE(e.zip64 ? 0xffffffff : data.length, 18); local.writeUInt32LE(e.zip64 ? 0xffffffff : size, 22); }
    local.writeUInt16LE(nameBuf.length, 26); local.writeUInt16LE(extra.length, 28);
    const descriptor = e.descriptor ? Buffer.alloc(16) : Buffer.alloc(0);
    if (e.descriptor) { descriptor.writeUInt32LE(0x08074b50, 0); descriptor.writeUInt32LE(crc, 4); descriptor.writeUInt32LE(data.length, 8); descriptor.writeUInt32LE(size, 12); }
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0); head.writeUInt16LE(e.zip64 ? 45 : 20, 4); head.writeUInt16LE(e.zip64 ? 45 : 20, 6); head.writeUInt16LE(flags, 8); head.writeUInt16LE(method, 10);
    head.writeUInt32LE(crc, 16); head.writeUInt32LE(e.zip64 ? 0xffffffff : data.length, 20); head.writeUInt32LE(e.zip64 ? 0xffffffff : size, 24);
    head.writeUInt16LE(nameBuf.length, 28); head.writeUInt16LE(extra.length, 30); head.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, extra, data, descriptor); central.push(head, nameBuf, extra);
    offset += 30 + nameBuf.length + extra.length + data.length + descriptor.length;
  }
  const cd = Buffer.concat(central), count = Object.keys(entries).length, tail = [];
  if (zip64End) {
    const record = Buffer.alloc(56), locator = Buffer.alloc(20);
    record.writeUInt32LE(0x06064b50, 0); record.writeBigUInt64LE(44n, 4); record.writeUInt16LE(45, 12); record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(count), 24); record.writeBigUInt64LE(BigInt(count), 32); record.writeBigUInt64LE(BigInt(cd.length), 40); record.writeBigUInt64LE(BigInt(offset), 48);
    locator.writeUInt32LE(0x07064b50, 0); locator.writeBigUInt64LE(BigInt(offset + cd.length), 8); locator.writeUInt32LE(1, 16);
    tail.push(record, locator);
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64End ? 0xffff : count, 8); end.writeUInt16LE(zip64End ? 0xffff : count, 10);
  end.writeUInt32LE(zip64End ? 0xffffffff : cd.length, 12); end.writeUInt32LE(zip64End ? 0xffffffff : offset, 16);
  return Buffer.concat([...locals, cd, ...tail, end]);
}

// A compound file (the container of 97–2003 Office files and of encrypted Office files) holding streams of these names, in 512-byte
// sectors: the header, one FAT sector (sector 0) and one directory sector (sector 1)
function cfb(names) {
  const header = Buffer.alloc(512, 0), fat = Buffer.alloc(512, 0xff), dir = Buffer.alloc(512, 0);
  Buffer.from("d0cf11e0a1b11ae1", "hex").copy(header, 0);
  header.writeUInt16LE(0x3e, 24); header.writeUInt16LE(3, 26); header.writeUInt16LE(0xfffe, 28); header.writeUInt16LE(9, 30); header.writeUInt16LE(6, 32);
  header.writeUInt32LE(1, 44); header.writeInt32LE(1, 48); header.writeUInt32LE(4096, 56); header.writeInt32LE(-2, 60); header.writeInt32LE(-2, 68);
  header.fill(0xff, 76); header.writeInt32LE(0, 76);
  fat.writeInt32LE(-3, 0); fat.writeInt32LE(-2, 4); // sector 0 holds the FAT, sector 1 is the directory's only sector
  ["Root Entry", ...names].forEach((name, i) => {
    const at = i * 128, utf16 = Buffer.from(name + "\0", "utf16le");
    utf16.copy(dir, at); dir.writeUInt16LE(utf16.length, at + 64); dir[at + 66] = i ? 2 : 5;
    dir.writeInt32LE(-1, at + 68); dir.writeInt32LE(i && i < names.length ? i + 1 : -1, at + 72); dir.writeInt32LE(i === 0 && names.length ? 1 : -1, at + 76); dir.writeInt32LE(-2, at + 116);
  });
  return Buffer.concat([header, fat, dir]);
}

const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const rels = list => XML + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target, external]) =>
  `<Relationship Id="${id}" Type="${type.includes("/") ? type : REL + "/" + type}" Target="${target}"${external ? ' TargetMode="External"' : ""}/>`).join("")}</Relationships>`;
const contentTypes = overrides => XML + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/>' +
  Object.entries(overrides).map(([part, type]) => `<Override PartName="${part}" ContentType="${type}"/>`).join("") + "</Types>";
const CORE_REL = "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties";
const core = ({ title, creator, modified }) => XML + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
  `<dc:title>${esc(title)}</dc:title><dc:creator>${esc(creator)}</dc:creator><dcterms:modified xsi:type="dcterms:W3CDTF">${modified}</dcterms:modified></cp:coreProperties>`;
const esc = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const TYPES = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml",
};

// ---------- memo.docx ----------
const W = `xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${REL}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" ` +
  'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
  'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" ' +
  'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" mc:Ignorable="w14" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const run = text => `<w:r><w:t xml:space="preserve">${esc(text)}</w:t></w:r>`;
const para = (text, pPr = "") => `<w:p w14:paraId="1A2B3C4D">${pPr && `<w:pPr>${pPr}</w:pPr>`}${run(text)}</w:p>`;
const style = id => `<w:pStyle w:val="${id}"/>`;
const cell = (content, tcPr = "") => `<w:tc>${tcPr && `<w:tcPr>${tcPr}</w:tcPr>`}${content.startsWith("<") ? content : para(content)}</w:tc>`;
const picture = (id, descr) => `<w:r><w:drawing><wp:inline><wp:extent cx="1" cy="1"/><wp:docPr id="${id}" name="Picture ${id}"${descr ? ` descr="${esc(descr)}"` : ""}/>` +
  `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="p.png"/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId20"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;

// What memo.docx says; MEMO.markdown, after the parts, is what a reader makes of them
const MEMO = { title: "Larch Lane footbridge: decision memo", creator: "Tamsin Quell", modified: "2026-11-30T09:15:00Z" };

function memoParts(body = memoBody()) {
  const styles = XML + `<w:styles ${W}><w:docDefaults><w:rPrDefault/></w:docDefaults><w:latentStyles><w:lsdException w:name="heading 1" w:uiPriority="9"/></w:latentStyles>` +
    // the style IDs of a German Word; the names stay English, as Word writes them whatever the interface language
    '<w:style w:type="paragraph" w:default="1" w:styleId="Standard"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Titel"><w:name w:val="Title"/><w:basedOn w:val="Standard"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="berschrift1"><w:name w:val="heading 1"/><w:basedOn w:val="Standard"/><w:pPr><w:outlineLvl w:val="0"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:styleId="berschrift2"><w:name w:val="heading 2"/><w:basedOn w:val="Standard"/><w:pPr><w:outlineLvl w:val="1"/></w:pPr></w:style>' +
    '<w:style w:type="paragraph" w:customStyle="1" w:styleId="MemoDecision"><w:name w:val="Memo decision"/><w:basedOn w:val="berschrift1"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Aufzhlungszeichen"><w:name w:val="List Bullet"/><w:basedOn w:val="Standard"/><w:pPr><w:numPr><w:numId w:val="2"/></w:numPr></w:pPr></w:style>' +
    "</w:styles>";
  const numbering = XML + `<w:numbering ${W}>` +
    '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl><w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%2."/></w:lvl></w:abstractNum>' +
    '<w:abstractNum w:abstractNumId="1"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/></w:lvl></w:abstractNum>' +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num><w:num w:numId="2"><w:abstractNumId w:val="1"/></w:num></w:numbering>';
  const notes = (tag, list) => XML + `<w:${tag}s ${W}><w:${tag} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${tag}><w:${tag} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${tag}>` +
    list.map(([id, text]) => `<w:${tag} w:id="${id}"><w:p><w:r><w:${tag}Ref/></w:r>${run(" " + text)}</w:p></w:${tag}>`).join("") + `</w:${tag}s>`;
  return {
    "[Content_Types].xml": { data: contentTypes({ "/word/document.xml": TYPES.docx, "/word/styles.xml": "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml", "/docProps/core.xml": "application/vnd.openxmlformats-package.core-properties+xml" }), stored: true },
    "_rels/.rels": rels([["rId1", "officeDocument", "/word/document.xml"], ["rId2", CORE_REL, "docProps/core.xml"]]),
    "docProps/core.xml": core(MEMO),
    "word/document.xml": { data: XML + `<w:document ${W}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rId9"/></w:sectPr></w:body></w:document>`, descriptor: true },
    "word/_rels/document.xml.rels": rels([["rId1", "styles", "styles.xml"], ["rId2", "numbering", "numbering.xml"], ["rId3", "footnotes", "footnotes.xml"], ["rId4", "endnotes", "endnotes.xml"],
      ["rId5", "comments", "comments.xml"], ["rId6", "hyperlink", "https://tenders.example/larch-lane?lot=2", true], ["rId7", "hyperlink", "javascript:alert(1)", true],
      ["rId8", "chart", "charts/chart1.xml"], ["rId9", "header", "header1.xml"], ["rId20", "image", "media/image1.png"], ["rId21", "attachedTemplate", "file:///C:/Templates/Memo.dotx", true]]),
    "word/styles.xml": { data: styles, zip64: true },
    "word/numbering.xml": numbering,
    "word/footnotes.xml": notes("footnote", [[1, "Inspection note, 2019."]]),
    "word/endnotes.xml": notes("endnote", [[1, "Cable survey, appendix C."]]),
    "word/comments.xml": XML + `<w:comments ${W}><w:comment w:id="0" w:author="Odile Brask" w:date="2026-11-03T08:00:00Z" w:initials="OB"><w:p><w:r><w:annotationRef/></w:r>${run("Confirm with the contractor.")}</w:p></w:comment>` +
      `<w:comment w:id="1" w:author="Tamsin Quell" w:date="2026-11-04T08:00:00Z"><w:p>${run("Agreed, I will call them.")}</w:p></w:comment></w:comments>`,
    "word/header1.xml": XML + `<w:hdr ${W}>${para("CONFIDENTIAL DRAFT")}</w:hdr>`,
    "word/charts/chart1.xml": XML + '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart/></c:chartSpace>',
    "word/media/image1.png": Buffer.from("89504e470d0a1a0a", "hex"),
  };
}

function memoBody() {
  const box = text => `<w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing><wp:anchor><wp:docPr id="10" name="Text Box 10"/><a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"><wps:wsp><wps:txbx><w:txbxContent>${para(text)}</w:txbxContent></wps:txbx></wps:wsp></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice>` +
    `<mc:Fallback><w:pict><v:shape><v:textbox><w:txbxContent>${para(text)}</w:txbxContent></v:textbox></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
  const change = (tag, author, day, inner) => `<w:${tag} w:id="${day}${tag.length}" w:author="${author}" w:date="2026-11-${day}T10:00:00Z">${inner}</w:${tag}>`;
  const nested = `<w:tbl><w:tr>${cell("Phase") + cell("Span")}</w:tr><w:tr>${cell("East") + cell("40 m")}</w:tr></w:tbl><w:p/>`;
  return para(MEMO.title, style("Titel")) +
    para("Background", style("berschrift1")) +
    `<w:p>${run("Inspectors found corrosion in two cables")}<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>${run(" and the footbridge closed to cyclists.")}<w:r><w:endnoteReference w:id="1"/></w:r></w:p>` +
    `<w:p>${run("Callout follows.")}${box("Callout: closed to cyclists since 2019")}</w:p>` +
    `<w:p>${picture(11, "Photo of cable anchor 4")}${run(" Anchor 4 after cleaning.")}${picture(12)}</w:p>` +
    `<w:p>${run("Load test results")}<w:r><w:drawing><wp:inline><wp:docPr id="13" name="Chart 13" descr="Load by cable"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="rId8"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>` +
    para("Costs", style("berschrift2")) +
    `<w:tbl><w:tblPr><w:tblStyle w:val="TableGrid"/></w:tblPr><w:tblGrid><w:gridCol/><w:gridCol/><w:gridCol/></w:tblGrid>` +
    `<w:tr>${cell("Item") + cell("Cost") + cell("Year")}</w:tr>` +
    `<w:tr>${cell("Cables", '<w:vMerge w:val="restart"/>') + cell("3.4 million") + cell("2027")}</w:tr>` +
    `<w:tr>${cell("<w:p/>", "<w:vMerge/>") + cell("0.6 million") + cell("2028")}</w:tr>` +
    `<w:tr>${cell("Total: 4.0 million | rounded", '<w:gridSpan w:val="3"/>')}</w:tr>` +
    `<w:tr>${cell("Spans") + cell(nested) + cell("<w:p/>")}</w:tr></w:tbl>` +
    para("Decision", style("MemoDecision")) +
    para("Open questions", '<w:outlineLvl w:val="2"/>') +
    para("Close the east ramp first", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>') +
    para("Detour via Quarry Road", '<w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr>') +
    para("Notify the rowing club", style("Aufzhlungszeichen")) +
    para("Not a list item", '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="0"/></w:numPr>') +
    para("Kept as body text", `<w:pPrChange w:id="90" w:author="Odile Brask" w:date="2026-11-05T10:00:00Z"><w:pPr>${style("berschrift1")}</w:pPr></w:pPrChange>`) +
    `<w:p>${run("The ")}<w:commentRangeStart w:id="0"/><w:commentRangeStart w:id="1"/>${run("deadline")}<w:commentRangeEnd w:id="0"/><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="0"/></w:r>${run(" is ")}` +
    change("del", "Tamsin Quell", "02", "<w:r><w:delText>March</w:delText></w:r>") + change("ins", "Tamsin Quell", "02", run("April")) + `${run(" 2027.")}</w:p>` +
    `<w:p>${run("Funding comes from the ")}${change("ins", "Odile Brask", "06", run("regional "))}${run("transport fund.")}</w:p>` +
    `<w:p>${change("moveFrom", "Odile Brask", "07", run("Lighting is out of scope."))}</w:p>` +
    `<w:p>${run("Scope: ")}${change("moveTo", "Odile Brask", "07", run("Lighting is out of scope."))}</w:p>` +
    `<w:p>${change("del", "Odile Brask", "08", "<w:r><w:delText>This paragraph was struck.</w:delText></w:r>")}</w:p>` +
    `<w:p>${run("See the ")}<w:hyperlink r:id="rId6" w:history="1">${run("tender notice")}</w:hyperlink>${run(", the ")}<w:hyperlink w:anchor="Costs">${run("costs")}</w:hyperlink>${run(" and ")}<w:hyperlink r:id="rId7">${run("this link")}</w:hyperlink>${run(".")}</w:p>` +
    `<w:p>${run("Span ")}<m:oMath><m:r><m:t>L=40</m:t></m:r></m:oMath>${run(" metres.")}</w:p>` +
    `<w:p>${run("Page ")}<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${run("2")}<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
    `${run(", printed ")}<w:fldSimple w:instr=" DATE \\@ &quot;yyyy-MM-dd&quot; ">${run("2026-11-30")}</w:fldSimple></w:p>` +
    `<w:p>${run("Signed for the board & council")}<w:r><w:br/></w:r>${run("by the clerk")}</w:p>`;
}

// What memo.docx reads as, worked by hand from memoBody and memoParts. The title and heading styles have German IDs and English
// names; "Memo decision" is based on heading 1 and inherits its level; "Open questions" carries outline level 2 itself (level 3). The text box's
// Choice is read once and its VML copy skipped, after the paragraph that anchors it. The vMerge continuation cell is empty, the
// gridSpan row adds two empty cells, the nested table is flattened into its cell. Numbering 1 is a bullet at level 0 and decimal at
// level 1; the List Bullet style lists through its own numPr; numId 0 is no list. The pPrChange's old heading style is history,
// not the paragraph's style. del "March" right before ins "April", same author: replaced. The moveFrom paragraph is empty once the
// move is accepted, the struck paragraph too. The field code PAGE is skipped and its result 2 kept, as is fldSimple's. The
// javascript: link and the bookmark link stay plain text. Both comments anchor on "deadline". The footnote and the endnote are
// numbered in the order the text refers to them. The header and the chart are not read; the picture without a description is
// counted.
MEMO.markdown = `Document notes: 2 comments, 4 tracked changes, 2 footnotes: listed at the end.

# Larch Lane footbridge: decision memo

# Background

Inspectors found corrosion in two cables[^1] and the footbridge closed to cyclists.[^2]

Callout follows.

> Callout: closed to cyclists since 2019

[image: Photo of cable anchor 4] Anchor 4 after cleaning.

Load test results [chart: Load by cable]

## Costs

| Item | Cost | Year |
|---|---|---|
| Cables | 3.4 million | 2027 |
|  | 0.6 million | 2028 |
| Total: 4.0 million \\| rounded |  |  |
| Spans | Phase / Span; East / 40 m |  |

# Decision

### Open questions

- Close the east ramp first
  - Detour via Quarry Road
- Notify the rowing club

Not a list item

Kept as body text

The deadline is April 2027.

Funding comes from the regional transport fund.

Scope: Lighting is out of scope.

See the [tender notice](https://tenders.example/larch-lane?lot=2), the costs and this link.

Span $L=40$ metres.

Page 2, printed 2026-11-30

Signed for the board & council
by the clerk

## Footnotes

[^1]: Inspection note, 2019.
[^2]: Cable survey, appendix C.

## Comments

- On “deadline”: Odile Brask, 2026-11-03: Confirm with the contractor.
- On “deadline”: Tamsin Quell, 2026-11-04: Agreed, I will call them.

## Tracked changes (the text above shows them accepted)

- Tamsin Quell, 2026-11-02: replaced “March” with “April” in “The deadline is April 2027.”
- Odile Brask, 2026-11-06: inserted “regional” in “Funding comes from the regional transport fund.”
- Odile Brask, 2026-11-07: moved “Lighting is out of scope.” to “Scope: Lighting is out of scope.”
- Odile Brask, 2026-11-08: deleted “This paragraph was struck.”`;

// ---------- budget.xlsx: a small workbook, for detection until spreadsheets are read ----------
function budgetParts() {
  const S = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
  return {
    "[Content_Types].xml": contentTypes({ "/xl/workbook.xml": TYPES.xlsx, "/xl/worksheets/sheet1.xml": "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml" }),
    "_rels/.rels": rels([["rId1", "officeDocument", "xl/workbook.xml"]]),
    "xl/workbook.xml": XML + `<workbook ${S} xmlns:r="${REL}"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    "xl/_rels/workbook.xml.rels": rels([["rId1", "worksheet", "worksheets/sheet1.xml"]]),
    "xl/worksheets/sheet1.xml": XML + `<worksheet ${S}><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Department</t></is></c><c r="B1" t="inlineStr"><is><t>Total</t></is></c></row>` +
      '<row r="2"><c r="A2" t="inlineStr"><is><t>Bridges</t></is></c><c r="B2"><v>4000000</v></c></row></sheetData></worksheet>',
  };
}

// ---------- deck.pptx: two slides, for detection until slides are read ----------
function deckParts() {
  const P = `xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="${REL}" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"`;
  const slide = title => XML + `<p:sld ${P}><p:cSld><p:spTree><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>${esc(title)}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`;
  return {
    "[Content_Types].xml": contentTypes({ "/ppt/presentation.xml": TYPES.pptx }),
    "_rels/.rels": rels([["rId1", "officeDocument", "ppt/presentation.xml"]]),
    "ppt/presentation.xml": XML + `<p:presentation ${P}><p:sldIdLst><p:sldId id="256" r:id="rId3"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>`,
    "ppt/_rels/presentation.xml.rels": rels([["rId2", "slide", "slides/slide1.xml"], ["rId3", "slide", "slides/slide2.xml"]]),
    "ppt/slides/slide1.xml": slide("Where each part stands"), "ppt/slides/slide2.xml": slide("Footbridge works: week 14"),
  };
}

// A part of `megabytes` MiB of spaces between a document's tags, compressed about a thousand to one
function spaces(megabytes, head, tail) {
  const deflate = zlib.createDeflateRaw({ level: 9 }), out = [], chunk = Buffer.alloc(2 ** 20, 0x20);
  let crc = zlib.crc32(head);
  deflate.on("data", d => out.push(d));
  deflate.write(head);
  for (let i = 0; i < megabytes; i++) { deflate.write(chunk); crc = zlib.crc32(chunk, crc); }
  deflate.end(tail); crc = zlib.crc32(tail, crc);
  return new Promise(resolve => deflate.on("end", () => resolve({ data: Buffer.concat(out), crc, size: head.length + megabytes * 2 ** 20 + tail.length })));
}

// The least a Word document needs: its content types, the package relationship and the document with this body
const docxParts = body => ({ "[Content_Types].xml": contentTypes({ "/word/document.xml": TYPES.docx }), "_rels/.rels": rels([["rId1", "officeDocument", "word/document.xml"]]),
  "word/document.xml": XML + `<w:document ${W}><w:body>${body}</w:body></w:document>` });

const memo = () => zip(memoParts(), { zip64End: true });
module.exports = { zip, cfb, rels, contentTypes, core, esc, para, run, memoParts, memoBody, docxParts, budgetParts, deckParts, spaces, memo, MEMO, TYPES, W, XML };

if (require.main === module) {
  fs.writeFileSync(path.join(__dirname, "memo.docx"), memo());
  fs.writeFileSync(path.join(__dirname, "budget.xlsx"), zip(budgetParts()));
  fs.writeFileSync(path.join(__dirname, "deck.pptx"), zip(deckParts()));
  console.log("memo.docx, budget.xlsx, deck.pptx written");
}
