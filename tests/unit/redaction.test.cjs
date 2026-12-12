// README, Privacy: keys are never shown again after you save them. A server may echo a request's headers or body in its error text,
// which is shown and saved with a source or a turn: every path that shows one takes the saved keys and tokens out first, the key of the
// connection that made the request whatever its length.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const LONG = "sk-live-0123456789abcdef0123456789", SHORT = "abc123";
const tick = () => new Promise(setImmediate);
const sse = (...events) => new Response(events.map(e => (e.event ? `event: ${e.event}\n` : "") + `data: ${JSON.stringify(e.data)}\n\n`).join(""), { headers: { "content-type": "text/event-stream" } });
const catalog = (id, model) => ({ [id]: { at: Date.now(), models: [{ id: model }] } });

// chatStream's error, from one connection with `key`, whose server answers `reply`: a chat completion waits in h.calls (loader.cjs),
// the Messages and Responses APIs are answered by route
async function failure({ kind = "openai", base = "https://api.example.test/v1", key, reply, fix = "" }) {
  const conn = { id: kind + "-1", kind, name: "Server", base };
  const h = panel({ stored: { cfgVersion: 1, rememberHistory: false, followUps: "off", connections: [conn], selection: { connectionId: conn.id, model: "m" }, catalogs: catalog(conn.id, "m") }, route: () => reply });
  await h.run("loadCfg()");
  await h.run(`setSecrets({ "${conn.id}": { apiKey: "${key}" }, other: { apiKey: "zz" } })`);
  h.run(fix);
  let settled = false;
  const shown = h.run(`(async () => { try { for await (const d of chatStream({ messages: [{ role: "user", content: "hi" }], max_tokens: 50 }, AbortSignal.timeout(4000))) {} } catch (e) { return JSON.stringify([e.message, e.detail]); } return "no error"; })()`).finally(() => { settled = true; });
  while (!settled && !h.calls.length) await tick();
  h.calls[0]?.resolve(reply);
  return shown;
}

test("a key under 8 characters, echoed in an HTTP error body, is taken out of what is shown and saved", async () => {
  const shown = await failure({ key: SHORT, reply: new Response(`Incorrect API key provided: ${SHORT}. Other text: zz top.`, { status: 401 }) });
  assert.ok(!shown.includes(SHORT) && shown.includes("[key]"), shown);
  assert.ok(shown.includes("zz top"), "another connection's short value is left alone: " + shown);
});

test("a key echoed in the error event of a chat completions stream is taken out", async () => {
  const reply = new Response(`data: ${JSON.stringify({ error: { message: `upstream refused the request (${LONG}, ${SHORT})`, code: 401 } })}\n\ndata: [DONE]\n\n`, { headers: { "content-type": "text/event-stream" } });
  for (const key of [LONG, SHORT]) {
    const shown = await failure({ key, reply: reply.clone() });
    assert.ok(!shown.includes(key) && shown.includes("[key]"), shown);
  }
});

test("a key echoed in the error event of the Messages and the Responses streams is taken out", async () => {
  const anthropic = await failure({ kind: "anthropic", base: "https://api.anthropic.test/v1", key: LONG, reply: sse({ event: "error", data: { type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${LONG}` } } }) });
  assert.ok(!anthropic.includes(LONG) && anthropic.includes("[key]"), anthropic);
  // LM Studio with a level goes through /v1/responses
  const lmstudio = await failure({ kind: "local", base: "http://localhost:1234", key: SHORT, reply: sse({ data: { type: "response.failed", response: { error: { code: "server_error", message: `request header ${SHORT}` } } } }),
    fix: 'cfg.connections[0].engine = "lmstudio"; cfg.profiles[targetKey(cfg.selection)] = { probe: { levels: ["on"], off: false, def: null }, level: "on" }' });
  assert.ok(!lmstudio.includes(SHORT) && lmstudio.includes("[key]"), lmstudio);
});

test("the sign-in token endpoint's and the embeddings endpoint's error text are taken out", async () => {
  const h = panel({ stored: { cfgVersion: 1, followUps: "off", connections: [{ id: "local-1", kind: "local", name: "Local", base: "http://localhost:8000" }], embeddingConnection: "local-1", embeddingModel: "e" },
    route: (url, options) => new Response(`refused: ${String(options.body)} ${LONG} ${SHORT}`, { status: 400 }) });
  await h.run("loadCfg()");
  await h.run(`setSecrets({ "local-1": { apiKey: "${SHORT}" }, "codex-1": { access: "${LONG}", refresh: "rt-0123456789" } })`);
  const token = await h.run('oauthPost(OAUTH.codex, { grant_type: "refresh_token", refresh_token: "rt-0123456789" }).then(() => "no error", e => e.message)');
  assert.ok(!token.includes(LONG) && !token.includes("rt-0123456789"), token);
  const embed = await h.run('libraryEmbed(["text"]).then(() => "no error", e => e.message)');
  assert.ok(!embed.includes(SHORT) && !embed.includes(LONG) && embed.includes("[key]"), embed);
});
