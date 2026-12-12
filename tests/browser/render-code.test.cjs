const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

async function panelWithTools(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  return page;
}
const fence = (lang, code) => "```" + lang + "\n" + code + "\n```";

// Token classes follow the highlight.js language grammars: keywords, numbers, strings, attribute names and the
// addition, deletion and meta lines of the diff grammar.
test("fenced code gets a language label and highlighting, and keeps its text exactly", async t => {
  const page = await panelWithTools(t);
  for (const [lang, code, tokens] of [
    ["js", "const answer = 42;", { keyword: "const", number: "42" }],
    ["javascript", "const answer = 42;", { keyword: "const", number: "42" }],
    ["python", "def f(x):\n  return 1", { keyword: "def", number: "1" }],
    ["py", "def f(x):\n  return 1", { keyword: "def", number: "1" }],
    ["json", '{"a": 1}', { attr: '"a"', number: "1" }],
    ["yaml", "name: demo\nreplicas: 3", { attr: "name:", number: "3" }],
    ["bash", 'echo "hi"', { built_in: "echo", string: '"hi"' }],
    ["sql", "SELECT 1;", { keyword: "SELECT", number: "1" }],
    ["rust", "fn main() {}", { keyword: "fn" }],
  ]) await t.test(lang + " " + code.split("\n")[0], async () => {
    const result = await page.evaluate(async ([lang, code]) => {
      const el = mount("```" + lang + "\n" + code + "\n```");
      await settle();
      const block = el.querySelector(".code-block");
      const spans = {};
      for (const span of block.querySelectorAll("code span")) for (const cls of span.classList) if (cls.startsWith("hljs-") && !(cls.slice(5) in spans)) spans[cls.slice(5)] = span.textContent;
      return { label: block.querySelector(".code-lang").textContent, text: block.querySelector("code").textContent, spans };
    }, [lang, code]);
    assert.equal(result.label, lang);
    assert.equal(result.text, code + "\n");
    for (const [kind, text] of Object.entries(tokens)) assert.equal(result.spans[kind], text, kind);
  });
});

test("diff fences mark added, removed and hunk lines with distinct backgrounds", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount("```diff\n@@ -1,2 +1,2 @@\n context\n-old line\n+new line\n```");
    await settle();
    const text = cls => el.querySelector(".hljs-" + cls)?.textContent;
    const bg = cls => getComputedStyle(el.querySelector(".hljs-" + cls)).backgroundColor;
    return { meta: text("meta"), deletion: text("deletion"), addition: text("addition"), distinct: new Set([bg("addition"), bg("deletion")]).size, painted: bg("addition") !== "rgba(0, 0, 0, 0)" && bg("deletion") !== "rgba(0, 0, 0, 0)" };
  });
  assert.deepEqual(result, { meta: "@@ -1,2 +1,2 @@", deletion: "-old line", addition: "+new line", distinct: 2, painted: true });
});

test("unlabelled and unknown languages stay plain", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount("```\nplain text\n```\n\n```zzz-lang\nplain text\n```");
    await settle();
    return [...el.querySelectorAll(".code-block")].map(b => [b.querySelector(".code-lang").textContent, b.querySelectorAll("code span").length]);
  });
  assert.deepEqual(result, [["text", 0], ["zzz-lang", 0]]);
});

// A label every object answers to by inheritance is no grammar: it asked for a file named after a native function's source text
test("a fence labelled with a name every object has stays plain and asks for no grammar file", async t => {
  const page = await panelWithTools(t);
  const requested = [];
  page.on("request", r => { if (/languages\//.test(r.url())) requested.push(new URL(r.url()).pathname); });
  const result = await page.evaluate(async labels => {
    const el = mount(labels.map(label => "```" + label + "\nprint 1\n```").join("\n\n"));
    await settle();
    return [...el.querySelectorAll(".code-block")].map(b => [b.querySelector(".code-lang").textContent, b.querySelectorAll("code span").length]);
  }, ["constructor", "__proto__", "toString", "hasOwnProperty", "valueOf"]);
  await page.waitForTimeout(200);
  assert.deepEqual(result, [["constructor", 0], ["__proto__", 0], ["tostring", 0], ["hasownproperty", 0], ["valueof", 0]]);
  assert.deepEqual(requested, []);
});

test("highlight.js and extra grammars load only when a block asks for them", async t => {
  const page = await panelWithTools(t);
  const requested = [];
  page.on("request", r => { if (/highlight|languages\//.test(r.url())) requested.push(new URL(r.url()).pathname); });
  await page.evaluate(async () => { mount("Just prose and `inline code`.\n\n```\nunlabelled\n```"); await settle(); });
  assert.deepEqual(requested, []);
  await page.evaluate(async () => { mount("```js\nlet a = 1\n```"); await settle(); });
  assert.deepEqual(requested, ["/vendor/highlight.min.js"]);
  const spans = await page.evaluate(async () => {
    const el = mount("```dockerfile\nFROM node:20\n```\n\n```powershell\nGet-Process | Where-Object { $_.CPU -gt 10 }\n```\n\n```latex\n\\section{Intro}\n```\n\n```nginx\nserver { listen 80; }\n```");
    await settle();
    return [...el.querySelectorAll(".code-block")].map(b => b.querySelectorAll("code span").length > 0);
  });
  assert.deepEqual(spans, [true, true, true, true]);
  assert.deepEqual(requested.sort(), ["/vendor/highlight.min.js", "/vendor/languages/dockerfile.min.js", "/vendor/languages/latex.min.js", "/vendor/languages/nginx.min.js", "/vendor/languages/powershell.min.js"]);
});

test("wrap toggles long lines without losing the copy action", async t => {
  const page = await panelWithTools(t);
  const long = fence("js", "const value = " + "'x'.repeat(200) + ".repeat(8) + "1;");
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, long);
  const state = async () => page.evaluate(() => [el.querySelector(".code-wrap").getAttribute("aria-pressed"), getComputedStyle(el.querySelector("pre code")).whiteSpace, el.querySelector("pre").scrollWidth > el.querySelector("pre").clientWidth]);
  assert.deepEqual(await state(), ["false", "pre", true]);
  await page.locator(".code-wrap").click();
  assert.deepEqual(await state(), ["true", "pre-wrap", false]);
  await page.locator(".code-wrap").click();
  assert.deepEqual(await state(), ["false", "pre", true]);
  await page.locator(".copy-code").click();
  assert.equal((await page.evaluate(() => testCopied)).startsWith("const value = 'x'.repeat(200)"), true);
});

test("csv and tsv fences render as sortable tables with a way back to the source", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const el = mount('```csv\nname,qty\n"Smith, J",3\n"say ""hi""",12\n\nLee,\n```\n\n```tsv\na\tb\n1\t2\n```');
    await settle();
    window.el = el;
    const [csv, tsv] = el.querySelectorAll(".code-block");
    const rows = block => [...block.querySelectorAll("tr")].map(r => [...r.cells].map(c => c.textContent));
    return { csv: rows(csv), tsv: rows(tsv), sort: csv.querySelectorAll("th button.sort").length, sourceHidden: csv.querySelector("pre").hidden, label: csv.querySelector(".code-lang").textContent };
  });
  assert.deepEqual(result.csv, [["name", "qty"], ["Smith, J", "3"], ['say "hi"', "12"], ["Lee", ""]]);
  assert.deepEqual(result.tsv, [["a", "b"], ["1", "2"]]);
  assert.deepEqual([result.sort, result.sourceHidden, result.label], [2, true, "csv"]);
  const toggle = () => page.evaluate(() => { const b = el.querySelector(".code-block"); return [b.querySelector("pre").hidden, b.querySelector(".table-block").hidden, b.querySelector(".code-view").textContent]; });
  assert.deepEqual(await toggle(), [true, false, "Show source"]);
  await page.locator(".code-view").first().click();
  assert.deepEqual(await toggle(), [false, true, "Show table"]);
  await page.locator(".code-view").first().click();
  assert.deepEqual(await toggle(), [true, false, "Show source"]);
});

test("a long block collapses once its answer is final, never while it streams", async t => {
  const page = await panelWithTools(t);
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n");
  const streaming = await page.evaluate(lines => { const el = mount("```\n" + lines + "\n```", { final: false }); return el.querySelectorAll(".code-more").length; }, lines);
  assert.equal(streaming, 0);
  const state = async () => page.evaluate(() => { const pre = el.querySelector("pre"); return [el.querySelector(".code-more")?.textContent, el.querySelector(".code-more")?.getAttribute("aria-expanded"), pre.scrollHeight > pre.clientHeight]; });
  await page.evaluate(lines => { window.el = mount("```\n" + lines + "\n```", { final: true }); }, lines);
  assert.deepEqual(await state(), ["Show all 30 lines", "false", true]);
  await page.locator(".code-more").click();
  assert.deepEqual(await state(), ["Show fewer lines", "true", false]);
  const short = await page.evaluate(() => mount("```\n" + Array.from({ length: 24 }, (_, i) => i).join("\n") + "\n```", { final: true }).querySelectorAll(".code-more").length);
  assert.equal(short, 0, "24 lines still fit");
});

test("an unfinished fence is a code block that keeps growing", async t => {
  const page = await panelWithTools(t);
  const frames = await page.evaluate(async () => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    const out = [];
    for (const text of ["Intro\n\n```js\nlet a = 1;", "Intro\n\n```js\nlet a = 1;\nlet b = 2;", "Intro\n\n```js\nlet a = 1;\nlet b = 2;\n```\n\nDone."]) {
      renderInto(el, text);
      await settle();
      out.push([el.querySelector("code").textContent, el.children.length]);
    }
    return out;
  });
  assert.deepEqual(frames, [["let a = 1;\n", 2], ["let a = 1;\nlet b = 2;\n", 2], ["let a = 1;\nlet b = 2;\n", 3]]);
});

test("copy code and plain preformatted text keep working", async t => {
  const page = await panelWithTools(t);
  await page.evaluate(() => { mount("<pre>Plain preformatted text</pre>"); });
  await page.locator(".copy-code").click();
  assert.equal(await page.evaluate(() => testCopied), "Plain preformatted text");
  const label = await page.evaluate(() => document.querySelector(".code-lang")?.textContent);
  assert.equal(label, "text");
});

test("code blocks pass automated accessibility checks", async t => {
  const page = await panelWithTools(t);
  const wide = Array.from({ length: 30 }, (_, i) => "x".repeat(i + 100)).join("\n");
  await page.evaluate(async md => { mount(md, { final: true }); await settle(); }, [fence("js", "const a = 1;"), fence("diff", "-a\n+b"), fence("", wide)].join("\n\n"));
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document.getElementById("sumBody"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
});
