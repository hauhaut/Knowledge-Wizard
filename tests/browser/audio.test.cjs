const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { storedSecrets } = require("./secrets-util.cjs");

// Settings -> Audio: the transcription endpoint, model and key
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("config") || "{}"));
const openAudio = async t => {
  const page = await openPanel(t);
  await page.locator("#gear").click();
  await page.locator("#audioPreset").scrollIntoViewIfNeeded();
  return page;
};
const type = async (page, id, value) => { await page.locator("#" + id).fill(value); await page.locator("#" + id).blur(); };

test("a preset fills the endpoint and model with the ones its project documents, and is remembered", async t => {
  const page = await openAudio(t);
  assert.deepEqual(await page.locator("#audioPreset option").allTextContents(), ["Custom", "vLLM Whisper (local)", "speaches (local)", "Groq", "OpenAI"]);
  await page.locator("#audioPreset").selectOption("groq");
  await page.waitForFunction(() => cfg.audio.preset === "groq");
  assert.deepEqual(await page.evaluate(() => [audioBase.value, audioModel.value]), ["https://api.groq.com/openai/v1", "whisper-large-v3-turbo"]);
  assert.deepEqual((await stored(page)).audio, { preset: "groq", base: "https://api.groq.com/openai/v1", model: "whisper-large-v3-turbo", language: "" });
  await page.locator("#audioPreset").selectOption("vllm");
  await page.waitForFunction(() => cfg.audio.preset === "vllm");
  assert.deepEqual(await page.evaluate(() => [audioBase.value, audioModel.value]), ["http://localhost:8000/v1", "openai/whisper-large-v3-turbo"]);
  await page.reload();
  await page.locator("#gear").click();
  assert.deepEqual(await page.evaluate(() => [audioPreset.value, audioBase.value]), ["vllm", "http://localhost:8000/v1"], "a reload shows them again");
});

test("typing an endpoint makes it a custom one, adds /v1 where a server has no path, and refuses what is not a web address", async t => {
  const page = await openAudio(t);
  await page.locator("#audioPreset").selectOption("openai");
  await page.waitForFunction(() => cfg.audio.preset === "openai");
  await type(page, "audioBase", "http://127.0.0.1:9099/");
  await page.waitForFunction(() => cfg.audio.base === "http://127.0.0.1:9099/v1");
  assert.deepEqual(await page.evaluate(() => [audioPreset.value, audioBase.value, audioModel.value]), ["", "http://127.0.0.1:9099/v1", "whisper-1"], "the model of the preset stays until it is changed");
  await type(page, "audioBase", "http://example.test:9000/whisper/v1/");
  await page.waitForFunction(() => cfg.audio.base === "http://example.test:9000/whisper/v1");
  await type(page, "audioBase", "localhost:8000");
  assert.match(await page.locator("#audioStatus").textContent(), /starts with http:\/\/ or https:\/\//);
  assert.equal(await page.evaluate(() => cfg.audio.base), "http://example.test:9000/whisper/v1", "what was refused is not saved");
  await type(page, "audioModel", " small.en ");
  await type(page, "audioLang", " EN ");
  await page.waitForFunction(() => cfg.audio.language === "en");
  assert.deepEqual((await stored(page)).audio, { preset: "", base: "http://example.test:9000/whisper/v1", model: "small.en", language: "en" });
});

test("the key is kept apart from the settings, never shown again and removable", async t => {
  const page = await openAudio(t);
  assert.equal(await page.locator("#btnAudioKeyClear").isVisible(), false);
  await page.locator("#audioKey").fill("sk-audio-secret");
  await page.locator("#btnAudioKey").click();
  // Remove key shows once the save is done (media.js renderAudio); the view holds the key before its database write (settings.js setSecrets)
  await page.locator("#btnAudioKeyClear").waitFor();
  assert.equal(await page.evaluate(() => secrets.audio.apiKey), "sk-audio-secret");
  assert.equal((await page.evaluate(storedSecrets)).audio.apiKey, "sk-audio-secret");
  assert.equal(JSON.stringify(await stored(page)).includes("sk-audio-secret"), false, "nothing but the secrets database holds it");
  assert.deepEqual(await page.evaluate(() => [audioKey.value, audioKey.placeholder]), ["", "Saved. Type to replace."]);
  assert.equal(await page.locator("body").evaluate(body => body.innerText.includes("sk-audio-secret")), false);
  await page.locator("#btnAudioKeyClear").click();
  await page.locator("#btnAudioKeyClear").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => secrets.audio), undefined);
  assert.equal((await page.evaluate(storedSecrets)).audio, undefined);
});

test("the privacy line says where audio goes, and a hosted endpoint is named as the internet", async t => {
  const page = await openAudio(t);
  const line = () => page.locator("#audioPrivacy").textContent();
  assert.equal(await line(), "");
  await page.locator("#audioPreset").selectOption("vllm");
  await page.waitForFunction(() => cfg.audio.preset === "vllm");
  assert.equal(await line(), "Audio goes to localhost:8000, on this machine or network.");
  await page.locator("#audioPreset").selectOption("groq");
  await page.waitForFunction(() => cfg.audio.preset === "groq");
  assert.equal(await line(), "Audio goes over the internet to api.groq.com. A local-only workspace refuses to send it.");
});

test("Test transcription posts a second of silence the way every chunk is posted, and reports the answer or the failure", async t => {
  const page = await openAudio(t);
  const seen = [];
  let status = 200;
  await page.route("http://127.0.0.1:9099/v1/audio/transcriptions", route => {
    seen.push({ headers: route.request().headers(), body: route.request().postDataBuffer() });
    route.fulfill({ status, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: status === 200 ? JSON.stringify({ text: "", segments: [] }) : "bad key" });
  });
  await type(page, "audioBase", "http://127.0.0.1:9099/v1");
  await type(page, "audioModel", "whisper-1");
  await page.locator("#audioKey").fill("k-1");
  await page.locator("#btnAudioKey").click();
  await page.waitForFunction(() => secrets.audio?.apiKey);
  await page.locator("#btnAudioCheck").click();
  await page.waitForFunction(() => /answered in/.test(audioStatus.textContent));
  assert.match(await page.locator("#audioStatus").textContent(), /^127\.0\.0\.1:9099 answered in \d\.\d s\.$/);
  const body = seen[0].body.toString("latin1");
  assert.equal(seen[0].headers.authorization, "Bearer k-1");
  assert.match(seen[0].headers["content-type"], /^multipart\/form-data; boundary=/);
  for (const part of ['name="model"\r\n\r\nwhisper-1', 'name="response_format"\r\n\r\nverbose_json', 'name="file"; filename="audio.wav"\r\nContent-Type: audio/wav']) assert.ok(body.includes(part), part);
  assert.ok(body.includes("RIFF") && body.includes("WAVEfmt "), "the file is a WAV");
  assert.ok(seen[0].body.length > 32044 && seen[0].body.length < 32044 + 600, "one second at 16 kHz is 32,000 bytes of samples and 44 of header: " + seen[0].body.length);
  status = 401;
  await page.locator("#btnAudioCheck").click();
  await page.waitForFunction(() => /answered 401/.test(audioStatus.textContent));
  assert.equal(await page.locator("#audioStatus").textContent(), "127.0.0.1:9099 answered 401: bad key");
});

test("testing without an endpoint says what to do, and a page without tab capture says why that control is missing", async t => {
  const page = await openAudio(t);
  await page.locator("#btnAudioCheck").click();
  await page.waitForFunction(() => /not set up/.test(audioStatus.textContent));
  assert.equal(await page.locator("#audioStatus").textContent(), "Transcription is not set up. Choose an endpoint and model in Settings → Audio.");
  assert.equal(await page.locator("#audioTabNote").isVisible(), true, "the harness has no chrome.offscreen or chrome.tabCapture, as in Firefox");
  assert.match(await page.locator("#audioTabNote").textContent(), /needs Chrome/);
});
