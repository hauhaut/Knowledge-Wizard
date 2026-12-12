const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { storedSecrets } = require("./secrets-util.cjs");
const { fakeSpeech, wav, marked } = require("./voice-util.cjs");

// Read aloud and the speech settings, in a real page with a speechSynthesis that records what is asked of it. Expected sentences and
// ranges are written out by hand from the answer's text.
const withSpeech = (t, options = {}) => openPanel(t, { ...options, beforeLoad: context => context.addInitScript(fakeSpeech) });
const ANSWER = "The Moon pulls the sea [S1]. High tide comes twice a day. The Sun adds a smaller pull.";
const SOURCE = { id: "a", ref: "S1", title: "Doc", url: "https://example.test/doc", status: "loaded", kind: "article", text: "Water rises." };

async function answered(t, { answers = [ANSWER], ...options } = {}) {
  const page = await withSpeech(t, options);
  await page.evaluate(source => { workspace.sources = [source]; renderWorkspace(); selectReader("summary"); }, SOURCE);
  for (const answer of answers) {
    await page.evaluate(answer => { testAnswers.push(answer); document.getElementById("chatInput").value = "Why?"; return sendFollowUp(); }, answer);
  }
  await page.locator(".chat-a .answer-voice").last().waitFor();
  return page;
}
const row = (page, n = 0) => page.locator(".chat-a").nth(n).locator(".answer-voice");
const labels = (page, n = 0) => row(page, n).locator("button").evaluateAll(buttons => buttons.map(b => b.hidden ? b.textContent + " (hidden)" : b.textContent));
const spoken = page => page.evaluate(() => speechLog.slice());

test("an answer is read sentence by sentence: code, tables and formulas are announced as omitted, citations and the renderer's controls are not read", async t => {
  const page = await withSpeech(t);
  const plan = await page.evaluate(() => {
    workspace.sources = [{ id: "a", ref: "S1", title: "Doc", status: "loaded", kind: "article", text: "Water rises." }];
    const el = document.createElement("div");
    el.className = "markdown";
    $("thread").append(el);
    renderMarkdown(el, [
      "# Tides", "", "The Moon pulls the sea. High tide comes twice a day [S1], says the source.", "",
      "- First point, with **bold** text.", "- Second point.", "", "```js", "const x = 1;", "```", "",
      "| Place | Height |", "|---|---|", "| Bay | 3 |", "", "Inline $x^2$ and more. Then:", "", "$$E = mc^2$$", "", "Last sentence here.",
    ].join("\n"), { final: true });
    return voicePlan(el).map(u => [u.text, u.range.toString().replace(/\s+/g, " ").trim()]);
  });
  assert.deepEqual(plan.map(u => u[0]), [
    "Tides", "The Moon pulls the sea.", "High tide comes twice a day, says the source.", "First point, with bold text.", "Second point.",
    "Code block omitted.", "Table omitted.", "Inline formula and more.", "Then:", "Formula omitted.", "Last sentence here.",
  ]);
  // the highlight covers the sentence as written, citation button included
  assert.deepEqual(plan.filter(([text]) => !/omitted|formula/.test(text)).map(u => u[1]), [
    "Tides", "The Moon pulls the sea.", "High tide comes twice a day [S1], says the source.", "First point, with bold text.", "Second point.", "Then:", "Last sentence here.",
  ]);
  assert.match(plan.find(u => u[0] === "Inline formula and more.")[1], /^Inline .* and more\.$/, "the inline formula is inside its sentence's highlight");
});

test("Read aloud reads the answer, marks each sentence as it starts, and says where the voice runs", async t => {
  const page = await answered(t);
  assert.deepEqual(await labels(page), ["Read aloud", "Stop (hidden)"]);
  await row(page).getByRole("button", { name: "Read aloud" }).click();
  assert.deepEqual(await spoken(page), ["The Moon pulls the sea."]);
  assert.deepEqual(await marked(page), ["The Moon pulls the sea [S1]."], "the range runs across the citation button");
  assert.equal(await page.locator("#stats").textContent(), "Reading aloud with David");
  assert.deepEqual(await labels(page), ["Pause", "Stop"]);
  await page.evaluate(() => speechFinish());
  await page.waitForFunction(() => speechLog.length === 2);
  assert.deepEqual(await marked(page), ["High tide comes twice a day."]);
  await page.evaluate(() => speechFinish());
  await page.waitForFunction(() => speechLog.length === 3);
  assert.deepEqual(await marked(page), ["The Sun adds a smaller pull."]);
  await page.evaluate(() => speechFinish());
  await page.waitForFunction(() => !voiceCurrent);
  assert.deepEqual(await marked(page), [], "nothing is marked once it is read");
  assert.deepEqual(await labels(page), ["Read aloud", "Stop (hidden)"]);
  assert.deepEqual(await spoken(page), ["The Moon pulls the sea.", "High tide comes twice a day.", "The Sun adds a smaller pull."]);
});

test("the button pauses and resumes, Stop ends the reading and the next answer read stops the first", async t => {
  const page = await answered(t, { answers: [ANSWER, "A second answer. With two sentences."] });
  await row(page, 0).getByRole("button", { name: "Read aloud" }).click();
  await row(page, 0).getByRole("button", { name: "Pause" }).click();
  assert.deepEqual(await labels(page), ["Resume", "Stop"]);
  assert.equal((await spoken(page)).at(-1), "pause");
  await row(page, 0).getByRole("button", { name: "Resume" }).click();
  assert.equal((await spoken(page)).at(-1), "resume");
  // reading the second answer cuts the first one off, and its row goes back to Read aloud
  await row(page, 1).getByRole("button", { name: "Read aloud" }).click();
  await page.waitForFunction(() => speechLog.includes("A second answer."));
  assert.deepEqual(await labels(page, 0), ["Read aloud", "Stop (hidden)"]);
  assert.deepEqual(await labels(page, 1), ["Pause", "Stop"]);
  assert.deepEqual(await marked(page), ["A second answer."]);
  await row(page, 1).getByRole("button", { name: "Stop" }).click();
  await page.waitForFunction(() => !voiceCurrent);
  assert.equal((await spoken(page)).at(-1), "cancel");
  assert.deepEqual(await marked(page), []);
  assert.deepEqual(await labels(page, 1), ["Read aloud", "Stop (hidden)"]);
  const before = (await spoken(page)).length;
  await page.waitForTimeout(100);
  assert.equal((await spoken(page)).length, before, "nothing more is said");
});

test("an answer that is drawn again while it is read stops the reading", async t => {
  const page = await answered(t);
  await row(page).getByRole("button", { name: "Read aloud" }).click();
  await page.evaluate(() => { const el = document.querySelector(".chat-a"); renderInto(el, el.kwMd, { final: true }); });
  await page.waitForFunction(() => !voiceCurrent);
  assert.deepEqual(await labels(page), ["Read aloud", "Stop (hidden)"]);
  assert.equal(await page.locator(".chat-a .answer-voice").count(), 1, "one row, however often the answer is drawn");
});

test("the row sits beside the renderer's bar and the conversation's controls without changing either", async t => {
  const page = await answered(t);
  const order = await page.locator(".chat-a").evaluate(el => [...el.children].map(c => c.className.split(" ")[0]).filter(c => /^answer-/.test(c)));
  assert.deepEqual(order, ["answer-info", "answer-tools", "answer-actions", "answer-voice"]);
  assert.deepEqual(await page.locator(".chat-a .answer-tools button").allTextContents(), ["Copy as rich text", "Pin to notes"]);
  assert.deepEqual(await page.locator(".chat-a .answer-actions button").allTextContents(), ["Copy answer", "Regenerate", "Edit question", "Delete"]);
  const html = await page.evaluate(async () => exportClone(conversationRoot(), true));
  assert.doesNotMatch(html, /Read aloud|Stop/, "the controls stay out of an export");
});

test("an online voice is refused in a local-only workspace, with the reason in the error line", async t => {
  const page = await answered(t);
  await page.evaluate(() => { cfg.speech.browserVoices = ["Google UK English", ""]; workspace.localOnly = true; });
  await row(page).getByRole("button", { name: "Read aloud" }).click();
  assert.equal(await page.locator("#err").textContent(), "This workspace is local only, and the voice “Google UK English” is an online voice. Choose a voice that runs on this computer in Settings → Audio.");
  assert.deepEqual(await spoken(page), []);
  assert.deepEqual(await labels(page), ["Read aloud", "Stop (hidden)"]);
});

test("a browser without the highlight API has the block around the sentence marked instead", async t => {
  const page = await answered(t);
  await page.evaluate(() => Object.defineProperty(CSS, "highlights", { value: undefined, configurable: true }));
  await row(page).getByRole("button", { name: "Read aloud" }).click();
  assert.equal(await page.locator(".chat-a .reading").count(), 1);
  assert.match(await page.locator(".chat-a .reading").textContent(), /^The Moon pulls the sea/);
  await page.evaluate(() => voiceReading.session.stop());
  await page.waitForFunction(() => !voiceCurrent);
  assert.equal(await page.locator(".reading").count(), 0);
});

test("a summary can be read aloud too", async t => {
  const page = await withSpeech(t);
  await page.evaluate(() => { testAnswers.push("A summary of the page. It has two sentences."); return summarize("auto", 1); });
  await page.locator("#sumBody .answer-voice").waitFor();
  await page.locator("#sumBody .answer-voice").getByRole("button", { name: "Read aloud" }).click();
  assert.deepEqual(await spoken(page), ["A summary of the page."]);
});

// ---------- Settings -> Audio -> Speech ----------
const stored = page => page.evaluate(() => JSON.parse(localStorage.getItem("config") || "{}"));
const openSpeech = async (t, options) => {
  const page = await withSpeech(t, options);
  await page.locator("#gear").click();
  await page.locator("#speechEngine").scrollIntoViewIfNeeded();
  return page;
};
const type = async (page, id, value) => { await page.locator("#" + id).fill(value); await page.locator("#" + id).blur(); };

test("the browser's voices are listed with where they run, a choice is kept, and the privacy line names the voices", async t => {
  const page = await openSpeech(t);
  assert.deepEqual(await page.locator("#speechVoice0 option").allTextContents(), ["Browser default", "David (en-US)", "Zira (en-US)", "Google UK English (en-GB) · online"]);
  assert.deepEqual(await page.locator("#speechVoice1 option").allTextContents(), ["Automatic", "David (en-US)", "Zira (en-US)", "Google UK English (en-GB) · online"]);
  assert.equal(await page.locator("#speechPrivacy").textContent(), "Speech is made by David and Zira.");
  await page.locator("#speechVoice0").selectOption("Zira");
  await page.waitForFunction(() => cfg.speech.browserVoices[0] === "Zira");
  assert.equal(await page.locator("#speechPrivacy").textContent(), "Speech is made by Zira and David.");
  assert.deepEqual((await stored(page)).speech.browserVoices, ["Zira", ""]);
  await page.locator("#speechVoice0").selectOption("Google UK English");
  await page.waitForFunction(() => cfg.speech.browserVoices[0] === "Google UK English");
  assert.equal(await page.locator("#speechPrivacy").textContent(), "Speech is made by Google UK English and David (online: the browser sends the text to its provider).");
  await page.locator("#speechRate").selectOption("1.5");
  await page.waitForFunction(() => cfg.speech.rate === 1.5);
  await page.reload();
  await page.locator("#gear").click();
  assert.deepEqual(await page.evaluate(() => [speechVoice0.value, speechRate.value]), ["Google UK English", "1.5"], "a reload shows them again");
});

test("a speech server: a preset fills its fields, an address is tidied, the key is kept apart and never shown again", async t => {
  const page = await openSpeech(t);
  await page.locator("#speechEngine").selectOption("server");
  assert.equal(await page.locator("#speechBrowser").isVisible(), false);
  assert.equal(await page.locator("#speechPrivacy").textContent(), "A speech server is not set up. Choose an endpoint and model in Settings → Audio.");
  assert.deepEqual(await page.locator("#speechPreset option").allTextContents(), ["Custom", "OpenAI", "Kokoro-FastAPI (local)", "speaches (local)"]);
  await page.locator("#speechPreset").selectOption("kokoro");
  await page.waitForFunction(() => cfg.speech.preset === "kokoro");
  assert.deepEqual(await page.evaluate(() => [speechBase.value, speechModel.value, speechName0.value, speechName1.value]), ["http://localhost:8880/v1", "kokoro", "af_bella", "am_michael"]);
  assert.equal(await page.locator("#speechPrivacy").textContent(), "Speech is made by localhost:8880 (on this machine or network).");
  await type(page, "speechBase", "http://127.0.0.1:9000/");
  await page.waitForFunction(() => cfg.speech.base === "http://127.0.0.1:9000/v1");
  assert.equal(await page.evaluate(() => speechPreset.value), "", "an address of one's own makes the preset custom");
  await type(page, "speechBase", "localhost:8000");
  assert.match(await page.locator("#speechStatus").textContent(), /starts with http:\/\/ or https:\/\//);
  assert.equal(await page.evaluate(() => cfg.speech.base), "http://127.0.0.1:9000/v1", "what was refused is not saved");
  await page.locator("#speechKey").fill("sk-speech-secret");
  await page.locator("#btnSpeechKey").click();
  // Remove key shows once the save is done (voice.js renderSpeech); the view holds the key before its database write (settings.js setSecrets)
  await page.locator("#btnSpeechKeyClear").waitFor();
  assert.equal(await page.evaluate(() => secrets.speech.apiKey), "sk-speech-secret");
  assert.equal((await page.evaluate(storedSecrets)).speech.apiKey, "sk-speech-secret");
  assert.equal(JSON.stringify(await stored(page)).includes("sk-speech-secret"), false, "nothing but the secrets database holds it");
  assert.deepEqual(await page.evaluate(() => [speechKey.value, speechKey.placeholder]), ["", "Saved. Type to replace."]);
  assert.equal(await page.locator("body").evaluate(body => body.innerText.includes("sk-speech-secret")), false);
  await page.locator("#btnSpeechKeyClear").click();
  await page.locator("#btnSpeechKeyClear").waitFor({ state: "hidden" });
  assert.equal(await page.evaluate(() => secrets.speech), undefined);
  assert.equal((await page.evaluate(storedSecrets)).speech, undefined);
});

test("Test the voices speaks one line with each voice through the server, with the key, and says where it went", async t => {
  const page = await openSpeech(t);
  const seen = [];
  await page.route("http://127.0.0.1:9000/v1/audio/speech", route => {
    seen.push({ headers: route.request().headers(), body: route.request().postDataJSON() });
    route.fulfill({ status: 200, contentType: "audio/wav", headers: { "access-control-allow-origin": "*" }, body: wav() });
  });
  await page.locator("#speechEngine").selectOption("server");
  await type(page, "speechBase", "http://127.0.0.1:9000/v1");
  await type(page, "speechModel", "kokoro");
  await type(page, "speechName0", "af_bella");
  await type(page, "speechName1", "am_michael");
  await page.locator("#speechKey").fill("k-1");
  await page.locator("#btnSpeechKey").click();
  await page.waitForFunction(() => secrets.speech?.apiKey);
  await page.locator("#btnSpeechTest").click();
  await page.waitForFunction(() => /^Spoke with/.test(speechStatus.textContent), null, { timeout: 15000 });
  assert.equal(await page.locator("#speechStatus").textContent(), "Spoke with 127.0.0.1:9000 (on this machine or network).");
  assert.deepEqual(seen.map(r => r.body), [
    { model: "kokoro", input: "This is the first voice.", voice: "af_bella", response_format: "mp3" },
    { model: "kokoro", input: "And this is the second.", voice: "am_michael", response_format: "mp3" },
  ]);
  assert.equal(seen[0].headers.authorization, "Bearer k-1");
  await page.route("http://127.0.0.1:9000/v1/audio/speech", route => route.fulfill({ status: 401, headers: { "access-control-allow-origin": "*" }, body: "bad key" }));
  await page.locator("#btnSpeechTest").click();
  await page.waitForFunction(() => /answered 401/.test(speechStatus.textContent));
  assert.equal(await page.locator("#speechStatus").textContent(), "127.0.0.1:9000 answered 401: bad key");
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`the Read aloud row and the speech settings pass axe at ${width}px in the ${theme} theme`, async t => {
  const page = await answered(t, { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, help: v.help, targets: v.nodes.map(n => n.target) })));
  await row(page).getByRole("button", { name: "Read aloud" }).click();
  assert.deepEqual(await violations(), [], "an answer being read");
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/read-aloud-${width}-${theme}.png` });
  await page.locator("#gear").click();
  await page.locator("#speechEngine").scrollIntoViewIfNeeded();
  assert.deepEqual(await violations(), [], "speech settings, browser voices");
  await page.locator("#speechEngine").selectOption("server");
  await page.locator("#speechPreset").selectOption("openai");
  assert.deepEqual(await violations(), [], "speech settings, a speech server");
  if (process.env.TEST_SHOTS) { await page.locator("#speechEngine").scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.TEST_SHOTS}/speech-settings-${width}-${theme}.png` }); }
});
