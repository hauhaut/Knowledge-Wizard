const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");

const DAY = 86400000;
// 1,000 characters, so the sizes below add up by hand: a data URL is stored as the text it is
const URL1000 = "data:image/png;base64," + "A".repeat(978);

// An old workspace holding every kind of weight, and a recent one that holds the same
const heavy = (id, title, updated) => ({ id, title, updated, model: "m", count: 2, revision: 1, draft: "", copyLog: [], attachments: [],
  sources: [
    { id: id + "-a", ref: "S1", title: "Dashboard", kind: "capture", url: "https://dash.example/orders", text: "", image: { url: URL1000, width: 2, height: 2 }, tiles: [{ url: URL1000 }, { url: URL1000 }], summary: "Orders: 42", status: "ready" },
    { id: id + "-b", ref: "S2", title: "Report", kind: "pdf", text: "x".repeat(300), pdfBlob: { $blob: "p".repeat(400), type: "application/pdf" }, status: "ready", reasoning: "s".repeat(30) }],
  messages: [{ role: "user", content: [{ type: "text", text: "hello" }, { type: "image_url", image_url: { url: URL1000 } }] }, { role: "assistant", content: "hi" }],
  turns: [{ question: "q", content: "q", answer: "a", reasoning: "r".repeat(50) }] });

const seedHeavy = async page => {
  await page.evaluate(async ([entries]) => {
    const revive = v => v?.$blob ? new Blob([v.$blob], { type: v.type }) : Array.isArray(v) ? v.map(revive) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, revive(x)])) : v;
    for (const entry of entries) await storeHistory("put", revive(entry));
  }, [[heavy("old", "Old workspace", Date.now() - 200 * DAY), heavy("new", "Recent workspace", Date.now() - 10 * DAY)]]);
};
const offer = async (page, button) => { await page.locator(button).click(); await page.waitForFunction(() => !document.getElementById("cleanupStatus").textContent.startsWith("Reading")); };
const open = async page => { await page.locator("#gear").click(); await page.locator("#storageSummary").waitFor(); };
const stored = (page, id) => page.evaluate(id => storeHistory("get", id), id);

test("both manifests ask for unlimited storage", () => {
  for (const file of ["manifest.json", "manifest.firefox.json"]) assert.ok(JSON.parse(readFileSync(resolve(__dirname, "../..", file), "utf8")).permissions.includes("unlimitedStorage"), file);
});

test("usage is counted by type from what is stored, and shown with what the browser reports", async t => {
  const page = await openPanel(t);
  await seedHeavy(page);
  await open(page);
  await page.locator("#btnStorageUsage").click();
  await page.waitForFunction(() => document.querySelectorAll("#storageTypes li").length >= 5);
  const usage = await page.evaluate(() => storageUsage());
  // per workspace: images 1,000 (screenshot) + 2,000 (tiles) + 1,000 (in the saved prompt); files 400; text 300;
  // reasoning 50 on the turn + 30 kept with the S2 summary
  assert.deepEqual([usage.images, usage.files, usage.text, usage.reasoning], [8000, 800, 600, 160]);
  assert.ok(usage.conversations > 0 && usage.conversations < 2000, String(usage.conversations));
  assert.equal(await page.locator("#storageTypes li").first().locator("span").first().textContent(), "Images");
  assert.equal(await page.locator("#storageTypes li").first().locator("span").last().textContent(), "7.8 KB");
  assert.match(await page.locator("#storageSummary").textContent(), /Browser reports .* used of .*\. Persistent storage: (granted|not granted)/);
});

test("Remove images and files strips old workspaces only, keeps their text and answers, and asks first", async t => {
  const page = await openPanel(t);
  await seedHeavy(page);
  await open(page);
  await offer(page, "#btnCleanImages");
  assert.match(await page.locator("#cleanupStatus").textContent(), /^Remove images and files from 1 workspace older than 90 days\? That frees about 4\.3 KB\. Their text, summaries and answers stay\.$/);
  assert.equal((await stored(page, "old")).sources[0].image.url, URL1000, "nothing changes before Confirm");
  await page.locator("#btnCleanupCancel").click();
  assert.equal((await stored(page, "old")).sources[0].image.url, URL1000);
  await offer(page, "#btnCleanImages");
  await page.locator("#btnCleanupConfirm").click();
  await page.waitForFunction(() => document.getElementById("cleanupStatus").textContent.startsWith("Removed"));
  const old = await stored(page, "old");
  assert.deepEqual(old.sources.map(s => [s.image, s.tiles, s.pdfBlob, s.text.length, s.summary]), [[undefined, undefined, undefined, 0, "Orders: 42"], [undefined, undefined, undefined, 300, undefined]]);
  assert.deepEqual(old.messages, [{ role: "user", content: [{ type: "text", text: "hello" }] }, { role: "assistant", content: "hi" }]);
  assert.deepEqual([old.turns[0].answer, old.turns[0].reasoning.length], ["a", 50], "answers and reasoning stay");
  assert.ok(old.updated < Date.now() - 199 * DAY, "the workspace keeps its age");
  const recent = await stored(page, "new");
  assert.equal(recent.sources[0].image.url, URL1000);
  assert.equal(await page.evaluate(async () => (await storeHistory("get", "new")).sources[1].pdfBlob.size), 400);
});

// README, Library & storage: usage is split by type and old images are cleaned up. A recaptured full-page capture keeps the screens
// of the capture before it (previous.tiles), and they are images like any other
test("the screens of a previous full-page capture count as images and go with Remove images and files", async t => {
  const page = await openPanel(t);
  await page.evaluate(async url => {
    const source = { id: "p-a", ref: "S1", title: "Long page", kind: "capture", url: "https://example.test/long", text: "Long page text.", status: "ready",
      previous: { image: { url }, text: "Earlier text.", tiles: [{ url }, { url }, { url }] } };
    await storeHistory("put", { id: "prev", title: "Recaptured", updated: Date.now() - 200 * 86400000, model: "m", count: 1, revision: 1, draft: "", copyLog: [], attachments: [], messages: [], turns: [], sources: [source] });
  }, URL1000);
  await open(page);
  assert.equal((await page.evaluate(() => storageUsage())).images, 4000, "the earlier screenshot and its three screens, 1,000 characters each");
  await offer(page, "#btnCleanImages");
  assert.match(await page.locator("#cleanupStatus").textContent(), /^Remove images and files from 1 workspace older than 90 days\? That frees about 3\.9 KB\./);
  await page.locator("#btnCleanupConfirm").click();
  await page.waitForFunction(() => document.getElementById("cleanupStatus").textContent.startsWith("Removed"));
  const [source] = (await stored(page, "prev")).sources;
  assert.deepEqual([source.previous, source.text, (await page.evaluate(() => storageUsage())).images], [undefined, "Long page text.", 0]);
});

test("Remove saved reasoning strips it from every workspace", async t => {
  const page = await openPanel(t);
  await seedHeavy(page);
  await open(page);
  await offer(page, "#btnCleanReasoning");
  assert.match(await page.locator("#cleanupStatus").textContent(), /^Remove saved reasoning from 2 workspaces\?/);
  await page.locator("#btnCleanupConfirm").click();
  await page.waitForFunction(() => document.getElementById("cleanupStatus").textContent.startsWith("Removed"));
  for (const id of ["old", "new"]) assert.deepEqual((await stored(page, id)).turns, [{ question: "q", content: "q", answer: "a" }]);
  for (const id of ["old", "new"]) assert.deepEqual((await stored(page, id)).sources.map(source => "reasoning" in source), [false, false]);
});

test("Delete workspaces removes old ones from History and the library, after a confirmation", async t => {
  const page = await openPanel(t);
  await seedHeavy(page);
  await page.evaluate(() => libraryRebuild());
  await open(page);
  await page.locator("#cleanupAge").selectOption("180");
  await offer(page, "#btnCleanWorkspaces");
  assert.match(await page.locator("#cleanupStatus").textContent(), /^Delete 1 workspace older than 180 days\?/);
  await page.locator("#btnCleanupConfirm").click();
  await page.waitForFunction(() => document.getElementById("cleanupStatus").textContent.startsWith("Deleted"));
  assert.deepEqual(await page.evaluate(() => storeHistory("getAll").then(all => all.map(e => e.id))), ["new"]);
  assert.deepEqual(await page.evaluate(() => [...libraryDocs.keys()].filter(d => d.startsWith("old:"))), []);
  await page.locator("#cleanupAge").selectOption("30");
  await offer(page, "#btnCleanWorkspaces");
  assert.equal(await page.locator("#cleanupStatus").textContent(), "No workspaces are older than 30 days.");
  assert.equal(await page.locator("#btnCleanupConfirm").isVisible(), false);
});

// "Delete workspaces older than…" says it cannot be undone: the open workspace among them is gone too, and a keystroke does not save it again
test("Delete workspaces with the old one open starts a new workspace that nothing brings back", async t => {
  const page = await openPanel(t);
  await seedHeavy(page);
  await page.evaluate(() => restoreConversation("old"));
  await open(page);
  await page.locator("#cleanupAge").selectOption("180");
  await offer(page, "#btnCleanWorkspaces");
  await page.locator("#btnCleanupConfirm").click();
  await page.waitForFunction(() => document.getElementById("cleanupStatus").textContent.startsWith("Deleted"));
  await page.locator("#btnBack").click();
  await page.locator("#chatInput").fill("a draft typed afterwards");
  await page.waitForTimeout(600); // the draft is saved 300 ms after the last keystroke
  await page.evaluate(() => historyWrites);
  assert.deepEqual(await page.evaluate(() => storeHistory("getAll").then(all => all.map(e => e.title).sort())), ["Recent workspace", "a draft typed afterwards"]);
  assert.deepEqual(await page.evaluate(() => [workspace.sources.length, conversationTurns.length, document.querySelectorAll("#thread .turn").length]), [0, 0, 0]);
});
