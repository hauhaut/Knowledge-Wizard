const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const plain = value => JSON.parse(JSON.stringify(value));
const sse = text => new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const truncated = text => new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\ndata: " + JSON.stringify({ choices: [{ delta: {}, finish_reason: "length" }] }) + "\n\ndata: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
const repair = (h, text) => plain(h.run(`jsonRepair(${JSON.stringify(text)})`));

async function loaded() {
  const h = panel();
  await h.run("loadCfg()");
  return h;
}

test("a JSON answer is read as it is, with the text and code fence a model puts around it left out", async () => {
  const h = await loaded();
  assert.deepEqual(repair(h, '{"cards":[{"front":"a","back":"b"}]}'), { cards: [{ front: "a", back: "b" }] });
  assert.deepEqual(repair(h, 'Here is the table:\n\n```json\n{"rows": [{"name": "Ada", "year": "1843"}]}\n```\n\nLet me know if you want more.'), { rows: [{ name: "Ada", year: "1843" }] });
  // braces, brackets and commas inside a string are not structure; a { in the prose before is skipped
  assert.deepEqual(repair(h, 'Use {braces} freely. {"a": "x, } ] {", "b": [1, 2]}'), { a: "x, } ] {", b: [1, 2] });
  assert.deepEqual(repair(h, "  [1, 2, 3]  "), [1, 2, 3]);
});

test("trailing commas are ignored, and an answer cut off at the length limit is closed where it stopped, without its unfinished entry", async () => {
  const h = await loaded();
  assert.deepEqual(repair(h, '{"a": [1, 2,], "b": {"c": 3,},}'), { a: [1, 2], b: { c: 3 } });
  // cut inside a string of the second row: the second row keeps the fields that were finished
  assert.deepEqual(repair(h, '{"rows":[{"a":"1","b":"2"},{"a":"3","b":"par'), { rows: [{ a: "1", b: "2" }, { a: "3" }] });
  // cut right after a finished row, and cut before any row
  assert.deepEqual(repair(h, '{"rows":[{"a":"1","b":"2"},'), { rows: [{ a: "1", b: "2" }] });
  assert.deepEqual(repair(h, '{"rows":[{"a":"1","b":'), { rows: [{ a: "1" }] });
  assert.deepEqual(repair(h, '{"rows":['), { rows: [] });
  assert.deepEqual(repair(h, "[1, 2, 3, 4"), [1, 2, 3]);
  // a key whose value never came is dropped
  assert.deepEqual(repair(h, '{"title":"T","cards":[{"front":"f","back":"b"},{"front":"g","back":'), { title: "T", cards: [{ front: "f", back: "b" }, { front: "g" }] });
});

test("an answer with no JSON in it says so", async () => {
  const h = await loaded();
  for (const text of ["", "I could not find any rows.", "```\nnothing\n```", "{ not json at all }"]) assert.throws(() => h.run(`jsonRepair(${JSON.stringify(text)})`), /did not answer with JSON/, text);
});

test("a table's columns become keys, a strict schema, and the labels back", async () => {
  const h = await loaded();
  const spec = plain(h.run(`tableSpec(${JSON.stringify("Product name: as written\nPrice (USD)\nRating, out of 5: number only\nproduct name")})`));
  assert.deepEqual(spec.columns, [
    { key: "product_name", label: "Product name", note: "as written" },
    { key: "price_usd", label: "Price (USD)", note: "" },
    { key: "rating_out_of_5", label: "Rating, out of 5", note: "number only" },
    { key: "product_name_2", label: "product name", note: "" },
  ]);
  // OpenAI structured outputs: every property required, no additional ones, and an object at the root
  assert.deepEqual(spec.schema, {
    type: "object", additionalProperties: false, required: ["rows"],
    properties: { rows: { type: "array", items: {
      type: "object", additionalProperties: false, required: ["product_name", "price_usd", "rating_out_of_5", "product_name_2"],
      properties: { product_name: { type: "string", description: "Product name: as written" }, price_usd: { type: "string", description: "Price (USD)" }, rating_out_of_5: { type: "string", description: "Rating, out of 5: number only" }, product_name_2: { type: "string", description: "product name" } },
    } } },
  });
  assert.throws(() => h.run('tableSpec("")'), /Name at least one column/);
  assert.throws(() => h.run(`tableSpec(${JSON.stringify(Array.from({ length: 13 }, (_, i) => "c" + i).join("\n"))})`), /at most 12 columns/);
});

// ---- askStructured: the request, the fallback, what it remembers ----
const SCHEMA = '{ type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: "string" } } }';
const ask = h => h.run(`askStructured("Give a.", ${SCHEMA}, new AbortController().signal)`);

test("the schema goes to the server as the response format and is named in the instruction too, thinking is off and the answer is read", async () => {
  const h = await loaded();
  const done = ask(h);
  while (!h.calls.length) await tick();
  const [call] = h.calls;
  assert.deepEqual(call.body.response_format, { type: "json_schema", json_schema: { name: "result", strict: true, schema: { type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: "string" } } } } });
  const last = call.body.messages.at(-1).content;
  assert.ok(last.startsWith("Give a.\n\nReply with only JSON"), last);
  assert.ok(last.includes('"required":["a"]'), "the instruction carries the schema, for a server that takes the parameter and ignores it");
  call.resolve(sse('{"a":"yes"}'));
  const out = plain(await done);
  assert.deepEqual([out.value, out.mode, out.truncated], [{ a: "yes" }, "schema", false]);
});

test("a server that refuses response_format is asked again with the instruction alone, and the refusal is remembered for that model", async () => {
  const h = await loaded();
  const first = ask(h);
  while (!h.calls.length) await tick();
  h.calls[0].resolve(new Response('{"error":{"message":"response_format type json_schema is not supported","code":"1210"}}', { status: 400 }));
  while (h.calls.length < 2) await tick();
  assert.equal(h.calls[1].body.response_format, undefined);
  assert.ok(h.calls[1].body.messages.at(-1).content.includes("Reply with only JSON"));
  h.calls[1].resolve(sse('```json\n{"a":"b",}\n```'));
  const out = plain(await first);
  assert.deepEqual([out.value, out.mode], [{ a: "b" }, "instructed"], "a fenced answer with a trailing comma is still read");
  // the next ask does not try the parameter again
  const second = ask(h);
  while (h.calls.length < 3) await tick();
  assert.equal(h.calls[2].body.response_format, undefined);
  h.calls[2].resolve(sse('{"a":"c"}'));
  assert.equal(plain(await second).mode, "instructed");
  assert.equal(h.calls.length, 3, "one request each, after the refusal");
});

test("only a refusal of the request is retried without the format: a rate limit, a server error and a context overflow are not", async () => {
  for (const [status, body] of [[429, "slow down"], [500, "boom"], [400, '{"error":{"message":"This model\'s maximum context length is 1000 tokens. However, you requested 5000 tokens (4000 in the messages, 1000 in the completion).","code":"context_length_exceeded"}}']]) {
    const h = await loaded();
    const done = ask(h).then(() => "answered", e => e.message);
    while (!h.calls.length) await tick();
    h.calls[0].resolve(new Response(body, { status }));
    for (let i = 0; i < 20; i++) await tick();
    // an overflow is for the fitting loop (streamFitted) to shrink, which asks once more; the others end here
    if (status === 400) { while (h.calls.length < 2) await tick(); assert.ok(h.calls[1].body.response_format, "the retry is the shrunk request, still asking for the format"); h.calls[1].resolve(sse('{"a":"x"}')); await done; }
    else { assert.match(await done, new RegExp("^" + status)); assert.equal(h.calls.length, 1, String(status)); }
  }
});

// An answer cut off at the length limit is asked once more, the same request again: the reasoning that ran past its room is what
// varies from one request to the next
const cutOff = async second => {
  const h = await loaded();
  const done = h.run('askStructured("Give rows.", { type: "object" }, new AbortController().signal)');
  while (!h.calls.length) await tick();
  h.calls[0].resolve(truncated('{"rows":[{"a":"1"},{"a":"2"},{"a":"3"'));
  for (let i = 0; h.calls.length < 2; i++) { assert.ok(i < 2000, "asked once more"); await tick(); }
  assert.deepEqual(h.calls[1].body, h.calls[0].body, "asked once more as it was");
  h.calls[1].resolve(second);
  const out = plain(await done);
  assert.equal(h.calls.length, 2, "once more, no more");
  return [out.value, out.truncated];
};

test("an answer cut off at the length limit is asked once more, and the whole answer is kept", async () =>
  assert.deepEqual(await cutOff(sse('{"rows":[{"a":"1"},{"a":"2"},{"a":"3"},{"a":"4"}]}')), [{ rows: [{ a: "1" }, { a: "2" }, { a: "3" }, { a: "4" }] }, false]));

test("an answer cut off twice is read as far as the second goes and marked", async () =>
  assert.deepEqual(await cutOff(truncated('{"rows":[{"a":"1"},{"a":"2"')), [{ rows: [{ a: "1" }, { a: "2" }] }, true]));

test("an answer cut off is kept when asking once more fails", async () =>
  assert.deepEqual(await cutOff(new Response("boom", { status: 500 })), [{ rows: [{ a: "1" }, { a: "2" }, { a: "3" }] }, true]));

test("a table's rows keep the columns' order, take every value as text, and leave a missing one empty", async () => {
  const h = await loaded();
  const rows = plain(h.run(`extractCells(${JSON.stringify([{ product_name: "Pen", price_usd: "$2.50", rating_out_of_5: 4 }, { product_name: "Ink" }, "junk", { price_usd: "7" }])}, ${JSON.stringify([{ key: "product_name", label: "Product name" }, { key: "price_usd", label: "Price (USD)" }, { key: "rating_out_of_5", label: "Rating" }])})`));
  assert.deepEqual(rows, [["Product name", "Price (USD)", "Rating"], ["Pen", "$2.50", "4"], ["Ink", "", ""], ["", "7", ""]]);
});

// reasoning.js (PRESETS, HEADROOM): glm is Off, Low, High, Max; gpt-oss is Low, Medium, High with no Off; a local server's chat template
// takes enable_thinking:false for Off and reasoning_effort for a level. The headroom added to the answer limit is 0 for Off, 8,000 for Low,
// and 32,000 for a model whose levels nobody measured.
for (const [preset, expected] of [
  ["glm", { kwargs: { enable_thinking: false }, max: 4000 }],
  ["gptoss", { kwargs: { reasoning_effort: "low" }, max: 12000 }],
  ["", { kwargs: undefined, max: 36000 }],
]) test(`a structured request thinks as little as the model allows: ${preset ? "preset " + preset : "no levels known"}`, async () => {
  const h = await loaded();
  if (preset) await h.run(`saveProfile(cfg.selection, { preset: ${JSON.stringify(preset)} })`);
  const done = ask(h);
  while (!h.calls.length) await tick();
  assert.deepEqual([h.calls[0].body.chat_template_kwargs, h.calls[0].body.max_tokens], [expected.kwargs, expected.max]);
  h.calls[0].resolve(sse('{"a":"x"}'));
  await done;
});
