const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

// Mermaid loads the image a node or an actor names while it draws, before the drawing reaches the panel's filters. A node's @{ … } block
// and an actor's properties that name an image or an icon, in any spelling (quoted keys, YAML and JSON escapes, upper case, a } inside a
// string, several lines), are taken out of the source: the diagram draws with plain shapes and nothing is requested. Shape blocks that
// name no image still give their nodes their shapes and labels.
const NODES = {
  "a quoted key": 'flowchart TD\n  A@{ "img": "http://images.test/quoted.png", label: "x", h: 40 }',
  "an escaped key": 'flowchart TD\n  A@{ "\\x69mg": "http://images.test/escaped.png", label: "x", h: 40 }',
  "a unicode escape": 'flowchart TD\n  A@{ "\\u0069mg": "http://images.test/unicode.png", label: "x", h: 40 }',
  "a plain key": "flowchart TD\n  A@{ img: http://images.test/plain.png, label: x, h: 40 }",
  "a single-quoted key": "flowchart TD\n  A@{ 'img': 'http://images.test/single.png', label: 'x', h: 40 }",
  "an upper-case key": 'flowchart TD\n  A@{ IMG: "http://images.test/upper.png", label: "x", h: 40 }',
  "a } inside a string before it": 'flowchart TD\n  A@{ label: "a } b", img: "http://images.test/brace.png", h: 40 }',
  "a block over several lines": 'flowchart TD\n  A@{\n    label: "x",\n    img: "http://images.test/lines.png",\n    h: 40\n  }',
  "an actor's icon": 'sequenceDiagram\n  participant A\n  properties A: {"class": "x", "icon": "http://images.test/actor.png"}\n  A->>A: hi',
};

test("a Mermaid node or actor that names an image draws without it, and nothing is requested", async t => {
  const page = await openPanel(t);
  await page.evaluate(installTools);
  const asked = [];
  page.on("request", request => { if (request.url().startsWith("http://images.test/")) asked.push(request.url()); });
  for (const [name, source] of Object.entries(NODES)) {
    const result = await page.evaluate(async md => {
      const el = mount(md);
      await settle();
      const out = { state: el.querySelector(".diagram")?.dataset.state, images: el.querySelectorAll(".diagram-view image, .diagram-view img").length };
      el.remove();
      return out;
    }, "```mermaid\n" + source + "\n```");
    assert.deepEqual(result, { state: "ready", images: 0 }, name);
  }
  await page.waitForTimeout(300);
  assert.deepEqual(asked, []);
});

test("nodes given a shape and a label by a shape block draw with them", async t => {
  const page = await openPanel(t);
  await page.evaluate(installTools);
  const result = await page.evaluate(async md => {
    const el = mount(md);
    await settle();
    const svg = el.querySelector(".diagram-view svg");
    return { state: el.querySelector(".diagram")?.dataset.state, error: el.querySelector(".diagram-error")?.textContent, labels: [...svg.querySelectorAll(".node")].map(n => n.textContent.trim()).sort() };
  }, '```mermaid\nflowchart LR\n  A@{ shape: rounded, label: "Start here" } --> B@{ shape: diam, label: "Decide" }\n  B --> C@{ shape: cyl, label: "Store it" }\n```');
  assert.deepEqual(result, { state: "ready", error: undefined, labels: ["Decide", "Start here", "Store it"] });
});
