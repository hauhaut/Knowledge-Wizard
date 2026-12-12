// LM Studio's reasoning options in the composer: read from its REST model list and sent through /v1/responses when chosen.
// The page's fetch plays the LM Studio server; the answer is a recorded Responses stream.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const v1models = require("../fixtures/lmstudio-v1-models.json");
const frames = require("../fixtures/responses-stream.cjs");

test("choosing Off for an LM Studio model sends the summary through /v1/responses with reasoning effort off", async t => {
  const page = await openPanel(t);
  // LM Studio REST docs: /api/v0/models identifies the engine (models carry state), /api/v1/models lists reasoning options
  await page.evaluate(({ qwen, answer }) => {
    const harness = window.fetch;
    window.responsesRequests = [];
    window.fetch = async (url, options = {}) => {
      const path = new URL(url, location.href).pathname;
      if (url.startsWith("http://model.test/") && path === "/api/v0/models") return Response.json({ data: [{ id: "test-model", state: "loaded", type: "llm", max_context_length: 262144 }] });
      if (url.startsWith("http://model.test/") && path === "/api/v1/models") return Response.json({ models: [{ ...qwen, key: "test-model" }] });
      if (url === "http://model.test/v1/responses") { responsesRequests.push(JSON.parse(options.body)); return new Response(answer, { headers: { "content-type": "text/event-stream" } }); }
      if (url.startsWith("http://model.test/") && !/\/v1\/(models|chat\/completions)$/.test(path)) return new Response("", { status: 404 });
      return harness(url, options);
    };
  }, { qwen: v1models.models[0], answer: frames.REASONING });
  // the panel probed the model at load, before this server answered as LM Studio: Settings → Advanced → Check levels again
  await page.evaluate(() => document.getElementById("btnRecheckLevels").click());
  await page.waitForFunction(() => document.querySelectorAll("#thinkLevel option").length === 3);
  assert.deepEqual(await page.locator("#thinkLevel option").allTextContents(), ["Default (On)", "Off", "On"]);
  await page.locator("#thinkLevel").selectOption("off");
  await page.evaluate(() => summarize("auto", 1));
  assert.equal(await page.locator("#err").isVisible(), false, await page.locator("#err").textContent());
  const body = await page.evaluate(() => responsesRequests[0]);
  assert.deepEqual([body.model, body.reasoning, body.stream, body.store], ["test-model", { effort: "off" }, true, false]);
  assert.equal(await page.locator("#sumBody p").first().textContent(), "At 06:12.");
  assert.equal(await page.evaluate(() => testRequests.length), 0, "no chat completions request");
});
