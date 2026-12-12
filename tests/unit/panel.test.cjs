const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel, article } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);

function response(...chunks) {
  return new Response(chunks.map(content => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n").join("") + "data: [DONE]\n\n");
}

test("replacing a summary keeps Stop connected to the current request", async () => {
  const h = panel();
  await h.run("init()");
  const first = h.run('summarize("auto")');
  await tick();
  const second = h.run('summarize("auto")');
  await first;
  await tick();
  assert.equal(h.node("btnStop").hidden, false);
  h.node("btnStop").click();
  await second;
  assert.equal(h.calls[1].signal.aborted, true);
});

test("a superseded follow-up cannot restore its draft over a new request", async () => {
  const h = panel();
  await h.run("init()");
  h.run('chatMessages = [{ role: "assistant", content: "summary" }]');
  h.node("chatInput").value = "old question";
  const followUp = h.run("sendFollowUp()");
  await tick();
  const summary = h.run('summarize("auto")');
  h.node("chatInput").value = "new draft";
  await followUp;
  await tick();
  assert.equal(h.node("chatInput").value, "new draft");
  h.calls[1].resolve(response("new summary"));
  await summary;
});

// A question that Stop or a failure ends goes back into the composer, for another try; a draft typed there while it ran is the
// user's next question and stays as it was
for (const end of ["Stop", "a failed request"]) test(`after ${end}, the question goes back only into an empty composer`, async () => {
  const h = panel();
  await h.run("init()");
  h.run('chatMessages = [{ role: "assistant", content: "summary" }]');
  for (const typed of ["Q2 typed while Q1 ran", ""]) {
    h.node("chatInput").value = "Q1";
    const asked = h.run("sendFollowUp()"), n = h.calls.length;
    while (h.calls.length === n) await tick();
    h.node("chatInput").value = typed;
    h.node("chatInput").listeners.input();
    if (end === "Stop") h.node("btnStop").click(); else h.calls.at(-1).resolve(new Response("upstream failed", { status: 400 }));
    await asked;
    assert.deepEqual([h.node("chatInput").value, h.run("workspace.draft")], typed ? [typed, typed] : ["Q1", ""]);
  }
});

test("late extraction from an aborted request cannot replace the new target", async () => {
  const h = panel();
  await h.run("init()");
  const stale = Promise.withResolvers();
  h.chrome.scripting.executeScript = () => stale.promise;
  const first = h.run('summarize("auto")');
  await tick();
  h.chrome.scripting.executeScript = async () => [{ result: { ...article, title: "Current page" } }];
  const second = h.run('summarize("auto")');
  await tick();
  stale.resolve([{ result: { ...article, title: "Old page" } }]);
  await first;
  assert.match(h.node("target").textContent, /Current page/);
  h.calls[0].resolve(response("current summary"));
  await second;
});

test("a pending frame cannot overwrite the completed answer", async () => {
  const h = panel();
  await h.run("init()");
  const result = h.run('streamChat([], 5000, $("sumBody"), new AbortController().signal)');
  h.calls[0].resolve(response("Hello", " world"));
  assert.equal(await result, "Hello world");
  h.paint();
  assert.equal(h.node("sumBody").innerHTML.trim(), "<p>Hello world</p>");
});

test("aborting a stream cancels its pending render", async () => {
  const h = panel();
  await h.run("init()");
  let transport;
  const stream = new ReadableStream({ start(controller) { transport = controller; controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"old answer"}}]}\n\n')); } });
  h.run("globalThis.ctl = new AbortController()");
  const result = h.run('streamChat([], 5000, $("sumBody"), ctl.signal)');
  h.calls[0].resolve(new Response(stream));
  await tick();
  h.ctx.ctl.abort();
  h.node("sumBody").innerHTML = "new answer";
  h.paint();
  assert.equal(h.node("sumBody").innerHTML, "new answer");
  transport.close();
  await assert.rejects(result, { name: "AbortError" });
});

for (const queued of [false, true]) test(`${queued ? "queued" : "live"} actions read their original tab after focus changes`, async () => {
  const h = panel();
  const targets = [];
  h.chrome.scripting.executeScript = async ({ target }) => { targets.push(target.tabId); return [{ result: article }]; };
  if (queued) h.chrome.storage.session.get = async () => ({ pending: { mode: "auto", tabId: 101, t: Date.now() } });
  await h.run("init()");
  h.chrome.runtime.getURL = path => "chrome-extension://kw/" + path;
  if (!queued) h.events.message({ cmd: "summarize", mode: "auto", tabId: 101 }, { url: "chrome-extension://kw/src/background/background.js" }); // background.js sends it
  await tick();
  assert.deepEqual(targets, [101]);
  h.calls[0].resolve(response("original tab summary"));
  await tick();
});

// background.js queues an action in session storage for a panel that is still opening, and sends it to the open views: one action
// runs once, so a panel opened again within the 15 seconds the queue is kept does not run it a second time
test("an action the side panel took from the worker's message does not run again when a panel opens within 15 seconds", async () => {
  const session = {}, stored = { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: false, followUps: "off" };
  const view = () => {
    const h = panel({ stored });
    h.chrome.storage.session = { get: async key => key in session ? { [key]: structuredClone(session[key]) } : {}, remove: async key => { delete session[key]; } };
    h.chrome.runtime.getURL = path => "chrome-extension://kw/" + path;
    return h;
  };
  const first = view();
  await first.run("init()");
  session.pending = { mode: "auto", tabId: 101, t: Date.now() }; // what background.js trigger() stores, then sends
  first.events.message({ cmd: "summarize", mode: "auto", tabId: 101 }, { url: "chrome-extension://kw/src/background/background.js" });
  await tick();
  assert.equal(first.calls.length, 1);
  first.calls[0].resolve(response("the summary"));
  const reopened = view();
  await reopened.run("init()");
  await tick();
  const ran = reopened.calls.length;
  reopened.run("aborter?.abort()");
  assert.deepEqual(["pending" in session, ran], [false, 0]);
});

test("server discovery preserves explicit default ports and IPv6", () => {
  const h = panel();
  for (const [input, expected] of [
    ["localhost:80", ["http://localhost"]],
    ["https://localhost:443/", ["https://localhost"]],
    ["http://[::1]:80", ["http://[::1]"]],
    ["https://[::1]:443", ["https://[::1]"]],
    ["localhost:8000, localhost:8000", ["http://localhost:8000"]],
    ["localhost", [8000, 30000, 1234, 11434, 8080, 5000].map(p => `http://localhost:${p}`)],
  ]) assert.deepEqual([...h.run(`scanTargets(${JSON.stringify(input)})`)], expected, input);
});

for (const selection of [false, true]) test(`long ${selection ? "selections" : "articles"} honor the configured character limit`, () => {
  const h = panel();
  const text = "x".repeat(750000);
  h.ctx.getSelection = () => selection ? text : "";
  h.ctx.document.body.innerText = text;
  h.ctx.document.querySelector = () => null;
  h.ctx.document.querySelectorAll = () => [];
  const result = h.run(`injPage(${selection}, 600000)`);
  assert.equal(result.text.length, 600000);
  assert.equal(result.totalChars, text.length);
});

test("summary requests and the panel report omitted source text", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.maxChars = 5000");
  h.chrome.scripting.executeScript = async () => [{ result: { ...article, text: "x".repeat(5000), totalChars: 9000 } }];
  const summary = h.run('summarize("auto")');
  await tick();
  assert.match(h.calls[0].body.messages[1].content, /5,000 of 9,000/);
  h.calls[0].resolve(response("summary"));
  await summary;
  assert.equal(h.node("contentNotice").hidden, false);
  assert.match(h.node("contentNotice").textContent, /5,000 of 9,000/);
});

function pdf(h, pages, chars) {
  // Mock PDF.js at its public document API; extraction and budgeting stay real.
  const module = `export const GlobalWorkerOptions = {};
    export function getDocument() { return { promise: Promise.resolve({ numPages: ${pages},
      getPage: async p => ({ getTextContent: async () => ({ items: [{ str: 'PAGE ' + p + ' ' + 'x'.repeat(${chars}), hasEOL: true }] }) }),
      destroy: async () => {}
    }) }; }`;
  h.chrome.runtime.getURL = () => "data:text/javascript," + encodeURIComponent(module);
}

test("PDF extraction can read past 200 pages and 400000 characters", async () => {
  const h = panel();
  pdf(h, 220, 3000);
  h.run("cfg.maxChars = 1000000; cfg.pdfMaxPages = 0");
  const result = await h.run("pdfParse(new Uint8Array())");
  assert.match(result.text ?? result, /PAGE 220 /);
  assert.ok(result.text.length > 600000);
});

test("PDF extraction honors a page limit and reports unread pages", async () => {
  const h = panel();
  pdf(h, 4, 3000);
  h.run("cfg.maxChars = 1000000; cfg.pdfMaxPages = 1");
  h.ctx.parsed = await h.run("pdfParse(new Uint8Array())");
  assert.doesNotMatch(h.ctx.parsed.text ?? h.ctx.parsed, /PAGE 2 /);
  assert.match(h.run("contentNote(parsed, cfg.maxChars)"), /1 of 4 PDF pages/);
});

test("PDF extraction stops at the character budget and reports both limits", async () => {
  const h = panel();
  pdf(h, 4, 6000);
  h.run("cfg.maxChars = 10000; cfg.pdfMaxPages = 0");
  h.ctx.parsed = await h.run("pdfParse(new Uint8Array())");
  assert.equal((h.ctx.parsed.text ?? h.ctx.parsed).length, 10000);
  assert.match(h.run("contentNote(parsed, cfg.maxChars)"), /2 of 4 PDF pages/);
});

test("attachment chips report the shared character budget", async () => {
  const h = panel();
  await h.run("init()");
  h.run('cfg.maxChars = 5000; attachments = [{name:"one.txt",text:"x".repeat(4000)},{name:"two.txt",text:"y".repeat(4000)}]; renderAttachments()');
  const secondChip = h.node("attachList").children[1];
  assert.match(secondChip.children[0].textContent, /1,000 of 4,000/);
});

for (const reasoning of ['reasoning', 'reasoning_content']) test('chat contract handles ' + reasoning + ', answer and usage-only chunks', async () => {
  const h = panel(); await h.run('init()');
  const pending = h.run('streamChat([{role:"user",content:"Question"}], 20, $("sumBody"), new AbortController().signal)');
  await tick();
  assert.equal(h.calls[0].body.stream_options?.include_usage, true);
  h.calls[0].resolve(new Response('data: ' + JSON.stringify({ choices: [{ delta: { [reasoning]: 'Thinking' } }] }) + '\n\ndata: {"choices":[{"delta":{"content":"Answer"},"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":123,"completion_tokens":20,"total_tokens":143}}\n\ndata: [DONE]\n\n'));
  assert.equal(await pending, 'Answer');
  assert.match(h.node('tokenStats').textContent, /123 input.*20 output/);
});

for (const field of ["reasoning", "reasoning_content"]) test(`Thinking shows a growing token estimate for ${field}`, async () => {
  const h = panel(); await h.run("init()");
  let transport;
  const pending = h.run('streamChat([], 20, $("sumBody"), new AbortController().signal)');
  h.calls[0].resolve(new Response(new ReadableStream({ start(controller) { transport = controller; } })));
  for (const [chars, label] of [[400, "0.1k"], [400, "0.2k"], [18000, "4.7k"]]) {
    transport.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { [field]: "x".repeat(chars) } }] }) + '\n\n'));
    await tick();
    assert.equal(h.node("phase").textContent, `Thinking (~${label} tokens)…`);
  }
  transport.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Answer"}}]}\n\n')); await tick();
  assert.equal(h.node("phase").textContent, "Writing…");
  transport.close(); assert.equal(await pending, "Answer");
});

for (const usage of [{ completion_tokens: 4700 }, { completion_tokens: 4800, reasoning_tokens: 4700 }, { completion_tokens: 4800, completion_tokens_details: { reasoning_tokens: 4700 } }]) test(`Thinking prefers live server counts: ${JSON.stringify(usage)}`, async () => {
  const h = panel(); await h.run("init()");
  let transport;
  const pending = h.run('streamChat([], 20, $("sumBody"), new AbortController().signal)');
  assert.equal(h.calls[0].body.stream_options.continuous_usage_stats, true);
  h.calls[0].resolve(new Response(new ReadableStream({ start(controller) { transport = controller; } })));
  transport.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta: { reasoning_content: "A short streamed fragment" } }], usage }) + '\n\n'));
  await tick(); assert.equal(h.node("phase").textContent, "Thinking (4.7k tokens)…");
  transport.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Answer"}}]}\n\n'));
  transport.close(); assert.equal(await pending, "Answer");
});

test("unsupported continuous usage falls back and is remembered for the selected server/model", async () => {
  const h = panel(); await h.run("init()");
  const pending = h.run('streamChat([], 20, $("sumBody"), new AbortController().signal)');
  h.calls[0].resolve(new Response("Unknown field stream_options.continuous_usage_stats", { status: 422 }));
  await tick(); await tick();
  assert.deepEqual(h.calls[1].body.stream_options, { include_usage: true });
  h.calls[1].resolve(response("Answer")); await pending;
  const next = h.run('streamChat([], 20, $("sumBody"), new AbortController().signal)');
  assert.deepEqual(h.calls[2].body.stream_options, { include_usage: true });
  h.calls[2].resolve(response("Next")); await next;
});

for (const reasoning of [false, true]) test(`request timings separate preparation, first token and answer (${reasoning ? "reasoning" : "direct"})`, async () => {
  const h = panel(); await h.run("init()");
  h.run("Date.now = () => globalThis.testNow; globalThis.testNow = 1500");
  const pending = h.run('streamChat([{role:"user",content:"Private fixture"}], 20, $("sumBody"), new AbortController().signal, setPhase, undefined, 1000)');
  let transport;
  h.calls[0].resolve(new Response(new ReadableStream({ start(controller) { transport = controller; } })));
  const emit = delta => transport.enqueue(new TextEncoder().encode('data: ' + JSON.stringify({ choices: [{ delta }] }) + '\n\n'));
  h.run("testNow = 2500");
  emit({ role: "assistant" }); await tick();
  assert.equal(h.run("workspace.lastUsage"), undefined, "a role-only chunk is not a model token");
  h.run("testNow = 3500");
  if (reasoning) { emit({ reasoning_content: "Consider the evidence" }); await tick(); }
  h.run("testNow = 5500"); emit({ content: "Answer" }); await tick();
  h.run("testNow = 6500"); transport.enqueue(new TextEncoder().encode('data: [DONE]\n\n')); transport.close();
  assert.equal(await pending, "Answer");
  assert.deepEqual(JSON.parse(h.run("JSON.stringify(workspace.lastUsage.timing)")), {
    preparationMs: 500, firstTokenMs: reasoning ? 2000 : 4000, firstAnswerMs: 4000, totalMs: 5500,
  });
  assert.match(h.node("timingInfo").textContent, /Preparation 0\.5s/);
  assert.match(h.node("timingInfo").textContent, /first answer 4\.0s/);
  assert.doesNotMatch(h.node("timingInfo").textContent, /Private fixture|Consider the evidence|http/);
});

test('servers rejecting stream options retry once without dropping the request', async () => {
  const h = panel(); await h.run('init()');
  const pending = h.run('streamChat([{role:"user",content:"Keep this question"}], 20, $("sumBody"), new AbortController().signal)');
  await tick();
  h.calls[0].resolve(new Response('Unknown field stream_options', { status: 400 }));
  await tick(); await tick();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].body.stream_options, undefined);
  assert.deepEqual(h.calls[1].body.messages, h.calls[0].body.messages);
  h.calls[1].resolve(response('Answer')); assert.equal(await pending, 'Answer');
});

test('server discovery includes the default ports of all five inference engines', async () => {
  const h = panel();
  assert.deepEqual(Array.from(h.run('scanTargets("localhost")')), [8000, 30000, 1234, 11434, 8080, 5000].map(port => 'http://localhost:' + port));
});
