const { test } = require("node:test");
const assert = require("node:assert/strict");
const src = require("../src.cjs");
const { openPage, openPanel } = require("./harness.cjs");

// Full-page capture: viewport-high screenshots from the top, two captures a second at most, fixed and sticky elements shown once.
// The panel here has a tab of `documentHeight` CSS pixels in a viewport of width x height; every capture is a flat colour of its own.
async function openCapturePanel(t, { width = 800, height = 600, documentHeight = 1900 } = {}) {
  const page = await openPanel(t);
  await page.evaluate(({ width, height, documentHeight }) => {
    window.testLayout = { width, height, scale: 1, scrollX: 0, scrollY: 0, documentWidth: width, documentHeight, anchors: [] };
    window.captureSteps = [];
    const execute = chrome.scripting.executeScript;
    chrome.scripting.executeScript = async args => {
      if (args.func?.name === "injScroll") {
        const [y, hideFixed] = args.args;
        captureSteps.push(["scroll", y, hideFixed]);
        return [{ result: { scrollY: Math.min(y, testLayout.documentHeight - testLayout.height), documentHeight: testLayout.documentHeight } }];
      }
      if (args.func?.name === "injRestore") { captureSteps.push(["restore", ...args.args]); return [{ result: true }]; }
      return execute(args);
    };
    let shot = 0;
    chrome.tabs.captureVisibleTab = async () => {
      captureSteps.push(["capture", Date.now()]);
      const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d"); ctx.fillStyle = `hsl(${++shot * 50} 70% 45%)`; ctx.fillRect(0, 0, width, height);
      return canvas.toDataURL("image/png");
    };
  }, { width, height, documentHeight });
  return page;
}
const capture = (page, full = true) => page.evaluate(async full => {
  const source = await capturePage(1, new AbortController().signal, full);
  return { tiles: source.tiles?.map(tile => [tile.width, tile.height]), tilesTotal: source.tilesTotal, image: [source.image.width, source.image.height], sameFirst: source.tiles ? source.tiles[0].url === source.image.url : null, kind: source.kind };
}, full);
const steps = page => page.evaluate(() => captureSteps.map(([name, ...rest]) => name === "capture" ? [name] : [name, ...rest]));

test("a full-page capture scrolls from the top in viewport steps, crops the overlap of the last screen and restores the page", async t => {
  const page = await openCapturePanel(t, { documentHeight: 1900 });
  const source = await capture(page);
  assert.deepEqual(source, { tiles: [[800, 600], [800, 600], [800, 600], [800, 100]], tilesTotal: 4, image: [800, 600], sameFirst: true, kind: "capture" });
  // from the second screen on, the same scroll runs again right before the screenshot, to hide what became fixed meanwhile
  assert.deepEqual(await steps(page), [["scroll", 0, false], ["capture"], ["scroll", 600, true], ["scroll", 600, true], ["capture"], ["scroll", 1200, true], ["scroll", 1200, true], ["capture"],
    ["scroll", 1300, true], ["scroll", 1300, true], ["capture"], ["restore", 0, 0]]);
});

test("captures are at least half a second apart, so the browser's two-a-second limit is never reached", async t => {
  const page = await openCapturePanel(t, { documentHeight: 1800 });
  await capture(page);
  const times = await page.evaluate(() => captureSteps.filter(s => s[0] === "capture").map(s => s[1]));
  assert.equal(times.length, 3);
  for (let i = 1; i < times.length; i++) assert.ok(times[i] - times[i - 1] >= 550, `gap ${times[i] - times[i - 1]} ms`);
});

test("a long page stops at eight screenshots and says how many screens it has", async t => {
  const page = await openCapturePanel(t, { documentHeight: 12000 });
  const source = await capture(page);
  assert.equal(source.tiles.length, 8);
  assert.equal(source.tilesTotal, 20);
  assert.deepEqual([...new Set((await steps(page)).filter(s => s[0] === "scroll").map(s => s[1]))], [0, 600, 1200, 1800, 2400, 3000, 3600, 4200]);
});

test("a page that fits one screen, or a plain capture, is a single image without tiles", async t => {
  const page = await openCapturePanel(t, { documentHeight: 600 });
  assert.deepEqual(await capture(page), { tiles: undefined, tilesTotal: undefined, image: [800, 600], sameFirst: null, kind: "capture" });
  assert.deepEqual((await steps(page)).filter(s => s[0] !== "capture"), []);
  const tall = await openCapturePanel(t, { documentHeight: 1900 });
  assert.equal((await capture(tall, false)).tiles, undefined);
  assert.deepEqual((await steps(tall)).filter(s => s[0] !== "capture"), []);
});

test("the page is restored when the tab changes, the layout moves or the user stops mid-capture", async t => {
  const page = await openCapturePanel(t, { documentHeight: 1900 });
  const outcomes = await page.evaluate(async () => {
    const results = [], capturing = chrome.tabs.captureVisibleTab;
    const run = async (name, fail) => {
      captureSteps.length = 0; testLayout.documentHeight = 1900; testTabs[0].active = true;
      const controller = new AbortController();
      chrome.tabs.captureVisibleTab = async () => { const shot = await capturing(); if (captureSteps.filter(s => s[0] === "capture").length === 2) fail(controller); return shot; };
      try { await capturePage(1, controller.signal, true); results.push([name, "finished"]); }
      catch (e) { results.push([name, e.name === "AbortError" ? "AbortError" : e.message, captureSteps.at(-1)[0], captureSteps.filter(s => s[0] === "capture").length]); }
      chrome.tabs.captureVisibleTab = capturing; testTabs[0].active = true;
    };
    await run("tab", () => { testTabs[0].active = false; testTabs[1].active = true; });
    testTabs[1].active = false;
    await run("layout", () => { testLayout.documentHeight = 2500; });
    await run("stop", controller => controller.abort());
    return results;
  });
  assert.deepEqual(outcomes, [
    ["tab", "The active tab or page changed. Keep the source tab visible and retry the capture.", "restore", 2],
    ["layout", "The page layout or scroll position changed during capture. Keep it still and retry.", "restore", 4],
    ["stop", "AbortError", "restore", 2],
  ]);
});

test("the capture button takes a full page when asked, and the model gets every screenshot in order", async t => {
  const page = await openCapturePanel(t, { documentHeight: 1900 });
  await page.locator("#tabSources").click();
  await page.locator("#fullPage").check();
  await page.locator("#btnCapture").click();
  await page.waitForFunction(() => workspace.sources.length === 1 && !aborter);
  assert.match(await page.locator(".source-status .hint").first().textContent(), /Full page in 4 screenshots/);
  await page.evaluate(async () => { document.getElementById("chatInput").value = "Read the whole page"; await sendFollowUp(); });
  const parts = await page.evaluate(() => testRequests.at(-1).body.messages[1].content);
  assert.deepEqual(parts.filter(p => p.type === "text").slice(1).map(p => p.text.replace(/ pixels; captured .*/, " pixels")), [
    "Image [S1] Document 1 · screenshot 1 of 4: 800 × 600 pixels", "Image [S1] Document 1 · screenshot 2 of 4: 800 × 600 pixels",
    "Image [S1] Document 1 · screenshot 3 of 4: 800 × 600 pixels", "Image [S1] Document 1 · screenshot 4 of 4: 800 × 100 pixels",
  ]);
  assert.equal(parts.filter(p => p.type === "image_url").length, 4);
});

test("a long page is labelled with how many screens it has, so a model knows it saw the top", async t => {
  const page = await openCapturePanel(t, { documentHeight: 12000 });
  await page.evaluate(async () => { workspace.multi = true; workspace.sources.push({ ...(await capturePage(1, new AbortController().signal, true)), id: "s", ref: "S1", status: "loaded" }); });
  const labels = await page.evaluate(() => sourceImages(workspace.sources).map(s => s.title));
  assert.equal(labels.length, 8);
  assert.equal(labels[7], "Document 1 · screenshot 8 of 20");
  assert.match(await page.evaluate(() => { renderSources(); return document.querySelector(".source-status .hint").textContent; }), /First 8 of 20 screens as screenshots/);
});

// README: "Compare previous and current captures includes both snapshots for that question". A full page is several screens, so the
// previous capture goes screen by screen as the current one does, and a workspace file keeps them
test("comparing a recaptured full page sends every screen of the previous capture and of the current one", async t => {
  const page = await openCapturePanel(t, { documentHeight: 1900 });
  const titles = await page.evaluate(async () => {
    workspace.multi = true;
    workspace.sources.push({ ...(await capturePage(1, new AbortController().signal, true)), id: "s", ref: "S1", status: "loaded" });
    Object.assign(workspace.sources[0], await recaptureSource(workspace.sources[0], new AbortController().signal), { compare: true });
    return sourceImages(workspace.sources).map(s => s.title);
  });
  assert.deepEqual(titles, [1, 2, 3, 4].map(n => `Previous snapshot: Document 1 · screenshot ${n} of 4`).concat([1, 2, 3, 4].map(n => `Current snapshot: Document 1 · screenshot ${n} of 4`)));
  const packed = await page.evaluate(async () => ({ format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) }));
  await page.evaluate(data => importWorkspace(JSON.stringify(data)), packed);
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].previous.tiles.length, workspace.sources[0].previous.tilesTotal]), [4, 4]);
  const bad = structuredClone(packed);
  bad.workspace.sources[0].previous.tiles[1].url = "https://example.test/untrusted-image.png";
  assert.equal(await page.evaluate(data => importWorkspace(JSON.stringify(data)).then(() => "imported", e => e.message), bad), "Invalid source image.");
});

// A page with a sticky header, a fixed footer and an absolutely positioned badge
async function openSticky(t) {
  const page = await openPage(t, "/tests/fixtures/pages/sticky.html", { width: 800, height: 640 });
  await page.addScriptTag({ path: src("vision.js") });
  return page;
}
const visibility = page => page.evaluate(() => ["head", "footer", "badge"].map(id => getComputedStyle(document.getElementById(id)).visibility));

test("scrolling hides fixed and sticky elements from the second screen on, and restoring puts everything back as it was", async t => {
  const page = await openSticky(t);
  const before = await page.evaluate(() => ["head", "footer", "badge"].map(id => document.getElementById(id).getAttribute("style")));
  assert.deepEqual(await page.evaluate(() => injScroll(0, false)), { scrollY: 0, documentHeight: 2620 });
  assert.deepEqual(await visibility(page), ["visible", "visible", "visible"]);
  assert.deepEqual(await page.evaluate(() => injScroll(640, true)), { scrollY: 640, documentHeight: 2620 });
  assert.deepEqual(await visibility(page), ["hidden", "hidden", "visible"], "only fixed and sticky elements are hidden");
  assert.deepEqual(await page.evaluate(() => injScroll(5000, true)), { scrollY: 1980, documentHeight: 2620 }, "the page clamps the scroll and reports where it ended up");
  await page.evaluate(() => injRestore(0, 123));
  assert.equal(await page.evaluate(() => scrollY), 123);
  assert.deepEqual(await visibility(page), ["visible", "visible", "visible"]);
  assert.deepEqual(await page.evaluate(() => ["head", "footer", "badge"].map(id => document.getElementById(id).getAttribute("style"))), before);
  assert.equal(await page.evaluate(() => document.querySelectorAll("[data-kw-style]").length), 0);
});

// README: "headers and fixed elements appear once". A header the page's own script makes fixed once the page has scrolled is not fixed yet
// when the screen is scrolled to, and is by the time it is photographed: it is hidden from that screen on, as one fixed from the start is
test("an element the page makes fixed once it scrolls is hidden on the screen where it became fixed", async t => {
  const page = await openSticky(t);
  await page.evaluate(() => {
    const late = document.createElement("div"); late.id = "late"; late.style.cssText = "height:40px;background:#c00;top:0"; document.body.prepend(late);
    addEventListener("scroll", () => { late.style.position = scrollY >= 100 ? "fixed" : "static"; });
  });
  const late = () => page.evaluate(() => { const s = getComputedStyle(document.getElementById("late")); return s.visibility + "/" + s.position; });
  await page.evaluate(() => injScroll(0, false));
  assert.equal(await late(), "visible/static");
  await page.evaluate(() => injScroll(640, true));
  assert.equal(await late(), "hidden/fixed");
  await page.evaluate(() => injRestore(0, 0));
  assert.match(await late(), /^visible\//);
});

// A scroll handler often waits (here 150 ms, a common throttle), so the header it makes fixed is still in the page's flow when the screen
// is scrolled to, and fixed by the time the screen is photographed, up to 0.6 s later: hidden then all the same, it appears once
test("a header the page makes fixed a moment after the scroll is hidden when each later screen is photographed", async t => {
  const page = await openSticky(t);
  const states = await page.evaluate(async () => {
    const late = document.createElement("div"); late.id = "late"; late.style.cssText = "height:40px;background:#c00;top:0"; document.body.prepend(late);
    let timer;
    addEventListener("scroll", () => { clearTimeout(timer); timer = setTimeout(() => { late.style.position = scrollY >= 100 ? "fixed" : "static"; }, 150); });
    // the panel's side, run in the page itself: its scripts in the tab, and a screenshot that notes how the header looks at that moment
    const states = [], canvas = document.createElement("canvas"); canvas.width = innerWidth; canvas.height = innerHeight;
    window.setPhase = () => {}; window.run = async (tabId, func, args) => func(...args);
    window.chrome = { tabs: { captureVisibleTab: async () => { const s = getComputedStyle(late); states.push(s.visibility + "/" + s.position); return canvas.toDataURL("image/png"); } } };
    await captureTiles({ id: 1, windowId: 1 }, { width: innerWidth, height: innerHeight, scrollX: 0, scrollY: 0, documentHeight: document.documentElement.scrollHeight }, new AbortController().signal, async () => {});
    return states;
  });
  assert.equal(states.length, 5);
  assert.deepEqual(states, ["visible/static", "hidden/fixed", "hidden/fixed", "hidden/fixed", "hidden/fixed"]);
});

test("hidden furniture keeps its place, so the page does not reflow while it is photographed", async t => {
  const page = await openSticky(t);
  const layout = () => page.evaluate(() => [document.documentElement.scrollHeight, document.querySelector(".band").getBoundingClientRect().top + scrollY]);
  const before = await layout();
  await page.evaluate(() => injScroll(640, true));
  assert.deepEqual(await layout(), before);
});

test("a full-page capture survives export and import, and an imported screenshot cannot point at a remote address", async t => {
  const page = await openCapturePanel(t, { documentHeight: 1900 });
  const packed = await page.evaluate(async () => {
    workspace.multi = true;
    workspace.sources.push({ ...(await capturePage(1, new AbortController().signal, true)), id: "s", ref: "S1", status: "loaded" });
    return { format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) };
  });
  await page.evaluate(data => importWorkspace(JSON.stringify(data)), packed);
  assert.deepEqual(await page.evaluate(() => [workspace.sources[0].tiles.map(tile => tile.height), workspace.sources[0].tilesTotal]), [[600, 600, 600, 100], 4]);
  const rejected = async change => {
    const bad = structuredClone(packed);
    change(bad.workspace.sources[0]);
    return page.evaluate(async data => { const before = workspace.id; try { await importWorkspace(JSON.stringify(data)); return false; } catch (e) { return workspace.id === before && e.message; } }, bad);
  };
  assert.equal(await rejected(source => { source.tiles[2].url = "https://example.test/untrusted-image.png"; }), "Invalid source image.");
  assert.equal(await rejected(source => { source.tiles = { length: 4 }; }), "Invalid screenshots.");
  assert.equal(await rejected(source => { source.tilesTotal = 2; }), "Invalid screenshots.");
  assert.equal(await rejected(source => { source.tiles = Array(9).fill(source.tiles[0]); source.tilesTotal = 9; }), "Invalid screenshots.");
});
