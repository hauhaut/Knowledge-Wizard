// Budget: text budget = min(maxChars, (window - answer - reasoning headroom - images - conversation - 2k) x chars per token),
// the ratio starting at 3.0 and following what the server counts. Expected numbers are worked out by hand in the comments.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel, article } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const sse = (...events) => new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n");
const answer = (text, usage) => sse({ choices: [{ delta: { content: text }, finish_reason: "stop" }] }, ...(usage ? [{ choices: [], usage }] : []));
// the characters of text in a request body, counted here and not by the code under test
const textChars = body => body.messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : m.content.filter(p => p.type === "text").reduce((k, p) => k + p.text.length, 0)), 0);
const count = (text, ch) => text.split(ch).length - 1;
const omega = n => "Ω".repeat(n); // appears nowhere in the prompts, so counting it counts the source text

test("the text budget follows the formula above", () => {
  const h = panel();
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  const fit = args => h.run(`fitChars(${JSON.stringify(args)})`);
  // no model chosen: the 131,072 floor, medium answer 5,000, Default reasoning headroom 32,000, 2,000 spare, 3.0 characters per token
  // (131,072 - 5,000 - 32,000 - 2,000) x 3.0 = 92,072 x 3.0 = 276,216
  assert.equal(h.run("fitChars()"), 276216);
  // 262,144 window, short answer 2,500, thinking off (headroom 0), one image (2,000), 12,000 characters of conversation, 4.2 characters per token
  // (262,144 - 2,500 - 0 - 2,000 - 2,000) x 4.2 - 12,000 = 255,644 x 4.2 - 12,000 = 1,073,704.8 - 12,000 -> 1,061,704
  assert.equal(fit({ window: 262144, answer: 2500, headroom: 0, images: 1, history: 12000, cpt: 4.2 }), 1061704);
  // a window the reserve does not fit in still leaves the smallest budget the settings allow
  assert.equal(fit({ window: 4096 }), 2000);
});

test("the system message comes off the source budget: 3,500 characters of the user's own instructions leave 3,501 fewer for the source", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072");
  h.run('workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: "https://example.test", status: "loaded", kind: "article", text: "Ω".repeat(900000) }]; conversationTurns = []');
  const before = h.run('questionChars("", [])');
  h.run(`cfg.custom = "${"c".repeat(3500)}"`);
  assert.equal(h.run('questionChars("", [])'), before - 3501, "the instructions and the line break before them");
});

test("the answer budget follows the Length setting", () => {
  const h = panel();
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  assert.deepEqual(["short", "medium", "detailed"].map(length => h.run(`cfg.length = "${length}"; answerTokens()`)), [2500, 5000, 10000]);
  // a length the table does not name, as a workspace file can give a turn's prefs, is medium ("constructor" read from the table
  // would be the Object function, and the request would carry none of the sources)
  assert.deepEqual(["constructor", "__proto__", "toString", "huge"].map(length => h.run(`answerTokens(${JSON.stringify(length)})`)), [5000, 5000, 5000, 5000]);
});

test("a source larger than the window is cut to what fits, not to the character limit", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  h.chrome.scripting.executeScript = async () => [{ result: { ...article, text: omega(1000000), totalChars: 1000000 } }];
  const summary = h.run('summarize("auto")');
  while (!h.calls.length) await tick();
  // the page was never asked for a window, so the 131,072 floor applies: 276,216 characters, less the system message the request
  // carries beside the source (its length read from the request)
  const fits = 276216 - h.calls[0].body.messages[0].content.length;
  assert.equal(count(h.calls[0].body.messages[1].content, "Ω"), fits);
  assert.equal(h.node("contentNotice").textContent, `Source truncated: using ${fits.toLocaleString("en")} of 1,000,000 extracted characters`);
  h.calls[0].resolve(answer("ok"));
  await summary;
});

// A cut counts UTF-16 code units, and an emoji is two of them. A letter and 1,500 emoji cut at 2,000 would end with the first half of
// the 1,000th emoji, which is no character (RFC 8259 section 8.2: what a receiver does with it is unpredictable). The request
// carries U+FFFD in its place, so the count of what was sent stays 2,000.
test("a source cut inside a character is sent without the half of it", async () => {
  const h = panel();
  await h.run("init()");
  await h.run("saveCfg({ maxChars: 2000 })");
  h.chrome.scripting.executeScript = async () => [{ result: { ...article, text: "a" + "😀".repeat(1500), totalChars: 3001 } }];
  const summary = h.run('summarize("auto")');
  while (!h.calls.length) await tick();
  const sent = h.calls[0].body.messages[1].content;
  h.calls[0].resolve(answer("ok"));
  await summary;
  assert.ok(sent.includes("\na" + "😀".repeat(999) + "\ufffd\n[Source truncated: using 2,000 of 3,001 extracted characters]"), JSON.stringify(sent.slice(sent.indexOf("[Source truncated") - 12).slice(0, 80)));
  assert.equal(sent.isWellFormed(), true);
});

test("characters per token follows the server's prompt count for the model, and starts at 3.0", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  assert.equal(h.run("charsPerToken()"), 3.0);
  h.chrome.scripting.executeScript = async () => [{ result: { ...article, text: omega(40000) } }];
  const summary = h.run('summarize("auto")');
  while (!h.calls.length) await tick();
  const chars = textChars(h.calls[0].body);
  h.calls[0].resolve(answer("ok", { prompt_tokens: 10000, completion_tokens: 2 }));
  await summary;
  // 10,000 prompt tokens for `chars` characters, to one decimal
  assert.equal(h.run("charsPerToken()"), Math.round(10 * chars / 10000) / 10);
  // 40,000 of source, the system message (about 4,700 characters with the drawing formats) and the summary's own instruction
  assert.ok(chars > 44000 && chars < 46000, "the request is the source, the system message and a short prompt: " + chars);
  assert.equal(h.run("cfg.profiles[targetKey(cfg.selection)].charsPerToken"), h.run("charsPerToken()"), "kept in the model's profile");
});

test("the next budget uses the calibrated ratio", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  await h.run("saveProfile(cfg.selection, { charsPerToken: 4.1 })");
  // (131,072 - 5,000 - 32,000 - 2,000) x 4.1 = 92,072 x 4.1 = 377,495.2
  assert.equal(h.run("fitChars()"), 377495);
});

async function calibrated(content, prompt_tokens) {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  h.ctx.content = content;
  const pending = h.run('streamChat([{ role: "user", content }], 100, $("sumBody"), new AbortController().signal)');
  await tick();
  h.calls[0].resolve(answer("ok", { prompt_tokens, completion_tokens: 2 }));
  await pending;
  return h.run("charsPerToken()");
}

test("a prompt under 2,000 tokens does not calibrate the ratio", async () => assert.equal(await calibrated("short question", 1999), 3.0));

test("a prompt with an image does not calibrate the ratio: image tokens are not characters", async () =>
  assert.equal(await calibrated([{ type: "text", text: omega(40000) }, { type: "image_url", image_url: { url: "data:image/png;base64,AA" } }], 20000), 3.0));

test("a ratio no tokenizer reaches is capped", async () => assert.equal(await calibrated(omega(40000), 2500), 8)); // 16 characters per token

test("follow-up answers get the Length budget, not a fixed 5,000", async () => {
  for (const [length, tokens] of [["short", 2500], ["medium", 5000], ["detailed", 10000]]) {
    const h = panel();
    await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
    h.run(`cfg.length = "${length}"; chatMessages = [{ role: "assistant", content: "summary" }]`);
    h.node("chatInput").value = "and then?";
    const asked = h.run("sendFollowUp()");
    while (!h.calls.length) await tick();
    // no reasoning levels are known for this server, so 32,000 tokens of headroom come on top
    assert.equal(h.calls[0].body.max_tokens, tokens + 32000, length);
    h.calls[0].resolve(answer("ok"));
    await asked;
  }
});

test("a follow-up carries as much source text as the window leaves room for, after the conversation", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  h.run(`workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: "https://example.test", status: "loaded", kind: "article", text: "Ω".repeat(900000) }];
    conversationTurns = [{ question: "q".repeat(400), answer: "a".repeat(1600) }]`);
  h.node("chatInput").value = "w".repeat(100);
  const asked = h.run("sendFollowUp()");
  while (!h.calls.length) await tick();
  // 92,072 tokens x 3.0 = 276,216 characters, less what is held beside the sources: the system message, 400 + 1,600 of conversation and
  // the 100-character question
  assert.equal(count(h.calls[0].body.messages[1].content, "Ω"), 276216 - h.calls[0].body.messages[0].content.length - 2100);
  h.calls[0].resolve(answer("ok"));
  await asked;
});

// README, Settings → Advanced: a request carries (window − answer tokens − reasoning headroom − 2,000 spare) × characters per token, less
// the system message and the conversation. The answer tokens and the headroom are the ones the request asks for, a prompt's own
// Length and thinking included (Study guide asks Detailed), and so are Regenerate's for that question.
test("a question with a prompt's own Length or thinking carries what fits beside the answer and the reasoning it asks for", async () => {
  // Length Short (2,500); a model that thinks on request, set to Off (no headroom); On reserves the 32,000 of a level nobody measured
  for (const [prefs, tokens, headroom] of [[null, 2500, 0], [{ length: "detailed" }, 10000, 0], [{ thinking: "on" }, 2500, 32000]]) {
    const h = panel();
    await h.run("init()");
    await h.run("ensureLevels(cfg.selection)");
    await h.run("saveProfile(cfg.selection, { probe: { levels: ['on'], off: true, def: null }, level: 'off' })");
    h.run(`cfg.contextFallback = 131072; cfg.length = "short"; workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: "https://example.test", status: "loaded", kind: "article", text: "Ω".repeat(900000) }]`);
    h.node("chatInput").value = "Study guide";
    for (const ask of [`sendFollowUp(${JSON.stringify(prefs)})`, "regenerateLast()"]) {
      const asked = h.run(ask), n = h.calls.length;
      while (h.calls.length === n) await tick();
      h.calls.at(-1).resolve(answer("ok"));
      await asked;
    }
    // (131,072 − answer − headroom − 2,000) × 3.0, less the system message and the 11 characters of the question
    for (const { body } of h.calls) assert.deepEqual([body.max_tokens, count(body.messages[1].content, "Ω")], [tokens + headroom, (131072 - tokens - headroom - 2000) * 3 - body.messages[0].content.length - 11], JSON.stringify(prefs));
  }
});

// A Studio request (extract-table.js askStructured) asks for its own answer tokens and thinks as little as the model allows: Off where
// thinking can be turned off, else Low (reasoning.js HEADROOM: 0 and 8,000). The room it leaves is for those, not for the Length and
// the level the chat would use: Short (2,500) and a level of 32,000 here.
test("a Studio request carries what fits beside its own answer and the level it asks at", async () => {
  for (const [profile, headroom] of [[{ probe: { levels: ["on"], off: true, def: null }, level: "on" }, 0], [{ probe: { levels: [], off: false, def: null }, preset: "gptoss", level: "high" }, 8000]]) {
    const h = panel();
    await h.run("init()");
    await h.run("ensureLevels(cfg.selection)");
    await h.run(`saveProfile(cfg.selection, ${JSON.stringify(profile)})`);
    h.run(`cfg.contextFallback = 131072; cfg.length = "short"; workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: "https://example.test", status: "loaded", kind: "article", text: "Ω".repeat(900000) }]`);
    const asked = h.run('askStructured("Make cards.", { type: "object" }, new AbortController().signal, { maxTokens: 6000 })');
    while (!h.calls.length) await tick();
    const { body } = h.calls[0];
    h.calls[0].resolve(answer('{"cards":[]}'));
    await asked;
    // (131,072 − 6,000 − headroom − 2,000) × 3.0, less the system message and the instruction (the ask and the schema)
    assert.deepEqual([body.max_tokens, count(body.messages[1].content, "Ω")], [6000 + headroom, (131072 - 6000 - headroom - 2000) * 3 - body.messages[0].content.length - body.messages.at(-1).content.length], profile.level);
  }
});

test("when the window cuts a source, a follow-up starts with the summary's source text, so the server's prompt cache is reused", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  h.chrome.scripting.executeScript = async () => [{ result: { ...article, text: omega(1000000) } }];
  const summary = h.run('summarize("auto")');
  while (!h.calls.length) await tick();
  h.calls[0].resolve(answer("A short summary."));
  await summary;
  h.node("chatInput").value = "And the details?";
  const asked = h.run("sendFollowUp()");
  while (h.calls.length < 2) await tick();
  const [first, second] = h.calls.map(call => call.body.messages[1].content), source = text => text.slice(0, text.indexOf("\n[Source truncated"));
  assert.ok(count(second, "Ω") < count(first, "Ω"), "the conversation took some of the room");
  assert.ok(source(first).startsWith(source(second)), "the shorter cut is the start of the longer one");
  h.calls[1].resolve(answer("ok"));
  await asked;
});

test("Context & usage shows the ratio, where it comes from and the room it leaves", async () => {
  const h = panel();
  await h.run("init()");
  h.run("cfg.contextFallback = 131072"); // the numbers below are worked out for a 131,072 window; the default assumption is 262,144
  h.run("renderUsage()");
  // 92,072 tokens x the ratio, less the system message every request carries
  const system = h.run("workspaceSystem().length");
  assert.match(h.node("contextEstimate").textContent, /characters ÷ 3\.0, assumed until a request is measured/);
  assert.ok(h.node("contextEstimate").textContent.includes(`131,072 tokens, which leaves room for about ${(276216 - system).toLocaleString("en")} characters of source text`), h.node("contextEstimate").textContent);
  await h.run("saveProfile(cfg.selection, { charsPerToken: 4.1 })");
  h.run("renderUsage()");
  assert.match(h.node("contextEstimate").textContent, /characters ÷ 4\.1, measured on this model/);
  assert.ok(h.node("contextEstimate").textContent.includes(`about ${Math.floor(92072 * 4.1 - system).toLocaleString("en")} characters of source text`), h.node("contextEstimate").textContent);
});
