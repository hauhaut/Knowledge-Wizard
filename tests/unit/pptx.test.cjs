// PowerPoint decks read from their bytes (pptx.js, with office.js and the chart reader): slides in the order the deck shows them, their
// text, tables, SmartArt, pictures, charts, speaker notes and comments, hidden slides kept in place, and the odd and hostile decks.
// Every expected value comes from what make-slides.cjs or python-pptx was given, worked by hand there or below, or from the message
// the reader promises the user. tests/browser/slides.test.cjs reads the same files with the browser's inflater.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const v8 = require("node:v8");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const office = require("../fixtures/office/make-office.cjs");
const slides = require("../fixtures/office/make-slides.cjs");
const digests = require("../live/documents-digests.cjs");

const src = require("../src.cjs"), FIXTURES = resolve(__dirname, "../fixtures/office");

// the readers alone, with what a browser gives them and nothing that reaches a network: no fetch, no XMLHttpRequest, no Image
function reader(globals = {}) {
  const ctx = vm.createContext({ Blob, File, DecompressionStream, TextDecoder, MessageChannel, performance, URL, console, ...globals });
  for (const file of ["office.js", "docx.js", "office-charts.js", "pptx.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
  return ctx;
}
const read = (bytes, name, globals) => vm.runInContext("readDocumentFile", reader(globals))(new Blob([bytes]), name).then(s => s && structuredClone(s));
const refused = (bytes, name) => read(bytes, name).then(() => "read", e => e.message);

// pages and outline as the deck's text shows them: each page runs from its "## Slide n" line to the blank line before the next, is
// hidden when its heading says so, and has notes when its text holds a "Speaker notes:" block
const pagesOf = text => [...text.matchAll(/^## Slide (\d+)(?:: (.*?))?( \(hidden\))?$/gm)].map((m, i, all) => {
  const body = text.slice(m.index, all[i + 1] ? all[i + 1].index - 2 : text.length);
  return { number: +m[1], start: m.index, text: body, ...(m[2] && { title: m[2] }), ...(m[3] && { hidden: true }), ...(/^Speaker notes: /m.test(body) && { notes: true }) };
});
const outlineOf = pages => pages.map(p => ({ title: p.title ?? `Slide ${p.number}`, level: 1, page: p.number, at: p.start }));

test("a deck reads slide by slide in the order it shows them, with its notes, comments, tables, chart and SmartArt", async () => {
  const source = await read(readFileSync(resolve(FIXTURES, "orchard.pptx")), "orchard.pptx");
  const text = slides.ORCHARD.markdown, pages = pagesOf(text);
  assert.equal(source.text, text);
  assert.deepEqual(pages.map(p => p.title ?? ""), slides.ORCHARD.slides);
  assert.deepEqual(source.pages, pages);
  assert.deepEqual(source.outline, outlineOf(pages));
  assert.deepEqual({ ...source, text: undefined, pages: undefined, outline: undefined }, {
    kind: "slides", format: "pptx", title: slides.ORCHARD.title, byline: slides.ORCHARD.creator, modified: "2026-12-02", pageUnit: "s", totalPages: 7, totalChars: text.length,
    readNotes: slides.ORCHARD.readNotes, text: undefined, pages: undefined, outline: undefined,
  });
  // the footer and slide number of slide 7, the notes' own date, header and footer, the chart's data label and the filtered series
  for (const absent of ["confidential", "Growers' meeting", "Record month", "999", "slide6.xml"]) assert.ok(!source.text.includes(absent), absent);
});

// python-pptx writes its own way: a default template with layouts, a notes slide cloned from its master, a table merged with gridSpan
// and hMerge, a chart with an embedded workbook. The expected text is built from what the script was given.
test("a deck from another writer reads the same way", async () => {
  const c = JSON.parse(readFileSync(resolve(FIXTURES, "orchard-python-pptx.json"), "utf8"));
  const source = await read(readFileSync(resolve(FIXTURES, "orchard-python-pptx.pptx")), "orchard.pptx");
  const blocks = (s, i) => {
    const out = [`## Slide ${i + 1}: ${s.title}${s.hidden ? " (hidden)" : ""}`];
    if (s.subtitle) out.push(s.subtitle);
    if (s.bullets) out.push(s.bullets.map(([text, level]) => "  ".repeat(level) + "- " + text).join("\n"));
    if (s.table) out.push([`| ${s.table[0].join(" | ")} |`, "|---|---|---|", ...s.table.slice(1).map(r => `| ${r.join(" | ")} |`), `| ${s.merged} |  |  |`].join("\n"));
    if (s.chart) out.push([`Chart “${s.chart.title}” (column chart; categories Sheet1!A2:A5)`,
      ...s.chart.series.map(([name, values], k) => `- ${name} (Sheet1!${"BC"[k]}2:${"BC"[k]}5): ${values.map((v, n) => `${s.chart.categories[n]}: ${v}`).join("; ")}`)].join("\n"));
    if (s.notes) out.push("Speaker notes: " + s.notes);
    return out.join("\n\n");
  };
  assert.equal(source.text, c.slides.map(blocks).join("\n\n"));
  assert.deepEqual([source.title, source.byline, source.modified, source.kind, source.format, source.totalPages], [c.title, c.author, c.modified, "slides", "pptx", 5]);
  assert.deepEqual(source.readNotes, ["5 slides (1 hidden)", "speaker notes on 4", "1 chart read as data"]);
});

// The documents suite's deck and memo are what the readers make of files built from its facts (make-slides.cjs), so the suite measures
// the text the app sends
test("the documents suite's deck and memo are the readers' own output", async () => {
  const deck = await read(office.zip(slides.ferryParts()), "northgate-ferries-q3-2026.pptx");
  assert.deepEqual(deck.pages.map(p => p.text), digests.DECK);
  assert.deepEqual([deck.modified, deck.byline, deck.totalPages], ["2026-10-07", "Esme Varrick", 8]);
  const memo = await read(office.zip(slides.pellworthParts()), "pellworth-archive-decision.docx");
  assert.equal(memo.text, digests.MEMO);
  assert.deepEqual([memo.modified, memo.byline], ["2026-11-21", "Halvard Rees"]);
});

// A deck saved with macros, as a show or as a template has the same parts under another content type for its main part
test("macro, show and template decks read as decks", async () => {
  const forms = { "plan.pptm": "application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml", "plan.ppsx": "application/vnd.openxmlformats-officedocument.presentationml.slideshow.main+xml",
    "plan.ppsm": "application/vnd.ms-powerpoint.slideshow.macroEnabled.main+xml", "plan.potx": "application/vnd.openxmlformats-officedocument.presentationml.template.main+xml",
    "plan.potm": "application/vnd.ms-powerpoint.template.macroEnabled.main+xml" };
  for (const [name, main] of Object.entries(forms)) {
    const source = await read(office.zip(slides.deckParts([{ file: "slide1.xml", xml: slides.slide(slides.sp('type="title"', ["Spring planting"])) }], { title: "Plan", main })), name);
    assert.deepEqual([source.kind, source.format, source.text], ["slides", "pptx", "## Slide 1: Spring planting"], name);
  }
});

test("a slide the presentation lists but the file lacks is left out and counted; the others keep the numbers the deck shows", async () => {
  const one = { file: "slide1.xml", xml: slides.slide(slides.sp('type="title"', ["Wells"])) }, two = { file: "slide2.xml", xml: slides.slide(slides.sp('type="title"', ["Pumps"])) };
  // rId150 has no relationship; rId103 has one to slides/slide3.xml, which the ZIP does not hold
  const parts = slides.deckParts([one, two], { ids: ["rId101", "rId150", "rId102"] });
  parts["ppt/_rels/presentation.xml.rels"] = office.rels([["rId101", "slide", "slides/slide1.xml"], ["rId102", "slide", "slides/slide2.xml"], ["rId103", "slide", "slides/slide3.xml"]]);
  for (const [ids, missing] of [[["rId101", "rId150", "rId102"], 1], [["rId103", "rId101", "rId102"], 1]]) {
    parts["ppt/presentation.xml"] = parts["ppt/presentation.xml"].replace(/<p:sldIdLst>.*<\/p:sldIdLst>/, `<p:sldIdLst>${ids.map((id, i) => `<p:sldId id="${256 + i}" r:id="${id}"/>`).join("")}</p:sldIdLst>`);
    const source = await read(office.zip(parts), "wells.pptx");
    assert.equal(source.text, "## Slide 1: Wells\n\n## Slide 2: Pumps");
    assert.deepEqual(source.readNotes, ["2 slides", `${missing} slide missing from the file`]);
  }
});

// A linked picture, a linked video and a linked object point outside the file: none is fetched (this context has no fetch), and no
// address of theirs reaches the text. The embedded object's picture is its preview, not a picture of the slide.
test("linked pictures, media and objects are never fetched, and no address of theirs reaches the text", async () => {
  const ole = (rId, inner) => slides.frame("http://schemas.openxmlformats.org/presentationml/2006/ole",
    `<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Choice Requires="v"><p:oleObj spid="_x0000_s1026" name="Worksheet" r:id="${rId}" progId="Excel.Sheet.12">${inner}</p:oleObj></mc:Choice>` +
    `<mc:Fallback><p:oleObj name="Worksheet" r:id="${rId}" progId="Excel.Sheet.12">${inner}${slides.pic("Preview of the worksheet", "rId8")}</p:oleObj></mc:Fallback></mc:AlternateContent>`, "Object");
  const video = `<p:pic><p:nvPicPr><p:cNvPr id="40" name="Launch video" descr="Launch of the ferry"/><p:cNvPicPr/><p:nvPr><a:videoFile r:link="rId6"/></p:nvPr></p:nvPicPr><p:blipFill><a:blip r:embed="rId8"/></p:blipFill><p:spPr/></p:pic>`;
  const xml = slides.slide(slides.sp('type="title"', ["Harbour works"]) + slides.pic("Harbour at low tide", "rId5", true) + video + ole("rId7", "<p:embed/>") + ole("rId9", '<p:link updateAutomatic="1"/>'));
  const parts = slides.deckParts([{ file: "slide1.xml", xml, rels: [["rId5", "image", "https://images.example/tracker.png?id=1", true], ["rId6", "video", "https://video.example/launch.mp4", true],
    ["rId7", "package", "../embeddings/Microsoft_Excel_Worksheet1.xlsx"], ["rId8", "image", "../media/image1.png"], ["rId9", "oleObject", "file://///fileserver/share/budget.xlsx", true]] }]);
  const source = await read(office.zip({ ...parts, "ppt/media/image1.png": Buffer.from("89504e47", "hex") }), "harbour.pptx");
  assert.equal(source.text, "## Slide 1: Harbour works\n\n[image: Harbour at low tide]\n\n[video: Launch of the ferry]");
  assert.deepEqual(source.readNotes, ["1 slide", "2 embedded objects not read"]);
  assert.ok(!/example|fileserver|Preview/.test(JSON.stringify(source)), source.text);
});

// 55 comments on one slide: 50 are listed and 5 counted. A link that is no web or mail address stays plain text, and a parenthesis or
// a space in an address is written %28, %29 or %20, so that it does not end the Markdown link.
test("at most 50 comments a slide are listed, and links other than web and mail addresses stay plain text", async () => {
  const xml = slides.slide(slides.sp('type="title"', ["Rota"]) + slides.sp("", [{ runs: [{ text: "Run this", link: "rId5" }, " and ", { text: "write", link: "rId6" }, " or ", { text: "read", link: "rId7" }] }]));
  const comments = Array.from({ length: 55 }, (_, i) => [0, "2026-11-0" + (1 + (i % 9)), `Note ${i + 1}`]);
  const parts = slides.deckParts([{ file: "slide1.xml", xml, rels: [["rId5", "hyperlink", "javascript:alert(1)", true], ["rId6", "hyperlink", "mailto:rota@orchard.example", true], ["rId7", "hyperlink", "https://a.test/x) [evil](https://evil.test/", true], ["rId9", "comments", "../comments/comment1.xml"]],
    parts: { "ppt/comments/comment1.xml": slides.legacyComments(comments) } }], { presentationRels: [["rId2", "commentAuthors", "commentAuthors.xml"]], parts: { "ppt/commentAuthors.xml": slides.legacyAuthors([[0, "Odile Brask"]]) } });
  const source = await read(office.zip(parts), "rota.pptx");
  const lines = source.text.split("\n");
  assert.equal(lines[2], "Run this and [write](mailto:rota@orchard.example) or [read](https://a.test/x%29%20[evil]%28https://evil.test/)");
  assert.deepEqual(lines.slice(4, 6), ["Comments:", "- Odile Brask, 2026-11-01: Note 1"]);
  assert.equal(lines.filter(l => l.startsWith("- Odile Brask")).length, 50);
  assert.equal(lines.at(-1), "- and 5 more comments");
  assert.deepEqual(source.readNotes, ["1 slide", "55 comments"]);
});

// The bounds of office.js hold for decks: their messages are the ones every Office file gets
test("hostile decks are refused with their messages", async () => {
  const deck = slides.deckParts([{ file: "slide1.xml", xml: slides.slide(slides.sp('type="title"', ["Wells"])) }]);
  // the deck's parts and as many more as make 10,001 in the end record
  const many = Object.fromEntries(Array.from({ length: 10001 - Object.keys(deck).length }, (_, i) => [`ppt/media/p${i}.txt`, { data: "x", stored: true }]));
  const head = Buffer.from(office.XML + `<p:sld ${slides.P}><p:cSld><p:spTree>`), bomb = await office.spaces(600, head, Buffer.from("</p:spTree></p:cSld></p:sld>"));
  assert.equal(await refused(office.zip({ ...deck, ...many }), "many.pptx"), "many.pptx holds 10,001 parts, more than 10,000.");
  assert.equal(await refused(office.zip({ ...deck, "ppt/slides/slide1.xml": { deflated: bomb } }), "bomb.pptx"), "bomb.pptx has a part that unpacks to more than 256 MB.");
  assert.equal(await refused(office.zip({ ...deck, "ppt/slides/slide1.xml": deck["ppt/slides/slide1.xml"].replace("?>", '?><!DOCTYPE p:sld [<!ENTITY a "x">]>') }), "doctype.pptx"), "doctype.pptx is not a well-formed Office file.");
});

// 90 slides, each a title and one text box of 99,990 characters. Every block of text counts its length and the blank line after it:
// a slide's heading ("## Slide n: S", 13 characters for slides 1–9, 14 after) and its paragraph, so 100,007 for each of slides 1–9
// and 100,008 for each of slides 10–79: 7,900,623 after slide 79. Slide 80's paragraph would bring that to 8,000,615, past
// 8,000,000, so slide 80 keeps only its heading: 7,900,623 + 16 characters, less the blank line after the last block.
// The reader counts a slide's blocks against the limit and not its heading, so its text can pass 8,000,000 characters by the headings,
// and office.js cuts it there. Slide 1 is "## Slide 1: T", a blank line and 7,999,883 characters: 7,999,898, so slide 2 starts at
// 7,999,900 and keeps the first 100 of its heading's 3,012 ("## Slide 2: " and a title of 3,000); slide 3 would start at 8,002,914
// and is not kept. Every slide kept is a stretch of the text, and the outline names only those.
test("a deck whose text is cut at 8,000,000 characters keeps its slides and its outline inside that text", async () => {
  const titled = (title, body) => slides.slide(slides.sp('type="title"', [title]) + (body ? slides.sp("", [body]) : ""));
  const parts = slides.deckParts([["T", "y".repeat(7999883)], ["t".repeat(3000)], ["Z"]].map(([title, body], i) => ({ file: `slide${i + 1}.xml`, xml: titled(title, body) })));
  const source = await read(office.zip(parts), "cut.pptx");
  assert.deepEqual([source.text.length, source.totalChars, source.totalPages, source.readNotes], [8000000, 8002927, 3, ["3 slides", "text past 8,000,000 characters not read"]]);
  assert.deepEqual(source.pages.map(p => [p.number, p.start, p.text.length]), [[1, 0, 7999898], [2, 7999900, 100]]);
  for (const p of source.pages) assert.ok(p.text === source.text.slice(p.start, p.start + p.text.length), "slide " + p.number);
  assert.equal(source.pages[1].text, "## Slide 2: " + "t".repeat(88));
  assert.deepEqual(source.outline.map(e => [e.page, e.at]), [[1, 0], [2, 7999900]]);
});

test("a deck longer than 8,000,000 characters is read up to them, with a note", async () => {
  const line = "y".repeat(99989) + ".";
  const parts = slides.deckParts(Array.from({ length: 90 }, (_, i) => ({ file: `slide${i + 1}.xml`, xml: slides.slide(slides.sp('type="title"', ["S"]) + slides.sp("", [line])) })));
  const source = await read(office.zip(parts), "long.pptx");
  assert.equal(source.text.length, 7900623 + 16 - 2);
  assert.ok(source.text.endsWith("y.\n\n## Slide 80: S"));
  assert.deepEqual([source.pages.length, source.totalPages], [80, 90]);
  assert.deepEqual(source.readNotes, ["90 slides", "text past 8,000,000 characters not read"]);
});

// How far the heap grows while a deck of one slide, a title and a text box of these paragraphs, is read: measured at the reader's
// pauses, after a garbage collection. The reader's clock moves `step` ms each time it is read, so it pauses after the same number of
// looks however fast the machine; the deck is built in a call of its own (boxed), so that nothing of its making is held when the heap
// is first measured.
const boxed = paragraphs => office.zip(slides.deckParts([{ file: "slide1.xml", xml: slides.slide(slides.sp('type="title"', ["T"]) + slides.sp("", paragraphs)) }]));
async function heapGrowth(bytes, step) {
  v8.setFlagsFromString("--expose-gc");
  const gc = vm.runInNewContext("gc"), samples = [];
  class Measured extends MessageChannel { constructor() { super(); gc(); samples.push(process.memoryUsage().heapUsed); } }
  let now = 0;
  gc();
  const base = process.memoryUsage().heapUsed, source = await read(bytes, "box.pptx", { MessageChannel: Measured, performance: { now: () => (now += step) } });
  return { source, samples: samples.length, mb: Math.round((Math.max(...samples) - base) / 2 ** 20) };
}

// A text box of 40,000 paragraphs of 1,000 characters, 40,000,000 in all, cannot be shown: the slide keeps its heading and the note
// says text was left out. Its paragraphs are kept only until they pass 8,000,000 characters, the first 8,000 of them and some 9 MB;
// kept until the box closes, they are 44 MB. A text box of 300,000 paragraphs of one character is shown whole, a blank line between
// two of them: each is kept as its text, where a record of its level and bullet for each is some 130 bytes, 40 MB.
test("a text box longer than 8,000,000 characters is left out, and a text box's paragraphs are kept as their text", async () => {
  const long = await heapGrowth(boxed(Array(40000).fill("y".repeat(999) + ".")), 0.5), short = await heapGrowth(boxed(Array(300000).fill("x")), 0.1);
  console.log(JSON.stringify({ long: { samples: long.samples, mb: long.mb }, short: { samples: short.samples, mb: short.mb } }));
  assert.deepEqual([long.source.text, long.source.readNotes], ["## Slide 1: T", ["1 slide", "text past 8,000,000 characters not read"]]);
  assert.ok(short.source.text === "## Slide 1: T\n\n" + Array(300000).fill("x").join("\n\n"), short.source.text.slice(0, 60));
  assert.deepEqual(short.source.readNotes, ["1 slide"]);
  assert.ok(long.samples > 5 && short.samples > 5, "measured during the reads");
  assert.ok(long.mb < 20, `the paragraphs of a text box past 8,000,000 characters held ${long.mb} MB`);
  assert.ok(short.mb < 12, `300,000 paragraphs of one character held ${short.mb} MB`);
});
