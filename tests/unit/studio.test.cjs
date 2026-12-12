const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const plain = value => JSON.parse(JSON.stringify(value));
const call = (h, code) => plain(h.run(code));
async function loaded() {
  const h = panel();
  await h.run("loadCfg()");
  return h;
}

const KINDS = ["flashcards", "quiz", "mindmap", "timeline", "slides", "table"];

test("Studio offers its kinds in a fixed order, each with a label and a request that names its JSON shape", async () => {
  const h = await loaded();
  assert.deepEqual(call(h, "Object.keys(STUDIO_KINDS)"), KINDS);
  assert.deepEqual(call(h, "Object.values(STUDIO_KINDS).map(k => k.label)"), ["Flashcards", "Quiz", "Mind map", "Timeline", "Slides", "Table"]);
  const asks = call(h, `Object.entries(STUDIO_KINDS).map(([key, k]) => { const r = k.request({ focus: "", count: undefined, columns: "A\\nB" }); return [key, r.schema.type, r.schema.additionalProperties, r.schema.required, r.ask.length > 40]; })`);
  for (const [key, type, extra, required, long] of asks) assert.deepEqual([type, extra, required.length >= 1, long], ["object", false, true, true], key);
});

test("flashcards: the request asks for the number wanted and the focus, and cards without a front or a back are dropped", async () => {
  const h = await loaded();
  const request = call(h, 'STUDIO_KINDS.flashcards.request({ focus: "the causes", count: 5 })');
  assert.ok(request.ask.startsWith("Make 5 study flashcards from the sources."), request.ask);
  assert.ok(request.ask.endsWith("Focus on: the causes."));
  assert.ok(call(h, "STUDIO_KINDS.flashcards.request({}).ask").startsWith("Make 12 study flashcards"), "twelve unless asked");
  assert.deepEqual(request.schema.properties.cards.items.required, ["front", "back", "source"]);
  const data = call(h, `STUDIO_KINDS.flashcards.clean({ cards: [{ front: " Moon ", back: "Pulls the sea [S1]", source: "S1" }, { front: "", back: "x" }, { front: "y", back: "  " }, null, { front: "Sun", back: "Pulls less", source: 2 }] })`);
  assert.deepEqual(data, { cards: [{ front: "Moon", back: "Pulls the sea [S1]", source: "S1" }, { front: "Sun", back: "Pulls less", source: "2" }] });
  assert.throws(() => h.run("STUDIO_KINDS.flashcards.clean({ cards: [] })"), /No cards came back/);
  assert.equal(h.run("STUDIO_KINDS.flashcards.title({ cards: [1] })"), "Flashcards · 1 card");
  assert.equal(h.run("STUDIO_KINDS.flashcards.title({ cards: [1, 2] })"), "Flashcards · 2 cards");
});

// The Anki manual (importing/text-files): fields may be quoted, a quote inside is doubled, a tab or a newline inside a quoted field is
// allowed; with #html:true a line break is <br> and < > & are written as &lt; &gt; &amp;. #separator:tab is a file header (2.1.54+).
test("the Anki file: headers, then one quoted line of two tab-separated fields per card, HTML-escaped", async () => {
  const h = await loaded();
  const tsv = h.run(`ankiTsv([{ front: "What is 2+2?", back: "4" }, { front: "Define <b> & more", back: 'Line one\\nLine two with "quotes" and a\\ttab' }])`);
  assert.equal(tsv, '#separator:tab\n#html:true\n"What is 2+2?"\t"4"\n"Define &lt;b&gt; &amp; more"\t"Line one<br>Line two with ""quotes"" and a tab"\n');
});

test("the CSV file has Front, Back and Source, quoted where RFC 4180 says", async () => {
  const h = await loaded();
  const csv = h.run(`STUDIO_KINDS.flashcards.exports({ data: { cards: [{ front: "What is 2+2?", back: "4", source: "S1" }, { front: "Define, with a comma", back: "Line one\\nLine two", source: "" }] } }).find(([label]) => label === "CSV")[1]()`);
  assert.equal(csv.text, "Front,Back,Source\r\nWhat is 2+2?,4,S1\r\n\"Define, with a comma\",\"Line one\nLine two\",\r\n");
  assert.equal(csv.name, "flashcards.csv");
  const anki = h.run(`STUDIO_KINDS.flashcards.exports({ data: { cards: [{ front: "a", back: "b", source: "" }] } }).find(([label]) => label === "Anki (TSV)")[1]()`);
  assert.deepEqual([anki.text, anki.name], ['#separator:tab\n#html:true\n"a"\t"b"\n', "flashcards-anki.txt"]);
});

test("flashcards save to Notes as a table with the source", async () => {
  const h = await loaded();
  assert.equal(h.run(`STUDIO_KINDS.flashcards.markdown({ data: { cards: [{ front: "A | B", back: "line\\nbreak", source: "S1" }, { front: "C", back: "D [S2]", source: "" }] } })`),
    "| Front | Back | Source |\n| --- | --- | --- |\n| A \\| B | line break | S1 |\n| C | D [S2] |  |");
});

test("quiz: questions need text, two options at least and an answer that is one of them; the answer may come as a numeral", async () => {
  const h = await loaded();
  const request = call(h, "STUDIO_KINDS.quiz.request({ count: 3 })");
  assert.ok(request.ask.startsWith("Write a quiz of 3 multiple-choice questions from the sources, easy ones first."), request.ask);
  assert.deepEqual(request.schema.properties.questions.items.required, ["question", "options", "answer", "explanation"]);
  assert.deepEqual(request.schema.properties.questions.items.properties.options, { type: "array", items: { type: "string" } });
  const data = call(h, `STUDIO_KINDS.quiz.clean({ questions: [
    { question: "Q1", options: ["a", "b", "c", "d"], answer: 2, explanation: "Because [S1]." },
    { question: "", options: ["a", "b"], answer: 0, explanation: "" },
    { question: "Q3", options: ["a", "b", "c", "d"], answer: 7, explanation: "x" },
    { question: "Q4", options: ["only"], answer: 0, explanation: "x" },
    { question: "Q5", options: ["a", "b", " "], answer: "1", explanation: "y" } ] })`);
  assert.deepEqual(data, { questions: [{ question: "Q1", options: ["a", "b", "c", "d"], answer: 2, explanation: "Because [S1]." }, { question: "Q5", options: ["a", "b"], answer: 1, explanation: "y" }] });
  assert.throws(() => h.run('STUDIO_KINDS.quiz.clean({ questions: [{ question: "Q", options: ["a"], answer: 0 }] })'), /No questions came back/);
  assert.equal(h.run("STUDIO_KINDS.quiz.title({ questions: [1, 2, 3] })"), "Quiz · 3 questions");
});

// A quiz in an answer: the reader matches each answer to an option by its words or its letter; a question whose answer names no option, or
// could name two (two options with its words, or a letter that is another option's words), is left out, never guessed
test("a quiz card keeps the questions whose answer names one option, and its Markdown is Studio's quiz", async () => {
  const h = await loaded();
  const read = card => call(h, `visualRead(${JSON.stringify(JSON.stringify(card))})`), md = card => h.run(`visualCardMarkdown(visualRead(${JSON.stringify(JSON.stringify(card))}).card)`);
  const items = [
    { question: "What pulls the sea?", options: ["The Sun", "The Moon", "Wind"], answer: " the moon", text: "The Moon's pull is the main cause [S1]." },
    { question: "How often?", options: ["Once a day", "Twice a day"], answer: "b" },
    { question: "A number", options: ["x", "y"], answer: 1 },
    { question: "Two options with its words", options: ["Tides", "tides", "Waves"], answer: "Tides" },
    { question: "A letter that is another option's words", options: ["B", "A", "C"], answer: "A" },
    { question: "A letter past the options", options: ["x", "y"], answer: "C" }];
  assert.equal(read({ blocks: [{ type: "quiz", items: items.slice(2) }] }).error, "block 1 (quiz) has nothing to show");
  assert.equal(md({ title: "Tides", blocks: [{ type: "quiz", items }] }), "**Tides**\n\n**1. What pulls the sea?**\n\n- A. The Sun\n- B. The Moon\n- C. Wind\n\nAnswer: **B**. The Moon's pull is the main cause \\[S1\\].\n\n"
    + "**2. How often?**\n\n- A. Once a day\n- B. Twice a day\n\nAnswer: **B**.");
  // a quiz written as the card itself keeps its title over its questions
  assert.equal(md({ type: "quiz", title: "Tides", items: items.slice(1, 2) }), "**Tides**\n\n**1. How often?**\n\n- A. Once a day\n- B. Twice a day\n\nAnswer: **B**.");
});

test("quiz saves to Notes with its answers and explanations, which keep their citations", async () => {
  const h = await loaded();
  assert.equal(h.run(`STUDIO_KINDS.quiz.markdown({ data: { questions: [{ question: "What pulls the sea?", options: ["The Sun", "The Moon", "Wind"], answer: 1, explanation: "The Moon's pull is the main cause [S1]." }] } })`),
    "**1. What pulls the sea?**\n\n- A. The Sun\n- B. The Moon\n- C. Wind\n\nAnswer: **B**. The Moon's pull is the main cause [S1].");
});

// Mermaid's own grammar (mermaid.js.org, mindmap): the indentation is the hierarchy and a label may not hold brackets or braces; in a timeline
// a colon starts the next event and a # or ; ends the line. Both are checked against the real renderer in tests/browser/studio-visual.test.cjs.
test("a mind map becomes indented Mermaid, three levels under a root, with labels the grammar can read", async () => {
  const h = await loaded();
  const data = call(h, `STUDIO_KINDS.mindmap.clean({ title: "Tides", branches: [
    { label: "Causes", children: [{ label: "Moon (gravity)", children: ["Pull", "Near side"] }, { label: "Sun", children: [] }] },
    { label: "Effects [local]", children: [] }, { label: "", children: [] }, { label: "Empty", children: [{ label: "", children: ["lost"] }] } ] })`);
  assert.equal(h.run(`mindmapCode(${JSON.stringify(data)})`), "mindmap\n  root((Tides))\n    Causes\n      Moon gravity\n        Pull\n        Near side\n      Sun\n    Effects local\n    Empty");
  assert.throws(() => h.run('STUDIO_KINDS.mindmap.clean({ title: "T", branches: [] })'), /No branches came back/);
  assert.equal(h.run('STUDIO_KINDS.mindmap.title({ title: "Tides", branches: [1, 2] })'), "Mind map · Tides");
});

test("a timeline becomes Mermaid with one event per line, and colons, hashes and semicolons taken out of its text", async () => {
  const h = await loaded();
  const data = call(h, `STUDIO_KINDS.timeline.clean({ title: "Tides: a history", events: [{ when: "1687", what: "Newton explains tides: gravity" }, { when: "12:30", what: "Noon; #high" }, { when: "", what: "no date" }, { when: "1738", what: "" }] })`);
  assert.deepEqual(data.events.map(e => [e.when, e.what]), [["1687", "Newton explains tides: gravity"], ["12:30", "Noon; #high"]], "an event needs a date and a text");
  assert.equal(h.run(`timelineCode(${JSON.stringify(data)})`), "timeline\n    title Tides a history\n    1687 : Newton explains tides gravity\n    12 30 : Noon high");
  assert.equal(h.run('timelineCode({ title: "", events: [{ when: "1687", what: "x" }] })'), "timeline\n    1687 : x");
  assert.throws(() => h.run('STUDIO_KINDS.timeline.clean({ title: "T", events: [{ when: "", what: "" }] })'), /No events came back/);
});

test("slides become a Markdown outline: a heading and bullets for each, with the visual to use", async () => {
  const h = await loaded();
  const data = call(h, `STUDIO_KINDS.slides.clean({ title: "Tides", slides: [{ title: "Title", bullets: [], visual: "Photo of a bay" }, { title: "Causes", bullets: ["Moon pull [S1]", " ", "Sun pull"], visual: "" }, { title: "", bullets: ["lost"], visual: "" }] })`);
  assert.equal(h.run(`STUDIO_KINDS.slides.markdown({ data: ${JSON.stringify(data)} })`), "# Tides\n\n## Title\n\n*Visual: Photo of a bay*\n\n## Causes\n\n- Moon pull [S1]\n- Sun pull");
  assert.equal(h.run('STUDIO_KINDS.slides.title({ title: "Tides", slides: [1, 2, 3] })'), "Slides · 3 slides");
  assert.throws(() => h.run('STUDIO_KINDS.slides.clean({ title: "T", slides: [] })'), /No slides came back/);
});

// A saved table is a header row and a row or more, each as long as the header, of text; a header of no columns is no table
test("a saved table is read again only with a column or more", async () => {
  const h = await loaded();
  assert.deepEqual(call(h, 'STUDIO_KINDS.table.restore({ cells: [["Name"], ["Pen"]] })'), { cells: [["Name"], ["Pen"]] });
  for (const cells of ["[[], []]", "[[], [], []]", '[["Name"]]', '[["Name"], ["Pen", "extra"]]']) assert.throws(() => h.run(`STUDIO_KINDS.table.restore({ cells: ${cells} })`), /^Error: Not a table\.$/, cells);
});
