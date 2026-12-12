// An Anthropic API key in the panel: added from Settings, its models listed, and a page capture summarized with the image
// fitted to Anthropic's limits. Nothing reaches api.anthropic.com: the page's fetch answers for it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { storedSecrets } = require("./secrets-util.cjs");
const models = require("../fixtures/anthropic-models.json");
const stream = require("../fixtures/anthropic-stream.cjs");

// answers GET /v1/models and POST /v1/messages for api.anthropic.com inside the page; window.anthropicRequests records the posts
async function fakeAnthropic(page) {
  await page.evaluate(({ models, answer }) => {
    const harness = window.fetch;
    window.anthropicRequests = [];
    window.fetch = async (url, options = {}) => {
      if (url === "https://api.anthropic.com/v1/models?limit=1000") return Response.json(models);
      if (url !== "https://api.anthropic.com/v1/messages") return harness(url, options);
      anthropicRequests.push({ headers: options.headers, body: JSON.parse(options.body) });
      return new Response(answer, { headers: { "content-type": "text/event-stream" } });
    };
  }, { models, answer: stream.BASIC });
}

test("an Anthropic key is added from Settings and its models are listed with their windows", async t => {
  const page = await openPanel(t);
  await fakeAnthropic(page);
  await page.locator("#gear").click();
  await page.locator("#addHosted summary").click();
  await page.locator("#hostedKind").selectOption("anthropic");
  assert.equal(await page.locator("#hostedBase").inputValue(), "https://api.anthropic.com/v1");
  await page.locator("#hostedKey").fill("sk-ant-test");
  await page.locator("#btnAddHosted").click();
  await page.waitForFunction(() => /Added Anthropic · 14 models/.test(document.getElementById("hostedStatus").textContent));
  const card = page.locator(".server", { hasText: "Anthropic" });
  assert.match(await card.locator(".badge").textContent(), /cloud/);
  assert.match(await card.locator("summary").textContent(), /API key saved/);
  assert.match(await card.locator('.model:has-text("claude-heron-7-5")').textContent(), /ctx 1,000,000.*vision.*always thinks/);
  const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("config")));
  assert.ok(!JSON.stringify(stored).includes("sk-ant-test"), "storage.local never holds the key");
  assert.equal((await page.evaluate(storedSecrets))[stored.connections.find(c => c.kind === "anthropic").id].apiKey, "sk-ant-test", "the secrets database does");
});

// Claude images are fitted to 1568 px on the long edge, the vision guide's standard tier (llm-anthropic.js). The harness
// captures the visible page as 2400 × 1200, so the image that reaches Anthropic is 1568 × 784.
test("a captured page is summarized through Anthropic with the image fitted to 1568 px", async t => {
  const page = await openPanel(t);
  await fakeAnthropic(page);
  await page.evaluate(async () => {
    const conn = newConnection("anthropic", "https://api.anthropic.com/v1", { name: "Anthropic" });
    await saveCfg({ connections: [...cfg.connections, conn] }); await saveSecret(conn.id, "sk-ant-test");
    await refreshModels(conn); await selectModel(conn.id, "claude-heron-7-5");
  });
  await page.evaluate(() => summarize("visual", 1));
  assert.equal(await page.locator("#err").isVisible(), false, await page.locator("#err").textContent());
  assert.equal(await page.locator("#sumBody p").textContent(), "Calm seas.");
  assert.match(await page.locator("#stats").textContent(), /claude-heron-7-5 · Anthropic · cloud/);
  const image = await page.evaluate(async () => {
    const block = anthropicRequests[0].body.messages[0].content.find(p => p.type === "image");
    const bitmap = await createImageBitmap(await (await fetch(`data:${block.source.media_type};base64,${block.source.data}`)).blob());
    return { type: block.source.media_type, width: bitmap.width, height: bitmap.height, base64: block.source.data.length };
  });
  assert.deepEqual([image.type, image.width, image.height], ["image/png", 1568, 784]);
  assert.ok(image.base64 <= 5 * 1024 * 1024, "within the 5 MB base64 limit");
  assert.equal(await page.evaluate(() => anthropicRequests[0].headers["x-api-key"]), "sk-ant-test");
});
