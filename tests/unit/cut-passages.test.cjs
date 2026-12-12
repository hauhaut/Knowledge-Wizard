// A question over a source too long for its request: the request carries the source's beginning and, from the rest, the passages
// that bear on the question (source-tools.js sourcePassages), and the turn records the stretches it carried. Every expected value is
// worked out here from the test's own sources: where their pages and paragraphs start, the parts of at most 4,000 characters they make,
// which of those hold the question's words, and so what the request carries; the texts it writes are typed out in full. Nothing
// expected is read from the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const until = async pred => { for (let i = 0; !pred(); i++) { if (i > 4000) throw new Error("timeout"); await tick(); } };
const sse = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);
const call = (name, args) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: "tool_calls" }] })}\n\ndata: [DONE]\n\n`);
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const plain = value => JSON.parse(JSON.stringify(value));

// The tide survey: 40 pages of exactly 1,000 characters, page k starting at (k - 1) x 1,002, 40,078 characters in all. Parts of at most
// 4,000 characters end where pages do: three pages and the blank line after them (3,006) fit and four (4,008) do not, so part j (from
// 0) is pages 3j + 1 to 3j + 3, from 3,006j to where its third page ends, 3,006j + 3,004. The question's words (Kelder, tide, gauge,
// read) are on page 3 (part 0), page 26 (part 8: 24,048 to 27,052) and page 32 (part 10: 30,060 to 33,064), and nowhere else; page
// 13 (part 4: 12,024 to 15,028) holds the dredging figure.
const FACTS = { 3: "The Kelder tide gauge was installed in 1911.", 13: "Dredging moved 12,000 tonnes of silt.", 26: "The tide gauge at Kelder read 4.62 metres on 3 March.", 32: "Kelder tide records show the highest reading in 1953." };
const P = Array.from({ length: 40 }, (_, i) => FACTS[i + 1] ? FACTS[i + 1] + " " + exactly(1000 - FACTS[i + 1].length - 1, `Survey page ${i + 1} line`) : exactly(1000, `Survey page ${i + 1} line`));
const TEXT = P.join("\n\n");
const survey = (fields = {}) => ({ id: "survey", ref: "S1", title: "Tide survey", url: "https://example.test/survey.pdf", kind: "pdf", status: "loaded", text: TEXT, totalChars: TEXT.length,
  pages: P.map((text, i) => ({ number: i + 1, start: i * 1002, text })), pagesRead: 40, totalPages: 40, ...fields });
// the same text as a document without pages: its paragraphs end where the survey's pages do
const memo = (fields = {}) => ({ id: "memo", ref: "S1", title: "Tide memo", url: "https://example.test/memo.docx", kind: "document", format: "docx", status: "loaded", text: TEXT, totalChars: TEXT.length, ...fields });
const pages = (...ns) => ns.map(n => `[S1 p${n}]\n${P[n - 1]}`).join("\n\n");
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const QUESTION = "What did the Kelder tide gauge read?", INTRO = "[Passages of S1 from past this point that bear on the question, each under its place in the source]";

async function setup({ stored = {}, maxChars = 20000, sources = [survey()], multi = false } = {}) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off", ...stored } });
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

// The character limit gives the survey 20,000 characters. Half of them, 10,000, may go to passages, from past the first 10,000: parts 8
// and 10 (part 0 ends at 3,004, inside the beginning), 3,004 characters each and 40 for each one's marker, 6,088 in all. The beginning
// takes the other 13,912: pages 1 to 13 and the first 886 characters of page 14, which starts at 13,026. 19,920 of the 40,078 are sent.
test("a question over a cut PDF carries its beginning and the parts of the rest that bear on it, each page under its marker, in one request", async () => {
  const h = await setup();
  const bodies = await ask(h, QUESTION, [sse("It read 4.62 metres on 3 March [S1 p26].")]);
  assert.equal(bodies.length, 1);
  assert.equal("tools" in bodies[0], false);
  assert.equal(bodies[0].messages[1].content, `[S1] Tide survey\nType: pdf\nURL: https://example.test/survey.pdf\n${pages(...range(1, 13))}\n\n[S1 p14]\n${P[13].slice(0, 886)}\n\n${INTRO}\n\n`
    + `${pages(25, 26, 27, 31, 32, 33)}\n[Source truncated: using 19,920 of 40,078 extracted characters]`);
  assert.equal(bodies[0].messages[2].content, QUESTION);
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 13912], [24048, 27052], [30060, 33064]] });
  // the footer's line, and the Markdown export's under the answer
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: pages 1–14 of 40; page 14 in part; also 2 passages on the question"]);
});

test("the citations of an answer made from passages are checked against what was sent of each page", async () => {
  const h = await setup();
  await ask(h, QUESTION, [sse("It read 4.62 metres on 3 March [S1 p26].")]);
  h.run("sent = sentOf({ kwTurn: conversationTurns[0] }, workspace.sources[0])");
  assert.deepEqual(plain(h.run("sent")), [[0, 13912], [24048, 27052], [30060, 33064]]);
  // page 26 was sent whole in a passage, page 20 not at all, page 14 up to the 886th character
  assert.equal(h.run("quoteText(workspace.sources[0], 26, sent)"), P[25]);
  assert.equal(h.run("quoteText(workspace.sources[0], 20, sent)"), "");
  assert.equal(h.run("quoteText(workspace.sources[0], 14, sent)"), P[13].slice(0, 886));
  const cite = page => `citeCheck({ source: workspace.sources[0], page: ${page}, statement: "The tide gauge at Kelder read 4.62 metres on 3 March", sent, group: { cites: [{ source: workspace.sources[0], page: ${page}, sent }] } }).state`;
  assert.equal(h.run(cite(26)), "matched");
  assert.notEqual(h.run(cite(25)), "matched");
});

// A document without pages is cited as a whole, [S1]: what it cites is checked against what was sent of it, and words that hold only
// past that are ✗, not sent, as a page not sent is (a quote of a page never sent, cited [S1], is not "found"). Page 20
// (characters 19,038 to 20,038) holds a sentence of its own here, which no question word reaches, so the request is the one above.
test("a citation of a whole cut source is checked against what was sent of it, and words only past that are marked not sent", async () => {
  const W = "Silt barges docked at Wrenmouth twice a week.", text = [...P.slice(0, 19), W + " " + exactly(1000 - W.length - 1, "Survey page 20 line"), ...P.slice(20)].join("\n\n");
  const h = await setup({ sources: [memo({ text, totalChars: text.length })] });
  await ask(h, QUESTION, [sse("It read 4.62 metres on 3 March [S1].")]);
  h.run("sent = sentOf({ kwTurn: conversationTurns[0] }, workspace.sources[0])");
  assert.deepEqual(plain(h.run("sent")), [[0, 13912], [24048, 27052], [30060, 33064]]);
  assert.equal(h.run("quoteText(workspace.sources[0], 0, sent)"), [text.slice(0, 13912), text.slice(24048, 27052), text.slice(30060, 33064)].join("\n\n"));
  const cite = (statement, quote = "") => h.run(`citeCheck({ source: workspace.sources[0], page: 0, quote: ${JSON.stringify(quote)}, statement: ${JSON.stringify(statement)}, sent, group: { cites: [{ source: workspace.sources[0], page: 0, sent }] } })?.state`);
  assert.equal(cite("The tide gauge at Kelder read 4.62 metres on 3 March"), "matched", "page 26, sent in a passage");
  assert.equal(cite("Dredging moved 12,000 tonnes of silt"), "matched", "page 13, in the beginning");
  assert.equal(cite("Silt barges docked at Wrenmouth twice a week"), "unsent text", "page 20, never sent");
  assert.equal(cite("", "Silt barges docked at Wrenmouth twice a week"), "unsent text", "a quote of it");
  assert.equal(cite("Ferries crossed to Morvenholt every Tuesday evening"), "unmatched", "in no part of it");
  // one of its words past what was sent and its figure nowhere: the source does not say it, so it keeps its own mark
  assert.equal(cite("A zeppelin landed beside the barges in 1937"), "unmatched");
  // Summarize all of it then runs. The question asked before it keeps what its own request carried, whenever its citations are checked
  // again (a reload does not mark page 20 ✓); a question after it, whose request carries that summary, had all of it
  // (turn.whole), and its Read line says so. A summary that took all of the text in one request counts the same.
  for (const summarized of [{ partsRead: 3 }, { usedChars: text.length }]) {
    h.run(`Object.assign(workspace.sources[0], { summary: "Kelder tide gauge readings, the dredging and the silt barges.", ...${JSON.stringify(summarized)} }); workspace.sources[0].summaryOf = textMark(workspace.sources[0])`);
    h.run("sent = sentOf({ kwTurn: conversationTurns[0] }, workspace.sources[0])");
    assert.equal(cite("Silt barges docked at Wrenmouth twice a week"), "unsent text", "the question before it: " + JSON.stringify(summarized));
    await ask(h, QUESTION, [sse("The barges docked twice a week [S1].")]);
    const after = h.run("conversationTurns.at(-1)");
    assert.deepEqual(plain(after.whole), ["S1"]);
    h.run("sent = sentOf({ kwTurn: conversationTurns.at(-1) }, workspace.sources[0])");
    assert.equal(h.run("sent"), undefined);
    assert.equal(cite("Silt barges docked at Wrenmouth twice a week"), "matched", "the question after it");
    assert.match(h.run("turnReadLines(conversationTurns.at(-1))[0]"), /; also 2 passages on the question, its summary of all of it$/);
    h.run("delete workspace.sources[0].partsRead; delete workspace.sources[0].usedChars");
  }
  // the summary covers the text it was made from: once a recapture or a refresh has put another text in its place (here page 20 says
  // where the barges docked instead), a question's request carries a summary of the old text, and counts for nothing (no ✓ on
  // a fact only the new text holds)
  h.run(`Object.assign(workspace.sources[0], { partsRead: 3 }); workspace.sources[0].summaryOf = textMark(workspace.sources[0]);
    workspace.sources[0].text = workspace.sources[0].text.replace("docked at Wrenmouth", "moored at Pellton"); workspace.sources[0].totalChars = workspace.sources[0].text.length`);
  await ask(h, QUESTION, [sse("The barges moored at Pellton [S1].")]);
  assert.equal(h.run("conversationTurns.at(-1).whole"), undefined);
  h.run("sent = sentOf({ kwTurn: conversationTurns.at(-1) }, workspace.sources[0])");
  assert.equal(cite("Silt barges moored at Pellton twice a week"), "unsent text");
  // a summary that covered part of the text says so when it is made (summaryOf null): a usedChars set later, as a question that refreshes
  // a page capture sets it to the capture's length, does not make it one of all of it (the same text refreshed gives no ✓)
  h.run(`Object.assign(workspace.sources[0], { summary: "The first pages.", summaryOf: null, usedChars: workspace.sources[0].text.length }); delete workspace.sources[0].partsRead`);
  await ask(h, QUESTION, [sse("The barges moored at Pellton [S1].")]);
  assert.equal(h.run("conversationTurns.at(-1).whole"), undefined);
  // a summary made before 1.6.1 has no summaryOf: one of all of a source's text, made in parts or in one request, counts as it did, unless
  // its source is a capture, whose text and usedChars a refresh replaces (an old workspace keeps its ✓)
  for (const [old, counts] of [[{ partsRead: 3 }, true], [{ usedChars: 1e9 }, true], [{ partsRead: 3, image: "data:image/png;base64,AA" }, false]]) {
    h.run(`Object.assign(workspace.sources[0], { summary: "All of it.", ...${JSON.stringify(old)} }); delete workspace.sources[0].summaryOf`);
    await ask(h, QUESTION, [sse("The barges moored at Pellton [S1].")]);
    assert.deepEqual(plain(h.run("conversationTurns.at(-1).whole ?? null")), counts ? ["S1"] : null, JSON.stringify(old));
    h.run("delete workspace.sources[0].partsRead; delete workspace.sources[0].image; workspace.sources[0].usedChars = 0");
  }
});

// A Continue's answer holds what the request before it wrote: a source counts as sent whole only when both requests carried its
// summary of all of it (a Continue after Summarize all of it does not vouch for what the first request wrote without it)
test("a Continue counts a summary of all of a source only when the request it carries on carried it too", async () => {
  const W = "Silt barges docked at Wrenmouth twice a week.", text = [...P.slice(0, 19), W + " " + exactly(1000 - W.length - 1, "Survey page 20 line"), ...P.slice(20)].join("\n\n");
  const h = await setup({ sources: [memo({ text, totalChars: text.length })] });
  const cut = new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: "The barges docked twice a week [S1]." }, finish_reason: "length" }] })}\n\ndata: [DONE]\n\n`);
  await ask(h, QUESTION, [cut]);
  h.run(`Object.assign(workspace.sources[0], { summary: "The gauge, the dredging and the barges.", partsRead: 3 }); workspace.sources[0].summaryOf = textMark(workspace.sources[0])`);
  const n = h.calls.length, going = h.run("continueAnswer(turnBox.get(conversationTurns[0]).a)");
  await until(() => h.calls.length > n);
  h.calls[n].resolve(sse(" And that is all."));
  await going;
  assert.equal(h.run("conversationTurns[0].whole"), undefined);
});

test("a question that nothing past the beginning bears on gets the beginning alone, as before; so does one whose passage the beginning reaches", async () => {
  // no word of "zeppelin" is in the survey: the beginning takes all 20,000 characters, pages 1 to 19 and 962 of page 20 (from 19,038)
  const alone = `[S1] Tide survey\nType: pdf\nURL: https://example.test/survey.pdf\n${pages(...range(1, 19))}\n\n[S1 p20]\n${P[19].slice(0, 962)}\n[Source truncated: using 20,000 of 40,078 extracted characters]`;
  const h = await setup();
  assert.equal((await ask(h, "Where did the zeppelin land?", [sse("The survey does not say.")]))[0].messages[1].content, alone);
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 20000]] });
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: pages 1–20 of 40; page 20 in part"]);
  // the dredging figure is on page 13, in part 4 (12,024 to 15,028): taken as a passage it leaves the beginning 20,000 - 3,044 = 16,956
  // characters, which reach the part, so it joins the beginning, and the beginning then takes all 20,000 again
  const reached = await setup();
  assert.equal((await ask(reached, "How much silt did dredging move?", [sse("12,000 tonnes [S1 p13].")]))[0].messages[1].content, alone);
  assert.deepEqual(plain(reached.run("conversationTurns[0].read")), { S1: [[0, 20000]] });
});

test("a document without pages: each passage under the characters it holds", async () => {
  const h = await setup({ sources: [memo()] });
  const [body] = await ask(h, QUESTION, [sse("It read 4.62 metres [S1].")]);
  assert.equal(body.messages[1].content, `[S1] Tide memo\nType: document (docx)\nURL: https://example.test/memo.docx\n${TEXT.slice(0, 13912)}\n\n${INTRO}\n\n`
    + `[S1] characters 24,049–27,052\n${TEXT.slice(24048, 27052)}\n\n[S1] characters 30,061–33,064\n${TEXT.slice(30060, 33064)}\n[Source truncated: using 19,920 of 40,078 extracted characters]`);
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 13912], [24048, 27052], [30060, 33064]] });
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: characters 1–13,912 of 40,078; also 2 passages on the question"]);
});

// A ledger of 1,500 sentences of 40 characters on one line, a space between: every part holds "ledger", "line" and "hold" alike. Parts
// end after 97 sentences (3,977 characters); the first past the middle of a 10,000-character share is the second, and the next does
// not fit what is left, so the passages stop: the second joins the beginning, which then takes all 10,000, as before.
test("a question every part bears on alike gets the beginning alone, not a part from the end that happens to fit", async () => {
  const LEDGER = Array.from({ length: 1500 }, (_, i) => `Ledger line ${String(i + 1).padStart(5, "0")} holds nothing of note.`).join(" ");
  const h = await setup({ sources: [{ id: "ledger", ref: "S1", title: "Ledger", url: "", kind: "file", status: "loaded", text: LEDGER }], maxChars: 10000 });
  const [body] = await ask(h, "What do the ledger lines hold?", [sse("Nothing of note [S1].")]);
  assert.equal(body.messages[1].content, `[S1] Ledger\nType: file\nURL: local file\n${LEDGER.slice(0, 10000)}\n[Source truncated: using 10,000 of 61,499 extracted characters]`);
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 10000]] });
});

test("a turn saved by 1.5, which kept the characters sent from the start, reads as it did: its Read line and what its citations are checked against", async () => {
  const h = await setup();
  // 2,300 characters: pages 1 and 2 (to 2,002) and 296 of page 3, which starts at 2,004
  h.run("conversationTurns = [{ question: 'Tide?', answer: 'Installed in 1911 [S1 p3].', read: { S1: 2300 } }]");
  assert.deepEqual(plain(h.run("turnReadLines(conversationTurns[0])")), ["[S1] Read: pages 1–3 of 40; page 3 in part"]);
  assert.deepEqual(plain(h.run("sentOf({ kwTurn: conversationTurns[0] }, workspace.sources[0])")), [[0, 2300]]);
  // all of a source whose reader kept less than it held, in either form: nothing is left out of a check
  h.ctx.clipped = survey({ totalChars: 90000 });
  for (const read of ["40078", "[[0, 40078]]"]) assert.equal(h.run(`sentOf({ kwTurn: { read: { S1: ${read} } } }, clipped)`), undefined, read);
});

test("Regenerate and Continue choose the passages for the turn's own question again", async () => {
  const h = await setup();
  const [first] = await ask(h, QUESTION, [sse("It read 4.62 metres [S1 p26] and")]);
  const again = h.run("regenerateLast()");
  await until(() => h.calls.length === 2);
  assert.equal(h.calls[1].body.messages[1].content, first.messages[1].content);
  h.calls[1].resolve(sse("It read 4.62 metres on 3 March [S1 p26]."));
  await again;
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 13912], [24048, 27052], [30060, 33064]] });
});

test("an imported conversation's record of what each answer read is checked: characters from the start, or stretches of the text", async () => {
  const h = await setup();
  const file = read => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { sources: [{ ref: "S1", title: "Tide survey", text: "Some text." }], turns: [{ question: "Tide?", answer: "4.62 m [S1 p26].", read }], copyLog: [] } });
  // [[0, 0]]: a request whose window an attachment filled sent none of the source, and its own export must import
  for (const read of [{ S1: 2300 }, { S1: [[0, 13912], [24048, 27052]] }, { S1: [[0, 0]], S2: [[0, 2000]] }]) {
    await h.run(`importWorkspace(${JSON.stringify(file(read))})`);
    assert.deepEqual(plain(h.run("conversationTurns[0].read")), read);
  }
  for (const bad of [{ S1: "2300" }, { S1: -1 }, { S1: 1.5 }, { S1: [] }, { S1: [[5, 2]] }, { S1: [[-1, 2]] }, { S1: [[1.5, 2]] }, { S1: [[1]] }, { S1: [[0, 2], "a"] }, { "S 1": 20 }, [[0, 2]], "S1"])
    await assert.rejects(h.run(`importWorkspace(${JSON.stringify(file(bad))})`), /Invalid conversation\./, JSON.stringify(bad));
  // a turn's prefs are its prompt's length and thinking: a file that gives it a Studio request's answer tokens or level, which would size
  // its Regenerate's sources (a string would send none of them), is refused; a prompt's prefs import as they are
  const withPrefs = prefs => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { sources: [{ ref: "S1", title: "Tide survey", text: "Some text." }], turns: [{ question: "Tide?", answer: "4.62 m.", prefs }], copyLog: [] } });
  for (const prefs of [{ answer: 1000000000 }, { answer: "lots" }, { length: "short", level: "max" }, "short", [1]])
    await assert.rejects(h.run(`importWorkspace(${JSON.stringify(withPrefs(prefs))})`), /Invalid conversation\./, JSON.stringify(prefs));
  await h.run(`importWorkspace(${JSON.stringify(withPrefs({ length: "detailed", thinking: "off", label: "/study" }))})`);
  assert.deepEqual(plain(h.run("conversationTurns[0].prefs")), { length: "detailed", thinking: "off", label: "/study" });
  // the sources a turn's request carried the summary of all of it of are refs, as its read's are
  const withWhole = whole => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { sources: [{ ref: "S1", title: "Tide survey", text: "Some text." }], turns: [{ question: "Tide?", answer: "4.62 m.", read: { S1: [[0, 4]] }, whole }], copyLog: [] } });
  for (const whole of ["S1", [1], ["S 1"], { S1: true }])
    await assert.rejects(h.run(`importWorkspace(${JSON.stringify(withWhole(whole))})`), /Invalid conversation\./, JSON.stringify(whole));
  await h.run(`importWorkspace(${JSON.stringify(withWhole(["S1"]))})`);
  assert.deepEqual(plain(h.run("conversationTurns[0].whole")), ["S1"]);
});

test("with read_source on, the outline line names the passages sent, and a read does not give them again", async () => {
  const h = await setup({ stored: { sourceReads: true } });
  const bodies = await ask(h, QUESTION, [call("read_source", { ref: "S1", part: "pages 25-27" }), sse("4.62 metres [S1 p26].")]);
  assert.ok(bodies[0].messages[1].content.endsWith("[Source truncated: using 19,920 of 40,078 extracted characters]\nNo outline; supplied above: pages 1–14 of 40; page 14 in part; also 2 passages on the question. Read the rest by pages, such as pages 14-23, or by a focus."),
    bodies[0].messages[1].content.slice(-300));
  // what the passages sent of pages 25 to 27 is held: nothing of them is given again, and the first page not sent is 14, in part
  assert.equal(bodies[1].messages.find(m => m.role === "tool").content, "Already supplied above; the text of S1 not yet supplied starts at page 14.");
});

test("an attached file too long for the question gets its passages too", async () => {
  const h = await setup({ sources: [] });
  h.run(`attachments = [${JSON.stringify({ name: "memo.txt", kind: "file", text: TEXT })}]`);
  const [body] = await ask(h, QUESTION, [sse("4.62 metres [S1].")]);
  assert.equal(body.messages.at(-1).content, `${QUESTION}\n\n--- attached file [S1]: memo.txt (truncated: using 19,920 of 40,078 extracted characters) ---\n${TEXT.slice(0, 13912)}\n\n${INTRO}\n\n`
    + `[S1] characters 24,049–27,052\n${TEXT.slice(24048, 27052)}\n\n[S1] characters 30,061–33,064\n${TEXT.slice(30060, 33064)}`);
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 13912], [24048, 27052], [30060, 33064]] });
});

// A ledger as the sheet reader writes it: the file's line and a blank line (33 characters), the sheet's heading (53 and its line break),
// its line of column labels (40), the rule under it (17), then 600 rows of 43 characters (row numbers 100 to 699), each with its line
// break: row k (from 0) starts at 146 + 44k, and the text is 26,545 characters. A part that starts among the rows is given the heading,
// the labels and the rule first (113 characters), so parts keep room for them: 3,887 characters. The first part ends after row 84
// (146 + 85 x 44 = 3,886); each later one holds 88 rows (3,872), so the fifth runs from 15,502 (row 349) to 19,374, 19,373 without
// its last line break. Only row 400 (number 500, at 17,746) names Quarrymoor. With a limit of 8,000, half may go to passages: that
// part and its lead take 3,871 + 113 = 3,984, and the beginning the other 4,016. 4,016 + 3,871 = 7,887 characters of the text are sent.
const LEDGER_HEAD = "## Sheet “ledger” · A1:C601 · 600 rows · sent in full", LEDGER_LABELS = "| Row | A: Date | B: Payee | C: Amount |\n|---|---|---|---|";
const LEDGER_ROWS = Array.from({ length: 600 }, (_, k) => `| ${100 + k} | 2026-01-${10 + k % 20} | ${k === 400 ? "Quarrymoor co" : "Harbour board"} | ${1210 + k} |`);
const LEDGER = `CSV ledger.csv · separated by ,\n\n${LEDGER_HEAD}\n${LEDGER_LABELS}\n${LEDGER_ROWS.join("\n")}`;
test("a passage among a sheet's rows is given the sheet's heading and column labels, so its cells can be cited", async () => {
  assert.deepEqual([LEDGER.length, LEDGER.indexOf("| 100 |"), LEDGER.indexOf("| 449 |"), LEDGER.indexOf("| 500 |"), LEDGER.indexOf("| 537 |")], [26545, 146, 15502, 17746, 19374]);
  const ledger = { id: "ledger", ref: "S1", title: "ledger.csv", url: "", kind: "spreadsheet", format: "csv", status: "loaded", text: LEDGER,
    sheets: [{ name: "ledger", hidden: false, rows: 600, sentRows: 600, start: 33, end: LEDGER.length, header: 1 }] };
  const h = await setup({ sources: [ledger], maxChars: 8000 });
  const [body] = await ask(h, "What did Quarrymoor co get paid?", [sse("1,610 [S1 ledger!C500].")]);
  assert.equal(body.messages[1].content, `[S1] ledger.csv\nType: spreadsheet (csv)\nURL: local file\nCite cells as [S1 Sheet!B4] or [S1 Sheet!B4:D9].\n${LEDGER.slice(0, 4016)}\n\n${INTRO}\n\n`
    + `${LEDGER_HEAD}\n${LEDGER_LABELS}\n${LEDGER.slice(15502, 19373)}\n[Source truncated: using 7,887 of 26,545 extracted characters]`);
  assert.deepEqual(plain(h.run("conversationTurns[0].read")), { S1: [[0, 4016], [15502, 19373]] });
  // the cited cell is in what was sent, so it is checked against its row
  assert.equal(h.run("cellsOf(workspace.sources[0], 'ledger!C500', sentOf({ kwTurn: conversationTurns[0] }, workspace.sources[0])).sent"), true);
  assert.equal(h.run("cellsOf(workspace.sources[0], 'ledger!C600', sentOf({ kwTurn: conversationTurns[0] }, workspace.sources[0])).sent"), false);
});
