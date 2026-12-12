const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { openPanel } = require("./harness.cjs");

const NAMES = ["Explain visually", "Explain simply", "Key takeaways", "Summarize a paper", "Review a contract", "Critique", "Steelman", "Fact-check claims", "Action items", "Translate", "Rewrite", "Compare as table", "Timeline", "FAQ", "Glossary", "Briefing doc", "Study guide", "Pros and cons", "Slide outline", "Flashcards", "Quiz", "Mind map", "Extract data"];
const box = page => page.locator("#chatInput");
const labels = page => page.locator("#commandList .command-label").allTextContents();

test("the prompt library is in Settings: every prompt can be opened and edited, and a change reaches the chips at once", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  const details = page.locator("#promptList details.prompt-edit");
  assert.equal(await details.count(), 23);
  assert.deepEqual((await details.first().locator("summary").textContent()).trim(), "Explain visually /visual");
  await details.first().locator("summary").click();
  const name = details.first().getByLabel("Name");
  assert.equal(await name.inputValue(), "Explain visually");
  await name.fill("See it");
  await name.dispatchEvent("change");
  await page.waitForFunction(() => document.getElementById("promptStatus").textContent === "Saved “See it”.");
  assert.equal((await details.first().locator("summary").textContent()).trim(), "See it /visual");
  assert.deepEqual(await page.evaluate(() => cfg.prompts.map(p => [p.id, p.name])), [["visual", "See it"]], "only what differs from the built-in is stored");
  assert.equal(await page.locator("#promptChips button").first().textContent(), "See it");
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("config")).prompts.map(p => p.id)), ["visual"], "and it is in the extension's storage, where the background script reads it");
  // reset puts the built-in back
  await details.first().getByRole("button", { name: "Reset to the built-in" }).click();
  await page.waitForFunction(() => cfg.prompts.length === 0);
  assert.equal(await page.locator("#promptChips button").first().textContent(), "Explain visually");
  assert.equal(await details.first().locator("summary").textContent().then(s => s.trim()), "Explain visually /visual");
});

test("a prompt of your own: added, given a trigger and places, found in the / list, and deleted after a second click", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  await page.locator("#btnAddPrompt").click();
  const mine = page.locator("#promptList details.prompt-edit").last();
  await mine.waitFor();
  assert.equal(await mine.evaluate(d => d.open), true, "the new prompt opens for editing");
  assert.equal(await page.evaluate(() => document.activeElement.value), "New prompt", "with its name selected for typing");
  await mine.getByLabel("Name").fill("Haiku");
  await mine.getByLabel("Slash trigger").fill("/Haiku");
  await mine.getByLabel("Template").fill("Write a haiku about {{sources}}.\n\n{{input}}");
  await mine.getByLabel("Chip above the composer").check();
  await mine.getByLabel("Answer length").selectOption("short");
  await mine.getByLabel("Template").dispatchEvent("change");
  await page.waitForFunction(() => document.getElementById("promptStatus").textContent === "Saved “Haiku”.");
  const stored = await page.evaluate(() => cfg.prompts[0]);
  assert.deepEqual({ ...stored, id: "p" }, { id: "p", name: "Haiku", trigger: "haiku", template: "Write a haiku about {{sources}}.\n\n{{input}}", placements: ["chip", "slash"], length: "short", thinking: "", sites: [] });
  assert.equal(await page.locator("#promptChips button").last().textContent(), "Haiku");
  await page.locator("#btnBack").click();
  await box(page).click();
  await page.keyboard.type("/hai");
  await page.locator("#commandList [role=option]").first().waitFor();
  assert.deepEqual(await labels(page), ["Haiku"]);
  await page.keyboard.press("Escape");
  await page.locator("#gear").click();
  const del = mine.getByRole("button", { name: "Delete" });
  await del.click();
  assert.equal(await del.textContent(), "Confirm delete");
  assert.equal(await page.evaluate(() => cfg.prompts.length), 1, "one click only asks");
  await del.click();
  await page.waitForFunction(() => cfg.prompts.length === 0);
  assert.equal(await page.locator("#promptList details.prompt-edit").count(), 23);
});

test("the editor refuses what would break the library, and says why: an empty template, a bad trigger, a bad site, a trigger already taken", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  const first = page.locator("#promptList details.prompt-edit").first();
  await first.locator("summary").click();
  const status = page.locator("#promptStatus");
  await first.getByLabel("Template").fill("");
  await first.getByLabel("Template").dispatchEvent("change");
  assert.equal(await status.textContent(), "“Explain visually” needs a template.");
  await first.getByLabel("Template").fill("Draw it.");
  await first.getByLabel("Slash trigger").fill("two words");
  await first.getByLabel("Slash trigger").dispatchEvent("change");
  assert.equal(await status.textContent(), "“Explain visually”: a trigger is up to 24 letters, digits or hyphens.");
  await first.getByLabel("Slash trigger").fill("simple");
  await first.getByLabel("Slash trigger").dispatchEvent("change");
  assert.equal(await status.textContent(), "“/simple” is already the trigger of “Explain simply”.");
  await first.getByLabel("Slash trigger").fill("visual");
  await first.getByLabel("Only on these sites").fill("not a site");
  await first.getByLabel("Only on these sites").dispatchEvent("change");
  assert.match(await status.textContent(), /“not a site” is not a site/);
  // leaving the template field saved the template (it was valid); none of the refused values was stored
  assert.deepEqual(await page.evaluate(() => cfg.prompts.map(p => [p.id, p.template, p.trigger, p.sites])), [["visual", "Draw it.", "visual", []]]);
});

test("the library exports to a file and imports from one: a prompt of someone else's is added, a clash gets a number", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#btnExportPrompts").click()]);
  assert.equal(download.suggestedFilename(), "knowledge-wizard-prompts.json");
  const file = JSON.parse(readFileSync(await download.path(), "utf8"));
  assert.deepEqual([file.format, file.version, file.prompts.map(p => p.name)], ["knowledge-wizard-prompts", 1, NAMES]);
  const theirs = { format: "knowledge-wizard-prompts", version: 1, prompts: [{ id: "p-t1", name: "Theirs", trigger: "visual", template: "Draw {{sources}}.", placements: ["slash", "selection"], sites: ["*.wikipedia.org"] }, { id: "p-t2", name: "", template: "x" }] };
  await page.locator("#promptImport").setInputFiles({ name: "theirs.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(theirs)) });
  await page.waitForFunction(() => document.getElementById("promptStatus").textContent.startsWith("Imported 1 prompt."));
  assert.match(await page.locator("#promptStatus").textContent(), /Skipped 1: A prompt needs a name\.$/);
  assert.deepEqual(await page.evaluate(() => cfg.prompts.map(p => [p.id, p.trigger, p.sites])), [["p-t1", "visual-2", ["*.wikipedia.org"]]]);
  assert.equal(await page.locator("#promptList details.prompt-edit").count(), 24);
  await page.locator("#promptImport").setInputFiles({ name: "bad.json", mimeType: "application/json", buffer: Buffer.from("{ not json") });
  await page.waitForFunction(() => document.getElementById("promptStatus").textContent.startsWith("This is not a prompt file"));
  assert.equal(await page.evaluate(() => cfg.prompts.length), 1);
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`the chips, the / list, the @ list and the Prompts settings pass axe at ${width}px in the ${theme} theme`, async t => {
  const page = await openPanel(t, { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(await violations(), [], "chips and the closed box");
  await box(page).click();
  await page.keyboard.type("/");
  await page.locator("#commandList [role=option]").first().waitFor();
  assert.deepEqual(await violations(), [], "the / list");
  await box(page).fill("");
  await page.keyboard.type("@");
  await page.locator("#commandList [role=group]").first().waitFor();
  assert.deepEqual(await violations(), [], "the @ list");
  await box(page).fill("");
  await page.locator("#gear").click();
  await page.locator("#promptList details.prompt-edit").first().locator("summary").click();
  await page.locator("#btnAddPrompt").click();
  assert.deepEqual(await violations(), [], "Settings: Prompts, two editors open");
});
