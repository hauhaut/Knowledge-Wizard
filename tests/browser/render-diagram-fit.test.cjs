const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { openPanel } = require("./harness.cjs");
const { installTools, diagramLabels } = require("./render-util.cjs");

// One source per diagram type models write (tests/fixtures/diagrams). The mind map has the shape of a real answer: a
// 20-character root, 6 branches, 3 levels, labels of 1 to 6 words and up to 37 characters; the flowchart runs 7 parallel
// branches into one review step, with labels such as "Barcode-guided shelf checks".
const DIR = join(__dirname, "../fixtures/diagrams");
const FIXTURES = readdirSync(DIR).filter(f => f.endsWith(".mmd")).map(f => [f.slice(0, -4), readFileSync(join(DIR, f), "utf8")]);

// Each drawing is checked three ways: as drawn in the panel; as the SVG download, alone in a document that has none of the
// panel's fonts; and as the PNG download, where the ink only labels put down (the PNG against one drawn with its text hidden)
// must fall inside the shape of its label, or for a free label (an edge label, an axis) inside its own box plus 2 units.
async function measure(page, source) {
  return page.evaluate(async source => {
    const el = mount("```mermaid\n" + source + "\n```");
    await settle();
    const svg = el.querySelector(".diagram-view svg");
    if (!svg) return { error: el.querySelector(".diagram-error")?.textContent };
    const sum = labels => ({ nodes: labels.filter(l => l.shape).length, overflow: labels.filter(l => !l.inside).map(l => l.label), split: labels.filter(l => l.split).map(l => l.split) });
    const frame = document.createElement("iframe");
    const loaded = new Promise(resolve => { frame.onload = resolve; });
    frame.srcdoc = "<!doctype html><body style='margin: 0'>" + await svgMarkup(svg);
    document.body.append(frame);
    await loaded;
    await frame.contentDocument.fonts.load('16px "Source Sans 3"');
    const alone = sum(diagramLabels(frame.contentDocument.querySelector("svg"), source));
    frame.remove();
    const pixels = async blob => {
      const bitmap = await createImageBitmap(blob), context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext("2d");
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, bitmap.width, bitmap.height);
    };
    const bare = svg.cloneNode(true);
    bare.prepend(Object.assign(document.createElementNS(svg.namespaceURI, "style"), { textContent: "text { visibility: hidden !important; }" }));
    const inked = await pixels(await svgToPng(svg)), plain = await pixels(await svgToPng(bare));
    const box = svg.viewBox.baseVal, k = inked.width / box.width, labels = diagramLabels(svg, source);
    const regions = labels.map(({ text, shape }) => {
      const part = shape || text, b = part.getBBox(), m = DOMMatrix.fromMatrix(svg.getScreenCTM().inverse().multiply(part.getScreenCTM())), pad = shape ? 0 : 2;
      const points = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].map(([x, y]) => m.transformPoint({ x, y }));
      const xs = points.map(p => p.x), ys = points.map(p => p.y);
      return { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad, shape, inverse: m.inverse() };
    });
    let strays = 0;
    for (let i = 0, a = inked.data, b = plain.data; i < a.length; i += 4) {
      if (Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])) < 64) continue;
      const x = ((i / 4) % inked.width + 0.5) / k + box.x, y = (Math.floor(i / 4 / inked.width) + 0.5) / k + box.y;
      if (!regions.some(r => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1 && (!r.shape || r.shape.isPointInFill(r.inverse.transformPoint({ x, y }))))) strays++;
    }
    // labels inside the drawing, and labels on one line (sharing more than half their height) at least 4 units apart
    const view = svg.viewBox.baseVal, outside = labels.filter(({ box: [x0, y0, x1, y1] }) => x0 < view.x - 0.5 || y0 < view.y - 0.5 || x1 > view.x + view.width + 0.5 || y1 > view.y + view.height + 0.5).map(l => l.label);
    const crowded = labels.flatMap(({ box: a, label }, i) => labels.slice(i + 1).filter(({ box: b }) => Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > Math.min(a[3] - a[1], b[3] - b[1]) / 2 && Math.max(a[0], b[0]) - Math.min(a[2], b[2]) < 4).map(other => label + " | " + other.label));
    const panel = { ...sum(labels), outside, crowded };
    el.remove();
    return { panel, alone, strays };
  }, source);
}

test("labels stay inside their shapes and wrap between words, in the panel, the SVG download and the PNG", async t => {
  const page = await openPanel(t, { width: 380, height: 900 });
  await page.evaluate(installTools);
  await page.evaluate(`window.diagramLabels = ${diagramLabels}`);
  for (const [name, source] of FIXTURES) await t.test(name, async () => {
    const result = await measure(page, source);
    assert.equal(result.error, undefined, result.error);
    assert.deepEqual(result.panel.overflow, [], "panel: labels crossing their shape");
    assert.deepEqual(result.panel.split, [], "panel: labels broken inside a word");
    assert.deepEqual(result.panel.outside, [], "panel: labels past the edge of the drawing");
    assert.deepEqual(result.panel.crowded, [], "panel: labels on one line closer than 4 units");
    assert.deepEqual(result.alone.overflow, [], "SVG download: labels crossing their shape");
    assert.deepEqual(result.alone.split, [], "SVG download: labels broken inside a word");
    assert.equal(result.alone.nodes, result.panel.nodes, "the download has the panel's labels and shapes");
    assert.equal(result.strays, 0, "PNG: label pixels outside their shape");
  });
});

// In the narrowest side panel a drawing keeps 80% of its size or more (14-pixel labels stay 11 pixels or larger); one wider
// than its figure scrolls there and takes the keyboard, and a mind map opens at its root, in the middle
test("in a 320-pixel panel every drawing keeps 80% of its size and scrolls instead of shrinking", async t => {
  const page = await openPanel(t, { width: 320, height: 900 });
  await page.evaluate(installTools);
  for (const [name, source] of FIXTURES) await t.test(name, async () => {
    const shown = await page.evaluate(async source => {
      const el = mount("```mermaid\n" + source + "\n```");
      await settle();
      const view = el.querySelector(".diagram-view"), svg = view.querySelector("svg"), room = view.scrollWidth - view.clientWidth;
      const result = { scale: svg.getBoundingClientRect().width / svg.viewBox.baseVal.width, scrolls: room > 0, focusable: view.tabIndex === 0, middle: Math.abs(view.scrollLeft - room / 2) < 1 };
      el.remove();
      return result;
    }, source);
    assert.ok(shown.scale >= 0.799, `shown at ${shown.scale.toFixed(2)} of its size`);
    assert.equal(shown.focusable, shown.scrolls, "a figure that scrolls takes the keyboard");
    if (name.startsWith("mindmap")) assert.deepEqual([shown.scrolls, shown.middle], [true, true], "a mind map opens at its root");
  });
});

// WCAG 2.1 contrast (1.4.3): a label against the fill of the shape it sits in, or against the panel for a free label;
// 4.5:1, or 3:1 for text of 18.66 px and up. Fills with an alpha or an opacity are laid over the panel first.
test("labels reach AA contrast on their shapes, in the light and the dark theme", async t => {
  const page = await openPanel(t, { width: 380, height: 900 });
  await page.evaluate(installTools);
  await page.evaluate(`window.diagramLabels = ${diagramLabels}`);
  for (const theme of ["light", "dark"]) for (const [name, source] of FIXTURES) await t.test(`${theme}: ${name}`, async () => {
    const low = await page.evaluate(async ({ source, theme }) => {
      applyAppearance({ theme });
      const el = mount("```mermaid\n" + source + "\n```");
      await settle();
      const svg = el.querySelector(".diagram-view svg"), panel = getComputedStyle(el.querySelector(".diagram-view")).backgroundColor;
      const channels = color => color.match(/[\d.]+/g).map(Number);
      const over = (style, base) => {
        const [r, g, b, a = 1] = channels(style.fill), alpha = a * Number(style.fillOpacity) * Number(style.opacity), [R, G, B] = channels(base);
        return [r * alpha + R * (1 - alpha), g * alpha + G * (1 - alpha), b * alpha + B * (1 - alpha)];
      };
      const luminance = rgb => rgb.map(v => (v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
      const found = [];
      for (const { text, shape, label } of diagramLabels(svg, source)) {
        const back = shape ? getComputedStyle(shape) : null;
        if (back && !/^rgb/.test(back.fill)) continue;
        // the color the glyphs are drawn in is the innermost run's (a sequence actor's text element carries the box color)
        const run = [...text.querySelectorAll("tspan")].find(span => !span.children.length && span.textContent.trim()) ?? text;
        const base = back ? over(back, panel) : channels(panel), ink = over(getComputedStyle(run), `rgb(${base})`), size = parseFloat(getComputedStyle(run).fontSize);
        const [hi, lo] = [luminance(ink), luminance(base)].sort((a, b) => b - a), ratio = (hi + 0.05) / (lo + 0.05);
        if (ratio < (size >= 18.66 ? 3 : 4.5)) found.push(`${label} ${ratio.toFixed(2)}`);
      }
      el.remove();
      return found;
    }, { source, theme });
    assert.deepEqual(low, [], "labels under the contrast minimum");
  });
});
