const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const catalog = require("../fixtures/openrouter-models.json");

async function addAlternate(page) {
  await page.evaluate(() => testModels.push({ id: "alternate-model", context_length: 250000 }));
  await page.locator("#gear").click();
  await page.locator("#hosts").fill("model.test:80");
  await page.locator("#btnScan").click();
  await page.locator(".model").nth(1).waitFor();
}

test("fallback models are added from the saved models, reordered, removed and kept across a reload", async t => {
  const page = await openPanel(t);
  await addAlternate(page);
  assert.deepEqual(await page.locator("#fallbackAdd option").allTextContents(), ["alternate-model · model.test"], "the selected model is not offered as its own fallback");
  await page.locator("#btnAddFallback").click();
  assert.equal(await page.locator("#fallbackList li").count(), 1);
  assert.deepEqual(await page.locator("#fallbackAdd option").allTextContents(), []);
  assert.equal(await page.locator("#btnAddFallback").isDisabled(), true);
  assert.equal(await page.locator("#allowCloudFallback").isChecked(), false, "hosted fallback is off by default");
  await page.locator("#allowCloudFallback").check();
  await page.reload();
  await page.waitForFunction(() => cfg.fallbacks.length === 1);
  assert.deepEqual(await page.evaluate(() => [cfg.fallbacks[0].model, cfg.allowCloudFallback]), ["alternate-model", true]);
  await page.locator("#gear").click();
  await page.getByRole("button", { name: "Remove alternate-model", exact: true }).click();
  assert.equal(await page.evaluate(() => cfg.fallbacks.length), 0);
});

test("hosted fallbacks list only OpenRouter's free models, and removing a connection removes its fallbacks", async t => {
  const page = await openPanel(t);
  await page.evaluate(catalog => {
    const harness = window.fetch;
    window.fetch = async (url, options = {}) => url === "https://openrouter.ai/api/v1/models" ? Response.json(catalog) : harness(url, options);
  }, catalog);
  await page.locator("#gear").click();
  await page.locator("#addHosted summary").click();
  await page.locator("#hostedKey").fill("or-test-key");
  await page.locator("#btnAddHosted").click();
  await page.waitForFunction(() => /Added OpenRouter · 21 models/.test(document.getElementById("hostedStatus").textContent));
  assert.equal(await page.locator("#fallbackAdd option").count(), 11);
  await page.locator("#fallbackAdd").selectOption({ label: "velm/sedge-4-31b-it:free · OpenRouter" });
  await page.locator("#btnAddFallback").click();
  await page.locator("#fallbackAdd").selectOption({ label: "orrin-labs/larkspur-1:free · OpenRouter" });
  await page.locator("#btnAddFallback").click();
  await page.getByRole("button", { name: "Move up orrin-labs/larkspur-1:free" }).click();
  assert.deepEqual(await page.evaluate(() => cfg.fallbacks.map(f => f.model)), ["orrin-labs/larkspur-1:free", "velm/sedge-4-31b-it:free"]);
  assert.match(await page.locator("#fallbackList li").first().textContent(), /cloud/);
  await page.locator('.server:has-text("OpenRouter") button[data-remove]').click();
  await page.waitForFunction(() => !cfg.connections.some(c => c.kind === "openrouter")); // the key is deleted first, then the settings in one save
  assert.equal(await page.evaluate(() => cfg.fallbacks.length), 0);
});

test("a busy model hands the question to the next fallback and the answer says so", async t => {
  const page = await openPanel(t);
  await addAlternate(page);
  await page.locator("#btnAddFallback").click();
  await page.locator("#btnBack").click();
  await page.evaluate(() => { testHold = true; summarize("auto", 1); });
  await page.waitForFunction(() => testRequests.length === 1);
  await page.evaluate(() => testRequests[0].finish('{"error":{"message":"server is busy"}}', 503));
  await page.waitForFunction(() => testRequests.length === 2);
  assert.equal(await page.evaluate(() => testRequests[1].body.model), "alternate-model");
  await page.evaluate(() => testRequests[1].finish("Answer from the fallback"));
  await page.waitForFunction(() => /fallback/.test(document.getElementById("stats").textContent));
  assert.match(await page.locator("#stats").textContent(), /alternate-model.*fallback: test-model failed \(503\)/);
  assert.equal(await page.locator("#err").isVisible(), false);
});

test("a request error that is not about availability is shown instead of retried elsewhere", async t => {
  const page = await openPanel(t);
  await addAlternate(page);
  await page.locator("#btnAddFallback").click();
  await page.locator("#btnBack").click();
  await page.evaluate(() => { testHold = true; summarize("auto", 1); });
  await page.waitForFunction(() => testRequests.length === 1);
  await page.evaluate(() => testRequests[0].finish("Unauthorized", 401));
  await page.locator("#err").waitFor();
  assert.match(await page.locator("#err").textContent(), /401/);
  assert.equal(await page.evaluate(() => testRequests.length), 1);
});

test("a selected OpenRouter model that retired is flagged with the nearest replacement, which one click selects", async t => {
  const page = await openPanel(t);
  await page.evaluate(catalog => {
    const retired = structuredClone(catalog);
    retired.data.find(m => m.id === "velm/sedge-4-26b-a4b-it:free").expiration_date = "2020-01-01";
    const harness = window.fetch;
    window.fetch = async (url, options = {}) => url === "https://openrouter.ai/api/v1/models" ? Response.json(retired) : harness(url, options);
  }, catalog);
  await page.locator("#gear").click();
  await page.locator("#addHosted summary").click();
  await page.locator("#btnAddHosted").click();
  await page.waitForFunction(() => /Added OpenRouter/.test(document.getElementById("hostedStatus").textContent));
  assert.equal(await page.locator("#modelNotice").isVisible(), false);
  await page.locator('.model:has-text("velm/sedge-4-26b-a4b-it:free") input').check();
  await page.locator("#btnBack").click();
  assert.match(await page.locator("#modelNoticeText").textContent(), /velm\/sedge-4-26b-a4b-it:free is retired on 2020-01-01/);
  await page.getByRole("button", { name: "Use orrin-labs/larkspur-1:free" }).click();
  await page.waitForFunction(() => cfg.model === "orrin-labs/larkspur-1:free");
  assert.equal(await page.locator("#modelNotice").isVisible(), false);
});
