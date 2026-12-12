const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { storedSecrets } = require("./secrets-util.cjs");
const catalog = require("../fixtures/openrouter-models.json");
const zai = require("../fixtures/zai.cjs");

const openRouterCard = page => page.locator(".server", { hasText: "OpenRouter" });
// answers an invented catalog in the shape of OpenRouter's public one (tests/fixtures) and its key endpoints inside the page
async function addOpenRouter(page, key = "or-test-key") {
  await page.evaluate(catalog => {
    const harness = window.fetch;
    window.fetch = async (url, options = {}) => {
      if (url === "https://openrouter.ai/api/v1/models") return Response.json(catalog);
      if (url === "https://openrouter.ai/api/v1/key") return Response.json({ data: { limit: 100, limit_remaining: 75.5, usage: 24.5, free_model_daily_requests: { used: 3, limit: 50, remaining: 47 } } });
      if (url === "https://openrouter.ai/api/v1/credits") return Response.json({ data: { total_credits: 110, total_usage: 24.5 } });
      return harness(url, options);
    };
  }, catalog);
  await page.locator("#gear").click();
  await page.locator("#addHosted summary").click();
  assert.equal(await page.locator("#hostedBase").inputValue(), "https://openrouter.ai/api/v1");
  await page.locator("#hostedKey").fill(key);
  await page.locator("#btnAddHosted").click();
  await page.waitForFunction(() => /Added OpenRouter · 21 models/.test(document.getElementById("hostedStatus").textContent));
}

test("adding OpenRouter reads its catalog, keeps the key out of the page and marks the card as cloud", async t => {
  const page = await openPanel(t);
  await addOpenRouter(page);
  assert.equal(await page.locator("#hostedKey").inputValue(), "");
  const card = openRouterCard(page);
  assert.match(await card.locator(".badge").textContent(), /cloud/);
  assert.match(await card.locator("summary").textContent(), /API key saved/);
  assert.equal(await card.locator("input[type=password]").inputValue(), "");
  assert.equal(await card.locator(".model").count(), 21);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("config")));
  const conn = stored.connections.find(c => c.kind === "openrouter");
  assert.equal((await page.evaluate(storedSecrets))[conn.id].apiKey, "or-test-key");
  assert.ok(!JSON.stringify(stored).includes("or-test-key"), "storage.local never holds the key");
});

test("OpenRouter filters narrow the list to free, vision and reasoning models from the catalog", async t => {
  const page = await openPanel(t);
  await addOpenRouter(page);
  const card = openRouterCard(page), rows = () => card.locator(".model").count();
  await card.getByLabel("Free", { exact: true }).check();
  assert.equal(await rows(), 11, "ten :free models and the openrouter/free router");
  await card.getByLabel("Vision", { exact: true }).check();
  assert.equal(await rows(), 6);
  await card.getByLabel("Reasoning", { exact: true }).check();
  assert.equal(await rows(), 5, "the router does not describe reasoning");
  assert.match(await card.locator(".model").first().textContent(), /free/);
  await card.getByLabel("Free", { exact: true }).uncheck(); await card.getByLabel("Vision", { exact: true }).uncheck();
  assert.equal(await rows(), 20);
});

test("picking an OpenRouter model selects it, labels it as cloud and sends the request to OpenRouter", async t => {
  const page = await openPanel(t);
  await addOpenRouter(page);
  await openRouterCard(page).getByLabel("Free", { exact: true }).check();
  await page.locator('.model:has-text("velm/sedge-4-31b-it:free") input').check();
  await page.locator("#btnBack").click();
  assert.equal(await page.locator("#modelName").textContent(), "sedge-4-31b-it:free");
  assert.deepEqual(await page.evaluate(() => [cfg.contextTokens, modelInfo(cfg.selection).free, modelInfo(cfg.selection).local]), [262144, true, false]);
  await page.evaluate(() => summarize("auto", 1));
  assert.equal(await page.evaluate(() => testRequests[0].body.model), "velm/sedge-4-31b-it:free");
  assert.equal(await page.evaluate(() => testRequests[0].body.stream_options.continuous_usage_stats), undefined);
  // default_enabled false and no efforts: a plain on/off switch that is off by default, so the answer limit adds no reasoning headroom
  assert.equal(await page.evaluate(() => testRequests[0].body.max_tokens), 5000);
  assert.deepEqual(await page.locator("#thinkLevel option").allTextContents(), ["Default (Off)", "Off", "On"]);
});

test("Check key reads the credit and free-request status", async t => {
  const page = await openPanel(t);
  await addOpenRouter(page);
  await openRouterCard(page).getByRole("button", { name: "Check key" }).click();
  await page.waitForFunction(() => /Credit left/.test(document.querySelector(".server .hint[role=status]").textContent));
  assert.match(await openRouterCard(page).locator(".hint[role=status]").textContent(), /Credit left \$85\.50 · key limit \$75\.50 of \$100\.00 left · 3 of 50 free-model requests used today/);
});

test("a preset fills its base URL and an unreachable provider is still added so its key can be fixed", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  await page.locator("#addHosted summary").click();
  await page.locator("#hostedKind").selectOption("gemini");
  assert.equal(await page.locator("#hostedBase").inputValue(), "https://generativelanguage.googleapis.com/v1beta/openai");
  await page.locator("#hostedKind").selectOption("custom");
  assert.equal(await page.locator("#hostedBase").inputValue(), "");
  await page.locator("#hostedBase").fill("not a url");
  await page.locator("#btnAddHosted").click();
  assert.match(await page.locator("#hostedStatus").textContent(), /Enter the base URL/);
  await page.locator("#hostedBase").fill("http://127.0.0.1:1/api");
  await page.locator("#btnAddHosted").click();
  await page.waitForFunction(() => /could not be read/.test(document.getElementById("hostedStatus").textContent));
  assert.equal(await page.evaluate(() => cfg.connections.filter(c => c.kind === "openai").length), 1);
});

for (const width of [320, 380]) test(`the hosted connection card fits a ${width}px panel and passes accessibility checks`, async t => {
  const page = await openPanel(t, { width });
  await addOpenRouter(page);
  await page.locator('.server:has-text("OpenRouter") summary').click();
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
});

test("adding Z.AI lists its models, shows the plan quota and offers only the levels each model has", async t => {
  const page = await openPanel(t);
  await page.evaluate(zai => {
    const harness = window.fetch;
    window.fetch = async (url, options = {}) => url === "https://api.z.ai/api/coding/paas/v4/models" ? Response.json({ data: zai.models })
      : url === "https://api.z.ai/api/monitor/usage/quota/limit" ? Response.json(zai.quota)
      : url === "https://api.z.ai/api/coding/paas/v4/chat/completions" ? harness("http://model.test/v1/chat/completions", options) : harness(url, options); // the fake model answers; nothing reaches api.z.ai
  }, zai);
  await page.locator("#gear").click();
  await page.locator("#addHosted summary").click();
  await page.locator("#hostedKind").selectOption("zai");
  assert.equal(await page.locator("#hostedBase").inputValue(), "https://api.z.ai/api/coding/paas/v4");
  await page.locator("#hostedKey").fill("zai-test-key");
  await page.locator("#btnAddHosted").click();
  await page.waitForFunction(() => /Added Z\.AI Coding Plan · 13 models/.test(document.getElementById("hostedStatus").textContent));
  const card = page.locator(".server", { hasText: "Z.AI Coding Plan" });
  await card.getByRole("button", { name: "Check quota" }).click();
  await page.waitForFunction(() => /Plan pro/.test(document.querySelector(".server:last-child .hint[role=status]").textContent));
  assert.match(await card.locator(".hint[role=status]").textContent(), /Plan pro · token limit 1% used per 5 hours · tool calls 0 of 1,000 used per month/);
  await card.locator('.model:has-text("glm-5.4") input').first().check();
  await page.locator("#btnBack").click();
  assert.deepEqual(await page.locator("#thinkLevel option").allTextContents(), ["Default (Max)", "Low", "High", "Max"], "GLM-5.4 always thinks, so there is no Off");
  await page.locator("#thinkLevel").selectOption("high");
  await page.evaluate(() => summarize("auto", 1));
  const body = await page.evaluate(() => testRequests[0].body);
  assert.deepEqual([body.thinking, body.reasoning_effort, body.max_tokens, body.model], [{ type: "enabled" }, "high", 5000 + 32000, "glm-5.4"]);
});
