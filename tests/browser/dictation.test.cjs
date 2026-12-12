const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");
const { fakeMicrophone } = require("./voice-util.cjs");

// Dictation in a real page: the microphone button records with a real MediaRecorder over a synthesized stream, and the recording is
// transcribed by a fake OpenAI-style endpoint that answers with whisper.cpp's recorded reply for the JFK clip.
const reply = readFileSync(resolve(__dirname, "../fixtures/media/whisper-cpp-jfk.verbose.json"), "utf8");
const SAID = "And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country.";
const ENDPOINT = "http://127.0.0.1:9099/v1/audio/transcriptions";

async function ready(t, { configure = true, ...options } = {}) {
  const page = await openPanel(t, { ...options, beforeLoad: context => context.addInitScript(fakeMicrophone) });
  const posts = [];
  await page.route(ENDPOINT, async route => {
    posts.push({ headers: route.request().headers(), body: route.request().postDataBuffer() });
    await new Promise(resolve => setTimeout(resolve, page.slowAnswer || 0));
    await route.fulfill(page.nextReply || { status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: reply }).catch(() => {}); // the page may have given up
  });
  if (configure) await page.evaluate(() => saveCfg({ audio: { preset: "", base: "http://127.0.0.1:9099/v1", model: "whisper-1", language: "en" } }));
  return { page, posts };
}
const status = page => page.locator("#dictationStatus").textContent();
const recorded = async (page, ms = 1200) => { await page.locator("#btnMic").click(); await page.waitForTimeout(ms); await page.locator("#btnMic").click(); };

test("the first press records, the second transcribes through the endpoint in Settings, and the words land in the composer", async t => {
  const { page, posts } = await ready(t);
  assert.equal(await page.locator("#btnMic").getAttribute("aria-pressed"), "false");
  await page.locator("#btnMic").click();
  await page.waitForFunction(() => document.getElementById("btnMic").getAttribute("aria-pressed") === "true");
  assert.deepEqual(await page.evaluate(() => [micCalls, micConstraints]), [1, { audio: true }]);
  // the clock may already have ticked on a busy machine (this read failed once in a full-suite run beside three other suites)
  assert.match(await status(page), /^Recording 0:0[0-9]\. Press the microphone to transcribe it, Escape to discard it\.$/);
  // stopped once the recorder's own clock reads two seconds: a fixed 1.2 s left 0.74 s of audio when capture started late in a loaded run
  await page.waitForFunction(() => /^Recording 0:0[2-9]/.test(document.getElementById("dictationStatus").textContent), null, { timeout: 15000 });
  await page.locator("#btnMic").click();
  // the finished state as a whole: under a loaded full-suite run the words can land a moment before the status, the phase and the
  // button settle, so reading those right after the words appear raced
  await page.waitForFunction(() => document.getElementById("chatInput").value !== "" && document.getElementById("btnMic").getAttribute("aria-pressed") === "false"
    && !document.getElementById("dictationStatus").textContent && !document.getElementById("phase").textContent);
  assert.equal(await page.locator("#chatInput").inputValue(), SAID);
  assert.equal(await page.evaluate(() => document.activeElement.id), "chatInput");
  assert.deepEqual([await status(page), await page.locator("#phase").textContent(), await page.locator("#btnMic").getAttribute("aria-pressed")], ["", "", "false"]);
  assert.equal(await page.evaluate(() => micStream.getTracks().every(track => track.readyState === "ended")), true, "the microphone is released");
  // one request, in the shape every chunk of transcription has: multipart WAV (16 kHz mono 16-bit) of what was recorded, 44 bytes of header
  // and 32,000 bytes a second; a recording of about a second and a bit
  assert.equal(posts.length, 1);
  const body = posts[0].body.toString("latin1");
  for (const part of ['name="model"\r\n\r\nwhisper-1', 'name="response_format"\r\n\r\nverbose_json', 'name="language"\r\n\r\nen', 'filename="audio.wav"']) assert.ok(body.includes(part), part);
  // at least 0.8 s of the two the clock counted, however late capture started; at most what a slow second click can add: a real recording
  assert.ok(posts[0].body.length > 44 + 0.8 * 32000 && posts[0].body.length < 44 + 10 * 32000 + 600, "seconds of audio: " + posts[0].body.length);
  assert.equal(await page.evaluate(() => workspace.draft), SAID, "the draft is kept, as for anything typed");
});

// A headset unplugged or a microphone taken by another program ends the stream; the recorder stops by itself, and nobody pressed anything.
// What it recorded up to then is transcribed as if the second press had come, and the button and Escape work again.
test("when the microphone goes away mid-dictation the recording so far is transcribed, and the button and Escape work again", async t => {
  const { page, posts } = await ready(t);
  await page.locator("#btnMic").click();
  await page.waitForFunction(() => dictation?.state === "recording" && dictation.recorder.state === "recording");
  await page.waitForFunction(() => /^Recording 0:0[1-9]/.test(document.getElementById("dictationStatus").textContent), null, { timeout: 15000 });
  await page.evaluate(() => micStream.getTracks().forEach(track => track.stop())); // the stream ends: the recorder stops by itself
  await page.waitForFunction(() => !dictation && document.getElementById("chatInput").value !== "", null, { timeout: 5000 });
  assert.equal(await page.locator("#chatInput").inputValue(), SAID);
  assert.equal(posts.length, 1, "what was recorded went to the endpoint, once");
  assert.deepEqual([await page.locator("#btnMic").getAttribute("aria-pressed"), await status(page), await page.locator("#phase").textContent(), await page.locator("#err").isVisible()], ["false", "", "", false]);
  // the button records again, and Escape discards that recording
  await page.locator("#btnMic").click();
  await page.waitForFunction(() => dictation?.state === "recording" && dictation.recorder.state === "recording");
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !dictation && document.getElementById("btnMic").getAttribute("aria-pressed") === "false");
  assert.deepEqual([posts.length, await page.locator("#chatInput").inputValue()], [1, SAID], "discarded: nothing more was sent");
});

test("the words go in at the caret, with a space where they would run into other text", async t => {
  const { page } = await ready(t);
  await page.locator("#chatInput").fill("Please explain");
  await recorded(page);
  await page.waitForFunction(() => document.getElementById("chatInput").value.length > 20);
  assert.equal(await page.locator("#chatInput").inputValue(), "Please explain " + SAID, "after the text: a space between");
  await page.locator("#chatInput").fill("two words");
  await page.locator("#chatInput").evaluate(input => input.setSelectionRange(0, 0));
  await recorded(page);
  await page.waitForFunction(() => document.getElementById("chatInput").value.includes("Americans"));
  assert.equal(await page.locator("#chatInput").inputValue(), SAID + " two words", "before the text: a space after");
  await page.locator("#chatInput").fill("keep THIS and that");
  await page.locator("#chatInput").evaluate(input => input.setSelectionRange(5, 9));
  await recorded(page);
  await page.waitForFunction(() => document.getElementById("chatInput").value.includes("Americans"));
  assert.equal(await page.locator("#chatInput").inputValue(), "keep " + SAID + " and that", "a selection is replaced");
});

test("Escape in the composer discards a recording without sending it anywhere, and cancels a transcription that is under way", async t => {
  const { page, posts } = await ready(t);
  await page.locator("#btnMic").click();
  await page.waitForTimeout(300);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => document.getElementById("btnMic").getAttribute("aria-pressed") === "false");
  assert.equal(await status(page), "");
  assert.equal(await page.evaluate(() => micStream.getTracks().every(track => track.readyState === "ended")), true);
  await page.waitForTimeout(200);
  assert.equal(posts.length, 0, "a discarded recording is not sent");
  page.slowAnswer = 5000;
  await recorded(page, 600);
  await page.waitForFunction(() => /^Transcribing/.test(document.getElementById("phase").textContent));
  assert.equal(await status(page), "Transcribing… press the microphone to cancel.");
  assert.match(await page.locator("#phase").textContent(), /^Transcribing 0:00 of 0:0\d · audio stays on this network…$/);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.getElementById("phase").textContent && !document.getElementById("dictationStatus").textContent);
  assert.equal(await page.locator("#chatInput").inputValue(), "");
  assert.equal(await page.locator("#err").isVisible(), false, "cancelling is not an error");
  assert.equal(await page.locator("#btnMic").getAttribute("aria-pressed"), "false");
});

test("without an endpoint nothing is recorded, and a local-only workspace refuses a hosted one before the microphone opens", async t => {
  const { page } = await ready(t, { configure: false });
  await page.locator("#btnMic").click();
  assert.equal(await page.locator("#err").textContent(), "Transcription is not set up. Choose an endpoint and model in Settings → Audio.");
  await page.evaluate(() => { saveCfg({ audio: { preset: "groq", base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", language: "" } }); workspace.localOnly = true; });
  await page.locator("#btnMic").click();
  assert.equal(await page.locator("#err").textContent(), "This workspace is local only, and the transcription endpoint api.groq.com is not on this machine or network.");
  assert.equal(await page.evaluate(() => micCalls), 0, "the microphone was never opened");
});

test("a side panel that cannot show the permission prompt opens the one-time grant tab, and hears when it is granted", async t => {
  const { page } = await ready(t);
  await page.evaluate(() => { window.micError = { name: "NotAllowedError", message: "Permission dismissed" }; });
  await page.locator("#btnMic").click();
  await page.waitForFunction(() => testCreatedTabs.length);
  assert.equal(await page.evaluate(() => testCreatedTabs.at(-1)), (await page.evaluate(() => location.origin)) + "/src/background/mic-grant.html");
  assert.equal(await status(page), "Allow the microphone in the tab that opened, then press the microphone again.");
  assert.equal(await page.locator("#err").isVisible(), false, "it is a step to take, not an error");
  assert.equal(await page.locator("#btnMic").getAttribute("aria-pressed"), "false");
  await page.evaluate(() => testEvents.messages.forEach(listener => listener({ cmd: "micGranted" }, {}, () => {})));
  assert.equal(await status(page), "The microphone is allowed. Press the microphone to dictate.");
  await page.evaluate(() => { window.micError = null; });
  await recorded(page);
  await page.waitForFunction(() => document.getElementById("chatInput").value !== "");
  assert.equal(await page.locator("#chatInput").inputValue(), SAID, "the next press records");
});

test("other refusals say what is wrong in the error line", async t => {
  const { page } = await ready(t);
  await page.evaluate(() => { window.micError = { name: "NotFoundError", message: "Requested device not found" }; });
  await page.locator("#btnMic").click();
  assert.equal(await page.locator("#err").textContent(), "No microphone was found.");
  await page.evaluate(() => { window.micError = { name: "NotReadableError", message: "Could not start audio source" }; });
  await page.locator("#btnMic").click();
  assert.equal(await page.locator("#err").textContent(), "Could not start audio source");
});

test("speech that is not there, and an endpoint that refuses the audio, are said and leave the composer alone", async t => {
  const { page } = await ready(t);
  await page.locator("#chatInput").fill("draft");
  page.nextReply = { status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: JSON.stringify({ text: " [BLANK_AUDIO]", segments: [{ start: 0, end: 1, text: " [BLANK_AUDIO]" }] }) };
  await recorded(page, 600);
  await page.waitForFunction(() => document.getElementById("dictationStatus").textContent === "No speech was heard.");
  assert.equal(await page.locator("#chatInput").inputValue(), "draft");
  page.nextReply = { status: 500, headers: { "access-control-allow-origin": "*" }, body: "model not loaded" };
  await recorded(page, 600);
  await page.waitForFunction(() => document.getElementById("err").textContent !== "");
  assert.equal(await page.locator("#err").textContent(), "127.0.0.1:9099 answered 500: model not loaded");
  assert.equal(await page.locator("#chatInput").inputValue(), "draft");
  assert.equal(await page.locator("#btnMic").isDisabled(), false, "ready for another try");
});

test("a browser without MediaRecorder has no microphone button", async t => {
  const page = await openPanel(t, { beforeLoad: context => context.addInitScript(() => { delete window.MediaRecorder; }) });
  assert.equal(await page.locator("#btnMic").isVisible(), false);
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`the microphone button passes axe at ${width}px in the ${theme} theme, idle and recording`, async t => {
  const { page } = await ready(t, { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, help: v.help, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(await violations(), [], "idle");
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/mic-idle-${width}-${theme}.png` });
  await page.locator("#btnMic").click();
  await page.waitForFunction(() => /^Recording/.test(document.getElementById("dictationStatus").textContent));
  assert.deepEqual(await violations(), [], "recording");
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/mic-recording-${width}-${theme}.png` });
});
