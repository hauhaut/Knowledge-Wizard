const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

// Oracle: the 0.9.3 render code (panel.js of the 0.9.3 sources, tests/fixtures/legacy), run in the same page, on the same text, in the same frames.
const legacy = readFileSync(resolve(__dirname, "../fixtures/legacy/panel-0.9.3.js"), "utf8");
const legacyRender = legacy.slice(legacy.indexOf("function mdToHtml"), legacy.indexOf("function setPhase"));
assert.match(legacyRender, /function renderInto[\s\S]*function copyText/, "extracted the 0.9.3 renderInto");

// a 40,000 character answer in the shapes models produce: headings, prose with inline markup and citations, lists,
// tables and fenced code
function answer(withMath) {
  let text = "";
  for (let i = 1; text.length < 40000; i++) {
    text += `## Section ${i}: ${["capacity", "latency", "retention", "cost"][i % 4]}\n\n`
      + `Paragraph ${i} explains the **key finding** with *emphasis*, \`inline code\` and a [reference](https://example.test/${i}) [S1]. It continues with enough words to wrap across several lines in a narrow panel, then adds a sentence about 42% growth and 1,250 units.\n\n`
      + `- point ${i}.1 with **bold**\n- point ${i}.2 with a [link](https://example.test/p${i})\n- point ${i}.3 plain\n\n`;
    if (i % 3 === 0) text += `| Item | Value | Change |\n|---|---:|---:|\n| A${i} | ${i * 10} | +${i}% |\n| B${i} | ${i * 7} | -${i}% |\n\n`;
    if (i % 4 === 0) text += "```js\nfunction f" + i + "(a, b) {\n  const total = a + b;\n  return total * " + i + ";\n}\n```\n\n";
    if (withMath && i % 2 === 0) text += `The energy is $E = mc^2$ and the series $\\sum_{k=1}^{${i}} k$ grows.\n\n$$\\int_0^{${i}} x^2\\,dx = \\frac{${i}^3}{3}$$\n\n`;
  }
  return text.slice(0, 40000);
}

const stats = frames => {
  const sorted = [...frames].sort((a, b) => a - b);
  return { mean: frames.reduce((a, b) => a + b, 0) / frames.length, p95: sorted[Math.floor(sorted.length * 0.95)], max: sorted.at(-1) };
};

async function measure(page, which, text) {
  return page.evaluate(({ which, text }) => {
    const render = which === "legacy" ? window.legacyRenderInto : renderInto;
    const el = document.createElement("div");
    el.className = "markdown";
    document.getElementById("sumBody").replaceChildren(el);
    const size = Math.ceil(text.length / 400), frames = [];
    for (let at = size; at <= text.length + size - 1; at += size) {
      const started = performance.now();
      render(el, text.slice(0, at));
      void document.getElementById("out").scrollHeight;
      frames.push(performance.now() - started);
    }
    return frames;
  }, { which, text });
}

test("a 40,000 character answer streamed in 400 chunks renders within 20% of 0.9.3 per frame", async t => {
  const page = await openPanel(t, { width: 380 });
  await page.evaluate(installTools);
  await page.evaluate(code => { window.legacyRenderInto = new Function(code + "; return renderInto;")(); }, legacyRender);
  const text = answer(false);
  assert.equal(text.length, 40000);
  // warm both paths, then alternate so drift hits both equally
  await measure(page, "legacy", text); await measure(page, "current", text);
  const runs = { legacy: [], current: [] };
  for (let round = 0; round < 3; round++) for (const which of ["legacy", "current"]) {
    const frames = await measure(page, which, text);
    assert.equal(frames.length, 400);
    runs[which].push(stats(frames));
  }
  const median = (which, key) => runs[which].map(r => r[key]).sort((a, b) => a - b)[1];
  const report = ["mean", "p95", "max"].map(key => `${key} ${median("legacy", key).toFixed(2)}ms -> ${median("current", key).toFixed(2)}ms`).join(" | ");
  t.diagnostic("per frame, 0.9.3 -> current: " + report);
  for (const key of ["mean", "p95"]) assert.ok(median("current", key) <= median("legacy", key) * 1.2, `${key}: ${report}`);
});

test("the final render of a long streamed answer does no rebuild", async t => {
  const page = await openPanel(t, { width: 380 });
  await page.evaluate(installTools);
  const text = answer(false);
  const rebuilt = await page.evaluate(text => {
    const el = document.createElement("div");
    document.getElementById("sumBody").replaceChildren(el);
    renderInto(el, text);
    const blocks = () => [...el.children].filter(node => !node.classList.contains("kw-chrome")), before = blocks();
    renderInto(el, text, { final: true });
    return blocks().filter((node, i) => node !== before[i]).length;
  }, text);
  assert.equal(rebuilt, 0);
});
