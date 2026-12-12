const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { openPanel } = require("./harness.cjs");
const { fakeSpeech, wav } = require("./voice-util.cjs");

// Audio overview in a real page: a fake model that answers with a script, a speechSynthesis that records what is spoken, and a fake speech
// server. Expected requests, sentences and files are written out by hand from the fixtures below.
const SOURCES = [
  { id: "a", ref: "S1", title: "Tides", url: "https://example.test/tides", status: "loaded", kind: "article", text: "The tide rises twice a day." },
  { id: "b", ref: "S2", title: "Moon", url: "https://example.test/moon", status: "loaded", kind: "article", text: "The Moon's pull raises the sea." },
];
const SCRIPT = {
  title: "Why the sea rises twice a day", turns: [
    { host: "A", chapter: "The Moon's pull", text: "Welcome. Today: why the sea rises and falls twice a day. The Moon pulls on the water [S1]." },
    { host: "B", chapter: "", text: "But why two high tides, not one? [S1]" },
    { host: "A", chapter: "The Sun's part", text: "The Sun adds a smaller pull of its own [S2]. Together they make the spring tides." },
    { host: "B", chapter: "", text: "So the Sun and Moon team up twice a month." },
  ],
};
// what the voices are given for each turn: citations out, the sentences of a turn together in one unit
const SPOKEN = [
  "Welcome. Today: why the sea rises and falls twice a day. The Moon pulls on the water.",
  "But why two high tides, not one?",
  "The Sun adds a smaller pull of its own. Together they make the spring tides.",
  "So the Sun and Moon team up twice a month.",
];

async function ready(t, { sources = SOURCES, ...options } = {}) {
  const page = await openPanel(t, { ...options, beforeLoad: context => context.addInitScript(fakeSpeech) });
  await page.evaluate(sources => { workspace.id = crypto.randomUUID(); workspace.multi = true; workspace.sources = structuredClone(sources); renderWorkspace(); selectReader("studio"); }, sources);
  return page;
}
const open = async page => { await page.locator("#btnOverview").click(); await page.locator("#overviewDialog").waitFor(); };
async function made(t, options = {}) {
  const page = await ready(t, options);
  await page.evaluate(script => testAnswers.push(JSON.stringify(script)), options.script || SCRIPT);
  await open(page);
  await page.locator("#btnOverviewMake").click();
  await page.locator("#overviewPlayer").waitFor();
  return page;
}
const status = page => page.locator("#overviewStatus").textContent();
const current = page => page.locator('#overviewTranscript li[aria-current="true"]').evaluateAll(items => items.map(item => Number(item.dataset.turn)));
const chapter = page => page.locator('#overviewChapters button[aria-current="true"]').allTextContents();
const spoken = page => page.evaluate(() => speechLog.slice());

test("Studio has the button, beside the other things it makes, and the dialog says before anything is sent where the sources and the voices go", async t => {
  const page = await ready(t);
  assert.equal(await page.locator("#studioKinds #btnOverview").isVisible(), true);
  assert.deepEqual(await page.locator("#studioKinds button").evaluateAll(b => b.map(x => x.textContent.trim())), ["Flashcards", "Quiz", "Mind map", "Timeline", "Slides", "Table", "Audio overview"]);
  assert.equal(await page.locator("#sourceView #btnOverview").count(), 0, "Sources no longer has it");
  await open(page);
  assert.equal(await page.locator("#overviewIntro").textContent(), "Two hosts talk through the 2 sources in this workspace. The text of the sources goes to test-model (cloud). The voices are David and Zira.");
  assert.equal(await page.locator("#overviewPlayer").isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), "btnOverviewMake");
});

test("the model gets the sources and the instructions, asked for JSON by schema, and the script comes back as a player with chapters and a transcript", async t => {
  const page = await made(t);
  const body = await page.evaluate(() => testRequests[0].body);
  assert.deepEqual(body.messages.map(m => m.role), ["system", "user", "user"]);
  assert.match(body.messages[0].content, /^You write the script of an audio overview: a conversation between two hosts, A and B/);
  assert.match(body.messages[0].content, /About 16 turns of two to four sentences each, in English\./);
  assert.match(body.messages[0].content, /End each statement taken from a source with its citation in square brackets, such as \[S1\] or \[S2 p4\]/);
  assert.equal(body.messages[1].content, "[S1] Tides\nType: article\nURL: https://example.test/tides\nThe tide rises twice a day.\n\n---\n\n[S2] Moon\nType: article\nURL: https://example.test/moon\nThe Moon's pull raises the sea.");
  assert.equal(body.messages[2].content, "Write the script of the audio overview.");
  assert.equal(body.max_tokens, 16 * 160 + 600 + 32000, "16 turns of about 160 tokens and 600 for the title and JSON, and the reasoning headroom of a model with no levels");
  assert.deepEqual([body.response_format.type, body.response_format.json_schema.strict, body.response_format.json_schema.schema.required], ["json_schema", true, ["title", "turns"]]);
  assert.deepEqual(body.response_format.json_schema.schema.properties.turns.items.properties.host.enum, ["A", "B"]);
  assert.equal(await page.locator("#overviewMeta").textContent(), "Written by test-model · model.test · cloud · 4 turns · not kept yet");
  assert.deepEqual(await page.locator("#overviewChapters button").allTextContents(), ["The Moon's pull", "The Sun's part"]);
  assert.deepEqual(await page.locator("#overviewTranscript li").evaluateAll(items => items.map(item => [item.dataset.host, item.querySelector(".turn-text").textContent, item.querySelector(".turn-chapter")?.textContent ?? null])), [
    ["A", SCRIPT.turns[0].text, "The Moon's pull"], ["B", SCRIPT.turns[1].text, null], ["A", SCRIPT.turns[2].text, "The Sun's part"], ["B", SCRIPT.turns[3].text, null],
  ]);
  assert.deepEqual(await page.locator("#overviewTranscript button.citation").allTextContents(), ["[S1]", "[S1]", "[S2]"], "citations are the clickable ones of every answer");
  assert.deepEqual(await page.evaluate(() => [overview.turns.length, overview.workspaceId === workspace.id]), [4, true]);
});

test("each turn is spoken in its host's voice, the transcript and chapter follow the player, and the end brings it back to the start", async t => {
  const page = await made(t);
  await page.locator("#btnOverviewPlay").click();
  await page.waitForFunction(() => speechLog.length === 1);
  assert.equal(await page.locator("#btnOverviewPlay").textContent(), "Pause");
  assert.deepEqual([await current(page), await chapter(page)], [[0], ["The Moon's pull"]]);
  for (const [n, [turn, name]] of [[1, [1, "The Moon's pull"]], [2, [2, "The Sun's part"]], [3, [3, "The Sun's part"]]]) {
    await page.evaluate(() => speechFinish());
    await page.waitForFunction(n => speechLog.length === n + 1, n);
    assert.deepEqual([await current(page), await chapter(page)], [[turn], [name]]);
  }
  assert.deepEqual(await spoken(page), SPOKEN);
  assert.deepEqual(await page.evaluate(() => speechVoiceLog), ["David", "Zira", "David", "Zira"], "host A speaks with the first voice and host B with the second");
  await page.evaluate(() => speechFinish());
  await page.waitForFunction(() => !voiceCurrent);
  assert.equal(await page.locator("#btnOverviewPlay").textContent(), "Play");
  assert.deepEqual(await current(page), [0], "ready to play again from the start");
});

test("pause, next, previous, a chapter, a turn and its speaker all move the player, and closing the dialog stops it", async t => {
  const page = await made(t);
  await page.locator("#btnOverviewPlay").click();
  await page.locator("#btnOverviewPlay").click();
  assert.deepEqual([await page.locator("#btnOverviewPlay").textContent(), (await spoken(page)).at(-1)], ["Resume", "pause"]);
  await page.locator("#btnOverviewPlay").click();
  assert.deepEqual([await page.locator("#btnOverviewPlay").textContent(), (await spoken(page)).at(-1)], ["Pause", "resume"]);
  await page.locator("#btnOverviewNext").click();
  await page.waitForFunction(() => speechLog.at(-1) === "But why two high tides, not one?");
  assert.deepEqual(await current(page), [1]);
  await page.locator("#btnOverviewPrev").click();
  await page.waitForFunction(() => speechLog.at(-1).startsWith("Welcome."));
  await page.locator("#overviewChapters button", { hasText: "The Sun's part" }).click();
  await page.waitForFunction(() => speechLog.at(-1).startsWith("The Sun adds"));
  assert.deepEqual([await current(page), await chapter(page)], [[2], ["The Sun's part"]]);
  await page.locator("#overviewTranscript .turn-text").nth(1).click();
  await page.waitForFunction(() => speechLog.at(-1) === "But why two high tides, not one?");
  await page.locator("#overviewTranscript li").nth(3).getByRole("button", { name: /^Play from host B/ }).click();
  await page.waitForFunction(() => speechLog.at(-1).startsWith("So the Sun"));
  assert.deepEqual(await current(page), [3]);
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !voiceCurrent);
  assert.equal(await page.locator("#overviewDialog").evaluate(d => d.open), false);
  assert.equal((await spoken(page)).at(-1), "cancel");
  await open(page);
  assert.equal(await page.locator("#btnOverviewPlay").textContent(), "Play");
  assert.deepEqual(await current(page), [3], "the dialog remembers where it was");
});

// A turn that is only a citation has nothing to say (citations are for the eye). From it the player goes on to the next turn that has
// words; when none follows, the script is at its end, as when it is played through: it stops, back at the first turn, with no error.
test("a turn with nothing to say is stepped over, and when it is the last the player ends instead of showing a script error", async t => {
  const turns = last => [{ host: "A", chapter: "Tides", text: "Welcome to the show about tides [S1]." }, { host: "B", chapter: "", text: last ? "And that is the show [S1]." : "[S1]" }, { host: "A", chapter: "", text: last ? "[S1]" : "Back to the tides [S2]." }];
  const bad = page => page.locator("#overviewStatus").evaluate(el => [el.textContent, el.dataset.bad]);
  // in the middle of the script: clicking it plays the next turn that has words
  const middle = await made(t, { script: { title: "Tides", turns: turns(false) } });
  await middle.locator("#overviewTranscript .turn-text").nth(1).click();
  await middle.waitForFunction(() => speechLog.at(-1) === "Back to the tides.");
  assert.deepEqual(await current(middle), [2]);
  // at the end: Next into it ends the player, and so does a click on it, while playing or not
  const page = await made(t, { script: { title: "Tides", turns: turns(true) } });
  await page.locator("#btnOverviewPlay").click();
  await page.locator("#btnOverviewNext").click();
  await page.waitForFunction(() => speechLog.at(-1) === "And that is the show.");
  await page.locator("#btnOverviewNext").click();
  await page.waitForFunction(() => !voiceCurrent);
  assert.deepEqual([await page.locator("#btnOverviewPlay").textContent(), await current(page), (await bad(page))[1]], ["Play", [0], "false"], "ended: ready to play again from the start, and no error");
  assert.doesNotMatch((await bad(page))[0], /Cannot read properties/);
  await page.locator("#overviewTranscript .turn-text").nth(2).click();
  assert.deepEqual([await page.evaluate(() => !!voiceCurrent), await current(page), await page.locator("#overviewStatus").evaluate(el => el.dataset.bad)], [false, [0], "false"], "clicked while idle: nothing plays, nothing is said to be wrong");
  await page.locator("#btnOverviewPlay").click();
  await page.waitForFunction(() => speechLog.at(-1) === "Welcome to the show about tides.");
  assert.equal(await page.evaluate(() => !!voiceCurrent), true, "and Play still plays the script from its start");
  await page.locator("#overviewTranscript .turn-text").nth(2).click();
  await page.waitForFunction(() => !voiceCurrent);
  assert.deepEqual([await page.locator("#btnOverviewPlay").textContent(), await current(page), (await bad(page))[1]], ["Play", [0], "false"], "clicked while playing: the player ends");
});

test("a citation in the transcript closes the dialog and shows its source", async t => {
  const page = await made(t);
  await page.locator("#overviewTranscript li").nth(2).locator("button.citation").click();
  assert.equal(await page.locator("#overviewDialog").evaluate(d => d.open), false);
  assert.deepEqual(await page.evaluate(() => [sourceSelect.value === workspace.sources[1].id, document.getElementById("tabSources").getAttribute("aria-selected")]), [true, "true"]);
});

test("keeping the overview saves it with the workspace: it is back after a reload, and removing it takes it out again", async t => {
  const page = await made(t);
  assert.equal(await page.locator("#btnOverviewSave").getAttribute("aria-pressed"), "false");
  await page.locator("#btnOverviewSave").click();
  await page.waitForFunction(() => document.getElementById("btnOverviewSave").getAttribute("aria-pressed") === "true");
  assert.equal(await page.locator("#overviewMeta").textContent(), "Written by test-model · model.test · cloud · 4 turns · kept with this workspace");
  await page.reload();
  await page.waitForFunction(() => workspace.overview);
  await page.locator("#tabStudio").click();
  await open(page);
  assert.equal(await page.locator("#overviewPlayer").isVisible(), true, "the kept script, without asking the model");
  assert.equal(await page.evaluate(() => testRequests.length), 0);
  assert.equal(await page.locator("#overviewMeta").textContent(), "Written by test-model · 4 turns · kept with this workspace");
  assert.equal(await page.locator("#overviewTranscript li").count(), 4);
  await page.locator("#btnOverviewSave").click();
  // the button is unpressed once the workspace is saved without the overview (overview.js); workspace.overview is gone before that save starts
  await page.waitForFunction(() => document.getElementById("btnOverviewSave").getAttribute("aria-pressed") === "false");
  assert.equal(await page.evaluate(() => workspace.overview), undefined);
  await page.reload();
  await page.waitForFunction(() => workspace.sources.length === 2);
  assert.equal(await page.evaluate(() => workspace.overview), undefined);
});

test("a kept overview travels with an exported workspace, drops citations to sources that are gone, and a malformed one is refused", async t => {
  const page = await made(t);
  await page.locator("#btnOverviewSave").click();
  await page.waitForFunction(() => workspace.overview);
  await page.keyboard.press("Escape");
  const file = await page.evaluate(async () => JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: await portableValue(workspaceSnapshot()) }));
  assert.deepEqual(JSON.parse(file).workspace.overview.turns.map(turn => turn.host), ["A", "B", "A", "B"]);
  const fewer = JSON.parse(file);
  fewer.workspace.sources.splice(1, 1); // the Moon is not in the imported workspace
  await page.evaluate(text => importWorkspace(text), JSON.stringify(fewer));
  await page.locator("#tabStudio").click();
  await open(page);
  assert.deepEqual(await page.locator("#overviewTranscript button.citation").allTextContents(), ["[S1]", "[S1]"], "[S2] went with its source");
  assert.equal(await page.locator("#overviewTranscript li").nth(2).locator(".turn-text").textContent(), "The Sun adds a smaller pull of its own. Together they make the spring tides.");
  const bad = JSON.parse(file);
  bad.workspace.overview = { turns: "none" };
  assert.equal(await page.evaluate(text => importWorkspace(text).then(() => "imported", e => e.message), JSON.stringify(bad)), "Invalid audio overview.");
});

test("the transcript downloads as Markdown with its sources and chapters", async t => {
  const page = await made(t);
  const download = page.waitForEvent("download");
  await page.locator("#btnOverviewText").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "Why the sea rises twice a day.md");
  assert.equal(readFileSync(await file.path(), "utf8"), [
    "# Why the sea rises twice a day", "", "Sources:", "- [S1] Tides — https://example.test/tides", "- [S2] Moon — https://example.test/moon", "",
    "## The Moon's pull", "", "**Host A:** " + SCRIPT.turns[0].text, "", "**Host B:** " + SCRIPT.turns[1].text, "",
    "## The Sun's part", "", "**Host A:** " + SCRIPT.turns[2].text, "", "**Host B:** " + SCRIPT.turns[3].text, "", ].join("\n"));
});

// ---------- a speech server ----------
async function serverPage(t, type, reply, options) {
  const page = await made(t, options);
  const seen = [];
  await page.route("http://127.0.0.1:9000/v1/audio/speech", route => {
    seen.push(route.request().postDataJSON());
    route.fulfill({ status: 200, contentType: type, headers: { "access-control-allow-origin": "*" }, body: reply(seen.length) });
  });
  await page.evaluate(() => saveCfg({ speech: { engine: "server", preset: "", rate: 1, browserVoices: ["", ""], base: "http://127.0.0.1:9000/v1", model: "kokoro", voices: ["af_bella", "am_michael"] } }));
  return { page, seen };
}

test("a browser's voices cannot be saved as a file, so the audio button is off and says why", async t => {
  const page = await made(t);
  assert.equal(await page.locator("#btnOverviewAudio").isDisabled(), true);
  assert.equal(await page.locator("#btnOverviewAudio").getAttribute("title"), "A browser's voices cannot be saved as a file. Choose a speech server in Settings → Audio.");
});

test("a speech server speaks the turns in order with its two voices, and the whole overview downloads as one WAV file", async t => {
  const { page, seen } = await serverPage(t, "audio/wav", () => wav(0.2, 8000));
  await page.evaluate(() => overviewRender());
  await page.locator("#btnOverviewPlay").click();
  await page.waitForFunction(() => !voiceCurrent && overviewTurn === 0 && !overviewPlayer, null, { timeout: 20000 });
  assert.deepEqual(seen.map(r => [r.voice, r.input]), SPOKEN.map((text, i) => [i % 2 ? "am_michael" : "af_bella", text]));
  assert.deepEqual(seen.map(r => r.model), ["kokoro", "kokoro", "kokoro", "kokoro"]);
  assert.equal(await page.locator("#btnOverviewAudio").isDisabled(), false);
  const download = page.waitForEvent("download");
  await page.locator("#btnOverviewAudio").click();
  const file = await download, bytes = readFileSync(await file.path());
  assert.equal(file.suggestedFilename(), "Why the sea rises twice a day.wav");
  // four clips of 0.2 s at 8 kHz mono 16-bit: 1,600 samples = 3,200 bytes each, 12,800 in all under one 44-byte header
  assert.equal(seen.length, 4, "the turns that were played are not asked for again");
  assert.deepEqual([bytes.length, bytes.toString("latin1", 0, 4), bytes.readUInt32LE(4), bytes.toString("latin1", 8, 12), bytes.readUInt32LE(24), bytes.readUInt32LE(40)], [12844, "RIFF", 12836, "WAVE", 8000, 12800]);
});

test("MP3 clips are joined as they are, in the order of the turns", async t => {
  const { page, seen } = await serverPage(t, "audio/mpeg", n => Buffer.from([0xff, 0xfb, 0x90, n]));
  await page.evaluate(() => overviewRender());
  const download = page.waitForEvent("download");
  await page.locator("#btnOverviewAudio").click();
  const file = await download;
  assert.equal(file.suggestedFilename(), "Why the sea rises twice a day.mp3");
  assert.deepEqual([...readFileSync(await file.path())], [0xff, 0xfb, 0x90, 1, 0xff, 0xfb, 0x90, 2, 0xff, 0xfb, 0x90, 3, 0xff, 0xfb, 0x90, 4]);
  assert.deepEqual(seen.map(r => r.voice), ["af_bella", "am_michael", "af_bella", "am_michael"]);
});

// ---------- what can go wrong ----------
test("the script is asked for with the least reasoning the model allows: off where it can be, else its lightest level, with the headroom of that level", async t => {
  const asked = async preset => {
    const page = await ready(t);
    await page.evaluate(preset => saveProfile(cfg.selection, { preset }), preset);
    await page.evaluate(script => testAnswers.push(JSON.stringify(script)), SCRIPT);
    await open(page);
    await page.locator("#btnOverviewMake").click();
    await page.locator("#overviewPlayer").waitFor();
    return page.evaluate(() => { const { max_tokens, chat_template_kwargs } = testRequests[0].body; return { max_tokens, chat_template_kwargs }; });
  };
  // the GLM preset can turn thinking off (headroom 0); gpt-oss cannot, and its lightest level is low (headroom 8,000). 16 turns ask for 3,160 tokens.
  assert.deepEqual(await asked("glm"), { max_tokens: 3160, chat_template_kwargs: { enable_thinking: false } });
  assert.deepEqual(await asked("gptoss"), { max_tokens: 3160 + 8000, chat_template_kwargs: { reasoning_effort: "low" } });
});

// The sources take what the window leaves beside the script's own answer (16 turns: 3,160 tokens) and level (Off on the GLM preset: no
// headroom), not beside the chat's Length and level (Max: 96,000 tokens, more than a window of 40,000 holds, which left 2,000 characters):
// (40,000 − 3,160 − 0 − 2,000) × 3.0 = 104,520 characters, less the request's own system message and ask
test("the script's request carries what the window leaves beside its own answer and level, not beside the chat's", async t => {
  const page = await ready(t, { sources: [{ ...SOURCES[0], text: "Ω".repeat(200000) }] });
  await page.evaluate(() => saveProfile(cfg.selection, { preset: "glm", level: "max", contextTokens: 40000 }));
  await page.evaluate(script => testAnswers.push(JSON.stringify(script)), SCRIPT);
  await open(page);
  await page.locator("#btnOverviewMake").click();
  await page.locator("#overviewPlayer").waitFor();
  const [sent, system, ask, max] = await page.evaluate(() => { const { messages, max_tokens } = testRequests[0].body; return [messages[1].content.split("Ω").length - 1, messages[0].content.length, messages[2].content.length, max_tokens]; });
  assert.deepEqual([sent, max], [104520 - system - ask, 3160]);
});

test("a reply that is not a script, and a server that refuses, are said in the dialog and the button is ready again", async t => {
  const page = await ready(t);
  await page.evaluate(() => testAnswers.push("I cannot write that."));
  await open(page);
  await page.locator("#btnOverviewMake").click();
  await page.waitForFunction(() => document.getElementById("overviewStatus").dataset.bad === "true");
  assert.equal(await status(page), "The model did not write a script that could be read. Try again, or choose another model.");
  assert.equal(await page.locator("#btnOverviewMake").isDisabled(), false);
  assert.equal(await page.locator("#err").isVisible(), false, "the error is in the dialog, where the user is looking");
  await page.evaluate(() => { testHold = true; });
  await page.locator("#btnOverviewMake").click();
  await page.waitForFunction(() => testRequests.length === 2);
  await page.evaluate(() => testRequests[1].finish('{"error":"boom"}', 500));
  await page.waitForFunction(() => /^500/.test(document.getElementById("overviewStatus").textContent));
});

test("Stop ends the request and says so", async t => {
  const page = await ready(t);
  await page.evaluate(() => { testHold = true; });
  await open(page);
  await page.locator("#btnOverviewMake").click();
  await page.locator("#btnOverviewStop").waitFor();
  assert.equal(await page.locator("#btnOverviewMake").isDisabled(), true);
  await page.locator("#btnOverviewStop").click();
  await page.waitForFunction(() => document.getElementById("overviewStatus").textContent === "Stopped.");
  assert.deepEqual([await page.locator("#btnOverviewStop").isVisible(), await page.locator("#btnOverviewMake").isDisabled(), await page.evaluate(() => !!aborter)], [false, false, false]);
});

test("a server without JSON schemas is asked again in words only, and remembered", async t => {
  const page = await ready(t);
  await page.evaluate(() => { testHold = true; });
  await open(page);
  await page.locator("#btnOverviewMake").click();
  await page.waitForFunction(() => testRequests.length === 1);
  await page.evaluate(() => testRequests[0].finish('{"error":{"message":"Unsupported response_format type json_schema"}}', 400));
  await page.waitForFunction(() => testRequests.length === 2);
  assert.deepEqual(await page.evaluate(() => ["response_format" in testRequests[0].body, "response_format" in testRequests[1].body]), [true, false]);
  await page.evaluate(script => testRequests[1].finish(JSON.stringify(script)), SCRIPT);
  await page.locator("#overviewPlayer").waitFor();
  await page.locator("#btnOverviewAgain").click();
  await page.locator("#btnOverviewMake").click();
  await page.waitForFunction(() => testRequests.length === 3);
  assert.equal(await page.evaluate(() => "response_format" in testRequests[2].body), false, "the model that refused is not asked for a schema again");
});

test("a request that is too long is sent again with less of the sources", async t => {
  const long = [{ ...SOURCES[0], text: "Tides rise and fall. ".repeat(1000) }]; // 21,000 characters
  const page = await ready(t, { sources: long });
  await page.evaluate(() => { testHold = true; });
  await open(page);
  await page.locator("#btnOverviewMake").click();
  await page.waitForFunction(() => testRequests.length === 1);
  // vLLM's refusal: the window is 1,000 tokens and the request had 5,000. Whatever the numbers, the retry is cut down to the smallest budget, 2,000 characters
  await page.evaluate(() => testRequests[0].finish('{"error":{"message":"This model\'s maximum context length is 1000 tokens. However, you requested 5000 tokens (1800 in the messages, 3200 in the completion)."}}', 400));
  await page.waitForFunction(() => testRequests.length === 2);
  const sizes = await page.evaluate(() => testRequests.map(r => r.body.messages[1].content.length));
  assert.ok(sizes[0] > 21000, "the whole source first: " + sizes[0]);
  assert.ok(sizes[1] < 2300, "then 2,000 characters of it: " + sizes[1]);
  assert.match(await status(page), /Too long for this model/);
});

test("a local-only workspace does not send its sources to a cloud model", async t => {
  const page = await ready(t);
  await page.evaluate(() => { workspace.localOnly = true; });
  await open(page);
  await page.locator("#btnOverviewMake").click();
  await page.waitForFunction(() => document.getElementById("overviewStatus").dataset.bad === "true");
  assert.equal(await status(page), "This workspace is local-only, and model.test is not on this machine or network. Choose a local model.");
  assert.equal(await page.evaluate(() => testRequests.length), 0);
});

test("without sources there is nothing to talk about, and sources that were added but not read are read first", async t => {
  const empty = await ready(t, { sources: [] });
  await open(empty);
  await empty.locator("#btnOverviewMake").click();
  await empty.waitForFunction(() => document.getElementById("overviewStatus").dataset.bad === "true");
  assert.equal(await status(empty), "Add a source to this workspace first: the overview is made from what the sources say.");
  const queued = await ready(t, { sources: [] });
  await queued.evaluate(async script => { testAnswers.push(JSON.stringify(script)); await addTabSources(testTabs.slice(0, 2)); selectReader("studio"); }, SCRIPT);
  await open(queued);
  await queued.locator("#btnOverviewMake").click();
  await queued.locator("#overviewPlayer").waitFor();
  const text = await queued.evaluate(() => testRequests[0].body.messages[1].content);
  assert.match(text, /^\[S1\] Document 1\nType: article\nURL: https:\/\/example\.test\/doc-1\nSource 1 full text\. /);
  assert.deepEqual(await queued.evaluate(() => workspace.sources.map(s => s.status)), ["loaded", "loaded"]);
});

test("without a speech server set up, the script is written and playing says what is missing", async t => {
  const page = await made(t);
  await page.evaluate(() => { cfg.speech.engine = "server"; });
  await page.locator("#btnOverviewPlay").click();
  await page.waitForFunction(() => document.getElementById("overviewStatus").dataset.bad === "true");
  assert.equal(await status(page), "A speech server is not set up. Choose an endpoint and model in Settings → Audio.");
  assert.equal(await page.locator("#btnOverviewPlay").textContent(), "Play");
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`the audio overview dialog passes axe at ${width}px in the ${theme} theme, before and after the script`, async t => {
  const page = await ready(t, { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, help: v.help, targets: v.nodes.map(n => n.target) })));
  await page.evaluate(script => testAnswers.push(JSON.stringify(script)), SCRIPT);
  await open(page);
  assert.deepEqual(await violations(), [], "before the script");
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/overview-make-${width}-${theme}.png` });
  await page.locator("#btnOverviewMake").click();
  await page.locator("#overviewPlayer").waitFor();
  await page.locator("#btnOverviewPlay").click();
  await page.waitForFunction(() => speechLog.length === 1);
  await page.evaluate(() => speechFinish());
  await page.waitForFunction(() => speechLog.length === 2);
  assert.deepEqual(await violations(), [], "with the script playing");
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  if (process.env.TEST_SHOTS) await page.screenshot({ path: `${process.env.TEST_SHOTS}/overview-player-${width}-${theme}.png` });
});
