// A model's context window is the user's own number, else what its server reports now, else the last window the
// server reported, else the assumed window (262,144 unless Advanced sets another). Selecting a model never turns the
// server's number into the user's.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const plain = value => JSON.parse(JSON.stringify(value));
// a vLLM server: GET /v1/models carries max_model_len, GET /version names the engine; `state.models` is what it serves now
const vllm = state => url => {
  if (state.offline) throw new TypeError("Failed to fetch");
  const path = new URL(url).pathname;
  if (path === "/v1/models") return Response.json({ data: state.models });
  if (path === "/version") return Response.json({ version: "0.11.0" });
  return new Response("", { status: 404 });
};
const window = h => plain(h.run("[modelInfo().contextTokens, contextWindow(cfg.selection).origin]"));

async function selectedAt(ctx) {
  const state = { models: [{ id: "glm", owned_by: "vllm", max_model_len: ctx }] };
  const h = panel({ stored: {}, route: vllm(state) });
  await h.run("init()");
  h.node("hosts").value = "localhost:8000";
  await h.run("scan()"); // one server with one model: Find models selects it
  assert.equal(h.run("cfg.model"), "glm");
  return { h, state };
}

test("selecting a model leaves its context window to the server", async () => {
  const { h } = await selectedAt(262144);
  assert.equal(h.run("cfg.profiles[targetKey(cfg.selection)].contextTokens"), undefined);
  assert.deepEqual(window(h), [262144, "server"]);
  assert.equal(h.run("cfg.contextTokens"), 262144);
});

test("when the server is restarted with a smaller window, the next Find models follows it", async () => {
  const { h, state } = await selectedAt(262144);
  state.models = [{ id: "glm", owned_by: "vllm", max_model_len: 131072 }];
  await h.run("scan()");
  assert.deepEqual(window(h), [131072, "server"]);
  assert.equal(String(h.node("contextTokens").value), "131072");
  assert.equal(h.node("contextOrigin").textContent, "Reported by the server.");
});

test("a window the user types wins until it is cleared or reset", async () => {
  const { h } = await selectedAt(262144);
  await h.run("saveCfg({ contextTokens: 50000 })");
  assert.deepEqual(window(h), [50000, "user"]);
  assert.equal(h.run("cfg.profiles[targetKey(cfg.selection)].contextTokens"), 50000);
  assert.equal(h.node("contextOrigin").textContent, "Set by you.");
  assert.equal(h.node("btnContextReset").hidden, false);
  h.node("contextTokens").value = "";
  await h.node("contextTokens").listeners.change();
  assert.deepEqual(window(h), [262144, "server"]);
  assert.equal(h.run("'contextTokens' in cfg.profiles[targetKey(cfg.selection)]"), false);
  assert.equal(h.node("btnContextReset").hidden, true);
  await h.run("saveCfg({ contextTokens: 64000 })");
  await h.node("btnContextReset").click();
  assert.deepEqual(window(h), [262144, "server"]);
});

test("an offline server keeps its last window, labelled as last reported", async () => {
  const { h, state } = await selectedAt(262144);
  state.offline = true;
  await h.node("btnCheck").click();
  assert.match(h.node("connectionStatus").textContent, /^Cannot reach the server/);
  assert.deepEqual(window(h), [262144, "seen"]);
  assert.equal(h.node("contextOrigin").textContent, "Last reported by the server.");
  state.offline = false;
  await h.node("btnCheck").click();
  assert.deepEqual(window(h), [262144, "server"]);
  assert.equal(h.node("contextOrigin").textContent, "Reported by the server.");
});

test("a changed server window does not hide that the user's own number still applies", async () => {
  const { h, state } = await selectedAt(262144);
  h.node("contextTokens").value = "100000";
  await h.node("contextTokens").listeners.change();
  state.models = [{ id: "glm", owned_by: "vllm", max_model_len: 131072 }];
  await h.node("btnCheck").click();
  assert.equal(h.node("connectionStatus").textContent, "Connected · selected model is available · Context window now 131,072 tokens (was 262,144). Your setting of 100,000 tokens still applies.");
  assert.deepEqual(window(h), [100000, "user"]);
});

test("the last window the server reported is kept while the server stops reporting one", async () => {
  const { h, state } = await selectedAt(262144);
  state.models = [{ id: "glm", owned_by: "vllm" }];
  await h.run("scan()");
  assert.deepEqual(window(h), [262144, "seen"]);
  assert.equal(h.node("contextOrigin").textContent, "Last reported by the server.");
  state.models = [{ id: "another", owned_by: "vllm", max_model_len: 32768 }];
  await h.run("scan()");
  assert.deepEqual(window(h), [262144, "seen"], "the selected model is no longer served, its last window is kept");
});

// windows this is built for are 262k at the least and usually close to 1M, so a window nothing reported is taken as 262,144
test("a model whose window was never reported gets the 262,144 assumption, which Advanced can change", async () => {
  const { h, state } = await selectedAt(262144);
  state.models = [{ id: "glm", owned_by: "vllm", max_model_len: 1048576 }, { id: "mystery", owned_by: "vllm" }];
  await h.run("scan()");
  const mystery = "modelInfo({ connectionId: cfg.selection.connectionId, model: 'mystery' }).contextTokens";
  assert.equal(h.run(mystery), 262144);
  await h.run("selectModel(cfg.selection.connectionId, 'mystery')");
  assert.equal(h.node("contextOrigin").textContent, "Assumed minimum: the server does not report one.");
  h.node("contextFallback").value = "200000";
  await h.node("contextFallback").listeners.change();
  assert.equal(h.run(mystery), 200000);
  assert.equal(h.run("modelInfo({ connectionId: cfg.selection.connectionId, model: 'glm' }).contextTokens"), 1048576);
});

test("Check connection reads the window again and says when it changed", async () => {
  const { h, state } = await selectedAt(262144);
  state.models = [{ id: "glm", owned_by: "vllm", max_model_len: 131072 }];
  await h.node("btnCheck").click();
  assert.equal(h.node("connectionStatus").textContent, "Connected · selected model is available · Context window now 131,072 tokens (was 262,144).");
  assert.deepEqual(window(h), [131072, "server"]);
  await h.node("btnCheck").click();
  assert.equal(h.node("connectionStatus").textContent, "Connected · selected model is available");
});
