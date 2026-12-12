// Fallback chain: which failures move on to the next model, and which targets may receive the request.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const ok = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\ndata: [DONE]\n\n`);

// primary: local server on localhost:8000 (selected). Saved fallbacks, in order: another local server, a free OpenRouter
// model, a second free OpenRouter model. All are reachable through the loader's fake fetch, which answers per call.
async function chain({ allowCloud = false, fallbacks = ["lan", "or1", "or2"] } = {}) {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "primary" } });
  await h.run("loadCfg()");
  await h.run(`(async () => {
    const lan = newConnection("local", "http://192.168.1.50:8000"), or = newConnection("openrouter", "https://openrouter.ai/api/v1", { name: "OpenRouter" });
    const all = { lan: { connectionId: lan.id, model: "backup" }, or1: { connectionId: or.id, model: "vendor/free-one:free" }, or2: { connectionId: or.id, model: "vendor/free-two:free" } };
    await saveCfg({ connections: [...cfg.connections, lan, or], fallbacks: ${JSON.stringify(fallbacks)}.map(k => all[k]), allowCloudFallback: ${allowCloud} });
    globalThis.ids = { local: cfg.selection.connectionId, lan: lan.id, or: or.id };
  })()`);
  return h;
}
// runs one request; answers each upstream call in order with the given responses (a function for a network failure)
async function run(h, answers, opts = "{}") {
  const out = h.run(`(async () => { const parts = []; try { for await (const d of chatStream({ messages: [] }, new AbortController().signal, ${opts})) parts.push(d); return { parts }; } catch (e) { return { error: e.message, status: e.status }; } })()`);
  for (let i = 0; i < answers.length; i++) {
    await tick();
    const answer = answers[i];
    if (answer instanceof Error) h.calls[i].reject(answer); else h.calls[i].resolve(answer);
  }
  return plain(await out);
}
const networkDown = () => Object.assign(new TypeError("Failed to fetch"), {});
const status = (code, detail = "") => new Response(detail || `{"error":{"message":"status ${code}"}}`, { status: code });
const calledUrls = h => h.calls.map(c => new URL(c.url).host);

test("a server that is down moves the request to the next local model and says so", async () => {
  const h = await chain();
  const result = await run(h, [networkDown(), ok("from backup")]);
  assert.deepEqual(calledUrls(h), ["localhost:8000", "192.168.1.50:8000"]);
  assert.equal(result.parts[0].c, "from backup");
  assert.deepEqual(result.parts[0].via, { connectionId: plain(h.ctx.ids).lan, model: "backup", local: true, fallback: { from: { connectionId: plain(h.ctx.ids).local, model: "primary" }, reason: "network" } });
  assert.equal(h.run('viaLabel(' + JSON.stringify(result.parts[0].via) + ')'), "backup · fallback: primary failed (network)");
});

for (const code of [408, 429, 500, 502, 503, 529]) test(`HTTP ${code} falls back`, async () => {
  const h = await chain();
  const result = await run(h, [status(code), ok("next")]);
  assert.equal(h.calls.length, 2);
  assert.equal(result.parts[0].via.fallback.reason, String(code));
});
test("an overloaded message falls back whatever the status", async () => {
  const h = await chain();
  await run(h, [status(400, '{"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}'), ok("next")]);
  assert.equal(h.calls.length, 2);
});

for (const code of [400, 401, 403, 404, 413, 422]) test(`HTTP ${code} from a local server never falls back`, async () => {
  const h = await chain();
  const result = await run(h, [status(code)]);
  assert.equal(h.calls.length, 1);
  assert.equal(result.status, code);
});

test("the primary's own answer carries no fallback marker", async () => {
  const h = await chain();
  const result = await run(h, [ok("first try")]);
  assert.equal(result.parts[0].via.fallback, false);
});

test("hosted models are skipped until cloud fallback is allowed", async () => {
  const h = await chain({ fallbacks: ["or1"] });
  const result = await run(h, [networkDown()]);
  assert.equal(h.calls.length, 1, "the free OpenRouter model never received the page");
  assert.match(result.error, /cannot reach/);
});
test("with cloud fallback allowed the chain continues to a hosted model, in order", async () => {
  const h = await chain({ allowCloud: true });
  const result = await run(h, [networkDown(), status(503), ok("from openrouter")]);
  assert.deepEqual(calledUrls(h), ["localhost:8000", "192.168.1.50:8000", "openrouter.ai"]);
  assert.equal(h.calls[2].body.model, "vendor/free-one:free");
  assert.equal(result.parts[0].via.fallback.reason, "503");
  assert.equal(result.parts[0].via.local, false);
});

test("a local-only request never reaches a hosted model, even with cloud fallback allowed", async () => {
  const h = await chain({ allowCloud: true, fallbacks: ["or1", "lan"] });
  const result = await run(h, [networkDown(), ok("local only")], "{ localOnly: true }");
  assert.deepEqual(calledUrls(h), ["localhost:8000", "192.168.1.50:8000"]);
  assert.equal(result.parts[0].c, "local only");
  const stuck = await chain({ allowCloud: true, fallbacks: ["or1"] });
  assert.match((await run(stuck, [networkDown()], "{ localOnly: true }")).error, /cannot reach/);
  assert.equal(stuck.calls.length, 1);
});

test("once text has streamed, a failure is reported instead of starting over on another model", async () => {
  const h = await chain();
  const out = h.run('(async () => { const parts = []; try { for await (const d of chatStream({ messages: [] }, new AbortController().signal)) parts.push(d.c); return { parts }; } catch (e) { return { parts, error: e.message }; } })()');
  await tick();
  let transport;
  h.calls[0].resolve(new Response(new ReadableStream({ start(c) { transport = c; c.enqueue(new TextEncoder().encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n')); } })));
  await tick();
  transport.error(new TypeError("network error"));
  const result = plain(await out);
  assert.deepEqual(result.parts, ["partial"]);
  assert.match(result.error, /network error/);
  assert.equal(h.calls.length, 1);
});

test("Stop is not a failure to fall back from", async () => {
  const h = await chain();
  const controller = h.run("globalThis.stop = new AbortController()");
  const out = h.run('(async () => { try { for await (const d of chatStream({ messages: [] }, stop.signal)); return "done"; } catch (e) { return e.name; } })()');
  await tick();
  h.run("stop.abort()");
  assert.equal(await out, "AbortError");
  assert.equal(h.calls.length, 1);
});

// OpenRouter models rotate: a retired model answers 404 or 410, a busy free model 429, and the next saved free model takes over
for (const code of [404, 410, 429, 503]) test(`an OpenRouter free model answering ${code} rotates to the next saved free model on the same connection`, async () => {
  const h = await chain({ fallbacks: ["or2"] });
  await h.run('saveCfg({ selection: { connectionId: ids.or, model: "vendor/free-one:free" } })');
  const result = await run(h, [status(code), ok("rotated")]);
  assert.deepEqual(h.calls.map(c => c.body.model), ["vendor/free-one:free", "vendor/free-two:free"], "same connection, so no cloud permission is needed");
  assert.equal(result.parts[0].via.fallback.reason, String(code));
});
test("404 from OpenRouter rotates, but 404 from a local server does not", async () => {
  const local = await chain();
  assert.equal((await run(local, [status(404)])).status, 404);
  assert.equal(local.calls.length, 1);
});

test("the vision check and other single-model requests can opt out of the chain", async () => {
  const h = await chain();
  const result = await run(h, [networkDown()], "{ noFallback: true }");
  assert.equal(h.calls.length, 1);
  assert.match(result.error, /cannot reach/);
});

test("a rate-limited request that cannot fall back says when to retry", async () => {
  const h = await chain({ fallbacks: [] });
  const result = await run(h, [new Response("slow down", { status: 429, headers: { "Retry-After": "12" } })]);
  assert.match(result.error, /429: slow down.*retry in 12 s/i);
});

// ---- saved models that rotated away
const catalogOf = models => ({ at: 1, models });
test("a saved OpenRouter model that left the catalog or passed its expiration date is flagged with the nearest replacement", async () => {
  const h = await chain({ fallbacks: [] });
  await h.run(`saveCfg({ selection: { connectionId: ids.or, model: "vendor/gone:free" }, fallbacks: [{ connectionId: ids.or, model: "vendor/old:free" }, { connectionId: ids.local, model: "primary" }],
    catalogs: { ...cfg.catalogs, [ids.or]: ${JSON.stringify(catalogOf([
      { id: "vendor/small:free", free: true, ctx: 32000 }, { id: "vendor/big:free", free: true, ctx: 262144 }, { id: "vendor/old:free", free: true, ctx: 500000, expires: "2020-01-01" }, { id: "vendor/paid", free: false, ctx: 1000000 }]))} } })`);
  const issues = plain(h.run("modelIssues()"));
  assert.deepEqual(issues.map(i => [i.target.model, i.why, i.replacement?.model]), [["vendor/gone:free", "no longer listed", "vendor/big:free"], ["vendor/old:free", "retired on 2020-01-01", "vendor/big:free"]]);
});
test("saved models that are still listed raise nothing", async () => {
  const h = await chain({ fallbacks: [] });
  await h.run(`saveCfg({ selection: { connectionId: ids.or, model: "vendor/fine:free" }, catalogs: { ...cfg.catalogs, [ids.or]: ${JSON.stringify(catalogOf([{ id: "vendor/fine:free", free: true, ctx: 1, expires: "2999-01-01" }]))} } })`);
  assert.deepEqual(plain(h.run("modelIssues()")), []);
});

// Every hosted connection, not only OpenRouter: the successor the provider names, else the first listed model of the same line, else
// the first model it lists; a model its provider keeps out of its picker is never suggested, and a local server's list raises nothing
test("a retired or unlisted model of any hosted connection is flagged with the model its provider points to", async () => {
  const h = await chain({ fallbacks: [] });
  await h.run(`(async () => {
    const codex = newConnection("codex", "https://chatgpt.com/backend-api/codex"), anthropic = newConnection("anthropic", "https://api.anthropic.com/v1"), zai = newConnection("zai", "https://api.z.ai/api/coding/paas/v4");
    const soon = new Date(Date.now() + 3600e3).toISOString(), justNow = new Date(Date.now() - 3600e3).toISOString();
    await saveCfg({ connections: [...cfg.connections, codex, anthropic, zai], catalogs: { ...cfg.catalogs,
      [codex.id]: { at: 1, models: [{ id: "gpt-standby", unlisted: true }, { id: "gpt-new" }, { id: "gpt-next" }, { id: "gpt-old", unlisted: true, expires: "2020-01-01T20:00:00Z", successor: "gpt-next" }, { id: "gpt-leaving", expires: soon, successor: "gpt-next" }, { id: "gpt-left", expires: justNow, successor: "gpt-missing" }] },
      [anthropic.id]: { at: 1, models: [{ id: "claude-fable-9", line: "fable" }, { id: "claude-opus-9", line: "opus" }, { id: "claude-opus-1", line: "opus", expires: "2020-01-22T20:00:00Z" }] },
      [zai.id]: { at: 1, models: [{ id: "glm-9" }, { id: "glm-8" }] },
      [ids.local]: { at: 1, models: [{ id: "other" }] } },
      selection: { connectionId: codex.id, model: "gpt-old" },
      fallbacks: [{ connectionId: codex.id, model: "gpt-gone" }, { connectionId: codex.id, model: "gpt-leaving" }, { connectionId: codex.id, model: "gpt-left" }, { connectionId: codex.id, model: "gpt-next" },
        { connectionId: anthropic.id, model: "claude-opus-1" }, { connectionId: zai.id, model: "glm-7" }, { connectionId: ids.local, model: "primary" }] });
  })()`);
  assert.deepEqual(plain(h.run("modelIssues()")).map(i => [i.target.model, i.why, i.replacement?.model]), [
    ["gpt-old", "retired on 2020-01-01", "gpt-next"], ["gpt-gone", "no longer listed", "gpt-new"], ["gpt-left", "retired on " + new Date(Date.now() - 3600e3).toISOString().slice(0, 10), "gpt-new"],
    ["claude-opus-1", "retired on 2020-01-22", "claude-opus-9"], ["glm-7", "no longer listed", "glm-9"]]);
});

// A server on this machine or network added as "Other OpenAI-compatible" is a hosted kind, yet its list changes with what it has
// loaded, like a found server's. A successor the provider hides is not offered. A model that has left an Anthropic list is replaced
// by one of the line its id names, the lines being the ones the list itself gives.
test("a model a local server no longer lists raises nothing, and a replacement is one the provider offers, of the same line where the id names it", async () => {
  const h = await chain({ fallbacks: [] });
  await h.run(`(async () => {
    const own = newConnection("openai", "http://192.168.1.20:8000/v1"), tail = newConnection("openai", "http://100.101.102.103:8000/v1"), codex = newConnection("codex", "https://chatgpt.com/backend-api/codex"), anthropic = newConnection("anthropic", "https://api.anthropic.com/v1");
    await saveCfg({ connections: [...cfg.connections, own, tail, codex, anthropic], catalogs: { ...cfg.catalogs,
      [own.id]: { at: 1, models: [{ id: "Qwen3" }] }, [tail.id]: { at: 1, models: [{ id: "Qwen3" }] },
      [codex.id]: { at: 1, models: [{ id: "gpt-new" }, { id: "gpt-hidden", unlisted: true }, { id: "gpt-old", expires: "2020-01-01T20:00:00Z", successor: "gpt-hidden" }] },
      [anthropic.id]: { at: 1, models: [{ id: "claude-fable-9", line: "fable" }, { id: "claude-opus-9", line: "opus" }] } },
      selection: { connectionId: own.id, model: "GLM-5.3-Flash" },
      fallbacks: [{ connectionId: tail.id, model: "GLM-5.3-Flash" }, { connectionId: codex.id, model: "gpt-old" }, { connectionId: anthropic.id, model: "claude-opus-4-1" }, { connectionId: anthropic.id, model: "claude-nova-1" }] });
  })()`);
  assert.deepEqual(plain(h.run("modelIssues()")).map(i => [i.target.model, i.why, i.replacement?.model]), [
    ["gpt-old", "retired on 2020-01-01", "gpt-new"], ["claude-opus-4-1", "no longer listed", "claude-opus-9"], ["claude-nova-1", "no longer listed", "claude-fable-9"]]);
});
