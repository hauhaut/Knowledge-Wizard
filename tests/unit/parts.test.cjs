// A summary of all of a long source, read in parts. Every expected value is worked out here from the test's own source: where its
// pages, headings, paragraphs and sentences start (the layout pdfParse gives a PDF: each page's text, a blank line between), how many
// parts of at most 90% of one summary request they make, and so how many requests a run takes. The instructions are the texts of the
// design, written out in full; nothing expected is read from the code under test.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const until = async pred => { for (let i = 0; !pred(); i++) { if (i > 4000) throw new Error("timeout"); await tick(); } };
const sse = (content, finish_reason = "stop") => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\ndata: [DONE]\n\n`);
const plain = value => JSON.parse(JSON.stringify(value));

// pages laid out as pdfParse lays out a PDF's: each one's text, a blank line between, start where it begins in text
function paged(texts, fields) {
  let at = 0;
  const pages = texts.map((text, i) => { const page = { number: i + 1, start: at, text }; at += text.length + 2; return page; });
  return { ref: "S1", title: "Doc", text: texts.join("\n\n"), pages, ...fields };
}
const exactly = (length, seed) => (seed + " ").repeat(Math.ceil(length / (seed.length + 1))).slice(0, length - 1) + ".";
const spans = (h, source, size) => plain(h.run(`partSplit(${JSON.stringify(source)}, ${size})`));

const PART = (k, n, range, form) => `This is part ${k} of ${n} of [S1] (${range}). Write the notes a summary of the whole source will be made from: every claim, figure, name and date this part gives, one line each, each with its citation as the text gives it (${form}). No introduction, no conclusion, no drawing.`;
const KEEP = "The notes stand for the whole source; keep their citations.";

// The harbour survey: 8 pages of 580 characters. With a character limit of 2,000 one summary request carries 2,000 of them and a part
// 1,800: a page and its blank line take 582, three pages 1,746 and four 2,328, so the parts are pages 1-3, 4-6 and 7-8, and reading it
// all takes 3 + 1 requests. Page 7 holds the tide figure the notes and the summary cite.
const FACT = "The tide at Kelder rises 4.6 metres twice a day.";
const SURVEY = Array.from({ length: 8 }, (_, i) => i === 6 ? FACT + " " + exactly(580 - FACT.length - 1, "Page 7 of the harbour survey") : exactly(580, `Page ${i + 1} of the harbour survey`));
const HEAD = "[S1] Harbour survey\nType: pdf\nURL: https://example.test/survey.pdf";
const survey = (fields = {}) => paged(SURVEY, { id: "survey", title: "Harbour survey", url: "https://example.test/survey.pdf", kind: "pdf", status: "ready", pagesRead: 8, totalPages: 8,
  summary: "A cut summary [S1 p2].", usedChars: 2000, ...fields });
const NOTES = ["- The survey opens with the harbour's history [S1 p1]", "- Dredging moved 12,000 tonnes [S1 p5]", "- The tide at Kelder rises 4.6 metres [S1 p7]"];
const FINAL = "The tide at Kelder rises 4.6 metres [S1 p7], and dredging moved 12,000 tonnes [S1 p5].";

async function setup({ stored = {}, concurrency = 3, maxChars = 2000, source = survey() } = {}) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off", ...stored } });
  await h.run("init()");
  await h.run(`saveCfg({ maxChars: ${maxChars}, concurrency: ${concurrency} })`);
  h.ctx.src = source;
  h.run("workspace = { id: 'ws', sources: [src] }; conversationSource = src; conversationTurns = []; chatMessages = []; copyLog = []");
  return h;
}
// presses the offer as the footer does: the run, as the one request in flight, promising the requests the offer named
const press = h => h.run("asRequest(signal => summarizeInParts(src, $('sumBody'), signal, partsOffer(src).requests))");
const body = (h, i) => h.calls[i].body;

// A ledger as the sheet reader writes it: the file's line (33 characters with its blank line), the sheet's heading (51), its line of
// column labels (40), the rule under it (17), and 60 rows of 42 characters, each line with its line break: the rows start at 144 and
// row k at 144 + 43k, 2,723 characters in all. A part that starts among the rows is given the heading, the labels and the rule first
// (111 characters), so a part of 1,800 keeps room for them: 1,689 of the text, which is up to the end of the 35th row at 1,649. The
// rest, 1,074 characters, is the second part: two parts and the summary from their notes are three requests.
const LEDGER_HEAD = "## Sheet “ledger” · A1:C69 · 60 rows · sent in full", LEDGER_LABELS = "| Row | A: Date | B: Payee | C: Amount |\n|---|---|---|---|";
const LEDGER_ROWS = Array.from({ length: 60 }, (_, k) => `| ${10 + k} | 2026-01-${10 + k % 20} | Harbour board | ${1210 + k} |`);
const LEDGER = `CSV ledger.csv · separated by ,\n\n${LEDGER_HEAD}\n${LEDGER_LABELS}\n${LEDGER_ROWS.join("\n")}`;
const ledger = () => ({ id: "ledger", ref: "S1", title: "ledger.csv", url: "", kind: "spreadsheet", format: "csv", status: "ready", summary: "A cut summary.", usedChars: 2000, text: LEDGER,
  sheets: [{ name: "ledger", hidden: false, rows: 60, sentRows: 60, start: 33, end: LEDGER.length, header: 1 }] });
test("a sheet read in parts is cut between rows, and a part that starts among them is given the sheet's heading and column labels first", async () => {
  const h = await setup({ source: ledger() });
  assert.deepEqual([LEDGER.length, LEDGER.indexOf("| 10 |"), LEDGER.indexOf("| 45 |")], [2723, 144, 1649]);
  assert.deepEqual(spans(h, ledger(), 1800), [[0, 1649], [1649, 2723]]);
  // what a part is given first, by where it starts: among the rows (144) the heading, the labels and the rule; at the rule (126) the
  // heading and the labels, since the part brings the rule; at the labels (85) the heading; inside the heading (60), at the
  // section's start (33) or before it, nothing. With room for less than all 111 characters, the heading alone (52), or nothing
  const lead = (at, room) => h.run(`partLead(src, ${at}${room ? ", " + room : ""})`), labels = LEDGER_LABELS.split("\n")[0];
  assert.deepEqual([144, 126, 85, 60, 33, 10].map(at => lead(at)), [`${LEDGER_HEAD}\n${LEDGER_LABELS}\n`, `${LEDGER_HEAD}\n${labels}\n`, `${LEDGER_HEAD}\n`, "", "", ""]);
  assert.deepEqual([lead(1649, 111), lead(1649, 110), lead(1649, 52), lead(1649, 51)], [`${LEDGER_HEAD}\n${LEDGER_LABELS}\n`, `${LEDGER_HEAD}\n`, `${LEDGER_HEAD}\n`, ""]);
  assert.deepEqual(plain(h.run("partsOffer(src)")), { parts: 2, requests: 3, label: "Summarize all of it (3 more requests)" });
  const running = press(h);
  await until(() => h.calls.length === 2);
  const head = "[S1] ledger.csv\nType: spreadsheet (csv)\nURL: local file\nCite cells as [S1 Sheet!B4] or [S1 Sheet!B4:D9].";
  assert.equal(body(h, 0).messages[1].content, `${head}\n${LEDGER.slice(0, 1649)}\n\n${PART(1, 2, "characters 1–1,649", "[S1 Sheet!B4]")}`);
  assert.equal(body(h, 1).messages[1].content, `${head}\n${LEDGER_HEAD}\n${LEDGER_LABELS}\n${LEDGER_ROWS.slice(35).join("\n")}\n\n${PART(2, 2, "characters 1,650–2,723", "[S1 Sheet!B4]")}`);
  h.calls[0].resolve(sse("- Row 10 pays 1210 [S1 ledger!C10]")); h.calls[1].resolve(sse("- Row 69 pays 1269 [S1 ledger!C69]"));
  await until(() => h.calls.length === 3);
  h.calls[2].resolve(sse("The last payment is 1269 [S1 ledger!C69]."));
  await running;
  // the text was carried once: the lines given again are not counted
  assert.deepEqual(plain(h.run("({ partsRead: src.partsRead, usedChars: src.usedChars })")), { partsRead: 2, usedChars: 2723 });
  assert.equal(h.run("readLine(src)"), "Read: 1 sheet, in 2 parts");
});

test("the request that makes the summary from the notes is asked once more when it fails, and its second failure leaves the cut summary", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 3);
  for (let k = 0; k < 3; k++) h.calls[k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 4);
  h.calls[3].resolve(FAILED());
  await until(() => h.calls.length === 5);
  assert.equal(h.node("phase").textContent, "The summary from the notes failed: asking once more…");
  assert.equal(body(h, 4).messages[1].content, body(h, 3).messages[1].content, "the same notes again");
  h.calls[4].resolve(sse(FINAL));
  await running;
  assert.deepEqual([h.node("err").hidden, h.run("src.summary"), h.run("src.partsRead")], [true, FINAL, 3]);
  const twice = await setup(), again = press(twice);
  await until(() => twice.calls.length === 3);
  for (let k = 0; k < 3; k++) twice.calls[k].resolve(sse(NOTES[k]));
  await until(() => twice.calls.length === 4);
  twice.calls[3].resolve(FAILED());
  await until(() => twice.calls.length === 5);
  twice.calls[4].resolve(FAILED());
  await again;
  assert.deepEqual([twice.node("err").textContent, twice.run("src.summary"), twice.run("src.partsRead")], ['500: {"error":{"message":"upstream exploded"}}', "A cut summary [S1 p2].", undefined]);
});

test("with a model that reads more, a source that fits one part is summarized whole, in one request", async () => {
  const h = await setup();
  // the survey is 8 x 580 + 7 x 2 = 4,654 characters; with a limit of 20,000 a part is 18,000, so all of it is one part
  await h.run("saveCfg({ maxChars: 20000 })");
  assert.deepEqual(plain(h.run("partsOffer(src)")), { parts: 1, requests: 1, label: "Summarize all of it (1 more request)" });
  const normal = plain(h.run("buildRequest(src, 20000)")), shape = /Summarize the supplied pdf\. Produce (.+)\.$/s.exec(normal.messages[1].content)[1];
  const running = press(h);
  await until(() => h.calls.length === 1);
  assert.equal(h.node("phase").textContent, "Waiting for model…");
  assert.equal(body(h, 0).messages[0].content, normal.messages[0].content);
  assert.equal(body(h, 0).messages[1].content, `${HEAD}\n${SURVEY.map((text, i) => `[S1 p${i + 1}]\n${text}`).join("\n\n")}\n\nSummarize the supplied pdf. Produce ${shape}.`);
  h.calls[0].resolve(sse(FINAL));
  await running;
  assert.equal(h.calls.length, 1);
  assert.deepEqual(plain(h.run("({ summary: src.summary, partsRead: src.partsRead ?? null, usedChars: src.usedChars })")), { summary: FINAL, partsRead: null, usedChars: 4654 });
  assert.equal(h.run("readLine(src)"), "Read: all 8 pages");
});

test("the parts of a deck are slides, and each part's instruction names the marker its own text carries", async () => {
  // six slides of 880 characters: two with their blank line take 1,762 of a part's 1,800, three 2,644. So 3 parts and 4 requests
  const deck = paged(Array.from({ length: 6 }, (_, i) => exactly(880, `Slide ${i + 1} of the deck`)), { id: "deck", title: "Deck", kind: "slides", pageUnit: "s", status: "ready", pagesRead: 6, totalPages: 6, summary: "Cut.", usedChars: 2000 });
  const h = await setup({ source: deck });
  assert.deepEqual(plain(h.run("partsOffer(src)")), { parts: 3, requests: 4, label: "Summarize all of it (4 more requests)" });
  press(h);
  await until(() => h.calls.length === 3);
  ["slides 1–2", "slides 3–4", "slides 5–6"].forEach((range, k) => {
    const content = body(h, k).messages[1].content, marker = content.split("Cite slides as [S1 s3].\n")[1].split("\n")[0];
    assert.match(marker, new RegExp(`^\\[S1 [ps]${2 * k + 1}\\]$`));
    assert.ok(content.endsWith("\n\n" + PART(k + 1, 3, range, marker)), content.slice(-300));
  });
  h.run("aborter.abort()");
});

test("a run: one request per part, as many at once as the concurrency setting, then one that makes the summary from the notes", async () => {
  const h = await setup({ concurrency: 2 });
  assert.equal(h.run("readLine(src)"), "Read: pages 1–4 of 8; page 4 in part");
  assert.deepEqual(plain(h.run("partsOffer(src)")), { parts: 3, requests: 4, label: "Summarize all of it (4 more requests)" });
  const normal = plain(h.run("buildRequest(src, 2000)")), shape = /Summarize the supplied pdf\. Produce (.+?)\. Only part/s.exec(normal.messages[1].content)[1];
  const headroom = h.run("reasoningHeadroom(cfg.selection)");
  const running = press(h);
  await until(() => h.calls.length === 2);
  await tick();
  assert.equal(h.calls.length, 2, "two at a time");
  assert.equal(h.node("phase").textContent, "Part 1 of 3…");
  const ranges = ["pages 1–3", "pages 4–6", "pages 7–8"], firsts = [1, 4, 7];
  const marked = k => SURVEY.slice(firsts[k] - 1, [3, 6, 8][k]).map((text, i) => `[S1 p${firsts[k] + i}]\n${text}`).join("\n\n");
  for (const k of [0, 1]) {
    assert.equal(body(h, k).messages[0].content, normal.messages[0].content, "the system message of a summary");
    assert.equal(body(h, k).messages[1].content, `${HEAD}\n${marked(k)}\n\n${PART(k + 1, 3, ranges[k], `[S1 p${firsts[k]}]`)}`);
    assert.equal(body(h, k).max_tokens, Math.floor(2000 / 3 / 3) + headroom); // min(4000, 2,000 / 3 parts / 3 characters a token)
  }
  h.calls[1].resolve(sse(NOTES[1]));
  await until(() => h.calls.length === 3);
  assert.equal(h.node("phase").textContent, "Part 2 of 3…");
  assert.equal(body(h, 2).messages[1].content, `${HEAD}\n${marked(2)}\n\n${PART(3, 3, ranges[2], "[S1 p7]")}`);
  h.calls[0].resolve(sse(NOTES[0]));
  await tick();
  assert.equal(h.calls.length, 3, "the summary waits for every part");
  h.calls[2].resolve(sse(NOTES[2]));
  await until(() => h.calls.length === 4);
  assert.equal(h.node("phase").textContent, "Combining the notes of 3 parts…");
  const notes = `Notes on the 3 parts of [S1] Harbour survey, in order:\n\n${ranges.map((r, k) => `### Part ${k + 1}: ${r}\n\n${NOTES[k]}`).join("\n\n")}`;
  assert.equal(body(h, 3).messages[0].content, normal.messages[0].content);
  assert.equal(body(h, 3).messages[1].content, `${HEAD}\n${notes}\n\nSummarize the supplied pdf. Produce ${shape}. ${KEEP}`);
  assert.equal(body(h, 3).max_tokens, 5000 + headroom);
  h.calls[3].resolve(sse(FINAL));
  await running;
  assert.equal(h.calls.length, 4);
  assert.deepEqual(plain(h.run("({ summary: src.summary, partsRead: src.partsRead, partsNotes: src.partsNotes, usedChars: src.usedChars })")), { summary: FINAL, partsRead: 3, partsNotes: notes, usedChars: SURVEY.join("\n\n").length });
  assert.equal(h.run("readLine(src)"), "Read: all 8 pages, in 3 parts");
  assert.equal(h.node("err").hidden, true, "no error");
  assert.equal(h.node("contentNotice").hidden, true, "nothing of it was left out");
  // the summary's citation is checked against the source's own page 7, not against the notes
  h.ctx.cite = { source: h.ctx.src, page: 7, statement: "The tide at Kelder rises 4.6 metres", group: { cites: [{ source: h.ctx.src, page: 7 }] } };
  assert.equal(h.run("citeCheck(cite).state"), "matched");
  h.ctx.cite.group.cites[0].page = h.ctx.cite.page = 2;
  assert.notEqual(h.run("citeCheck(cite).state"), "matched");
});

// The button says what its requests cost. A subscription counts them against the plan: the Z.AI Coding Plan (its own address, where
// the pay-as-you-go API has another) and a sign-in with a subscription. Any other hosted connection bills each one.
test("the button says what a run costs: billed on a hosted API, counted against a plan on a subscription", async () => {
  const h = await setup();
  const offered = (kind, base, name) => h.run(`(async () => { const c = newConnection(${JSON.stringify(kind)}, ${JSON.stringify(base)}, { name: ${JSON.stringify(name)} });
    await saveCfg({ connections: [...cfg.connections, c] }); await selectModel(c.id, "m"); await saveCfg({ maxChars: 2000 }); return partsOffer(src).label; })()`);
  assert.equal(await offered("zai", "https://api.z.ai/api/paas/v4", "Z.AI API"), "Summarize all of it (4 more requests to Z.AI API, each billed)");
  assert.equal(await offered("zai", "https://api.z.ai/api/coding/paas/v4", "Z.AI Coding Plan"), "Summarize all of it (4 more requests to Z.AI Coding Plan, each counted against your plan)");
  assert.equal(await offered("codex", "https://chatgpt.com/backend-api/codex", "ChatGPT"), "Summarize all of it (4 more requests to ChatGPT, each counted against your plan)");
  assert.equal(await offered("openai", "https://api.example.com/v1", "Example"), "Summarize all of it (4 more requests to Example, each billed)");
});

// Three parts and the summary from their notes are four requests, each reporting its own tokens and cost: 1,000 + 1,100 + 1,200 + 600
// = 3,900 in, 50 + 60 + 70 + 200 = 380 out, $0.25 + $0.50 + $0.125 + $0.125 = $1.00. The footer shows the run's, not the last request's.
test("the tokens and cost under a summary made in parts are those of every request of the run", async () => {
  const h = await setup();
  const reply = (content, prompt_tokens, completion_tokens, cost) => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason: "stop" }], usage: { prompt_tokens, completion_tokens, cost } })}\n\ndata: [DONE]\n\n`);
  const running = press(h);
  await until(() => h.calls.length === 3);
  h.calls[0].resolve(reply(NOTES[0], 1000, 50, 0.25)); h.calls[1].resolve(reply(NOTES[1], 1100, 60, 0.5)); h.calls[2].resolve(reply(NOTES[2], 1200, 70, 0.125));
  await until(() => h.calls.length === 4);
  h.calls[3].resolve(reply(FINAL, 600, 200, 0.125));
  await running;
  assert.deepEqual(plain(h.run("(({ input, output, cost }) => ({ input, output, cost }))(recordOf($('sumBody')).usage)")), { input: 3900, output: 380, cost: 1 });
  assert.equal(h.run("usageSummary(workspace.lastUsage)"), "3,900 input · 380 output tokens · $1.00");
});

test("Stop during a run cancels every request of it and leaves the cut summary", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 3);
  h.calls[0].resolve(sse(NOTES[0]));
  await tick();
  h.run("aborter.abort()");
  await running;
  assert.deepEqual(h.calls.map(c => c.signal.aborted), [false, true, true]);
  await tick();
  assert.equal(h.calls.length, 3, "no summary request");
  assert.deepEqual(plain(h.run("({ summary: src.summary, partsRead: src.partsRead ?? null })")), { summary: "A cut summary [S1 p2].", partsRead: null });
  assert.equal(h.node("err").hidden, true);
});

test("Stop while the summary from the notes is being written puts the cut summary back", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 3);
  for (let k = 0; k < 3; k++) h.calls[k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 4);
  // an answer that streams, whose body errors when its request is aborted, as a browser's fetch does
  let stream;
  h.calls[3].resolve(new Response(new ReadableStream({ start(controller) { stream = controller; } })));
  h.calls[3].signal.addEventListener("abort", () => stream.error(h.calls[3].signal.reason));
  stream.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ choices: [{ delta: { content: "The tide at Kel" } }] })}\n\n`));
  await until(() => { h.paint(); return h.node("sumBody").kwMd === "The tide at Kel"; });
  h.run("aborter.abort()");
  await running;
  assert.equal(h.node("sumBody").kwMd, "A cut summary [S1 p2].");
  assert.deepEqual(plain(h.run("({ summary: src.summary, partsRead: src.partsRead ?? null })")), { summary: "A cut summary [S1 p2].", partsRead: null });
});

const FAILED = () => new Response('{"error":{"message":"upstream exploded"}}', { status: 500 });
test("a part that fails is asked once more; failing again, it fails the run with its message, the other parts stop and the cut summary stays", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 3);
  h.calls[1].resolve(FAILED());
  await until(() => h.calls.length === 4);
  assert.equal(h.node("phase").textContent, "Part 2 of 3 failed: asking once more…");
  assert.equal(body(h, 3).messages[1].content, body(h, 1).messages[1].content, "the same part again");
  assert.deepEqual(h.calls.map(c => c.signal.aborted), [false, false, false, false], "the other parts go on meanwhile");
  h.calls[3].resolve(FAILED());
  await running;
  assert.equal(h.node("err").textContent, 'Part 2 of 3: 500: {"error":{"message":"upstream exploded"}}');
  assert.deepEqual(h.calls.map(c => c.signal.aborted), [true, false, true, false]);
  assert.equal(h.run("src.summary"), "A cut summary [S1 p2].");
  assert.equal(h.run("src.partsRead"), undefined);
});

test("a part that fails once and then answers costs one request more, and the summary is made from all the notes", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 3);
  h.calls[0].resolve(sse(NOTES[0])); h.calls[1].resolve(FAILED()); h.calls[2].resolve(sse(NOTES[2]));
  await until(() => h.calls.length === 4);
  h.calls[3].resolve(sse(NOTES[1]));
  await until(() => h.calls.length === 5);
  for (const k of [0, 1, 2]) assert.ok(body(h, 4).messages[1].content.includes(`### Part ${k + 1}: ${["pages 1–3", "pages 4–6", "pages 7–8"][k]}\n\n${NOTES[k]}`), "part " + (k + 1));
  h.calls[4].resolve(sse(FINAL));
  await running;
  assert.equal(h.node("err").hidden, true);
  assert.deepEqual(plain(h.run("({ summary: src.summary, partsRead: src.partsRead })")), { summary: FINAL, partsRead: 3 });
});

test("a part the server refuses for length is sent again once, at the size its message allows, and the line says what was left out", async () => {
  // a limit of 20,000: one request 20,000 characters, a part 18,000. Pages of 5,800 (5,802 with the blank line): three to a part
  const PAGES = Array.from({ length: 8 }, (_, i) => exactly(5800, `Page ${i + 1} of the long survey`));
  const h = await setup({ maxChars: 20000, source: paged(PAGES, { id: "long", title: "Long survey", url: "https://example.test/long.pdf", kind: "pdf", status: "ready", pagesRead: 8, totalPages: 8, summary: "Cut.", usedChars: 20000 }) });
  const running = press(h);
  await until(() => h.calls.length === 3);
  const first = body(h, 0), sent = first.messages.reduce((n, m) => n + m.content.length, 0), tokens = Math.floor(20000 / 3 / 3), headroom = first.max_tokens - tokens;
  h.calls[0].resolve(new Response(JSON.stringify({ error: { message: "This model's maximum context length is 44000 tokens. However, you requested 8000 tokens (8000 in the messages, 2222 in the completion)." } }), { status: 400 }));
  await until(() => h.calls.length === 4);
  // what the refusal leaves room for: the excess over nine tenths of the window, beside the answer and its reasoning, in this
  // request's characters per token, comes off the part's 17,406 characters
  const part = 3 * 5800 + 3 * 2, cut = Math.max(8000 - (0.9 * 44000 - tokens - headroom), 800) * sent / 8000, allowed = Math.floor(part - cut);
  assert.ok(allowed > 2000 && allowed < part, String(allowed));
  const again = body(h, 3).messages[1].content;
  assert.ok(again.includes(`[Source truncated: using ${allowed.toLocaleString()} of ${part.toLocaleString()} extracted characters]`), again.slice(-400));
  assert.ok(again.endsWith(PART(1, 3, "pages 1–3", "[S1 p1]")));
  for (const k of [3, 1, 2]) h.calls[k].resolve(sse("- A note [S1 p1]"));
  await until(() => h.calls.length === 5);
  h.calls[4].resolve(sse("The summary [S1 p1]."));
  await running;
  assert.equal(h.run("readLine(src)"), `Read: all 8 pages, in 3 parts; ${(part - allowed).toLocaleString()} of their characters left out to fit the model's window`);
});

test("every request of a run goes to the model selected when it was pressed, whatever is picked meanwhile", async () => {
  const h = await setup({ concurrency: 1 });
  const running = press(h);
  await until(() => h.calls.length === 1);
  await h.run("selectModel(cfg.selection.connectionId, 'other-model')");
  for (let k = 0; k < 3; k++) { h.calls[k].resolve(sse(NOTES[k])); await until(() => h.calls.length === k + 2); }
  h.calls[3].resolve(sse(FINAL));
  await running;
  assert.deepEqual(h.calls.map(c => c.body.model), ["test-model", "test-model", "test-model", "test-model"]);
  assert.equal(h.run("cfg.selection.model"), "other-model");
});

// The survey read to page 4 of 8 with its file kept: the run reads the rest from the file first, and a model picked meanwhile, whose own
// limit of 1,000,000 would make all of it one part, changes nothing: the parts are pages 1-3, 4-6 and 7-8, as the limit of 2,000 makes them
test("a model picked while a PDF is read again from its file gets none of the run, which keeps the parts of the model it was pressed for", async () => {
  const h = await setup({ source: { ...survey(), text: SURVEY.join("\n\n").slice(0, 2000), pages: survey().pages.slice(0, 4), pagesRead: 4, totalChars: 2326 } });
  h.ctx.full = survey();
  h.run("src.pdfBlob = new Blob(['%PDF']); testGate = Promise.withResolvers(); pdfParse = async () => { await testGate.promise; return { text: full.text, pages: full.pages, pagesRead: 8, totalPages: 8, totalChars: full.text.length }; }");
  const running = press(h);
  await tick();
  await h.run("selectModel(cfg.selection.connectionId, 'other-model')");
  h.run("testGate.resolve()");
  await until(() => h.calls.length === 3);
  assert.deepEqual(h.calls.map(c => [c.body.model, [...c.body.messages[1].content.matchAll(/\[S1 p(\d+)\]\n/g)].map(m => Number(m[1]))]), [["test-model", [1, 2, 3]], ["test-model", [4, 5, 6]], ["test-model", [7, 8]]]);
  for (let k = 0; k < 3; k++) h.calls[k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 4);
  h.calls[3].resolve(sse(FINAL));
  await running;
  assert.deepEqual([h.calls[3].body.model, h.run("src.partsRead"), h.run("src.summary")], ["test-model", 3, FINAL]);
});

test("a Local-only workspace with a hosted model selected is refused before any part is sent", async () => {
  const h = await setup();
  // the character limit and the concurrency are the selected model's own settings
  await h.run(`(async () => { const zai = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI" }); await saveCfg({ connections: [...cfg.connections, zai] });
    await selectModel(zai.id, "glm-5.4"); await saveCfg({ maxChars: 2000 }); })()`);
  assert.equal(h.run("partsOffer(src).label"), "Summarize all of it (4 more requests to Z.AI, each counted against your plan)");
  h.run("workspace.localOnly = true");
  await press(h);
  assert.equal(h.calls.length, 0);
  assert.equal(h.node("err").textContent, "Part 1 of 3: This workspace is local-only, and Z.AI is not on this machine or network. Choose a local model.");
  assert.equal(h.run("src.summary"), "A cut summary [S1 p2].");
  // a workspace that once held what a Local-only workspace saved stays local too
  h.run("workspace.localOnly = false; workspace.heldPrivate = true");
  await press(h);
  assert.equal(h.calls.length, 0);
  assert.match(h.node("err").textContent, /^Part 1 of 3: This workspace held material saved in a Local-only workspace, so it goes only to local models/);
  assert.equal(h.run("src.partsRead"), undefined);
});

test("the result is saved, restored from History, exported and imported like any summary; a file's parts count is checked", async () => {
  const h = await setup({ stored: { rememberHistory: true } });
  const running = press(h);
  await until(() => h.calls.length === 3);
  for (let k = 0; k < 3; k++) h.calls[k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 4);
  h.calls[3].resolve(sse(FINAL));
  await running;
  const saved = plain(await h.run('storeHistory("get", "ws")')).sources[0];
  assert.deepEqual([saved.summary, saved.partsRead, saved.partsNotes.startsWith("Notes on the 3 parts of [S1] Harbour survey, in order:")], [FINAL, 3, true]);
  await h.run('newWorkspace(); restoreConversation("ws")');
  assert.equal(h.run("readLine(conversationSource)"), "Read: all 8 pages, in 3 parts");
  const file = await h.run('portableValue(workspaceSnapshot()).then(data => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: data }))');
  await h.run(`importWorkspace(${JSON.stringify(file)})`);
  assert.deepEqual(plain(h.run("[workspace.sources[0].partsRead, readLine(workspace.sources[0])]")), [3, "Read: all 8 pages, in 3 parts"]);
  for (const [partsRead, partsNotes] of [[13, "n"], [1, "n"], [0, "n"], [2.5, "n"], ["3", "n"], [-1, "n"], [3, undefined], [3, 7], [undefined, "n"]]) {
    const bundle = JSON.parse(file);
    Object.assign(bundle.workspace.sources[0], { partsRead, partsNotes });
    await assert.rejects(h.run(`importWorkspace(${JSON.stringify(JSON.stringify(bundle))})`), /Invalid source\./, JSON.stringify([partsRead, partsNotes]));
  }
});

test("Continue on a summary made in parts carries on from its notes, not from the beginning of the source", async () => {
  const h = await setup();
  const running = press(h);
  await until(() => h.calls.length === 3);
  for (let k = 0; k < 3; k++) h.calls[k].resolve(sse(NOTES[k]));
  await until(() => h.calls.length === 4);
  h.calls[3].resolve(sse("The tide at Kelder rises", "length"));
  await running;
  const notes = h.run("src.partsNotes"), going = h.run("continueAnswer($('sumBody'))");
  await until(() => h.calls.length === 5);
  const asked = body(h, 4).messages;
  assert.ok(asked[1].content.startsWith(`${HEAD}\n${notes}\n\nSummarize the supplied pdf. Produce `) && asked[1].content.endsWith(KEEP));
  assert.equal(asked.at(-2).content, "The tide at Kelder ");
  h.calls[4].resolve(sse("4.6 metres [S1 p7]."));
  await going;
  assert.equal(h.run("src.summary"), "The tide at Kelder 4.6 metres [S1 p7].");
  assert.equal(h.run("readLine(src)"), "Read: all 8 pages, in 3 parts");
});

// Notes fitted to a room never pass it: a lead longer than half of the room (a source's title of thousands of characters) keeps that
// half. A part's result of thousands of items is cut in a few rounds, its longest list giving up many items at once: 12 parts of 2,000
// cards, 2.3 MB, took 7.6 s when each card cost a round, and the cards kept are each part's first.
test("notes fitted to a room never pass it, and a result of thousands of items is cut in a few rounds", () => {
  const h = panel();
  h.ctx.long = `Notes on the 3 parts of [S1] ${"T".repeat(3000)}, in order:\n\n` + [1, 2, 3].map(k => `### Part ${k}: pages ${k}\n\n${`- a note [S1 p${k}]\n`.repeat(50)}`).join("\n\n");
  for (const n of [2500, 1000]) assert.ok(h.run(`fitNotes(long, ${n}).length`) <= n, String(n));
  const card = i => ({ front: `Question ${i} about the survey`, back: `Answer ${i} [S1 p1]`, source: "S1" });
  h.ctx.big = "Made from [S1] Survey, part by part:\n\n" + Array.from({ length: 12 }, (_, k) => `### Part ${k + 1}: pages ${k + 1}\n\n${JSON.stringify({ cards: Array.from({ length: 2000 }, (_, i) => card(i)) })}`).join("\n\n");
  const started = Date.now(), fitted = h.run("fitNotes(big, 20000)"), took = Date.now() - started;
  assert.ok(fitted.length <= 20000 && took < 1000, `${fitted.length} characters in ${took} ms`);
  const kept = [...fitted.matchAll(/^\{.*\}$/gm)].map(m => JSON.parse(m[0]).cards);
  assert.equal(kept.length, 12);
  assert.ok(kept.every(cards => cards.length > 0 && cards.every((c, i) => c.front === `Question ${i} about the survey`)));
});

// A lead cut to half of the room ends on its blank line, so part 1's heading still starts a line, and never inside a character; a
// part's result in JSON that no list can shorten (mind maps whose titles run to thousands of characters) cuts its longest strings and
// stays JSON
test("a cut lead keeps its blank line and whole characters, and a result no list can shorten stays JSON", () => {
  const h = panel();
  h.ctx.emoji = `Notes on the 3 parts of [S1] ${"\u{1F600}".repeat(1500)}, in order:\n\n` + [1, 2, 3].map(k => `### Part ${k}: pages ${k}\n\n${`- a note [S1 p${k}]\n`.repeat(50)}`).join("\n\n");
  const cut = h.run("fitNotes(emoji, 2500)");
  assert.ok(cut.length <= 2500 && cut.isWellFormed() && /\n\n### Part 1: /.test(cut), cut.slice(0, 80));
  h.ctx.maps = "Made from [S1] Survey, part by part:\n\n" + [1, 2, 3].map(k => `### Part ${k}: pages ${k}\n\n${JSON.stringify({ title: "w".repeat(3000), branches: [] })}`).join("\n\n");
  const maps = h.run("fitNotes(maps, 6000)"), bodies = [...maps.matchAll(/^\{.*\}$/gm)].map(m => JSON.parse(m[0]));
  assert.ok(maps.length <= 6000, String(maps.length));
  assert.deepEqual(bodies.map(b => [b.title.endsWith("…"), b.branches.length]), [[true, 0], [true, 0], [true, 0]]);
});
