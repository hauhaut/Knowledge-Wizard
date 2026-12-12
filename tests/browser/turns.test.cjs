// Answer footer and turn controls: where each answer came from, Continue for a cut-off answer, and regenerate, edit and delete.
// The expected request bodies are written out by hand: sources first, then each earlier turn as a question and its
// answer, then the new question; Continue adds the answer so far without its last word and the instruction to carry on.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const CONTINUE = "Your previous answer was cut off at the length limit. Continue it exactly where it stopped. Do not repeat anything already written and do not add a preface.";
const SOURCE = "[S1] Doc\nType: article\nURL: https://example.test/doc\nWater rises.";

// The fake model answers with `replies` in order: { content, fin, usage, status, stall }; every request body is kept in testSent
async function serve(page, replies) {
  await page.evaluate(replies => {
    const harness = window.fetch;
    window.testReplies = replies; window.testSent = [];
    window.fetch = async (url, options = {}) => {
      if (!String(url).endsWith("/v1/chat/completions")) return harness(url, options);
      options.signal?.throwIfAborted();
      testSent.push(JSON.parse(options.body));
      const reply = testReplies.shift() || {};
      if (reply.status) return new Response(reply.body || "{}", { status: reply.status });
      if (reply.stall) { // some text, then silence until the request is dropped
        let body;
        const stream = new ReadableStream({ start(controller) { body = controller; controller.enqueue(new TextEncoder().encode("data: " + JSON.stringify({ choices: [{ delta: { content: reply.content } }] }) + "\n\n")); } });
        options.signal.addEventListener("abort", () => body.error(options.signal.reason));
        return new Response(stream);
      }
      const events = [{ choices: [{ delta: { content: reply.content ?? "Answer." }, finish_reason: reply.fin || "stop" }] }, ...(reply.usage ? [{ choices: [], usage: reply.usage }] : [])];
      return new Response(events.map(e => "data: " + JSON.stringify(e) + "\n\n").join("") + "data: [DONE]\n\n");
    };
  }, replies);
}
const ask = (page, question) => page.evaluate(q => { document.getElementById("chatInput").value = q; return sendFollowUp(); }, question);
const sent = page => page.evaluate(() => testSent);
const roles = body => body.messages.map(m => m.role);
async function withSource(t, replies, options) {
  const page = await openPanel(t, options);
  await serve(page, replies);
  await page.evaluate(source => { workspace.sources = [source]; renderWorkspace(); selectReader("summary"); },
    { id: "a", ref: "S1", title: "Doc", url: "https://example.test/doc", status: "loaded", kind: "article", text: "Water rises." });
  return page;
}
const footer = (page, n = 0) => page.locator(".chat-a").nth(n); // an answer with its info lines and its button bar

test("every answer says where it came from and what it used", async t => {
  const page = await withSource(t, [{ content: "Because the Moon pulls.", usage: { prompt_tokens: 1234, completion_tokens: 56 } }]);
  await ask(page, "Why?");
  assert.match(await footer(page).locator(".answer-meta").textContent(), /^test-model · model\.test · cloud · 1,234 input · 56 output tokens$/);
  assert.equal(await footer(page).locator(".answer-cut").count(), 0);
  assert.equal(await footer(page).getByRole("button", { name: "Continue" }).count(), 0);
});

test("an answer cut off at the limit says so and Continue carries on from the answer so far, joining the text", async t => {
  const page = await withSource(t, [{ content: "Because water is", fin: "length" }, { content: "is pulled up by the Moon." }]);
  await ask(page, "Why?");
  assert.equal(await footer(page).locator(".answer-cut").textContent(), "Stopped at the answer limit.Continue"); // the notice and its button
  await footer(page).getByRole("button", { name: "Continue" }).click();
  await page.waitForFunction(() => testSent.length === 2 && !document.querySelector(".answer-cut"));
  const [first, second] = await sent(page);
  assert.deepEqual(second.messages, [first.messages[0], { role: "user", content: SOURCE }, { role: "user", content: "Why?" },
    { role: "assistant", content: "Because water " }, { role: "user", content: CONTINUE }], "the answer without its last, possibly cut-off, word");
  assert.equal(second.max_tokens, 5000 + 32000, "the same answer budget again");
  assert.equal(await page.locator(".chat-a > p").first().textContent(), "Because water is pulled up by the Moon.");
  assert.deepEqual(await page.evaluate(() => [conversationTurns[0].answer, copyLog]), ["Because water is pulled up by the Moon.", ["**Q: Why?**", "Because water is pulled up by the Moon."]]);
  assert.equal(await footer(page).getByRole("button", { name: "Continue" }).count(), 0, "complete now");
  assert.equal(await page.locator(".chat-a .answer-tools").count(), 1, "one bar of buttons per answer");
});

test("Continue is repeatable: an answer cut off again offers it again, and the text keeps joining", async t => {
  const page = await withSource(t, [{ content: "One two", fin: "length" }, { content: "two three", fin: "length" }, { content: "three four." }]);
  await ask(page, "Count");
  for (let n = 2; n <= 3; n++) {
    await footer(page).getByRole("button", { name: "Continue" }).click();
    await page.waitForFunction(n => testSent.length === n, n);
    await page.waitForFunction(() => !document.querySelector(".chat-a .turn-action:disabled"));
  }
  const bodies = await sent(page);
  assert.equal(bodies[1].messages.at(-2).content, "One ", "the first Continue shows the answer without its last word");
  assert.equal(bodies[2].messages.at(-2).content, "One two ", "the second shows the joined text, again without its last word");
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "One two three four.");
  assert.equal(await footer(page).getByRole("button", { name: "Continue" }).count(), 0);
});

test("a stalled stream's partial answer is continued the same way", async t => {
  const page = await withSource(t, [{ content: "Half of it", stall: true }, { content: "it, finished." }]);
  await page.evaluate(() => saveProfile(cfg.selection, { stallSeconds: 0.2 }));
  await ask(page, "Why?");
  assert.match(await footer(page).locator(".answer-cut").textContent(), /^Stopped: the model stopped sending data/);
  await footer(page).getByRole("button", { name: "Continue" }).click();
  await page.waitForFunction(() => testSent.length === 2 && !document.querySelector(".answer-cut"));
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Half of it, finished.");
});

test("Continue on a summary resends its request with the summary so far", async t => {
  const page = await openPanel(t);
  await serve(page, [{ content: "A summary that ends mid-sen", fin: "length" }, { content: "mid-sentence and is complete." }]);
  await page.evaluate(() => summarize("auto", 1));
  assert.equal(await page.locator("#sumBody .answer-cut").textContent(), "Stopped at the answer limit.Continue");
  await page.locator("#sumBody").getByRole("button", { name: "Continue" }).click();
  await page.waitForFunction(() => testSent.length === 2 && !document.querySelector("#sumBody .answer-cut"));
  const [first, second] = await sent(page);
  assert.deepEqual(second.messages, [...first.messages, { role: "assistant", content: "A summary that ends " }, { role: "user", content: CONTINUE }]);
  assert.equal(await page.locator("#sumBody > p").textContent(), "A summary that ends mid-sentence and is complete.");
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].summary, copyLog[0]]), ["A summary that ends mid-sentence and is complete.", "A summary that ends mid-sentence and is complete."]);
});

test("Continue on one source's summary in a workspace leaves the others alone", async t => {
  const page = await openPanel(t);
  await serve(page, [{ content: "First summ", fin: "length" }, { content: "Second summary." }, { content: "summary of the first." }]);
  await page.evaluate(async () => { await saveCfg({ concurrency: 1 }); await addTabSources(testTabs.slice(0, 2)); await runWorkspace(); });
  const cut = page.locator("#sumBody .source-summary", { hasText: "First summ" });
  await cut.getByRole("button", { name: "Continue" }).click();
  await page.waitForFunction(() => testSent.length === 3 && !document.querySelector(".answer-cut"));
  assert.deepEqual(await page.evaluate(() => workspace.sources.map(s => s.summary).sort()), ["First summary of the first.", "Second summary."].sort());
  assert.equal(await page.evaluate(() => testSent[2].messages.at(-2).content), "First ");
});

test("regenerate asks the last question again with the same context and replaces its answer", async t => {
  const page = await withSource(t, [{ content: "Because." }, { content: "First try." }, { content: "Second try.", usage: { prompt_tokens: 50, completion_tokens: 3 } }]);
  await ask(page, "Why?");
  await ask(page, "And?");
  await footer(page, 1).getByRole("button", { name: "Regenerate" }).click();
  await page.waitForFunction(() => testSent.length === 3 && document.querySelectorAll(".chat-a")[1].textContent.includes("Second try."));
  const bodies = await sent(page);
  assert.deepEqual(bodies[2], bodies[1], "the request the question had the first time");
  assert.deepEqual(await page.evaluate(() => conversationTurns.map(t => [t.question, t.answer])), [["Why?", "Because."], ["And?", "Second try."]]);
  assert.deepEqual(await page.evaluate(() => copyLog), ["**Q: Why?**", "Because.", "**Q: And?**", "Second try."]);
  assert.equal(await page.locator(".turn").count(), 2);
  assert.match(await footer(page, 1).locator(".answer-meta").textContent(), /50 input · 3 output tokens/);
});

test("regenerate and edit are offered on the last turn only, delete on every turn", async t => {
  const page = await withSource(t, []);
  await ask(page, "Why?");
  await ask(page, "And?");
  const buttons = n => buttonsOf(page, n);
  assert.deepEqual(await buttons(0), ["Copy answer", "Delete"]);
  assert.deepEqual(await buttons(1), ["Copy answer", "Regenerate", "Edit question", "Delete"]);
});

test("edit takes the last question back into the composer and leaves the conversation as it was before it", async t => {
  const page = await withSource(t, [{ content: "Because." }, { content: "Plain." }, { content: "Better." }]);
  await ask(page, "Why?");
  await ask(page, "And?");
  await footer(page, 1).getByRole("button", { name: "Edit question" }).click();
  assert.equal(await page.locator("#chatInput").inputValue(), "And?");
  assert.equal(await page.evaluate(() => document.activeElement.id), "chatInput");
  assert.equal(await page.locator(".turn").count(), 1);
  assert.deepEqual(await page.evaluate(() => [conversationTurns.length, copyLog]), [1, ["**Q: Why?**", "Because."]]);
  assert.deepEqual(await buttonsOf(page, 0), ["Copy answer", "Regenerate", "Edit question", "Delete"], "the new last turn gains its controls");
  await page.locator("#chatInput").fill("And what else?");
  await page.evaluate(() => sendFollowUp());
  const last = (await sent(page)).at(-1);
  assert.deepEqual(last.messages.slice(1), [{ role: "user", content: SOURCE }, { role: "user", content: "Why?" }, { role: "assistant", content: "Because." }, { role: "user", content: "And what else?" }]);
});
const buttonsOf = (page, n) => footer(page, n).locator(".answer-cut button, .answer-actions button").allTextContents(); // this conversation's controls; the renderer's bar is others' as well

// README: Length sets the answer limit, and a prompt's own settings go with the prompted question. A chip's template replaced by Edit
// question is no longer in the composer, so the question Enter sends then is a plain one, with the composer's Length (Medium)
test("Edit question replaces a chip's prompt in the composer, and the question goes out without the prompt's settings", async t => {
  const page = await withSource(t, [{ content: "Because." }, { content: "Again." }]);
  await ask(page, "What does the page say?");
  await page.locator("#promptChips button", { hasText: "Key takeaways" }).click(); // a prompt with the Short length
  await page.waitForFunction(() => cmdPrefs?.length === "short");
  await footer(page).getByRole("button", { name: "Edit question" }).click();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => testSent.length === 2 && !aborter);
  const [first, second] = await sent(page);
  assert.deepEqual([second.max_tokens, second.messages.at(-1).content], [first.max_tokens, "What does the page say?"]);
  assert.deepEqual(await page.evaluate(() => [conversationTurns.length, conversationTurns[0].prefs ?? null, document.querySelector(".chat-q").textContent]), [1, null, "What does the page say?"]);
});

test("delete takes any turn out of the context, the copy log and the screen, after a second click", async t => {
  const page = await withSource(t, [{ content: "A1" }, { content: "A2" }, { content: "A3" }]);
  for (const q of ["Q1", "Q2"]) await ask(page, q);
  await footer(page, 0).getByRole("button", { name: "Delete" }).click();
  assert.equal(await page.locator(".turn").count(), 2, "the first click only asks");
  assert.equal(await footer(page, 0).getByRole("button", { name: "Confirm delete" }).count(), 1);
  await footer(page, 0).getByRole("button", { name: "Confirm delete" }).click();
  assert.equal(await page.locator(".turn").count(), 1);
  assert.deepEqual(await page.evaluate(() => [conversationTurns.map(t => t.question), copyLog]), [["Q2"], ["**Q: Q2**", "A2"]]);
  await ask(page, "Q3");
  assert.deepEqual((await sent(page)).at(-1).messages.slice(1), [{ role: "user", content: SOURCE }, { role: "user", content: "Q2" }, { role: "assistant", content: "A2" }, { role: "user", content: "Q3" }]);
  assert.equal(await page.evaluate(() => workspace.sources.length), 1, "the sources stay");
});

// The "Pin to notes" button joins the bar the renderer adds to every answer (export.js), from a render hook of its own; the footer builds beside
// that bar and leaves it alone, whichever hook runs first and through every later rebuild of the footer
for (const order of ["after", "before"]) test(`a button another feature adds to the answer's bar stays (its hook runs ${order} the footer's)`, async t => {
  const page = await withSource(t, [{ content: "A1" }, { content: "A2" }]);
  await page.evaluate(order => {
    const pin = (el, { final }) => { if (final && el.closest("#out")) el.querySelector(":scope > .answer-tools")?.append(Object.assign(document.createElement("button"), { className: "pin-test", textContent: "Fake pin" })); };
    // renderedHooks run in registration order: the export hook makes the bar, and this footer's is the last one registered
    if (order === "after") onRendered(pin); else renderedHooks.splice(renderedHooks.length - 1, 0, pin);
  }, order);
  await ask(page, "Q1");
  await ask(page, "Q2");
  assert.deepEqual(await page.locator(".chat-a").evaluateAll(answers => answers.map(a => [a.querySelectorAll(".answer-tools").length, a.querySelectorAll(".pin-test").length])), [[1, 1], [1, 1]], "one bar and one pin per answer, after the second answer rebuilt the first footer");
  await footer(page, 1).getByRole("button", { name: "Delete" }).click();
  await footer(page, 1).getByRole("button", { name: "Confirm delete" }).click();
  assert.deepEqual(await page.locator(".chat-a").evaluateAll(answers => answers.map(a => [a.querySelectorAll(".answer-tools").length, a.querySelectorAll(".pin-test").length])), [[1, 1]]);
  const bar = await page.locator(".chat-a").first().locator(".answer-tools button").allTextContents();
  assert.ok(bar.includes("Copy as rich text") && bar.includes("Fake pin"), "the renderer's bar keeps what was added to it: " + bar); // other features may add theirs too
  assert.deepEqual(await buttonsOf(page, 0), ["Copy answer", "Regenerate", "Edit question", "Delete"]);
});

test("keyboard focus stays in the conversation when the button that had it is replaced", async t => {
  const page = await withSource(t, [{ content: "A1" }, { content: "A2" }, { content: "A2 again" }, { content: "Cut sho", fin: "length" }, { content: "rt." }]);
  await ask(page, "Q1");
  await ask(page, "Q2");
  const focused = () => page.evaluate(() => document.activeElement.id);
  await footer(page, 1).getByRole("button", { name: "Regenerate" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => testSent.length === 3 && !document.querySelector(".turn-action:disabled"));
  assert.equal(await focused(), "out", "regenerate: the new footer is a Tab away from the conversation");
  await footer(page, 0).getByRole("button", { name: "Delete" }).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".turn").count(), 1);
  assert.equal(await focused(), "out", "delete: the button went with its turn");
  await ask(page, "Q3");
  await footer(page, 1).getByRole("button", { name: "Continue" }).focus();
  await page.keyboard.press("Enter");
  await page.waitForFunction(() => testSent.length === 5 && !document.querySelector(".chat-a .answer-cut"));
  assert.equal(await focused(), "out", "continue");
});

test("an unconfirmed delete goes back to Delete by itself", async t => {
  const page = await withSource(t, []);
  await ask(page, "Q1");
  await footer(page).getByRole("button", { name: "Delete" }).click();
  await footer(page).getByRole("button", { name: "Confirm delete" }).waitFor();
  await page.waitForFunction(() => [...document.querySelectorAll(".answer-actions button")].some(b => b.textContent === "Delete"), null, { timeout: 8000 });
  assert.equal(await page.locator(".turn").count(), 1);
});

test("a regenerate that fails brings the old answer back and keeps it in the context", async t => {
  const page = await withSource(t, [{ content: "Old answer." }, { status: 500, body: '{"error":"boom"}' }]);
  await ask(page, "Why?");
  await footer(page).getByRole("button", { name: "Regenerate" }).click();
  await page.locator("#err").waitFor();
  assert.match(await page.locator("#err").textContent(), /500/);
  assert.equal(await page.locator(".chat-a > p").textContent(), "Old answer.");
  assert.equal(await page.evaluate(() => conversationTurns.length), 1);
  assert.equal(await footer(page).getByRole("button", { name: "Regenerate" }).count(), 1);
});

test("while a request runs the turn controls are off", async t => {
  const page = await withSource(t, [{ content: "A1", fin: "length" }]);
  await ask(page, "Q1");
  await page.evaluate(() => {
    const live = window.fetch;
    window.fetch = (url, options) => String(url).endsWith("/v1/chat/completions") ? new Promise(() => {}) : live(url, options);
    document.getElementById("chatInput").value = "Q2"; sendFollowUp();
  });
  await page.waitForFunction(() => document.getElementById("btnStop").hidden === false);
  assert.deepEqual(await page.locator(".turn-action").evaluateAll(buttons => buttons.map(b => b.disabled)), [true, true, true, true]);
});

test("the footers come back, with their controls, when a saved conversation is restored", async t => {
  const page = await withSource(t, [{ content: "Cut sho", fin: "length", usage: { prompt_tokens: 20, completion_tokens: 4 } }]);
  await ask(page, "Why?");
  await page.reload();
  await page.waitForFunction(() => conversationTurns.length === 1 && document.querySelector(".answer-info"));
  assert.equal(await footer(page).locator(".answer-cut").textContent(), "Stopped at the answer limit.Continue");
  assert.match(await footer(page).locator(".answer-meta").textContent(), /20 input · 4 output tokens/);
  assert.deepEqual(await buttonsOf(page, 0), ["Continue", "Copy answer", "Regenerate", "Edit question", "Delete"]);
});

test("an exported workspace brings its footers back when imported, and a malformed usage record is refused", async t => {
  const page = await withSource(t, [{ content: "Cut sho", fin: "length", usage: { prompt_tokens: 20, completion_tokens: 4 } }]);
  await ask(page, "Why?");
  const file = await page.evaluate(async () => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) }));
  await page.evaluate(text => importWorkspace(text), file);
  assert.equal(await footer(page).locator(".answer-cut").textContent(), "Stopped at the answer limit.Continue");
  assert.match(await footer(page).locator(".answer-meta").textContent(), /20 input · 4 output tokens/);
  for (const [name, change] of [["a fallback that is not an object", usage => { usage.via.fallback = "nope"; }], ["a usage record that is not an object", (usage, turn) => { turn.usage = "20 tokens"; }], ["a cost that is not a number", usage => { usage.cost = "free"; }], ["a question that is not text", (usage, turn) => { turn.ask = { text: "x" }; }]]) {
    const bad = JSON.parse(file);
    change(bad.workspace.turns[0].usage, bad.workspace.turns[0]);
    assert.match(await page.evaluate(text => importWorkspace(text).then(() => "imported", e => e.message), JSON.stringify(bad)), /^Invalid (token usage|conversation)/, name);
  }
});

test("the footer stays out of copies, exports and the Markdown log", async t => {
  const page = await withSource(t, [{ content: "Because.", usage: { prompt_tokens: 1234, completion_tokens: 56 } }]);
  await ask(page, "Why?");
  const html = await page.evaluate(async () => [await exportClone(conversationRoot(), true), await exportClone(document.querySelector(".chat-a"), false)]);
  for (const text of html) { assert.doesNotMatch(text, /Regenerate|Delete|1,234/); assert.match(text, /Because\./); }
  assert.doesNotMatch(await page.evaluate(() => copyLog.join("\n")), /input|Regenerate/);
});

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1280, "light"], [1280, "dark"]]) test(`the answer footer fits ${width}px in the ${scheme} theme and passes accessibility checks`, async t => {
  const page = await withSource(t, [{ content: "Because the Moon pulls.", fin: "length", usage: { prompt_tokens: 123456, completion_tokens: 5000, cost: 0.0123 } }], { width, height: width === 380 ? 780 : 800 });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await ask(page, "Why does the water rise twice a day, and what does the Sun have to do with it?");
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  const box = await page.locator(".answer-info").boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/footer-${width}-${scheme}.png` });
});

// A conversation longer than the window leaves its oldest turns out of the request, and the answer says how many. A 262,144-token
// window holds (262,144 - 5,000 answer - 32,000 headroom - 2,000 spare) x 3.0 = 669,432 characters. The system message is about 4,700,
// the source 12 and the question 4 ("Why?"), so the turns may take about 664,700: 17 turns of 38,900 are 661,300, which leaves room for
// the words a Continue adds, and 18 are 700,200. Twenty turns leave 3 out.
async function longConversation(t, replies) {
  const page = await withSource(t, replies);
  await page.evaluate(async () => {
    await saveCfg({ contextTokens: 262144 });
    conversationTurns = Array.from({ length: 20 }, (_, i) => ({ question: `Q${i} `.padEnd(100, "q"), answer: `A${i} `.padEnd(38800, "a") }));
  });
  return page;
}
const notes = (page, n = 0) => footer(page, n).locator(".answer-info .answer-meta").allTextContents();

test("the answer says how many earlier turns were left out of its question, and says so again after a reload", async t => {
  const page = await longConversation(t, [{ content: "Because." }]);
  await ask(page, "Why?");
  const [body] = await sent(page);
  assert.deepEqual(body.messages.slice(2, -1).filter(m => m.role === "user").map(m => m.content.split(" ")[0]), Array.from({ length: 17 }, (_, i) => "Q" + (3 + i)));
  assert.deepEqual(await notes(page), ["test-model · model.test · cloud", "3 earlier turns left out of this question"]);
  await page.reload();
  await page.waitForFunction(() => conversationTurns.length === 21 && document.querySelectorAll(".chat-a").length === 21);
  assert.ok((await notes(page, 20)).includes("3 earlier turns left out of this question"));
});

test("Regenerate and Continue leave out the same turns, and the note follows the request that made the answer", async t => {
  const page = await longConversation(t, [{ content: "Because it is", fin: "length" }, { content: "so." }, { content: "Because it is so." }]);
  await ask(page, "Why?");
  await footer(page).getByRole("button", { name: "Continue" }).click();
  await page.waitForFunction(() => testSent.length === 2 && !document.querySelector(".answer-cut"));
  await footer(page).getByRole("button", { name: "Regenerate" }).click();
  await page.waitForFunction(() => testSent.length === 3 && !document.querySelector(".turn-action:disabled"));
  // the earlier turns in each request: its assistant messages, less the answer so far that a Continue carries
  const earlier = body => body.messages.filter(m => m.role === "assistant").length - (body.messages.at(-1).content === CONTINUE ? 1 : 0);
  assert.deepEqual((await sent(page)).map(earlier), [17, 17, 17]);
  assert.deepEqual(await notes(page), ["test-model · model.test · cloud", "3 earlier turns left out of this question"]);
  // a smaller conversation sends everything, and its answer carries no note
  await page.evaluate(() => { conversationTurns = conversationTurns.slice(-5); });
  await ask(page, "And?");
  assert.equal(earlier((await sent(page)).at(-1)), 5);
  assert.deepEqual(await notes(page, 1), ["test-model · model.test · cloud"]);
});

// Suggested follow-ups (turns.js suggestFollowUps). The harness turns them off; these tests choose "always", or the default ("local"),
// which asks for none from model.test, a hosted address.
const SUGGESTED = { content: JSON.stringify({ questions: ["How fast does it rise?", "  Why?  ", "What makes the tide fall again?", "Who measured it?", "Is it dangerous?"]}) };
test("after an answer three suggested questions follow, asked in the answer's own context, and a click asks one", async t => {
  const page = await withSource(t, [{ content: "Because the Moon pulls." }, SUGGESTED, { content: "About a metre an hour." }]);
  await page.evaluate(() => { cfg.followUps = "always"; });
  await ask(page, "Why?");
  await footer(page).locator(".follow-ups").waitFor();
  assert.deepEqual(await footer(page).locator(".follow-ups button").allTextContents(), ["How fast does it rise?", "What makes the tide fall again?", "Who measured it?"],
    "trimmed, at most three, and not a question already asked");
  const [answer, suggest] = await sent(page);
  assert.deepEqual(suggest.messages.slice(0, -1), [...answer.messages, { role: "assistant", content: "Because the Moon pulls." }], "the answer's context, then the ask");
  assert.match(suggest.messages.at(-1).content, /^Suggest three follow-up questions/);
  assert.deepEqual(suggest.response_format?.json_schema?.schema?.required ?? suggest.response_format?.type, ["questions"]);
  await footer(page).locator(".follow-ups button").first().click();
  await page.waitForFunction(() => conversationTurns.length === 2 && testSent.length === 4);
  assert.equal(await page.evaluate(() => conversationTurns[1].question), "How fast does it rise?");
  assert.equal(await page.evaluate(() => document.activeElement.id), "chatInput", "keyboard focus is not left on a removed chip");
  assert.equal(await footer(page, 0).locator(".follow-ups").count(), 0, "suggestions go with the answer they followed");
});

test("suggestions are asked only where the setting allows, never for an answer cut off, and a new question stops them", async t => {
  const page = await withSource(t, [{ content: "Because the Moon pulls." }, { content: "Because water is", fin: "length" }]);
  await page.evaluate(() => { cfg.followUps = DEFAULTS.followUps; });
  await ask(page, "Why?");
  await ask(page, "Why again?");
  assert.equal((await sent(page)).length, 2, "the default asks only models on this machine or network, and model.test is hosted");
  await page.evaluate(() => { cfg.followUps = "always"; testReplies.push({ content: "pulled up." }, { stall: true, content: "" }); });
  await footer(page, 1).getByRole("button", { name: "Continue" }).click();
  await page.waitForFunction(() => testSent.length === 4); // the carried-on answer, then the suggestions, which stall
  await page.evaluate(() => { window.stalled = followUpAborter.signal; });
  await ask(page, "And the Sun?");
  assert.equal(await page.evaluate(() => stalled.aborted), true, "the question stopped the suggestions");
  assert.equal(await page.locator(".follow-ups").count(), 0);
});

test("a regenerated answer drops the questions suggested for the one it replaced, whatever happens to its own", async t => {
  const page = await withSource(t, [{ content: "Because the Moon pulls." }, SUGGESTED, { content: "Because of the wind." }, { status: 500 }]);
  await page.evaluate(() => { cfg.followUps = "always"; });
  await ask(page, "Why?");
  await footer(page).locator(".follow-ups").waitFor();
  await page.evaluate(() => regenerateLast());
  await page.waitForFunction(() => testSent.length === 4 && !followUpAborter);
  assert.equal(await page.evaluate(() => conversationTurns[0].answer), "Because of the wind.");
  assert.equal(await page.locator(".follow-ups").count(), 0, "the suggestions failed, so there are none");
});

test("the questions suggested under a summary go once a question is answered", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { cfg.followUps = "always"; testAnswers.push("# The summary\n\nWater rises twice a day.", JSON.stringify({ questions: ["Why does water rise?"] }), "Because the Moon pulls."); });
  await page.evaluate(() => summarize());
  await page.locator("#sumBody .follow-ups").waitFor();
  await page.evaluate(async () => { document.getElementById("chatInput").value = "Why?"; await sendFollowUp(); });
  assert.equal(await page.locator("#sumBody .follow-ups").count(), 0);
});
