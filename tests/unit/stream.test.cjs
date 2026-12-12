// Stream robustness: a stream that goes quiet is dropped and its answer kept, and a rate limit's Retry-After is
// waited out in view and retried once. Real timers, so the profile's interval and the waits are fractions of a second.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const enc = text => new TextEncoder().encode(text);
const chunk = delta => enc("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n");
const answer = text => new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }) + "\n\ndata: [DONE]\n\n");

// the response of a request that streams until the test closes it, and errors out when the request is aborted, as a real fetch body does
function open(call) {
  let body;
  const stream = new ReadableStream({ start(controller) { body = controller; } });
  call.signal.addEventListener("abort", () => body.error(call.signal.reason));
  call.resolve(new Response(stream));
  return body;
}
async function ask(h, { seconds } = {}) {
  await h.run("init()");
  if (seconds) await h.run(`saveProfile(cfg.selection, { stallSeconds: ${seconds} })`);
  const phases = [];
  h.ctx.phase = text => phases.push(text);
  const pending = h.run('streamChat([{ role: "user", content: "Question" }], 100, $("sumBody"), (globalThis.ctl = new AbortController()).signal, phase)');
  return { pending, phases };
}

test("a stream that goes quiet is cut off, and the answer so far is kept as stalled", async () => {
  const h = panel();
  const { pending } = await ask(h, { seconds: 0.05 });
  const body = open(h.calls[0]);
  body.enqueue(chunk({ content: "The answer so far" }));
  assert.equal(await pending, "The answer so far");
  assert.equal(h.calls[0].signal.aborted, true, "the server is told to stop");
  assert.equal(h.run("workspace.lastUsage.fin"), "stalled");
  assert.equal(h.run("workspace.lastUsage.timing.firstAnswerMs >= 0"), true);
});

test("a stall while the model is still thinking has no answer to keep, so it is an error that says so", async () => {
  const h = panel();
  const { pending } = await ask(h, { seconds: 0.05 });
  open(h.calls[0]).enqueue(chunk({ reasoning_content: "Let me think" }));
  await assert.rejects(pending, /no data for 0\.05 s.*thinking/i);
});

test("the watch starts with the first data: a long prompt that is still being read is not a stall", async () => {
  const h = panel();
  const { pending } = await ask(h, { seconds: 0.05 });
  await delay(200);
  const body = open(h.calls[0]);
  body.enqueue(chunk({ content: "Done" }));
  body.close();
  assert.equal(await pending, "Done");
  assert.equal(h.run("workspace.lastUsage.fin"), "");
});

test("a stream that keeps sending is never a stall, however long it runs", async () => {
  const h = panel();
  const { pending } = await ask(h, { seconds: 0.1 });
  const body = open(h.calls[0]);
  for (let i = 0; i < 8; i++) { body.enqueue(chunk({ content: "x" })); await delay(40); }
  body.close();
  assert.equal(await pending, "xxxxxxxx");
});

// An answer is drawn once a frame while it streams. A frame lexes the Markdown again only from its last blocks, so a frame of an
// answer of a few hundred KB costs what a frame of a short one does (816 KB had taken 2.4 s a frame, all of it lexing); the final
// render lexes the whole answer once.
test("a frame of a long streamed answer lexes only its last blocks, and the final render the whole answer once", async t => {
  const h = panel();
  const { pending } = await ask(h);
  const body = open(h.calls[0]), lexed = [], { Lexer } = h.run("marked"), lex = Lexer.prototype.lex;
  Lexer.prototype.lex = function (src) { lexed.push(src.length); return lex.call(this, src); };
  t.after(() => { Lexer.prototype.lex = lex; });
  const frame = async content => { body.enqueue(chunk({ content })); for (let i = 0; i < 5; i++) await tick(); h.paint(); };
  const start = Array.from({ length: 2000 }, (_, i) => `Paragraph ${i} explains **cone ${i}** and _kiln_ with a [link](https://example.test/${i}).\n\n`).join("");
  await frame(start);
  assert.deepEqual(lexed.splice(0), [start.length], "the first frame lexes what has arrived");
  for (let i = 0; i < 10; i++) await frame(`More words ${i}. `);
  const frames = lexed.splice(0);
  assert.equal(frames.length, 10);
  assert.ok(frames.every(length => length < 1000), `each later frame lexes its last blocks only: ${frames}`);
  body.close();
  const text = await pending;
  assert.deepEqual(lexed, [text.length], "the final render lexes the whole answer");
});

test("the default interval is 120 seconds", async () => {
  const h = panel();
  assert.equal(h.run("STALL_SECONDS"), 120);
  const { pending } = await ask(h);
  const body = open(h.calls[0]);
  body.enqueue(chunk({ content: "ok" }));
  body.close();
  await pending;
});

test("a rate limit with Retry-After is waited out in view and the request is sent once more", async () => {
  const h = panel();
  const { pending, phases } = await ask(h);
  h.calls[0].resolve(new Response('{"error":{"message":"slow down"}}', { status: 429, headers: { "retry-after": "0.05" } }));
  while (h.calls.length < 2) await tick();
  assert.ok(phases.some(text => /^Rate limited\. Retrying in 1 s…$/.test(text)), phases.join(" | "));
  assert.deepEqual(h.calls[1].body, h.calls[0].body, "the same request");
  h.calls[1].resolve(answer("Through"));
  assert.equal(await pending, "Through");
});

// OpenRouter's 429 for the shared upstream pool carries no Retry-After; it counts as 15 seconds
test("a shared-pool rate limit without Retry-After is waited out as 15 seconds", async () => {
  const h = panel();
  const { pending, phases } = await ask(h);
  h.calls[0].resolve(new Response('{"error":{"message":"Provider returned error","code":429,"metadata":{"limit_source":"upstream_provider_shared_pool"}}}', { status: 429 }));
  await delay(30);
  assert.deepEqual(phases, ["Rate limited. Retrying in 15 s…"]);
  h.run("ctl.abort()");
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(h.calls.length, 1);
});

test("a 429 without Retry-After that is not the shared pool is an error, as before", async () => {
  const h = panel();
  const { pending } = await ask(h);
  h.calls[0].resolve(new Response('{"error":{"message":"rate limited","code":429}}', { status: 429 }));
  await assert.rejects(pending, e => e.status === 429);
  assert.equal(h.calls.length, 1);
});

test("a second rate limit is the answer: one retry only", async () => {
  const h = panel();
  const { pending } = await ask(h);
  h.calls[0].resolve(new Response("{}", { status: 429, headers: { "retry-after": "0.05" } }));
  while (h.calls.length < 2) await tick();
  h.calls[1].resolve(new Response("{}", { status: 429, headers: { "retry-after": "0.05" } }));
  await assert.rejects(pending, e => e.status === 429 && e.retryAfter === 0.05);
  await delay(150);
  assert.equal(h.calls.length, 2);
});

test("a wait longer than two minutes is reported, not slept through", async () => {
  const h = panel();
  const { pending } = await ask(h);
  h.calls[0].resolve(new Response("{}", { status: 429, headers: { "retry-after": "121" } }));
  await assert.rejects(pending, /retry in 121 s/);
  assert.equal(h.calls.length, 1);
});

test("Stop during the countdown ends it without another request", async () => {
  const h = panel();
  const { pending } = await ask(h);
  h.calls[0].resolve(new Response("{}", { status: 429, headers: { "retry-after": "60" } }));
  await delay(30);
  h.run("ctl.abort()");
  await assert.rejects(pending, { name: "AbortError" });
  assert.equal(h.calls.length, 1);
});
