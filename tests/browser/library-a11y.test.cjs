const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { DAY, makeEntries, seed } = require("./library-util.cjs");

// axe (WCAG 2.1 A and AA, and best practice) over every new surface, narrow and wide, in both themes
const violations = page => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, help: v.help, targets: v.nodes.map(n => n.target) })));
const check = async (page, name) => assert.deepEqual(await violations(page), [], name);

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`library, notes, composer, storage and vault pass axe at ${width}px in the ${theme} theme`, async t => {
  const page = await openPanel(t, { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  await seed(page, makeEntries(Date.now() - 9 * DAY));

  await page.locator("#btnLibrary").click();
  await page.locator("#librarySearch").fill("pyrometric cones witness");
  await page.waitForFunction(() => document.querySelector("#libraryList mark"));
  await check(page, "library search");
  await page.locator("#librarySearch").fill("");
  await page.waitForFunction(() => document.querySelectorAll("#libraryList li").length === 30);
  await check(page, "library list");
  await page.locator("#btnLibraryBack").click();

  await page.evaluate(() => { testAnswers.push("It is “cone 6” [S1]."); });
  await page.locator('#askMode [data-mode="library"]').click();
  await page.locator("#chatInput").fill("what cone temperature is stoneware glaze fired to");
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => !document.getElementById("btnSend").disabled && document.querySelector(".chat-a .answer-tools"));
  await check(page, "composer in Library mode and an answer with its pin button");

  await page.locator(".chat-a .answer-tools button").nth(1).click();
  await page.locator("#tabNotes").click();
  await page.locator("#noteInput").fill("A note with **bold** text");
  await page.getByRole("button", { name: "Add note" }).click();
  await page.waitForFunction(() => document.querySelectorAll("#noteList .note").length === 2);
  await check(page, "notes tab");

  await page.locator("#tabSources").click();
  await page.evaluate(() => { inspectSource("S1", 0, "cone 6"); $("btnKeepHighlight").hidden = false; });
  await check(page, "sources tab with the evidence actions");

  await page.locator("#gear").click();
  await page.locator("#storageSummary").waitFor();
  await page.locator("#btnStorageUsage").click();
  await page.waitForFunction(() => document.querySelectorAll("#storageTypes li").length === 7);
  await page.locator("#btnCleanWorkspaces").click();
  await page.waitForFunction(() => !document.getElementById("cleanupStatus").textContent.startsWith("Reading"));
  await check(page, "settings: library, storage and vault");
});

test("every new control can be reached and used from the keyboard", async t => {
  const page = await openPanel(t);
  await seed(page, makeEntries(Date.now() - 9 * DAY));
  const reach = async (selector, key = "Tab", limit = 60) => {
    for (let i = 0; i < limit; i++) { if (await page.evaluate(selector => document.activeElement.matches(selector), selector)) return true; await page.keyboard.press(key); }
    return false;
  };
  await page.locator("#btnHistory").focus();
  assert.equal(await reach("#btnLibrary"), true, "the Library button follows History in the header");
  await page.keyboard.press("Enter");
  assert.equal(await page.evaluate(() => document.activeElement.id), "librarySearch", "the search field has focus when the view opens");
  await page.keyboard.type("kiln");
  await page.waitForFunction(() => document.querySelector("#libraryList li"));
  assert.equal(await reach("#libraryList button"), true, "results are reachable");
  await page.locator("#btnLibraryBack").focus();
  await page.keyboard.press("Enter");
  await page.locator("#askMode button").first().focus();
  await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.mode), "library");
  await page.keyboard.press("Space");
  assert.equal(await page.locator("#libraryModeHint").isVisible(), true, "Library mode is switched on with the space bar");
});

test("the axe check does find a button without a name, so a clean result means something", async t => {
  const page = await openPanel(t);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  await page.locator("#btnLibrary").click();
  await page.waitForFunction(() => /saved item/.test(document.getElementById("libraryStatus").textContent)); // rendered: it would replace the button below
  await page.evaluate(() => { document.getElementById("libraryList").innerHTML = "<li><button></button></li>"; });
  assert.deepEqual((await violations(page)).map(v => v.id), ["button-name"]);
});
