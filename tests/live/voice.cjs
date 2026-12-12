// Live checks of the voice features in the installed extension. Not part of npm test; each prints one JSON line per result.
//   ZAI_API_KEY=<key> node tests/live/voice.cjs read-aloud        a real Z.AI answer read with the browser's own voices (headed Chromium, volume 3%)
//   WHISPER=<base> node tests/live/voice.cjs dictate <clip.wav>   a WAV clip through Chromium's fake microphone and a whisper.cpp server
//                                                                (base defaults to http://127.0.0.1:9099/v1)
//   ZAI_API_KEY=<key> node tests/live/voice.cjs overview          an audio overview of two fixture pages on glm-5.4, spoken by a SAPI speech server
// <key> is a Z.AI Coding Plan key: it is handed to the extension's storage in a temporary browser profile that goes with the
// browser, and it is never printed. The text sent to the model is a public fixture.
const { createServer } = require("node:http");
const { readFileSync } = require("node:fs");
const { join, resolve } = require("node:path");
const { chromium } = require("playwright");
const { listen } = require("./sapi-speech-server.cjs");

const ROOT = resolve(__dirname, "../..");
const [mode, clip] = process.argv.slice(2);
const out = (label, value) => console.log(JSON.stringify({ label, ...value }));
const sleep = ms => new Promise(done => setTimeout(done, ms));

async function open({ headless = true, args = [], width = 1000, height = 900 } = {}) {
  const context = await chromium.launchPersistentContext("", { channel: "chromium", headless, viewport: { width, height }, args: [`--disable-extensions-except=${ROOT}`, `--load-extension=${ROOT}`, ...args] });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  await worker.evaluate(() => chrome.storage.local.set({ rememberHistory: false }));
  const panel = await context.newPage();
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  return { context, panel };
}

const zai = (panel, model) => panel.evaluate(async ({ key, model }) => {
  const conn = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" });
  await saveCfg({ connections: [conn], length: "short" });
  await saveSecret(conn.id, key);
  await refreshModels(conn);
  await selectModel(conn.id, model);
}, { key: process.env.ZAI_API_KEY, model });

// the fixture pages of tests/fixtures/pages on a local address, opened in tabs of the browser and added to the panel's workspace
async function pages(context, panel, names) {
  const site = createServer((req, res) => { try { res.setHeader("Content-Type", "text/html"); res.end(readFileSync(join(ROOT, "tests/fixtures/pages", req.url.slice(1)))); } catch { res.writeHead(404).end(); } });
  await new Promise(done => site.listen(0, "127.0.0.1", done));
  for (const name of names) await (await context.newPage()).goto(`http://127.0.0.1:${site.address().port}/${name}`);
  await panel.bringToFront();
  await panel.evaluate(async names => { await addTabSources((await chrome.tabs.query({})).filter(tab => names.some(name => tab.url.endsWith("/" + name)))); }, names);
  return site;
}

async function readAloud() {
  const { context, panel } = await open({ headless: false });
  const site = await pages(context, panel, ["news.html"]);
  await zai(panel, "glm-5.3-flash");
  const voices = await panel.evaluate(() => speechSynthesis.getVoices().map(v => `${v.name} (${v.lang}${v.localService ? "" : ", online"})`));
  out("voices", { count: voices.length, voices });
  await panel.evaluate(() => { const speak = speechSynthesis.speak.bind(speechSynthesis); speechSynthesis.speak = u => { u.volume = 0.03; speak(u); }; cfg.speech.rate = 1.5; });
  await panel.evaluate(() => { document.getElementById("chatInput").value = "In three short sentences: what did the council approve, and when does work start?"; return sendFollowUp(); });
  await panel.waitForFunction(() => !aborter && conversationTurns.length === 1, null, { timeout: 120000 });
  const answer = await panel.evaluate(() => conversationTurns[0].answer);
  out("answer", { chars: answer.length, text: answer.slice(0, 400), error: await panel.evaluate(() => document.getElementById("err").textContent) });
  const row = panel.locator(".chat-a .answer-voice");
  const state = () => panel.evaluate(() => ({ speaking: speechSynthesis.speaking, paused: speechSynthesis.paused, marked: [...(CSS.highlights.get("kw-reading") || [])].map(r => r.toString()) }));
  await row.getByRole("button", { name: "Read aloud" }).click();
  const seen = [];
  for (let i = 0; i < 400 && seen.length < 3; i++) {
    const { marked, speaking } = await state();
    if (marked[0] && marked[0] !== seen.at(-1)) seen.push(marked[0]);
    if (!speaking && seen.length && !marked.length) break; // read to the end
    await sleep(150);
  }
  out("highlight advanced", { sentences: seen });
  await row.getByRole("button", { name: "Stop" }).click();
  await sleep(500);
  const afterStop = await state();
  out("stop", { speaking: afterStop.speaking, marked: afterStop.marked, buttonAfter: await row.locator("button").first().textContent() });
  // pause, stop, then read again: a reading that was paused and stopped must not leave the next one silent
  await row.getByRole("button", { name: "Read aloud" }).click();
  await sleep(600);
  await row.getByRole("button", { name: "Pause" }).click();
  await sleep(300);
  const paused = await state();
  await row.getByRole("button", { name: "Stop" }).click();
  await sleep(500);
  await row.getByRole("button", { name: "Read aloud" }).click();
  await sleep(1500);
  const again = await state();
  await row.getByRole("button", { name: "Stop" }).click();
  out("pause, stop, read again", { pausedWhilePaused: paused.paused, speakingAfterRestart: again.speaking, pausedAfterRestart: again.paused, marked: again.marked });
  await context.close(); site.close();
}

async function dictate() {
  const base = process.env.WHISPER || "http://127.0.0.1:9099/v1", wav = readFileSync(clip), seconds = (wav.readUInt32LE(wav.indexOf("data") + 4)) / wav.readUInt32LE(28);
  const { context, panel } = await open({ args: ["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream", `--use-file-for-fake-audio-capture=${clip}%noloop`] });
  await panel.evaluate(base => saveCfg({ audio: { preset: "", base, model: "whisper", language: "en" } }), base);
  const t0 = Date.now();
  await panel.locator("#btnMic").click();
  await panel.waitForFunction(() => document.getElementById("btnMic").getAttribute("aria-pressed") === "true");
  await sleep((seconds + 1.5) * 1000);
  const stoppedAt = Date.now();
  await panel.locator("#btnMic").click();
  await panel.waitForFunction(() => document.getElementById("chatInput").value !== "" || document.getElementById("err").textContent, null, { timeout: 180000 });
  out("dictation", { clipSeconds: +seconds.toFixed(2), recordedSeconds: +((stoppedAt - t0) / 1000).toFixed(1), transcribedInSeconds: +((Date.now() - stoppedAt) / 1000).toFixed(1), transcript: await panel.locator("#chatInput").inputValue(), error: await panel.locator("#err").textContent() });
  await context.close();
}

async function overview() {
  const speech = await listen(0);
  const { context, panel } = await open();
  const site = await pages(context, panel, ["news.html", "forum.html"]);
  await zai(panel, "glm-5.4");
  await panel.evaluate(port => saveCfg({ speech: { engine: "server", preset: "", rate: 2, browserVoices: ["", ""], base: `http://127.0.0.1:${port}/v1`, model: "sapi", voices: ["Microsoft David Desktop", "Microsoft Zira Desktop"] } }), speech.port);
  await panel.locator("#tabStudio").click();
  await panel.locator("#btnOverview").click();
  // every model request is timed: first token, whole stream, and what the server reports it used
  await panel.evaluate(() => { const real = chatStream; window.chatTimes = []; chatStream = async function* (...args) { const t0 = performance.now(); let first = null, usage; for await (const d of real(...args)) { first ??= performance.now() - t0; if (d.usage) usage = d.usage; yield d; } chatTimes.push({ firstMs: Math.round(first), totalMs: Math.round(performance.now() - t0), usage, body: args[0].max_tokens, format: !!args[2].responseFormat }); }; });
  const t0 = Date.now();
  await panel.locator("#btnOverviewMake").click();
  await panel.waitForFunction(() => !document.getElementById("overviewPlayer").hidden || document.getElementById("overviewStatus").dataset.bad === "true", null, { timeout: 300000 });
  const written = await panel.evaluate(() => ({ error: document.getElementById("overviewStatus").dataset.bad === "true" ? document.getElementById("overviewStatus").textContent : "",
    title: overview?.title, via: overview?.via && viaLabel(overview.via), turns: overview?.turns, chapters: overview && overviewChapters(overview), refs: workspace.sources.map(s => s.ref) }));
  const cites = (written.turns || []).map(t => [...t.text.matchAll(/\[(S\d+)[^\]]*\]/g)].map(m => m[1]));
  out("script", { seconds: +((Date.now() - t0) / 1000).toFixed(1), error: written.error, title: written.title, via: written.via, turns: written.turns?.length, chapters: written.chapters, refsInWorkspace: written.refs,
    requests: await panel.evaluate(() => chatTimes), schemaRefused: await panel.evaluate(() => overviewPlain.size > 0), turnsThatCite: cites.filter(c => c.length).length, refsCited: [...new Set(cites.flat())], citedUnknown: cites.flat().filter(r => !written.refs.includes(r)), hosts: (written.turns || []).map(t => t.host).join(""), first: written.turns?.[0], last: written.turns?.at(-1) });
  if (written.error) return;
  await panel.locator("#btnOverviewPlay").click();
  const visited = [], chapters = [], t1 = Date.now();
  while (await panel.evaluate(() => !!overviewPlayer) && Date.now() - t1 < 360000) {
    const { turn, chapter } = await panel.evaluate(() => ({ turn: overviewTurn, chapter: document.querySelector('#overviewChapters button[aria-current="true"]')?.textContent }));
    if (visited.at(-1) !== turn) visited.push(turn);
    if (chapter && chapters.at(-1) !== chapter) chapters.push(chapter);
    await sleep(200);
  }
  out("playback", { seconds: +((Date.now() - t1) / 1000).toFixed(1), turnsVisited: visited, chaptersVisited: chapters, speechRequests: speech.requests.length, voicesUsed: [...new Set(speech.requests.map(r => r.voice))], endedAtStart: await panel.evaluate(() => overviewTurn === 0 && !overviewPlayer) });
  const download = panel.waitForEvent("download");
  await panel.locator("#btnOverviewAudio").click();
  const file = await download, bytes = readFileSync(await file.path());
  // the SAPI WAV has its format chunk 18 bytes long, so the chunks are walked to find the data
  let at = 12, dataSize = 0;
  while (at + 8 <= bytes.length) { const id = bytes.toString("latin1", at, at + 4), size = bytes.readUInt32LE(at + 4); if (id === "data") { dataSize = size; break; } at += 8 + size + (size & 1); }
  out("audio download", { name: file.suggestedFilename(), bytes: bytes.length, riffSize: bytes.readUInt32LE(4), dataSize, sampleRate: bytes.readUInt32LE(24), seconds: +(dataSize / bytes.readUInt32LE(28)).toFixed(1), sameRequestsAsPlayed: speech.requests.length });
  await context.close(); site.close(); speech.close();
}

({ "read-aloud": readAloud, dictate, overview })[mode]?.().catch(e => { console.error(String(e.stack || e).replace(/Bearer\s+\S+/g, "Bearer ***")); process.exit(1); });
