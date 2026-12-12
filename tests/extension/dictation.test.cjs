const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join, resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");
const { wav } = require("../browser/voice-util.cjs");

// Dictation in the installed extension, with Chromium's fake microphone: --use-fake-device-for-media-stream gives getUserMedia a device,
// --use-file-for-fake-audio-capture makes the device play a file (a 440 Hz tone at amplitude 3000, 48 kHz mono 16-bit), and
// --use-fake-ui-for-media-stream accepts the permission prompt. The endpoint is a fake that answers with whisper.cpp's recorded reply.
const reply = readFileSync(resolve(__dirname, "../fixtures/media/whisper-cpp-jfk.verbose.json"));
const SAID = "And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country.";

async function launch(t) {
  const posts = [];
  const site = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (req.url.split("?")[0] === "/v1/audio/transcriptions") { posts.push({ headers: req.headers, body: Buffer.concat(chunks) }); res.setHeader("Content-Type", "application/json"); return res.end(reply); }
    res.writeHead(404).end();
  });
  await new Promise(done => site.listen(0, "127.0.0.1", done));
  t.after(() => { site.close(); site.closeAllConnections(); });
  const folder = mkdtempSync(join(tmpdir(), "kw-tone-")), tone = join(folder, "tone.wav");
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeFileSync(tone, wav(3, 48000));
  const extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", { channel: "chromium", headless: true, locale: "en-US", args: [
    `--disable-extensions-except=${extension}`, `--load-extension=${extension}`, "--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${tone}`] }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const host = new URL(worker.url()).host;
  await worker.evaluate(base => chrome.storage.local.set({ endpoint: base, model: "fixture-model", rememberHistory: false, followUps: "off", followUps: "off", audio: { preset: "", base: base + "/v1", model: "whisper-test", language: "en" } }), `http://127.0.0.1:${site.address().port}`);
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  return { context, panel, host, posts };
}

test("the microphone records from a real device, and the words of the recording are put in the composer", async t => {
  const { panel, posts } = await launch(t);
  await panel.locator("#btnMic").click();
  await panel.waitForFunction(() => document.getElementById("btnMic").getAttribute("aria-pressed") === "true");
  await panel.waitForTimeout(1500);
  await panel.locator("#btnMic").click();
  await panel.waitForFunction(() => document.getElementById("chatInput").value !== "", null, { timeout: 15000 });
  assert.equal(await panel.locator("#chatInput").inputValue(), SAID);
  assert.equal(await panel.locator("#err").isVisible(), false);
  // the request: 16 kHz mono 16-bit WAV (RIFF header, then samples) holding the tone the device played: a peak near its amplitude of 3000, and
  // about a second and a half of samples at 32,000 bytes a second
  const [{ headers, body }] = posts, at = body.indexOf("RIFF");
  assert.match(headers["content-type"], /^multipart\/form-data/);
  assert.deepEqual([body.readUInt16LE(at + 20), body.readUInt16LE(at + 22), body.readUInt32LE(at + 24), body.readUInt16LE(at + 34)], [1, 1, 16000, 16]);
  const bytes = body.readUInt32LE(at + 40); // the data chunk's size: what follows it in the form is the closing boundary
  let peak = 0;
  for (let i = at + 44; i < at + 44 + bytes; i += 2) peak = Math.max(peak, Math.abs(body.readInt16LE(i)));
  assert.ok(peak > 1500 && peak < 4500, "the device's tone arrived: peak " + peak);
  const seconds = bytes / 32000;
  assert.ok(seconds > 1 && seconds < 3.5, "seconds recorded: " + seconds);
});

test("the grant tab asks for the microphone, tells the panel and closes itself", async t => {
  const { context, panel, host } = await launch(t);
  const tab = await context.newPage();
  const closed = new Promise(done => tab.once("close", done));
  await tab.goto(`chrome-extension://${host}/src/background/mic-grant.html`);
  await closed;
  await panel.waitForFunction(() => document.getElementById("dictationStatus").textContent === "The microphone is allowed. Press the microphone to dictate.");
});

test("a panel that cannot show the prompt opens the grant tab and goes on from the permission it gives", async t => {
  const { context, panel, host } = await launch(t);
  // the side panel's failure in Chrome: getUserMedia refused as dismissed, once
  await panel.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    let refused = false;
    navigator.mediaDevices.getUserMedia = constraints => refused ? real(constraints) : (refused = true, Promise.reject(new DOMException("Permission dismissed", "NotAllowedError")));
  });
  const opened = context.waitForEvent("page");
  await panel.locator("#btnMic").click();
  const tab = await opened;
  await tab.waitForURL(`chrome-extension://${host}/src/background/mic-grant.html`);
  assert.equal(await panel.locator("#dictationStatus").textContent(), "Allow the microphone in the tab that opened, then press the microphone again.");
  await panel.waitForFunction(() => document.getElementById("dictationStatus").textContent === "The microphone is allowed. Press the microphone to dictate.");
  await panel.locator("#btnMic").click();
  await panel.waitForFunction(() => document.getElementById("btnMic").getAttribute("aria-pressed") === "true");
});
