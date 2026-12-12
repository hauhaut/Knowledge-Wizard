// Cards drawn while they stream (visuals.js): the blocks that read so far, static, over a slim line, read and drawn at most every 250 ms,
// and what each frame of a streamed answer shows next to what one render of the same text shows. Expected blocks and counts are worked out
// beside each case from the card's text and the way jsonRepair closes a prefix.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

const fence = card => "```visual\n" + JSON.stringify(card) + "\n```";

async function panel(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  await page.evaluate(() => { document.getElementById("emptyState").hidden = true; });
  return page;
}

// A card of three blocks, written as a model streams it: a stream adds a few characters a frame, and render.js makes the fence's block anew
// whenever its text grows. jsonRepair closes a prefix after its last whole entry, so a prefix that stops inside an item's key has that
// item as {} (nothing, left out), and one that stops after a block's type has that block without items (nothing to show yet, skipped).
const BUDGET = { title: "Where the 2026 budget goes", blocks: [
  { type: "stats", items: [{ label: "Total", value: "48 M€" }, { label: "Change", value: "+6%" }] },
  { type: "bars", items: [{ label: "Schools", value: 19.2 }, { label: "Roads", value: 9.6 }, { label: "Care", value: 8.1 }, { label: "Parks", value: 3.4 }] },
  { type: "steps", items: [{ title: "Council vote", text: "In March" }, { title: "Tenders" }] }] };
const BUDGET_TEXT = JSON.stringify(BUDGET, null, 1);
const OPENING = "The budget, as the council gave it:\n\n```visual\n";
const DROP = "button:not(.sort), .kw-chrome, .code-head, .table-tools";

test("while a card streams, the blocks read so far are drawn static above a slim line, and the closed fence draws what a one-shot render does", async t => {
  const page = await panel(t);
  const shown = await page.evaluate(async ({ prefixes, whole, drop }) => {
    const el = mount(prefixes[0], { streaming: true }), states = [];
    const state = () => {
      const partial = el.querySelector(".vis-partial");
      return { blocks: partial ? [...partial.children].filter(c => !c.matches(".vis-head")).map(c => c.className) : [], title: partial?.querySelector(".vis-title")?.textContent ?? "",
        bars: partial?.querySelectorAll(".vis-bar").length ?? 0, skeleton: el.querySelector(".vis-skeleton")?.textContent ?? null, busy: el.querySelector(".visual-pending")?.getAttribute("aria-busy") ?? null,
        controls: partial?.querySelectorAll("button, select, input, a[href], [tabindex]").length ?? 0, code: !!el.querySelector(".visual-pending pre")?.checkVisibility() };
    };
    states.push(state());
    for (const prefix of prefixes.slice(1)) { await new Promise(r => setTimeout(r, 260)); renderInto(el, prefix, { streaming: true }); states.push(state()); }
    renderInto(el, whole, { streaming: true });
    const closed = norm(el, drop), oneShot = norm(mount(whole, { final: false }), drop);
    return { states, same: closed === oneShot, cards: el.querySelectorAll(".visual").length, partials: el.querySelectorAll(".vis-partial").length, pending: el.querySelectorAll(".visual-pending").length };
  }, { prefixes: [OPENING + BUDGET_TEXT.slice(0, BUDGET_TEXT.indexOf('"blocks"')), OPENING + BUDGET_TEXT.slice(0, BUDGET_TEXT.indexOf('"Care"')),
    OPENING + BUDGET_TEXT.slice(0, BUDGET_TEXT.indexOf('"items"', BUDGET_TEXT.indexOf('"steps"')))], whole: OPENING + BUDGET_TEXT + "\n```\n\nSchools take the most.", drop: DROP });
  const head = { blocks: [], title: "Where the 2026 budget goes", bars: 0, skeleton: "Building visual…", busy: "true", controls: 0, code: false };
  assert.deepEqual(shown.states, [head, { ...head, blocks: ["vis-stats vis-c2", "vis-bars"], bars: 2, skeleton: "Building visual · 2 parts…" },
    { ...head, blocks: ["vis-stats vis-c2", "vis-bars"], bars: 4, skeleton: "Building visual · 3 parts…" }], "the head once its title is whole; then two blocks, the second with its two whole items; a third block without items is not drawn yet");
  assert.deepEqual(shown, { ...shown, same: true, cards: 1, partials: 0, pending: 0 });
});

test("a streaming card is read and drawn at most once in 250 ms: 20 frames in 200 ms draw it once", async t => {
  if (!process.env.TEST_BUDGETS) return t.skip("timing budget: set TEST_BUDGETS=1");
  const page = await panel(t);
  const counted = await page.evaluate(async texts => {
    const el = mount(texts[0], { streaming: true }), drawn = new Set([el.querySelector(".vis-partial")]), started = performance.now();
    const watch = new MutationObserver(records => { for (const r of records) for (const n of r.addedNodes) if (n.classList?.contains("vis-partial")) drawn.add(n); });
    watch.observe(el, { childList: true, subtree: true });
    for (const text of texts.slice(1)) { await new Promise(r => setTimeout(r, 8)); renderInto(el, text, { streaming: true }); }
    const elapsed = performance.now() - started;
    for (const r of watch.takeRecords()) for (const n of r.addedNodes) if (n.classList?.contains("vis-partial")) drawn.add(n);
    watch.disconnect();
    return { drawings: [...drawn].filter(Boolean).length, inTime: elapsed < 250, frames: texts.length, shown: !!el.querySelector(".visual-pending > .vis-partial") };
  }, Array.from({ length: 20 }, (_, i) => OPENING + BUDGET_TEXT.slice(0, BUDGET_TEXT.indexOf('"Care"') + i * 3)));
  assert.deepEqual(counted, { drawings: 1, inTime: true, frames: 20, shown: true }, "the first frame's drawing, moved into each frame's block");
});

// A long card (about 6 KB, the size of a long answer's) streamed in steps of 24 characters on a CPU six times slower than this machine's:
// no partial read and draw, the work of one frame, may take 60 ms
test("a partial draw of a 6 KB card stays under 60 ms on a CPU six times slower", async t => {
  if (!process.env.TEST_BUDGETS) return t.skip("timing budget: set TEST_BUDGETS=1");
  const page = await panel(t);
  const items = n => Array.from({ length: n }, (_, i) => ({ label: "Item number " + (i + 1), value: (i + 1) * 7.5 + "%", text: "a short note about item " + (i + 1) }));
  const card = { title: "Where the 2026 budget goes", subtitle: "48 million euros, 6 percent more than 2025", blocks: [
    { type: "stats", items: items(4) }, { type: "stacked", items: items(6) }, { type: "bars", items: items(10) }, { type: "change", items: items(6).map(i => ({ ...i, from: "3%" })) },
    { type: "timeline", items: items(8).map((i, n) => ({ date: String(2019 + n), title: i.label, text: i.text })) }, { type: "proscons", pros: ["Schools get two new buildings", "Reserve kept"], cons: ["Roads fall behind"] },
    { type: "matrix", columns: ["2024", "2025", "2026"], rows: items(8).map(i => ({ label: i.label, cells: [1, 2, 3] })) }, { type: "steps", items: items(6) }, { type: "caption", text: "Source: council budget [S1]" }] };
  const text = JSON.stringify(card, null, 1);
  assert.ok(text.length > 5500 && text.length < 6500, `${text.length} characters`);
  await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: 6 });
  // The clock here is the wall's, and other test files and programs run on this machine at the same time: what they take from a draw
  // only ever adds to its time. So the card is streamed three times, and the limit is for the stream they disturbed least.
  const streams = [];
  for (let n = 0; n < 3; n++) streams.push(await page.evaluate(async ({ text, opening }) => {
    const times = [], draw = window.kwDraw ??= visualPartial;
    window.visualPartial = (el, block) => { const before = el.kwPartial, t0 = performance.now(); draw(el, block); if (el.kwPartial !== before) times.push(performance.now() - t0); };
    const el = mount(opening + text.slice(0, 40), { streaming: true });
    for (let end = 64; end <= text.length; end += 24) { renderInto(el, opening + text.slice(0, end), { streaming: true }); await new Promise(requestAnimationFrame); }
    return times;
  }, { text, opening: OPENING }));
  for (const times of streams) assert.ok(times.length >= 10, `${times.length} draws`);
  const longest = streams.map(times => Math.round(Math.max(...times)));
  assert.ok(Math.min(...longest) < 60, `the longest draw of each stream: ${longest.join(", ")} ms`);
});

test("a closed fence whose last block does not read shows its JSON under the note, with nothing of the partial card left", async t => {
  const page = await panel(t);
  const text = JSON.stringify({ title: "Budget", blocks: [{ type: "stats", items: [{ label: "Total", value: "48" }] }, { type: "chart", data: [1, 2] }] }, null, 1);
  const got = await page.evaluate(async ({ open, whole }) => {
    const el = mount(open, { streaming: true }), before = el.querySelectorAll(".vis-partial").length;
    renderInto(el, whole, { streaming: true });
    renderInto(el, whole, { final: true });
    await settle();
    return { before, cards: el.querySelectorAll(".vis-partial, .visual").length, note: el.querySelector(".diagram-error")?.textContent, code: el.querySelector(".code-block pre").checkVisibility(), busy: el.querySelectorAll("[aria-busy]").length };
  }, { open: OPENING + text.slice(0, text.indexOf('"chart"')), whole: OPENING + text + "\n```" });
  assert.deepEqual(got, { before: 1, cards: 0, note: "The visual could not be drawn: block 2 has the unknown type “chart”.", code: true, busy: 0 });
});

// Prose, a card with a sortable matrix and steps, a list and a second card, streamed a frame at a time: each frame's answer is what a
// render of the same text in one go draws, the card still streaming aside (it may be the drawing of a frame up to 250 ms earlier)
test("every frame of a streamed answer with cards draws what one render of the same text draws", async t => {
  const page = await panel(t);
  const first = { title: "Three databases", blocks: [{ type: "matrix", columns: ["Throughput", "p99"], rows: [["Northwind", "41,200", "19 ms"], ["Larch", "35,900", "12 ms"], ["Quarry", "18,400", "64 ms"], ["Juniper", "22,750", "31 ms"]] },
    { type: "steps", items: ["Load", "Measure", "Compare"] }, { type: "caption", text: "Measured once [S1]." }] };
  const md = ["## Results", "Three runs, one workload.", fence(first), "Larch had the lowest tail latency.", "- one\n- two", fence(BUDGET), "That is all."].join("\n\n");
  const mismatches = await page.evaluate(async ({ md, drop }) => {
    workspace.sources = [{ ref: "S1", id: "s1", title: "Benchmark notes", text: "Measured once." }];
    const el = mount("", { streaming: true }), found = [];
    for (let end = 1; end <= md.length + 36; end += 37) {
      const text = md.slice(0, end), once = mount(text, { final: false });
      renderInto(el, text, { streaming: true });
      const [streamed, whole] = [norm(el, drop), norm(once, drop)];
      once.remove();
      if (streamed !== whole) found.push({ end, streamed: streamed.slice(-300), whole: whole.slice(-300) });
      await new Promise(r => setTimeout(r, 5));
    }
    renderInto(el, md, { final: true });
    const once = mount(md, { final: true });
    await settle();
    if (norm(el) !== norm(once)) found.push({ end: "final", streamed: norm(el).slice(-300), whole: norm(once).slice(-300) });
    return found;
  }, { md, drop: DROP + ", .vis-partial" });
  assert.deepEqual(mismatches, []);
});

// What a citation, a matrix that sorts and steps would make of a card in the panel, in a card still streaming: at the top of the answer and
// inside a list item, whose whole list the citation pass reads again on every frame. Listeners are what the browser reports for every node
// of the drawing (DevTools protocol).
test("a card still streaming holds no control and no listener, at the top of an answer or inside a list", async t => {
  const page = await panel(t);
  const card = JSON.stringify({ title: "Release [S1]", blocks: [{ type: "matrix", columns: ["Score"], rows: [["A", 3], ["B", 10], ["C", 7], ["D", 1]] }, { type: "steps", items: ["Plan [S1]", "Build"] },
    { type: "text", text: "Shipped in March [S1]." }, { type: "caption", text: "and more" }] }, null, 1), open = card.slice(0, card.lastIndexOf('"caption"'));
  const cdp = await page.context().newCDPSession(page);
  const listeners = async expression => {
    const { result } = await cdp.send("Runtime.evaluate", { expression });
    return (await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId, depth: -1, pierce: true })).listeners.length;
  };
  await page.evaluate(() => { workspace.sources = [{ ref: "S1", id: "s1", title: "Release notes", text: "Shipped in March." }]; });
  for (const [where, md] of [["top", "```visual\n" + open], ["list", "1. The release:\n\n   ```visual\n   " + open.replace(/\n/g, "\n   ")]]) {
    const got = await page.evaluate(md => {
      window.el = mount(md, { streaming: true });
      const partial = el.querySelector(".vis-partial");
      return { drawn: [!!partial?.querySelector(".vis-matrix"), !!partial?.querySelector(".vis-steps"), partial?.textContent.includes("Shipped in March [S1].")],
        controls: [...(partial?.querySelectorAll("button, select, input, textarea, a[href], [tabindex]") ?? [])].map(n => n.outerHTML.slice(0, 60)) };
    }, md);
    assert.deepEqual(got, { drawn: [true, true, true], controls: [] }, where);
    assert.equal(await listeners("el.querySelector('.vis-partial')"), 0, where);
  }
  // the same card closed has its controls and their listeners, so the checks above can find them
  await page.evaluate(md => { window.el = mount(md); }, "```visual\n" + card + "\n```");
  assert.deepEqual(await page.evaluate(() => [el.querySelectorAll(".visual select").length, el.querySelectorAll(".visual button.vis-step-num").length, el.querySelectorAll(".visual button.citation").length]), [1, 2, 3]);
  assert.ok(await listeners("el.querySelector('.visual')") >= 6, "a select, two steps and three citations listen");
});
