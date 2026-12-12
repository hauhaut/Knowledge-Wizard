const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

// The installed extension in Chromium transcribing recordings through a fake OpenAI-style endpoint that answers with whisper.cpp's
// recorded reply: a file, the address of a file, and a tab that shows a file.
const reply = readFileSync(resolve(__dirname, "../fixtures/media/whisper-cpp-jfk.verbose.json"));
const CLIP = (() => { // 11 s of 16 kHz mono PCM16, a quiet 220 Hz tone
  const frames = 11 * 16000, out = Buffer.alloc(44 + frames * 2);
  out.write("RIFF", 0); out.writeUInt32LE(out.length - 8, 4); out.write("WAVEfmt ", 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(16000, 24); out.writeUInt32LE(32000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(frames * 2, 40);
  for (let i = 0; i < frames; i++) out.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 220 * i / 16000) * 3000), 44 + i * 2);
  return out;
})();

async function launch(t) {
  const posts = [], requests = [];
  const site = createServer(async (req, res) => {
    const path = req.url.split("?")[0], chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (path === "/v1/chat/completions") { requests.push(JSON.parse(Buffer.concat(chunks).toString())); res.setHeader("Content-Type", "text/event-stream"); return res.end('data: {"choices":[{"delta":{"content":"Summary"}}]}\n\ndata: [DONE]\n\n'); }
    if (path === "/v1/audio/transcriptions") { posts.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.setHeader("Content-Type", "application/json"); return res.end(reply); }
    if (path === "/talk.wav") { res.setHeader("Content-Type", "audio/wav"); return res.end(CLIP); }
    res.setHeader("Content-Type", "text/html"); res.end("<!doctype html><title>page</title>");
  });
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const origin = `http://127.0.0.1:${site.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(([endpoint, base]) => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off", audio: { preset: "", base, model: "whisper-test", language: "en" } }), [origin, origin + "/v1"]);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await panel.evaluate(() => saveSecret("audio", "k-test")); // the upgrade of 0.9.3 settings on first load resets secrets, so the key is saved after it
  return { context, panel, origin, posts, requests };
}
const SAID = "[0:00] And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country.";

test("a file is decoded in the extension, posted with the settings and key, and read back as a source", async t => {
  const { panel, posts } = await launch(t);
  const source = await panel.evaluate(async base64 => readAttachment(new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], "speech.wav", { type: "audio/wav" }), new AbortController().signal), CLIP.toString("base64"));
  assert.deepEqual([source.kind, source.text, source.media, source.transcript.model], ["audio", SAID, { site: "file", duration: 11 }, "whisper-test"]);
  const [{ headers, body }] = posts, text = body.toString("latin1");
  assert.equal(headers.authorization, "Bearer k-test");
  for (const part of ['name="model"\r\n\r\nwhisper-test', 'name="response_format"\r\n\r\nverbose_json', 'name="language"\r\n\r\nen', 'filename="audio.wav"']) assert.ok(text.includes(part), part);
  assert.equal(body.length > 44 + 11 * 32000, true, "11 s of 16 kHz 16-bit audio went up");
});

test("the address of a recording is downloaded and transcribed, and a tab on that address is too", async t => {
  const { context, panel, origin, posts } = await launch(t);
  const viaFetch = await panel.evaluate(url => fetchSource(url, new AbortController().signal).then(s => [s.kind, s.title, s.fetchedVia, s.text, s.media]), origin + "/talk.wav");
  assert.deepEqual(viaFetch, ["audio", "talk.wav", "fetch", SAID, { site: "url", duration: 11 }]);
  const tab = await context.newPage();
  await tab.goto(origin + "/talk.wav");
  await panel.bringToFront();
  const viaTab = await panel.evaluate(async url => extract("auto", (await chrome.tabs.query({ url }))[0].id, new AbortController().signal).then(s => [s.kind, s.fetchedVia, s.text, s.url]), origin + "/talk.wav");
  assert.deepEqual(viaTab, ["audio", "tab", SAID, origin + "/talk.wav"]);
  assert.equal(posts.length, 2);
});

test("a recording added to a question is transcribed when it is asked, and the answer comes with the transcript in the prompt", async t => {
  const { panel, requests } = await launch(t);
  await panel.evaluate(base64 => addFiles([new File([Uint8Array.from(atob(base64), c => c.charCodeAt(0))], "speech.wav", { type: "audio/wav" })]), CLIP.toString("base64"));
  await panel.locator("#chatInput").fill("What is the listener asked to do?");
  await panel.locator("#btnSend").click();
  await panel.waitForFunction(() => !aborter && workspace.sources[0]?.status === "loaded");
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.ok(requests[0].messages[1].content.includes(SAID));
  await panel.locator("#tabSources").click();
  assert.match(await panel.locator("#sourceList .video-tools .hint").textContent(), /^Transcribed by whisper-test at 127\.0\.0\.1:\d+ · the audio stayed on this network$/);
});
