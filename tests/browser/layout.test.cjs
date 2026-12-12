// The panel's layout at the sizes it is used at: how much of the panel the conversation gets, what the header, source bar and answer
// footer take, where the controls live (workspace menu, Studio), Settings and its navigation, and the expanded workspace's tabs.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const harness = require("./harness.cjs");
const { openPanel } = harness;

const box = (page, selector) => page.locator(selector).first().boundingBox();
const idle = page => page.waitForFunction(() => !aborter && !document.getElementById("btnStop").offsetParent);
// a summary and one follow-up, as the panel is read
async function conversation(page) {
  await page.evaluate(() => { testAnswers.push("# Summary\n\nTides follow the Moon [S1].", "Twice a day [S1]."); });
  await page.locator("#btnGo").click();
  await idle(page);
  await page.fill("#chatInput", "How often?");
  await page.keyboard.press("Enter");
  await idle(page);
}

for (const [width, height, reader] of [[320, 760, 330], [380, 780, 360]]) test(`at ${width}px the header is one row and the conversation gets at least ${reader}px`, async t => {
  const page = await openPanel(t, { width, height });
  await conversation(page);
  const chip = await box(page, "#chip"), last = await box(page, "#btnWorkspaceMenu"), header = await box(page, ".app-header");
  assert.ok(header.height <= 56, "the header is " + header.height);
  assert.ok(Math.abs(chip.y + chip.height / 2 - last.y - last.height / 2) <= 1, "the model and the menus are on one row");
  assert.ok(last.x + last.width <= width, "the last button is inside the panel");
  assert.ok((await box(page, "#modelName")).width >= (width === 320 ? 55 : 90), "the model name keeps room: " + (await box(page, "#modelName")).width);
  const source = await box(page, ".source-bar");
  assert.ok(source.height <= 104, "the source bar is " + source.height);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
  assert.ok((await box(page, "#out")).height >= reader, "the conversation is " + (await box(page, "#out")).height);
  for (const tab of ["tabSources", "tabNotes", "tabStudio"]) {
    await page.locator("#" + tab).click();
    const pane = await box(page, "#" + { tabSources: "sourceView", tabNotes: "notesView", tabStudio: "studioView" }[tab]);
    assert.ok(pane.height >= reader + 15, `${tab}: its pane is ${pane.height}`);
  }
});

test("the brand mark gives its place to the model below 420px and comes back with the name at 520px", async t => {
  const narrow = await openPanel(t, { width: 400 });
  assert.equal(await narrow.locator(".brand").isVisible(), false);
  const wide = await openPanel(t, { width: 560 });
  assert.equal(await wide.locator(".brand-name").isVisible(), true);
  assert.equal(await wide.locator(".nav-label").first().isVisible(), false, "the labels come back at 600px");
});

for (const width of [320, 380]) test(`at ${width}px the answer footer runs its buttons on as one line, as icons named by their labels`, async t => {
  const page = await openPanel(t, { width, height: 780 });
  await conversation(page);
  const tools = await page.locator(".chat-a").last().evaluate(answer => [...answer.querySelectorAll(".answer-tools button, .answer-actions button, .answer-voice button")].filter(b => b.offsetParent).map(b => ({ name: b.textContent.trim(), top: Math.round(b.getBoundingClientRect().top), width: Math.round(b.getBoundingClientRect().width), label: b.querySelector(".btn-label")?.getBoundingClientRect().width })));
  assert.deepEqual(tools.map(b => b.name), ["Copy as rich text", "Pin to notes", "Copy answer", "Regenerate", "Edit question", "Delete", "Read aloud"]);
  assert.equal(new Set(tools.map(b => b.top)).size, 1, "one line: " + JSON.stringify(tools));
  assert.ok(tools.slice(0, 6).every(b => b.width <= 30 && b.label <= 1), "icons, the label out of sight");
  assert.ok(tools[6].label > 30, "Read aloud keeps its words");
  assert.equal(await page.getByRole("button", { name: "Regenerate" }).count(), 1, "the label is the name");
  assert.equal(await page.getByRole("button", { name: "Regenerate" }).getAttribute("title"), "Regenerate", "and the tooltip");
  // while a button says something else, the words are drawn
  await page.getByRole("button", { name: "Copy answer" }).click();
  const copied = await page.locator('.chat-a .answer-actions button[data-done]').evaluate(b => [b.textContent, b.querySelector(".btn-label").getBoundingClientRect().width > 20]);
  assert.deepEqual(copied, ["Copied", true]);
  await page.getByRole("button", { name: "Delete" }).last().click();
  assert.equal(await page.getByRole("button", { name: "Confirm delete" }).locator(".btn-label").evaluate(l => l.getBoundingClientRect().width > 30), true);
});

test("the workspace menu groups what leaves and what is kept, and every theme button shows", async t => {
  const page = await openPanel(t, { width: 320, height: 760 });
  await conversation(page);
  await page.locator("#btnWorkspaceMenu").click();
  const groups = await page.locator("#workspaceMenu .menu-group").evaluateAll(g => g.map(group => [...group.querySelectorAll("button:not([data-theme-choice]), input#localOnly")].map(b => b.id)));
  assert.deepEqual(groups, [["btnOpenTab", "btnExpand"], ["btnCopyRich", "btnCopy", "btnExportHtml", "btnExport", "btnPrint"], ["btnNewWorkspace", "btnExportWorkspace", "btnImportWorkspace", "btnSaveVault"], ["localOnly"], []]);
  const menu = await box(page, "#workspaceMenu");
  for (const button of await page.locator("#workspaceMenu [data-theme-choice]").all()) {
    const at = await button.boundingBox();
    assert.ok(at.width > 40 && at.x >= menu.x && at.x + at.width <= menu.x + menu.width, "the theme button is inside the menu: " + JSON.stringify(at));
  }
  assert.equal(await page.locator("#workspaceMenu [data-theme-choice]").count(), 3);
  for (const id of ["btnCopyRich", "btnCopy", "btnExportHtml", "btnExport", "btnNewWorkspace", "btnExportWorkspace", "btnImportWorkspace"]) assert.equal(await page.locator("#" + id).isDisabled(), false, id + " is on with a conversation");
  assert.equal(await page.locator("#btnPrint").isDisabled(), true, "printing is for the workspace tab or window");
  assert.ok(menu.y + menu.height <= 760, "the menu fits the panel");
  assert.equal(await page.locator("#sourceView #btnNewWorkspace, #sourceView #btnExportWorkspace, #sourceView #btnImportWorkspace").count(), 0, "they are not in Sources any more");
});

test("Studio's last chip is the audio overview, which opens its dialog and is no toggle", async t => {
  const page = await openPanel(t);
  await page.locator("#tabStudio").click();
  const chips = await page.locator("#studioKinds button").evaluateAll(b => b.map(x => [x.textContent.trim(), x.getAttribute("aria-pressed")]));
  assert.deepEqual(chips, [["Flashcards", "true"], ["Quiz", "false"], ["Mind map", "false"], ["Timeline", "false"], ["Slides", "false"], ["Table", "false"], ["Audio overview", null]]);
  assert.equal(await page.locator("#btnOverview").getAttribute("aria-haspopup"), "dialog");
});

test("Notes and Studio keep the question box and drop the rows around it", async t => {
  const page = await openPanel(t, { width: 380, height: 780 });
  const rows = () => page.evaluate(() => ["promptChips", "askMode", "contextInfo"].map(id => document.getElementById(id).offsetParent !== null));
  assert.deepEqual(await rows(), [true, true, true]);
  for (const tab of ["tabNotes", "tabStudio"]) {
    await page.locator("#" + tab).click();
    assert.deepEqual(await rows(), [false, false, false], tab);
    assert.equal(await page.locator("#chatInput").isVisible(), true);
  }
  await page.locator("#tabSources").click();
  assert.deepEqual(await rows(), [true, true, true], "Sources is where a question about the sources is asked");
});

test("Settings sections are siblings, the navigation reaches each and marks the one in view", async t => {
  const page = await openPanel(t, { width: 380, height: 780 });
  await page.locator("#gear").click();
  assert.equal(await page.locator("#viewSettings section section").count(), 0, "no section sits inside another");
  const links = await page.locator("#settingsNav a").evaluateAll(a => a.map(x => [x.textContent, x.getAttribute("href")]));
  assert.deepEqual(links.map(l => l[0]), ["Connections", "Models", "Output", "Prompts", "Search", "Audio", "Storage", "Vault", "Digests", "Appearance", "Advanced"]);
  assert.equal(await page.evaluate(hrefs => hrefs.every(h => document.getElementById(h.slice(1)).parentElement.id === "settingsBody"), links.map(l => l[1])), true, "every target is a child of the page");
  assert.equal(await page.locator('#settingsNav a[aria-current]').textContent(), "Connections");
  await page.locator('#settingsNav a', { hasText: "Search" }).click();
  const top = await page.evaluate(() => [document.getElementById("set-search").getBoundingClientRect().top - document.getElementById("settingsBody").getBoundingClientRect().top, document.activeElement.id]);
  assert.ok(Math.abs(top[0]) <= 12, "the section is at the top of the page: " + top[0]);
  assert.equal(top[1], "searchHeading", "focus is on its heading");
  assert.equal(await page.locator('#settingsNav a[aria-current]').textContent(), "Search");
  await page.locator('#settingsNav a', { hasText: "Advanced" }).click();
  assert.equal(await page.locator("#advancedSettings").evaluate(d => d.open), true, "Advanced opens");
  assert.equal(await page.locator('#settingsNav a[aria-current]').textContent(), "Advanced");
  await page.evaluate(() => { document.getElementById("settingsBody").scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector("#settingsNav a[aria-current]").textContent === "Connections");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 380);
});

test("from 800px the Settings navigation is a column beside the page", async t => {
  const page = await openPanel(t, { width: 1280, height: 800 });
  await page.locator("#gear").click();
  const nav = await box(page, "#settingsNav"), body = await box(page, "#settingsBody");
  assert.ok(nav.x + nav.width <= body.x, "beside it");
  assert.ok(nav.height > 11 * 28, "one link under the other");
});

test("the model profile (context, reasoning, image check) is a section of its own, not behind Advanced", async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  for (const id of ["contextTokens", "levelPreset", "stallSeconds", "btnVisionCheck"]) assert.equal(await page.locator("#set-models #" + id).isVisible(), true, id);
  for (const id of ["maxChars", "pdfMaxPages", "workspaceChars", "concurrency", "temp", "contextFallback"]) assert.equal(await page.locator("#advancedSettings #" + id).count(), 1, id);
  assert.equal(await page.locator("#set-storage #rememberHistory").count(), 1, "Save conversations locally is a storage setting");
});

test("in the expanded workspace the tabs belong to the pane beside the conversation", async t => {
  const page = await openPanel(t, { width: 1280, height: 800 });
  await page.goto(harness.origin + "/src/panel/panel.html?expanded=1");
  await page.waitForFunction(() => cfg.model === "test-model");
  assert.equal(await page.locator("#tabSummary").isVisible(), false, "the conversation is always there");
  assert.deepEqual(await page.locator("#readerTabs [role=tab]").evaluateAll(t => t.filter(x => x.offsetParent).map(x => [x.textContent, x.getAttribute("aria-selected")])), [["Sources", "true"], ["Notes", "false"], ["Studio", "false"]]);
  const tabs = await box(page, "#readerTabs"), pane = await box(page, "#sourceView"), out = await box(page, "#out");
  assert.ok(tabs.x >= out.x + out.width - 1 && Math.abs(tabs.x - pane.x) <= 1 && tabs.y + tabs.height <= pane.y + 1, "the tab row heads the right pane");
  await page.locator("#tabSources").focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.id), "tabNotes");
  assert.equal(await page.locator("#notesView").isVisible(), true);
  assert.equal(await page.locator("#out").isVisible(), true, "the conversation stays");
  await page.keyboard.press("End");
  assert.equal(await page.evaluate(() => document.activeElement.id), "tabStudio");
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.evaluate(() => document.activeElement.id), "tabSources", "the hidden Conversation tab is skipped");
  assert.equal(await page.locator("#viewMain").getAttribute("data-pane"), "", "the composer keeps its rows beside any pane");
});
