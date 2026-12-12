const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

async function panelWithTools(t) {
  const page = await openPanel(t);
  await page.evaluate(installTools);
  return page;
}
// what the panel shows of the text and how long it held the panel at a stretch
const drawn = (page, md) => page.evaluate(async md => {
  const tasks = [], watch = new PerformanceObserver(list => list.getEntries().forEach(e => tasks.push(e.duration)));
  watch.observe({ type: "longtask" });
  const el = mount(md);
  await settle();
  await new Promise(r => setTimeout(r, 100));
  watch.disconnect();
  const math = el.querySelector(".math"), diagram = el.querySelector(".diagram");
  const out = { longest: Math.round(Math.max(0, ...tasks)), state: diagram ? diagram.dataset.state : math.classList.contains("math-error") ? "error" : math.querySelector(".katex") ? "ready" : "none",
    note: el.querySelector(".diagram-error")?.textContent ?? math?.title ?? "" };
  el.remove();
  return out;
}, md);

// A formula's cost is mostly the sanitizing and layout of what KaTeX builds, which follows the size of that and how deep it nests, not the
// length of the TeX: a 60-line aligned derivation of 6,168 characters typesets in 16 ms of KaTeX's time and is drawn; 4,000 characters of
// chemical equations build 1.4 million characters of HTML (half a second), and a continued fraction 60 levels deep nests past what is laid
// out quickly. Those keep their source with the error mark and say why.
test("a long derivation is typeset, and a formula whose layout would hold the panel shows its source and says why", async t => {
  const page = await panelWithTools(t);
  const derivation = "\\begin{aligned} " + Array.from({ length: 60 }, (_, i) => `f_{${i}}(x) &= \\sum_{k=0}^{${i + 3}} \\binom{${i + 3}}{k} \\frac{x^{k} (1-x)^{${i + 3}-k}}{k!} + \\int_0^{x} g_{${i}}(t)\\,dt \\\\`).join(" ") + " \\end{aligned}";
  const chemistry = "\\ce{" + Array.from({ length: 136 }, (_, i) => `H2O + CO2 <=> H2CO3 ->[k_${i}]`).join(" ") + " X}";
  const fraction = "\\cfrac{1}{1+".repeat(60) + "x" + "}".repeat(60);
  assert.ok(derivation.length > 6100 && chemistry.length < 4000, `${derivation.length} and ${chemistry.length} characters`);
  const results = [];
  for (const tex of [derivation, chemistry, fraction]) results.push(await drawn(page, "$$\n" + tex + "\n$$"));
  assert.deepEqual(results.map(r => [r.state, r.note]), [["ready", ""], ["error", "The formula is too large to typeset here."], ["error", "The formula is nested too deeply to typeset here."]]);
  if (process.env.TEST_BUDGETS) for (const r of results) assert.ok(r.longest < 1000, `longest task ${r.longest} ms`);
});

// A diagram's cost follows its kind and its parts: a sequence diagram of 140 messages (12,507 characters) draws in a tenth of a second and
// is drawn, while an ER diagram or a flowchart of as many characters would hold the panel for seconds. The largest of those the limits
// admit draws; one relation or edge more shows its source with the note.
const line = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
test("a 140-message sequence diagram draws, and the largest ER diagram and flowchart drawn hold the panel under a second", async t => {
  const page = await panelWithTools(t);
  const sequence = "sequenceDiagram\n" + line(140, i => `  A->>B: Step ${i + 1} sends the signed request with its headers, the body and the retry token`);
  assert.equal(sequence.length, 12507);
  const fence = source => "```mermaid\n" + source + "\n```";
  assert.deepEqual(await drawn(page, fence(sequence)).then(r => [r.state, r.note]), ["ready", ""]);
  for (const make of [n => "erDiagram\n" + line(n, i => `  E${i % 80} ||--o{ E${(i * 7) % 80} : "relation ${i} of the model"`), n => "flowchart TD\n" + line(n, i => `  N${i}["Node ${i} of the plan"] --> N${i + 1}`)]) {
    // the largest size drawn and the one after it, found by drawing
    let low = 10, high = 400;
    const results = new Map();
    while (high - low > 1) {
      const mid = (low + high) >> 1, result = await drawn(page, fence(make(mid)));
      results.set(mid, result);
      if (result.state === "ready") low = mid; else high = mid;
    }
    const last = results.get(low) ?? await drawn(page, fence(make(low))), next = results.get(high) ?? await drawn(page, fence(make(high)));
    assert.ok(last.state === "ready" && (!process.env.TEST_BUDGETS || last.longest < 1000), `largest drawn (${low}): ${JSON.stringify(last)}`);
    assert.deepEqual([next.state, /^The diagram could not be drawn: it is too large to draw here/.test(next.note)], ["error", true], JSON.stringify(next));
  }
});

// A block of a block diagram costs about what it costs with or without a label, so a label is counted with its block, by its length and
// not by its words: sixty blocks with three-word labels (about 1,700 characters) draw, and three hundred do not.
test("a block diagram of sixty labelled blocks draws, and one too large for the panel shows its source", async t => {
  const page = await panelWithTools(t);
  const blocks = n => "```mermaid\nblock-beta\n  columns 6\n" + line(n, i => `  b${i}["Stage ${i} of intake"]`) + "\n```";
  const sixty = await drawn(page, blocks(60)), many = await drawn(page, blocks(300));
  assert.ok(sixty.state === "ready" && sixty.longest < 1000, JSON.stringify(sixty));
  assert.deepEqual([many.state, /^The diagram could not be drawn: it is too large to draw here/.test(many.note)], ["error", true], JSON.stringify(many));
});
