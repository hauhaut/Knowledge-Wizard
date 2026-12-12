// Live checks of the chat pipeline against a local llama-server. Not part of npm test; each command prints one JSON line per result.
// The server has one slot, so every command sends its requests one after another, and keeps its answers short.
//   node tests/live/chat.cjs overflow [host:port]   a source bigger than the window: the real refusal, the shrunk retry, the calibrated ratio
//   node tests/live/chat.cjs continue [host:port]   a real length cut, then Continue twice
//   node tests/live/chat.cjs image [host:port]      the tokens two screenshot-sized images cost
//   node --test tests/live/chat-thinking.cjs        the reasoning block on real reasoning at the Default level (Playwright; TEST_SHOTS=<dir> saves screenshots)
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { deflateSync } = require("node:zlib");
const { panel, article } = require("../unit/loader.cjs");

const [mode, arg] = process.argv.slice(2);
const base = "http://" + (arg || "127.0.0.1:8080");
const out = (label, value) => console.log(JSON.stringify({ label, ...value }));
const plain = value => JSON.parse(JSON.stringify(value));

// the panel code in node, talking to the real server: connection saved, models read (the window comes from /props), model selected
async function open() {
  const h = panel({ live: true, stored: {} });
  await h.run("loadCfg()");
  const found = await h.run(`(async () => { const conn = newConnection("local", ${JSON.stringify(base)}); globalThis.conn = conn; await saveCfg({ connections: [conn] }); const found = await discover(conn.base, ""); await saveCfg({ connections: [{ ...conn, engine: found.engine }], catalogs: { [conn.id]: catalogWith(conn.id, found.models) } }); await selectModel(conn.id, found.models[0].id); await ensureLevels(cfg.selection); return found; })()`);
  out("server", { engine: found.engine, model: found.models[0].id, window: plain(h.run("contextWindow(cfg.selection)")), levels: plain(h.run("levelInfo(cfg.selection)")) });
  // every chat request is logged with its size and, when refused, the server's own words
  const real = h.ctx.fetch, requests = [];
  h.ctx.fetch = async (url, options = {}) => {
    const r = await real(url, options);
    if (/chat\/completions$/.test(String(url))) {
      const body = JSON.parse(options.body);
      requests.push({ bodyBytes: options.body.length, textChars: body.messages.reduce((n, m) => n + (typeof m.content === "string" ? m.content.length : m.content.filter(p => p.type === "text").reduce((k, p) => k + p.text.length, 0)), 0), max_tokens: body.max_tokens, status: r.status, ...(r.ok ? {} : { refusal: (await r.clone().text()).slice(0, 300) }) });
    }
    return r;
  };
  return { h, requests };
}
const thinkingOff = h => h.run(`(async () => { await saveProfile(cfg.selection, { level: "off" }); return resolveLevel(cfg.selection); })()`);

async function overflow() {
  const { h, requests } = await open();
  console.log("thinking:", await thinkingOff(h));
  // real text: the Playwright type definitions in this repository's node_modules, 1,200,000 characters of API prose and code
  const read = file => readFileSync(resolve(__dirname, "../../node_modules", file), "utf8");
  const text = (read("playwright-core/types/types.d.ts") + read("playwright-core/types/protocol.d.ts")).slice(0, 1200000);
  h.chrome.scripting.executeScript = async () => [{ result: { ...article, title: "Playwright type definitions", text, totalChars: text.length } }];
  // a window the user typed that the server does not have (1,000,000 tokens), and a character limit that lets the source through whole
  await h.run("saveCfg({ contextTokens: 1000000, maxChars: 2000000, length: 'short' })");
  h.ctx.phases = [];
  h.run("setPhase = text => phases.push(text)");
  const t0 = Date.now();
  await h.run('summarize("auto")');
  out("overflow", { totalSeconds: Math.round((Date.now() - t0) / 1000), requests, phases: h.ctx.phases.filter(p => /Too long/.test(p)), status: h.run("workspace.sources[0].status"), usedChars: h.run("workspace.sources[0].usedChars"), summary: String(h.run("workspace.sources[0].summary")).slice(0, 120) });
  const usage = plain(h.run("workspace.lastUsage")), sent = requests.at(-1).textChars;
  out("calibration", { serverPromptTokens: usage.input, charsSent: sent, serverCharsPerToken: +(sent / usage.input).toFixed(3), calibratedCharsPerToken: h.run("charsPerToken()"), stored: plain(h.run("cfg.profiles[targetKey(cfg.selection)].charsPerToken")) });
  out("window", { contextWindow: plain(h.run("contextWindow(cfg.selection)")), error: h.node("err").textContent });
}

async function cont() {
  const { h, requests } = await open();
  console.log("thinking:", await thinkingOff(h));
  h.run("ANSWER_TOKENS.short = 40; cfg.length = 'short'"); // a small answer budget, so the answer is cut
  h.run(`workspace.sources = [{ id: "a", ref: "S1", title: "Tides", url: "https://example.test/tides", status: "loaded", kind: "article", text: "Tides are the rise and fall of sea levels caused by the combined effects of the gravitational forces exerted by the Moon and the Sun, and the rotation of the Earth. Most places have two high tides and two low tides a day." }]`);
  h.node("chatInput").value = "Explain in detail how ocean tides work.";
  await h.run("sendFollowUp()");
  out("first", { fin: h.run("conversationTurns[0].usage.fin"), answer: h.run("conversationTurns[0].answer") });
  for (const n of [1, 2]) {
    const before = h.run("conversationTurns[0].answer");
    await h.run("continueAnswer(turnBox.get(conversationTurns[0]).a)");
    const sent = requests.at(-1);
    out("continue " + n, { fin: h.run("conversationTurns[0].usage.fin"), requestStatus: sent.status, seam: h.run("conversationTurns[0].answer").slice(Math.max(0, before.length - 50), before.length + 60), joined: h.run("conversationTurns[0].answer") });
  }
}

// a solid PNG of the given size, for the image-token count
const crc = buf => { let c, crc32 = ~0; for (const byte of buf) { c = (crc32 ^ byte) & 255; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc32 = (crc32 >>> 8) ^ c; } return ~crc32 >>> 0; };
function png(width, height) {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), head = Buffer.alloc(4), tail = Buffer.alloc(4); head.writeUInt32BE(data.length); tail.writeUInt32BE(crc(body)); return Buffer.concat([head, body, tail]); };
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const row = Buffer.alloc(1 + width * 3); for (let x = 0; x < width; x++) { row[1 + x * 3] = (x * 255 / width) | 0; row[2 + x * 3] = 90; row[3 + x * 3] = 160; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
async function image() {
  const { h } = await open();
  console.log("thinking:", await thinkingOff(h));
  let baseline;
  for (const [w, hgt] of [[0, 0], [1280, 800], [2400, 1200]]) {
    h.ctx.args = { content: w ? [{ type: "text", text: "Reply with one word." }, { type: "image_url", image_url: { url: "data:image/png;base64," + png(w, hgt).toString("base64") } }] : "Reply with one word.", max_tokens: 4 };
    const usage = plain(await h.run(`(async () => { let usage; for await (const d of chatStream({ messages: [{ role: "user", content: args.content }], max_tokens: args.max_tokens }, new AbortController().signal, { level: "off" })) if (d.usage) usage = d.usage; return usage; })()`));
    baseline ??= usage.prompt_tokens;
    out("image", { width: w, height: hgt, promptTokens: usage.prompt_tokens, imageTokens: usage.prompt_tokens - baseline });
  }
}

({ overflow, continue: cont, image })[mode]?.().catch(e => { console.error(e); process.exit(1); });
if (!["overflow", "continue", "image"].includes(mode)) console.log("usage: node tests/live/chat.cjs overflow|continue|image [host:port]");
