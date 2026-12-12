const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { render } = require("../fixtures/glm-template.cjs");

// Answers the vLLM endpoints the level probe uses with the GLM template rules captured from a live vLLM server.
async function serveVllm(page) {
  await page.evaluate(src => {
    const render = new Function("return " + src)(), prompts = [], harness = window.fetch;
    window.fetch = async (url, options = {}) => {
      const path = new URL(url).pathname;
      if (path === "/version") return Response.json({ version: "0.11.0" });
      if (path === "/tokenize") { prompts.push(render(JSON.parse(options.body).chat_template_kwargs)); return Response.json({ tokens: [prompts.length - 1] }); }
      if (path === "/detokenize") return Response.json({ prompt: prompts[JSON.parse(options.body).tokens[0]] });
      return harness(url, options);
    };
  }, render.toString());
}
const checkLevels = async page => {
  await page.locator("#gear").click();
  await page.locator("#advancedSettings summary").click();
  await page.locator("#btnRecheckLevels").click();
  await page.waitForFunction(() => /Found by asking the server/.test(document.getElementById("levelInfo").textContent));
};
const optionTexts = page => page.locator("#thinkLevel option").allTextContents();

test("the composer offers the levels the server's chat template reports and sends the chosen one", async t => {
  const page = await openPanel(t);
  assert.equal(await page.locator("#thinkWrap").isVisible(), false, "no selector until levels are known");
  await serveVllm(page);
  await checkLevels(page);
  assert.match(await page.locator("#levelInfo").textContent(), /Off, Low, High, Max\. Default: High/);
  await page.locator("#btnBack").click();
  assert.deepEqual(await optionTexts(page), ["Default (High)", "Off", "Low", "High", "Max"]);
  await page.locator("#thinkLevel").selectOption("low");
  await page.evaluate(() => summarize("auto", 1));
  const [low] = await page.evaluate(() => testRequests.map(r => r.body));
  assert.deepEqual(low.chat_template_kwargs, { reasoning_effort: "low" });
  assert.equal(low.max_tokens, 5000 + 8000, "Low adds 8,000 tokens of headroom");
  await page.locator("#thinkLevel").selectOption("off");
  await page.evaluate(() => summarize("auto", 1));
  const off = await page.evaluate(() => testRequests.at(-1).body);
  assert.deepEqual([off.chat_template_kwargs, off.max_tokens], [{ enable_thinking: false }, 5000]);
  await page.locator("#thinkLevel").selectOption("");
  await page.evaluate(() => summarize("auto", 1));
  const normal = await page.evaluate(() => testRequests.at(-1).body);
  assert.deepEqual([normal.chat_template_kwargs, normal.max_tokens], [undefined, 5000 + 32000]);
  assert.equal(await page.evaluate(() => cfg.profiles[targetKey(cfg.selection)].level), "", "the choice is saved in the model's profile");
});

test("a preset gives a server that cannot report levels its levels, and each level's headroom is editable", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  await page.locator("#advancedSettings summary").click();
  assert.match(await page.locator("#levelInfo").textContent(), /does not report reasoning levels/);
  await page.locator("#levelPreset").selectOption("glm");
  assert.deepEqual(await page.locator("#headroomFields input").evaluateAll(inputs => inputs.map(i => i.value)), ["8000", "32000", "96000", "32000"]);
  await page.locator("#headroomFields input").nth(2).fill("50000");
  await page.locator("#headroomFields input").nth(2).dispatchEvent("change");
  await page.locator("#btnBack").click();
  assert.deepEqual(await optionTexts(page), ["Default", "Off", "Low", "High", "Max"]);
  await page.locator("#thinkLevel").selectOption("max");
  await page.evaluate(() => summarize("auto", 1));
  const body = await page.evaluate(() => testRequests[0].body);
  assert.deepEqual([body.chat_template_kwargs, body.max_tokens], [{ reasoning_effort: "max" }, 5000 + 50000]);
});

test("a saved level is per model: another model has none until it is chosen", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => { testModels.push({ id: "alternate-model", context_length: 250000 }); });
  await page.locator("#gear").click();
  await page.locator("#hosts").fill("model.test:80");
  await page.locator("#btnScan").click();
  await page.locator(".model").nth(1).waitFor();
  await page.locator("#advancedSettings summary").click();
  await page.locator("#levelPreset").selectOption("gptoss");
  await page.locator('.model:has-text("test-model") input').check();
  await page.locator("#btnBack").click();
  await page.locator("#thinkLevel").selectOption("high");
  await page.locator("#gear").click();
  await page.locator('.model:has-text("alternate-model") input').check();
  assert.equal(await page.evaluate(() => (cfg.profiles[targetKey(cfg.selection)] || {}).level || ""), "");
  await page.locator('.model:has-text("test-model") input').check();
  assert.equal(await page.evaluate(() => cfg.profiles[targetKey(cfg.selection)].level), "high");
});

for (const width of [320, 380]) test(`the reasoning selector fits a ${width}px composer and passes accessibility checks`, async t => {
  const page = await openPanel(t, { width });
  await page.evaluate(() => saveProfile(cfg.selection, { preset: "glm", level: "high" }));
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
  const boxes = await page.evaluate(() => ["contextInfo", "thinkLevel", "chatInput"].map(id => document.getElementById(id).getBoundingClientRect().toJSON()));
  assert.ok(boxes.every(b => b.right <= width && b.left >= 0), JSON.stringify(boxes));
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
});

test("the panel shows the local server's load while waiting for the first token and clears it when text arrives", async t => {
  const page = await openPanel(t);
  await page.evaluate(() => {
    const harness = window.fetch;
    window.fetch = async (url, options = {}) => String(url) === "http://model.test/metrics" ? new Response('vllm:num_requests_running{model_name="m"} 2.0\nvllm:num_requests_waiting{model_name="m"} 1.0\nvllm:kv_cache_usage_perc{model_name="m"} 0.63\n') : harness(url, options);
    testHold = true; summarize("auto", 1);
  });
  await page.waitForFunction(() => document.getElementById("serverActivity").textContent === "Server: 2 running · 1 queued · KV 63%");
  assert.equal(await page.locator("#serverActivity").isVisible(), true);
  await page.evaluate(() => testRequests[0].finish("Answer"));
  await page.waitForFunction(() => document.getElementById("serverActivity").hidden);
  assert.equal(await page.locator("#serverActivity").textContent(), "");
});
