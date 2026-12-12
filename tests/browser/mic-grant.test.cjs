const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPage } = require("./harness.cjs");

// mic-grant.html, the tab the panel opens when the side panel cannot show the microphone prompt. getUserMedia and the extension APIs are stubs
// that record what the page asks of them (window.grantLog); window.grantMode says how getUserMedia answers: allow, blocked, none, other or pending.
const stubs = mode => `
  window.grantMode = ${JSON.stringify(mode)}; window.grantLog = [];
  navigator.mediaDevices.getUserMedia = async constraints => {
    grantLog.push(["ask", JSON.stringify(constraints)]);
    if (grantMode === "pending") return new Promise(() => {});
    if (grantMode === "blocked") throw new DOMException("Permission denied", "NotAllowedError");
    if (grantMode === "none") throw new DOMException("Requested device not found", "NotFoundError");
    if (grantMode === "other") throw new DOMException("Could not start audio source", "NotReadableError");
    return { getTracks: () => [{ stop: () => grantLog.push(["stop"]) }] };
  };
  window.chrome = { runtime: { sendMessage: async message => { grantLog.push(["message", message.cmd]); } }, tabs: { getCurrent: async () => ({ id: 7 }), remove: id => grantLog.push(["remove", id]) } };`;
const status = page => page.locator("#grantStatus").textContent();

test("the page asks as soon as it opens, lets go of the microphone, tells the panel and closes its own tab", async t => {
  const page = await openPage(t, "/src/background/mic-grant.html", { init: stubs("allow") });
  await page.waitForFunction(() => grantLog.length >= 4);
  assert.deepEqual(await page.evaluate(() => grantLog), [["ask", '{"audio":true}'], ["stop"], ["message", "micGranted"], ["remove", 7]]);
  assert.equal(await status(page), "The microphone is allowed. You can close this tab.");
});

test("a block says where to allow it, and the button asks again", async t => {
  const page = await openPage(t, "/src/background/mic-grant.html", { init: stubs("blocked") });
  await page.waitForFunction(() => document.getElementById("grantStatus").textContent !== "");
  assert.equal(await status(page), "The microphone is blocked for Knowledge Wizard. Allow it in the browser's site permissions for this page, then press the button again.");
  assert.deepEqual(await page.evaluate(() => grantLog.map(entry => entry[0])), ["ask"], "the panel is told nothing");
  await page.evaluate(() => { grantMode = "allow"; });
  await page.getByRole("button", { name: "Allow the microphone" }).click();
  await page.waitForFunction(() => grantLog.some(entry => entry[0] === "remove"));
  assert.equal(await status(page), "The microphone is allowed. You can close this tab.");
});

test("no microphone, or one that cannot be opened, is said as it is", async t => {
  const none = await openPage(t, "/src/background/mic-grant.html", { init: stubs("none") });
  await none.waitForFunction(() => document.getElementById("grantStatus").textContent !== "");
  assert.equal(await status(none), "No microphone was found.");
  const other = await openPage(t, "/src/background/mic-grant.html", { init: stubs("other") });
  await other.waitForFunction(() => document.getElementById("grantStatus").textContent !== "");
  assert.equal(await status(other), "Could not start audio source");
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`the page passes axe at ${width}px in the ${theme} theme, waiting for the prompt and after a block`, async t => {
  const page = await openPage(t, "/src/background/mic-grant.html", { width, height, init: stubs("pending") });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, help: v.help, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(await violations(), [], "waiting for the prompt");
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/mic-grant-${width}-${theme}.png` });
  await page.evaluate(() => { grantMode = "blocked"; });
  await page.getByRole("button", { name: "Allow the microphone" }).click();
  await page.waitForFunction(() => document.getElementById("grantStatus").textContent !== "");
  assert.deepEqual(await violations(), [], "after a block");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/mic-grant-blocked-${width}-${theme}.png` });
});
