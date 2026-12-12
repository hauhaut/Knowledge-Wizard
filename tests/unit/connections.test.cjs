const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const vm = require("node:vm");
const { panel } = require("./loader.cjs");

const plain = value => JSON.parse(JSON.stringify(value));
// The 0.9.3 settings code itself (its DEFAULTS and loadCfg live in panel.js, kept in tests/fixtures/legacy) reading the given storage
async function legacyCfg(store) {
  const source = readFileSync(resolve(__dirname, "../fixtures/legacy/panel-0.9.3.js"), "utf8").replace(/\binit\(\);\s*$/, "");
  const ctx = vm.createContext({ console, URL, URLSearchParams, structuredClone, location: { protocol: "chrome-extension:", href: "chrome-extension://kw/panel.html" },
    chrome: { storage: { local: { get: async defaults => Object.fromEntries(Object.entries(defaults).map(([k, v]) => [k, structuredClone(k in store ? store[k] : v)])) } } } });
  vm.runInContext(source, ctx);
  await vm.runInContext("loadCfg()", ctx);
  return plain(vm.runInContext("cfg", ctx));
}

// Produced by the real 0.9.3 panel (tests/fixtures/capture-config-093.cjs), not by the code under test.
const fixture = require("../fixtures/config-0.9.3.json");
const FLAT = ["language", "custom", "length", "host", "concurrency", "maxChars", "workspaceChars", "pdfMaxPages", "temperature"];
const LEGACY = ["host", "endpoint", "model", "apiKey", "servers", "profiles", "contextTokens", "concurrency", "maxChars", "workspaceChars", "pdfMaxPages", "temperature"];
const dump = h => JSON.parse(h.run("JSON.stringify(cfg)"));
const GLM = JSON.stringify(["http://localhost:8000", "moa-5.3-flash"]), GEMMA = JSON.stringify(["http://localhost:1234", "olwen-4-12b-it"]);
// The shape 0.9.3's checkVision saved in a profile (read from the 0.9.3 sources); the fixture capture did not run the check.
const VISION = { passed: true, at: "2026-11-29T10:00:00.000Z", note: "Read the code correctly. This checks one small image." };
const withVision = { ...fixture, profiles: { ...fixture.profiles, [GLM]: { ...fixture.profiles[GLM], visionCheck: VISION } } };

test("a real 0.9.3 config upgrades to the same selection, profiles and settings", async () => {
  const h = panel({ stored: fixture });
  await h.run("loadCfg()");
  const cfg = dump(h), connection = base => cfg.connections.find(c => c.base === base);
  assert.deepEqual(cfg.connections.map(c => c.base).sort(), fixture.servers.map(s => s.base).sort(), "one connection per saved server");
  assert.ok(cfg.connections.every(c => c.kind === "local"));
  assert.deepEqual(cfg.selection, { connectionId: connection(fixture.endpoint).id, model: fixture.model });
  assert.equal(h.run("cfg.model"), fixture.model);
  assert.equal(h.run("cfg.endpoint"), fixture.endpoint);
  for (const s of fixture.servers) assert.deepEqual(cfg.catalogs[connection(s.base).id].models, s.models, s.base);
  // 0.9.3 wrote a context size into every profile it created: the ctx its server list held for the model, else 1,000,000.
  // moa-5.3-flash's 131,072 is the ctx in that list, so it is the server's number; olwen's 200,000 was typed (its server said 262,144).
  assert.deepEqual(cfg.profiles, {
    [JSON.stringify([connection("http://localhost:8000").id, "moa-5.3-flash"])]: { concurrency: 2, maxChars: 400000, workspaceChars: 1000000, pdfMaxPages: 0, temperature: "0.6" },
    [JSON.stringify([connection("http://localhost:1234").id, "olwen-4-12b-it"])]: { contextTokens: 200000, concurrency: 3, maxChars: 800000, workspaceChars: 1000000, pdfMaxPages: 40, temperature: "" },
  });
  for (const key of FLAT) assert.deepEqual(cfg[key], fixture[key], key);
  assert.deepEqual(plain(h.run("[cfg.contextTokens, contextWindow(cfg.selection).origin]")), [131072, "server"]);
});

test("a 0.9.3 profile holding the 1,000,000 default follows the server after the upgrade", async () => {
  // what 0.9.3 stored for a llama.cpp model: /v1/models reports no context there, so the profile got DEFAULTS.contextTokens
  const base = "http://localhost:8080", model = "tarn2.4";
  const h = panel({ stored: { endpoint: base, model, contextTokens: 1000000, servers: [{ base, models: [{ id: model, owner: "llamacpp", ctx: null }] }],
    profiles: { [JSON.stringify([base, model])]: { contextTokens: 1000000, concurrency: 3, maxChars: 1000000, workspaceChars: 1000000, pdfMaxPages: 0, temperature: "" } } } });
  await h.run("loadCfg()");
  assert.equal(h.run("cfg.profiles[targetKey(cfg.selection)].contextTokens"), undefined);
  assert.deepEqual(plain(h.run("[cfg.contextTokens, contextWindow(cfg.selection).origin]")), [262144, "assumed"]); // the default assumption
  await h.run("saveCfg({ catalogs: { [cfg.selection.connectionId]: catalogWith(cfg.selection.connectionId, [{ id: 'tarn2.4', owner: '', ctx: 262144 }]) } })");
  assert.deepEqual(plain(h.run("[cfg.contextTokens, contextWindow(cfg.selection).origin]")), [262144, "server"]);
});

test("the 0.9.3 API key is copied into secrets for each server it was sent to, and never into cfg", async () => {
  const h = panel({ stored: fixture });
  await h.run("loadCfg()");
  const cfg = dump(h), secrets = await h.secrets();
  assert.deepEqual(Object.keys(secrets).sort(), cfg.connections.map(c => c.id).sort());
  for (const c of cfg.connections) assert.equal(secrets[c.id].apiKey, fixture.apiKey);
  assert.ok(!JSON.stringify(cfg).includes(fixture.apiKey), "cfg never carries a key");
  assert.equal("secrets" in h.store, false, "the copies are in the secrets database, not in storage.local");
  assert.equal(h.store.cfgVersion, 1);
});

test("1.0 never writes the keys 0.9.3 reads, so they stay exactly as 0.9.3 left them", async () => {
  const h = panel({ stored: withVision });
  await h.run("loadCfg()");
  await h.run(`(async () => {
    const gemma = cfg.connections.find(c => c.base === "http://localhost:1234");
    await selectModel(gemma.id, "olwen-4-12b-it");
    await saveCfg({ maxChars: 5000, temperature: "0.1", concurrency: 4, pdfMaxPages: 7, workspaceChars: 9000, host: "localhost:9999" });
    await saveCfg({ contextTokens: 64000 });
    await saveSecret(gemma.id, "a-new-key");
  })()`);
  assert.deepEqual(plain(h.run("[cfg.model, cfg.maxChars, cfg.temperature, cfg.host, cfg.contextTokens]")), ["olwen-4-12b-it", 5000, "0.1", "localhost:9999", 64000]);
  for (const key of LEGACY) assert.deepEqual(h.store[key], withVision[key], key);
});

test("after a rollback, the real 0.9.3 settings code reads its selection, servers, key, profiles and limits", async () => {
  const h = panel({ stored: withVision });
  await h.run("loadCfg()");
  await h.run(`(async () => {
    const gemma = cfg.connections.find(c => c.base === "http://localhost:1234");
    await selectModel(gemma.id, "olwen-4-12b-it");
    await saveCfg({ maxChars: 5000, temperature: "0.1", host: "localhost:9999" });
  })()`);
  const old = await legacyCfg(h.store);
  for (const key of LEGACY) assert.deepEqual(old[key], withVision[key], key);
  assert.deepEqual(old.profiles[JSON.stringify([old.endpoint, old.model])].visionCheck, VISION);
});

test("the 0.9.3 key is removed once no saved connection still holds it", async () => {
  const h = panel({ stored: fixture });
  await h.run("loadCfg()");
  const [first, second] = plain(h.run("cfg.connections.map(c => c.id)"));
  await h.run(`saveSecret(${JSON.stringify(first)}, "a-replacement")`);
  assert.equal(h.store.apiKey, fixture.apiKey, "the other server still uses it");
  await h.run(`setSecrets(Object.fromEntries(Object.entries(secrets).filter(([id]) => id !== ${JSON.stringify(second)})))`);
  assert.equal("apiKey" in h.store, false);
  const lonely = panel({ stored: { apiKey: "unused-key" } });
  await lonely.run("loadCfg()");
  assert.equal("apiKey" in lonely.store, false, "with no server to send it to, nothing holds the key");
});

test("loading an upgraded config again changes nothing, and two panels migrate to identical ids", async () => {
  const first = panel({ stored: fixture }), second = panel({ stored: fixture });
  await Promise.all([first.run("loadCfg()"), second.run("loadCfg()")]);
  assert.deepEqual(first.store, second.store);
  const before = JSON.stringify(first.store);
  await first.run("loadCfg()");
  assert.equal(JSON.stringify(first.store), before);
  assert.deepEqual(dump(first).selection, dump(second).selection);
});

test("a legacy endpoint without a saved server list still becomes a connection and selection", async () => {
  const h = panel({ stored: { endpoint: "http://model.test", model: "test-model" } });
  await h.run("loadCfg()");
  const cfg = dump(h);
  assert.deepEqual(cfg.connections.map(c => [c.kind, c.base]), [["local", "http://model.test"]]);
  assert.deepEqual(cfg.selection, { connectionId: cfg.connections[0].id, model: "test-model" });
  assert.equal(h.run("cfg.endpoint"), "http://model.test");
});

test("a fresh install has no selection and an empty connection list", async () => {
  const h = panel({ stored: {} });
  await h.run("loadCfg()");
  const cfg = dump(h);
  assert.deepEqual([cfg.connections, cfg.selection, cfg.cfgVersion], [[], null, 1]);
  assert.equal(h.run("cfg.model"), "");
  assert.equal(h.run("cfg.endpoint"), "");
});

// RFC 1918 (10/8, 172.16/12, 192.168/16), RFC 6598 (100.64/10), loopback; the local check adds .local and .ts.net.
const LOCAL = ["http://localhost:8000", "http://127.0.0.1:8000", "http://10.0.0.1", "http://10.255.255.255", "http://172.16.0.1", "http://172.31.255.255", "http://192.168.1.50:8000", "http://100.64.0.1", "http://100.127.255.255", "http://[::1]:8000", "http://desk.local:1234", "http://box.tailnet-example.ts.net:8000", "http://media-pc:8000"];
const REMOTE = ["https://api.openai.com/v1", "https://openrouter.ai/api/v1", "http://172.15.255.255", "http://172.32.0.1", "http://192.167.1.1", "http://192.169.1.1", "http://100.63.255.255", "http://100.128.0.1", "http://11.0.0.1", "http://8.8.8.8", "http://model.test", "https://notlocal.example.com", "http://evil-ts.net.example.com"];
test("local detection follows private ranges, .local and .ts.net", () => {
  const h = panel();
  for (const base of LOCAL) assert.equal(h.run(`isLocalBase(${JSON.stringify(base)})`), true, base);
  for (const base of REMOTE) assert.equal(h.run(`isLocalBase(${JSON.stringify(base)})`), false, base);
});
