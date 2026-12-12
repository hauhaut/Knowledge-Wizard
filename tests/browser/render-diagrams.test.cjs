const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

async function panelWithTools(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  return page;
}
const fence = source => "```mermaid\n" + source + "\n```";

// Each source below is a documented example for its diagram type (mermaid.js.org syntax pages); the expected strings are
// the labels the source itself spells out, which must reach the drawing as text.
const DIAGRAMS = {
  flowchart: ["flowchart TD\n    A[Start] --> B{Choice}\n    B -->|yes| C[Ship]\n    B -->|no| D[Fix]", ["Start", "Choice", "Ship", "Fix", "yes", "no"]],
  "sequence diagram": ["sequenceDiagram\n    Alice->>Bob: Hello Bob\n    Bob-->>Alice: Hi Alice", ["Alice", "Bob", "Hello Bob", "Hi Alice"]],
  mindmap: ["mindmap\n  root((Plan))\n    Research\n    Build\n      Ship", ["Plan", "Research", "Build", "Ship"]],
  timeline: ["timeline\n    title History\n    2002 : LinkedIn\n    2004 : Facebook", ["History", "2002", "LinkedIn", "2004", "Facebook"]],
  gantt: ["gantt\n    title Release\n    dateFormat YYYY-MM-DD\n    section Build\n    Code :a1, 2026-01-01, 5d\n    Test :after a1, 3d", ["Release", "Build", "Code", "Test"]],
  pie: ['pie showData title Pets\n    "Dogs" : 386\n    "Cats" : 85', ["Pets", "Dogs", "Cats"]],
  xychart: ['xychart-beta\n    title "Sales"\n    x-axis [jan, feb]\n    y-axis "Revenue" 0 --> 10\n    bar [5, 8]', ["Sales", "jan", "feb", "Revenue"]],
};

test("a closed mermaid fence becomes a drawing, for every supported diagram type", async t => {
  const page = await panelWithTools(t);
  for (const [name, [source, labels]] of Object.entries(DIAGRAMS)) await t.test(name, async () => {
    const result = await page.evaluate(async md => {
      const el = mount(md);
      await settle();
      const svg = el.querySelector(".diagram-view svg");
      return svg ? { text: svg.textContent, state: el.querySelector(".diagram").dataset.state, foreign: svg.querySelectorAll("foreignObject").length, sourceHidden: el.querySelector("pre").hidden } : { error: el.querySelector(".diagram-error")?.textContent };
    }, fence(source));
    assert.equal(result.error, undefined, result.error);
    for (const label of labels) assert.ok(result.text.includes(label), `${label} in ${result.text.slice(0, 200)}`);
    assert.deepEqual([result.state, result.foreign, result.sourceHidden], ["ready", 0, true]);
  });
});

test("mermaid loads on the first closed fence, never for prose, code or an unfinished fence", async t => {
  const page = await panelWithTools(t);
  const requested = [];
  page.on("request", r => { if (r.url().includes("/vendor/mermaid/")) requested.push(new URL(r.url()).pathname); });
  const frames = await page.evaluate(async () => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    const out = [];
    for (const text of ["Intro with `flowchart` word.\n\n```js\nconst a = 1;\n```", "Intro\n\n```mermaid\nflowchart TD\n    A --> B", "Intro\n\n```mermaid\nflowchart TD\n    A --> B\n``", "Intro\n\n```mermaid\nflowchart TD\n    A --> B\n```\n\nAfter."]) {
      renderInto(el, text);
      await settle();
      out.push([el.querySelectorAll(".diagram-view svg").length, el.querySelectorAll(".code-block pre:not([hidden])").length]);
    }
    return out;
  });
  assert.deepEqual(frames, [[0, 1], [0, 1], [0, 1], [1, 0]]);
  assert.equal(requested[0], "/vendor/mermaid/mermaid.esm.min.mjs", "the entry module is the first file asked for");
  assert.ok(requested.some(path => /flowDiagram/.test(path)), "and the flowchart's own chunk follows");
  assert.ok(!requested.some(path => /(sequenceDiagram|ganttDiagram|mindmap)/.test(path)), "other diagram types stay on disk");
});

test("a closed fence at the very end of an answer still draws when the answer ends with a newline", async t => {
  const page = await panelWithTools(t);
  const drawn = await page.evaluate(async md => { const el = mount(md); await settle(); return el.querySelectorAll(".diagram-view svg").length; }, fence(DIAGRAMS.pie[0]) + "\n");
  assert.equal(drawn, 1);
});

test("a diagram that cannot be drawn shows its source with the parser message", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async md => {
    const el = mount(md);
    await settle();
    const pre = el.querySelector("pre");
    return { svg: el.querySelectorAll("svg").length, sourceShown: !pre.hidden, source: pre.textContent, message: el.querySelector(".diagram-error")?.textContent, role: el.querySelector(".diagram-error")?.getAttribute("role"), leftovers: document.querySelectorAll("body > [id^='dkw-'], body > svg[id^='kw-']").length };
  }, fence("flowchart TD\n    A -->"));
  assert.equal(result.svg, 0);
  assert.equal(result.sourceShown, true);
  assert.equal(result.source, "flowchart TD\n    A -->\n");
  assert.match(result.message, /error/i);
  assert.equal(result.role, "alert");
  assert.equal(result.leftovers, 0, "no error drawing is left in the page");
});

test("the drawing follows the theme: node colors come from the page's custom properties", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async md => {
    const el = mount(md);
    await settle();
    const fill = () => getComputedStyle(el.querySelector(".diagram-view svg .node rect, .diagram-view svg .node polygon")).fill;
    const light = fill();
    document.documentElement.style.setProperty("--tint", "#203040");
    document.documentElement.dataset.theme = "dark";
    document.dispatchEvent(new CustomEvent("kw-appearance"));
    for (let i = 0; i < 80 && fill() === light; i++) await new Promise(r => setTimeout(r, 25));
    await settle();
    return { light, dark: fill(), tint: getComputedStyle(document.documentElement).getPropertyValue("--tint").trim() };
  }, fence(DIAGRAMS.flowchart[0]));
  assert.equal(result.light, "rgb(234, 240, 232)", "the light panel tint #eaf0e8");
  assert.equal(result.dark, "rgb(32, 48, 64)", "the new tint #203040");
});

test("view larger opens the drawing in a dialog that Escape closes", async t => {
  const page = await panelWithTools(t);
  await page.evaluate(async md => { mount(md); await settle(); }, fence(DIAGRAMS.flowchart[0]));
  await page.getByRole("button", { name: "View larger" }).click();
  const dialog = page.locator("#diagramDialog");
  assert.equal(await dialog.evaluate(d => d.open), true);
  assert.ok((await dialog.locator("svg").textContent()).includes("Start"));
  await page.keyboard.press("Escape");
  assert.equal(await dialog.evaluate(d => d.open), false);
});

// Found while recording the README clips, 2026-12-01: while a drawing was made the panel shrank by 156px and the answer stopped following
test("making a drawing never moves the panel: Mermaid measures out of the page's flow", async t => {
  const page = await panelWithTools(t, { width: 1240, height: 900 });
  const heights = await page.evaluate(async md => {
    const out = document.getElementById("out"), seen = new Set([out.clientHeight]), watch = new ResizeObserver(() => seen.add(out.clientHeight));
    watch.observe(out);
    mount(md);
    await settle();
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    watch.disconnect();
    return [...seen];
  }, fence("flowchart TD\n  A[Moon pull] --> B[Two bulges]\n  B --> C[Two high tides a day]\n  C --> D[Spring and neap]"));
  assert.equal(heights.length, 1, `the reader kept its height: ${heights}`);
  assert.equal(await page.evaluate(() => document.querySelector(".diagram-view svg") !== null), true, "and the drawing was made");
});

// View larger used to show a drawing at its own size in a wide panel and cut it off in a narrow one
for (const [width, height] of [[380, 800], [1240, 900]]) test(`at ${width}px view larger shows the whole drawing, larger than in the answer where there is room`, async t => {
  const page = await panelWithTools(t, { width, height });
  await page.evaluate(async md => { mount(md); await settle(); }, fence("flowchart LR\n  A[Moon pull] --> C[Two bulges]\n  B[Sun pull] --> C\n  C --> D[Two high tides a day]"));
  const inAnswer = await page.evaluate(() => document.querySelector(".diagram-view svg").getBoundingClientRect().width);
  await page.getByRole("button", { name: "View larger" }).click();
  const shown = await page.evaluate(() => {
    const stage = document.getElementById("diagramStage"), svg = stage.querySelector("svg"), r = svg.getBoundingClientRect(), s = stage.getBoundingClientRect();
    return { width: r.width, own: svg.viewBox.baseVal.width, inside: r.left >= s.left && r.right <= s.right && r.top >= s.top && r.bottom <= s.bottom, scrolls: stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight };
  });
  assert.equal(shown.inside, true, "the whole drawing is inside the dialog");
  assert.equal(shown.scrolls, false, "nothing to scroll to");
  if (width > 800) assert.ok(shown.width > inAnswer * 1.3 && shown.width <= shown.own * 2 + 1, `larger than in the answer (${Math.round(inAnswer)}), at most twice its own ${Math.round(shown.own)}: ${Math.round(shown.width)}`);
});

test("copy source, SVG and PNG actions hand over the source and the drawing", async t => {
  const page = await panelWithTools(t);
  const source = DIAGRAMS.flowchart[0];
  await page.evaluate(async md => { mount(md); await settle(); }, fence(source));
  await page.locator(".copy-code").click();
  assert.equal(await page.evaluate(() => testCopied), source + "\n");
  const read = async download => { const chunks = []; for await (const chunk of await download.createReadStream()) chunks.push(chunk); return Buffer.concat(chunks); };
  const [svg] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "SVG" }).click()]);
  assert.equal(svg.suggestedFilename(), "diagram.svg");
  const markup = (await read(svg)).toString("utf8");
  assert.match(markup, /^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.ok(markup.includes("Start"));
  const [png] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "PNG" }).click()]);
  assert.equal(png.suggestedFilename(), "diagram.png");
  const bytes = await read(png);
  // PNG specification: 8-byte signature, then the IHDR chunk whose first two fields are the width and height
  assert.deepEqual([...bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(bytes.subarray(12, 16).toString("latin1"), "IHDR");
  assert.ok(bytes.readUInt32BE(16) >= 200 && bytes.readUInt32BE(20) >= 100, "the image has the drawing's size");
});

test("Show source toggles between the drawing and its text", async t => {
  const page = await panelWithTools(t);
  await page.evaluate(async md => { mount(md); await settle(); }, fence(DIAGRAMS.pie[0]));
  const state = () => page.evaluate(() => [document.querySelector(".diagram-view").hidden, document.querySelector(".code-block pre").hidden]);
  assert.deepEqual(await state(), [false, true]);
  await page.getByRole("button", { name: "Show source" }).click();
  assert.deepEqual(await state(), [true, false]);
  await page.getByRole("button", { name: "Show diagram" }).click();
  assert.deepEqual(await state(), [false, true]);
});

test("a table offers a chart built from its rows", async t => {
  const page = await panelWithTools(t);
  await page.evaluate(async () => { window.el = mount("| Region | Share |\n|---|---:|\n| North | 40 |\n| South | 35 |\n| West | 25 |"); });
  const chart = page.getByRole("button", { name: "Chart" });
  assert.equal(await chart.getAttribute("aria-pressed"), "false");
  await chart.click();
  await page.evaluate(() => settle());
  const text = await page.evaluate(() => el.querySelector(".table-chart svg")?.textContent);
  for (const label of ["Share", "North", "South", "West"]) assert.ok(text.includes(label), label);
  assert.equal(await chart.getAttribute("aria-pressed"), "true");
  await chart.click();
  assert.equal(await page.evaluate(() => el.querySelectorAll(".table-chart").length), 0);
  const text2 = await page.evaluate(async () => { const e2 = mount("| Item | Note |\n|---|---|\n| a | b |\n| c | d |"); return e2.querySelectorAll(".table-tools button").length; });
  assert.equal(text2, 2, "tables without a numeric column get no chart button");
});

// A drawing's labels are plain text whatever the source says: Mermaid 12 also honours an init directive left without its closing
// }%%, front matter whose closing --- is followed by a no-break space, and front matter right behind a closed directive, and each
// of them could switch on HTML labels, so a label holding a video would load it while Mermaid draws.
const CLIP = "http://media.test/clip.webm", VIDEO_NODE = `flowchart TD\n    A["<video src="${CLIP}"></video>"] --> B[End]`;
const drawnAs = (page, source) => page.evaluate(async md => {
  const el = mount(md);
  await settle();
  const svg = el.querySelector(".diagram-view svg"), { default: mermaid } = await import("../../vendor/mermaid/mermaid.esm.min.mjs");
  return { state: el.querySelector(".diagram")?.dataset.state, error: el.querySelector(".diagram-error")?.textContent, foreign: svg?.querySelectorAll("foreignObject").length, text: svg?.textContent, htmlLabels: mermaid.mermaidAPI.getConfig().htmlLabels };
}, fence(source));

for (const [shape, source] of [
  ["an init directive without its closing, on the last line", VIDEO_NODE + '\n%%{init: {"htmlLabels": true}'],
  ["front matter closed by a no-break space", "---\nconfig:\n  htmlLabels: true\n---\u00a0\n" + VIDEO_NODE],
  ["front matter right behind a closed directive", '%%{init: {"a": 1}}%%---\nconfig:\n  htmlLabels: true\n---\n' + VIDEO_NODE],
]) test(`a label stays text and loads nothing: ${shape}`, async t => {
  const page = await panelWithTools(t), asked = [];
  page.on("request", request => { if (request.url().startsWith("http://media.test/")) asked.push(request.url()); });
  const drawn = await drawnAs(page, source);
  await page.waitForTimeout(300);
  assert.deepEqual({ state: drawn.state, error: drawn.error, foreignObjects: drawn.foreign, htmlLabels: drawn.htmlLabels, labelAsText: !!drawn.text?.includes(`<video src="${CLIP}">`), requested: asked },
    { state: "ready", error: undefined, foreignObjects: 0, htmlLabels: false, labelAsText: true, requested: [] });
});

test("a closed init directive before the diagram is set aside and the diagram draws", async t => {
  const page = await panelWithTools(t);
  const drawn = await drawnAs(page, "%%{init: {'theme': 'forest'}}%%\n" + DIAGRAMS.flowchart[0]);
  assert.equal(drawn.error, undefined, drawn.error);
  assert.deepEqual([drawn.state, drawn.foreign, drawn.htmlLabels], ["ready", 0, false]);
  for (const label of DIAGRAMS.flowchart[1]) assert.ok(drawn.text.includes(label), label);
});

// Mermaid draws on the panel's own thread: a 29 KB mind map of 2,350 nodes held it for five seconds, a 29 KB timeline or flowchart
// for nearly two. A diagram that large shows its source with a note at once; the largest mind map Studio asks for still draws.
const longestTask = (page, md) => page.evaluate(async md => {
  const tasks = [], watch = new PerformanceObserver(list => list.getEntries().forEach(e => tasks.push(e.duration)));
  watch.observe({ type: "longtask" });
  const el = mount(md);
  await settle();
  await new Promise(r => setTimeout(r, 100));
  watch.disconnect();
  return { longest: Math.round(Math.max(0, ...tasks)), state: el.querySelector(".diagram")?.dataset.state ?? "none", note: el.querySelector(".diagram-error")?.textContent ?? "", sourceShown: el.querySelector("pre")?.hidden === false };
}, md);

for (const [kind, make] of [
  ["mind map", n => "mindmap\n  root((r))\n" + Array.from({ length: n }, (_, i) => `    node${i}`).join("\n")],
  ["timeline", n => "timeline\n" + Array.from({ length: n }, (_, i) => `  20${10 + i % 30} : Event ${i}`).join("\n")],
  ["flowchart", n => "flowchart TD\n" + Array.from({ length: n }, (_, i) => `  N${i}["Node ${i}"]`).join("\n")],
]) test(`a ${kind} near Mermaid's own size limit is not drawn and does not hold the panel`, async t => {
  const page = await panelWithTools(t);
  let n = 200;
  while (make(n + 50).length < 29700) n += 50;
  const result = await longestTask(page, fence(make(n)));
  assert.deepEqual({ ...result, longest: result.longest < 1000, note: /^The diagram could not be drawn: it is too large/.test(result.note) }, { longest: true, state: "error", note: true, sourceShown: true }, `longest task ${result.longest} ms, note ${result.note}`);
});

test("the largest mind map Studio asks for draws: 7 branches of 4 children with 3 notes, every label four words", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const label = (...at) => `Label ${at.join(" ")} words`;
    const el = mount("```mermaid\n" + mindmapCode({ title: "Four word map title", branches: Array.from({ length: 7 }, (_, b) => ({ label: label(b), children: Array.from({ length: 4 }, (_, c) => ({ label: label(b, c), children: Array.from({ length: 3 }, (_, n) => label(b, c, n)) })) })) }) + "\n```");
    await settle();
    return { state: el.querySelector(".diagram")?.dataset.state, error: el.querySelector(".diagram-error")?.textContent, labels: el.querySelectorAll(".diagram-view svg .node").length };
  });
  assert.deepEqual(result, { state: "ready", error: undefined, labels: 1 + 7 + 28 + 84 });
});

test("diagrams and charts pass automated accessibility checks", async t => {
  const page = await panelWithTools(t);
  await page.evaluate(async md => { mount(md, { final: true }); await settle(); }, [fence(DIAGRAMS.flowchart[0]), fence(DIAGRAMS.pie[0]), fence(DIAGRAMS["sequence diagram"][0])].join("\n\n"));
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document.getElementById("sumBody"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
});
