const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The At chip against a real video: colors.webm is red for 0-2 s, green 2-4, blue 4-6 and yellow 6-8 (tests/fixtures/media/make-colors.cjs).
const VIDEO = readFileSync(resolve(__dirname, "../fixtures/media/colors.webm"));
const PAGE = '<!doctype html><title>Colors</title><body style="margin:0"><video id="v" src="/colors.webm" muted controls width="640" height="360"></video>';

test("At with the frame reads the real player: the time, a frame of that instant, and a question carries both to the model", async t => {
  const requests = [];
  const site = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("Content-Type", "text/event-stream");
      return res.end('data: {"choices":[{"delta":{"content":"It is yellow [0:06]."}}]}\n\ndata: [DONE]\n\n');
    }
    if (path === "/colors.webm") {
      const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
      const start = range ? +range[1] : 0, end = range && range[2] ? +range[2] : VIDEO.length - 1;
      res.writeHead(range ? 206 : 200, { "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Length": end - start + 1, ...(range && { "Content-Range": `bytes ${start}-${end}/${VIDEO.length}` }) });
      return res.end(VIDEO.subarray(start, end + 1));
    }
    res.setHeader("Content-Type", "text/html");
    res.end(PAGE);
  });
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const origin = `http://127.0.0.1:${site.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), origin);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  const page = await context.newPage();
  await page.goto(origin + "/video.html");
  await page.waitForFunction(() => document.getElementById("v").readyState >= 2);
  await page.evaluate(() => { const v = document.getElementById("v"); v.currentTime = 6.5; v.pause(); });
  await page.waitForFunction(() => document.getElementById("v").currentTime === 6.5);
  // the panel is a tab here, where the real one is a side panel: the active tab of the window is the video's
  const tabId = await panel.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, origin + "/video.html");
  await panel.evaluate(([id, url]) => {
    window.currentTab = () => chrome.tabs.get(id);
    workspace.id = "w"; chatMessages = [{ role: "assistant", content: "hi" }];
    workspace.sources = [{ id: "a", ref: "S1", kind: "video", title: "Colors", url, status: "ready", langName: "English", text: "[0:00] The screen is red. Now it is green. Blue comes next. Last, yellow.", media: { site: "html5", duration: 8 } }];
    return refreshMoment();
  }, [tabId, origin + "/video.html"]);
  assert.equal(await panel.locator("#momentRow").isVisible(), true);
  await panel.locator("#btnMoment").click();
  await panel.waitForFunction(() => atMoment);
  await panel.locator("#momentFrame").check();
  await panel.waitForFunction(() => atMoment.frame);
  assert.equal(await panel.locator("#momentLabel").textContent(), "At 0:06");
  assert.equal(await page.evaluate(() => [document.getElementById("v").currentTime, document.getElementById("v").paused].join()), "6.5,true", "the video was not moved");
  await panel.locator("#chatInput").fill("What color is it?");
  await panel.locator("#btnSend").click();
  await panel.waitForFunction(() => !aborter && workspace.sources.length === 2);
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  const content = requests[0].messages.at(-1).content;
  assert.equal(content[0].text, "What color is it?\n\n--- attached file [S2]: Colors · at 0:06 ---\nPlaying at 0:06.\n\n[0:00] The screen is red. Now it is green. Blue comes next. Last, yellow.");
  const [r, g, b] = await panel.evaluate(async url => {
    const bitmap = await createImageBitmap(await (await fetch(url)).blob()), canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1; canvas.getContext("2d").drawImage(bitmap, 80, 45, 1, 1, 0, 0, 1, 1);
    return [...canvas.getContext("2d").getImageData(0, 0, 1, 1).data];
  }, content.find(p => p.type === "image_url").image_url.url);
  assert.ok(r > 180 && g > 180 && b < 40, `the frame sent to the model is yellow: ${r},${g},${b}`);
  assert.equal(await panel.locator("#thread .timestamp").count(), 1, "the answer's [0:06] plays the video");
});
