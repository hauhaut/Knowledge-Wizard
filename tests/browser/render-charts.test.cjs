// The charts KW draws in a card from numbers alone: a line, a scatter and grouped bars. Positions are checked against the scale's two
// ends, readouts against the input's own texts, and fit, contrast and exports at the panel's widths. Expected values are worked out by
// hand beside each case from the input.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { openPanel } = require("./harness.cjs");
const { installTools, cardProblems } = require("./render-util.cjs");

const fence = card => "```visual\n" + JSON.stringify(card) + "\n```";
const LINE = { type: "line", labels: ["2021", "2022", "2023", "2024"], series: [{ label: "Revenue", values: [10, 20, 30, 40] }, { label: "Costs", values: [5, null, 15, 20] }] };
const SCATTER = { type: "scatter", items: [{ label: "A", x: 1, y: 10 }, { label: "B", x: 3, y: 30 }, { label: "C", x: 5, y: 20 }] };
const GROUPS = { type: "bars", labels: ["MMLU", "GSM8K"], series: [{ label: "A", values: [64, 71] }, { label: "B", values: [72, 84] }] };

// invented content of the kinds a reading assistant charts: quarters, months with a gap, a price test, benchmarks, and the hard cases
const QUARTERS = ["Q1 2024", "Q2 2024", "Q3 2024", "Q4 2024", "Q1 2025", "Q2 2025", "Q3 2025", "Q4 2025"];
const FIXTURES = [
  { title: "Halden Energy by quarter", blocks: [{ type: "line", y: "Million euros", x: "Quarter", labels: QUARTERS, series: [{ label: "Revenue", values: [4.1, 4.6, 5.2, 5.0, 5.4, 6.1, 6.6, 7.2] },
    { label: "Costs", values: [3.8, 4.0, 4.4, 4.9, 4.7, 5.0, 5.3, 5.6] }, { label: "Profit", values: [0.3, 0.6, 0.8, 0.1, 0.7, 1.1, 1.3, 1.6] }] }, { type: "caption", text: "Q4 2024 carried a one-off grid levy [S1]" }] },
  { title: "Bike rentals in Halden, 2025", blocks: [{ type: "line", y: "Rentals", labels: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
    series: [{ label: "All bikes", values: [4100, 3800, 6900, 9800, 14200, 18600, 21300, null, 15400, 10200, 6000, 4400] }, { label: "Electric", values: ["740", "720", "1,600", "2,500", "4,100", "5,900", "7,300", "n/a", "6,000", "4,200", "2,500", "1,800"] }] }] },
  { title: "Nine laptops on one battery test", blocks: [{ type: "scatter", x: "Price ($)", y: "Battery (hours)", items: [{ label: "Arlo 13", x: 649, y: 9.5 }, { label: "Brisk 14", x: 799, y: 12.1 }, { label: "Cove 15", x: 899, y: 7.8 },
    { label: "Fjord Air", x: 999, y: 13.4 }, { label: "Ember X", x: 1149, y: 11 }, { label: "Dune Pro", x: 1299, y: 15.2, tone: "good" }, { label: "Iris 16", x: 1499, y: 8.9 },
    { label: "Halo Max", x: 1699, y: 16.8, tone: "good" }, { label: "Gale Ultra", x: 1899, y: 10.2, tone: "bad" }] }] },
  { title: "Three open models on five benchmarks", blocks: [{ type: "bars", max: 100, y: "Score (%)", labels: ["MMLU", "GSM8K", "HumanEval", "MATH", "GPQA Diamond (graduate-level science questions)"],
    series: [{ label: "Kestrel 7B", values: [64, 71, 48, 32, 29] }, { label: "Larch 14B", values: [72, 84, 61, 45, 36] }, { label: "Marten 70B", values: [81, 92, 74, 58, 47] }] },
  { type: "columns", y: "Change in score", labels: ["MMLU", "GSM8K", "HumanEval"], series: [{ label: "After tuning", values: [3, -2.5, 6] }, { label: "After pruning", values: [-4, -1, "−0.5"] }] },
  { type: "columns", y: "Tokens per second", labels: ["Q4_K_M", "Q5_K_M", "Q6_K", "Q8_0"], series: [{ label: "CPU, 16 threads", values: [18.2, 15.1, 13.4, 11] }, { label: "GPU", values: [92, 81, 74, 64] }] }] },
  { title: "Eight sensors over forty days", blocks: [{ type: "line", y: "Water level (cm)", labels: Array.from({ length: 40 }, (_, i) => `2025-03-${String(i % 30 + 1).padStart(2, "0")}`),
    series: Array.from({ length: 8 }, (_, k) => ({ label: `Gauge ${k + 1} at the northern pier of the old harbour`, values: Array.from({ length: 40 }, (_, i) => (i === 17 + k ? null : Math.round(100 * Math.sin(i / 6 + k) + 20 * k) / 10)) })) }] },
  { title: "Edges", blocks: [{ type: "line", title: "One point", labels: ["2024"], values: [12] }, { type: "line", title: "Two points, equal", labels: ["2023", "2024"], values: [7, 7] },
    { type: "line", title: "National debt", y: "Euros", labels: ["2022", "2023", "2024"], values: [1.21e12, 1.34e12, 1.5e12] }, { type: "line", title: "Error rate", y: "Share of requests", labels: ["Mon", "Tue", "Wed"], values: ["0.0021%", "0.0004%", "0.0013%"] },
    { type: "scatter", title: "One measure, one point", x: "Weight (kg)", y: "Range (km)", items: [{ label: "Only model with a very long name that will not fit beside its point", x: 12, y: 40 }] }] },
];

async function panel(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  await page.evaluate(() => { document.getElementById("emptyState").hidden = true; });
  return page;
}
// a live chart draws its plot once it has a width: the frame after it is placed
const drawn = page => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
// serialized into the page: a drawing's geometry in its own coordinates
function geometry(svg) {
  const num = (node, name) => Number(node.getAttribute(name)), grid = [...svg.querySelectorAll(".vis-grid")].filter(l => num(l, "y1") === num(l, "y2"));
  const centre = node => (node.localName === "circle" ? [num(node, "cx"), num(node, "cy")]
    : (([xs, ys]) => [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2])(node.getAttribute("points").split(" ").map(p => p.split(",").map(Number)).reduce(([xs, ys], [x, y]) => [[...xs, x], [...ys, y]], [[], []])));
  return { view: svg.getAttribute("viewBox"), ticks: [...svg.querySelectorAll(".vis-tick:not(.vis-tick-x)")].map(t => t.textContent), xs: [...svg.querySelectorAll(".vis-tick-x")].map(t => t.textContent),
    grid: grid.map(l => [num(l, "x1"), num(l, "x2"), num(l, "y1")]), zero: grid.findIndex(l => l.classList.contains("vis-zero")),
    marks: k => [...svg.querySelectorAll(`.vis-mark.vis-s-${k}:not(.vis-on)`)].map(centre), path: k => svg.querySelector(`.vis-line.vis-s-${k}`).getAttribute("d") };
}

// Revenue [10, 20, 30, 40] and Costs [5, -, 15, 20] over 2021-2024 drawn at 640: the axis is 0 to 40 by 10, a marker i of 3 along the 0
// gridline's ends, its height v/40 of the way from the 0 gridline to the 40 one, and Costs a path broken at its gap
test("a line's markers stand at their values on the scale's two ends, its path breaks at a gap, and nothing is smoothed", async t => {
  const page = await panel(t, { width: 1240 });
  const got = await page.evaluate(([card, geometry]) => {
    const root = visualCardEl(visualRead(JSON.stringify(card)).card, { width: 640 });
    document.getElementById("sumBody").append(root);
    const g = eval(`(${geometry})`)(root.querySelector(".vis-chart-plot svg"));
    return { ...g, revenue: g.marks(1), costs: g.marks(2), costsPath: g.path(2), revenuePath: g.path(1), marks: undefined, path: undefined };
  }, [{ blocks: [LINE] }, geometry.toString()]);
  assert.match(got.view, /^0 0 640 \d+$/);
  assert.deepEqual(got.ticks, ["0", "10", "20", "30", "40"]);
  assert.equal(got.zero, 0, "the 0 gridline is the zero line");
  const [x1, x2, y0] = got.grid[0], y40 = got.grid[4][2];
  for (const [series, values] of [[got.revenue, [10, 20, 30, 40]], [got.costs, [5, 15, 20]]]) {
    const at = values.length === 4 ? [0, 1, 2, 3] : [0, 2, 3];
    series.forEach(([cx, cy], n) => {
      assert.ok(Math.abs(cx - (x1 + at[n] * (x2 - x1) / 3)) <= 0.1, `x of ${values[n]}: ${cx}`);
      assert.ok(Math.abs(cy - (y0 - values[n] / 40 * (y0 - y40))) <= 0.1, `y of ${values[n]}: ${cy}`);
    });
  }
  assert.deepEqual([got.costsPath.match(/M/g).length, got.costsPath.match(/L/g).length], [2, 1]);
  assert.deepEqual([got.revenuePath.match(/M/g).length, got.revenuePath.match(/L/g).length], [1, 3], "straight segments between the values: no curve commands");
  assert.equal(got.revenue.length + got.costs.length, 7, "a marker for each value, none for the gap");
});

test("a line reads out by keys, pointer and touch, and its legend hides a series and rescales the axis", async t => {
  const page = await panel(t, { width: 380, height: 900 });
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, fence({ blocks: [LINE] }));
  await drawn(page);
  const state = () => page.evaluate(() => ({ live: el.querySelector(".vis-chart .vis-sr").textContent, at: el.querySelector(".vis-chart-at").textContent,
    keys: [...el.querySelectorAll(".vis-chart-key")].map(k => [k.getAttribute("aria-pressed"), k.querySelector(".vis-num").textContent]),
    ticks: [...el.querySelectorAll(".vis-tick:not(.vis-tick-x)")].map(t => t.textContent), paths: el.querySelectorAll("path.vis-line").length }));
  // Tab reaches the legend's buttons, then the plot, then the Values summary
  await page.evaluate(() => el.querySelector(".vis-chart-key").focus());
  const order = [await page.evaluate(() => document.activeElement.textContent)];
  for (let i = 0; i < 3; i++) { await page.keyboard.press("Tab"); order.push(await page.evaluate(() => document.activeElement.className || document.activeElement.localName)); }
  assert.deepEqual(order, ["Revenue40", "vis-chart-key", "vis-chart-plot", "summary"]);
  await page.keyboard.press("Shift+Tab");
  assert.equal((await state()).live, "2024: Revenue 40, Costs 20", "focus on the plot reads the last position");
  await page.keyboard.press("ArrowLeft");
  assert.deepEqual(await state(), { live: "2023: Revenue 30, Costs 15", at: "2023", keys: [["true", "30"], ["true", "15"]], ticks: ["0", "10", "20", "30", "40"], paths: 2 });
  await page.keyboard.press("ArrowLeft");
  assert.equal((await state()).live, "2022: Revenue 20, Costs no value", "a gap is read as such");
  assert.deepEqual((await state()).keys, [["true", "20"], ["true", "–"]]);
  await page.keyboard.press("Home");
  assert.equal((await state()).live, "2021: Revenue 10, Costs 5");
  // the arrow keys reach every position in order
  const heard = [];
  for (let i = 0; i < 4; i++) { heard.push((await state()).at); await page.keyboard.press("ArrowRight"); }
  assert.deepEqual(heard, ["2021", "2022", "2023", "2024"]);
  await page.keyboard.press("Escape");
  assert.equal((await state()).at, "2024", "Escape goes back to the last position");
  // a pointer over 2022 reads it; leaving the plot goes back to the last
  const box = await page.evaluate(() => { const svg = el.querySelector(".vis-chart-plot svg"), r = svg.getBoundingClientRect(), grid = svg.querySelector(".vis-grid"), scale = r.width / svg.viewBox.baseVal.width;
    return { x: r.left + (Number(grid.getAttribute("x1")) + (Number(grid.getAttribute("x2")) - Number(grid.getAttribute("x1"))) / 3) * scale, y: r.top + r.height / 2 }; });
  await page.mouse.move(box.x + 4, box.y);
  assert.deepEqual([(await state()).at, (await state()).keys], ["2022", [["true", "20"], ["true", "–"]]]);
  assert.equal(await page.evaluate(() => el.querySelectorAll(".vis-on").length), 1, "one filled marker: Costs has none there");
  await page.mouse.move(box.x, box.y + 400);
  assert.equal((await state()).at, "2024");
  // a tap selects, and the selection stays after the finger lifts
  await page.evaluate(({ x, y }) => { const plot = el.querySelector(".vis-chart-plot"); for (const type of ["pointerdown", "pointerup", "pointerleave"]) plot.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerType: "touch", bubbles: true })); }, box);
  assert.equal((await state()).at, "2022");
  // hiding Revenue leaves Costs [5, 15, 20]: 5 is under half of 20, so 0 to 20 by 5; the last series shown cannot be hidden
  await page.getByRole("button", { name: "Revenue" }).click();
  assert.deepEqual([(await state()).keys.map(k => k[0]), (await state()).ticks, (await state()).paths], [["false", "true"], ["0", "5", "10", "15", "20"], 1]);
  await page.getByRole("button", { name: "Costs" }).click();
  assert.deepEqual((await state()).keys.map(k => k[0]), ["false", "true"]);
  await page.getByRole("button", { name: "Revenue" }).press("Enter");
  assert.deepEqual([(await state()).keys.map(k => k[0]), (await state()).ticks], [["true", "true"], ["0", "10", "20", "30", "40"]]);
  const focus = await page.evaluate(() => { el.querySelector(".vis-chart-plot").focus(); const s = getComputedStyle(document.activeElement); return [s.outlineStyle, s.outlineWidth, document.activeElement.getAttribute("aria-label")]; });
  assert.deepEqual(focus, ["solid", "2px", "Line chart: Revenue, Costs, 2021 to 2024. Arrow keys read the values."]);
});

test("a hover on a line of 8 series and 40 positions moves the readout in under 4 ms each, never redrawing the plot", async t => {
  const page = await panel(t, { width: 1240, height: 900 });
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, fence(FIXTURES[4]));
  await drawn(page);
  const got = await page.evaluate(() => {
    const plot = el.querySelector(".vis-chart-plot"), svg = plot.querySelector("svg"), r = svg.getBoundingClientRect(), times = [];
    for (let i = 0; i < 100; i++) {
      const started = performance.now();
      plot.dispatchEvent(new PointerEvent("pointermove", { clientX: r.left + r.width * i / 99, clientY: r.top + 20, pointerType: "mouse", bubbles: true }));
      times.push(performance.now() - started);
    }
    return { slowest: Math.max(...times), same: plot.querySelector("svg") === svg, at: el.querySelector(".vis-chart-at").textContent, dense: !!el.querySelector(".vis-chart.vis-dense") };
  });
  if (process.env.TEST_BUDGETS) assert.ok(got.slowest < 4, `slowest hover ${got.slowest.toFixed(2)} ms`);
  assert.deepEqual([got.same, got.at, got.dense], [true, "2025-03-10", true], "the last position, the 40th label; a line past 24 positions tells its series apart by dashes");
});

// A (1, 10), B (3, 30), C (5, 20): x from 0 (1 is under half of 5) by 1, y from 0 by 10; C stands on the right edge, so its label goes left
test("a scatter's axes, its labels beside their points, its readout in x order, and the dim of the points without a tone", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, fence({ blocks: [SCATTER, { ...SCATTER, items: SCATTER.items.map((p, i) => (i === 1 ? { ...p, tone: "good" } : p)) }] }));
  await drawn(page);
  const got = await page.evaluate(([geometry]) => {
    const g = eval(`(${geometry})`)(el.querySelector(".vis-chart-plot svg")), labels = [...el.querySelector(".vis-chart-plot svg").querySelectorAll(".vis-pt-label")];
    const toned = [...el.querySelectorAll(".vis-chart")[1].querySelectorAll(".vis-pt")].map(p => p.dataset.tone || (p.classList.contains("vis-pt-dim") ? "dim" : ""));
    return { ticks: g.ticks, xs: g.xs, anchors: labels.map(l => [l.textContent, l.getAttribute("text-anchor")]), at: el.querySelector(".vis-chart-at").textContent, toned };
  }, [geometry.toString()]);
  assert.deepEqual(got, { ticks: ["0", "10", "20", "30"], xs: ["0", "1", "2", "3", "4", "5"], anchors: [["A", "start"], ["B", "start"], ["C", "end"]], at: "3 points", toned: ["dim", "good", "dim"] });
  await page.locator(".vis-chart-plot").first().focus();
  const heard = [];
  for (let i = 0; i < 3; i++) { await page.keyboard.press("ArrowRight"); heard.push(await page.evaluate(() => el.querySelector(".vis-chart .vis-sr").textContent)); }
  assert.deepEqual(heard, ["A: x 1, y 10", "B: x 3, y 30", "C: x 5, y 20"]);
  assert.equal(await page.evaluate(() => el.querySelector(".vis-chart-at").textContent), "C: x 5, y 20");
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => el.querySelector(".vis-chart-at").textContent), "3 points");
});

// The prototype placed a label left of a point near the y axis over the axis's ticks; a label's box now starts at the plot's left edge
test("a scatter's labels stay inside the plot and off each other and the points; one that has no room is left out", async t => {
  for (const width of [380, 1240]) {
    const page = await panel(t, { width, height: 800 });
    await page.evaluate(async md => { window.el = mount(md); await settle(); }, fence({ blocks: [{ type: "scatter", x: "Parameters (B)", y: "Score", items: [
      { label: "Gemma 9B", x: 9, y: 61.2 }, { label: "Qwen 14B", x: 14, y: 66.8 }, { label: "GLM 32B", x: 32, y: 71.5 }, { label: "Llama 70B", x: 70, y: 74.9, tone: "warn" }, { label: "Qwen 72B", x: 72, y: 77.3, tone: "good" },
      { label: "Mixtral 47B", x: 47, y: 68.2 }, { label: "Phi 4B", x: 4, y: 55.1 }, { label: "Mistral 7B", x: 7, y: 57.9 }, { label: "DeepSeek 236B", x: 236, y: 80.4 }] }] }));
    await drawn(page);
    const got = await page.evaluate(() => {
      const svg = el.querySelector(".vis-chart-plot svg"), grid = svg.querySelector(".vis-grid"), left = Number(grid.getAttribute("x1")), bottom = Math.max(...[...svg.querySelectorAll(".vis-grid")].map(l => Number(l.getAttribute("y1"))));
      const boxes = [...svg.querySelectorAll(".vis-pt-label")].map(l => { const b = l.getBBox(); return { text: l.textContent, box: [b.x, b.y, b.x + b.width, b.y + b.height] }; });
      const points = [...svg.querySelectorAll(".vis-pt")].map(p => [Number(p.getAttribute("cx")), Number(p.getAttribute("cy"))]), meets = (a, c) => a[0] < c[2] && c[0] < a[2] && a[1] < c[3] && c[1] < a[3];
      return { width: svg.viewBox.baseVal.width, left, bottom, boxes, clash: boxes.flatMap((a, i) => boxes.slice(i + 1).filter(c => meets(a.box, c.box)).map(c => a.text + " / " + c.text)),
        onPoint: boxes.flatMap(a => points.filter(([x, y]) => meets(a.box, [x - 4.5, y - 4.5, x + 4.5, y + 4.5])).map(() => a.text)) };
    });
    for (const { text, box } of got.boxes) assert.ok(box[0] >= got.left - 0.5 && box[2] <= got.width + 0.5 && box[3] <= got.bottom + 4, `${width} px: "${text}" at ${box.map(Math.round)} leaves the plot (left ${got.left})`);
    assert.deepEqual([got.clash, got.onPoint], [[], []], `${width} px`);
    assert.ok(got.boxes.length >= (width === 380 ? 5 : 9), `${width} px: ${got.boxes.length} of 9 labelled`);
  }
});

// 64/84 = 76.2, 72/84 = 85.7, 71/84 = 84.5, 84/84: the scale is the largest value; written "64%" and so on it is 0 to 100
test("grouped bars: a row per series in each category with its name, its fill against the scale and its value as written", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  const fills = card => page.evaluate(async md => { const el = mount(md); await settle(); return [...el.querySelectorAll(".vis-gbar .vis-fill")].map(f => [...f.classList].find(c => /^vis-w-/.test(c))); }, fence({ blocks: [card] }));
  assert.deepEqual(await fills(GROUPS), ["vis-w-76", "vis-w-86", "vis-w-85", "vis-w-100"]);
  assert.deepEqual(await fills({ ...GROUPS, type: "columns", series: GROUPS.series.map(s => ({ ...s, values: s.values.map(v => v + "%") })) }), ["vis-w-64", "vis-w-72", "vis-w-71", "vis-w-84"]);
  const rows = await page.evaluate(() => [...document.querySelectorAll(".vis-grouped")].at(-1).textContent);
  assert.equal(rows, "ABMMLUA64%B72%GSM8KA71%B84%", "the legend, then each category's rows of name and value as written");
  // a loss runs left of a zero mark: -4 and 6 share a track of 10 with 0 at 40%
  const loss = await page.evaluate(async md => { const el = mount(md); await settle(); return [...el.querySelectorAll(".vis-gbar")].map(row => [...row.querySelectorAll(".vis-fill, .vis-zero")].map(f => [...f.classList].filter(c => /^vis-(x|w)-|^vis-zero$/.test(c)).join(" "))); },
    fence({ blocks: [{ type: "columns", labels: ["Q1", "Q2"], series: [{ label: "Profit", values: [-4, 6] }] }] }));
  assert.deepEqual(loss, [["vis-x-0 vis-w-40", "vis-zero vis-x-40"], ["vis-x-40 vis-w-60", "vis-zero vis-x-40"]]);
});

// Columns of three series over five labels need 5 × (3 bars + 16 px) with each bar as wide as its value: too much for a 380 px panel, where
// they stay rows, and room enough at 1240 px, where they stand upright, each bar's height its value's share of the max of 100
test("grouped columns stand upright where every bar has room for its value, and lie in rows where not", async t => {
  const page = await panel(t, { width: 380, height: 900 });
  const columns = { type: "columns", max: 100, labels: ["MMLU", "GSM8K", "HumanEval", "MATH", "GPQA"], series: [{ label: "A", values: [64, 71, 48, 32, 29] }, { label: "B", values: [72, 84, 61, 45, 36] }, { label: "C", values: [81, 92, 74, 58, 47] }] };
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, fence({ blocks: [columns, { ...columns, type: "bars" }] }));
  const state = async () => { await drawn(page); return page.evaluate(() => ({ upright: [...el.querySelectorAll(".vis-grouped")].map(g => g.classList.contains("vis-upright")),
    heights: [...el.querySelectorAll(".vis-upright .vis-gbar")].map(bar => Math.round(bar.querySelector(".vis-fill").getBoundingClientRect().height / (bar.getBoundingClientRect().height - parseFloat(getComputedStyle(bar).paddingTop)) * 100)) })); };
  assert.deepEqual(await state(), { upright: [false, false], heights: [] });
  await page.setViewportSize({ width: 1240, height: 900 });
  const wide = await state();
  assert.deepEqual(wide.upright, [true, false], "bars stay rows");
  assert.deepEqual(wide.heights, [64, 72, 81, 71, 84, 92, 48, 61, 74, 32, 45, 58, 29, 36, 47]);
  await page.setViewportSize({ width: 380, height: 900 });
  assert.deepEqual((await state()).upright, [false, false]);
  // drawn for a page, at 640 px: 5 × (3 × (18 + 5) + 16) = 425 fits
  assert.equal(await page.evaluate(card => visualCardEl(visualRead(JSON.stringify(card)).card, { width: 640 }).querySelector(".vis-grouped").classList.contains("vis-upright"), { blocks: [columns] }), true);
});

test("a card of charts written to break them stays text, inside its limits, and loads nothing", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  const remote = [];
  page.on("request", r => { if (r.url().includes("attacker.invalid")) remote.push(r.url()); });
  const evil = "<img src=x onerror=window.__xss.push(1)>", js = "javascript:window.__xss.push(2)", css = "x\"); background: url(https://attacker.invalid/i";
  const numbers = [1e308, -1e308, "Infinity", "NaN", "1e400", "12abc", "−3.5e2", null, true, { value: 3 }, [4], "", 7];
  const cards = [
    { title: evil, blocks: [{ type: "line", title: evil, x: js, y: css, labels: [evil, js, css, ...Array.from({ length: 60 }, (_, i) => "L".repeat(500) + i)],
      series: Array.from({ length: 12 }, (_, k) => ({ label: evil + k, values: numbers.concat(Array.from({ length: 60 }, (_, i) => i * (k - 6))) })), tone: css }] },
    { blocks: [{ type: "scatter", x: evil, y: js, items: [...numbers.map((v, i) => ({ label: evil + i, x: v, y: numbers[(i + 3) % numbers.length], tone: css })), ...Array.from({ length: 10000 }, (_, i) => [i, i % 7 - 3])] }] },
    { blocks: [{ type: "columns", max: -5, labels: [evil, js, css], series: Array.from({ length: 9 }, (_, k) => ({ label: js + k, values: [evil, 1e308, -1e9 * k, "84–90 %"] })) }] },
  ];
  for (const card of cards) {
    const found = await page.evaluate(async ([md, evil]) => {
      window.__xss = [];
      const started = performance.now(), el = mount(md);
      await settle();
      await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      const card = el.querySelector(".visual"), took = performance.now() - started;
      const attrs = [...card.querySelectorAll("*")].flatMap(n => [...n.attributes].map(a => [n.localName, a.name, a.value]));
      const geometry = attrs.filter(([, name]) => ["viewBox", "cx", "cy", "r", "x", "y", "x1", "x2", "y1", "y2"].includes(name)).filter(([, , value]) => !value.split(" ").every(n => /^-?\d+(\.\d+)?$/.test(n)));
      return { xss: window.__xss, took, note: el.querySelector(".diagram-error")?.textContent ?? "", style: attrs.filter(([, name]) => name === "style" || name.startsWith("on") || name.includes("href")),
        classes: attrs.filter(([, name, value]) => name === "class" && value.split(" ").filter(Boolean).some(c => !/^(visual|vis-[a-z0-9-]+)$/.test(c))), geometry,
        paths: attrs.filter(([, name, value]) => (name === "d" || name === "points") && !/^[ML\d., -]+$/.test(value)), longest: Math.max(...[...card.querySelectorAll("*")].flatMap(n => [...n.childNodes]).filter(n => n.nodeType === 3).map(n => n.data.length)),
        more: [...card.querySelectorAll(".vis-more")].map(p => p.textContent), markup: card.textContent.includes(evil) };
    }, [fence(card), evil]);
    assert.deepEqual([found.xss, found.note, found.style, found.classes, found.geometry, found.paths], [[], "", [], [], [], []]);
    assert.ok(found.markup && found.longest <= 300, "markup shows as text, cut to size");
    assert.ok(found.took < 200, `drawn in ${found.took.toFixed(0)} ms`);
  }
  assert.deepEqual(remote, []);
  // 10,000 points: 40 read, the rest counted; 63 labels: 40 shown and 23 counted; 12 series: 8 drawn; past 128 KB a fence is not read
  const counts = await page.evaluate(() => [...document.querySelectorAll(".visual")].map(card => [card.querySelectorAll("path.vis-line").length, card.querySelectorAll(".vis-pt").length, card.querySelector(".vis-more")?.textContent ?? ""]));
  assert.deepEqual(counts, [[8, 0, "and 23 more"], [0, 27, "and 9,973 more"], [0, 0, ""]], "none of the 13 odd points has both measures; 27 of the 10,000 fit the 40");
  const big = await page.evaluate(async md => { const el = mount(md); await settle(); return el.querySelector(".diagram-error")?.textContent; }, fence({ blocks: [{ type: "line", labels: ["a"], values: [1], text: "x".repeat(130000) }] }));
  assert.equal(big, "The visual could not be drawn: it is too large or nested too deep to be a card.");
});

test("every chart fits the panel at 320, 380 and 1240 px in both themes, its Values open too, with nothing overlapping, and passes axe", async t => {
  for (const width of [320, 380, 1240]) {
    const page = await panel(t, { width, height: 900 });
    await page.evaluate(`window.cardProblems = ${cardProblems}`);
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    for (const theme of ["light", "dark"]) {
      const result = await page.evaluate(async ({ md, theme }) => {
        applyAppearance({ theme });
        const body = document.getElementById("sumBody");
        body.textContent = "";
        renderInto(body, md, { final: true });
        await settle();
        await document.fonts.ready;
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
        const run = await axe.run(body, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] }), problems = cardProblems();
        body.querySelectorAll("details.vis-values").forEach(details => { details.open = true; });
        await new Promise(r => requestAnimationFrame(r));
        return { cards: body.querySelectorAll(".visual").length, plots: body.querySelectorAll(".vis-chart-plot svg").length, problems, opened: cardProblems(), sideways: document.documentElement.scrollWidth > innerWidth,
          violations: run.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target.join(" ")).slice(0, 3) })) };
      }, { md: FIXTURES.map(fence).join("\n\n"), theme });
      assert.deepEqual(result, { cards: 6, plots: 9, problems: [], opened: [], sideways: false, violations: [] }, `${width} px, ${theme}`);
    }
  }
});

test("exports and print draw every series at 640 px with the values open and no control; Markdown writes the values", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  await page.evaluate(async answer => {
    testAnswers.push("A short summary.", answer);
    await summarize("auto");
    document.getElementById("chatInput").value = "Chart it";
    await sendFollowUp();
    await settle();
  }, fence({ title: "Revenue", blocks: [LINE, SCATTER, GROUPS] }));
  await drawn(page);
  // worked with in the panel: Revenue hidden, a point picked
  await page.getByRole("button", { name: "Revenue" }).click();
  await page.locator(".vis-chart-plot").nth(1).focus();
  await page.keyboard.press("ArrowRight");
  assert.equal(await page.locator(".chat-a path.vis-line").count(), 1);
  const menu = async id => {
    if (!(await page.evaluate(() => document.getElementById("workspaceMenu").matches(":popover-open")))) await page.locator("#btnWorkspaceMenu").click();
    await page.locator("#" + id).click();
  };
  const [download] = await Promise.all([page.waitForEvent("download"), menu("btnExport")]);
  const md = await readFile(await download.path(), "utf8");
  for (const line of ["|  | Revenue | Costs |", "| 2021 | 10 | 5 |", "| 2022 | 20 |  |", "|  | x | y |", "| C | 5 | 20 |", "| MMLU | 64 | 72 |"]) assert.ok(md.includes(line), `the Markdown export holds ${JSON.stringify(line)}`);
  const [html] = await Promise.all([page.waitForEvent("download"), menu("btnExportHtml")]);
  const standalone = await page.context().newPage();
  t.after(() => standalone.close());
  const requests = [];
  standalone.on("request", r => requests.push(r.url()));
  await standalone.setContent(await readFile(await html.path(), "utf8"));
  const shown = await standalone.evaluate(() => ({ views: [...document.querySelectorAll(".vis-chart-plot svg")].map(s => s.getAttribute("viewBox").split(" ").slice(0, 3).join(" ")), lines: document.querySelectorAll("path.vis-line").length,
    open: [...document.querySelectorAll("details.vis-values")].map(d => [d.open, d.querySelectorAll("tbody tr").length]), buttons: document.querySelectorAll("button, [tabindex]").length, live: document.querySelectorAll("[aria-live], .vis-on, .vis-chart-at").length,
    stroke: getComputedStyle(document.querySelector(".vis-line")).stroke, width: Math.round(document.querySelector(".vis-chart-plot svg").getBoundingClientRect().width) }));
  assert.deepEqual({ ...shown, width: undefined }, { views: ["0 0 640", "0 0 640"], lines: 2, open: [[true, 4], [true, 3]], buttons: 0, live: 0, stroke: "rgb(40, 91, 70)", width: undefined });
  assert.ok(shown.width > 300, "the drawing fills the page's column");
  assert.deepEqual(requests, []);
  // print: every card drawn again static, both series shown; afterwards the panel's own card, with Revenue still hidden
  const printed = await page.evaluate(() => {
    dispatchEvent(new Event("beforeprint"));
    const during = { lines: document.querySelectorAll(".chat-a path.vis-line").length, buttons: document.querySelectorAll(".chat-a .visual button").length, open: [...document.querySelectorAll(".chat-a details.vis-values")].every(d => d.open) };
    dispatchEvent(new Event("afterprint"));
    return { during, after: document.querySelectorAll(".chat-a path.vis-line").length };
  });
  assert.deepEqual(printed, { during: { lines: 2, buttons: 0, open: true }, after: 1 });
});

// The heaviest chart a card holds, 8 series of 40 values (about 6 KB), streamed in steps of 16 characters on a CPU six times slower than
// this machine's: each partial drawing, static at the card's width, stays within the 60 ms the other blocks keep to
test("a line of 8 series and 40 positions drawn while it streams takes under 60 ms a drawing on a CPU six times slower", async t => {
  const page = await panel(t);
  const text = JSON.stringify(FIXTURES[4], null, 1);
  assert.ok(text.length > 5000 && text.length < 9000, `${text.length} characters`);
  await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 6 });
  const got = await page.evaluate(async text => {
    const times = [], draw = visualPartial, opening = "The levels:\n\n```visual\n";
    window.visualPartial = (el, block) => { const before = el.kwPartial, t0 = performance.now(); draw(el, block); if (el.kwPartial !== before) times.push(performance.now() - t0); };
    const el = mount(opening + text.slice(0, 40), { streaming: true });
    for (let end = 56; end <= text.length; end += 16) { renderInto(el, opening + text.slice(0, end), { streaming: true }); await new Promise(requestAnimationFrame); }
    return { times, paths: el.querySelectorAll(".vis-partial path.vis-line").length };
  }, text);
  assert.ok(got.times.length >= 8, `${got.times.length} drawings`);
  if (process.env.TEST_BUDGETS) assert.ok(Math.max(...got.times) < 60, `longest ${Math.round(Math.max(...got.times))} ms of ${got.times.map(Math.round).join(", ")}`);
  assert.equal(got.paths, 8, "the last drawing holds every series");
});

test("a bracketed time in a chart's drawing stays text, while in its title and its table it plays the video", async t => {
  const page = await panel(t);
  const got = await page.evaluate(card => {
    workspace.sources = [{ id: "v1", ref: "S1", kind: "video", title: "Talk", url: "https://www.youtube.com/watch?v=abc", status: "ready", text: "[0:00] hi", media: { site: "youtube", videoId: "abc", duration: 4000 } }];
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    el.append(visualCardEl(visualRead(JSON.stringify(card)).card, { width: 640 }));
    renderStamps(el);
    return { inSvg: el.querySelectorAll("svg button, svg span").length, svgText: [...el.querySelectorAll("svg text")].filter(t => t.textContent.includes("[0:30]")).length,
      chips: [...el.querySelectorAll("button.timestamp")].map(b => (b.closest(".vis-values") ? "table" : b.closest(".vis-chart-title") ? "title" : "other")) };
  }, { blocks: [{ type: "line", title: "From [0:30] on", labels: ["[0:30]", "[1:00]"], values: [1, 2] }] });
  assert.deepEqual(got, { inSvg: 0, svgText: 1, chips: ["title", "table", "table"] });
});
