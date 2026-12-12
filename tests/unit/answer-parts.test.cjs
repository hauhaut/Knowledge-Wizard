// Answer from all of it: under the last answer whose request cut a source, the source is read in parts (parts.js), a request per part
// for what it holds on the question, then one that answers from those notes. Every expected value is worked out here from the test's
// own source: where its pages start, the parts of at most 90% of the character limit they make, and so the requests a run takes; the
// instructions are the texts of the design, written out in full. Nothing expected is read from the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const until = async pred => { for (let i = 0; !pred(); i++) { if (i > 4000) throw new Error("timeout"); await tick(); } };
const sse = (content, finish_reason = "stop") => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\ndata: [DONE]\n\n`);
const FAILED = () => new Response('{"error":{"message":"upstream exploded"}}', { status: 500 });
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const plain = value => JSON.parse(JSON.stringify(value));

// The tide survey of tests/unit/cut-passages.test.cjs: 40 pages of 1,000 characters, page k from (k - 1) x 1,002, 40,078 in all. With a
// character limit of 20,000 a question carries part of it, and a part takes 18,000: seventeen pages and their blank lines (17,034) fit
// and eighteen (18,036) do not, so the parts are pages 1-17, 18-34 and 35-40 (6,010 characters), and the run is 3 + 1 requests.
const FACTS = { 3: "The Kelder tide gauge was installed in 1911.", 26: "The tide gauge at Kelder read 4.62 metres on 3 March.", 32: "Kelder tide records show the highest reading in 1953." };
const P = Array.from({ length: 40 }, (_, i) => FACTS[i + 1] ? FACTS[i + 1] + " " + exactly(1000 - FACTS[i + 1].length - 1, `Survey page ${i + 1} line`) : exactly(1000, `Survey page ${i + 1} line`));
const survey = (fields = {}) => ({ id: "survey", ref: "S1", title: "Tide survey", url: "https://example.test/survey.pdf", kind: "pdf", status: "loaded", text: P.join("\n\n"), totalChars: 40078,
  pages: P.map((text, i) => ({ number: i + 1, start: i * 1002, text })), pagesRead: 40, totalPages: 40, ...fields });
const HEAD = "[S1] Tide survey\nType: pdf\nURL: https://example.test/survey.pdf", QUESTION = "List every reading of the Kelder tide gauge.";
const pages = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => `[S1 p${a + i}]\n${P[a + i - 1]}`).join("\n\n");
const PART = (k, range, form) => `This is part ${k} of 3 of [S1] (${range}). Write the notes an answer to the question below will be made from: everything this part says that bears on it, one line each, each with its citation as the text gives it (${form}). If it says nothing that bears on it, write only: Nothing on this. No introduction, no conclusion, no drawing.\n\nQuestion: ${QUESTION}`;
const NOTES = ["- Installed in 1911 [S1 p3]", "- Read 4.62 metres on 3 March [S1 p26]\n- Highest reading in 1953 [S1 p32]", "Nothing on this."];
const RANGES = ["pages 1–17", "pages 18–34", "pages 35–40"];
const BLOCK = `Notes on the 3 parts of [S1] Tide survey that bear on the question, in order. They stand for all of its text; keep their citations.\n\n${RANGES.map((r, k) => `### Part ${k + 1}: ${r}\n\n${NOTES[k]}`).join("\n\n")}`;
const FINAL = "Three readings: installed in 1911 [S1 p3], 4.62 metres on 3 March [S1 p26], the highest in 1953 [S1 p32].";

// the survey in a workspace, and a question whose request cut it, answered from its beginning and passages
async function setup({ stored = {}, concurrency = 3, source = survey(), answer = "It read 4.62 metres [S1 p26]." } = {}) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off", ...stored } });
  await h.run("init()");
  await h.run(`saveCfg({ maxChars: 20000, workspaceChars: 20000, concurrency: ${concurrency} })`);
  h.ctx.src = source;
  h.run("workspace = { id: 'ws', sources: [src], nextRef: 1, multi: true }; conversationSource = src; conversationTurns = []; chatMessages = []; copyLog = []");
  h.node("chatInput").value = QUESTION;
  const asked = h.run("sendFollowUp()");
  await until(() => h.calls.length === 1);
  h.calls[0].resolve(sse(answer));
  await asked;
  return h;
}
// presses the offer as the footer does: the run, as the one request in flight, promising the requests the offer named
const press = h => h.run("asRequest(signal => answerInParts(conversationTurns.at(-1), turnBox.get(conversationTurns.at(-1)).a, signal, answerOffer(answerSources(conversationTurns.at(-1))).requests))");
const body = (h, i) => h.calls[i].body;

test("a run: a request per part for its notes on the question, as many at once as the concurrency setting, then one that answers from the notes", async () => {
  const h = await setup({ concurrency: 2 });
  assert.deepEqual(plain(h.run("conversationTurns[0].read")).S1[0], [0, 13912], "the question's request cut the survey");
  assert.deepEqual(plain(h.run("answerOffer(answerSources(conversationTurns[0]))")), { requests: 4, label: "Answer from all of it (4 more requests)" });
  const headroom = h.run("reasoningHeadroom(cfg.selection)"), system = body(h, 0).messages[0].content;
  const running = press(h);
  await until(() => h.calls.length === 3);
  await tick();
  assert.equal(h.calls.length, 3, "two at a time");
  assert.equal(h.node("phase").textContent, "Part 1 of 3…");
  for (const k of [0, 1]) {
    assert.equal(body(h, 1 + k).messages[0].content, system, "the system message of every request about the sources");
    assert.equal(body(h, 1 + k).messages[1].content, `${HEAD}\n${pages(17 * k + 1, 17 * k + 17)}\n\n${PART(k + 1, RANGES[k], `[S1 p${17 * k + 1}]`)}`);
    // the notes of all three parts fit the 20,000 characters the answer's request gives the survey: 20,000 / 3 parts / 3 characters a token
    assert.equal(body(h, 1 + k).max_tokens, 2222 + headroom);
  }
  h.calls[2].resolve(sse(NOTES[1]));
  await until(() => h.calls.length === 4);
  assert.equal(body(h, 3).messages[1].content, `${HEAD}\n${pages(35, 40)}\n\n${PART(3, RANGES[2], "[S1 p35]")}`);
  h.calls[1].resolve(sse(NOTES[0]));
  await tick();
  assert.equal(h.calls.length, 4, "the answer waits for every part");
  h.calls[3].resolve(sse(NOTES[2]));
  await until(() => h.calls.length === 5);
  assert.equal(h.node("phase").textContent, "Answering from the notes of 3 parts…");
  // the notes in place of the survey's text, then the question; the turn is not in its own conversation
  assert.deepEqual(body(h, 4).messages.map(m => m.content), [system, `${HEAD}\n${BLOCK}`, QUESTION]);
  assert.equal(body(h, 4).max_tokens, 5000 + headroom);
  h.calls[4].resolve(sse(FINAL));
  await running;
  assert.equal(h.calls.length, 5);
  assert.deepEqual(plain(h.run("({ answer: conversationTurns[0].answer, parts: conversationTurns[0].parts, read: conversationTurns[0].read ?? null, turns: conversationTurns.length })")),
    { answer: FINAL, parts: { S1: { parts: 3, chars: 40078, notes: BLOCK } }, read: null, turns: 1 });
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: all 40 pages, in 3 parts"]);
  assert.deepEqual(plain(h.run("answerSources(conversationTurns[0])")), [], "nothing left to offer");
  assert.equal(h.node("err").hidden, true);
  // its citations are checked against the survey's own pages, all of which the notes were made from
  assert.equal(h.run("sentOf({ kwTurn: conversationTurns[0] }, src)"), undefined);
});

// Notes longer than the request has room for: each part writes 100 notes of 99 characters, 9,999 characters with
// the line breaks. Around them: the lead of 133 characters and the headings "### Part 1: pages 1–17\n\n" (24), "### Part 2: pages 18–34\n\n" and
// "### Part 3: pages 35–40\n\n" (25), a blank line after the first two parts. A part's section is its heading, its notes and that blank line:
// 10,025, 10,026 and 10,024 characters. Cut to a room of R, the shortest first, each to an equal share of what is left, keeping whole notes
// (k notes take 100k - 1 characters): part 3 gets (R - 133) / 3, part 1 half of what is left, part 2 the rest.
const noteLine = (k, j) => { const head = `- Part ${k} note ${String(j).padStart(3, "0")}: `, cite = ` [S1 p${[1, 18, 35][k - 1]}]`; return head + "x".repeat(99 - head.length - cite.length) + cite; };
const LONG = [1, 2, 3].map(k => Array.from({ length: 100 }, (_, j) => noteLine(k, j + 1)));
const longBlock = kept => `Notes on the 3 parts of [S1] Tide survey that bear on the question, in order. They stand for all of its text; keep their citations.\n\n${RANGES.map((r, k) => `### Part ${k + 1}: ${r}\n\n${LONG[k].slice(0, kept[k]).join("\n")}`).join("\n\n")}`;

// R = 20,000, the survey's room: part 3 gets 19,867 / 3 = 6,622, less its heading 6,597: 65 notes (6,499), its section 6,524. Part 1 gets
// 13,343 / 2 = 6,671, less its heading and blank line 6,645: 66 notes (6,599), its section 6,625. Part 2 gets 6,718, less 27 is 6,691: 66 notes.
test("notes longer than the answer's request holds are cut part by part, and the answer's citations are still checked against the source", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 4);
  for (let k = 0; k < 3; k++) h.calls[1 + k].resolve(sse(LONG[k].join("\n")));
  await until(() => h.calls.length === 5);
  assert.equal(body(h, 4).messages[1].content, `${HEAD}\n${longBlock([66, 66, 65])}`, "every part keeps its share, and nothing is cut from the end");
  h.calls[4].resolve(sse(FINAL));
  await running;
  assert.deepEqual(plain(h.run("({ parts: conversationTurns[0].parts, read: conversationTurns[0].read ?? null })")), { parts: { S1: { parts: 3, chars: 40078, notes: longBlock([100, 100, 100]) } }, read: null });
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: all 40 pages, in 3 parts"]);
  assert.deepEqual(plain(h.run("answerSources(conversationTurns[0])")), [], "nothing left to offer");
  assert.equal(h.run("sentOf({ kwTurn: conversationTurns[0] }, src)"), undefined, "pages 26 and 32 are checked against their text");
});

// A summary made in parts asks for itself from the notes (parts.js partsRequest). Asked again with less room, after a server refused it
// as too long, its notes are cut the same way, part by part, not from their end: the same three parts in a room of 20,000 keep 66, 66
// and 65 notes, whole, and the request says nothing was cut.
test("a summary's notes asked for in less room keep every part's share, not the first parts alone", async () => {
  const h = await setup();
  h.ctx.notes = longBlock([100, 100, 100]);
  const content = plain(h.run("partsRequest({ ...src, partsNotes: notes }, 20000)")).messages[1].content;
  assert.ok(content.includes(longBlock([66, 66, 65]) + "\n\n"), content.slice(-300));
  assert.equal(content.includes("[Source truncated"), false);
});

// A memo of 6,000 characters goes whole beside the survey, so the notes get 20,000 - 6,000 = 14,000: the parts are
// asked for 14,000 / 3 / 3 = 1,555 tokens each. Cut to R = 14,000: part 3 gets 13,867 / 3 = 4,622, less 25: 45 notes (4,499), section 4,524;
// part 1 gets 9,343 / 2 = 4,671, less 26: 46 notes, section 4,625; part 2 gets 4,718, less 27: 46 notes. The memo stays whole.
test("the notes get the room the answer's request leaves beside the other sources it carries", async () => {
  const memo = { id: "memo", ref: "S2", title: "Short memo", url: "https://example.test/memo.txt", kind: "file", status: "loaded", text: exactly(6000, "Memo line about the harbour office") };
  const h = await setup();
  h.ctx.memo = memo;
  h.run("workspace.sources.push(memo); workspace.nextRef = 2; conversationTurns = []");
  h.node("chatInput").value = QUESTION;
  const asked = h.run("sendFollowUp()");
  await until(() => h.calls.length === 2);
  h.calls[1].resolve(sse("It read 4.62 metres [S1 p26]."));
  await asked;
  assert.deepEqual(Object.keys(plain(h.run("conversationTurns[0].read"))), ["S1"], "the memo went whole");
  const headroom = h.run("reasoningHeadroom(cfg.selection)"), running = press(h);
  await until(() => h.calls.length === 5);
  assert.deepEqual([2, 3, 4].map(i => body(h, i).max_tokens), Array(3).fill(1555 + headroom));
  for (let k = 0; k < 3; k++) h.calls[2 + k].resolve(sse(LONG[k].join("\n")));
  await until(() => h.calls.length === 6);
  assert.equal(body(h, 5).messages[1].content, `${HEAD}\n${longBlock([46, 46, 45])}\n\n---\n\n[S2] Short memo\nType: file\nURL: https://example.test/memo.txt\n${memo.text}`);
  h.calls[5].resolve(sse(FINAL));
  await running;
  assert.deepEqual(plain(h.run("[conversationTurns[0].read ?? null, turnReadLines(conversationTurns[0])]")), [null, ["[S1] Read: all 40 pages, in 3 parts"]]);
});

// Two sources cut by one question: the survey and a memo of 25 paragraphs of 1,000 characters (25,048 in all), sharing the limit of 20,000.
// A part is still 18,000 of each: the memo's are paragraphs 1-17 (to 17,034, after the blank line) and 18-25, so the run is 3 + 2 parts and
// one answer, 6 requests, the parts numbered over the run and each instruction over its own source; the notes of all five fit 20,000
// characters: 20,000 / 5 / 3 = 1,333 tokens each.
const MEMO = Array.from({ length: 25 }, (_, i) => exactly(1000, `Memo paragraph ${i + 1} text`)).join("\n\n");
test("a run over two sources the question's request cut reads both in parts and answers from the notes of both", async () => {
  const memo = { id: "memo", ref: "S2", title: "Tide memo", url: "https://example.test/memo.docx", kind: "document", format: "docx", status: "loaded", text: MEMO };
  const h = await setup();
  h.ctx.memo = memo;
  h.run("workspace.sources.push(memo); workspace.nextRef = 2; conversationTurns = []");
  h.node("chatInput").value = QUESTION;
  const asked = h.run("sendFollowUp()");
  await until(() => h.calls.length === 2);
  h.calls[1].resolve(sse("It read 4.62 metres [S1 p26]."));
  await asked;
  assert.deepEqual(Object.keys(plain(h.run("conversationTurns[0].read"))), ["S1", "S2"], "the request cut both");
  assert.deepEqual(plain(h.run("answerOffer(answerSources(conversationTurns[0]))")), { requests: 6, label: "Answer from all of it (6 more requests)" });
  const headroom = h.run("reasoningHeadroom(cfg.selection)"), running = press(h);
  await until(() => h.calls.length === 5);
  assert.equal(h.node("phase").textContent, "Part 1 of 5…");
  for (const k of [0, 1, 2]) h.calls[2 + k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 7);
  const memoHead = "[S2] Tide memo\nType: document (docx)\nURL: https://example.test/memo.docx";
  const memoPart = (k, range) => `This is part ${k} of 2 of [S2] (${range}). Write the notes an answer to the question below will be made from: everything this part says that bears on it, one line each, each with its citation as the text gives it ([S2]). If it says nothing that bears on it, write only: Nothing on this. No introduction, no conclusion, no drawing.\n\nQuestion: ${QUESTION}`;
  assert.equal(body(h, 5).messages[1].content, `${memoHead}\n${MEMO.slice(0, 17034)}\n\n${memoPart(1, "characters 1–17,034")}`);
  assert.equal(body(h, 6).messages[1].content, `${memoHead}\n${MEMO.slice(17034)}\n\n${memoPart(2, "characters 17,035–25,048")}`);
  assert.deepEqual([2, 3, 4, 5, 6].map(i => body(h, i).max_tokens), Array(5).fill(1333 + headroom));
  h.calls[5].resolve(sse("Nothing on this.")); h.calls[6].resolve(sse("Nothing on this."));
  await until(() => h.calls.length === 8);
  assert.equal(h.node("phase").textContent, "Answering from the notes of 5 parts…");
  const memoBlock = "Notes on the 2 parts of [S2] Tide memo that bear on the question, in order. They stand for all of its text; keep their citations.\n\n### Part 1: characters 1–17,034\n\nNothing on this.\n\n### Part 2: characters 17,035–25,048\n\nNothing on this.";
  assert.deepEqual(body(h, 7).messages.slice(1).map(m => m.content), [`${HEAD}\n${BLOCK}\n\n---\n\n${memoHead}\n${memoBlock}`, QUESTION]);
  h.calls[7].resolve(sse(FINAL));
  await running;
  assert.deepEqual(plain(h.run("conversationTurns[0].parts")), { S1: { parts: 3, chars: 40078, notes: BLOCK }, S2: { parts: 2, chars: 25048, notes: memoBlock } });
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: all 40 pages, in 3 parts", "[S2] Read: all 25,048 characters, in 2 parts"]);
});

// The button says what its requests cost, as Summarize all of it does: billed on a hosted API, counted against a plan on a subscription
test("the button says what a run costs, and is offered only under the last answer, while a source its request cut is left", async () => {
  const h = await setup();
  const offered = (kind, base, name) => h.run(`(async () => { const c = newConnection(${JSON.stringify(kind)}, ${JSON.stringify(base)}, { name: ${JSON.stringify(name)} });
    await saveCfg({ connections: [...cfg.connections, c] }); await selectModel(c.id, "m"); await saveCfg({ maxChars: 20000, workspaceChars: 20000 }); return answerOffer(answerSources(conversationTurns[0])).label; })()`);
  assert.equal(await offered("zai", "https://api.z.ai/api/paas/v4", "Z.AI API"), "Answer from all of it (4 more requests to Z.AI API, each billed)");
  assert.equal(await offered("zai", "https://api.z.ai/api/coding/paas/v4", "Z.AI Coding Plan"), "Answer from all of it (4 more requests to Z.AI Coding Plan, each counted against your plan)");
  // a source ticked off, or gone, is not read
  h.run("src.included = false");
  assert.deepEqual(plain(h.run("answerSources(conversationTurns[0])")), []);
  h.run("src.included = true; workspace.sources = []");
  assert.deepEqual(plain(h.run("answerSources(conversationTurns[0])")), []);
});

test("thirteen parts are refused with the requests they would take; a source whose whole text is not held says what to do instead", async () => {
  // a limit of 2,000 makes parts of 1,800: the survey's pages of 1,000 fill one each, 40 parts
  const h = await setup();
  await h.run("saveCfg({ maxChars: 2000, workspaceChars: 2000 })");
  assert.deepEqual(plain(h.run("answerOffer(answerSources(conversationTurns[0]))")), { why: "This source is too long to read in parts: it would take 41 requests." });
  // the survey's reader kept 40,078 of 90,000 characters, and its file is not kept
  await h.run("saveCfg({ maxChars: 20000, workspaceChars: 20000 })");
  h.run("src.totalChars = 90000");
  assert.deepEqual(plain(h.run("answerOffer(answerSources(conversationTurns[0]))")), { why: "The rest of this PDF cannot be read: its file is not kept here. To read all of it in parts, remove the PDF from the workspace and add it again." });
});

test("Stop during a run cancels every request of it and leaves the answer as it was", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 4);
  h.calls[1].resolve(sse(NOTES[0]));
  await tick();
  h.run("aborter.abort()");
  await running;
  assert.deepEqual(h.calls.slice(1).map(c => c.signal.aborted), [false, true, true]);
  await tick();
  assert.equal(h.calls.length, 4, "no answer request");
  assert.deepEqual(plain(h.run("({ answer: conversationTurns[0].answer, parts: conversationTurns[0].parts ?? null, turns: conversationTurns.length })")), { answer: "It read 4.62 metres [S1 p26].", parts: null, turns: 1 });
  assert.equal(h.node("err").hidden, true);
});

test("a part that fails is asked once more, then fails the run with its message; the answer from the notes is asked once more, then the answer is put back", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 4);
  h.calls[2].resolve(FAILED());
  await until(() => h.calls.length === 5);
  assert.equal(h.node("phase").textContent, "Part 2 of 3 failed: asking once more…");
  assert.equal(body(h, 4).messages[1].content, body(h, 2).messages[1].content, "the same part again");
  h.calls[4].resolve(FAILED());
  await running;
  assert.equal(h.node("err").textContent, 'Part 2 of 3: 500: {"error":{"message":"upstream exploded"}}');
  assert.equal(h.run("conversationTurns[0].answer"), "It read 4.62 metres [S1 p26].");
  const twice = await setup(), again = press(twice);
  await until(() => twice.calls.length === 4);
  for (let k = 0; k < 3; k++) twice.calls[1 + k].resolve(sse(NOTES[k]));
  await until(() => twice.calls.length === 5);
  twice.calls[4].resolve(FAILED());
  await until(() => twice.calls.length === 6);
  assert.equal(twice.node("phase").textContent, "The answer from the notes failed: asking once more…");
  twice.calls[5].resolve(FAILED());
  await again;
  assert.deepEqual(plain(twice.run("({ answer: conversationTurns[0].answer, parts: conversationTurns[0].parts ?? null, turns: conversationTurns.length, shown: turnBox.get(conversationTurns[0]).a.kwMd })")),
    { answer: "It read 4.62 metres [S1 p26].", parts: null, turns: 1, shown: "It read 4.62 metres [S1 p26]." });
});

test("a Local-only workspace with a hosted model selected is refused before any part is sent", async () => {
  const h = await setup();
  await h.run(`(async () => { const zai = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI" }); await saveCfg({ connections: [...cfg.connections, zai] });
    await selectModel(zai.id, "glm-5.4"); await saveCfg({ maxChars: 20000, workspaceChars: 20000 }); })()`);
  h.run("workspace.localOnly = true");
  await press(h);
  assert.equal(h.calls.length, 1, "only the question's own request");
  assert.equal(h.node("err").textContent, "Part 1 of 3: This workspace is local-only, and Z.AI is not on this machine or network. Choose a local model.");
  assert.equal(h.run("conversationTurns[0].parts"), undefined);
});

test("a run that would take more requests than the button promised starts nothing; Continue and Regenerate answer from the notes", async () => {
  const h = await setup();
  // the survey takes 3 + 1 requests; a button that said 3 (its count made before a change of model or of what a PDF holds) sends none
  assert.equal(await h.run("answerInParts(conversationTurns[0], turnBox.get(conversationTurns[0]).a, new AbortController().signal, 3)"), false);
  assert.equal(h.calls.length, 1);
  const running = press(h);
  await until(() => h.calls.length === 4);
  for (let k = 0; k < 3; k++) h.calls[1 + k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 5);
  // cut off at the answer limit: Continue shows the model the answer without its last word, which may be cut in two
  h.calls[4].resolve(sse("Three readings: installed in 1911 [S1 p3], and", "length"));
  await running;
  const going = h.run("continueAnswer(turnBox.get(conversationTurns[0]).a)");
  await until(() => h.calls.length === 6);
  assert.deepEqual(body(h, 5).messages.slice(1).map(m => m.content), [`${HEAD}\n${BLOCK}`, QUESTION, "Three readings: installed in 1911 [S1 p3], ", "Your previous answer was cut off at the length limit. Continue it exactly where it stopped. Do not repeat anything already written and do not add a preface."]);
  h.calls[5].resolve(sse("4.62 metres [S1 p26]."));
  await going;
  assert.equal(h.run("conversationTurns[0].answer"), "Three readings: installed in 1911 [S1 p3], 4.62 metres [S1 p26].");
  const regenerated = h.run("regenerateLast()");
  await until(() => h.calls.length === 7);
  assert.deepEqual(body(h, 6).messages.slice(1).map(m => m.content), [`${HEAD}\n${BLOCK}`, QUESTION]);
  h.calls[6].resolve(sse(FINAL));
  await regenerated;
  assert.deepEqual(plain(h.run("[conversationTurns[0].answer, conversationTurns[0].parts.S1.parts, turnReadLines(conversationTurns[0])]")), [FINAL, 3, ["[S1] Read: all 40 pages, in 3 parts"]]);
});

// Three parts and the answer from their notes are four requests, each reporting its own tokens and cost: 1,000 + 1,100 + 1,200 + 600 = 3,900
// in, 50 + 60 + 70 + 200 = 380 out, $0.25 + $0.50 + $0.125 + $0.125 = $1.00
test("the tokens and cost under an answer made in parts are those of every request of the run", async () => {
  const h = await setup();
  const reply = (content, prompt_tokens, completion_tokens, cost) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }], usage: { prompt_tokens, completion_tokens, cost } })}\n\ndata: [DONE]\n\n`);
  const running = press(h);
  await until(() => h.calls.length === 4);
  h.calls[1].resolve(reply(NOTES[0], 1000, 50, 0.25)); h.calls[2].resolve(reply(NOTES[1], 1100, 60, 0.5)); h.calls[3].resolve(reply(NOTES[2], 1200, 70, 0.125));
  await until(() => h.calls.length === 5);
  h.calls[4].resolve(reply(FINAL, 600, 200, 0.125));
  await running;
  assert.deepEqual(plain(h.run("(({ input, output, cost }) => ({ input, output, cost }))(conversationTurns[0].usage)")), { input: 3900, output: 380, cost: 1 });
});

test("the answer is saved, restored, exported and imported with its parts; a file's record of them is checked", async () => {
  const h = await setup({ stored: { rememberHistory: true } });
  const running = press(h);
  await until(() => h.calls.length === 4);
  for (let k = 0; k < 3; k++) h.calls[1 + k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 5);
  h.calls[4].resolve(sse(FINAL));
  await running;
  await h.run("historyWrites");
  assert.deepEqual(plain(await h.run('storeHistory("get", "ws")')).turns[0].parts, { S1: { parts: 3, chars: 40078, notes: BLOCK } });
  await h.run('newWorkspace(); restoreConversation("ws")');
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: all 40 pages, in 3 parts"]);
  const file = await h.run('portableValue(workspaceSnapshot()).then(data => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: data }))');
  await h.run(`importWorkspace(${JSON.stringify(file)})`);
  assert.deepEqual(plain(h.run("conversationTurns[0].parts")), { S1: { parts: 3, chars: 40078, notes: BLOCK } });
  for (const parts of [{ S1: { parts: 13, chars: 1, notes: "n" } }, { S1: { parts: 0, chars: 1, notes: "n" } }, { S1: { parts: 2.5, chars: 1, notes: "n" } }, { S1: { parts: 3, chars: -1, notes: "n" } },
    { S1: { parts: 3, chars: 1, notes: 7 } }, { S1: { parts: 3, chars: 1 } }, { x: { parts: 3, chars: 1, notes: "n" } }, { S1: 3 }, [3], "S1"]) {
    const bundle = JSON.parse(file);
    bundle.workspace.turns[0].parts = parts;
    await assert.rejects(h.run(`importWorkspace(${JSON.stringify(JSON.stringify(bundle))})`), /Invalid conversation\./, JSON.stringify(parts));
  }
});
