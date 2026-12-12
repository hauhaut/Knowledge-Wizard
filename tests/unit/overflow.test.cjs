// Overflow: when the server refuses a request as too long, KW shrinks the text it actually sent, using the
// numbers in the refusal, and asks once more. The oracle is a fake engine that counts tokens itself (characters / 3.5, a ratio the
// panel does not know) and refuses in each real engine's own words (the strings of tests/unit/llm.test.cjs, which cite their sources):
// the retry has to fit what that engine says it can take, and must not throw away most of what would have fitted.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel, article } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const sse = (...events) => new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n");
const answer = (text, usage) => sse({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, ...(usage ? [{ choices: [], usage }] : []));
const textChars = body => body.messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : m.content.filter(p => p.type === "text").reduce((k, p) => k + p.text.length, 0)), 0);
const omegas = body => body.messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.split("Ω").length - 1 : 0), 0);
const omega = n => "Ω".repeat(n);
const err = (message, extra = {}) => JSON.stringify({ error: { message, ...extra } });

// name, whether the number it reports counts the answer's tokens too, and how it words the refusal for `p` prompt tokens, `c` completion tokens, window `w`
const ENGINES = [
  ["OpenAI", true, (p, c, w) => err(`This model's maximum context length is ${w} tokens. However, you requested ${p + c} tokens (${p} in the messages, ${c} in the completion). Please reduce the length of the messages or completion.`, { code: "context_length_exceeded" })],
  ["OpenAI, input only", false, (p, c, w) => err(`This model's maximum context length is ${w} tokens. However, your messages resulted in ${p} tokens. Please reduce the length of the messages.`, { code: "context_length_exceeded" })],
  ["OpenRouter", true, (p, c, w) => err(`This endpoint's maximum context length is ${w} tokens. However, you requested about ${p + c} tokens (${p} of text input, ${c} in the output). Please reduce the length of either one, or use the "middle-out" transform to compress your prompt automatically.`, { code: 400 })],
  ["vLLM v1", false, (p, c, w) => JSON.stringify({ object: "error", message: `The decoder prompt (length ${p}) is longer than the maximum model length of ${w}. Make sure that \`max_model_len\` is no smaller than the number of text tokens.`, type: "BadRequestError", param: null, code: 400 })],
  ["vLLM pre-v1", true, (p, c, w) => JSON.stringify({ object: "error", message: `This model's maximum context length is ${w} tokens. However, you requested ${p + c} tokens (${p} in the messages, ${c} in the completion). Please reduce the length of the messages or completion.`, type: "BadRequestError", code: 400 })],
  ["SGLang total", true, (p, c, w) => `Requested token count exceeds the model's maximum context length of ${w} tokens. You requested a total of ${p + c} tokens: ${p} tokens from the input messages and ${c} tokens for the completion. Please reduce the number of tokens in the input messages or the completion to fit within the limit.`],
  ["SGLang input", false, (p, c, w) => `The input (${p} tokens) is longer than the model's context length (${w} tokens).`],
  ["llama.cpp", false, (p, c, w) => JSON.stringify({ error: { code: 400, message: `request (${p} tokens) exceeds the available context size (${w} tokens), try increasing it`, type: "exceed_context_size_error", n_prompt_tokens: p, n_ctx: w } })],
];
// engines that name no numbers (Z.AI captured live 2026-11-30)
const SILENT = [
  ["Z.AI", () => err("Prompt exceeds max length", { code: "1261" })],
  ["OpenAI window wording", () => err("Your input exceeds the context window of this model. Please adjust your input and try again.", { code: "context_length_exceeded" })],
];

// answers every chat request like an engine with `window` tokens of context would, until `run` settles; returns the requests it saw
async function serve(h, run, { window, cpt, countsAnswer = false, refuse }) {
  let settled = false, served = 0;
  const seen = [], outcome = run.then(v => { settled = true; return v; }, e => { settled = true; throw e; });
  outcome.catch(() => {});
  while (!settled) {
    await tick();
    for (; served < h.calls.length; served++) {
      const call = h.calls[served], prompt = Math.ceil(textChars(call.body) / cpt), completion = call.body.max_tokens;
      seen.push({ chars: omegas(call.body), prompt, accepted: prompt + (countsAnswer ? completion : 0) <= window });
      call.resolve(seen.at(-1).accepted ? answer("ok", { prompt_tokens: prompt, completion_tokens: 2 }) : new Response(refuse(prompt, countsAnswer ? completion : 0, window), { status: 400 }));
    }
  }
  await outcome.catch(() => {});
  return seen;
}

const bigPage = n => async () => [{ result: { ...article, text: omega(n) } }];

for (const [name, countsAnswer, refuse] of ENGINES) test(`${name}: a refusal for too long is answered with a request that fits, sent once more`, async () => {
  const h = panel();
  await h.run("init()");
  await h.run("saveCfg({ contextTokens: 1000000 })"); // the user typed a window the server does not have, so the first request is too long
  h.chrome.scripting.executeScript = bigPage(600000);
  h.run("globalThis.phases = []; setPhase = text => { phases.push(text); }");
  const seen = await serve(h, h.run('summarize("auto")'), { window: 131072, cpt: 3.5, countsAnswer, refuse });
  assert.deepEqual(seen.map(s => s.accepted), [false, true], "refused once, then accepted");
  assert.equal(seen[0].chars, 600000, "the first request carried the whole source");
  // the server could take (131,072 - the answer it counts) x 3.5 characters; a retry that keeps a third of that has not thrown the source away
  const room = (131072 - (countsAnswer ? 37000 : 0)) * 3.5;
  assert.ok(seen[1].chars > room / 3 && seen[1].chars < seen[0].chars, `${seen[1].chars} of ${room} that would fit`);
  assert.equal(h.run("workspace.sources[0].status"), "ready");
  assert.ok(h.ctx.phases.some(text => text === `Too long for this model's window (131,072 tokens). Retrying with ${seen[1].chars.toLocaleString()} characters of source text…`), h.ctx.phases.join(" | "));
});

for (const [name, refuse] of SILENT) test(`${name}: a refusal without numbers halves what was sent, not the limit`, async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // pinned: the numbers below are worked out for this window, not the 262,144 default
  // the window is right but this text is denser than 3.0 characters per token: 2.0
  h.chrome.scripting.executeScript = bigPage(600000);
  const seen = await serve(h, h.run('summarize("auto")'), { window: 131072, cpt: 2.0, refuse });
  assert.deepEqual(seen.map(s => s.accepted), [false, true]);
  const first = 276216 - h.run("workspaceSystem().length");
  assert.equal(seen[0].chars, first, "the window's own budget at 3.0 characters per token, less the system message");
  assert.equal(seen[1].chars, first / 2 | 0, "half of what was sent");
});

test("a 200,000-character source that overflows is retried smaller, which 0.9.3's halving of the 1,000,000 limit never did", async () => {
  const h = panel();
  await h.run("init()");
  await h.run("saveCfg({ contextTokens: 1000000 })");
  h.chrome.scripting.executeScript = bigPage(200000);
  const [, , refuse] = ENGINES.find(e => e[0] === "llama.cpp");
  const seen = await serve(h, h.run('summarize("auto")'), { window: 50000, cpt: 3.5, refuse });
  assert.equal(seen[0].chars, 200000);
  assert.deepEqual(seen.map(s => s.accepted), [false, true]);
  assert.ok(seen[1].chars < 200000);
});

test("only one retry: a second refusal is the answer", async () => {
  const h = panel();
  await h.run("init()");
  await h.run("saveCfg({ contextTokens: 1000000 })");
  h.chrome.scripting.executeScript = bigPage(600000);
  const [, , refuse] = ENGINES.find(e => e[0] === "llama.cpp");
  const seen = await serve(h, h.run('summarize("auto")'), { window: 500, cpt: 3.5, refuse });
  assert.equal(seen.length, 2);
  assert.match(h.node("err").textContent, /exceeds the available context size/);
  assert.equal(h.run("workspace.sources[0].status"), "error");
});

test("a window only a refusal revealed is kept for the next request; one the user typed is not replaced", async () => {
  const [, , refuse] = ENGINES.find(e => e[0] === "llama.cpp");
  const unknown = panel();
  await unknown.run("init()");
  await unknown.run("saveCfg({ contextFallback: 1000000 })"); // nothing reports this model's window, so 1,000,000 is assumed
  unknown.chrome.scripting.executeScript = bigPage(600000);
  await serve(unknown, unknown.run('summarize("auto")'), { window: 131072, cpt: 3.5, refuse });
  assert.deepEqual(JSON.parse(JSON.stringify(unknown.run("contextWindow(cfg.selection)"))), { tokens: 131072, origin: "seen" });
  const typed = panel();
  await typed.run("init()");
  await typed.run("saveCfg({ contextTokens: 1000000 })");
  typed.chrome.scripting.executeScript = bigPage(600000);
  await serve(typed, typed.run('summarize("auto")'), { window: 131072, cpt: 3.5, refuse });
  assert.deepEqual(JSON.parse(JSON.stringify(typed.run("contextWindow(cfg.selection)"))), { tokens: 1000000, origin: "user" });
});

test("a follow-up that overflows is rebuilt from a smaller cut of its sources", async () => {
  const h = panel();
  await h.run("init()");
  await h.run("saveCfg({ contextTokens: 1000000 })");
  h.run(`workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: "https://example.test", status: "loaded", kind: "article", text: "Ω".repeat(600000) }]`);
  h.node("chatInput").value = "What does it say?";
  const [, , refuse] = ENGINES.find(e => e[0] === "llama.cpp");
  const seen = await serve(h, h.run("sendFollowUp()"), { window: 131072, cpt: 3.5, refuse });
  assert.deepEqual(seen.map(s => s.accepted), [false, true]);
  assert.ok(seen[1].chars < seen[0].chars && seen[1].chars > 100000, String(seen[1].chars));
  assert.equal(h.run("conversationTurns.length"), 1, "the question was answered once");
});

test("a workspace item that overflows is rebuilt from a smaller cut, and the other items are not touched", async () => {
  const h = panel();
  await h.run("init()");
  await h.run("saveCfg({ contextTokens: 1000000 })");
  h.chrome.scripting.executeScript = bigPage(600000);
  h.run(`workspace = { id: "w", multi: true, sources: [{ id: "a", ref: "S1", title: "Doc", tabId: 202, url: "${article.url}", kind: "article", text: "", status: "queued" }] }`);
  const [, , refuse] = ENGINES.find(e => e[0] === "llama.cpp");
  const seen = await serve(h, h.run("runWorkspace()"), { window: 131072, cpt: 3.5, refuse });
  assert.deepEqual(seen.map(s => s.accepted), [false, true]);
  assert.equal(h.run("workspace.sources[0].status"), "ready");
  assert.equal(h.run("workspace.sources[0].usedChars"), seen[1].chars, "the card reports what was sent");
});
