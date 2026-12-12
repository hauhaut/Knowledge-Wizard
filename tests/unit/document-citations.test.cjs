// Citations of a page, a slide, a chapter or cells as answers write them: [S1 p12], [S1 s3], [S1 ch2], [S1 'Q3 sales'!B4:D9], in
// square brackets or parentheses, after a space, a comma or a colon. Which texts are read as one and which stay text, that text built
// to make the pattern backtrack is read in time proportional to its length, and that what is spoken, what the audio overview keeps
// and what the model is given use the same forms. Expected values are written out by hand.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const h = panel();
const plain = value => JSON.parse(JSON.stringify(value));
const read = text => plain(h.run(`[...${JSON.stringify(text)}.matchAll(CITATION_MARK)].map(m => m[0])`));

test("a page, a slide, a chapter or cells are read in every form a citation writes them, in brackets or parentheses", () => {
  for (const form of [
    "[S1]", "(S1)", "[S12]",
    "[S1 p12]", "[S1 page 12]", "[S1 p. 12]", "[S1 page12]", "[S1, p12]", "[S1: p12]", "[S1 , p12]", "(S1 p12)",
    "[S1 s3]", "[S1 slide 3]", "[S1 s. 3]", "[S1, s3]", "[S1: slide 3]", "(S1 s3)",
    "[S1 ch2]", "[S1 chapter 2]", "[S1 ch. 2]", "[S1, ch2]", "(S1 chapter 2)",
    "[S1 Sales!B4]", "[S1 Sales!B4:D9]", "[S1 'Q3 sales'!B4]", "[S1 Q3 sales!B4]", "[S1 Sales!$B$4]", "[S1 Sales!$B$4:$D$9]", "[S1 Sales!B4–D9]",
    "[S1 Sales!B4-D9]", "[S1 Sales!B4 – D9]", "[S1, Sales!B4]", "[S1: Sales!B4]", "[S1 sales!b4]", "(S1 Sales!B4:D9)",
    // whole columns
    "[S1 Sales!D:E]", "[S1 Sales!B:B]", "[S1 'Q3 sales'!$B:$D]", "[S1 Sales!b – c]", "(S1 Sales!D:E)",
    // an apostrophe (doubled in quotes, as Excel writes it, or not), an exclamation mark, parentheses and square brackets in a name
    "[S1 'O''Brien''s costs'!B2]", "[S1 O'Brien's costs!B2]", "[S1 'Wow!'!B2]", "[S1 Wow!!B2]", "[S1 Q3 (draft)!B2]", "(S1 'Q3 (draft)'!B2)", "[S1 'data [2]'!B2]",
  ]) assert.deepEqual(read(`As stated ${form}.`), [form], form);
});

// Models list or span parts in one citation: 11 such in two contract answers of a live run
test("a citation of several pages, slides or chapters is read whole: a list, a range or both, in brackets or parentheses", () => {
  for (const form of ["[S1 p1, p4]", "[S1 p1–p4]", "[S1 pp. 3-5]", "[S2 s2, s5]", "[S3 ch2–ch3]", "(S1 p1, p4)", "[S1 p3, p5]", "[S1 p3-5]", "[S1 pages 3–5]",
    "[S1 p. 2, 4 and 9]", "[S1 slides 2-4]", "(S1 chapters 2 and 3)", "[S1, p1; p4]", "[S1 p1-3, 7]", "[S1 pp 12—14]", "[S1 page 3 & page 5]", "[S1 pp. 3 to 5]"])
    assert.deepEqual(read(`As stated ${form}.`), [form], form);
  for (const text of ["[S1 p3,]", "[S1 p3 -]", "[S1 p–5]", "[S1 p3 p5]", "[S1 p3, S2 p4]", "[S1 p3 and]", "(S1 p1, p4]"]) assert.deepEqual(read(text), [], text);
});

test("what names no page, slide, chapter or cells stays text, and an unclosed bracket does not take the citation after it", () => {
  for (const text of ["[S1 P12]", "[S1 Slide 3]", "[S1 p]", "[S1 s]", "[S1 ch]", "[S1, S2]", "[S0]", "[S1 Sales]", "[S1 Sales!]",
    "[S1 Sales!B]", "[S1 Sales!4]", "[S1 Sales!B4:]", "[S1 Sales!B:]", "[S1 Sales!B4:D]", "[S1 Sales!B:D9]", "[S1 Sales!ABCD:E]", "[S1 Sales!ABCD4]", "[S1 Sales!B4:D9:E1]", "[S1 Sales!B4)", "(S1 Sales!B4]", "[S1 12:34]", "[S1 3:05-4:10]",
    "[S1 a sheet name of more than thirty-one letters!B4]", "(S1 Q3 (draft)!B2)", "[S1 data [2]!B2]"]) assert.deepEqual(read(text), [], text);
  assert.deepEqual(read("See [S1 note] and [S2 Sales!B4]."), ["[S2 Sales!B4]"]);
  assert.deepEqual(read("See (S1 note) and (S2 Sales!B4)."), ["(S2 Sales!B4)"]);
  assert.deepEqual(read("See [S1 note and [S2 s3]."), ["[S2 s3]"]);
  assert.deepEqual(read("Totals [S1 Sales!B4], [S2 p3] and (S3 ch2)."), ["[S1 Sales!B4]", "[S2 p3]", "(S3 ch2)"]);
  // and a video's time stamps (player.js) are not one of them, nor are they one of its
  assert.deepEqual(plain(h.run("[...'[S1 Sales!B4:D9] [S1 s3] [S1 ch2] [S1 12:34] [S2 1:02:03-1:03:10]'.matchAll(STAMPS)].map(m => m[0])")), ["[S1 12:34]", "[S2 1:02:03-1:03:10]"]);
});

// The design's cell locator, (?:'[^']+'|[^\]!]+)!, is unbounded: on "[S1 a" repeated it took 235 ms for 40,000 characters, four times
// what 20,000 took, so a few hundred thousand characters of such text would hold the panel for seconds; the voice's earlier pattern,
// \s*\[, took 3 s on "[S1" and 80,000 spaces. Every repeat here is bounded: a megabyte of each text below takes milliseconds.
test("text built to make the citation pattern backtrack is read in time proportional to its length", () => {
  const MB = 1000000, fill = unit => unit.repeat(Math.ceil(MB / unit.length)).slice(0, MB);
  const hostile = {
    quotes: "[S1 " + fill("'"), marks: "[S1 " + fill("!"), spaces: "[S1" + fill(" ") + "x", separators: "[S1" + fill(",: "), openings: fill("[S1 a"), quoted: fill("[S1 '"),
    parentheses: fill("(S1 "), names: fill("[S1 a!"), refs: fill("[S1 a!B1"), doubled: fill("[S1 'x''"), pairs: "[S1 " + fill("a!"), ranges: fill("[S1 S!B4 - "),
    longQuoted: fill("[S1 '" + "x".repeat(70)), dollars: fill("[S1 S!$B$"), brackets: fill("[[[(((S1 ]]])))"), mixed: fill("[S1 '!:–- ()'' ,!B4:"), digits: "[S1 S!B" + fill("1"),
    lists: fill("[S1 p1, "), listsUnclosed: "[S1 p1" + fill(", p1"), rangesOfPages: fill("[S1 p1–"), ands: "(S1 p1" + fill(" and 1"), pageDigits: "[S1 p" + fill("1"),
    // times, which the voice leaves out too (player.js STAMPS)
    times: fill("[S1 1:10, 2:"), timesUnclosed: "[S1 1:10" + fill(", 1:10"), timeSpaces: "[S1" + fill(" ") + "1:1",
  };
  const timed = code => { const started = performance.now(); h.run(code); return performance.now() - started; };
  const took = {};
  for (const [name, text] of Object.entries(hostile)) {
    h.ctx.hostile = text;
    took[name] = Math.round(Math.max(timed("[...hostile.matchAll(CITATION_MARK)]"), timed("voiceSpoken(hostile)"), timed("hostile.replace(OVERVIEW_CITATION, '')")));
    assert.ok(took[name] < 1000, `${name}: ${took[name]} ms for a megabyte`);
  }
  console.log(JSON.stringify(took));
  // whitespace before a citation, which the voice and the overview take with it: a megabyte of spaces and openings
  h.ctx.hostile = fill(" ".repeat(999) + "[");
  assert.ok(timed("voiceSpoken(hostile); hostile.replace(OVERVIEW_CITATION, '')") < 1000);
});

test("a citation of slides, chapters or cells is not spoken, nor is the comma that only joined it to another", () => {
  const say = text => h.run(`voiceSpoken(${JSON.stringify(text)})`);
  assert.equal(say("Schools total 19.2M [S1 Summary!F3]."), "Schools total 19.2M.");
  assert.equal(say("Not said: slides [S2 s3], chapters (S3 ch2) and cells [S1 'Q3 sales'!$B$4 – D9], [S1 p4]."), "Not said: slides, chapters and cells.");
  assert.equal(say("It happens at [1:23] and [S1 Sales!B4]."), "It happens at and.");
  assert.equal(say("Q3!B4 and array[0] stay"), "Q3!B4 and array[0] stay", "other brackets and a reference outside a citation are words");
});

test("the audio overview keeps citations of slides, chapters and cells of its sources, and drops those of other sources with the space before them", () => {
  h.ctx.input = JSON.stringify({ title: "Budget", turns: [{ host: "A", chapter: "", text: "Schools take 19.2M [S1 Summary!F3]. The deck agrees [S9 s3] and [S2 ch2], and (S7 'Q3 sales'!B4) too." }] });
  assert.equal(h.run("overviewFrom(input, ['S1', 'S2']).turns[0].text"), "Schools take 19.2M [S1 Summary!F3]. The deck agrees and [S2 ch2], and too.");
});

test("the model is told each slide and chapter by the form it is asked to cite, and a PDF's pages as before", () => {
  const body = (source, budget = 1000) => { h.ctx.source = source; return h.run(`sourceBody(source, ${budget})`); };
  const pages = texts => texts.map((text, i) => ({ number: i + 1, start: texts.slice(0, i).reduce((n, t) => n + t.length + 2, 0), text }));
  assert.equal(body({ ref: "S2", pageUnit: "s", pages: pages(["## Slide 1: Harvest", "## Slide 2: Prices"]) }), "[S2 s1]\n## Slide 1: Harvest\n\n[S2 s2]\n## Slide 2: Prices");
  assert.equal(body({ ref: "S3", pageUnit: "ch", pages: pages(["# Chapter 1", "# Chapter 2"]) }), "[S3 ch1]\n# Chapter 1\n\n[S3 ch2]\n# Chapter 2");
  assert.equal(body({ ref: "S4", pages: pages(["Page one is about tides.", "Page two is about the Sun."]) }), "[S4 p1]\nPage one is about tides.\n\n[S4 p2]\nPage two is about the Sun.");
  // 20 characters: the first page (0-11) whole, the second (starting at 13) cut to its first 7
  assert.equal(body({ pageUnit: "s", pages: pages(["## Slide 1:", "## Slide 2: Prices"]) }, 20), "[S1 s1]\n## Slide 1:\n\n[S1 s2]\n## Slid");
});

// "Page one." is 0-9, "Page two has more words." 11-35 and "Page three." 37-48. A request that carried 19 characters carried "Page two" of
// page 2 and none of page 3; a read of characters 29-35 more gave page 2's "words.". A citation is checked against that much of a page.
test("the text a page is checked against is what the request and the model's reads carried of it", () => {
  const texts = ["Page one.", "Page two has more words.", "Page three."];
  h.ctx.pdf = { id: "sent-pdf", ref: "S1", text: texts.join("\n\n"), pages: texts.map((text, i) => ({ number: i + 1, start: texts.slice(0, i).reduce((n, t) => n + t.length + 2, 0), text })), totalPages: 3 };
  const text = (page, sent) => h.run(`quoteText(pdf, ${JSON.stringify(page)}, ${JSON.stringify(sent)})`);
  assert.equal(text(2), "Page two has more words.");
  assert.equal(text(2, [[0, 19]]), "Page two");
  assert.equal(text(2, [[0, 19], [29, 35]]), "Page two\n\nwords.");
  assert.equal(text(3, [[0, 19], [29, 35]]), "");
  assert.equal(text([2, 3], [[0, 19]]), "Page two");
  assert.equal(text([1, 3]), "Page one.\n\nPage three.");
});
