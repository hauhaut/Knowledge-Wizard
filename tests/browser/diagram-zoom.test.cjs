// View larger zooms and pans a drawing too large to read fitted. Expected values are worked from the drawing's own geometry: its viewBox,
// the stage's box, and the screen matrix the browser keeps for the SVG (getScreenCTM), which maps a point of the drawing to the screen.
// The rules under test: zoom starts at the fitted size (100%), a step is 1.25x, a double click 2x, the upper limit puts the smallest
// label at twice the answer's text size, and an arrow key moves the view 40px.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

// a field station's week: a briefing, five lanes of seven steps, a check, its two outcomes and the archive (40 nodes)
const LANES = [
  ["Read the rain gauge", "Note cloud cover", "Check the wind vane", "Swap the logger battery", "Upload the night readings", "Flag gaps in the series", "File the weather sheet"],
  ["Dig three soil pits", "Measure frost depth", "Bag the core samples", "Label each bag twice", "Weigh wet samples", "Dry them overnight", "Weigh dry samples"],
  ["Walk the dawn transect", "Count the waders", "Listen for the bittern", "Check nest boxes", "Ring new chicks", "Photograph the colony", "Enter counts in the ledger"],
  ["Sample the north creek", "Test water clarity", "Record the tide height", "Scoop for larvae", "Sort larvae by size", "Freeze a reference set", "Post the creek summary"],
  ["Plan the week's meals", "Bake the rye loaves", "Check the gas bottles", "Restock the first aid box", "Sweep the drying room", "Mend the boot rack", "Write the supply order"],
];
const FLOW = ["flowchart TD", "  start[Monday briefing]",
  ...LANES.flatMap((lane, l) => lane.map((label, i) => `  ${i ? `L${l}S${i - 1}` : "start"} --> L${l}S${i}[${label}]`)),
  ...LANES.map((_, l) => `  L${l}S6 --> check{All logs complete?}`),
  "  check -->|no| chase[Chase the missing logs] --> check", "  check -->|yes| report[Send the Friday report] --> archive[Archive the week]"].join("\n");
const STEP = 1.25;

async function opened(t, { width = 380, height = 800, theme = "light", motion } = {}) {
  const page = await openPanel(t, { width, height });
  await page.emulateMedia({ colorScheme: theme, ...(motion && { reducedMotion: motion }) });
  await page.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await page.evaluate(installTools);
  await page.evaluate(async md => {
    mount(md);
    await settle();
    const svg = () => document.querySelector("#diagramStage svg");
    // the point of the drawing under a point of the screen, and back
    window.drawingAt = (x, y) => { const p = new DOMPoint(x, y).matrixTransform(svg().getScreenCTM().inverse()); return { x: p.x, y: p.y }; };
    window.screenAt = ({ x, y }) => { const p = new DOMPoint(x, y).matrixTransform(svg().getScreenCTM()); return { x: p.x, y: p.y }; };
    window.wheels = [];
    window.keys = [];
    addEventListener("wheel", e => wheels.push({ ctrl: e.ctrlKey, prevented: e.defaultPrevented }), { passive: false });
    addEventListener("keydown", e => keys.push({ key: e.key, ctrl: e.ctrlKey, prevented: e.defaultPrevented }));
    window.look = () => {
      const dialog = document.getElementById("diagramDialog"), stage = document.getElementById("diagramStage"), s = svg(), box = s.viewBox.baseVal, r = s.getBoundingClientRect();
      const frame = stage.getBoundingClientRect(), style = getComputedStyle(stage), view = { left: frame.left + stage.clientLeft, top: frame.top + stage.clientTop, width: stage.clientWidth, height: stage.clientHeight };
      const inner = [stage.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight), stage.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)];
      return { open: dialog.open, own: [box.width, box.height], width: r.width, height: r.height, rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, inner, view,
        frame: { left: frame.left, top: frame.top, right: frame.right, bottom: frame.bottom },
        scroll: [stage.scrollLeft, stage.scrollTop], scrollMax: [stage.scrollWidth - stage.clientWidth, stage.scrollHeight - stage.clientHeight],
        readout: document.getElementById("diagramZoom")?.textContent.trim(), zoom: Number(/(\d+)%/.exec(document.getElementById("diagramZoom")?.textContent)?.[1]),
        page: { scale: visualViewport.scale, top: document.documentElement.scrollTop, body: document.body.scrollTop, dialogTop: dialog.scrollTop, dialogScrolls: dialog.scrollHeight > dialog.clientHeight } };
    };
  }, "```mermaid\n" + FLOW + "\n```");
  await page.getByRole("button", { name: "View larger" }).click();
  return page;
}
const look = page => page.evaluate(() => look());
// the fitted width by the rule View larger has always had: as wide as the stage holds it, at most twice its own size, no taller than the stage
const fittedWidth = s => s.own[0] * Math.min(s.inner[0] / s.own[0], s.inner[1] / s.own[1], 2);
const near = (actual, expected, tolerance, message) => assert.ok(Math.abs(actual - expected) <= tolerance, `${message}: ${actual} against ${expected} (±${tolerance})`);
const pageStill = s => assert.deepEqual(s.page, { scale: 1, top: 0, body: 0, dialogTop: 0, dialogScrolls: false }, "the page neither zooms nor scrolls, and the dialog does not scroll as a whole");
const ctrlWheel = async (page, x, y, deltaY) => {
  await page.mouse.move(x, y);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, deltaY);
  await page.keyboard.up("Control");
};
const zoomTo = (page, zoom) => page.waitForFunction(zoom => look().zoom === zoom, zoom, { timeout: 3000 });
// zooms in with the button until the drawing overflows the stage both ways, where every point can be held under the pointer
async function overflowing(page) {
  for (let steps = 0; steps < 12; steps++) {
    const s = await look(page);
    if (s.scrollMax[0] > 0 && s.scrollMax[1] > 0) return { ...s, steps };
    await page.getByRole("button", { name: "Zoom in" }).click();
  }
  throw new Error("the drawing never overflowed the stage");
}

for (const [width, height] of [[380, 800], [1240, 900]]) test(`at ${width}px View larger opens fitted, and Ctrl+wheel zooms about the pointer`, async t => {
  const page = await opened(t, { width, height });
  const fitted = await look(page);
  assert.equal(fitted.readout.replace(/\s+/g, " "), "Zoom 100%");
  assert.ok(fitted.rect.left >= fitted.frame.left && fitted.rect.right <= fitted.frame.right && fitted.rect.top >= fitted.frame.top && fitted.rect.bottom <= fitted.frame.bottom, "the whole drawing is inside the stage");
  assert.deepEqual(fitted.scrollMax, [0, 0], "nothing to scroll to");
  near(fitted.width, fittedWidth(fitted), 1, "fitted width");
  pageStill(fitted);

  const before = await overflowing(page), p = { x: before.view.left + before.view.width * 0.3, y: before.view.top + before.view.height * 0.4 };
  const under = await page.evaluate(p => drawingAt(p.x, p.y), p);
  await ctrlWheel(page, p.x, p.y, -100);
  const expected = Math.round(STEP ** (before.steps + 1) * 100);
  await zoomTo(page, expected);
  const after = await look(page), back = await page.evaluate(under => screenAt(under), under);
  near(back.x, p.x, 1, "the point under the pointer stays across");
  near(back.y, p.y, 1, "and down");
  near(after.width, fittedWidth(fitted) * after.zoom / 100, fittedWidth(fitted) * 0.005 + 1, "the drawing is the fitted width times the zoom shown");
  assert.deepEqual(await page.evaluate(() => wheels.at(-1)), { ctrl: true, prevented: true }, "the browser does not zoom the page");
  pageStill(after);

  // a plain wheel scrolls the drawing and leaves the zoom
  const top = after.scroll[1];
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(top => look().scroll[1] > top, top);
  assert.equal((await look(page)).zoom, expected);
  pageStill(await look(page));
});

test("zoom stops at fitted and at the size where the smallest label is twice the answer's text size, and the readout says each", async t => {
  const page = await opened(t);
  const fitted = await look(page);
  const { label, text } = await page.evaluate(() => ({
    label: Math.min(...[...document.querySelectorAll("#diagramStage svg :is(text, tspan)")].filter(el => [...el.childNodes].some(n => n.nodeType === 3 && n.data.trim())).map(el => parseFloat(getComputedStyle(el).fontSize))),
    text: parseFloat(getComputedStyle(document.getElementById("out")).fontSize) }));
  assert.equal(label, 14, "Mermaid sets these labels at 14px");
  const scale = fittedWidth(fitted) / fitted.own[0], limit = 2 * text / (label * scale);
  const zoomIn = page.getByRole("button", { name: "Zoom in" }), zoomOut = page.getByRole("button", { name: "Zoom out" });
  assert.equal(await zoomOut.getAttribute("aria-disabled"), "true", "nothing to zoom out to at fitted");
  // a button at its limit says so (aria-disabled) and keeps its focus; pressed anyway, it changes nothing
  for (let i = 0; i < 20 && await zoomIn.getAttribute("aria-disabled") === "false"; i++) await zoomIn.click();
  await zoomIn.click({ force: true });
  const top = await look(page);
  assert.equal(top.zoom, Math.round(limit * 100), `the limit is ${limit.toFixed(3)}x the fitted size`);
  near(label * top.width / top.own[0], 2 * text, 0.05, "where the smallest label is drawn at twice the text size");
  assert.equal(await zoomIn.getAttribute("aria-disabled"), "true");
  await page.keyboard.press("+");
  assert.equal((await look(page)).zoom, top.zoom, "a key past the limit changes nothing");
  for (let i = 0; i < 20 && await zoomOut.getAttribute("aria-disabled") === "false"; i++) await zoomOut.click();
  await zoomOut.click({ force: true });
  const bottom = await look(page);
  assert.equal(bottom.zoom, 100);
  near(bottom.width, fittedWidth(fitted), 1, "back at the fitted width");
  assert.deepEqual(bottom.scrollMax, [0, 0]);
  assert.equal(await zoomOut.getAttribute("aria-disabled"), "true");
  assert.equal(await zoomIn.getAttribute("aria-disabled"), "false");
  assert.equal(await page.locator("#diagramZoom").getAttribute("role"), "status", "a screen reader hears each new zoom, politely");
});

test("dragging moves the view by exactly the drag, clamped at the edges, and a drag that does not move is a click: double click zooms in there", async t => {
  const page = await opened(t);
  for (let i = 0; i < 6; i++) await page.keyboard.press("+");
  const start = await look(page), p = { x: start.view.left + start.view.width / 2, y: start.view.top + start.view.height / 2 };
  assert.ok(start.scrollMax[0] > 200 && start.scrollMax[1] > 200, "room to drag both ways");
  const drag = async (dx, dy) => { await page.mouse.move(p.x, p.y); await page.mouse.down(); await page.mouse.move(p.x + dx, p.y + dy, { steps: 6 }); await page.mouse.up(); return look(page); };
  const moved = await drag(-70, -45);
  assert.deepEqual(moved.scroll.map(Math.round), [Math.round(start.scroll[0] + 70), Math.round(start.scroll[1] + 45)]);
  assert.deepEqual((await drag(4000, 4000)).scroll, [0, 0], "clamped at the top left");
  const end = await drag(-4000, -4000);
  assert.deepEqual(end.scroll.map(Math.round), end.scrollMax.map(Math.round), "clamped at the bottom right");
  assert.equal(end.zoom, start.zoom, "dragging never zooms");

  // a click reports whole pixels
  const q = { x: Math.round(end.view.left + end.view.width * 0.6), y: Math.round(end.view.top + end.view.height * 0.3) }, under = await page.evaluate(q => drawingAt(q.x, q.y), q);
  await page.mouse.dblclick(q.x, q.y);
  await zoomTo(page, Math.round(STEP ** 6 * 2 * 100));
  const back = await page.evaluate(under => screenAt(under), under);
  near(back.x, q.x, 1, "the double-clicked point stays across");
  near(back.y, q.y, 1, "and down");
  pageStill(await look(page));
});

test("two fingers pinch about their midpoint and one finger pans; the page itself never zooms", async t => {
  const page = await opened(t);
  for (let i = 0; i < 4; i++) await page.keyboard.press("+");
  const cdp = await page.context().newCDPSession(page), touch = (type, points) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const start = await look(page), m = { x: start.view.left + start.view.width * 0.45, y: start.view.top + start.view.height * 0.55 }, under = await page.evaluate(m => drawingAt(m.x, m.y), m);
  await touch("touchStart", [[m.x - 40, m.y], [m.x + 40, m.y]]);
  for (let i = 1; i <= 6; i++) await touch("touchMove", [[m.x - 40 - i * 10, m.y], [m.x + 40 + i * 10, m.y]]);
  await touch("touchEnd", []);
  const pinched = await look(page), back = await page.evaluate(under => screenAt(under), under);
  // the fingers end 200px apart from 80px: 2.5 times the zoom
  near(pinched.zoom, start.zoom * 2.5, 1, "zoom follows the spread of the fingers");
  near(back.x, m.x, 1, "the point between the fingers stays across");
  near(back.y, m.y, 1, "and down");
  pageStill(pinched);

  await touch("touchStart", [[m.x, m.y]]);
  for (let i = 1; i <= 5; i++) await touch("touchMove", [[m.x - i * 12, m.y - i * 8]]);
  await touch("touchEnd", []);
  const panned = await look(page);
  assert.deepEqual(panned.scroll.map(Math.round), [Math.round(pinched.scroll[0] + 60), Math.round(pinched.scroll[1] + 40)], "one finger moves the view by its own movement");
  assert.equal(panned.zoom, pinched.zoom);
  pageStill(panned);

  // a pinch on the heading or the backdrop is not the browser's either
  const title = await page.locator("#diagramTitle").boundingBox();
  for (const [x, y] of [[title.x + 40, title.y + title.height / 2], [190, 5]]) {
    await touch("touchStart", [[x - 20, y], [x + 20, y]]);
    for (let i = 1; i <= 6; i++) await touch("touchMove", [[x - 20 - i * 15, y], [x + 20 + i * 15, y]]);
    await touch("touchEnd", []);
  }
  pageStill(await look(page));
});

test("the keyboard zooms, fits, pans and goes home on a stage whose focus shows; Escape still closes", async t => {
  const page = await openPanel(t, { width: 380, height: 800 });
  await page.evaluate(installTools);
  await page.evaluate(async md => { mount(md); await settle(); }, "```mermaid\n" + FLOW + "\n```");
  await page.getByRole("button", { name: "View larger" }).focus();
  await page.keyboard.press("Enter");
  const focus = await page.evaluate(() => { const el = document.activeElement, style = getComputedStyle(el); return { id: el.id, visible: el.matches(":focus-visible"), outline: [style.outlineStyle, parseFloat(style.outlineWidth)] }; });
  assert.deepEqual(focus, { id: "diagramStage", visible: true, outline: ["solid", 2] }, "opened from the keyboard, the stage has the focus and shows it");
  const zoom = async key => { await page.keyboard.press(key); return page.evaluate(() => { const el = document.getElementById("diagramZoom"); return Number(/(\d+)%/.exec(el.textContent)[1]); }); };
  assert.equal(await zoom("+"), 125);
  assert.equal(await zoom("="), 156);
  assert.equal(await zoom("-"), 125);
  assert.equal(await zoom("0"), 100);
  for (const _ of [1, 2, 3]) await zoom("+");
  assert.equal(await zoom("+"), 244);
  const scrollOf = () => page.evaluate(() => { const s = document.getElementById("diagramStage"); return [s.scrollLeft, s.scrollTop]; });
  const [x, y] = await scrollOf();
  for (const [key, expected] of [["ArrowRight", [x + 40, y]], ["ArrowDown", [x + 40, y + 40]], ["ArrowLeft", [x, y + 40]], ["ArrowUp", [x, y]], ["Home", [0, 0]]]) {
    await page.keyboard.press(key);
    assert.deepEqual((await scrollOf()).map(Math.round), expected.map(Math.round), key);
  }
  // Ctrl with + or - is the browser's own zoom: in the dialog it zooms the drawing instead
  assert.equal(await zoom("Control+="), 305);
  assert.equal(await zoom("Control+-"), 244);
  assert.equal(await page.evaluate(() => visualViewport.scale), 1);
  await page.keyboard.press("Escape");
  assert.equal(await page.evaluate(() => document.getElementById("diagramDialog").open), false);
});

test("the page never zooms or scrolls: Ctrl+wheel over the heading or the backdrop zooms the drawing about its middle", async t => {
  const page = await opened(t, { width: 1240, height: 900 });
  const box = await page.locator("#diagramTitle").boundingBox();
  await ctrlWheel(page, box.x + 10, box.y + box.height / 2, -100);
  await zoomTo(page, 125);
  await ctrlWheel(page, 4, 4, -100);
  await zoomTo(page, 156);
  await page.keyboard.press("Control+=");
  await zoomTo(page, 195);
  const s = await look(page);
  assert.deepEqual(await page.evaluate(() => wheels.map(w => w.prevented)), [true, true]);
  assert.deepEqual(await page.evaluate(() => keys.filter(k => k.ctrl && k.key === "=").map(k => k.prevented)), [true], "Ctrl+= does not zoom the page");
  pageStill(s);
});

test("closing and opening again starts fitted, and a zoomed session leaves the answer's drawing and its SVG download as they were", async t => {
  const page = await opened(t);
  const read = async download => { const chunks = []; for await (const chunk of await download.createReadStream()) chunks.push(chunk); return Buffer.concat(chunks); };
  const svgBytes = async () => { const [file] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "SVG" }).click()]); return read(file); };
  await page.keyboard.press("Escape");
  const answer = () => page.evaluate(() => document.querySelector(".diagram-view svg").outerHTML);
  const [markup, bytes] = [await answer(), await svgBytes()];
  await page.getByRole("button", { name: "View larger" }).click();
  for (let i = 0; i < 5; i++) await page.keyboard.press("+");
  const zoomed = await look(page);
  await page.mouse.move(zoomed.view.left + 100, zoomed.view.top + 100);
  await page.mouse.down();
  await page.mouse.move(zoomed.view.left + 20, zoomed.view.top + 40, { steps: 4 });
  await page.mouse.up();
  await page.keyboard.press("Escape");
  assert.equal(await answer(), markup, "the drawing in the answer is untouched");
  assert.ok((await svgBytes()).equals(bytes), "the SVG download is byte for byte the same");
  await page.getByRole("button", { name: "View larger" }).click();
  const again = await look(page);
  assert.equal(again.zoom, 100);
  assert.deepEqual([again.scroll, again.scrollMax], [[0, 0], [0, 0]]);
  near(again.width, fittedWidth(again), 1, "fitted again");

  // closed with Escape in the middle of a drag, it opens to a drag that is a drag again, not half of a pinch
  await page.mouse.move(again.view.left + 60, again.view.top + 60);
  await page.mouse.down();
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await page.getByRole("button", { name: "View larger" }).click();
  for (let i = 0; i < 6; i++) await page.keyboard.press("+");
  const before = await look(page), p = { x: before.view.left + before.view.width / 2, y: before.view.top + before.view.height / 2 };
  await page.mouse.move(p.x, p.y);
  await page.mouse.down();
  await page.mouse.move(p.x - 30, p.y - 20, { steps: 3 });
  await page.mouse.up();
  const after = await look(page);
  assert.deepEqual([after.zoom, ...after.scroll.map(Math.round)], [before.zoom, Math.round(before.scroll[0] + 30), Math.round(before.scroll[1] + 20)]);
});

test("a panel resized while the dialog is open fits the drawing to the new stage and keeps the zoom", async t => {
  const page = await opened(t);
  // the window's resize event comes with the next frame
  const frames = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  await page.setViewportSize({ width: 560, height: 700 });
  await frames();
  const fitted = await look(page);
  assert.equal(fitted.zoom, 100);
  near(fitted.width, fittedWidth(fitted), 1, "fitted to the new stage");
  assert.deepEqual(fitted.scrollMax, [0, 0]);
  for (let i = 0; i < 2; i++) await page.keyboard.press("+");
  await page.setViewportSize({ width: 900, height: 820 });
  await frames();
  const zoomed = await look(page);
  assert.equal(zoomed.zoom, 156);
  near(zoomed.width, fittedWidth(zoomed) * STEP ** 2, 1, "the new fitted width times the same zoom");
});

test("with reduced motion a zoom lands at once: nothing animates the drawing's size", async t => {
  const page = await opened(t, { motion: "reduce" });
  const result = await page.evaluate(() => {
    const svg = document.querySelector("#diagramStage svg"), before = svg.getBoundingClientRect().width;
    [...document.querySelectorAll("#diagramDialog button")].find(b => b.getAttribute("aria-label") === "Zoom in").click();
    return { ratio: svg.getBoundingClientRect().width / before, transition: getComputedStyle(svg).transitionDuration, stage: getComputedStyle(document.getElementById("diagramStage")).scrollBehavior };
  });
  near(result.ratio, STEP, 0.001, "the size is final in the same frame");
  assert.deepEqual([result.transition, result.stage], ["0s", "auto"]);
});

for (const [width, height] of [[380, 800], [1240, 900]]) for (const theme of ["light", "dark"]) test(`at ${width}px, ${theme}: the controls have names, the size of the dialog's buttons, and overlap nothing`, async t => {
  const page = await opened(t, { width, height, theme });
  for (let i = 0; i < 3; i++) await page.keyboard.press("+");
  const boxes = await page.evaluate(() => {
    const dialog = document.getElementById("diagramDialog"), rect = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    const named = name => [...dialog.querySelectorAll("button")].find(b => (b.getAttribute("aria-label") || b.textContent.trim()) === name);
    return { controls: Object.fromEntries(["Zoom out", "Zoom in", "Fit"].map(name => [name, rect(named(name))]).concat([["readout", rect(document.getElementById("diagramZoom"))]])),
      close: rect(named("Close")), stage: rect(document.getElementById("diagramStage")), dialog: rect(dialog), viewport: [innerWidth, innerHeight] };
  });
  for (const name of ["Zoom out", "Zoom in", "Fit"]) assert.equal(await page.getByRole("button", { name, exact: true }).count(), 1, `one button named ${name}`);
  const overlap = (a, b) => Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const entries = Object.entries(boxes.controls);
  for (const [i, [name, box]] of entries.entries()) {
    for (const [other, otherBox] of entries.slice(i + 1)) assert.equal(overlap(box, otherBox), 0, `${name} and ${other}`);
    assert.equal(overlap(box, boxes.close), 0, `${name} and Close`);
    assert.equal(overlap(box, boxes.stage), 0, `${name} and the drawing`);
    assert.ok(box.left >= boxes.dialog.left && box.right <= boxes.dialog.right && box.top >= boxes.dialog.top, `${name} inside the dialog`);
    if (name !== "readout") assert.ok(box.bottom - box.top >= boxes.close.bottom - boxes.close.top - 0.5 && box.right - box.left >= boxes.close.bottom - boxes.close.top - 0.5, `${name} is at least as large as Close is tall: ${box.right - box.left}x${box.bottom - box.top}`);
  }
  assert.ok(boxes.dialog.bottom <= boxes.viewport[1] && boxes.dialog.right <= boxes.viewport[0], "the dialog fits the window");
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document.getElementById("diagramDialog"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
});

// A wide drawing opened in a narrow panel has room above and below it, and stays centred that way until it is taller than the stage,
// so the first notches cannot hold the pointer's point up and down. The point the pointer was over when the run of notches began is
// the one held: once the drawing can scroll that way it is brought back under the pointer, as far as the scroll range goes. "Monday
// briefing" is the top node: at the limit it is across where the pointer is, and at the top of the view, which cannot scroll further up.
test("at 380px a run of Ctrl+wheel notches from fitted keeps the node the pointer began on in view", async t => {
  const page = await opened(t);
  const node = () => page.evaluate(() => {
    const r = [...document.querySelectorAll("#diagramStage svg .node")].find(n => n.textContent.includes("Monday briefing")).getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom };
  });
  const start = await node();
  for (let notch = 0; notch < 14; notch++) await ctrlWheel(page, start.x, start.y, -100);
  await page.waitForFunction(() => document.getElementById("btnZoomIn").getAttribute("aria-disabled") === "true");
  const s = await look(page), end = await node();
  assert.ok(s.scrollMax[0] > 0 && s.scrollMax[1] > 0, "at the limit the drawing overflows both ways");
  // the pointer is on a whole pixel, which at the fitted size is zoom pixels of the drawing at the limit
  const within = s.zoom / 100 + 1;
  near(end.x, start.x, within, "the node is across where the pointer is");
  assert.ok(end.top >= s.view.top - 1 && end.bottom <= s.view.top + s.view.height + 1, `the node is in view: ${end.top} to ${end.bottom} in ${s.view.top} to ${s.view.top + s.view.height}`);
  assert.ok(Math.abs(end.y - start.y) <= within || s.scroll[1] === 0, "it is under the pointer, or the view is as far up as it goes");
});
