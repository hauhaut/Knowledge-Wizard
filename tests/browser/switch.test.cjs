const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const lmstudio = require("../fixtures/lmstudio-models.json");

async function twoModels(page) {
  await page.evaluate(() => testModels.push({ id: "alternate-model", context_length: 250000 }));
  await page.locator("#gear").click();
  await page.locator("#hosts").fill("model.test:80");
  await page.locator("#btnScan").click();
  await page.locator(".model").nth(1).waitFor();
  await page.locator("#btnBack").click();
}
const rows = page => page.locator("#menuList .menu-model");
const pick = (page, name) => page.locator("#menuList .menu-model", { has: page.getByText(name, { exact: true }) }).first().click();

test("the model chip opens a switcher with the saved models and their badges, and picking one switches", async t => {
  const page = await openPanel(t);
  await twoModels(page);
  await page.locator("#chip").click();
  assert.equal(await page.evaluate(() => document.activeElement.id), "menuFilter", "the search box takes focus");
  assert.deepEqual(await page.locator("#menuList .menu-title").allTextContents(), ["model.test"]);
  assert.deepEqual(await rows(page).evaluateAll(buttons => buttons.map(b => b.querySelector(".menu-name").textContent)), ["test-model", "alternate-model"]);
  assert.match(await rows(page).first().locator(".menu-badges").textContent(), /cloud/, "model.test is not on a private network, so it counts as hosted");
  assert.equal(await rows(page).first().getAttribute("aria-current"), "true");
  await rows(page).nth(1).click();
  await page.waitForFunction(() => cfg.model === "alternate-model");
  assert.equal(await page.locator("#modelMenu").isVisible(), false);
  assert.equal(await page.locator("#modelName").textContent(), "alternate-model");
  assert.equal(await page.evaluate(() => document.activeElement.id), "chip", "focus returns to the chip");
  await page.locator("#chip").click();
  assert.deepEqual(await page.locator("#menuList .menu-title").allTextContents(), ["Recent", "model.test"], "the choice is remembered as recent");
});

test("favorites are starred in the switcher, listed after recent models and kept across a reload", async t => {
  const page = await openPanel(t);
  await twoModels(page);
  await page.locator("#chip").click();
  await page.getByRole("button", { name: "Add alternate-model to favorites" }).first().click();
  assert.equal(await page.getByRole("button", { name: "Remove alternate-model from favorites" }).first().getAttribute("aria-pressed"), "true");
  assert.deepEqual(await page.locator("#menuList .menu-title").allTextContents(), ["Favorites", "model.test"]);
  await page.reload();
  await page.waitForFunction(() => cfg.favorites.length === 1);
  await page.locator("#chip").click();
  assert.deepEqual(await page.locator("#menuList .menu-title").allTextContents(), ["Favorites", "model.test"]);
  await page.getByRole("button", { name: "Remove alternate-model from favorites" }).first().click();
  assert.deepEqual(await page.locator("#menuList .menu-title").allTextContents(), ["model.test"]);
});

test("typing searches every saved model", async t => {
  const page = await openPanel(t);
  await twoModels(page);
  await page.locator("#chip").click();
  await page.locator("#menuFilter").fill("altern");
  assert.deepEqual(await rows(page).evaluateAll(buttons => buttons.map(b => b.querySelector(".menu-name").textContent)), ["alternate-model"]);
  await page.locator("#menuFilter").fill("zzz");
  assert.match(await page.locator("#menuList").textContent(), /No model matches/);
});

test("LM Studio models show vision, put the loaded model first and mark the others not loaded", async t => {
  const page = await openPanel(t);
  await page.evaluate(lm => {
    const harness = window.fetch;
    window.fetch = async (url, options = {}) => {
      const u = new URL(url);
      if (u.origin !== "http://localhost:1234") return harness(url, options);
      if (u.pathname === "/v1/models") return Response.json({ data: lm.data.map(m => ({ id: m.id, object: "model", owned_by: "organization_owner" })) });
      return u.pathname === "/api/v0/models" ? Response.json(lm) : new Response("", { status: 404 });
    };
  }, lmstudio);
  await page.locator("#gear").click();
  await page.locator("#hosts").fill("localhost:1234");
  await page.locator("#btnScan").click();
  await page.waitForFunction(() => /found 1 server/.test(document.getElementById("scanStatus").textContent));
  await page.locator("#btnBack").click();
  await page.locator("#chip").click();
  const lm = page.locator("#menuList .menu-row", { hasText: "localhost:1234" });
  const names = await page.locator("#menuList .menu-title:has-text('localhost:1234') ~ .menu-row .menu-name").allTextContents();
  assert.deepEqual(names, ["tarn2.4-30b-a3b-vision", "lark-3-12b-it-qat@q4_1", "lark-3-12b-it-qat@q5_k_m", "ranger-2-llama-3.1-8b"], "embedding model dropped, loaded model first");
  const first = page.locator("#menuList .menu-row", { hasText: "tarn2.4-30b-a3b-vision" }).first();
  assert.match(await first.locator(".menu-badges").textContent(), /local.*vision/);
  assert.doesNotMatch(await first.locator(".menu-badges").textContent(), /not loaded/);
  assert.match(await page.locator("#menuList .menu-row", { hasText: "ranger-2-llama-3.1-8b" }).locator(".menu-badges").textContent(), /not loaded/);
});

test("each workspace remembers the model it used and brings it back from History", async t => {
  const page = await openPanel(t);
  await twoModels(page);
  await page.evaluate(() => summarize("auto", 1));                       // workspace one, on test-model
  await page.locator("#chip").click();
  await pick(page, "alternate-model");
  await page.waitForFunction(() => cfg.model === "alternate-model");
  await page.evaluate(async () => { await saveConversation(); const first = workspace.id; globalThis.firstId = first; });
  await page.evaluate(() => { saveConversation(); newWorkspace(); });
  await page.evaluate(() => summarize("auto", 1));                       // workspace two, still on alternate-model
  await page.locator("#chip").click();
  await pick(page, "test-model");
  await page.waitForFunction(() => cfg.model === "test-model");
  await page.evaluate(() => saveConversation());
  await page.evaluate(() => restoreConversation(firstId));
  await page.waitForFunction(() => cfg.model === "alternate-model");
  assert.equal(await page.locator("#modelName").textContent(), "alternate-model");
});

for (const width of [320, 380]) test(`the switcher fits a ${width}px panel and passes accessibility checks`, async t => {
  const page = await openPanel(t, { width });
  await twoModels(page);
  await page.locator("#chip").click();
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
  const box = await page.locator("#modelMenu").boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
});
