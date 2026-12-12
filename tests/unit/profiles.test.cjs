// README, Settings → Advanced: a separate profile for each server and model pair (concurrency, text budgets, PDF page limit,
// temperature). What was set there before any model was picked becomes the first picked model's profile instead of the defaults.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

test("Advanced settings made before any model is picked survive the first pick and are that model's profile", async () => {
  const h = panel({ stored: { endpoint: "", model: "", followUps: "off" } });
  await h.run("init()");
  const typed = { maxChars: "200000", pdfMaxPages: "40", concurrency: "1", workspaceChars: "300000", temp: "0.3" };
  for (const [id, value] of Object.entries(typed)) { h.node(id).value = value; await h.node(id).listeners.change(); }
  await h.run('saveCfg({ connections: [newConnection("local", "http://localhost:8000")] })');
  await h.run('selectModel(cfg.connections[0].id, "m")');
  await h.run("ensureLevels(cfg.selection)");
  const kept = { maxChars: 200000, pdfMaxPages: 40, concurrency: 1, workspaceChars: 300000, temperature: "0.3" };
  assert.deepEqual(JSON.parse(h.run("JSON.stringify([cfg.maxChars, cfg.pdfMaxPages, cfg.concurrency, cfg.workspaceChars, cfg.temperature])")), Object.values(kept));
  assert.deepEqual(Object.keys(typed).map(id => String(h.node(id).value)), Object.values(typed), "the fields show them");
  const profile = h.store.modelProfiles[JSON.stringify([h.run("cfg.selection.connectionId"), "m"])];
  assert.deepEqual(Object.fromEntries(Object.keys(kept).map(key => [key, profile[key]])), kept, "and the model's saved profile holds them");
});
