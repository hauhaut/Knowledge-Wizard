// Conversation trimming: a request carries the sources (up to their limit), the source summaries, the question and the
// newest turn first; older turns take what the window has left, newest first, and the oldest are left out. The expected counts are worked
// out by hand: a window, minus the detailed answer (10,000 tokens), the reasoning headroom of a server whose levels are unknown (32,000)
// and the spare 2,000, times the characters per token (3.0 before a request is measured, 3.9 after), less what has priority: the system
// message (a little over 2,400 characters, read from each request) first. In the cases below it changes no count.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const sse = (...events) => new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n");
const answer = (text, usage) => sse({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, ...(usage ? [{ choices: [], usage }] : []));
const textChars = body => body.messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : m.content.filter(p => p.type === "text").reduce((k, p) => k + p.text.length, 0)), 0);
const count = (text, ch) => text.split(ch).length - 1;

// a detailed answer is 10,000 tokens, about 39,000 characters at 3.9 characters per token; a turn is 100 + 39,000 = 39,100 characters
const TURN = 39100;
const turns = n => Array.from({ length: n }, (_, i) => ({ question: `Q${i} `.padEnd(100, "q"), answer: `A${i} `.padEnd(39000, "a") }));
const QUESTION = "w".repeat(100);

async function setup({ window, cpt, sourceChars = 10000, turnCount }) {
  const h = panel();
  await h.run("init()");
  h.run(`cfg.length = "detailed"; cfg.contextFallback = ${window}`);
  if (cpt) await h.run(`saveProfile(cfg.selection, { charsPerToken: ${cpt} })`);
  h.ctx.history = turns(turnCount);
  h.run(`workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: "https://example.test", status: "loaded", kind: "article", text: "Ω".repeat(${sourceChars}) }]; conversationTurns = history`);
  return h;
}
async function ask(h) {
  h.node("chatInput").value = QUESTION;
  const asked = h.run("sendFollowUp()");
  while (!h.calls.length) await tick();
  const body = h.calls.at(-1).body;
  h.calls.at(-1).resolve(answer("ok"));
  await asked;
  return body;
}
// the turns a request carries: the questions of its user messages after the sources, less the new question
const carried = body => body.messages.slice(2, -1).filter(m => m.role === "user").map(m => m.content.split(" ")[0]);

// [window, characters per token, turns in the conversation, turns the request carries]
// characters = (window - 10,000 - 32,000 - 2,000) x characters per token; room for turns = that - 10,000 (the source) - 100 (the question)
const CASES = [
  // 218,144 tokens x 3.0 = 654,432; room 644,332; 16 turns are 625,600 and 17 are 664,700
  [262144, 3.0, 20, 16],
  // 218,144 x 3.9 = 850,761.6 -> 850,761; room 840,661; 21 turns are 821,100 and 22 are 860,200
  [262144, 3.9, 25, 21],
  // 1,004,576 tokens x 3.0 = 3,013,728; room 3,003,628; 76 turns are 2,971,600 and 77 are 3,010,700
  [1048576, 3.0, 80, 76],
  // 1,004,576 x 3.9 = 3,917,846.4 -> 3,917,846; room 3,907,746; 99 turns are 3,870,900 and 100 are 3,910,000
  [1048576, 3.9, 105, 99],
];
for (const [window, cpt, total, kept] of CASES) test(`${window.toLocaleString("en")} tokens at ${cpt} characters per token: ${total} turns of 39,100 characters send the newest ${kept}, the sources whole`, async () => {
  const h = await setup({ window, cpt: cpt === 3.0 ? undefined : cpt, turnCount: total });
  const body = await ask(h);
  const left = total - kept;
  assert.deepEqual(carried(body), Array.from({ length: kept }, (_, i) => `Q${left + i}`), "the newest turns, oldest of them first");
  assert.equal(count(body.messages[1].content, "Ω"), 10000, "the source goes whole");
  assert.equal(h.run("conversationTurns.at(-1).left"), left, "the turn that was asked records how many earlier turns were left out");
  assert.equal(h.run("conversationTurns.length"), total + 1);
  assert.ok(textChars(body) < (window - 10000 - 32000 - 2000) * cpt, "and the request fits");
});

test("a conversation that fits is sent whole and records nothing", async () => {
  const h = await setup({ window: 262144, turnCount: 16 }); // 16 turns are 625,600 of the 644,332 the turns may have
  const body = await ask(h);
  assert.equal(carried(body).length, 16);
  assert.equal(h.run("conversationTurns.at(-1).left"), undefined);
});

test("the sources keep their size and the turns give way: 300,000 characters of source leave room for 8 turns, not for 20 cut down to 2,000 characters of source", async () => {
  // room = 654,432 - the system message (a little over 2,400 characters) - 300,000 - 100, under 351,900: 8 turns are 312,800 and 9 are 351,900
  const h = await setup({ window: 262144, sourceChars: 300000, turnCount: 20 });
  const body = await ask(h);
  const room = 654432 - body.messages[0].content.length - 300000 - 100;
  assert.ok(room >= 8 * TURN && room < 9 * TURN, String(room));
  assert.equal(carried(body).length, 8);
  assert.equal(count(body.messages[1].content, "Ω"), 300000);
  assert.equal(h.run("conversationTurns.at(-1).left"), 12);
});

test("the source summaries stay when turns are left out", async () => {
  const h = await setup({ window: 262144, sourceChars: 10000, turnCount: 20 });
  h.run('workspace.sources[0].summary = "SUMMARY OF THE DOC"');
  const body = await ask(h);
  assert.ok(body.messages.some(m => m.role === "assistant" && m.content === "## [S1] Doc\n\nSUMMARY OF THE DOC"));
  // the summary's 31 characters are taken from the turns' room: 644,332 - 31 = 644,301 still holds 16 turns
  assert.equal(body.messages.filter(m => m.role === "assistant").length, 1 + 16);
});

test("the newest turn always stays: a source as large as the window is cut to make room for it, as before", async () => {
  // room = 654,432 - 1,000,000 - 100 < 0, so only the newest turn: the source gets 654,432 - 39,100 - 100 = 615,232, less the system message
  // (the 24,000 characters kept for a model that may read the cut part are for the setting that lets it: tests/unit/source-tools.test.cjs)
  const h = await setup({ window: 262144, sourceChars: 1000000, turnCount: 20 });
  const body = await ask(h);
  assert.deepEqual(carried(body), ["Q19"]);
  assert.equal(count(body.messages[1].content, "Ω"), 615232 - body.messages[0].content.length);
  assert.equal(h.run("conversationTurns.at(-1).left"), 19);
});

// ---------- a refusal ----------
// llama.cpp's refusal (tests/unit/llm.test.cjs cites its source): the prompt's tokens and the window
const refuse = (p, w) => JSON.stringify({ error: { code: 400, message: `request (${p} tokens) exceeds the available context size (${w} tokens), try increasing it`, type: "exceed_context_size_error", n_prompt_tokens: p, n_ctx: w } });
// an engine of `window` tokens that counts characters / cpt and refuses what does not fit; returns what it saw
async function serve(h, run, { window, cpt }) {
  let settled = false, served = 0;
  const seen = [], outcome = run.then(v => { settled = true; return v; }, e => { settled = true; throw e; });
  outcome.catch(() => {});
  while (!settled) {
    await tick();
    for (; served < h.calls.length; served++) {
      const call = h.calls[served], prompt = Math.ceil(textChars(call.body) / cpt);
      seen.push({ body: call.body, chars: count(call.body.messages[1].content, "Ω"), prompt, accepted: prompt <= window });
      call.resolve(prompt <= window ? answer("ok", { prompt_tokens: prompt, completion_tokens: 2 }) : new Response(refuse(prompt, window), { status: 400 }));
    }
  }
  await outcome;
  return seen;
}
async function refused({ window, turnCount }) {
  const h = await setup({ window: 1000000, sourceChars: 100000, turnCount });
  h.run("cfg.length = 'medium'; cfg.contextFallback = 1000000"); // the user's window is far larger than the engine's
  h.node("chatInput").value = QUESTION;
  const seen = await serve(h, h.run("sendFollowUp()"), { window, cpt: 3.5 });
  return { h, seen };
}

test("a refusal takes out the oldest turns before it cuts the sources", async () => {
  // 12 turns are 469,200 characters and the source 100,000, so about 570,500 characters, 163,000 tokens at 3.5. The engine's 120,000-token
  // window keeps a tenth back besides the 5,000-token answer and the 32,000 of headroom: the prompt may hold 0.9 x 120,000 - 37,000 =
  // 71,000 tokens, so 92,000 tokens, about 322,000 characters, go. The turns may give 11 x 39,100 = 430,100 of them: the sources stay, and
  // of the 469,200 characters of turns about 147,200 are left, which holds 3 turns (117,300) and not 4 (156,400)
  const { h, seen } = await refused({ window: 120000, turnCount: 12 });
  assert.deepEqual(seen.map(s => s.accepted), [false, true]);
  assert.deepEqual([seen[0].chars, seen[1].chars], [100000, 100000], "the sources are not cut");
  assert.equal(seen[0].body.messages.filter(m => m.role === "assistant").length, 12);
  assert.deepEqual(carried(seen[1].body), ["Q9", "Q10", "Q11"]);
  assert.equal(h.run("conversationTurns.at(-1).left"), 9);
});

test("only when no older turn is left does a refusal cut the sources below their fitted size", async () => {
  // a 60,000-token engine: 0.9 x 60,000 - 37,000 = 17,000 tokens may be sent, so 146,000 tokens, about 511,000 characters, go.
  // The 11 older turns give 430,100; the source gives the other 80,900 or so: 100,000 - 80,900 = about 19,100 characters would stay, less
  // the 3,818 characters the drawing formats add to the system prompt (workspace.js DIAGRAM_GUIDANCE and VISUAL_GUIDANCE with the
  // sentences on when to draw): about 15,140 (340 more before the card format named series, lines, scatters, deeper trees and the
  // quiz; 17,609 with the 1,360 of the 1.1 card format, 18,968 before any)
  const { h, seen } = await refused({ window: 60000, turnCount: 12 });
  assert.deepEqual(seen.map(s => s.accepted), [false, true]);
  assert.deepEqual(carried(seen[1].body), ["Q11"], "the newest turn stays");
  assert.ok(seen[1].chars > 14200 && seen[1].chars < 16200, String(seen[1].chars));
  assert.equal(h.run("conversationTurns.at(-1).left"), 11);
});

test("the retry says what it leaves out", async () => {
  const h = await setup({ window: 1000000, sourceChars: 100000, turnCount: 12 });
  h.run("cfg.length = 'medium'; globalThis.phases = []; setPhase = text => { phases.push(text); }");
  h.node("chatInput").value = QUESTION;
  await serve(h, h.run("sendFollowUp()"), { window: 120000, cpt: 3.5 });
  const note = h.ctx.phases.find(text => text.startsWith("Too long for this model"));
  assert.match(note, /^Too long for this model's window \(120,000 tokens\)\. Retrying with 100,000 characters of source text and 9 earlier turns left out…$/);
});

test("Studio's structured requests leave out the oldest turns too", async () => {
  // as the first case, 16 of 20 turns: the instruction and its schema take a few hundred characters of the 18,732 between 16 turns and 17
  const h = await setup({ window: 262144, turnCount: 20 });
  const asking = h.run(`askStructured("x".repeat(100), { type: "object" }, new AbortController().signal)`);
  while (!h.calls.length) await tick();
  const body = h.calls[0].body;
  h.calls[0].resolve(answer("{}"));
  await asking;
  assert.equal(body.messages.filter(m => m.role === "assistant").length, 16);
});
