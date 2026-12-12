// Live checks of the provider code against real servers. Not part of npm test; each command prints one JSON line per result.
//   node tests/live/providers.cjs local [host:port]      discovery, the level probe, then one tiny request per level
//   ZAI_API_KEY=<key> node tests/live/providers.cjs zai  one tiny request per mode on the Coding Plan; the key is kept in
//                                                        memory, never printed or written
//   node tests/live/providers.cjs openrouter             the public catalog through the real parser, checked against a second count
const { panel } = require("../unit/loader.cjs");

const [mode, arg] = process.argv.slice(2);
const out = (label, value) => console.log(JSON.stringify({ label, ...value }));
const PROMPT = "What is 17 times 23? Reply with just the number.";

async function open(connection, key) {
  const h = panel({ live: true, stored: {} });
  await h.run("loadCfg()");
  await h.run(`(async () => { const conn = ${connection}; await saveCfg({ connections: [conn] }); ${key ? "await saveSecret(conn.id, globalThis.liveKey);" : ""} globalThis.conn = conn; })()`);
  return h;
}

// one tiny request through chatStream: timings, reasoning seen, usage; the key never appears in what is printed
async function ask(h, label, target, opts = {}, secret = "") {
  const t0 = performance.now();
  h.ctx.args = { target, opts: { target, noFallback: true, ...opts } };
  const result = await h.run(`(async () => {
    const r = { status: 200, reasoningChars: 0, answer: "", firstMs: null, answerMs: null, fin: null, usage: null, via: null, error: null }, t0 = Date.now();
    try { for await (const d of chatStream({ messages: [{ role: "user", content: ${JSON.stringify(PROMPT)} }], max_tokens: 400 }, new AbortController().signal, args.opts)) {
      if ((d.c || d.r) && r.firstMs === null) r.firstMs = Date.now() - t0;
      if (d.c && r.answerMs === null) r.answerMs = Date.now() - t0;
      r.reasoningChars += (d.r || "").length; r.answer += d.c || ""; if (d.fin) r.fin = d.fin; if (d.usage) r.usage = d.usage; if (d.via) r.via = d.via;
    } } catch (e) { r.status = e.status ?? 0; r.error = String(e.message).slice(0, 200); }
    return r;
  })()`);
  const text = JSON.stringify({ label, totalMs: Math.round(performance.now() - t0), ...JSON.parse(JSON.stringify(result)), answer: result.answer.slice(0, 40) });
  console.log(secret ? text.split(secret).join("***") : text);
}

async function local() {
  const h = await open(`newConnection("local", "http://${arg || "localhost:8080"}")`);
  const found = await h.run("discover(conn.base, '')");
  if (!found) return out("discovery", { base: arg, found: false });
  out("discovery", { engine: found.engine, models: found.models.map(m => ({ id: m.id, ctx: m.ctx, vision: m.vision, loaded: m.loaded })) });
  await h.run("saveCfg({ catalogs: { [conn.id]: { at: Date.now(), models: " + JSON.stringify(found.models) + " } } })");
  const model = found.models.find(m => m.loaded !== false)?.id || found.models[0].id;
  const t0 = performance.now();
  await h.run(`(async () => { cfg.connections[0].engine = ${JSON.stringify(found.engine)}; await selectModel(conn.id, ${JSON.stringify(model)}); await ensureLevels(cfg.selection); })()`);
  const info = JSON.parse(JSON.stringify(h.run("levelInfo(cfg.selection)")));
  out("levels", { model, probeMs: Math.round(performance.now() - t0), ...info, modelInfo: JSON.parse(JSON.stringify(h.run("modelInfo(cfg.selection)"))) });
  const target = { connectionId: h.run("conn.id"), model };
  await ask(h, "Default", target);
  for (const level of [...(info.off ? ["off"] : []), ...info.levels]) await ask(h, level, target, { level });
}

async function zai() {
  const key = process.env.ZAI_API_KEY;
  const h = panel({ live: true, stored: {} });
  await h.run("loadCfg()");
  h.ctx.liveKey = key;
  await h.run(`(async () => { const conn = newConnection("zai", "https://api.z.ai/api/coding/paas/v4", { name: "Z.AI Coding Plan" }); await saveCfg({ connections: [conn] }); await saveSecret(conn.id, liveKey); globalThis.conn = conn; await refreshModels(conn); })()`);
  const id = h.run("conn.id");
  out("quota", { line: (await h.run("connectionStatusLine(conn)")).split(key).join("***") });
  out("models", { count: h.run("modelsOf(conn.id).length") });
  for (const [model, label, level] of [["glm-5.4", "glm-5.4 Default", undefined], ["glm-5.4", "glm-5.4 low", "low"], ["glm-5.4", "glm-5.4 max", "max"], ["glm-5.3-flash", "glm-5.3-flash Default", undefined], ["glm-5.3-flash", "glm-5.3-flash low", "low"]])
    await ask(h, label, { connectionId: id, model }, level ? { level } : {}, key);
}

async function openrouter() {
  const h = await open(`newConnection("openrouter", "https://openrouter.ai/api/v1", { name: "OpenRouter" })`);
  const raw = await (await fetch("https://openrouter.ai/api/v1/models")).json();
  // a second, separate count straight from the raw records
  const chat = raw.data.filter(m => m.architecture.output_modalities.join() === "text" && m.endpoints.includes("/api/v1/chat/completions"));
  const free = chat.filter(m => m.id.endsWith(":free") || (m.pricing.prompt === "0" && m.pricing.completion === "0"));
  const models = JSON.parse(JSON.stringify(await h.run("listModels(conn)")));
  const mine = { chat: models.length, free: models.filter(m => m.free).length, freeVision: models.filter(m => m.free && m.vision).length, reasoning: models.filter(m => m.reasoning).length, mandatory: models.filter(m => m.reasoning?.mandatory).length };
  const theirs = { chat: chat.length, free: free.length, freeVision: free.filter(m => m.architecture.input_modalities.includes("image")).length, reasoning: chat.filter(m => m.reasoning).length, mandatory: chat.filter(m => m.reasoning?.mandatory).length };
  out("catalog", { raw: raw.data.length, parser: mine, recount: theirs, agree: JSON.stringify(mine) === JSON.stringify(theirs), freeIds: models.filter(m => m.free).map(m => m.id) });
  if (JSON.stringify(mine) !== JSON.stringify(theirs)) process.exitCode = 1;
}

({ local, zai, openrouter })[mode]?.().catch(e => { console.error(String(e.message)); process.exitCode = 1; }) ?? console.error("usage: providers.cjs local [host:port] | zai (with ZAI_API_KEY set) | openrouter");
