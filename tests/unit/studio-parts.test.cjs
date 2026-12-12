// Studio results from a source their request cut (studio.js; extract-table.js askStructured) and Make from all of it (parts.js
// makeInParts). The survey is the one of tests/unit/answer-parts.test.cjs: 40 pages of 1,000 characters, page k from (k - 1) x 1,002,
// 40,078 in all. With a character limit of 20,000 a Studio request carries its first 20,000 characters: pages 1-19 whole and 962 of page
// 20, which starts at 19,038. A part takes 18,000: pages 1-17 (17 pages and their blank lines, 17,034; 18 would be 18,036), 18-34 and
// 35-40 (6,010 characters), so a run is three part requests and, for a kind merged by a request, one more. The schemas are written out
// from studio.js's kinds; every other expected value is worked out here from the fixture, never read from the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const until = async pred => { for (let i = 0; !pred(); i++) { if (i > 4000) throw new Error("timeout"); await tick(); } };
const sse = (content, finish_reason = "stop") => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\ndata: [DONE]\n\n`);
const FAILED = () => new Response('{"error":{"message":"upstream exploded"}}', { status: 500 });
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const plain = value => JSON.parse(JSON.stringify(value));

const FACTS = { 3: "The Kelder tide gauge was installed in 1911.", 26: "The tide gauge at Kelder read 4.62 metres on 3 March.", 32: "Kelder tide records show the highest reading in 1953." };
const P = Array.from({ length: 40 }, (_, i) => FACTS[i + 1] ? FACTS[i + 1] + " " + exactly(1000 - FACTS[i + 1].length - 1, `Survey page ${i + 1} line`) : exactly(1000, `Survey page ${i + 1} line`));
const survey = () => ({ id: "survey", ref: "S1", title: "Tide survey", url: "https://example.test/survey.pdf", kind: "pdf", status: "loaded", text: P.join("\n\n"), totalChars: 40078,
  pages: P.map((text, i) => ({ number: i + 1, start: i * 1002, text })), pagesRead: 40, totalPages: 40 });
const MEMO = "The harbour wall was raised in 1953 after the flood.";
const memo = () => ({ id: "memo", ref: "S2", title: "Harbour memo", url: "https://example.test/memo.docx", kind: "document", format: "docx", status: "loaded", text: MEMO });
const HEAD = "[S1] Tide survey\nType: pdf\nURL: https://example.test/survey.pdf", MEMO_HEAD = "[S2] Harbour memo\nType: document (docx)\nURL: https://example.test/memo.docx";
const pages = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `[S1 p${a + i}]\n${P[a + i - 1]}`).join("\n\n");
const RANGES = ["pages 1–17", "pages 18–34", "pages 35–40"], SPANS = [[1, 17], [18, 34], [35, 40]];
const string = { type: "string" }, object = properties => ({ type: "object", additionalProperties: false, required: Object.keys(properties), properties });
const SCHEMA = {
  flashcards: object({ cards: { type: "array", items: object({ front: string, back: string, source: string }) } }),
  mindmap: object({ title: string, branches: { type: "array", items: object({ label: string, children: { type: "array", items: object({ label: string, children: { type: "array", items: string } }) } }) } }),
  timeline: object({ title: string, events: { type: "array", items: object({ when: string, what: string }) } }),
};
const reply = kind => `\n\nReply with only JSON that matches this schema, with no code fence and no other text:\n${JSON.stringify(SCHEMA[kind])}`;
const MIND_ASK = "Make a mind map of the sources: a title of one to four words, 4 to 7 branches, each with 2 to 4 children, and each child with up to 3 short notes. Every label is one to four plain words.";
const TIME_ASK = "Build a timeline of the events in the sources, oldest first: a short title, and for each event when it happened (a year, a date or a phase, as the sources write it) and what happened, in one short sentence. Leave out events that have no date.";
const PART = (k, n, range) => `This is part ${k} of ${n} of [S1] (${range}). The sources are read in ${n} requests, a part in each, and what they give is put together into one result: make this part's share of it from this part alone.`;
const MERGE = "The sources are given as what was made from each of their parts, in order. Make one result of the whole from them, as asked below: leave out what repeats, keep what covers all of the sources best, and copy each item's source and citations as they are.";
// reasoning.js: a model whose levels nobody measured keeps 32,000 tokens of headroom beside a request's answer
const HEADROOM = 32000;
const ANSWERS = { flashcards: '{"cards":[{"front":"When was the gauge installed?","back":"In 1911 [S1 p3]","source":"S1"}]}', mindmap: '{"title":"Tides","branches":[{"label":"Gauge","children":[]}]}',
  timeline: '{"title":"Gauge","events":[{"when":"1911","what":"The gauge is installed"}]}', table: '{"rows":[{"station":"Kelder","year":"1911"},{"station":"Rhu","year":"1950"}]}' };
const READ = "[S1] Read: pages 1–20 of 40; page 20 in part", ALL = "[S1] Read: all 40 pages, in 3 parts";

// a workspace of `sources` and a Studio result of `kind`, made as the form makes it; the loader's elements draw nothing, so Studio's
// drawing is left out here (tests/browser/studio-parts.test.cjs looks at it)
async function made({ kind = "mindmap", sources = [survey()], count = "", columns = "", stored = {}, concurrency = 3 } = {}) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off", ...stored } });
  await h.run("init()");
  await h.run(`saveCfg({ maxChars: 20000, workspaceChars: 20000, concurrency: ${concurrency} })`);
  h.ctx.list = sources;
  h.run("workspace = { id: 'ws', sources: list, nextRef: list.length, multi: true }; conversationSource = list[0]; conversationTurns = []; chatMessages = []; copyLog = []");
  h.run(`studioState().kind = ${JSON.stringify(kind)}; renderStudio = () => {}`);
  h.node("studioOut").firstElementChild = { scrollIntoView() {} };
  for (const [id, value] of [["studioCount", count], ["studioColumns", columns], ["studioFocus", ""]]) h.node(id).value = value;
  const making = h.node("studioForm").listeners.submit({ preventDefault() {} });
  await until(() => h.calls.length === 1);
  h.calls[0].resolve(sse(ANSWERS[kind]));
  await making;
  return h;
}
const output = h => plain(h.run("workspace.studio.outputs[0]"));
const press = (h, promised = "makeOffer(workspace.studio.outputs[0]).requests") => h.run(`asRequest(signal => makeInParts(workspace.studio.outputs[0], signal, ${promised}))`);
const body = (h, i) => h.calls[i].body;

test("a request that cuts a source sends its beginning as before, and the result keeps what it read, what the form asked and the Read line", async () => {
  const h = await made({ kind: "flashcards", count: "5" });
  const ask = "Make 5 study flashcards from the sources. Each card tests one fact: the front is a question or a term, the back a short answer of at most two sentences, and source the ref of the source it comes from, such as S1 (an empty string when it spans several).";
  assert.deepEqual(body(h, 0).messages.slice(1).map(m => m.content), [`${HEAD}\n${pages(1, 19)}\n\n[S1 p20]\n${P[19].slice(0, 962)}\n[Source truncated: using 20,000 of 40,078 extracted characters]`, ask + reply("flashcards")]);
  const out = output(h);
  assert.deepEqual([out.read, out.values], [{ S1: [[0, 20000]] }, { focus: "", count: 5 }]);
  assert.deepEqual(plain(h.run("turnReadLines(workspace.studio.outputs[0])")), [READ]);
  // a source that fits: nothing is cut, nothing is kept beside the result, and the request carries the source whole
  const fits = await made({ kind: "flashcards", sources: [{ ...memo(), ref: "S1" }] });
  assert.deepEqual(body(fits, 0).messages[1].content, `${MEMO_HEAD.replace("S2", "S1")}\n${MEMO}`);
  assert.deepEqual(Object.keys(output(fits)).sort(), ["data", "id", "kind", "mode", "title", "truncated", "via"]);
  assert.deepEqual(plain(fits.run("turnReadLines(workspace.studio.outputs[0])")), []);
});

// Anki's text import (rslib import_export/text/csv): its reader takes # as the comment mark, and a #key:value header it does not know is
// ignored, so the line rides in the file's headers. CSV has no comment: the CSV stays the cards alone.
test("the copies of a result keep the line: the Anki file in a header Anki passes over, the slide outline's Markdown after it", async () => {
  const h = await made({ kind: "flashcards" });
  const files = plain(h.run("STUDIO_KINDS.flashcards.exports(workspace.studio.outputs[0]).map(([label, make]) => [label, make().text])"));
  assert.deepEqual(files, [["Anki (TSV)", `#separator:tab\n#html:true\n#${READ}\n"When was the gauge installed?"\t"In 1911 [S1 p3]"\n`], ["CSV", "Front,Back,Source\r\nWhen was the gauge installed?,In 1911 [S1 p3],S1\r\n"]]);
  const slides = { data: { title: "Tides", slides: [{ title: "Gauge", bullets: ["Installed in 1911 [S1 p3]"], visual: "" }] }, read: { S1: [[0, 20000]] } };
  assert.equal(h.run(`STUDIO_KINDS.slides.exports(${JSON.stringify(slides)})[0][1]().text`), `# Tides\n\n## Gauge\n\n- Installed in 1911 [S1 p3]\n\n${READ}\n`);
  assert.equal(h.run(`STUDIO_KINDS.slides.exports(${JSON.stringify({ data: slides.data })})[0][1]().text`), "# Tides\n\n## Gauge\n\n- Installed in 1911 [S1 p3]\n", "made from all of what it read: no line");
});

// A part whose answer is cut off at the length limit is kept as it is, not asked again (so a run whose button says 3
// requests does not send 6 when every answer is cut off): the run sends what its button said, and the result says it was cut off.
test("a part cut off at the length limit is kept as it is, so the run sends the requests its button said", async () => {
  const h = await made({ kind: "flashcards", count: "6" });
  assert.equal(plain(h.run("makeOffer(workspace.studio.outputs[0])")).requests, 3);
  const running = press(h);
  await until(() => h.calls.length === 4);
  for (let k = 1; k <= 3; k++) h.calls[k].resolve(sse(ANSWERS.flashcards, "length"));
  for (let i = 0; i < 200; i++) await tick();
  assert.equal(h.calls.length, 4, "the first request, then one for each of the three parts");
  await running;
  assert.equal(output(h).truncated, true);
});

test("the offer says what a run costs: a request per part, and one more for a kind merged by a request; a ticked-off or long source says why not", async () => {
  const h = await made();
  assert.deepEqual(plain(h.run("makeOffer(workspace.studio.outputs[0])")), { requests: 4, label: "Make from all of it (4 more requests)" });
  const offered = (kind, base, name) => h.run(`(async () => { const c = newConnection(${JSON.stringify(kind)}, ${JSON.stringify(base)}, { name: ${JSON.stringify(name)} });
    await saveCfg({ connections: [...cfg.connections, c] }); await selectModel(c.id, "m"); await saveCfg({ maxChars: 20000, workspaceChars: 20000 }); return makeOffer(workspace.studio.outputs[0]).label; })()`);
  assert.equal(await offered("zai", "https://api.z.ai/api/paas/v4", "Z.AI API"), "Make from all of it (4 more requests to Z.AI API, each billed)");
  assert.equal(await offered("zai", "https://api.z.ai/api/coding/paas/v4", "Z.AI Coding Plan"), "Make from all of it (4 more requests to Z.AI Coding Plan, each counted against your plan)");
  // a limit of 2,000 makes parts of 1,800: the survey's pages of 1,000 fill one each, 40 parts and the merge
  await h.run("saveCfg({ maxChars: 2000, workspaceChars: 2000 })");
  assert.deepEqual(plain(h.run("makeOffer(workspace.studio.outputs[0])")), { why: "This source is too long to read in parts: it would take 41 requests." });
  h.run("list[0].included = false");
  assert.deepEqual(plain(h.run("answerSources(workspace.studio.outputs[0])")), [], "nothing to offer");
  const timeline = await made({ kind: "timeline" });
  assert.deepEqual(plain(timeline.run("makeOffer(workspace.studio.outputs[0])")), { requests: 3, label: "Make from all of it (3 more requests)" }, "a timeline is put together in code");
});

// The parts' mind maps and the one the merge makes of them, written as a model would
const M = ['{"title":"Tide gauge","branches":[{"label":"Gauge","children":[{"label":"Installed","children":["1911"]}]}]}', '{"title":"Readings","branches":[{"label":"Readings","children":[{"label":"March","children":["4.62 metres"]}]}]}',
  '{"title":"Records","branches":[{"label":"Records","children":[{"label":"Highest","children":["1953"]}]}]}'];
const MERGED = '{"title":"Kelder tides","branches":[{"label":"Gauge","children":[{"label":"Installed","children":["1911"]}]},{"label":"Readings","children":[{"label":"March","children":["4.62 metres"]},{"label":"Highest","children":["1953"]}]}]}';
const NOTES = `Made from [S1] Tide survey, part by part:\n\n${RANGES.map((range, k) => `### Part ${k + 1}: ${range}\n\n${M[k]}`).join("\n\n")}`;

test("a mind map from all of it: a request per part, as many at once as the concurrency setting, then one that merges what they made", async () => {
  const h = await made({ concurrency: 2 });
  h.run("workspace.studio.outputs.push({ id: 'older', kind: 'timeline', title: 'Timeline · Old', data: { title: 'Old', events: [{ when: '1900', what: 'x' }] }, mode: 'schema', truncated: false })");
  const system = body(h, 0).messages[0].content, running = press(h);
  await until(() => h.calls.length === 3);
  await tick();
  assert.equal(h.calls.length, 3, "two at a time");
  assert.equal(h.node("phase").textContent, "Part 1 of 3…");
  for (const k of [0, 1]) {
    assert.deepEqual(body(h, 1 + k).messages.map(m => m.content), [system, `${HEAD}\n${pages(...SPANS[k])}\n\n${PART(k + 1, 3, RANGES[k])}\n\n${MIND_ASK}${reply("mindmap")}`]);
    assert.deepEqual([body(h, 1 + k).max_tokens, body(h, 1 + k).response_format], [3000 + HEADROOM, { type: "json_schema", json_schema: { name: "result", strict: true, schema: SCHEMA.mindmap } }]);
  }
  h.calls[2].resolve(sse(M[1]));
  await until(() => h.calls.length === 4);
  assert.equal(body(h, 3).messages[1].content, `${HEAD}\n${pages(35, 40)}\n\n${PART(3, 3, RANGES[2])}\n\n${MIND_ASK}${reply("mindmap")}`);
  h.calls[1].resolve(sse(M[0]));
  h.calls[3].resolve(sse(M[2]));
  await until(() => h.calls.length === 5);
  assert.equal(h.node("phase").textContent, "Making the mind map from 3 parts…");
  // what the parts made in place of the survey's text, then the merge and the kind's own ask
  assert.deepEqual(body(h, 4).messages.map(m => m.content), [system, `${HEAD}\n${NOTES}`, `${MERGE}\n\n${MIND_ASK}${reply("mindmap")}`]);
  assert.deepEqual([body(h, 4).max_tokens, body(h, 4).response_format.json_schema.schema], [3000 + HEADROOM, SCHEMA.mindmap]);
  h.calls[4].resolve(sse(MERGED));
  await running;
  assert.equal(h.calls.length, 5);
  assert.equal(h.node("err").hidden, true);
  // the result in place of the old one, the older result as it was; it read all of the survey and has nothing more to offer
  const [out, older] = plain(h.run("workspace.studio.outputs"));
  assert.deepEqual([out.title, out.data, out.parts, out.read, out.values, older.id], ["Mind map · Kelder tides", JSON.parse(MERGED), { S1: { parts: 3, chars: 40078 } }, undefined, undefined, "older"]);
  assert.deepEqual(plain(h.run("[turnReadLines(workspace.studio.outputs[0]), answerSources(workspace.studio.outputs[0])]")), [[ALL], []]);
  assert.equal(h.node("studioStatus").textContent, "Made Mind map · Kelder tides from all of the sources.");
});

// Mind maps longer than the merge request holds: each part writes 90 branches of 99 characters of JSON,
// {"label":<73 characters>,"children":[]}, so its map is 32 + 100 x 90 - 1 = 9,031 characters ({"title":"Part k","branches":[]} is 32, a
// comma between branches). The lead "Made from [S1] Tide survey, part by part:\n\n" is 43 and the headings 24, 25 and 25, a blank line after the
// first two parts: sections of 9,057, 9,058 and 9,056 against the survey's room of 20,000. The shortest first, each to an equal share of what
// is left, its last branches out until its map fits (m branches take 31 + 100m): part 3 gets 19,957 / 3 = 6,652, less 25: 65 branches (6,531),
// section 6,556; part 1 gets 13,401 / 2 = 6,700, less 26: 66 branches (6,631), section 6,657; part 2 gets 6,744, less 27: 66 branches.
test("mind maps longer than the merge request holds are cut part by part, each to the branches that fit", async () => {
  const branch = (k, j) => { const label = `Part ${k} branch ${String(j).padStart(2, "0")} `; return { label: label + "x".repeat(73 - label.length), children: [] }; };
  const map = (k, m) => JSON.stringify({ title: `Part ${k}`, branches: Array.from({ length: m }, (_, j) => branch(k, j + 1)) });
  const h = await made(), running = press(h);
  await until(() => h.calls.length === 4);
  for (let k = 0; k < 3; k++) h.calls[1 + k].resolve(sse(map(k + 1, 90)));
  await until(() => h.calls.length === 5);
  assert.equal(map(1, 90).length, 9031);
  assert.equal(body(h, 4).messages[1].content, `${HEAD}\nMade from [S1] Tide survey, part by part:\n\n${RANGES.map((range, k) => `### Part ${k + 1}: ${range}\n\n${map(k + 1, [66, 66, 65][k])}`).join("\n\n")}`);
  h.calls[4].resolve(sse(MERGED));
  await running;
  assert.deepEqual(plain(h.run("[workspace.studio.outputs[0].parts, turnReadLines(workspace.studio.outputs[0])]")), [{ S1: { parts: 3, chars: 40078 } }, [ALL]]);
});

// Twelve cards over the survey's parts of 17,034, 17,034 and 6,010 characters (40,078): 12 x 17,034 / 40,078 = 5.10 each for the first two
// and 1.80 for the last, rounded down 5, 5 and 1; the one card left goes to the largest remainder, the last part's: 5, 5 and 2
test("flashcards from all of it: each part is asked for its share of the cards, and the cards are put together in code, a repeat left out", async () => {
  const h = await made({ kind: "flashcards" });
  assert.deepEqual(plain(h.run("makeOffer(workspace.studio.outputs[0])")), { requests: 3, label: "Make from all of it (3 more requests)" });
  const running = press(h);
  await until(() => h.calls.length === 4);
  const ask = n => `Make ${n} study flashcards from the sources. Each card tests one fact: the front is a question or a term, the back a short answer of at most two sentences, and source the ref of the source it comes from, such as S1 (an empty string when it spans several).`;
  [5, 5, 2].forEach((n, k) => assert.equal(body(h, 1 + k).messages[1].content, `${HEAD}\n${pages(...SPANS[k])}\n\n${PART(k + 1, 3, RANGES[k])}\n\n${ask(n)}${reply("flashcards")}`));
  const card = (front, back) => ({ front, back, source: "S1" }), cards = [[card("Installed?", "1911 [S1 p3]")], [card("Reading on 3 March?", "4.62 metres [S1 p26]"), card("Installed?", "1911 [S1 p3]")], [card("Highest reading?", "In 1953 [S1 p32]")]];
  cards.forEach((list, k) => h.calls[1 + k].resolve(sse(JSON.stringify({ cards: list }))));
  await running;
  assert.equal(h.calls.length, 4, "no merge request");
  assert.deepEqual(output(h).data.cards, [cards[0][0], cards[1][0], cards[2][0]]);
  assert.deepEqual([output(h).title, output(h).parts], ["Flashcards · 3 cards", { S1: { parts: 3, chars: 40078 } }]);
});

// The parts' events as a model might write them: part 2 repeats part 1's first event; part 3 has an event whose date is a phrase. In the
// order of their dates: 1911 (19110000), January 1953 (19530100), the following spring (no year: after the event before it), 12 June 1953
// (19530612), 3 March 2024 (20240303)
const EVENTS = ['{"title":"Kelder gauge","events":[{"when":"1911","what":"The gauge is installed"},{"when":"3 March 2024","what":"It reads 4.62 metres"}]}',
  '{"title":"Gauge records","events":[{"when":"12 June 1953","what":"The highest reading"},{"when":"1911","what":"The gauge is installed"}]}',
  '{"title":"","events":[{"when":"January 1953","what":"The storm surge"},{"when":"the following spring","what":"The wall is raised"}]}'];

test("a timeline from all of it is put together in code: each event once, in the order of its date, and no request after the parts", async () => {
  const h = await made({ kind: "timeline" });
  const running = press(h);
  await until(() => h.calls.length === 4);
  for (const k of [0, 1, 2]) assert.equal(body(h, 1 + k).messages[1].content, `${HEAD}\n${pages(...SPANS[k])}\n\n${PART(k + 1, 3, RANGES[k])}\n\n${TIME_ASK}${reply("timeline")}`);
  for (const k of [0, 1, 2]) h.calls[1 + k].resolve(sse(EVENTS[k]));
  await running;
  assert.equal(h.calls.length, 4, "no merge request");
  assert.deepEqual(output(h).data, { title: "Kelder gauge", events: [{ when: "1911", what: "The gauge is installed" }, { when: "January 1953", what: "The storm surge" }, { when: "the following spring", what: "The wall is raised" },
    { when: "12 June 1953", what: "The highest reading" }, { when: "3 March 2024", what: "It reads 4.62 metres" }] });
  assert.deepEqual(output(h).parts, { S1: { parts: 3, chars: 40078 } });
});

test("a table from all of it is the parts' rows in order, a row that repeats one before it left out", async () => {
  const h = await made({ kind: "table", columns: "Station\nYear: as written" });
  const running = press(h);
  await until(() => h.calls.length === 4);
  ['{"rows":[{"station":"Kelder","year":"1911"},{"station":"Rhu","year":"1950"}]}', '{"rows":[{"station":"Rhu","year":"1950"},{"station":"Tarn","year":"1961"}]}', '{"rows":[]}'].forEach((rows, k) => h.calls[1 + k].resolve(sse(rows)));
  await running;
  assert.equal(h.calls.length, 4);
  assert.deepEqual(output(h).data.cells, [["Station", "Year"], ["Kelder", "1911"], ["Rhu", "1950"], ["Tarn", "1961"]]);
  assert.equal(output(h).title, "Table · 3 rows");
});

test("events are put in the order of the dates their text names, in the forms sources write them", async () => {
  const h = await made({ kind: "timeline" });
  // keys worked out by hand: spring has no year and nothing before it (first); 1990s, 1990; March 14, 2020 and 14 March 2020, 20200314; the
  // next day, no year, after March 14, 2020; Q3 2021, 2021 alone; 2021-03-14, 20210314
  const whens = ["spring", "2021-03-14", "March 14, 2020", "the next day", "14 March 2020", "1990s", "Q3 2021"];
  assert.deepEqual(plain(h.run(`whenSorted(${JSON.stringify(whens.map(when => ({ when, what: when })))}).map(e => e.when)`)), ["spring", "1990s", "March 14, 2020", "the next day", "14 March 2020", "Q3 2021", "2021-03-14"]);
});

test("a source of the workspace that fits is read as a part of its own, named whole", async () => {
  const h = await made({ kind: "timeline", sources: [survey(), memo()] });
  // the limit of 20,000 is shared: the memo goes whole, the survey gets the rest, 19,948 characters
  assert.deepEqual(output(h).read, { S1: [[0, 20000 - MEMO.length]] });
  assert.deepEqual(plain(h.run("makeOffer(workspace.studio.outputs[0])")), { requests: 4, label: "Make from all of it (4 more requests)" });
  const running = press(h);
  await until(() => h.calls.length === 4);
  const part = (k, range) => `This is ${k ? `part ${k} of 3 of [S1]` : "[S2]"} (${range}). The sources are read in 4 requests, a part in each, and what they give is put together into one result: make this part's share of it from this part alone.`;
  assert.equal(body(h, 1).messages[1].content, `${HEAD}\n${pages(1, 17)}\n\n${part(1, RANGES[0])}\n\n${TIME_ASK}${reply("timeline")}`);
  for (const k of [1, 2, 3]) h.calls[k].resolve(sse(EVENTS[k - 1]));
  await until(() => h.calls.length === 5); // three at a time
  assert.equal(body(h, 4).messages[1].content, `${MEMO_HEAD}\n${MEMO}\n\n${part(0, `characters 1–${MEMO.length}`)}\n\n${TIME_ASK}${reply("timeline")}`);
  h.calls[4].resolve(sse('{"title":"Harbour","events":[{"when":"1953","what":"The wall is raised"}]}'));
  await running;
  assert.deepEqual(output(h).parts, { S1: { parts: 3, chars: 40078 } }, "a source read whole in one part has no line, as under an answer");
  assert.equal(output(h).data.events.length, 6);
});

test("Stop during a run cancels every request of it and leaves the result as it was", async () => {
  const h = await made();
  const before = output(h), running = press(h);
  await until(() => h.calls.length === 4);
  h.calls[1].resolve(sse(M[0]));
  await tick();
  h.run("aborter.abort()");
  await running;
  assert.deepEqual(h.calls.slice(1).map(c => c.signal.aborted), [false, true, true]);
  await tick();
  assert.equal(h.calls.length, 4, "no merge request");
  assert.deepEqual(output(h), before);
  assert.equal(h.node("err").hidden, true);
});

test("a part that fails is asked once more, then fails the run with its message; the merge is asked once more, then the result stays", async () => {
  const h = await made();
  const running = press(h);
  await until(() => h.calls.length === 4);
  h.calls[2].resolve(FAILED());
  await until(() => h.calls.length === 5);
  assert.equal(h.node("phase").textContent, "Part 2 of 3 failed: asking once more…");
  assert.equal(body(h, 4).messages[1].content, body(h, 2).messages[1].content, "the same part again");
  h.calls[4].resolve(FAILED());
  await running;
  assert.equal(h.node("err").textContent, 'Part 2 of 3: 500: {"error":{"message":"upstream exploded"}}');
  assert.deepEqual(output(h).read, { S1: [[0, 20000]] }, "the result is the one made from the beginning");
  const twice = await made(), before = output(twice), again = press(twice);
  await until(() => twice.calls.length === 4);
  for (const k of [0, 1, 2]) twice.calls[1 + k].resolve(sse(M[k]));
  await until(() => twice.calls.length === 5);
  twice.calls[4].resolve(FAILED());
  await until(() => twice.calls.length === 6);
  assert.equal(twice.node("phase").textContent, "Making the mind map from the parts failed: asking once more…");
  twice.calls[5].resolve(FAILED());
  await again;
  assert.equal(twice.node("err").textContent, '500: {"error":{"message":"upstream exploded"}}');
  assert.deepEqual(output(twice), before);
});

test("a Local-only workspace with a hosted model selected is refused before any part is sent; a run that needs more requests than promised sends none", async () => {
  const h = await made();
  assert.equal(await h.run("makeInParts(workspace.studio.outputs[0], new AbortController().signal, 3)"), false, "three parts and the merge are four");
  assert.equal(h.calls.length, 1);
  await h.run(`(async () => { const zai = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI" }); await saveCfg({ connections: [...cfg.connections, zai] });
    await selectModel(zai.id, "glm-5.4"); await saveCfg({ maxChars: 20000, workspaceChars: 20000 }); })()`);
  h.run("workspace.localOnly = true");
  await press(h);
  assert.equal(h.calls.length, 1, "only the result's own request");
  assert.equal(h.node("err").textContent, "Part 1 of 3: This workspace is local-only, and Z.AI is not on this machine or network. Choose a local model.");
  assert.deepEqual(output(h).read, { S1: [[0, 20000]] });
});

test("what a result read is saved, restored, exported and imported with it; a file's record of it is checked", async () => {
  const h = await made({ stored: { rememberHistory: true } });
  await h.run("historyWrites");
  assert.deepEqual(plain(await h.run('storeHistory("get", "ws")')).studio.outputs[0].read, { S1: [[0, 20000]] });
  await h.run('newWorkspace(); restoreConversation("ws")');
  assert.deepEqual(plain(h.run("[turnReadLines(workspace.studio.outputs[0]), workspace.studio.outputs[0].values]")), [[READ], { focus: "" }]);
  const file = await h.run('portableValue(workspaceSnapshot()).then(data => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: data }))');
  await h.run(`importWorkspace(${JSON.stringify(file)})`);
  assert.deepEqual(plain(h.run("[workspace.studio.outputs[0].read, workspace.studio.outputs[0].values, makeOffer(workspace.studio.outputs[0]).requests]")), [{ S1: [[0, 20000]] }, { focus: "" }, 4]);
  const edited = edit => { const bundle = JSON.parse(file); edit(bundle.workspace.studio.outputs[0]); return JSON.stringify(bundle); };
  for (const [what, edit] of [["stretches that run backwards", o => { o.read = { S1: [[5, 2]] }; }], ["a ref that is no source's", o => { o.read = { x1: [[0, 5]] }; }],
    ["what it read without what the form asked", o => { delete o.values; }], ["a focus that is not text", o => { o.values.focus = 7; }], ["41 cards", o => { o.values.count = 41; }],
    ["columns that make no table", o => { o.kind = "table"; o.data = { cells: [["A"], ["1"]] }; o.values = { focus: "", columns: " " }; }],
    ["thirteen parts", o => { o.parts = { S1: { parts: 13, chars: 1 } }; }], ["parts without their characters", o => { o.parts = { S1: { parts: 3 } }; }]]) {
    assert.equal(await h.run(`importWorkspace(${JSON.stringify(edited(edit))}).then(() => "imported", e => e.message)`), "Invalid Studio results.", what);
  }
  assert.equal(await h.run(`importWorkspace(${JSON.stringify(edited(o => { delete o.read; delete o.values; o.parts = { S1: { parts: 3, chars: 40078 } }; }))}).then(() => "imported")`), "imported");
  assert.deepEqual(plain(h.run("turnReadLines(workspace.studio.outputs[0])")), [ALL]);
});
