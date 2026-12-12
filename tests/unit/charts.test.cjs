const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

// The charts KW draws from a card's numbers (visual-charts.js): the value axis, its tick texts and what a chart writes as Markdown. Every
// expected value is worked out by hand beside its case from the rule it checks.
const src = require("../src.cjs");
const ctx = vm.createContext({ marked: require("../../vendor/marked.umd.js"), DOMPurify: { sanitize: html => html }, micromarkLib: null });
for (const file of ["render.js", "extract-table.js", "visuals.js", "visual-blocks.js", "visual-numbers.js", "visual-tree.js", "visual-charts.js", "visual-markdown.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
const plain = value => JSON.parse(JSON.stringify(value));
const ticks = values => plain(ctx.visualTicks(values));
const md = block => { const { card, error } = ctx.visualRead(JSON.stringify({ blocks: [block] })); assert.ok(card, error); return ctx.visualCardMarkdown(card); };

// 0 is on the axis unless every value is on one side of it and the nearest is at least half the farthest; the step is the smallest of 1, 2,
// 2.5, 5 and 10 times 10^⌊log10(range / 5)⌋ that spans the range in at most 5 intervals; one value v spans v - |v| to v + |v|
test("the value axis: from 0 unless the values sit far from it, a round step of at most 5 intervals, at most 7 ticks", () => {
  // 0 to 40: step 5 would need 8 intervals, 10 needs 4
  assert.deepEqual(ticks([10, 20, 30, 40]), [0, 10, 20, 30, 40]);
  // 0 to 20: 2.5 needs 8, 5 needs 4
  assert.deepEqual(ticks([5, 15, 20]), [0, 5, 10, 15, 20]);
  // 179 is past half of 188, so no 0; range 9, unit 1: step 1 needs ⌈188⌉ - ⌊179⌋ = 9, step 2 needs ⌈94⌉ - ⌊89.5⌋ = 5
  assert.deepEqual(ticks([182, 185, 179, 188]), [178, 180, 182, 184, 186, 188]);
  // both sides of 0: range 3, unit 0.1; 0.5 needs ⌈4⌉ - ⌊-2⌋ = 6, 1 needs 3
  assert.deepEqual(ticks([1, -1, 2]), [-1, 0, 1, 2]);
  // one value, 7: 0 to 14; 2.5 needs ⌈5.6⌉ = 6, 5 needs ⌈2.8⌉ = 3
  assert.deepEqual(ticks([7, 7]), [0, 5, 10, 15]);
  // the same rules below 0: -40 to -5 takes in 0, -188 to -179 does not
  assert.deepEqual(ticks([-40, -5]), [-40, -30, -20, -10, 0]);
  assert.deepEqual(ticks([-188, -179]), [-188, -186, -184, -182, -180, -178]);
  // nothing, or only 0: -1 to 1 by 0.5 (0.25 would need 8)
  assert.deepEqual(ticks([]), [-1, -0.5, 0, 0.5, 1]);
  assert.deepEqual(ticks([0]), [-1, -0.5, 0, 0.5, 1]);
});

test("the axis leaves out gaps and sizes past 1e15, and reads huge and tiny magnitudes in milliseconds", () => {
  const started = performance.now();
  // both 1e308 are gaps, and 3 alone spans 0 to 6 by 2
  assert.deepEqual(ticks([1e308, -1e308, 3]), [0, 2, 4, 6]);
  assert.ok(performance.now() - started < 50);
  assert.deepEqual(ticks([NaN, Infinity, -Infinity, 3, "9"]), [0, 2, 4, 6], "a string is no number here: the reader turns texts into numbers");
  // 2e14 is under half of 1e15, so 0; unit 1e14, step 2e14 spans 5
  assert.deepEqual(ticks([1e15, 2e14]), [0, 2e14, 4e14, 6e14, 8e14, 1e15]);
  // 0.0001 is under half of 0.0004; unit 1e-5, step 1e-4 spans 4
  assert.deepEqual(ticks([0.0001, 0.0004]), [0, 0.0001, 0.0002, 0.0003, 0.0004]);
  // 100.9 to 105.3 needs a step of 2 (1 would need ⌈105.3⌉ - ⌊100.9⌋ = 6): 100 to 106
  assert.deepEqual(ticks([100.9, 105.3]), [100, 102, 104, 106]);
});

test("on any values the ticks are evenly spaced, hold every value and number 2 to 7", () => {
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let run = 0; run < 2000; run++) {
    const scale = 10 ** Math.floor(random() * 27 - 15), values = Array.from({ length: 1 + Math.floor(random() * 6) }, () => (random() - 0.3) * scale * (1 + random() * 1000));
    const got = ctx.visualTicks(values), step = got[1] - got[0];
    assert.ok(got.length >= 2 && got.length <= 7, `${values}: ${got}`);
    assert.ok(got[0] <= Math.min(...values) && got.at(-1) >= Math.max(...values), `${values}: ${got}`);
    for (let i = 2; i < got.length; i++) assert.ok(Math.abs(got[i] - got[i - 1] - step) <= Math.abs(step) * 1e-9, `${values}: ${got}`);
  }
});

// A tick has as many decimals as the step (2.5: 1, 0.25: 2), none when they are 0; a minus is U+2212; from 10,000 up in K, M, B or T
test("a tick's text: the step's decimals, a true minus, thousands as K and millions as M", () => {
  const texts = list => plain(ctx.visualTickTexts(list));
  assert.deepEqual(texts([0, 2.5, 5, 7.5, 10]), ["0", "2.5", "5", "7.5", "10"]);
  assert.deepEqual(texts([-1, -0.5, 0, 0.5, 1]), ["−1", "−0.5", "0", "0.5", "1"]);
  assert.deepEqual(texts([0, 0.25, 0.5, 0.75, 1]), ["0", "0.25", "0.5", "0.75", "1"]);
  assert.deepEqual(texts([178, 180, 182]), ["178", "180", "182"]);
  assert.deepEqual(texts([0, 2000, 4000, 6000, 8000]), ["0", "2000", "4000", "6000", "8000"], "under 10,000 the figure is whole");
  assert.deepEqual(texts([0, 10000, 20000, 30000, 40000]), ["0", "10K", "20K", "30K", "40K"]);
  assert.deepEqual(texts([-20000, 0, 20000]), ["−20K", "0", "20K"]);
  assert.deepEqual(texts([0, 250000, 500000, 750000, 1000000, 1250000]), ["0", "0.25M", "0.5M", "0.75M", "1M", "1.25M"]);
  assert.deepEqual(texts([0, 2e9, 4e9]), ["0", "2B", "4B"]);
  assert.deepEqual(texts([0, 2e14, 4e14]), ["0", "200T", "400T"]);
  assert.deepEqual(texts([0, 0.0005, 0.001]), ["0", "0.0005", "0.001"]);
  assert.deepEqual(texts([0, 2e-8, 4e-8]), ["0", "2e−8", "4e−8"], "past 6 decimals a power of ten");
});

// Markdown is the chart's data: a line and grouped bars as one row per label with the texts as given, a scatter one row per point with
// ✓ ✗ ⚠ before a good, bad or warn one, as a note marks its tone
test("a line, grouped bars and a scatter leave as their title, the y line and a table of the values as written", () => {
  assert.equal(md({ type: "line", title: "Revenue and costs", y: "Million euros", x: "Year", labels: ["2021", "2022", "2023", "2024"],
    series: [{ label: "Revenue", values: [10, 20, 30, 40] }, { label: "Costs", values: [5, null, "15 m", 20] }] }),
  "**Revenue and costs**\n\n*Million euros*\n\n| Year | Revenue | Costs |\n| --- | --- | --- |\n| 2021 | 10 | 5 |\n| 2022 | 20 |  |\n| 2023 | 30 | 15 m |\n| 2024 | 40 | 20 |");
  assert.equal(md({ type: "columns", y: "Score (%)", labels: ["MMLU", "GSM8K"], series: [{ label: "Kestrel 7B", values: [64, 71] }, { label: "Larch 14B", values: ["72%", "84%"] }] }),
    "*Score (%)*\n\n|  | Kestrel 7B | Larch 14B |\n| --- | --- | --- |\n| MMLU | 64 | 72% |\n| GSM8K | 71 | 84% |");
  assert.equal(md({ type: "bars", labels: ["a"], series: [{ label: "S", values: [3] }] }), "|  | S |\n| --- | --- |\n| a | 3 |", "bars take series as columns do");
  assert.equal(md({ type: "scatter", x: "Price ($)", y: "Battery (hours)", items: [{ label: "Dune Pro", x: 1299, y: "15.2 h", tone: "good" }, { label: "Gale Ultra", x: "1,899", y: 10.2, tone: "bad" },
    { label: "Iris 16", x: 1499, y: 8.9, tone: "warn" }, { label: "Arlo 13", x: 649, y: 9.5, tone: "info" }] }),
  "|  | Price (\\$) | Battery (hours) |\n| --- | --- | --- |\n| ✓ Dune Pro | 1299 | 15.2 h |\n| ✗ Gale Ultra | 1,899 | 10.2 |\n| ⚠ Iris 16 | 1499 | 8.9 |\n| Arlo 13 | 649 | 9.5 |");
  // a bars block without series is the bars it always was
  assert.equal(md({ type: "bars", items: [{ label: "a", value: 5 }, { label: "b", value: 10 }] }), "|  | Value |\n| --- | --- |\n| a | █████░░░░░ 5 |\n| b | ██████████ 10 |");
});

test("a chart with nothing to draw stays code: a line of gaps, a scatter without a point; series give bars something to show", () => {
  const read = block => plain(ctx.visualRead(JSON.stringify({ blocks: [block] })));
  assert.equal(read({ type: "line", labels: ["a", "b"], values: [null, "n/a"] }).error, "block 1 (line) has nothing to show");
  assert.equal(read({ type: "scatter", items: [{ label: "A", x: 1 }] }).error, "block 1 (scatter) has nothing to show");
  assert.equal(read({ type: "columns", labels: ["a"], series: [{ label: "S", values: [null] }] }).error, "block 1 (columns) has nothing to show");
  for (const type of ["bars", "columns"]) assert.deepEqual(read({ type, labels: ["MMLU"], series: [{ label: "S", values: [64] }] }).card.blocks.map(b => b.type), [type]);
  // a block without a type: labels and series over times are a line, over names bars, and points with x and y a scatter
  assert.deepEqual(plain(ctx.visualRead(JSON.stringify([{ labels: ["2021", "2022"], series: [[1, 2]] }, { labels: ["MMLU", "GSM8K"], series: [[1, 2]] }, { items: [{ label: "A", x: 1, y: 2 }] }]))).card.blocks.map(b => b.type),
    ["line", "bars", "scatter"]);
});

// A chart shows 40 points; like every block that leaves some out, it says how many
test("a line of more points than a chart shows says how many it leaves out", () => {
  const days = Array.from({ length: 60 }, (_, n) => n + 1);
  const { card } = plain(ctx.visualRead(JSON.stringify({ blocks: [{ type: "line", y: "Visits", labels: days.map(n => "D" + n), series: [{ label: "V", values: days }] }, { type: "line", items: days.map(n => ({ label: "D" + n, value: n })) },
    { type: "line", labels: ["a", "b"], series: [{ label: "V", values: [1, 2, 3] }] }] })));
  assert.deepEqual(card.blocks.map(b => [b.labels.length, b.labels.at(-1), b.more]), [[40, "D40", 20], [40, "D40", 20], [2, "b", 0]]);
});
