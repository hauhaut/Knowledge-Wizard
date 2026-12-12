const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

test("the stall interval is a per-model setting in Advanced, empty for the 120 second default", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  await page.locator("#advancedSettings summary").click();
  assert.equal(await page.locator("#stallSeconds").inputValue(), "");
  assert.equal(await page.locator("#stallSeconds").getAttribute("placeholder"), "120");
  const set = async value => { await page.locator("#stallSeconds").fill(value); await page.locator("#stallSeconds").dispatchEvent("change"); };
  const saved = () => page.evaluate(() => cfg.profiles[targetKey(cfg.selection)].stallSeconds);
  await set("90");
  assert.equal(await saved(), 90);
  await set("1");
  assert.equal(await saved(), 5, "not shorter than five seconds");
  await page.reload();
  await page.waitForFunction(() => cfg.model === "test-model");
  await page.locator("#gear").click();
  await page.locator("#advancedSettings summary").click();
  assert.equal(await page.locator("#stallSeconds").inputValue(), "5");
  await set("");
  assert.equal(await saved(), undefined);
  assert.equal(await page.locator("#stallSeconds").inputValue(), "");
});

test("an answer whose stream goes quiet keeps the text that arrived", async t => {
  const page = await openPanel(t);
  await page.evaluate(async () => {
    const harness = window.fetch;
    window.fetch = async (url, options = {}) => {
      if (!String(url).endsWith("/v1/chat/completions")) return harness(url, options);
      let body;
      const stream = new ReadableStream({ start(controller) { body = controller; controller.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"Half an ans"}}]}\n\n')); } });
      options.signal.addEventListener("abort", () => body.error(options.signal.reason));
      return new Response(stream);
    };
    await saveProfile(cfg.selection, { stallSeconds: 0.3 });
    await summarize("auto", 1);
  });
  assert.equal(await page.locator("#sumBody > p").textContent(), "Half an ans");
  assert.equal(await page.evaluate(() => workspace.lastUsage.fin), "stalled");
  assert.equal(await page.evaluate(() => workspace.sources[0].summary), "Half an ans");
});
