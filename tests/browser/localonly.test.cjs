// A "Local only" switch in the workspace menu sets workspace.localOnly, which chatStream enforces (tests/unit/llm.test.cjs):
// no request leaves for a model that is not on this machine or network. The harness's model is at model.test, which is not local.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const toggle = page => page.locator("#localOnly");
async function openMenu(page) { await page.locator("#btnWorkspaceMenu").click(); await page.locator("#workspaceMenu").waitFor(); }
// a second server on this machine, selected
const useLocal = page => page.evaluate(async () => { const conn = newConnection("local", "http://localhost:8000"); await saveCfg({ connections: [...cfg.connections, conn] }); await selectModel(conn.id, "test-model"); });
const ask = (page, question = "Why?") => page.evaluate(q => { document.getElementById("chatInput").value = q; workspace.sources = workspace.sources.length ? workspace.sources : [{ id: "a", ref: "S1", title: "Doc", status: "loaded", kind: "article", text: "Some text." }]; return sendFollowUp(); }, question);

test("the workspace menu has a Local only switch, off for a new workspace, that marks the composer when on", async t => {
  const page = await openPanel(t);
  await openMenu(page);
  assert.equal(await toggle(page).isChecked(), false);
  await toggle(page).check();
  assert.equal(await page.evaluate(() => workspace.localOnly), true);
  assert.match(await page.locator("#contextInfo").textContent(), /local only$/);
  await toggle(page).uncheck();
  assert.equal(await page.evaluate(() => !!workspace.localOnly), false);
  assert.doesNotMatch(await page.locator("#contextInfo").textContent(), /local only/);
});

test("a local-only workspace refuses a model that is not on this machine, before anything is sent", async t => {
  const page = await openPanel(t);
  await openMenu(page);
  await toggle(page).check();
  await page.keyboard.press("Escape");
  await ask(page);
  await page.locator("#err").waitFor();
  assert.match(await page.locator("#err").textContent(), /local-only.*model\.test.*not on this machine or network/);
  assert.equal(await page.evaluate(() => testRequests.length), 0, "no request left");
  assert.equal(await page.evaluate(() => conversationTurns.length), 0);
  assert.equal(await page.locator("#chatInput").inputValue(), "Why?", "the question is kept in the composer");
});

test("a local-only workspace asks a model on this machine as usual", async t => {
  const page = await openPanel(t);
  await useLocal(page);
  await page.evaluate(() => { cfg.followUps = DEFAULTS.followUps; });
  await openMenu(page);
  await toggle(page).check();
  await page.keyboard.press("Escape");
  await ask(page);
  assert.equal(await page.evaluate(() => conversationTurns.length), 1);
  // the question, then the follow-up questions a model on this machine is asked for by default (turns.js suggestFollowUps), here too
  await page.waitForFunction(() => testRequests.length === 2);
  assert.match(await page.evaluate(() => testRequests[1].body.messages.at(-1).content), /^Suggest three follow-up questions/);
  assert.equal(await page.locator("#err").isVisible(), false);
});

test("a hosted fallback is not used by a local-only workspace even when hosted fallback is allowed", async t => {
  const page = await openPanel(t);
  await useLocal(page);
  await page.evaluate(async () => {
    const cloud = newConnection("openai", "https://api.example.test/v1", { name: "Hosted" });
    await saveCfg({ connections: [...cfg.connections, cloud], fallbacks: [{ connectionId: cloud.id, model: "gpt" }], allowCloudFallback: true });
    workspace.localOnly = true;
    const harness = window.fetch;
    window.testUrls = [];
    window.fetch = async (url, options) => {
      if (!String(url).endsWith("/chat/completions")) return harness(url, options);
      testUrls.push(String(url));
      return String(url).startsWith("http://localhost") ? new Response("busy", { status: 503 }) : harness(url, options);
    };
  });
  await ask(page);
  await page.locator("#err").waitFor();
  assert.deepEqual(await page.evaluate(() => testUrls), ["http://localhost:8000/v1/chat/completions"], "only the local server was asked");
});

test("the switch is saved with the workspace and comes back with it", async t => {
  const page = await openPanel(t);
  await useLocal(page);
  await openMenu(page);
  await toggle(page).check();
  await page.keyboard.press("Escape");
  await ask(page);
  await page.reload();
  await page.waitForFunction(() => conversationTurns.length === 1);
  assert.equal(await page.evaluate(() => workspace.localOnly), true);
  await openMenu(page);
  assert.equal(await toggle(page).isChecked(), true);
});

test("an exported workspace file keeps the switch", async t => {
  const page = await openPanel(t);
  await useLocal(page);
  await openMenu(page);
  await toggle(page).check();
  await page.keyboard.press("Escape");
  await ask(page);
  const file = await page.evaluate(async () => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) }));
  assert.equal(JSON.parse(file).workspace.localOnly, true);
  await page.evaluate(() => { workspace.localOnly = false; });
  await page.evaluate(text => importWorkspace(text), file);
  assert.equal(await page.evaluate(() => workspace.localOnly), true);
});

test("a new summary or workspace keeps the switch, so that privacy is not given up by starting again", async t => {
  const page = await openPanel(t);
  await useLocal(page);
  await page.evaluate(() => { workspace.localOnly = true; });
  await page.evaluate(() => summarize("auto", 1));
  assert.equal(await page.evaluate(() => workspace.localOnly), true);
  await page.evaluate(() => newWorkspace());
  assert.equal(await page.evaluate(() => workspace.localOnly), true);
  await openMenu(page);
  assert.equal(await toggle(page).isChecked(), true);
});

for (const [width, scheme] of [[320, "light"], [380, "dark"], [1280, "light"]]) test(`the menu with the Local only switch fits ${width}px in the ${scheme} theme and passes accessibility checks`, async t => {
  const page = await openPanel(t, { width });
  await page.evaluate(scheme => applyAppearance({ theme: scheme }), scheme);
  await openMenu(page);
  await toggle(page).check();
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  assert.deepEqual(await page.evaluate(async () => (await axe.run()).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) }))), []);
  const box = await page.locator("#workspaceMenu").boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= width, JSON.stringify(box));
  assert.equal(await page.getByRole("checkbox", { name: "Local only" }).count(), 1);
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/localonly-${width}-${scheme}.png` });
});
