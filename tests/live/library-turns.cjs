// Live check of Library mode, Continue, Regenerate, Studio and a small context window on Z.AI, in the installed extension. Not part of npm test.
//   ZAI_API_KEY=<a Z.AI Coding Plan key> node tests/live/library-turns.cjs [model]
// The key is handed to an ephemeral browser profile that is deleted when the run ends, and never printed or written anywhere
// else. model defaults to glm-5.3-flash. The content is the fixture library (30 sources as 10 workspaces) and one short public
// page; one JSON line per step.
//   1  a question about the open page
//   2  a question of the library, in Library mode: the model searches and reads
//   3  another, with an answer budget small enough that the answer stops at the limit
//   Continue on it: are the passages it read among the sources, and does the model search again
//   Regenerate: the tools are offered again, and the step log is the new answer's
//   Studio: flashcards from the sources, then a reload and History: are they back
//   a question under a window too small for the conversation: which turns are left out, and does the footer say so
const { mkdtempSync, rmSync } = require("node:fs");
const { execFileSync } = require("node:child_process");
const { tmpdir } = require("node:os");
const { resolve, basename } = require("node:path");
const { chromium } = require("playwright");
const { makeEntries } = require("../browser/library-util.cjs");

const [model = "glm-5.3-flash"] = process.argv.slice(2);
const key = process.env.ZAI_API_KEY;
const out = (label, value) => console.log(JSON.stringify({ label, ...value }));

const PAGE = { id: "page", ref: "S1", title: "A short history of the bicycle", url: "https://example.org/bicycle-history", kind: "article", status: "loaded", site: "example.org",
  text: "The first two-wheeled machine, Karl Drais's running machine of 1817, had no pedals: the rider pushed it along with his feet. Pedals on the front wheel came in the 1860s, and the high-wheel bicycle of the 1870s made that wheel as large as the rider's legs allowed, because one turn of the pedals was one turn of the wheel.\n\nThe safety bicycle appeared in 1885 with John Kemp Starley's Rover: two wheels of similar size, a chain drive to the rear wheel and the rider seated low between them. Pneumatic tyres, which John Boyd Dunlop patented in 1888, made it comfortable, and within a decade it had replaced the high-wheeler almost entirely.\n\nThe diamond frame of the 1890s is still the shape of most bicycles today." };
const PASSAGE = "should be fed every 12 hours"; // a sentence of the sourdough document, which only a read of it puts in a request

// One step in the panel, with the model's rounds recorded: whether each offered tools, which tool calls its request already carried, how many
// earlier turns it held, and whether its sources message held the sourdough passage. The result is printed as one JSON line, so its fields are
// read by whoever reads the output.
const step = (panel, label, action, arg) => Promise.race([
  panel.evaluate(async ({ action, arg, PASSAGE }) => {
    const rounds = [], original = window.chatStream;
    window.chatStream = async function* (req, signal, opts) {
      const round = { tools: !!req.tools && req.tool_choice !== "none", toolCalls: req.messages.flatMap(m => m.tool_calls || []).map(c => c.function.name), earlierTurns: req.messages.filter(m => m.role === "assistant" && !m.tool_calls).length, passageInSources: String(req.messages[1]?.content).includes(PASSAGE), max_tokens: req.max_tokens, prompt: null };
      rounds.push(round);
      for await (const d of original(req, signal, opts)) { if (d.usage?.prompt_tokens) round.prompt = d.usage.prompt_tokens; yield d; }
    };
    const actions = {
      ask: async ({ question, mode }) => { $("askMode").dataset.mode = mode; $("chatInput").value = question; await sendFollowUp(); },
      resume: () => continueAnswer(turnBox.get(conversationTurns.at(-1)).a),
      again: () => regenerateLast(),
    };
    const t0 = Date.now();
    try { await actions[action](arg); } finally { window.chatStream = original; }
    const turn = conversationTurns.at(-1), footer = [...document.querySelectorAll(".chat-a")].at(-1)?.querySelector(".answer-info")?.innerText;
    return { seconds: Math.round((Date.now() - t0) / 1000), error: $("err").hidden ? "" : $("err").textContent, turns: conversationTurns.length, answer: (turn?.answer || "").slice(0, 220), characters: (turn?.answer || "").length, fin: turn?.usage?.fin, log: turn?.library || null, left: turn?.left, footer,
      librarySources: workspace.sources.filter(s => s.kind === "library").map(s => [s.ref, s.included]), rounds };
  }, { action, arg, PASSAGE }),
  new Promise((_, reject) => setTimeout(() => reject(new Error("no answer in 300 s")), 300000)),
]).then(result => { out(label, result); return result; });

const ask = (panel, label, question, mode) => step(panel, label, "ask", { question, mode });

async function main() {
  const extension = resolve(__dirname, "../.."), profile = mkdtempSync(resolve(tmpdir(), "kw-live-"));
  const context = await chromium.launchPersistentContext(profile, { channel: "chromium", headless: true, viewport: { width: 420, height: 900 }, args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`] });
  try {
    const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
    const panel = await context.newPage(), url = `chrome-extension://${new URL(worker.url()).host}/src/panel/panel.html`;
    // init() has loaded the settings once bindSettings has filled the host field
    const open = async () => { await panel.goto(url); await panel.evaluate(() => panelReady); };
    await open();
    await panel.evaluate(async ({ key, model, entries, page }) => {
      const conn = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" });
      await saveCfg({ connections: [conn], rememberHistory: true });
      await saveSecret(conn.id, key);
      await refreshModels(conn);
      await selectModel(conn.id, model);
      await saveProfile(cfg.selection, { level: "off" }); // GLM-5.x on Z.AI cannot be switched off: this asks for its lightest level
      for (const entry of entries) await storeHistory("put", entry);
      await libraryOpen(); await libraryRebuild();
      newWorkspace(false);
      workspace.sources = [structuredClone(page)]; workspace.multi = true; renderWorkspace();
    }, { key, model, entries: makeEntries(Date.now() - 9 * 86400000), page: PAGE });
    out("setup", await panel.evaluate(() => ({ model: cfg.model, level: resolveLevel(cfg.selection), documents: libraryDocs.size, tools: libtoolsSupport(cfg.selection), window: contextWindow(cfg.selection) })));

    await ask(panel, "1 page", "In which year did the safety bicycle appear? Answer in one sentence.", "ask");
    await ask(panel, "2 library", "From what I saved in my library: what cone temperature is stoneware glaze fired to?", "library");
    // an answer budget that stops the answer: 60 tokens, and 140 for the reasoning this model does at its lightest level (it cannot be switched off)
    await panel.evaluate(async () => { ANSWER_TOKENS.medium = 60; await saveProfile(cfg.selection, { headroom: { low: 140 } }); });
    const third = await ask(panel, "3 library, cut", "From what I saved in my library: how often should a sourdough starter be fed, and how can I tell that it needs feeding? Explain in detail.", "library");
    await panel.evaluate(async () => { ANSWER_TOKENS.medium = 5000; await saveProfile(cfg.selection, { headroom: undefined }); });
    out("3 cut", { fin: third.fin, read: third.log?.refs });

    const cont = await step(panel, "continue", "resume");
    out("continue verdict", { sawPassageWithoutSearching: cont.rounds[0].passageInSources && !cont.rounds[0].toolCalls.length, toolsOffered: cont.rounds[0].tools, readsStillOffForLaterQuestions: cont.librarySources.every(([, included]) => included === false), logKept: !!cont.log });
    const again = await step(panel, "regenerate", "again");
    out("regenerate verdict", { toolsOffered: again.rounds[0].tools, searched: again.log?.searches, passageSentUpFront: again.rounds[0].passageInSources });

    // Studio: flashcards from the sources, then a reload, and the workspace opened from History
    await panel.locator("#tabStudio").click();
    await panel.locator("#studioKinds button", { hasText: "Flashcards" }).click();
    await panel.locator("#studioCount").fill("3");
    await panel.locator("#btnStudioMake").click();
    await panel.waitForFunction(() => document.querySelector(".studio-result") && !document.getElementById("btnStop").offsetParent, null, { timeout: 120000 });
    const made = await panel.locator(".studio-result h2").allTextContents(), id = await panel.evaluate(() => workspace.id);
    out("studio", { made, error: await panel.locator("#err").isVisible() ? await panel.locator("#err").textContent() : "" });
    await open();
    await panel.waitForFunction(() => workspace.studio?.outputs.length, null, { timeout: 30000 });
    await panel.locator("#tabStudio").click();
    const reloaded = await panel.locator(".studio-result h2").allTextContents();
    await panel.evaluate(() => newWorkspace(false));
    await panel.evaluate(id => restoreConversation(id), id);
    await panel.locator("#tabStudio").click();
    out("studio back", { reloaded, fromHistory: await panel.locator(".studio-result h2").allTextContents(), firstCard: await panel.locator(".flashcard .flash-side").first().textContent() });

    // a window too small for what has been said: the oldest turns are left out and the answer says so
    await panel.evaluate(async () => { await saveCfg({ contextTokens: 5000, length: "short" }); });
    const small = await ask(panel, "4 small window", "In one sentence: when did the high-wheel bicycle appear?", "ask");
    out("small window verdict", { turnsHeld: small.turns, earlierTurnsSent: small.rounds[0].earlierTurns, left: small.left, footer: small.footer });
  } finally {
    // The profile holds the key in the extension's storage: closing the browser can hang, so a browser still on it is stopped, and the profile is deleted
    await Promise.race([context.close(), new Promise(r => setTimeout(r, 10000))]);
    if (process.platform === "win32") execFileSync("powershell", ["-NoProfile", "-Command", `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${basename(profile)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`], { stdio: "ignore" });
    rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
}
main().catch(e => { console.error(String(e.stack || e.message).split(key).join("***")); process.exitCode = 1; }).finally(() => process.exit());
