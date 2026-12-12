const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

async function panelWithTools(t) {
  const page = await openPanel(t);
  await page.evaluate(installTools);
  // MathML shape as nested tag[text] strings, with the semantics wrapper and TeX annotation left out
  await page.evaluate(() => {
    window.shape = node => node.children.length ? `${node.localName}(${[...node.children].map(shape).join(",")})` : `${node.localName}[${node.textContent}]`;
  });
  return page;
}

// Expected trees come from the MathML 3 element definitions: msup is base then superscript, msub base then subscript,
// mfrac numerator then denominator, msqrt its radicand, and identifiers (mi), numbers (mn) and operators (mo) are leaves.
test("formulas render as KaTeX with MathML for assistive technology", async t => {
  const page = await panelWithTools(t);
  for (const [tex, expected] of [
    ["x^2", "msup(mi[x],mn[2])"],
    ["a_1", "msub(mi[a],mn[1])"],
    ["\\frac{a}{b}", "mfrac(mi[a],mi[b])"],
    ["\\sqrt{x}", "msqrt(mi[x])"],
    ["\\alpha+\\beta", "mi[α],mo[+],mi[β]"],
  ]) await t.test(tex, async () => {
    const result = await page.evaluate(async tex => {
      const el = mount("so $" + tex + "$ holds");
      await settle();
      const node = el.querySelector(".math");
      return { tex: node.dataset.tex, display: node.classList.contains("math-display"), visual: !!node.querySelector(".katex-html[aria-hidden='true']"), mathml: shape(node.querySelector(".katex-mathml mrow")), annotation: node.querySelectorAll("annotation").length };
    }, tex);
    assert.equal(result.tex, tex);
    assert.equal(result.display, false);
    assert.equal(result.visual, true, "visual layer is hidden from assistive technology");
    assert.equal(result.annotation, 0, "no TeX source text is left inside the MathML");
    assert.equal(result.mathml, `mrow(${expected})`);
  });
});

test("all four delimiters render, display forms as blocks", async t => {
  const page = await panelWithTools(t);
  const found = await page.evaluate(async () => {
    const el = mount("A $a$, B \\(b\\), C $$c$$, D \\[d\\]\n\n$$\n\\sum_i i\n$$\n\n\\[\ne^{i\\pi}\n\\]");
    await settle();
    return [...el.querySelectorAll(".math")].map(n => [n.dataset.tex, n.classList.contains("math-display"), !!n.querySelector(n.classList.contains("math-display") ? ".katex-display" : ".katex")]);
  });
  assert.deepEqual(found, [["a", false, true], ["b", false, true], ["c", true, true], ["d", true, true], ["\n\\sum_i i\n", true, true], ["\ne^{i\\pi}\n", true, true]]);
});

test("pandoc dollar rules keep prices as text and the library stays unloaded until needed", async t => {
  const page = await panelWithTools(t);
  const state = await page.evaluate(async () => {
    const el = mount("It costs $5 and $10, or $20,000 and $30,000 in total.");
    await settle();
    return { math: el.querySelectorAll(".math").length, text: el.querySelector("p").textContent, loaded: typeof katex !== "undefined", scripts: [...document.scripts].map(s => s.src).filter(s => s.includes("katex")) };
  });
  assert.deepEqual(state, { math: 0, text: "It costs $5 and $10, or $20,000 and $30,000 in total.", loaded: false, scripts: [] });
  const after = await page.evaluate(async () => { mount("Now $x$."); await settle(); return typeof katex !== "undefined"; });
  assert.equal(after, true);
});

test("chemistry with mhchem", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount("Water $\\ce{H2O}$ and $\\ce{CO2 + C -> 2 CO}$.");
    await settle();
    const [water, reaction] = el.querySelectorAll(".math .katex-mathml");
    // mhchem pads subscripts with a phantom X, which MathML defines as invisible
    const visible = node => { const copy = node.cloneNode(true); copy.querySelectorAll("mphantom").forEach(p => p.remove()); return copy.textContent; };
    return { water: visible(water), sub: !!water.querySelector("msub"), arrow: visible(reaction).includes("→"), error: el.querySelectorAll(".math-error").length };
  });
  assert.deepEqual(result, { water: "H2O", sub: true, arrow: true, error: 0 });
});

test("invalid TeX falls back to its source with the parser message", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount("Try $\\notacommand{x}$ and $$\\frac{a}{$$ here.");
    await settle();
    return [...el.querySelectorAll(".math")].map(n => [n.classList.contains("math-error"), n.textContent, /^KaTeX parse error: /.test(n.title)]);
  });
  assert.deepEqual(result, [[true, "$\\notacommand{x}$", true], [true, "$$\\frac{a}{$$", true]]);
});

test("a formula that is still streaming is plain text until its delimiter arrives", async t => {
  const page = await panelWithTools(t);
  const states = await page.evaluate(async () => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    const out = [];
    for (const text of ["The value is $x^2", "The value is $x^2$", "The value is $x^2$ and\n\n$$\nE = mc", "The value is $x^2$ and\n\n$$\nE = mc^2\n$$"]) {
      renderInto(el, text);
      await settle();
      out.push([el.querySelectorAll(".math").length, el.querySelectorAll(".math-error").length, el.textContent.includes("$$")]);
    }
    return out;
  });
  assert.deepEqual(states, [[0, 0, false], [1, 0, false], [1, 0, true], [2, 0, false]]);
});

test("code spans and fences keep their dollar signs", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount("Write `$x$` for math.\n\n```tex\n$$y$$ and \\(z\\)\n```");
    await settle();
    return [el.querySelectorAll(".math").length, el.querySelector("code").textContent, el.querySelector("pre code").textContent.trim()];
  });
  assert.deepEqual(result, [0, "$x$", "$$y$$ and \\(z\\)"]);
});

test("formulas work inside headings, lists, tables and links", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount("## Energy $E$\n\n- item $a$\n\n| h |\n|---|\n| $b$ |\n\n[link $c$](https://example.test)");
    await settle();
    return ["h2", "li", "td", "a"].map(sel => el.querySelector(sel + " .math")?.dataset.tex);
  });
  assert.deepEqual(result, ["E", "a", "b", "c"]);
});

test("copying a selection that holds a formula yields its TeX", async t => {
  const page = await panelWithTools(t);
  const copied = await page.evaluate(async () => {
    const el = mount("Energy is $E = mc^2$ and $$\\frac{a}{b}$$ done.");
    await settle();
    const range = document.createRange();
    range.selectNodeContents(el.querySelector("p"));
    getSelection().removeAllRanges(); getSelection().addRange(range);
    const data = new DataTransfer();
    const event = new ClipboardEvent("copy", { clipboardData: data, cancelable: true, bubbles: true });
    document.dispatchEvent(event);
    return [event.defaultPrevented, data.getData("text/plain").trim(), data.getData("text/html").includes("$E = mc^2$")];
  });
  assert.deepEqual(copied, [true, "Energy is $E = mc^2$ and $$\\frac{a}{b}$$ done.", true]);
});

// KaTeX builds a formula on the panel's own thread: one of 3,000 fractions held it for a second. Such a formula keeps its source
// with the error mark and message an invalid one gets; a large honest one, a 20 by 20 matrix, is still typeset.
test("a formula too long to typeset quickly keeps its source with the error mark", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    await loadKatex();
    const tasks = [], watch = new PerformanceObserver(list => list.getEntries().forEach(e => tasks.push(e.duration)));
    watch.observe({ type: "longtask" });
    const fractions = Array.from({ length: 3000 }, (_, i) => `\\frac{x_{${i}}^{2}}{y}`).join(" + "), matrix = "\\begin{pmatrix}" + Array.from({ length: 20 }, () => Array.from({ length: 20 }, (_, i) => "a_{" + i + "}").join(" & ")).join(" \\\\ ") + "\\end{pmatrix}";
    const el = mount(`$$\n${fractions}\n$$\n\n$$\n${matrix}\n$$`);
    await settle();
    await new Promise(r => setTimeout(r, 100));
    watch.disconnect();
    const [long, honest] = el.querySelectorAll(".math");
    return { longest: Math.round(Math.max(0, ...tasks)), long: [long.classList.contains("math-error"), long.textContent === `$$\n${fractions}\n$$`, long.title !== ""], honest: [honest.classList.contains("math-error"), !!honest.querySelector(".katex-display")], matrixChars: matrix.length };
  });
  assert.deepEqual({ ...result, longest: result.longest < 1000 }, { longest: true, long: [true, true, true], honest: [false, true], matrixChars: result.matrixChars }, `longest task ${result.longest} ms`);
});

// An answer is drawn again on every frame while it streams, its last block from scratch: a paragraph of 400 formulas took 400 ms a
// frame when each frame typeset every formula in it again. The formulas of the block still growing wait as their source; those of a
// block that is done are typeset once, and the final render typesets the rest.
test("while an answer streams, each formula is typeset once: when its block is done, or when the answer is", async t => {
  const page = await panelWithTools(t);
  const counts = await page.evaluate(async () => {
    await loadKatex();
    let typeset = 0;
    const real = katex.renderToString;
    katex.renderToString = (...args) => { typeset++; return real(...args); };
    const el = document.createElement("div"), paragraph = Array.from({ length: 100 }, (_, i) => `$a_{${i}}+\\frac{1}{2}$`).join(" "), seen = [];
    document.getElementById("sumBody").append(el);
    for (let at = 200; at < paragraph.length; at += 200) renderInto(el, paragraph.slice(0, at), { streaming: true });
    seen.push(typeset);
    renderInto(el, paragraph + "\n\nThe next paragraph starts", { streaming: true });
    seen.push(typeset);
    const second = "\n\nThe next paragraph starts with $b$ and $c$.";
    renderInto(el, paragraph + second, { streaming: true });
    seen.push(typeset);
    renderInto(el, paragraph + second, { final: true });
    seen.push(typeset, el.querySelectorAll(".math-pending").length, el.querySelectorAll(".math .katex").length);
    katex.renderToString = real;
    return seen;
  });
  assert.deepEqual(counts, [0, 100, 100, 102, 0, 102]);
});

// A stream that stops without its final render (Stop, a failed request) leaves its last frame on screen: its formulas are typeset too
test("the formulas of a stream that stops are typeset after a pause", async t => {
  const page = await panelWithTools(t);
  const states = await page.evaluate(async () => {
    await loadKatex();
    const el = document.createElement("div"), states = [];
    document.getElementById("sumBody").append(el);
    renderInto(el, "Done: $a$.\n\nStill writing $x^2$ and $y", { streaming: true });
    renderInto(el, "Done: $a$.\n\nStill writing $x^2$ and $y$", { streaming: true });
    states.push([el.querySelectorAll(".math .katex").length, el.querySelectorAll(".math-pending").length]);
    await new Promise(r => setTimeout(r, 1500));
    states.push([el.querySelectorAll(".math .katex").length, el.querySelectorAll(".math-pending").length]);
    return states;
  });
  assert.deepEqual(states, [[1, 2], [3, 0]]);
});

test("an expression that expands without end or draws a huge box is cut off", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount("$\\def\\a{\\a\\a}\\a$ and $\\rule{99999em}{99999em}$");
    await settle();
    const [bomb, rule] = el.querySelectorAll(".math");
    return [bomb.classList.contains("math-error"), Math.round(rule.getBoundingClientRect().width) < 2000 && Math.round(rule.getBoundingClientRect().height) < 2000];
  });
  assert.deepEqual(result, [true, true]);
});
