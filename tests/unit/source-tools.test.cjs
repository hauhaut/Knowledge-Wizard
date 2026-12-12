// read_source: the model reads the part of a source that was cut to fit the request. Every expected value is worked out here from the
// test's own sources: where their pages, slides, sheets, headings and sentences start, what the request supplied of them (the character
// limit set here), and the texts the tool is designed to write, typed out in full. Nothing expected is read from the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const until = async pred => { for (let i = 0; !pred(); i++) { if (i > 4000) throw new Error("timeout"); await tick(); } };
const sse = chunks => new Response(chunks.map(c => "data: " + JSON.stringify(c) + "\n\n").join("") + "data: [DONE]\n\n");
const say = text => sse([{ choices: [{ delta: { content: text }, finish_reason: "stop" }] }]);
const call = (name, args) => sse([{ choices: [{ delta: { tool_calls: [{ index: 0, id: `call_${JSON.stringify(args).length}`, type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] }]);
const read = args => call("read_source", args);
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const toolText = body => body.messages.filter(m => m.role === "tool").map(m => m.content);
const plain = value => JSON.parse(JSON.stringify(value));

// pages laid out as pdfParse lays out a PDF's: each one's text, a blank line between, start where it begins in text
function paged(texts) {
  let at = 0;
  return { text: texts.join("\n\n"), pages: texts.map((text, i) => { const page = { number: i + 1, start: at, text }; at += text.length + 2; return page; }) };
}

// The harbour report: 12 pages of exactly 500 characters, page n starting at (n - 1) x 502, 6,022 characters in all. With a character
// limit of 2,300 the request carries pages 1-4 whole (page 4 ends at 2,006) and 292 characters of page 5 (which starts at 2,008).
// The Kelder tide gauge is named on page 2 (sent) and pages 9 and 11 (cut). Its outline is a PDF's, as pdfParse records it.
const FACTS = { 2: "The Kelder tide gauge was installed in 1911.", 9: "The tide gauge at Kelder read 4.62 metres on 3 March.", 11: "Kelder tide records show the highest reading in 1953." };
const P = Array.from({ length: 12 }, (_, i) => FACTS[i + 1] ? FACTS[i + 1] + " " + exactly(500 - FACTS[i + 1].length - 1, `Harbour page ${i + 1}.`) : exactly(500, `Harbour page ${i + 1}.`));
const start = n => (n - 1) * 502;
const OUTLINE = [["Introduction", 1, 1], ["Dredging", 2, 2], ["Methods", 1, 4], ["Results", 1, 7], ["Tides", 2, 9], ["Appendix", 1, 12]].map(([title, level, page]) => ({ title, level, page, at: start(page) }));
const harbour = (fields = {}) => ({ id: "harbour", ref: "S1", title: "Harbour report", url: "https://example.test/harbour.pdf", kind: "pdf", status: "loaded", ...paged(P), pagesRead: 12, totalPages: 12, totalChars: 6022, outline: OUTLINE, ...fields });
const LINE = "Outline: 1 Introduction (p1) · 2 Dredging (p2) · 3 Methods (p4) · 4 Results (p7) · 5 Tides (p9) · 6 Appendix (p12); supplied above: pages 1–5 of 12; page 5 in part.";
const head = label => `[S1] Harbour report, ${label} (cut from the request above)\n`;

// reads: the setting that lets a model read more of a cut source, which a person switches on
async function setup({ stored = {}, maxChars = 2300, sources = [harbour()], multi = false, reads = true } = {}) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off", ...(reads && { sourceReads: true }), ...stored } });
  await h.run("init()");
  await h.run(`saveCfg({ maxChars: ${maxChars}, workspaceChars: ${maxChars} })`);
  h.ctx.srcs = sources;
  h.run(`workspace = { id: "ws", sources: srcs, nextRef: srcs.length, multi: ${multi} }; conversationSource = srcs[0]; conversationTurns = []; chatMessages = []; copyLog = []`);
  return h;
}
// Asks `question`; each request it makes gets the next of `answers`. Returns the bodies of its requests.
async function ask(h, question, answers) {
  const before = h.calls.length;
  h.node("chatInput").value = question;
  const asked = h.run("sendFollowUp()");
  for (const [i, answer] of answers.entries()) {
    await until(() => h.calls.length > before + i || !h.run("aborter"));
    if (h.calls.length > before + i) h.calls[before + i].resolve(answer);
  }
  await asked;
  return h.calls.slice(before).map(c => c.body);
}
// One read_source call and its result
const readOnce = async (h, args) => toolText((await ask(h, "What does it say?", [read(args), say("Done [S1].")]))[1])[0];

test("offered for a source cut to fit in Ask and Library modes, whatever the library setting; never in Research mode, to a model without tools, or when nothing was cut", async () => {
  for (const libraryTools of ["all", "local", "off"]) {
    const h = await setup({ stored: { libraryTools } });
    const [first] = await ask(h, "What did the tide gauge read?", [say("It read 4.62 metres [S1 p9].")]);
    assert.deepEqual(first.tools.map(t => t.function.name), ["read_source"], libraryTools);
    // the outline line comes after the source's text and its truncation note, not in its header
    assert.ok(first.messages[1].content.startsWith("[S1] Harbour report\nType: pdf\nURL: https://example.test/harbour.pdf\n[S1 p1]\n" + P[0]));
    assert.ok(first.messages[1].content.endsWith(`[S1 p5]\n${P[4].slice(0, 292)}\n[Source truncated: using 2,300 of 6,022 extracted characters]\n${LINE}`), first.messages[1].content.slice(-400));
  }
  const library = await setup();
  library.run('$("askMode").dataset.mode = "library"; questionSources.length = 0'); // no library to send passages from
  assert.deepEqual((await ask(library, "What did the tide gauge read?", [say("4.62 metres [S1 p9].")]))[0].tools.map(t => t.function.name), ["read_source"]);
  // With the setting off, as it is until a person switches it on: no tools
  const unset = await setup({ reads: false });
  assert.equal(unset.run("cfg.sourceReads"), false);
  assert.equal("tools" in (await ask(unset, "What did the tide gauge read?", [say("Not in the text supplied.")]))[0], false);
  // Research mode: no tools, no outline line, and the source cut as for any request without the tool
  const research = await setup();
  research.run('$("askMode").dataset.mode = "research"; questionSources.length = 0');
  const [plainRequest] = await ask(research, "What did the tide gauge read?", [say("Not in the text supplied.")]);
  assert.equal("tools" in plainRequest, false);
  assert.ok(plainRequest.messages[1].content.endsWith(`[S1 p5]\n${P[4].slice(0, 292)}\n[Source truncated: using 2,300 of 6,022 extracted characters]`));
  // a model known not to take tools
  const refusing = await setup();
  refusing.run("libtoolsLearn(cfg.selection, false)");
  const [without] = await ask(refusing, "What did the tide gauge read?", [say("Not in the text supplied.")]);
  assert.equal("tools" in without, false);
  assert.deepEqual(without.messages, plainRequest.messages);
  // nothing cut: the request is the one a model without tools gets, byte for byte
  const fits = await setup({ maxChars: 100000 }), fitsOff = await setup({ maxChars: 100000 });
  fitsOff.run("libtoolsLearn(cfg.selection, false)");
  const [a] = await ask(fits, "What did the tide gauge read?", [say("4.62 metres [S1 p9].")]), [b] = await ask(fitsOff, "What did the tide gauge read?", [say("4.62 metres [S1 p9].")]);
  assert.equal("tools" in a, false);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

test("the request's text up to the end of a source that fits is the same with the tool offered; the outline line follows the cut source's text", async () => {
  const note = { id: "note", ref: "S1", title: "Kiln note", url: "", kind: "file", status: "loaded", text: "The kiln fires to cone 6." };
  const make = () => [note, harbour({ ref: "S2", id: "h2" })];
  const on = await setup({ sources: make(), multi: true, maxChars: 2325 }), off = await setup({ sources: make(), multi: true, maxChars: 2325 });
  off.run("libtoolsLearn(cfg.selection, false)");
  const [withTool] = await ask(on, "Tide?", [say("4.62 metres [S2 p9].")]), [withoutTool] = await ask(off, "Tide?", [say("4.62 metres [S2 p9].")]);
  const first = "[S1] Kiln note\nType: file\nURL: local file\nThe kiln fires to cone 6.";
  assert.ok(withTool.messages[1].content.startsWith(first) && withoutTool.messages[1].content.startsWith(first));
  assert.equal(withTool.messages[0].content, withoutTool.messages[0].content, "the system message");
  // the two sources share 2,325 characters: the note takes its 25, the report the other 2,300, as above. Only the line is added.
  assert.equal(withTool.messages[1].content, withoutTool.messages[1].content + "\n" + LINE);
});

test("the outline line says what the rest holds and what was supplied, in the source's own unit", async () => {
  const h = await setup();
  const line = (source, used, blob) => { h.ctx.src = { ...source }; if (blob) h.run("src.pdfBlob = new Blob(['%PDF-1.4'])"); return h.run(`sourceOutline(src, ${used})`); };
  // a PDF with its own outline, cut by the request
  assert.equal(line(harbour(), 2300), LINE);
  // a PDF its reader stopped after page 5, all of which was sent: the rest is read from its file; without the file nothing more can be
  const five = { ...harbour(), ...paged(P.slice(0, 5)), pagesRead: 5, totalChars: 2508 };
  assert.equal(line(five, 2508, true), "Outline: 1 Introduction (p1) · 2 Dredging (p2) · 3 Methods (p4) · 4 Results (p7) · 5 Tides (p9) · 6 Appendix (p12); supplied above: pages 1–5 of 12.");
  assert.equal(line(five, 2508), "");
  // a document: headings at known offsets, cut inside "Operations"
  const sections = [["Summary", 400], ["Operations", 900], ["Finance", 700], ["Outlook", 500]].map(([title, size]) => [title, `## ${title}\n\n` + exactly(size, title + " text.")]);
  const memo = sections.map(([, text]) => text).join("\n\n"), at = title => memo.indexOf("## " + title);
  const doc = { ref: "S1", title: "Memo", kind: "document", format: "docx", text: memo, totalChars: memo.length, outline: sections.map(([title]) => ({ title, level: 1, at: at(title) })) };
  assert.equal(line(doc, at("Operations") + 300), `Outline: 1 Summary · 2 Operations · 3 Finance · 4 Outlook; supplied above: characters 1–${(at("Operations") + 300).toLocaleString()} of ${memo.length.toLocaleString()}, ending in 2 Operations.`);
  // the same text without an outline from its reader: its Markdown headings stand in
  assert.equal(line({ ...doc, outline: undefined }, at("Operations") + 300), line(doc, at("Operations") + 300));
  // a deck: slide titles from its reader, located by slide
  const titles = ["Welcome", "Passengers", "Fuel", "Fleet", "Fares", "Outlook"], slides = paged(titles.map(title => exactly(300, title + " slide.")));
  const deck = { ref: "S1", title: "Deck", kind: "slides", format: "pptx", pageUnit: "s", ...slides, totalPages: 6, outline: titles.map((title, i) => ({ title, level: 1, page: i + 1, at: slides.pages[i].start })) };
  assert.equal(line(deck, slides.pages[2].start + 100), "Outline: 1 Welcome (s1) · 2 Passengers (s2) · 3 Fuel (s3) · 4 Fleet (s4) · 5 Fares (s5) · 6 Outlook (s6); supplied above: slides 1–3 of 6; slide 3 in part.");
  // a workbook: its sheets, cut inside "Transactions"
  const parts = ["## Sheet “Summary” · A1:B3\n\n" + exactly(300, "Summary row."), "## Sheet “Transactions” · A1:D9000\n\n" + exactly(3000, "Transaction row."), "## Sheet “Rates” · A1:B2\n\n" + exactly(100, "Rate row.")];
  const book = parts.join("\n\n"), from = i => book.indexOf(parts[i]);
  const sheets = [["Summary", false, 3, 3], ["Transactions", false, 9000, 40], ["Rates", true, 2, 2]].map(([name, hidden, rows, sentRows], i) => ({ name, hidden, rows, sentRows, start: from(i), end: i < 2 ? from(i + 1) : book.length }));
  const workbook = { ref: "S1", title: "Budget", kind: "spreadsheet", format: "xlsx", text: book, sheets, outline: sheets.map(s => ({ title: s.name, level: 1, at: s.start })) };
  assert.equal(line(workbook, from(1) + 500), "Outline: 1 Summary · 2 Transactions · 3 Rates; supplied above: 2 of 3 sheets; “Transactions” in part.");
  // no outline: what was supplied, and how the rest is read, by pages where it has them, else by characters
  assert.equal(line(harbour({ outline: undefined }), 2300), "No outline; supplied above: pages 1–5 of 12; page 5 in part. Read the rest by pages, such as pages 5-12, or by a focus.");
  const transcript = { ref: "S1", title: "Talk", kind: "video", text: exactly(9000, "We talked about tides."), totalChars: 9000 };
  assert.equal(line(transcript, 2000), "No outline; supplied above: characters 1–2,000 of 9,000. Read the rest by characters, such as characters 2001-7000, or by a focus.");
  // nothing cut, or everything held already sent: no line
  assert.equal(line(harbour(), 6022), "");
  assert.equal(line({ ...transcript, totalChars: 12000 }, 9000), "");
});

test("the outline line keeps to 60 entries and 3,000 characters: the shallowest levels that fit, then the next level around the cut", async () => {
  const h = await setup();
  const line = (source, used) => { h.ctx.src = source; return h.run(`sourceOutline(src, ${used})`); };
  const text = exactly(70000, "Body.");
  // three parts with a hundred sections between them, numbered in order: Part A 1, Section k k + 1, Part B 102, Part C 103. The parts are
  // listed, and 57 sections fill the line: from Section 34 (at 100 + 33 x 600 = 19,900, where the 20,000 characters supplied end) on
  const deep = [{ title: "Part A", level: 1, at: 0 }, ...Array.from({ length: 100 }, (_, i) => ({ title: "Section " + (i + 1), level: 2, at: 100 + i * 600 })), { title: "Part B", level: 1, at: 61000 }, { title: "Part C", level: 1, at: 65000 }];
  const sections = Array.from({ length: 57 }, (_, k) => `${35 + k} Section ${34 + k}`).join(" · ");
  assert.equal(line({ ref: "S1", title: "T", kind: "document", text, outline: deep }, 20000), `Outline: 1 Part A · … · ${sections} · … · 102 Part B · 103 Part C; supplied above: characters 1–20,000 of 70,000, ending in 35 Section 34.`);
  // seventy entries of one level, the cut inside the 30th: the 30th to the 70th, then the 19 before them
  const flat = Array.from({ length: 70 }, (_, i) => ({ title: "Entry " + (i + 1), level: 1, at: i * 1000 }));
  const seventy = line({ ref: "S1", title: "T", kind: "document", text, outline: flat }, 29500);
  assert.ok(seventy.startsWith("Outline: … · 11 Entry 11 · 12 Entry 12 · "), seventy.slice(0, 80));
  assert.ok(seventy.endsWith(" · 69 Entry 69 · 70 Entry 70; supplied above: characters 1–29,500 of 70,000, ending in 30 Entry 30."), seventy.slice(-120));
  assert.equal(seventy.split("; supplied above:")[0].match(/\d+ Entry \d+/g).length, 60);
  // long titles: each shown to 80 characters, the list within 3,000
  const long = Array.from({ length: 50 }, (_, i) => ({ title: `Chapter ${i + 1}: ` + "a very long heading about the harbour ".repeat(4), level: 1, at: i * 1000 }));
  const listed = line({ ref: "S1", title: "T", kind: "document", text, outline: long }, 500).split("; supplied above:")[0].slice("Outline: ".length);
  assert.ok(listed.length <= 3000, listed.length);
  const shown = listed.split(" · ").filter(entry => entry !== "…");
  assert.ok(shown.length >= 30 && shown.every(entry => /^\d+ Chapter \d+: .{1,}…$/.test(entry) && entry.length - entry.indexOf(" ") - 1 === 80), shown[0]);
});

test("a part resolves to an outline entry by its number or title, or to a range; text the request holds is left out", async () => {
  const pages = (...ns) => ns.map(n => `[S1 p${n}]\n${P[n - 1]}`).join("\n\n");
  const cases = [
    [{ ref: "S1", part: "5" }, head("“Tides”, pages 9–11") + pages(9, 10, 11)],
    [{ ref: "s1", part: "Tides" }, head("“Tides”, pages 9–11") + pages(9, 10, 11)],
    [{ ref: "[S1]", part: "5 tides" }, head("“Tides”, pages 9–11") + pages(9, 10, 11)],
    [{ ref: "S1", part: "“Appendix”" }, head("“Appendix”, page 12") + pages(12)],
    [{ ref: "S1", part: "result" }, head("“Results”, pages 7–11") + pages(7, 8, 9, 10, 11)],
    [{ ref: "S1", part: "pages 9-10" }, head("pages 9–10") + pages(9, 10)],
    [{ ref: "S1", part: "p12" }, head("page 12") + pages(12)],
    [{ ref: "S1", part: "10–9" }, head("pages 9–10") + pages(9, 10)],
    [{ ref: "S1", part: "pages 11-30" }, head("pages 11–12") + pages(11, 12)],
    // Methods is pages 4-6: page 4 and the first 292 characters of page 5 are in the request
    [{ ref: "S1", part: "Methods" }, head("“Methods”, pages 5–6") + `[S1 p5]\n${P[4].slice(292)}\n\n` + pages(6)],
    // characters 3,001-3,500 are offsets 3,000 to 3,500: the last 10 of page 6 (2,510-3,010) and the first 488 of page 7 (from 3,012)
    [{ ref: "S1", part: "characters 3,001-3,500" }, head("characters 3,001–3,500") + `[S1 p6]\n${P[5].slice(490)}\n\n[S1 p7]\n${P[6].slice(0, 488)}`],
    // no part and no focus: what follows the text supplied, ten pages at most
    [{ ref: "S1" }, head("pages 5–12") + `[S1 p5]\n${P[4].slice(292)}\n\n` + pages(6, 7, 8, 9, 10, 11, 12)],
  ];
  for (const [args, expected] of cases) assert.equal(await readOnce(await setup(), args), expected, JSON.stringify(args));
});

// With a library budget of 2,150 a read may give 2,150 - 300 = 1,850 characters, counting 14 for each page's marker. Pages 5 (its last 208
// characters) to 8 take 208 + 3 x 500 + 4 x 14 = 1,764, which leaves 86: too little for page 9, so the read ends where page 8 does. The
// budget cannot hold another read after it, so the library's note that the tools are gone follows.
test("a read that stops at a page's end says to read on from the next page", async () => {
  const pages = (...ns) => ns.map(n => `[S1 p${n}]\n${P[n - 1]}`).join("\n\n");
  const h = await setup({ stored: { libraryToolChars: 2150 } });
  assert.equal(await readOnce(h, { ref: "S1", part: "pages 5-12" }), head("pages 5–8") + `[S1 p5]\n${P[4].slice(292)}\n\n` + pages(6, 7, 8) + "\n(Read on with pages 9-12.)"
    + "\n\n(No more library calls for this question. Answer now from what you have.)");
});

test("a sheet is named by its name, even one that reads like a number", async () => {
  const parts = ["## Sheet “Sheet 2” · A1:B3\n\n" + exactly(3000, "Second sheet row."), "## Sheet “Data” · A1:B3\n\n" + exactly(3000, "Data row.")];
  const book = parts.join("\n\n"), at = i => book.indexOf(parts[i]);
  const sheets = ["Sheet 2", "Data"].map((name, i) => ({ name, hidden: false, rows: 3, sentRows: 3, start: at(i), end: i ? book.length : at(1) }));
  const workbook = { id: "w", ref: "S1", title: "Book", kind: "spreadsheet", status: "loaded", text: book, sheets, outline: sheets.map(s => ({ title: s.name, level: 1, at: s.start })) };
  const result = await readOnce(await setup({ sources: [workbook], maxChars: 1000 }), { ref: "S1", part: "Sheet 2" });
  assert.equal(result, `[S1] Book, “Sheet 2” (cut from the request above)\n${book.slice(1000, at(1))}`);
});

test("a reference that resolves to nothing gets one sentence that names what exists", async () => {
  const list = "1 Introduction (p1) · 2 Dredging (p2) · 3 Methods (p4) · 4 Results (p7) · 5 Tides (p9) · 6 Appendix (p12)";
  const cases = [
    [{ ref: "S7", part: "Tides" }, "There is no source S7 in this question; the sources cut to fit are S1."],
    [{ ref: "the report" }, "Name the source by its ref; the sources cut to fit are S1."],
    [{ ref: "S1", part: "Glossary" }, `S1 has no part “Glossary”: its outline is ${list}, and its pages run 1–12.`],
    [{ ref: "S1", part: "9" }, `S1 has no part “9”: its outline is ${list}, and its pages run 1–12.`],
    // a part of 100,000 characters is named by its first 79
    [{ ref: "S1", part: "Glossary of terms ".repeat(5556) }, `S1 has no part “${"Glossary of terms ".repeat(5).slice(0, 79)}…”: its outline is ${list}, and its pages run 1–12.`],
    [{ ref: "S1", part: "pages 13-20" }, "S1 has pages 1–12: page 13 is past its end."],
    [{ ref: "S1", part: "pages 1-3" }, "Already supplied above; the text of S1 not yet supplied starts at page 5."],
    [{ ref: "S1", focus: "zeppelin" }, "Nothing in S1 matches “zeppelin”; try other words, or name a part."],
    [{ ref: "S1", focus: "installed" }, "Already supplied above: what S1 says on “installed” is in the request."],
  ];
  for (const [args, expected] of cases) assert.equal(await readOnce(await setup(), args), expected, JSON.stringify(args));
  // two slides of one title: the title names both
  const deck = { id: "d", ref: "S1", title: "Deck", kind: "slides", pageUnit: "s", status: "loaded", ...paged(["Intro", "Results", "More", "Fuel", "Results", "End"].map(t => exactly(400, t + " slide."))), totalPages: 6 };
  deck.outline = ["Intro", "Results", "More", "Fuel", "Results", "End"].map((title, i) => ({ title, level: 1, page: i + 1, at: deck.pages[i].start }));
  assert.equal(await readOnce(await setup({ sources: [deck], maxChars: 500 }), { ref: "S1", part: "Results" }), "“Results” names 2 entries of S1's outline: 2 Results (s2) and 5 Results (s5); name one by its number.");
  // a source with no pages, asked for pages
  const talk = { id: "t", ref: "S1", title: "Talk", kind: "video", status: "loaded", text: exactly(9000, "We talked about tides."), totalChars: 9000 };
  assert.equal(await readOnce(await setup({ sources: [talk], maxChars: 2000 }), { ref: "S1", part: "pages 2-3" }), "S1 has no pages: name an outline entry, characters such as characters 2001-7000, or a focus.");
  // a source of the question that was not cut, and one cut when it was read whose kept text was all sent
  const note = { id: "n", ref: "S1", title: "Note", kind: "file", status: "loaded", text: "Short note." };
  const clipped = { id: "c", ref: "S3", title: "Clipped page", kind: "article", status: "loaded", text: exactly(300, "Clipped."), totalChars: 5000 };
  const three = await setup({ sources: [note, harbour({ ref: "S2", id: "h2" }), clipped], multi: true, maxChars: 2611 });
  assert.equal(await readOnce(three, { ref: "S1" }), "S1 was supplied whole above; the sources cut to fit are S2.");
  assert.equal(await readOnce(three, { ref: "S3" }), "Nothing more of S3 can be read here: all of its text that was kept is supplied above.");
  // pages without text; pages its reader never reached, without the PDF's file, and with a file that takes too long or fails to read
  const blank = harbour({ ...paged(P.map((text, i) => i === 9 || i === 10 ? "" : text)) });
  assert.equal(await readOnce(await setup({ sources: [blank] }), { ref: "S1", part: "pages 10-11" }), "S1 pages 10–11 have no text to read.");
  const five = () => harbour({ ...paged(P.slice(0, 5)), pagesRead: 5, totalChars: 2508 });
  assert.equal(await readOnce(await setup({ sources: [five()] }), { ref: "S1", part: "Tides" }), "S1 pages 9–11 could not be read from its PDF, which is not kept here; answer from what you have.");
  // the browser's AbortSignal.timeout ends a read with an error named TimeoutError
  for (const [thrown, expected] of [["Object.assign(new Error('The operation timed out.'), { name: 'TimeoutError' })","Reading S1 pages 9–11 from its PDF took longer than 30 s and was stopped."], ["new Error('Invalid PDF structure.')", "The PDF of S1 could not be read again: Invalid PDF structure."]]) {
    const h = await setup({ sources: [five()] });
    h.run(`workspace.sources[0].pdfBlob = new Blob(["%PDF-1.4"]); pdfParse = async () => { throw ${thrown}; }`);
    assert.equal(await readOnce(h, { ref: "S1", part: "Tides" }), expected);
  }
});

test("a focus picks the sentences that bear on it from the text the request did not carry", async () => {
  const result = await readOnce(await setup(), { ref: "S1", focus: "Kelder tide gauge" });
  assert.ok(result.startsWith(head("passages on “Kelder tide gauge”")), result.slice(0, 100));
  assert.ok(result.includes(FACTS[9]) && result.includes(FACTS[11]), result);
  assert.ok(!result.includes(FACTS[2]), "page 2 is in the request");
  // each stretch is under its page's marker and is that page's own text, from past what the request held: the sentences that match on
  // pages 9 and 11, with the sentence before and after each, as a read of the library gives them (page 9's fact is its first sentence,
  // so the one before it ends page 8)
  const stretches = result.split("\n").slice(1).join("\n").split(/\n*\[S1 p(\d+)\]\n/).slice(1), numbers = stretches.filter((_, i) => i % 2 === 0).map(Number);
  assert.ok(numbers.includes(9) && numbers.includes(11) && numbers.every(n => n >= 5), numbers.join());
  for (let i = 0; i < stretches.length; i += 2) {
    const n = Number(stretches[i]), text = paged(P).text;
    for (const piece of stretches[i + 1].split(/\n\n\[…\]\n\n/)) assert.ok(P[n - 1].includes(piece) && text.indexOf(piece, 2300) >= start(n), piece.slice(0, 60));
  }
});

// A line longer than a read: a caption line without stops. filler(60) is 60 sentences of 46 or 47 characters with a space between,
// 2,869 characters, so the line after it and a blank line starts at 2,871; the request carries the first 2,300 characters. A read by
// focus gives up to 4,800 characters (5,000 less the room kept for its header): the line from the start of a word at most 200
// characters before its first word of the focus, ending with the last word that fits, and where to read on, in characters counted from 1.
const filler = n => Array.from({ length: n }, (_, i) => `Filler sentence number ${i} says nothing of note.`).join(" ");
const walk = (from, n) => Array.from({ length: n }, (_, i) => "and then we walked on " + (from + i)).join(" ");
const READING = "the gauge at kelder read four point six two metres";
test("a focus that only a line longer than a read matches gives the line around its first matching word, cut to the read, and the answer stays", async () => {
  // "gauge" is 7 characters into the first line, which is given from its start, and 10,300 into the second (400 walks of 23, 24 and
  // 25 characters, 10,289 with their spaces, then " until the "), which is given from the word after character 10,100
  for (const [line, from] of [[`so ${READING} on the third of march ${walk(0, 700)}`, 0], [`${walk(0, 400)} until ${READING} on the third of march ${walk(400, 400)}`, 10100]]) {
    const text = filler(60) + "\n\n" + line + "\n\n" + filler(60), start = from && line.indexOf(" ", from) + 1;
    assert.deepEqual([filler(60).length, text.indexOf(line), line.indexOf("gauge")], [2869, 2871, from ? from + 200 : 7]);
    const h = await setup({ sources: [{ id: "talk", ref: "S1", title: "Talk", url: "", kind: "file", status: "loaded", text }] });
    const bodies = await ask(h, "What did the Kelder gauge read?", [read({ ref: "S1", focus: "Kelder gauge reading" }), say("It read 4.62 metres [S1].")]);
    const [header, given, on] = toolText(bodies[1])[0].split("\n"), end = start + given.length;
    assert.equal(header, "[S1] Talk, passages on “Kelder gauge reading” (cut from the request above)");
    assert.equal(given, line.slice(start, line.lastIndexOf(" ", start + 4800)));
    assert.ok(given.includes(READING) && given.length <= 4800 && given.length > 4790, `${given.length} characters: ${given.slice(0, 80)}`);
    assert.equal(on, `(The passage goes on. Read on with characters ${2871 + end + 1}-${2871 + end + 5000}.)`);
    assert.deepEqual([h.node("err").hidden, h.run("conversationTurns.length"), h.run("conversationTurns[0].answer")], [true, 1, "It read 4.62 metres [S1]."]);
    assert.deepEqual(plain(h.run("conversationTurns[0].library.cut")), [{ ref: "S1", label: "passages on “Kelder gauge reading”", ranges: [[2871 + start, 2871 + end]] }]);
  }
});

// The window of such a read starts up to 200 characters before the word that matched, so one under 400 characters may end before
// that word. Reads of 5,000, 5,000, 5,000 and 500 characters of the line leave 500 of the 16,000 the source may add: a read by
// focus could give 300 of them, and says instead that the source's share is used up. Nothing is recorded as read.
test("a read by focus with too little left of the source's 16,000 characters to show the match says so, and gives no empty read", async () => {
  const text = filler(60) + "\n\n" + `so ${READING} on the third of march ${walk(0, 700)}` + "\n\n" + filler(60);
  const h = await setup({ sources: [{ id: "talk", ref: "S1", title: "Talk", url: "", kind: "file", status: "loaded", text }] });
  const by = (a, b) => read({ ref: "S1", part: `characters ${a}-${b}` });
  const bodies = await ask(h, "What did the Kelder gauge read?", [by(2872, 7871), by(7872, 12871), by(12872, 17871), by(17872, 18371), read({ ref: "S1", focus: "Kelder gauge reading" }), say("It read 4.62 metres [S1].")]);
  const results = toolText(bodies.at(-1));
  assert.deepEqual(results.slice(0, 4).map(r => r.split("\n").slice(1).join("\n").length), [5000, 5000, 5000, 500]);
  assert.equal(results[4], "The 16,000 characters S1 may add to one question are used up; answer from what you have.");
  assert.deepEqual(plain(h.run("conversationTurns[0].library.cut")).map(r => r.ranges), [[[2871, 7871]], [[7871, 12871]], [[12871, 17871]], [[17871, 18371]]]);
  assert.deepEqual([h.node("err").hidden, h.run("conversationTurns[0].answer")], [true, "It read 4.62 metres [S1]."]);
});

// The request ends inside a sentence: 2,200 characters of opening lines, a space, and a remark of 180 characters that starts at 2,201,
// so the request's 2,300 characters hold its first 99 ("…before breakfast, and it "), and "Kelder gauge" comes after them.
test("a focus matched by the sentence the request was cut in gives the rest of that sentence, not “already supplied”", async () => {
  const remark = "The long remark begins with the harbour master's walk along the east quay before breakfast, and it is only after the cut that it says the Kelder gauge read 4.62 metres on 3 March.";
  const text = exactly(2200, "Opening line.") + " " + remark + " " + exactly(3000, "Closing line.");
  assert.deepEqual([text.indexOf(remark), remark.slice(0, 99), remark.indexOf("Kelder") > 99], [2201, "The long remark begins with the harbour master's walk along the east quay before breakfast, and it ", true]);
  const result = await readOnce(await setup({ sources: [{ id: "notes", ref: "S1", title: "Notes", url: "", kind: "file", status: "loaded", text }] }), { ref: "S1", focus: "Kelder gauge" });
  assert.equal(result.split("\n")[0], "[S1] Notes, passages on “Kelder gauge” (cut from the request above)");
  assert.ok(result.split("\n")[1].startsWith(remark.slice(99) + " Closing line."), result.slice(0, 300));
});

// The ledger: 1,500 sentences "Ledger line 00001 holds nothing of note." of 40 characters, a space between, so sentence k starts at
// (k - 1) x 41 and its full stop is at (k - 1) x 41 + 39. The request carries its first 10,000 characters. A read of at most 5,000
// characters ends after the last full stop it holds whole: read 1 ends at 364 x 41 + 40 = 14,964, read 2 at 485 x 41 + 40 = 19,925,
// read 3 at 606 x 41 + 40 = 24,886. 14,886 of the source's 16,000 are then taken, so read 4 may give 1,114: it ends at
// 633 x 41 + 40 = 25,993. A fifth finds 7 characters left.
const LEDGER = Array.from({ length: 1500 }, (_, i) => `Ledger line ${String(i + 1).padStart(5, "0")} holds nothing of note.`).join(" ");
const ledger = () => ({ id: "ledger", ref: "S1", title: "Ledger", url: "", kind: "file", status: "loaded", text: LEDGER, totalChars: LEDGER.length });

test("a read gives at most 5,000 characters and a source 16,000 to one question", async () => {
  const h = await setup({ sources: [ledger()], maxChars: 10000 });
  const bodies = await ask(h, "What do the ledger lines hold?", [read({ ref: "S1" }), read({ ref: "S1" }), read({ ref: "S1" }), read({ ref: "S1" }), read({ ref: "S1" }), say("Nothing of note [S1].")]);
  const results = toolText(bodies.at(-1)), n = x => x.toLocaleString();
  const spans = [[10000, 14964], [14964, 19925], [19925, 24886], [24886, 25993]];
  // a read that stops short says where to read on, unless the source has nothing left to give this question
  spans.forEach(([a, b], i) => assert.equal(results[i], `[S1] Ledger, characters ${n(a + 1)}–${n(b)} (cut from the request above)\n${LEDGER.slice(a, b)}${i < 3 ? `\n(Read on with characters ${b + 1}-${b + 5000}.)` : ""}`, `read ${i + 1}`));
  assert.equal(results[4], "The 16,000 characters S1 may add to one question are used up; answer from what you have.");
  // what the question read, for its footer: the parts, where they lie in the text
  assert.deepEqual(plain(h.run("conversationTurns[0].library.cut")), spans.map(([a, b]) => ({ ref: "S1", label: `characters ${n(a + 1)}–${n(b)}`, ranges: [[a, b]] })));
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 10000]] });
  assert.equal(h.run("conversationTurns[0].library.chars"), results.reduce((sum, text) => sum + text.length, 0));
});

test("reads share the question's library budget: once it cannot hold another read the tools go, with the library's note", async () => {
  const h = await setup({ sources: [ledger()], maxChars: 10000, stored: { libraryToolChars: 2500 } });
  const bodies = await ask(h, "Ledger?", [read({ ref: "S1" }), read({ ref: "S1" }), say("Nothing of note [S1].")]);
  // 2,500 less 300 for the result's own lines: the first read holds 2,200 characters at most, then the tools go
  const [first, second] = toolText(bodies.at(-1));
  assert.ok(first.split("\n")[1].length <= 2200, first.length);
  assert.equal("tools" in bodies[1], false);
  assert.match(first, /\(No more library calls for this question\. Answer now from what you have\.\)$/);
  assert.equal(second, "The library budget for this question is spent. Answer from what you have.");
});

test("at most ten calls a question, as for the library: then the tools go, and a call made anyway is not run", async () => {
  const h = await setup();
  const bodies = await ask(h, "Harbour?", [...Array.from({ length: 11 }, () => read({ ref: "S1", part: "pages 1-2" })), say("Done [S1].")]);
  assert.equal(bodies.length, 12);
  assert.ok(bodies.slice(0, 10).every(body => body.tools), "tools offered until ten calls ran");
  assert.equal("tools" in bodies[10], false);
  assert.match(toolText(bodies[10]).at(-1), /No more library calls for this question\. Answer now from what you have\.\)$/);
  assert.match(toolText(bodies[11]).at(-1), /^Not run: at most 10 library calls per question/);
});

test("a source ticked off is no source of the question: it is not offered and cannot be read", async () => {
  const off = await setup({ sources: [harbour({ included: false }), { id: "n", ref: "S2", title: "Note", kind: "file", status: "loaded", text: "Short note." }], multi: true });
  const [only] = await ask(off, "Tide?", [say("Not in the sources.")]);
  assert.equal("tools" in only, false);
  assert.ok(!only.messages[1].content.includes("Harbour"), "nor is its text sent");
  const other = await setup({ sources: [harbour({ included: false }), harbour({ id: "h2", ref: "S2" })], multi: true });
  assert.equal(await readOnce(other, { ref: "S1", part: "Tides" }), "There is no source S1 in this question; the sources cut to fit are S2.");
});

test("a Local-only workspace, or one that held private material, keeps the question from a hosted model before any read", async () => {
  const CLOUD = { id: "cloud-1", kind: "openai", name: "Cloud", base: "https://api.openai.com/v1" };
  for (const [flag, message] of [["localOnly", /^This workspace is local-only, and Cloud is not on this machine or network\. Choose a local model\.$/], ["heldPrivate", /^This workspace held material saved in a Local-only workspace/]]) {
    const h = panel({ stored: { cfgVersion: 1, rememberHistory: false, followUps: "off", connections: [CLOUD], selection: { connectionId: CLOUD.id, model: "gpt-test" }, catalogs: { [CLOUD.id]: { at: Date.now(), models: [{ id: "gpt-test" }] } } } });
    await h.run("init()");
    await h.run("setSecrets({ 'cloud-1': { apiKey: 'sk-cloud-0123456789' } }); saveCfg({ maxChars: 2300 })");
    h.ctx.srcs = [harbour()];
    h.run(`workspace = { id: "ws", sources: srcs, nextRef: 1, ${flag}: true }; conversationSource = srcs[0]; conversationTurns = []; chatMessages = []`);
    await ask(h, "What did the tide gauge read?", []);
    assert.equal(h.calls.length, 0, flag);
    assert.match(h.node("err").textContent, message);
  }
});

test("a server that refuses tools gets the question again without them, and the model is remembered", async () => {
  const h = await setup();
  const refusal = new Response(JSON.stringify({ error: { code: 500, message: "tools param requires --jinja flag", type: "server_error" } }), { status: 500 });
  const [refused, again] = await ask(h, "What did the tide gauge read?", [refusal, say("Not in the text supplied.")]);
  assert.deepEqual(["tools" in refused, "tools" in again], [true, false]);
  assert.equal(h.run("conversationTurns[0].answer"), "Not in the text supplied.");
  assert.equal(h.run("libtoolsSupport(cfg.selection)"), false);
  const [next] = await ask(h, "And the dredging?", [say("12,000 tonnes.")]);
  assert.equal("tools" in next, false);
  assert.ok(!next.messages[1].content.includes("Outline:"), "no line for a tool the model does not get");
});

test("a question whose window cuts the source keeps room for its reads; a model that cannot read gets the source as before", async () => {
  const long = { id: "long", ref: "S1", title: "Long report", url: "", kind: "file", status: "loaded", text: LEDGER.repeat(5), totalChars: LEDGER.length * 5 };
  const room = async h => { await h.run("saveProfile(cfg.selection, { contextTokens: 65536 })"); return h.run("questionChars('Ledger?', [])"); };
  const on = await setup({ sources: [long], maxChars: 1000000 }), off = await setup({ sources: [{ ...long }], maxChars: 1000000 });
  off.run("libtoolsLearn(cfg.selection, false)");
  const [roomOn, roomOff] = [await room(on), await room(off)];
  assert.equal(roomOn, roomOff);
  assert.ok(roomOn < long.text.length && roomOn > 48000, String(roomOn));
  await ask(on, "Ledger?", [say("Nothing [S1].")]);
  await ask(off, "Ledger?", [say("Nothing [S1].")]);
  // 24,000 characters stay free for what the question reads: a source's 16,000, its outline line, the tools and their calls
  assert.deepEqual(plain(on.run("conversationTurns[0].read")), { S1: [[0, roomOn - 24000]] });
  assert.deepEqual(plain(off.run("conversationTurns[0].read")), { S1: [[0, roomOff]] });
});

test("the Read line under an answer adds what the tool read", async () => {
  const h = await setup();
  h.ctx.src = harbour();
  assert.equal(h.run("readLine({ ...src, usedChars: 2300, partsRead: 0, lookedUp: ['“Tides”, pages 9–11', 'passages on “dredging”'] })"), "Read: pages 1–5 of 12; page 5 in part; also “Tides”, pages 9–11, passages on “dredging”");
  assert.equal(h.run("readLine({ ...src, usedChars: 2300, partsRead: 0, lookedUp: [] })"), "Read: pages 1–5 of 12; page 5 in part");
});

test("an imported conversation's reads of cut parts are checked: refs, labels and ranges of the text", async () => {
  const h = await setup();
  const file = cut => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { sources: [{ ref: "S1", title: "Harbour report", text: "Some text." }], turns: [{ question: "Tide?", answer: "4.62 m [S1 p9].", library: { searches: [], reads: 0, refs: [], chars: 600, cut } }], copyLog: [] } });
  await h.run(`importWorkspace(${JSON.stringify(file([{ ref: "S1", label: "pages 9–11", ranges: [[4016, 4516]] }]))})`);
  assert.deepEqual(plain(h.run("conversationTurns[0].library.cut")), [{ ref: "S1", label: "pages 9–11", ranges: [[4016, 4516]] }]);
  // a read gave at least one stretch: the footer opens the source at the first
  for (const bad of ["pages", [{ ref: "S1", label: "p", ranges: [] }], [{ ref: "S1", label: 3, ranges: [[1, 2]] }], [{ ref: "x", label: "p", ranges: [[1, 2]] }], [{ ref: "S1", label: "p", ranges: [[5, 2]] }], [{ ref: "S1", label: "p", ranges: [[-1, 2]] }], [{ ref: "S1", label: "p", ranges: [[1.5, 2]] }], [{ ref: "S1", label: "p", ranges: "1-2" }]])
    await assert.rejects(h.run(`importWorkspace(${JSON.stringify(file(bad))})`), /Invalid library log/, JSON.stringify(bad));
});
