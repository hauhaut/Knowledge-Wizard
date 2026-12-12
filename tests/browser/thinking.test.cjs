const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

// Replaces the fake model with one whose replies the test writes: send({ reasoning_content }), send({ content }), then finish()
async function scripted(page) {
  await page.evaluate(() => {
    const harness = window.fetch, bodies = window.testBodies = [];
    window.fetch = async (url, options = {}) => {
      if (!String(url).endsWith("/v1/chat/completions")) return harness(url, options);
      let body;
      const stream = new ReadableStream({ start(controller) { body = controller; } });
      options.signal.addEventListener("abort", () => body.error(options.signal.reason));
      bodies.push(body);
      return new Response(stream);
    };
    window.send = delta => bodies.at(-1).enqueue(new TextEncoder().encode("data: " + JSON.stringify({ choices: [{ delta }] }) + "\n\n"));
    window.finish = () => { bodies.at(-1).enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')); bodies.at(-1).close(); };
  });
}
const REASONING = "Weigh the two readings of the question first. The first reading wins because the source names its sample size.";

// As installed the reasoning does not fill the window: one line says the model is thinking, and the text is behind it for whoever
// opens it. The line takes the height of a line (under 50 px), whatever the reasoning's length.
test("reasoning streams into a block that starts folded: one line while the model thinks, the text behind it", async t => {
  const page = await openPanel(t);
  await scripted(page);
  assert.equal(await page.evaluate(() => cfg.showReasoning), false, "off as installed");
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  assert.equal(await page.locator(".thinking").count(), 0, "no block until the model thinks");
  await page.evaluate(r => send({ reasoning_content: Array.from({ length: 30 }, () => r).join("\n") }), REASONING);
  await page.waitForFunction(() => document.querySelector(".thinking-text")?.textContent.length > 3000); // painted with the next frame
  assert.equal(await page.locator(".thinking").evaluate(d => d.open), false, "folded while it thinks");
  assert.equal(await page.locator(".thinking summary").textContent(), "Thinking…");
  assert.ok((await page.locator(".thinking").boundingBox()).height < 50, "one line, whatever the reasoning's length");
  assert.equal(await page.locator(".thinking-text").isVisible(), false);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  // the reader opens it and reads on as it grows
  await page.locator(".thinking summary").click();
  assert.equal(await page.locator(".thinking-text").isVisible(), true);
  await page.evaluate(() => send({ reasoning_content: " More." }));
  await page.waitForFunction(() => document.querySelector(".thinking-text").textContent.endsWith("More."));
  assert.equal(await page.locator(".thinking").evaluate(d => d.open), true, "it stays as the reader left it while the model thinks");
  // the answer starts: the block folds and says how long the model thought
  await page.evaluate(() => send({ content: "The answer." }));
  await page.waitForFunction(() => !document.querySelector(".thinking").open);
  assert.match(await page.locator(".thinking summary").textContent(), /^Thought for \d+ s$/);
  await page.evaluate(() => { finish(); return done; });
  assert.equal(await page.locator("#sumBody > p").textContent(), "The answer.");
  assert.equal(await page.locator(".thinking").count(), 1, "the block stays, folded, beside the answer");
  assert.ok((await page.locator(".thinking-text").textContent()).endsWith(REASONING + " More."));
  await page.locator(".thinking summary").click();
  assert.equal(await page.locator(".thinking").evaluate(d => d.open), true, "the reader can unfold it");
});

test("a block nobody opened still says how long the model thought once the answer starts", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => send({ reasoning_content: r }), REASONING);
  await page.waitForFunction(r => document.querySelector(".thinking-text")?.textContent === r, REASONING);
  await page.evaluate(() => send({ content: "The answer." }));
  await page.waitForFunction(() => /^Thought for \d+ s$/.test(document.querySelector(".thinking summary").textContent));
  assert.equal(await page.locator(".thinking").evaluate(d => d.open), false);
  await page.evaluate(() => { finish(); return done; });
});

// A request that ends before the answer starts leaves a line that says how it ended, not that the model is still thinking; the
// reasoning so far stays behind it
test("Stop while the model thinks leaves a line that says it stopped while thinking", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => send({ reasoning_content: r }), REASONING);
  await page.waitForFunction(r => document.querySelector(".thinking-text")?.textContent === r, REASONING);
  await page.locator("#btnStop").click();
  await page.evaluate(() => done);
  assert.equal(await page.locator("#stats").textContent(), "Stopped");
  assert.equal(await page.locator(".thinking summary").textContent(), "Stopped while thinking");
  assert.equal(await page.locator(".thinking-text").textContent(), REASONING);
});

test("a request that fails while the model thinks leaves a line that says it failed, and the error says why", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => send({ reasoning_content: r }), REASONING);
  await page.waitForFunction(r => document.querySelector(".thinking-text")?.textContent === r, REASONING);
  // the server ends the stream with an error, as OpenRouter does when the provider behind it drops the request
  await page.evaluate(() => { testBodies.at(-1).enqueue(new TextEncoder().encode('data: {"error":{"code":502,"message":"Upstream connection closed"}}\n\n')); return done; });
  assert.equal(await page.locator(".thinking summary").textContent(), "Failed while thinking");
  assert.match(await page.locator("#err").textContent(), /Upstream connection closed/);
  assert.equal(await page.locator(".thinking-text").textContent(), REASONING);
});

// Regenerate and Continue put the answer back as it was when their request ends without one: its kept reasoning folded under its line
test("Regenerate stopped while the model thinks brings the answer back with its kept reasoning under Reasoning", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(() => { workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: testTabs[0].url, status: "loaded", kind: "article", text: "Some text." }]; cfg.keepReasoning = true; });
  await page.evaluate(() => { document.getElementById("chatInput").value = "Why?"; window.done = sendFollowUp(); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => { send({ reasoning_content: r }); send({ content: "Because." }); finish(); return done; }, REASONING);
  await page.evaluate(() => { window.done = regenerateLast(); });
  await page.waitForFunction(() => testBodies.length === 2);
  await page.evaluate(() => send({ reasoning_content: "A second look." }));
  await page.waitForFunction(() => document.querySelector("#thread .thinking-text")?.textContent === "A second look.");
  await page.locator("#btnStop").click();
  await page.evaluate(() => done);
  assert.equal(await page.locator("#thread .chat-a > p").textContent(), "Because.");
  assert.equal(await page.locator("#thread .thinking summary").textContent(), "Reasoning");
  assert.equal(await page.locator("#thread .thinking-text").textContent(), REASONING);
});

test("with Show the model's reasoning while it thinks on, the block is open while it thinks and folds when the answer starts", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.locator("#gear").click();
  await page.locator("#showReasoning").check();
  assert.equal(await page.evaluate(() => cfg.showReasoning), true);
  await page.locator("#btnBack").click();
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => send({ reasoning_content: r }), REASONING);
  await page.waitForFunction(r => document.querySelector(".thinking-text")?.textContent === r, REASONING);
  assert.equal(await page.locator(".thinking").evaluate(d => d.open), true, "open while it thinks");
  assert.equal(await page.locator(".thinking summary").textContent(), "Thinking…");
  assert.equal(await page.locator(".thinking-text").isVisible(), true);
  await page.evaluate(() => send({ content: "The answer." }));
  await page.waitForFunction(() => !document.querySelector(".thinking").open);
  assert.match(await page.locator(".thinking summary").textContent(), /^Thought for \d+ s$/);
  await page.evaluate(() => { finish(); return done; });
  await page.reload();
  await page.waitForFunction(() => workspace.sources.length === 1);
  await page.locator("#gear").click();
  assert.equal(await page.locator("#showReasoning").isChecked(), true, "the setting survives the reload");
});

test("the reader at the bottom follows the reasoning shown as it grows; one who scrolled up is left where they are", async t => {
  const page = await openPanel(t, { height: 600 });
  await scripted(page);
  await page.evaluate(() => saveCfg({ showReasoning: true }));
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(() => { const out = document.getElementById("out"); document.getElementById("thread").style.minHeight = "900px"; out.scrollTop = out.scrollHeight; }); // the reader is at the bottom of a long page
  await page.evaluate(() => send({ reasoning_content: "First thoughts.\n".repeat(40) }));
  await page.waitForFunction(() => document.querySelector(".thinking-text")?.textContent.length > 100);
  const gap = () => page.evaluate(() => { const out = document.getElementById("out"); return out.scrollHeight - out.scrollTop - out.clientHeight; });
  assert.ok(await gap() < 80, "the block that just appeared is in view");
  await page.evaluate(() => { document.getElementById("out").scrollTop = 0; });
  await page.evaluate(() => send({ reasoning_content: "More thoughts.\n".repeat(40) }));
  await page.waitForFunction(() => document.querySelector(".thinking-text").textContent.endsWith("More thoughts.\n"));
  assert.equal(await page.evaluate(() => document.getElementById("out").scrollTop), 0, "left where the reader put it");
});

test("the reasoning is not kept in history unless the setting says so", async t => {
  const page = await openPanel(t);
  await scripted(page);
  assert.equal(await page.evaluate(() => cfg.keepReasoning), false, "off by default");
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => { send({ reasoning_content: r }); send({ content: "The answer." }); finish(); return done; }, REASONING);
  assert.equal(await page.evaluate(() => workspace.sources[0].reasoning), undefined);
  assert.equal(await page.evaluate(() => JSON.stringify(workspace.sources[0]).includes("Weigh the two")), false);
  await page.reload();
  await page.waitForFunction(() => workspace.sources.length === 1 && document.querySelector("#sumBody > p"));
  assert.equal(await page.locator(".thinking").count(), 0);
});

test("with Keep reasoning in history on, a restored answer has its reasoning, folded", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.locator("#gear").click();
  await page.locator("#keepReasoning").check();
  assert.equal(await page.evaluate(() => cfg.keepReasoning), true);
  await page.locator("#btnBack").click();
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => { send({ reasoning_content: r }); send({ content: "The answer." }); finish(); return done; }, REASONING);
  assert.equal(await page.evaluate(() => workspace.sources[0].reasoning), REASONING);
  await page.reload();
  await page.waitForFunction(() => workspace.sources.length === 1 && document.querySelector("#sumBody > p"));
  assert.equal(await page.locator(".thinking").count(), 1);
  assert.equal(await page.locator(".thinking").evaluate(d => d.open), false);
  assert.equal(await page.locator(".thinking-text").textContent(), REASONING);
  await page.locator("#gear").click();
  assert.equal(await page.locator("#keepReasoning").isChecked(), true, "the setting survives the reload");
});

test("a follow-up's reasoning belongs to its own answer", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(() => { workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: testTabs[0].url, status: "loaded", kind: "article", text: "Some text." }]; cfg.keepReasoning = true; });
  await page.evaluate(() => { document.getElementById("chatInput").value = "Why?"; window.done = sendFollowUp(); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => { send({ reasoning_content: r }); send({ content: "Because." }); finish(); return done; }, REASONING);
  assert.equal(await page.locator("#thread .chat-a .thinking").count(), 1);
  assert.equal(await page.locator("#sumBody .thinking").count(), 0);
  assert.equal(await page.evaluate(() => conversationTurns[0].reasoning), REASONING);
  await page.evaluate(() => { document.getElementById("chatInput").value = "And?"; window.done = sendFollowUp(); });
  await page.waitForFunction(() => testBodies.length === 2);
  await page.evaluate(() => { send({ content: "Plain." }); finish(); return done; });
  assert.equal(await page.locator("#thread .chat-a .thinking").count(), 1, "the answer without reasoning has no block");
  assert.equal(await page.evaluate(() => conversationTurns[1].reasoning), undefined);
});

// A regenerated answer replaces the one before it, reasoning included: when the new answer comes without reasoning, the old block
// goes with the old answer, kept in history or not. A Continue carries the same answer on, so its reasoning stays.
for (const keep of [false, true]) test(`a regenerated answer without reasoning does not keep the previous answer's (keep in history ${keep ? "on" : "off"})`, async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(keep => { workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: testTabs[0].url, status: "loaded", kind: "article", text: "Some text." }]; cfg.keepReasoning = keep; }, keep);
  await page.evaluate(() => { document.getElementById("chatInput").value = "Why?"; window.done = sendFollowUp(); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => { send({ reasoning_content: r }); send({ content: "Because." }); finish(); return done; }, REASONING);
  assert.equal(await page.locator("#thread .thinking").count(), 1);
  await page.evaluate(() => { window.done = regenerateLast(); });
  await page.waitForFunction(() => testBodies.length === 2);
  await page.evaluate(() => { send({ content: "Because, again." }); finish(); return done; });
  assert.equal(await page.locator("#thread .chat-a > p").textContent(), "Because, again.");
  assert.equal(await page.locator("#thread .thinking").count(), 0, "no block: the new answer had no reasoning");
  assert.equal(await page.evaluate(() => conversationTurns[0].reasoning), undefined);
});

for (const keep of [true, false]) test(`a Continue keeps the reasoning of the answer it carries on, and adds its own after it (keep in history ${keep ? "on" : "off"})`, async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(keep => { workspace.sources = [{ id: "a", ref: "S1", title: "Doc", url: testTabs[0].url, status: "loaded", kind: "article", text: "Some text." }]; cfg.keepReasoning = keep; }, keep);
  await page.evaluate(() => { document.getElementById("chatInput").value = "Why?"; window.done = sendFollowUp(); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => { send({ reasoning_content: r }); send({ content: "Because of the first" }); finish(); return done; }, REASONING);
  // a Continue without reasoning: the block keeps the first part's, and so does the record with the setting on
  await page.evaluate(() => { window.done = continueAnswer(document.querySelector("#thread .chat-a")); });
  await page.waitForFunction(() => testBodies.length === 2);
  await page.evaluate(() => { send({ content: " reason." }); finish(); return done; });
  assert.equal(await page.locator("#thread .thinking").count(), 1);
  assert.equal(await page.locator("#thread .thinking-text").textContent(), REASONING);
  assert.equal(await page.evaluate(() => conversationTurns[0].reasoning), keep ? REASONING : undefined);
  // a Continue that reasons again: both parts, in order, in the block whatever the setting (with it off, the first part's stays)
  await page.evaluate(() => { window.done = continueAnswer(document.querySelector("#thread .chat-a")); });
  await page.waitForFunction(() => testBodies.length === 3);
  await page.evaluate(() => { send({ reasoning_content: "Then the rest." }); send({ content: " More." }); finish(); return done; });
  assert.equal(await page.locator("#thread .thinking-text").textContent(), REASONING + "\n\nThen the rest.");
  assert.equal(await page.evaluate(() => conversationTurns[0].reasoning), keep ? REASONING + "\n\nThen the rest." : undefined);
});

test("the reasoning is not part of a copied or exported answer", async t => {
  const page = await openPanel(t);
  await scripted(page);
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => { send({ reasoning_content: r }); send({ content: "The answer." }); finish(); return done; }, REASONING);
  const html = await page.evaluate(async () => [await exportClone(document.getElementById("sumBody"), false), await exportClone(conversationRoot(), true)]);
  for (const text of html) { assert.doesNotMatch(text, /Weigh the two/); assert.match(text, /The answer\./); }
});

for (const [width, scheme] of [[380, "light"], [380, "dark"], [1280, "light"], [1280, "dark"]]) test(`the thinking block, shown, fits ${width}px in the ${scheme} theme and passes accessibility checks`, async t => {
  const page = await openPanel(t, { width, height: width === 380 ? 780 : 800 });
  await scripted(page);
  await page.evaluate(() => saveCfg({ showReasoning: true }));
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await page.evaluate(() => { window.done = summarize("auto", 1); });
  await page.waitForFunction(() => testBodies.length === 1);
  await page.evaluate(r => send({ reasoning_content: Array.from({ length: 30 }, () => r).join("\n") }), REASONING);
  await page.locator(".thinking-text").waitFor();
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  const box = await page.locator(".thinking").boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width && box.height < 400, JSON.stringify(box));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEST_SHOTS) {
    await page.evaluate(() => { send({ content: "The answer, in short.\n\n- first point\n- second point" }); finish(); return done; });
    await page.screenshot({ path: `${process.env.TEST_SHOTS}/thinking-${width}-${scheme}.png` });
  }
});
