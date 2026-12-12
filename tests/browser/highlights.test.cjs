const { test } = require("node:test");
const assert = require("node:assert/strict");
const harness = require("./harness.cjs");

// highlights.js in a plain page with a stand-in for the extension's messaging. The fixture page has the same sentence twice, once
// with markup inside it, so that a quote must be found by its surroundings and across <strong>, <em> and <a>.
const PAGE = "/tests/fixtures/pages/highlights.html";
const SCRIPT = require("../src.cjs")("highlights.js");
const SENTENCE = "server supports 250000 tokens per request";
const FIRST = { id: "h1", selector: { type: "TextQuoteSelector", exact: SENTENCE, prefix: "deployments.\nThe ", suffix: ".\nConcurrent requests" } };
const SECOND = { id: "h2", selector: { type: "TextQuoteSelector", exact: SENTENCE, prefix: "repeat it: the ", suffix: ", but only" } };

async function load(t, reply = []) {
  const page = await harness.openPage(t, PAGE);
  await page.evaluate(reply => {
    window.sent = []; window.listeners = []; window.reply = reply;
    window.chrome = { runtime: { sendMessage: async message => { sent.push(message); return window.reply; }, onMessage: { addListener: fn => listeners.push(fn) } } };
  }, reply);
  await page.addScriptTag({ path: SCRIPT });
  await page.waitForFunction(() => sent.length === 1);
  return page;
}
const marks = (page, id = "") => page.evaluate(id => [...document.querySelectorAll(`mark.kw-highlight${id ? `[data-kw-highlight="${id}"]` : ""}`)].map(m => [m.textContent, m.parentElement.tagName]), id);

test("a selection across inline elements is anchored as a text quote with the text around it", async t => {
  const page = await load(t);
  const got = await page.evaluate(SENTENCE => {
    const target = document.getElementById("target"), range = document.createRange();
    range.setStart(target.firstChild, "The ".length); range.setEnd(target.lastChild, " per request".length);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    // the expected context is read off the DOM's own textContent, not off the script's stream
    const text = document.body.textContent, at = text.indexOf(SENTENCE + "."), end = at + SENTENCE.length;
    return { captured: hlCapture(), prefix: text.slice(at - 32, at), suffix: text.slice(end, end + 32) };
  }, SENTENCE);
  assert.deepEqual(got.captured.selector, { type: "TextQuoteSelector", exact: SENTENCE, prefix: got.prefix, suffix: got.suffix });
  assert.deepEqual([got.captured.url, got.captured.title], [harness.origin + PAGE, "Capacity report"]);
  assert.equal(got.prefix.length, 32);
  assert.match(got.prefix, /deployments\.\nThe $/);
});

test("nothing is captured from no selection or a collapsed one", async t => {
  const page = await load(t);
  assert.equal(await page.evaluate(() => { getSelection().removeAllRanges(); return hlCapture(); }), null);
  assert.equal(await page.evaluate(() => { getSelection().collapse(document.getElementById("target").firstChild, 2); return hlCapture(); }), null);
});

test("a highlight marks the quote in each of its text nodes without changing the page's text, and removing it restores the markup", async t => {
  const page = await load(t);
  const before = await page.evaluate(() => ({ html: document.body.innerHTML, text: document.body.textContent }));
  assert.equal(await page.evaluate(h => hlApply(h), FIRST), true);
  assert.deepEqual(await marks(page), [["server ", "P"], ["supports 250000 tokens", "STRONG"], [" per request", "P"]]);
  assert.equal(await page.evaluate(() => document.querySelectorAll("#again mark").length), 0, "the other occurrence is left alone");
  assert.deepEqual(await page.evaluate(() => [document.body.textContent, getComputedStyle(document.querySelector("mark")).backgroundColor, getComputedStyle(document.querySelector("mark")).color]), [before.text, "rgb(243, 223, 145)", "rgb(36, 54, 47)"]);
  await page.evaluate(() => hlRemove("h1"));
  assert.equal(await page.evaluate(() => document.body.innerHTML), before.html);
  assert.equal(await page.evaluate(() => document.getElementById("target").childNodes.length), 3, "the text nodes are joined again");
});

test("the occurrence whose surroundings match is the one marked, across <em> and <a>", async t => {
  const page = await load(t);
  assert.equal(await page.evaluate(h => hlApply(h), SECOND), true);
  assert.deepEqual(await marks(page), [["server ", "P"], ["supports", "EM"], [" 250000 tokens per ", "P"], ["request", "A"]]);
  assert.equal(await page.evaluate(() => document.querySelectorAll("#target mark").length), 0);
});

test("white space in the page need not match the quote's", async t => {
  const page = await load(t);
  assert.equal(await page.evaluate(() => hlApply({ id: "ws", selector: { type: "TextQuoteSelector", exact: "one two three", prefix: "", suffix: "" } })), true);
  assert.deepEqual(await marks(page), [["one   two\n    three", "PRE"]]);
});

test("a quote the page does not hold marks nothing, and applying a highlight twice marks it once", async t => {
  const page = await load(t);
  const html = await page.evaluate(() => document.body.innerHTML);
  assert.equal(await page.evaluate(() => hlApply({ id: "x", selector: { type: "TextQuoteSelector", exact: "a sentence this page does not hold", prefix: "", suffix: "" } })), false);
  assert.equal(await page.evaluate(() => document.body.innerHTML), html);
  await page.evaluate(h => { hlApply(h); hlApply(h); }, FIRST);
  assert.equal((await marks(page)).length, 3);
});

test("injecting the script into a page that has it again neither throws nor listens twice", async t => {
  const page = await load(t);
  await page.addScriptTag({ path: SCRIPT });
  assert.deepEqual(await page.evaluate(() => [sent.length, listeners.length]), [1, 1]);
});

test("the saved highlights are marked when the script starts, and one whose text arrives later when it does", async t => {
  const late = { id: "late", selector: { type: "TextQuoteSelector", exact: "a paragraph that arrives late", prefix: "", suffix: "" } };
  const page = await load(t, [FIRST, late]);
  assert.deepEqual(await page.evaluate(() => sent[0]), { cmd: "kwHighlights", url: harness.origin + PAGE });
  await page.waitForFunction(() => document.querySelector('mark[data-kw-highlight="h1"]'));
  assert.deepEqual(await marks(page, "late"), []);
  await page.evaluate(() => { const p = document.createElement("p"); p.textContent = "Here is a paragraph that arrives late, from a script."; document.querySelector("article").append(p); });
  // polled by a timer: the default poll runs on animation frames, and a page gets about one in five seconds while the other test
  // files start their browsers (measured: the mark was there after 400 ms, and this wait saw 1 frame before its 5 s were up)
  await page.waitForFunction(() => document.querySelector('mark[data-kw-highlight="late"]'), null, { timeout: 5000, polling: 100 });
  assert.deepEqual(await marks(page, "late"), [["a paragraph that arrives late", "P"]]);
});

test("messages from the background mark and unmark a highlight", async t => {
  const page = await load(t);
  await page.evaluate(h => listeners[0]({ cmd: "kwApplyHighlight", highlight: h }), SECOND);
  assert.equal((await marks(page, "h2")).length, 4);
  await page.evaluate(() => listeners[0]({ cmd: "kwRemoveHighlight", id: "h2" }));
  assert.deepEqual(await marks(page), []);
});
