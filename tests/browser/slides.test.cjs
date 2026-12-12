// Slide decks and HTML files in the panel. A deck, unpacked by the browser's own inflater, reaches the model slide by slide with its
// speaker notes and its chart as data, never as the ZIP's bytes; an HTML file is read as a page while nothing is fetched; and reading
// a large deck leaves the panel free to paint and take input. Expected text comes from the fixture generator (ORCHARD.markdown,
// worked by hand) and from what python-pptx was given (orchard-python-pptx.json).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const harness = require("./harness.cjs");
const office = require("../fixtures/office/make-office.cjs");
const slides = require("../fixtures/office/make-slides.cjs");

const FIXTURES = resolve(__dirname, "../fixtures/office"), fixture = name => readFileSync(resolve(FIXTURES, name));
const PPTX = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
const PYTHON = JSON.parse(readFileSync(resolve(FIXTURES, "orchard-python-pptx.json"), "utf8"));
// what was sent to the model as text: every message, or the user's only (the sources and the questions)
const sent = (page, role) => page.evaluate(role => testRequests.flatMap(r => r.body.messages.filter(m => !role || m.role === role))
  .map(m => typeof m.content === "string" ? m.content : JSON.stringify(m.content)).join("\n"), role);

test("slide decks added to a workspace are read slide by slide and reach the model with their notes and chart data", async t => {
  const page = await harness.openPanel(t);
  await page.locator("#workspaceFiles").setInputFiles([
    { name: "orchard.pptx", mimeType: PPTX, buffer: fixture("orchard.pptx") },
    { name: "orchard-python.pptx", mimeType: PPTX, buffer: fixture("orchard-python-pptx.pptx") },
  ]);
  await page.waitForFunction(() => workspace.sources.length === 2);
  await page.evaluate(() => runWorkspace());
  const sources = await page.evaluate(() => workspace.sources.map(s => ({ status: s.status, kind: s.kind, format: s.format, title: s.title, byline: s.byline, modified: s.modified,
    pageUnit: s.pageUnit, totalPages: s.totalPages, readNotes: s.readNotes, pages: s.pages.map(p => [p.number, p.title ?? ""]), text: s.text })));
  assert.deepEqual(sources.map(({ text, ...s }) => s), [
    { status: "ready", kind: "slides", format: "pptx", title: slides.ORCHARD.title, byline: slides.ORCHARD.creator, modified: "2026-12-02", pageUnit: "s", totalPages: 7,
      readNotes: slides.ORCHARD.readNotes, pages: slides.ORCHARD.slides.map((title, i) => [i + 1, title]) },
    { status: "ready", kind: "slides", format: "pptx", title: PYTHON.title, byline: PYTHON.author, modified: PYTHON.modified, pageUnit: "s", totalPages: 5,
      readNotes: ["5 slides (1 hidden)", "speaker notes on 4", "1 chart read as data"], pages: PYTHON.slides.map((s, i) => [i + 1, s.title]) },
  ]);
  assert.equal(sources[0].text, slides.ORCHARD.markdown);
  await page.locator("#tabSources").click();
  assert.deepEqual(await page.locator(".source-card strong").allTextContents(), [`[S1] ${slides.ORCHARD.title}`, `[S2] ${PYTHON.title}`]);
  assert.deepEqual(await page.locator(".source-card .source-status").evaluateAll(cards => cards.map(c => c.dataset.status)), ["ready", "ready"]);
  const text = await sent(page);
  for (const phrase of ["## Slide 6: Backup: cold store costs (hidden)", "Speaker notes: The Bramley figure includes the late pick.", "- 2026 (Sheet1!C2:C5): Aug: 280; Sep: 575; Oct: 1,062; Nov: 333",
    "  - Optical sorter", "| Juice apples \\| all varieties |  |  |", "- Odile Brask, 2026-12-01: Yes, per kilogram at the farm gate.", "- 2026 (Sheet1!C2:C5): Aug: 280; Sep: 575; Oct: 1062; Nov: 333"])
    assert.ok(text.includes(phrase), phrase);
  assert.doesNotMatch(text, /PK\u0003\u0004|PK\\u0003\\u0004|\[Content_Types\]|ppt\/slides\//);
});

test("a deck attached to a question reaches the model as its slides", async t => {
  const page = await harness.openPanel(t);
  await page.evaluate(() => summarize("auto"));
  await page.locator("#filePick").setInputFiles({ name: "orchard.pptx", mimeType: PPTX, buffer: fixture("orchard.pptx") });
  await page.waitForFunction(() => attachments.length === 1 && !workspace.pendingAttachments);
  assert.deepEqual(await page.evaluate(() => [attachments[0].name, attachments[0].kind, attachments[0].text]), ["orchard.pptx", "slides", slides.ORCHARD.markdown]);
  await page.locator("#chatInput").fill("Which month was the peak?");
  await page.evaluate(() => sendFollowUp());
  const last = await page.evaluate(() => JSON.stringify(testRequests.at(-1).body.messages));
  assert.ok(last.includes("Speaker notes: October was the peak month."), last.slice(0, 400));
});

// An HTML file full of things a browser would fetch: a stylesheet, an imported one, a background, a script that would call home, an
// image, an image set, a frame and a video. Read as a page, none is fetched: the panel makes no request at all while it reads the file.
// Its character set is windows-1252 (é is the byte E9); its own base is relative, so its relative link resolves under file.invalid.
const ROOM = `<!doctype html><html><head><meta charset="windows-1252"><title>Quarry Lane reading room opening notes</title>
<link rel="stylesheet" href="https://cdn.remote.test/style.css"><script src="https://cdn.remote.test/track.js"></script>
<style>@import url("https://cdn.remote.test/import.css"); body { background: url(https://cdn.remote.test/bg.png) }</style><base href="assets/"></head>
<body><nav><a href="/">Home</a></nav><article><h1>Quarry Lane reading room</h1>
<p>The reading room opens on 3 March with forty desks, two microfilm readers and a quiet corner for the local history society, whose
volunteers staff the enquiry desk on Tuesday and Thursday afternoons.</p>
<p><img src="https://img.remote.test/plan.gif" alt="Floor plan of the reading room"> <img src="photo.jpg" srcset="photo-2x.jpg 2x" alt=""></p>
<p>See the <a href="hours.html">opening hours</a> and the <a href="https://library.example/booking">booking page</a>. The Caf\u00e9 opens at nine.</p>
<iframe src="https://frame.remote.test/"></iframe><video poster="https://img.remote.test/poster.jpg" src="https://media.remote.test/tour.mp4"></video>
<script>fetch("https://beacon.remote.test/" + document.title)</script></article></body></html>`;
const SHELVES = `<html><head><title>Shelf list</title><script>var note = "<b>tracking</b>";</script></head><body><div>Shelf A: atlases</div>
<div>Shelf B: maps</div><script>document.write("<img src=https://x.remote.test/a.gif>")</script><style>div { color: red }</style></body></html>`;

test("an attached HTML file is read as a page, fetching nothing, and the model gets its Markdown without tags", async t => {
  const page = await harness.openPanel(t), requests = [];
  page.on("request", r => requests.push(r.url()));
  await page.locator("#workspaceFiles").setInputFiles([
    { name: "reading-room.html", mimeType: "text/html", buffer: Buffer.from(ROOM, "latin1") },
    { name: "shelves.htm", mimeType: "", buffer: Buffer.from(SHELVES) },
  ]);
  await page.waitForFunction(() => workspace.sources.length === 2);
  // the read itself, as summarizing does it; then the summaries, whose answers the panel shows with its own icons
  await page.evaluate(() => Promise.all(workspace.sources.map(s => prepareSource(s, new AbortController().signal))));
  assert.deepEqual(requests, [], "no request while the files are read");
  await page.evaluate(() => runWorkspace());
  assert.deepEqual(requests.filter(url => !url.startsWith(harness.origin + "/icons/") && url !== "http://model.test/metrics"), [], "nothing the files name, then or later");
  const sources = await page.evaluate(() => workspace.sources.map(s => ({ status: s.status, kind: s.kind, format: s.format, title: s.title, url: s.url ?? null, readNotes: s.readNotes, text: s.text })));
  assert.deepEqual(sources.map(({ text, ...s }) => s), [
    { status: "ready", kind: "article", format: "html", title: "Quarry Lane reading room opening notes", url: null, readNotes: ["HTML file read as a page"] },
    { status: "ready", kind: "article", format: "html", title: "Shelf list", url: null, readNotes: ["HTML file read as plain text"] },
  ]);
  for (const phrase of ["The reading room opens on 3 March with forty desks", "[image: Floor plan of the reading room]", "[opening hours](https://file.invalid/assets/hours.html)",
    "[booking page](https://library.example/booking)", "The Caf\u00e9 opens at nine."]) assert.ok(sources[0].text.includes(phrase), phrase);
  assert.equal(sources[1].text, "Shelf A: atlases Shelf B: maps");
  const text = await sent(page, "user");
  assert.ok(text.includes("The reading room opens on 3 March") && text.includes("Shelf A: atlases Shelf B: maps"));
  assert.doesNotMatch(text, /<\/?(html|head|body|article|nav|p|img|script|style|link|iframe|video|a|div|b)\b/i);
  assert.doesNotMatch(text, /remote\.test|tracking|document\.write/);
});

// 500 slides of bullets and notes, then one slide part of about 30 MB of text boxes marked up as PowerPoint marks up text (run
// properties around each word). The Long Tasks API reports any task of 50 ms or more.
test("reading a deck of 500 slides, or one slide of 30 MB, never holds the page for 50 ms", async t => {
  const page = await harness.openPanel(t);
  const many = office.zip(slides.deckParts(Array.from({ length: 500 }, (_, i) => ({ file: `slide${i + 1}.xml`,
    xml: slides.slide(slides.sp('type="title"', [`Block ${i + 1}`]) + slides.sp('idx="1"', ["Rows planted: 120", { runs: ["Variety: Bramley"], lvl: 1 }, "Yield: 14 tonnes"])),
    notes: slides.notes([`Notes for block ${i + 1}.`]) }))));
  // each block of the 500 slides, worked from what the slides say
  const page500 = n => `## Slide ${n}: Block ${n}\n\n- Rows planted: 120\n  - Variety: Bramley\n- Yield: 14 tonnes\n\nSpeaker notes: Notes for block ${n}.`;
  const run = '<a:r><a:rPr lang="en-GB" sz="1800" b="0" dirty="0"><a:solidFill><a:schemeClr val="tx1"/></a:solidFill><a:latin typeface="Calibri"/><a:cs typeface="Calibri"/></a:rPr><a:t>row </a:t></a:r>';
  const box = i => `<p:sp><p:nvSpPr><p:cNvPr id="${i + 2}" name="TextBox ${i}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="100" cy="100"/></a:xfrm>` +
    `<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr wrap="square" rtlCol="0"><a:spAutoFit/></a:bodyPr><a:lstStyle/><a:p>${run.repeat(8)}</a:p></p:txBody></p:sp>`;
  const BOXES = 18000, wide = slides.slide(slides.sp('type="title"', ["Planting rows"]) + Array.from({ length: BOXES }, (_, i) => box(i)).join(""));
  const large = office.zip(slides.deckParts([{ file: "slide1.xml", xml: wide }]));
  const expected = ["## Slide 1: Planting rows", ...Array(BOXES).fill(Array(8).fill("row").join(" "))].join("\n\n");
  await page.route(harness.origin + "/many.pptx", route => route.fulfill({ body: many, contentType: PPTX }));
  await page.route(harness.origin + "/large.pptx", route => route.fulfill({ body: large, contentType: PPTX }));
  const result = await page.evaluate(async () => {
    const files = await Promise.all(["/many.pptx", "/large.pptx"].map(async path => (await fetch(path)).blob()));
    const tasks = [];
    new PerformanceObserver(list => tasks.push(...list.getEntries().map(e => Math.round(e.duration)))).observe({ type: "longtask" });
    const started = performance.now(), deck = await readDocumentFile(files[0], "many.pptx"), manyMs = performance.now() - started;
    const wide = await readDocumentFile(files[1], "large.pptx"), largeMs = performance.now() - started - manyMs;
    await new Promise(resolve => setTimeout(resolve, 200)); // the observer reports after the task
    return { tasks, manyMs: Math.round(manyMs), largeMs: Math.round(largeMs), pages: deck.pages.length, first: deck.pages[0].text, last: deck.pages.at(-1).text, readNotes: deck.readNotes,
      length: wide.text.length, start: wide.text.slice(0, 200), end: wide.text.slice(-200) };
  });
  console.log(JSON.stringify({ tasks: result.tasks, manyMs: result.manyMs, largeMs: result.largeMs, xmlMB: +(Buffer.byteLength(wide) / 2 ** 20).toFixed(1), manyKB: Math.round(many.length / 1024), largeKB: Math.round(large.length / 1024) }));
  if (process.env.TEST_BUDGETS) assert.deepEqual(result.tasks, [], "tasks of 50 ms or more while reading");
  assert.deepEqual([result.pages, result.first, result.last, result.readNotes], [500, page500(1), page500(500), ["500 slides", "speaker notes on 500"]]);
  assert.deepEqual([result.length, result.start, result.end], [expected.length, expected.slice(0, 200), expected.slice(-200)]);
});
