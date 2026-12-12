// The ChatGPT subscription route (codex-sub.js): the request the Codex backend accepts, thinking levels, the models the backend
// lists, and renewal on 401. Expected request shapes are the ones the Codex backend accepts, and OpenAI's API reference (responses
// create); the model list is tests/fixtures/codex-models.json, and what is expected of it is
// read off that file by hand.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");
const frames = require("../fixtures/responses-stream.cjs");
const listed = require("../fixtures/codex-models.json");

const plain = value => JSON.parse(JSON.stringify(value));
const sse = text => new Response(text, { headers: { "content-type": "text/event-stream" } });
const URL_RESPONSES = "https://chatgpt.com/backend-api/codex/responses", TOKEN_URL = "https://auth.openai.com/oauth/token";
const URL_MODELS = "https://chatgpt.com/backend-api/codex/models?client_version=99.0.0";
const jwt = claims => [{ alg: "RS256" }, claims].map(part => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".") + ".signature";
const ACCOUNT = "acct-kw-1a2b";
const PAIR = { access: "access-1", refresh: "refresh-1", expires: Date.now() + 3600e3, accountId: ACCOUNT };
const REQ = '{ messages: [{ role: "system", content: "Use the sources." }, { role: "user", content: "Question" }], max_tokens: 37000 }';

// A signed-in ChatGPT connection, the route allowed in Settings; `answers` are served in order on /responses (SSE text or Response); seen
// records the requests and the pair stored at the moment each was sent, lists the requests for the model list (answered with `models`)
async function codex(answers = [frames.TEXT], model = "gpt-9.2-atlas", models = () => Response.json(listed)) {
  const seen = [], posts = [], lists = [];
  const h = panel({ stored: { rememberHistory: false, signIns: { codex: true } }, route: async (url, options) => {
    if (url === URL_MODELS) { lists.push(options.headers); return models(); }
    if (url === TOKEN_URL) {
      posts.push(Object.fromEntries(new URLSearchParams(options.body)));
      return Response.json({ access_token: jwt({ exp: 2000000000 }), id_token: jwt({ exp: 2000000000, "https://api.openai.com/auth": { chatgpt_account_id: ACCOUNT } }), refresh_token: "refresh-2" });
    }
    if (url !== URL_RESPONSES) return new Response("", { status: 404 });
    seen.push({ headers: options.headers, body: JSON.parse(options.body), storedAccess: (await h.secrets())?.[h.run("conn.id")]?.access });
    const answer = answers[seen.length - 1];
    return typeof answer === "string" ? sse(answer) : answer;
  } });
  await h.run("loadCfg()");
  await h.run(`(async () => {
    const conn = newConnection("codex", OAUTH.codex.base, { name: "ChatGPT (Codex)" }); globalThis.conn = conn;
    await saveCfg({ connections: [conn] }); await setSecrets({ [conn.id]: ${JSON.stringify(PAIR)} });
    await refreshModels(conn); await selectModel(conn.id, ${JSON.stringify(model)});
    workspace.id = "workspace-7";
  })()`);
  return { h, seen, posts, lists };
}
const ask = (h, opts = "{}", req = REQ) => h.run(`(async () => {
  const out = [];
  try { for await (const d of chatStream(${req}, new AbortController().signal, ${opts})) out.push(d); }
  catch (e) { out.push({ error: { message: e.message, status: e.status } }); }
  return out;
})()`).then(plain);

// the body the backend accepts: no max_output_tokens (a 400 on this backend), no temperature or top_p for gpt models;
// headers chatgpt-account-id, originator, and session_id keying the prompt cache
test("the request is the body the Codex backend accepts, with the account and session headers", async () => {
  const { h, seen } = await codex();
  await h.run('saveCfg({ temperature: "0.4" })');
  await ask(h);
  assert.deepEqual(plain(seen[0].headers), { "Content-Type": "application/json", "chatgpt-account-id": ACCOUNT, originator: "knowledge-wizard", session_id: "workspace-7", Authorization: "Bearer access-1" });
  // The backend lists low as gpt-9.2-atlas's default level, so Default sends low. 37,000 tokens = a 29,000-token answer + Low's
  // 8,000 of headroom (reasoning.js HEADROOM); 29,000 tokens ≈ 21,750 words (OpenAI's rule of thumb: a token is about three
  // quarters of a word)
  assert.deepEqual(seen[0].body, {
    model: "gpt-9.2-atlas", stream: true, store: false, include: ["reasoning.encrypted_content"],
    instructions: "Use the sources.\n\nKeep the answer under about 21,750 words.",
    input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "Question" }] }],
    reasoning: { effort: "low", summary: "auto" },
  });
});

// No listed model has a level "none" (thinking cannot be turned off here), so Off is the lightest level listed, low; a chosen level is
// sent as it is
for (const [opts, effort] of [['{ thinking: "off" }', "low"], ['{ level: "off" }', "low"], ['{ level: "xhigh" }', "xhigh"], ['{ level: "ultra" }', "ultra"]])
  test(`thinking ${opts} is effort ${effort}`, async () => {
    const { h, seen } = await codex();
    await ask(h, opts);
    assert.deepEqual(seen[0].body.reasoning, { effort, summary: "auto" });
  });

test("the models are the ones the backend lists, in its order, read with the account headers", async () => {
  const { h, lists } = await codex([], "gpt-9.2-atlas", () => Response.json({ models: [...listed.models].reverse() }));
  assert.deepEqual(plain(lists), [{ "chatgpt-account-id": ACCOUNT, originator: "knowledge-wizard", Authorization: "Bearer access-1" }]);
  // priority 1 to 12 in the file, whatever order they arrive in
  assert.deepEqual(plain(h.run("modelsOf(conn.id).map(m => m.id)")), ["gpt-9.2-quill", "gpt-9.2-atlas", "gpt-9.1-lens", "gpt-spare", "gpt-9.1-quill", "gpt-9-atlas", "gpt-9-quill", "gpt-9-pip", "gpt-8.3-quill", "gpt-8.3-lens", "gpt-8.6-pip", "codex-checker"]);
  // visibility "hide" in the file: gpt-spare, gpt-8.3-quill, gpt-8.3-lens, codex-checker
  assert.deepEqual(plain(h.run("modelsOf(conn.id).filter(m => connListed(conn.id, m)).map(m => m.id)")), ["gpt-9.2-quill", "gpt-9.2-atlas", "gpt-9.1-lens", "gpt-9.1-quill", "gpt-9-atlas", "gpt-9-quill", "gpt-9-pip", "gpt-8.6-pip"]);
  const entry = model => plain(h.run(`catalogEntry({ connectionId: conn.id, model: ${JSON.stringify(model)} })`));
  // context_window 500000 beside max_context_window 872000; input_modalities text and image; no output cap in the list
  assert.deepEqual(entry("gpt-9.2-quill"), { id: "gpt-9.2-quill", name: "GPT-9.2-Quill", about: "Quick everyday model for writing and code.", ctx: 500000, vision: true,
    reasoning: { mandatory: true, enabled: true, efforts: ["ultra", "max", "xhigh", "high", "medium", "low"], def: "low" } });
  const retiring = entry("gpt-8.3-quill");
  assert.deepEqual([retiring.unlisted, retiring.expires, retiring.successor], [true, "2030-01-01T00:00:00Z", "gpt-9.2-quill"]);
  const levels = model => plain(h.run(`levelInfo({ connectionId: conn.id, model: ${JSON.stringify(model)} })`));
  assert.deepEqual(levels("gpt-9.2-quill"), { levels: ["low", "medium", "high", "xhigh", "max", "ultra"], off: false, def: "low" });
  assert.deepEqual(levels("gpt-9-pip"), { levels: ["low", "medium", "high", "xhigh", "max"], off: false, def: "medium" });
  assert.deepEqual(plain(h.run("modelInfo(cfg.selection)")), { contextTokens: 272000, vision: true, thinking: "always", local: false, free: false });
});

test("a list that cannot be read keeps the models read before, marked offline; signed out, nothing is asked", async () => {
  let fail = false;
  const { h, lists } = await codex([], "gpt-9.2-atlas", () => fail ? new Response("upstream", { status: 502 }) : Response.json(listed));
  fail = true;
  assert.equal(await h.run("refreshModels(conn)"), false);
  assert.deepEqual(plain(h.run("[modelsOf(conn.id).length, cfg.catalogs[conn.id].offline]")), [12, true]);
  await h.run("oauthSignOut(conn)");
  assert.equal(await h.run("listModels(conn)"), null);
  assert.equal(lists.length, 2, "the list was asked for when signed in, twice");
});

// A level "none" in a model's list means it can stop thinking: Off is offered and sent as effort none (OpenAI's reasoning guide)
test("a model that lists none can be turned off", async () => {
  const withNone = { models: [{ ...listed.models[0], slug: "gpt-next", supported_reasoning_levels: [{ effort: "none" }, { effort: "low" }, { effort: "high" }] }] };
  const { h, seen } = await codex([frames.TEXT], "gpt-next", () => Response.json(withNone));
  assert.deepEqual(plain(h.run("levelInfo(cfg.selection)")), { levels: ["low", "high"], off: true, def: "low" });
  await ask(h, '{ level: "off" }');
  assert.deepEqual(seen[0].body.reasoning, { effort: "none", summary: "auto" });
});

test("the stream maps through the Responses reader: summary, answer, usage", async () => {
  const { h } = await codex([frames.REASONING]);
  const out = await ask(h);
  assert.equal(out.map(d => d.r || "").join(""), frames.SUMMARY);
  assert.equal(out.map(d => d.c || "").join(""), "At 06:12.");
  assert.equal(out.at(-1).fin, "stop");
});

// a 401 renews the token once and sends the request again; the new pair is saved before it is used
test("a 401 renews the token, saves the new pair, then sends the request again once", async () => {
  const { h, seen, posts } = await codex([new Response('{"detail":"Unauthorized"}', { status: 401 }), frames.TEXT]);
  const out = await ask(h);
  assert.equal(out.map(d => d.c || "").join(""), "ok");
  assert.deepEqual(posts.map(p => p.grant_type), ["refresh_token"]);
  assert.deepEqual(seen.map(s => s.headers.Authorization), ["Bearer access-1", "Bearer " + jwt({ exp: 2000000000 })]);
  assert.equal(seen[1].storedAccess, jwt({ exp: 2000000000 }), "saved before it was used");
  const twice = await codex([new Response("no", { status: 401 }), new Response('{"detail":"Unauthorized"}', { status: 401 })]);
  assert.equal((await ask(twice.h)).at(-1).error.status, 401);
  assert.equal(twice.seen.length, 2, "one retry");
});

test("without a sign-in nothing is sent and the answer says to sign in", async () => {
  const { h, seen } = await codex();
  await h.run("oauthSignOut(conn)");
  assert.match((await ask(h)).at(-1).error.message, /Sign in to ChatGPT \(Codex\)/);
  assert.equal(seen.length, 0);
});

test("the backend's 400 for an unsupported parameter is reported with its detail", async () => {
  const { h } = await codex([new Response('{"detail":"Unsupported parameter: max_output_tokens"}', { status: 400 })]);
  const { error } = (await ask(h)).at(-1);
  assert.deepEqual([error.status, error.message], [400, '400: {"detail":"Unsupported parameter: max_output_tokens"}']);
});
