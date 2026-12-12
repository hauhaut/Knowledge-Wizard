// Server activity while a request waits for its first token: Prometheus text from local engines.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const sse = text => new Response(text + "data: [DONE]\n\n");

// Metric names and line shapes come from each engine's docs: vLLM design/metrics.md, SGLang's metrics, llama.cpp server README.
const ENGINES = [
  ["vLLM", 'vllm:num_requests_running{model_name="meta-llama/Llama-3.1-8B-Instruct"} 8.0\nvllm:num_requests_waiting{model_name="meta-llama/Llama-3.1-8B-Instruct"} 3.0\nvllm:kv_cache_usage_perc{model_name="meta-llama/Llama-3.1-8B-Instruct"} 0.63\n', "Server: 8 running · 3 queued · KV 63%"],
  ["older vLLM", "# HELP vllm:num_requests_running Number of requests running\nvllm:num_requests_running 1.0\nvllm:num_requests_waiting 0.0\nvllm:gpu_cache_usage_perc 0.045\n", "Server: 1 running · 0 queued · KV 5%"],
  ["SGLang", 'sglang:num_running_reqs{model_name="m",tp_rank="0"} 2.0\nsglang:num_queue_reqs{model_name="m",tp_rank="0"} 1.0\nsglang:token_usage{model_name="m",tp_rank="0"} 0.63\n', "Server: 2 running · 1 queued · KV 63%"],
  ["llama.cpp", "llamacpp:requests_processing 1\nllamacpp:requests_deferred 0\n", "Server: 1 running · 0 queued"],
];

async function watching(route, stored) {
  const h = panel({ route, stored });
  await h.run("loadCfg()");
  const timers = { intervals: [], cleared: 0 };
  h.ctx.setInterval = (fn, ms) => { timers.intervals.push({ fn, ms }); return timers.intervals.length; };
  h.ctx.clearInterval = () => { timers.cleared++; };
  h.ctx.shown = [];
  return { h, timers };
}
const watch = h => h.run("globalThis.stop = watchServer(cfg.connections[0], text => shown.push(text))");

for (const [engine, text, expected] of ENGINES) test(`${engine} metrics read as running, queued and cache use`, async () => {
  const { h, timers } = await watching(url => url.endsWith("/metrics") ? new Response(text) : new Response("", { status: 404 }));
  watch(h);
  await tick(); await tick();
  assert.deepEqual(h.ctx.shown, [expected]);
  assert.equal(timers.intervals[0].ms, 2000, "polled every two seconds");
  assert.equal(h.other[0].url, "http://localhost:8000/metrics");
  h.run("stop()");
  assert.deepEqual(h.ctx.shown.at(-1), "", "the line clears when the wait ends");
  assert.equal(timers.cleared, 1);
});

test("a server without metrics stays silent and is not asked again", async () => {
  const { h, timers } = await watching();
  watch(h);
  await tick(); await tick();
  timers.intervals[0].fn(); await tick();
  assert.deepEqual(h.ctx.shown, []);
  assert.equal(h.other.filter(r => r.url.endsWith("/metrics")).length, 1);
  assert.equal(timers.cleared, 1, "polling stopped after the first miss");
});

test("each poll updates the line while the request waits", async () => {
  const { h, timers } = await watching();
  let n = 0;
  h.ctx.fetch = async () => new Response(`vllm:num_requests_running ${++n}\nvllm:num_requests_waiting 0\n`);
  watch(h);
  await tick(); await tick();
  timers.intervals[0].fn(); await tick(); await tick();
  assert.deepEqual(h.ctx.shown, ["Server: 1 running · 0 queued", "Server: 2 running · 0 queued"]);
});

test("hosted connections are never polled", async () => {
  const { h, timers } = await watching();
  h.run('globalThis.stop = watchServer(newConnection("openrouter", "https://openrouter.ai/api/v1"), text => shown.push(text))');
  await tick();
  assert.equal(timers.intervals.length + h.other.length, 0);
});

test("a request shows the server's load until its first token, then stops asking", async () => {
  const { h, timers } = await watching(url => url.endsWith("/metrics") ? new Response("vllm:num_requests_running 2\nvllm:num_requests_waiting 1\n") : new Response("", { status: 404 }));
  const result = h.run('streamChat([], 100, $("sumBody"), new AbortController().signal)');
  await tick(); await tick();
  assert.equal(h.node("serverActivity").textContent, "Server: 2 running · 1 queued");
  assert.equal(h.node("serverActivity").hidden, false);
  h.calls[0].resolve(sse('data: {"choices":[{"delta":{"content":"Answer"}}]}\n\n'));
  await result;
  assert.equal(timers.cleared >= 1, true);
  assert.equal(h.node("serverActivity").textContent, "");
  assert.equal(h.node("serverActivity").hidden, true);
});
