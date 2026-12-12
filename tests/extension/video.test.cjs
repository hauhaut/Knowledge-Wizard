const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The installed extension in Chromium against a local page with a <video>: colors.webm shows red for 0-2 s, green 2-4, blue 4-6 and
// yellow 6-8 (tests/fixtures/media/make-colors.cjs), so what a frame shows says which time it was taken at.
const VIDEO = readFileSync(resolve(__dirname, "../fixtures/media/colors.webm")), CUES = readFileSync(resolve(__dirname, "../fixtures/media/cues.vtt"));
const PAGE = `<!doctype html><title>Colors</title><body style="margin:0;background:#222"><video id="v" src="/colors.webm" muted controls width="640" height="360"></video>`;

function serve(handler) {
  const server = createServer(handler);
  return new Promise(resolve => server.listen(0, "127.0.0.1", () => resolve(server)));
}
// the video with Range support, as a media element needs it to seek
function sendVideo(req, res, headers = {}) {
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || "");
  if (!range) { res.writeHead(200, { "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Length": VIDEO.length, ...headers }); return res.end(VIDEO); }
  const start = +range[1], end = range[2] ? +range[2] : VIDEO.length - 1;
  res.writeHead(206, { "Content-Type": "video/webm", "Accept-Ranges": "bytes", "Content-Range": `bytes ${start}-${end}/${VIDEO.length}`, "Content-Length": end - start + 1, ...headers });
  res.end(VIDEO.subarray(start, end + 1));
}

async function launch(t, { pages = {} } = {}) {
  const requests = [];
  const site = await serve(async (req, res) => {
    const path = req.url.split("?")[0];
    if (path === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("Content-Type", "text/event-stream");
      return res.end('data: {"choices":[{"delta":{"content":"Summary"}}]}\n\ndata: [DONE]\n\n');
    }
    if (path === "/colors.webm") return sendVideo(req, res);
    if (path === "/cues.vtt") { res.setHeader("Content-Type", "text/vtt"); return res.end(CUES); }
    res.setHeader("Content-Type", "text/html");
    res.end(pages[path] || PAGE);
  });
  t.after(() => { site.close(); site.closeAllConnections(); });
  const origin = `http://127.0.0.1:${site.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--autoplay-policy=no-user-gesture-required"] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), origin);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  return { context, panel, origin, requests, worker };
}

// A video page in its own tab, with the video ready to play
async function openVideoPage(context, origin, path = "/video.html") {
  const page = await context.newPage();
  await page.goto(origin + path);
  await page.waitForFunction(() => document.getElementById("v").readyState >= 2);
  return page;
}

test("a timestamp chip plays the video in its tab from that time and brings the tab forward", async t => {
  const { context, panel, origin } = await launch(t);
  const page = await openVideoPage(context, origin);
  await panel.bringToFront();
  await panel.evaluate(url => {
    workspace.sources = [{ id: "a", ref: "S1", kind: "video", title: "Colors", url, status: "ready", text: "[0:00] x", media: { site: "html5", duration: 8 } }];
    const answer = document.createElement("div"); answer.id = "answer"; document.body.append(answer);
    renderMarkdown(answer, "Blue starts at [0:04], and [0:06-0:08] is yellow.", { final: true });
  }, origin + "/video.html");
  assert.equal(await panel.locator("#answer button.timestamp").count(), 2);
  await panel.locator("#answer button.timestamp").nth(1).click();
  await page.waitForFunction(() => !document.getElementById("v").paused && document.getElementById("v").currentTime >= 6);
  assert.equal(await panel.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].url.endsWith("/video.html")), true, "the video's tab is the active one");
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  await page.evaluate(() => document.getElementById("v").pause());
  await panel.locator("#answer button.timestamp").first().click();
  await page.waitForFunction(() => { const v = document.getElementById("v"); return v.currentTime >= 4 && v.currentTime < 5.5; });
});

// pixel (x, y) of an image, as [r, g, b]
const pixel = (panel, image, x, y) => panel.evaluate(async ([url, x, y]) => {
  const bitmap = await createImageBitmap(await (await fetch(url)).blob()), canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  const ctx = canvas.getContext("2d"); ctx.drawImage(bitmap, x, y, 1, 1, 0, 0, 1, 1); bitmap.close();
  return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
}, [image.url, x, y]);
// VP8 is lossy: a solid color comes back within a few levels
const RED = [204, 0, 0], GREEN = [0, 136, 0], BLUE = [0, 0, 204], YELLOW = [204, 204, 0];
const near = (actual, expected) => assert.ok(actual.every((v, i) => Math.abs(v - expected[i]) <= 16), `${actual} is not near ${expected}`);
// a screenshot shows the video as the compositor converts it, which moves saturated colors further (red 204,0,0 came back 199,27,0): the palette color it is closest to
const closest = rgb => Object.entries({ red: RED, green: GREEN, blue: BLUE, yellow: YELLOW }).map(([name, c]) => [name, Math.hypot(...c.map((v, i) => v - rgb[i]))]).sort((a, b) => a[1] - b[1])[0][0];
const takeFrames = (panel, url, times) => panel.evaluate(async ([url, times]) => {
  const [tab] = await chrome.tabs.query({ url });
  return captureFrames(tab, times, new AbortController().signal);
}, [url, times]);

test("key frames show what the video shows at the times they were taken, and the video is left where it was", async t => {
  const { context, panel, origin } = await launch(t);
  const page = await openVideoPage(context, origin);
  await page.evaluate(() => { const v = document.getElementById("v"); v.currentTime = 2.5; v.pause(); });
  await panel.bringToFront();
  const frames = await takeFrames(panel, origin + "/video.html", [1, 3, 5, 7]);
  assert.deepEqual(frames.map(f => f.at), [1, 3, 5, 7]);
  for (const [frame, color] of frames.map((f, i) => [f, [RED, GREEN, BLUE, YELLOW][i]])) {
    assert.deepEqual([frame.image.width, frame.image.height], [160, 90]);
    near(await pixel(panel, frame.image, 80, 45), color);
  }
  assert.deepEqual(await page.evaluate(() => [Math.round(document.getElementById("v").currentTime * 10) / 10, document.getElementById("v").paused]), [2.5, true]);
  await page.evaluate(() => document.getElementById("v").play());
  await takeFrames(panel, origin + "/video.html", [6]);
  assert.equal(await page.evaluate(() => document.getElementById("v").paused), false, "a video that was playing plays again");
});

test("a video from another origin taints the canvas, so its frames are cropped from a screenshot of the tab, which is put back after", async t => {
  const other = await serve((req, res) => sendVideo(req, res)); // answers without CORS headers
  t.after(() => { other.close(); other.closeAllConnections(); });
  const { context, panel, origin } = await launch(t, { pages: { "/cross.html": PAGE.replace('src="/colors.webm"', `src="http://127.0.0.1:${other.address().port}/colors.webm"`) } });
  const page = await openVideoPage(context, origin, "/cross.html");
  await page.evaluate(() => document.getElementById("v").pause());
  await panel.bringToFront();
  const frames = await takeFrames(panel, origin + "/cross.html", [1, 5]);
  assert.equal(await page.evaluate(() => { try { const c = document.createElement("canvas"); c.getContext("2d").drawImage(document.getElementById("v"), 0, 0); c.toDataURL(); return "clean"; } catch (e) { return e.name; } }), "SecurityError", "the page really is tainted");
  assert.deepEqual(frames.map(f => [f.image.width, f.image.height, f.image.url.slice(0, 22)]), [[640, 360, "data:image/png;base64,"], [640, 360, "data:image/png;base64,"]], "the element's box on a 1x screenshot");
  assert.deepEqual([closest(await pixel(panel, frames[0].image, 320, 180)), closest(await pixel(panel, frames[1].image, 320, 180))], ["red", "blue"], "the video was at 1 s (red) and 5 s (blue)");
  assert.equal(await panel.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0].url.startsWith("chrome-extension://")), true, "the tab that was in front is in front again");
});

// ---------- <track> cues ----------
// cues.vtt says: 0.5-1.9 "The screen is <b>red</b>.", 2.0-3.9 "Now it is green &amp; calm.", 4.0-5.9 "<v Narrator>Blue comes next.</v>", 6.0-7.9 "Last, yellow."
// Each gap is 0.1 s and the whole is 7.4 s, so the four cues are one paragraph that starts at 0.5 s, shown as 0:00.
const CAPTIONS = "[0:00] The screen is red. Now it is green & calm. Blue comes next. Last, yellow.";
const withTrack = (attributes, src = "/cues.vtt") => PAGE.replace("</video>", `<track kind="captions" srclang="en" label="English" src="${src}" ${attributes}></video>`);
const tabId = (panel, url) => panel.evaluate(async url => (await chrome.tabs.query({ url }))[0].id, url);
const extractTab = async (panel, url) => panel.evaluate(id => extract("auto", id, new AbortController().signal), await tabId(panel, url));

test("a page whose video has a caption track gives the captions as the source, and the page's track is left as it was", async t => {
  const { context, panel, origin } = await launch(t, { pages: { "/shown.html": withTrack("default"), "/hidden.html": withTrack("") } });
  for (const [path, mode] of [["/shown.html", "showing"], ["/hidden.html", "disabled"]]) {
    const page = await openVideoPage(context, origin, path);
    const source = await extractTab(panel, origin + path);
    assert.deepEqual([source.kind, source.title, source.lang, source.langName, source.text, source.media.site], ["video", "Colors", "en", "English", CAPTIONS, "html5"], path);
    assert.ok(Math.abs(source.media.duration - 8) < 0.01, "the duration is the video's");
    assert.equal(await page.evaluate(() => document.getElementById("v").textTracks[0].mode), mode, "the page's own caption setting is untouched");
  }
});

test("a track file from another origin, which the page cannot read, is read by the extension", async t => {
  const other = await serve((req, res) => { res.setHeader("Content-Type", "text/vtt"); res.end(CUES); }); // no CORS headers
  t.after(() => { other.close(); other.closeAllConnections(); });
  const { context, panel, origin } = await launch(t, { pages: { "/cross.html": withTrack("default", `http://127.0.0.1:${other.address().port}/cues.vtt`) } });
  const page = await openVideoPage(context, origin, "/cross.html");
  assert.equal(await page.evaluate(() => new Promise(resolve => setTimeout(() => resolve(document.getElementById("v").textTracks[0].cues?.length || 0), 500))), 0, "the page really cannot load it");
  assert.equal((await extractTab(panel, origin + "/cross.html")).text, CAPTIONS);
});

test("an article with a captioned video keeps its text and gains the captions below it, and a summary carries both to the model", async t => {
  const article = `<article><h1>Colors explained</h1><p>${"The video below walks through four colors one after the other. ".repeat(6)}</p></article>`;
  const { context, panel, origin, requests } = await launch(t, { pages: { "/article.html": withTrack("default").replace("<video", article + "<video") } });
  await openVideoPage(context, origin, "/article.html");
  const source = await extractTab(panel, origin + "/article.html");
  assert.equal(source.kind, "article");
  assert.match(source.text, /^## Colors explained\n\nThe video below walks through four colors[^]*\n\n## Video captions \(English\)\n\n\[0:00\] The screen is red\. [^]*Last, yellow\.$/);
  assert.deepEqual([source.media.site, source.lang], ["html5", "en"]);
  await panel.evaluate(async id => { await summarize("auto", id); }, await tabId(panel, origin + "/article.html"));
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.match(requests[0].messages[1].content, /## Video captions \(English\)\n\n\[0:00\] The screen is red\./);
  assert.match(requests[0].messages[1].content, /Cite moments of this article as \[m:ss\]\./);
});

test("a page with a video but no caption track is read as the page it is", async t => {
  const { context, panel, origin } = await launch(t, { pages: { "/plain.html": `<!doctype html><title>Plain</title><article><h1>Plain page</h1><p>${"A page about something else entirely, with a video that has no captions. ".repeat(6)}</p></article>` + `<video id="v" src="/colors.webm" muted></video>` } });
  await openVideoPage(context, origin, "/plain.html");
  const source = await extractTab(panel, origin + "/plain.html");
  assert.deepEqual([source.kind, source.media, source.text.includes("## Video captions")], ["article", undefined, false]);
});
