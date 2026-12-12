"use strict";

// ---------- visual blocks: charts ----------
// The charts a card draws from numbers alone (visual-blocks.js holds the other blocks): a line of up to eight series over its labels, a
// scatter of things placed by two measures, and bars or columns of several series grouped by label. A line and a scatter are SVG that KW
// draws: every coordinate is a number worked out here and written with one decimal, every class one of this file's, and a model's string
// only ever the text of a text element. In the panel the plot reads out the values under a pointer, a tap or the arrow keys, the legend
// shows and hides a series, and a Values table holds every number. Drawn static (an exported page, print, a card still streaming) a chart
// holds no control and no listener: every series shows and the table stands open. Grouped bars print every value and need none of that.
const VISUAL_TONE_MARK = { good: "✓ ", bad: "✗ ", warn: "⚠ " }; // as a note marks its tone in Markdown

// an SVG element of a chart, its number attributes written with one decimal
const visualSvg = (tag, className, attrs = {}, text) => {
  const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
  if (className) el.setAttribute("class", className);
  for (const [name, value] of Object.entries(attrs)) el.setAttribute(name, typeof value === "number" ? value.toFixed(1) : value);
  if (text !== undefined) el.textContent = text;
  return el;
};
let visualCanvas;
// a text's metrics in a font: its width, and the font's height above and below the baseline, as an SVG text element's box has them
const visualMeasure = (text, font) => { visualCanvas ??= document.createElement("canvas").getContext("2d"); visualCanvas.font = font; return visualCanvas.measureText(text); };
// a text cut with an ellipsis to fit room px
const visualFit = (text, room, font) => {
  if (visualMeasure(text, font).width <= room) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) { const mid = Math.ceil((lo + hi) / 2); if (visualMeasure(text.slice(0, mid) + "…", font).width <= room) lo = mid; else hi = mid - 1; }
  return text.slice(0, lo).trimEnd() + "…";
};

// The ticks of a value axis. It takes in 0 unless every value lies on one side of it and the nearest is at least half the farthest (179 to
// 188 goes without, 5 to 40 with); one value v spans v - |v| to v + |v|, -1 to 1 for 0. The step is the smallest of 1, 2, 2.5, 5 and 10
// times 10^⌊log10(range / 5)⌋ that spans the range in at most 5 intervals, or 20 times when a range straddles their multiples, and the
// ticks stop at 7 whatever happens. A gap, or a size past 1e15, is no value.
function visualTicks(given) {
  const values = given.filter(v => Number.isFinite(v) && Math.abs(v) <= 1e15), ticks = [];
  if (!values.length) values.push(0);
  let lo = Math.min(...values), hi = Math.max(...values);
  if (lo > 0 ? lo < hi / 2 : hi < 0 && hi > lo / 2) [lo, hi] = [Math.min(lo, 0), Math.max(hi, 0)];
  if (lo === hi) [lo, hi] = [lo - (Math.abs(lo) || 1), hi + (Math.abs(hi) || 1)];
  const unit = 10 ** Math.floor(Math.log10((hi - lo) / 5)), step = [1, 2, 2.5, 5, 10, 20].map(m => m * unit).find(s => Math.ceil(hi / s - 1e-9) - Math.floor(lo / s + 1e-9) <= 5);
  for (let k = Math.floor(lo / step + 1e-9), last = Math.ceil(hi / step - 1e-9); k <= last && ticks.length < 7; k++) ticks.push(Number((k * step).toPrecision(12)));
  return ticks;
}
// Ticks as text: as many decimals as the step has (none for 50, one for 2.5, two for 0.25), a minus sign for a negative one, from 10,000 up
// in K, M, B or T, and past 6 decimals a power of ten (2e−8)
function visualTickTexts(ticks) {
  const top = Math.max(...ticks.map(Math.abs)), power = top >= 1e4 ? Math.min(4, Math.floor(Math.log10(top) / 3)) : 0, unit = 1000 ** power;
  const [digits, exponent] = Number(((ticks[1] - ticks[0]) / unit).toPrecision(6)).toExponential().split("e"), decimals = Math.max(0, (digits.split(".")[1]?.length ?? 0) - exponent);
  return ticks.map(v => (v ? String(Number((v / unit).toFixed(decimals))).replace("-", "−") + ["", "K", "M", "B", "T"][power] : "0"));
}

// A series' marker centred on x, y, size px across: a circle, a square, a triangle or a diamond for series 1 to 4, the same hollow for 5
// to 8, so that a series is told by its shape as well as its colour
const visualMarker = (k, x, y, size, on = "") => {
  const r = size / 2, className = `vis-mark vis-s-${k + 1}${k > 3 ? " vis-hollow" : ""}${on}`;
  const corners = [null, [[-0.9, -0.9], [0.9, -0.9], [0.9, 0.9], [-0.9, 0.9]], [[0, -1], [1.1, 1], [-1.1, 1]], [[0, -1.2], [1.2, 0], [0, 1.2], [-1.2, 0]]][k % 4];
  return corners ? visualSvg("polygon", className, { points: corners.map(([dx, dy]) => `${(x + dx * r).toFixed(1)},${(y + dy * r).toFixed(1)}`).join(" ") }) : visualSvg("circle", className, { cx: x, cy: y, r });
};

// A chart's SVG at width W with its value axis: 0.45 W high, from 180 to 320 px, a gridline and a tick text per tick (the one at 0 the zero
// line), and the plot's box inside the room the tick texts and the labels under it take, in the chart's text size
function visualFrame(W, ticks, size, font, right) {
  const H = Math.min(320, Math.max(180, Math.round(W * 0.45))), texts = visualTickTexts(ticks), left = Math.ceil(Math.max(...texts.map(text => visualMeasure(text, font).width))) + 10;
  const top = size * 0.75, ph = H - top - size * 2, pw = W - left - right, y = v => top + ph - (v - ticks[0]) / (ticks.at(-1) - ticks[0]) * ph;
  const svg = visualSvg("svg", "", { viewBox: `0 0 ${W} ${H}`, "aria-hidden": "true" });
  ticks.forEach((v, i) => svg.append(visualSvg("line", v === 0 ? "vis-grid vis-zero" : "vis-grid", { x1: left, x2: W - right, y1: y(v), y2: y(v) }),
    visualSvg("text", "vis-tick", { x: left - 6, y: y(v) + size / 3, "text-anchor": "end" }, texts[i])));
  return { svg, H, left, top, pw, ph, y };
}
// Texts under the plot at evenly spaced positions xs, each centred on its position or held to the edge of the drawing it would cross: the
// last, and every k-th, k the positions the widest text needs, that keeps 8 px from the one before it and from the last
function visualAxisX(svg, xs, texts, y, W, font) {
  const widths = texts.map(text => visualMeasure(text, font).width), k = Math.max(1, Math.ceil((Math.max(...widths) + 8) / (xs.length > 1 ? xs[1] - xs[0] : W)));
  const place = i => { const edge = xs[i] - widths[i] / 2 < 0 ? "start" : xs[i] + widths[i] / 2 > W ? "end" : "middle", x0 = edge === "start" ? 0 : edge === "end" ? W - widths[i] : xs[i] - widths[i] / 2; return { i, edge, x0, x1: x0 + widths[i] }; };
  const last = place(xs.length - 1), shown = [];
  for (let i = 0; i < xs.length - 1; i += k) { const at = place(i); if (at.x1 + 8 <= last.x0 && !(shown.at(-1)?.x1 + 8 > at.x0)) shown.push(at); }
  for (const { i, edge } of [...shown, last]) svg.append(visualSvg("text", "vis-tick vis-tick-x", { x: edge === "start" ? 0 : edge === "end" ? W : xs[i], y, "text-anchor": edge }, texts[i]));
}

// A line's plot: the value axis of the series shown, a path per series straight from value to value and broken at its gaps, markers where
// there are 24 positions or fewer (and on a value standing alone between gaps), and the labels under it, shortened to a third of the plot.
// show(i) puts the crosshair and the filled markers at position i; pick(x) is the position nearest x.
function visualLinePlot(b, shown, W, size, font) {
  const n = b.labels.length, { svg, H, left, top, pw, ph, y } = visualFrame(W, visualTicks(b.series.flatMap((s, k) => (shown[k] ? s.values : []))), size, font, 10);
  const x = i => left + (n > 1 ? i * pw / (n - 1) : pw / 2);
  visualAxisX(svg, b.labels.map((_, i) => x(i)), b.labels.map(label => visualFit(label, Math.max(40, pw / 3), font)), H - size / 2, W, font);
  b.series.forEach((s, k) => {
    const at = i => Number.isFinite(s.values[i]), d = s.values.map((v, i) => (at(i) ? `${at(i - 1) ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}` : "")).join("");
    if (!shown[k] || !d) return;
    svg.append(visualSvg("path", `vis-line vis-s-${k + 1}`, { d }), ...s.values.flatMap((v, i) => (at(i) && (n <= 24 || !(at(i - 1) || at(i + 1))) ? [visualMarker(k, x(i), y(v), 6)] : [])));
  });
  let on = [];
  return { svg, pick: px => Math.max(0, Math.min(n - 1, Math.round(n > 1 ? (px - left) * (n - 1) / pw : 0))), show: i => {
    on.forEach(node => node.remove());
    on = [visualSvg("line", "vis-cross", { x1: x(i), x2: x(i), y1: top, y2: top + ph }), ...b.series.flatMap((s, k) => (shown[k] && Number.isFinite(s.values[i]) ? [visualMarker(k, x(i), y(s.values[i]), 9, " vis-on")] : []))];
    svg.append(...on);
  } };
}

// A scatter's plot: both axes by the value axis rule with gridlines both ways, a point per item (a toned one in its tone's colour, the others
// dim beside it), and the labels, the toned ones first, each at the first of right, left, above and below its point whose box stays inside
// the plot and the room above it and meets no label placed before and no other point. A label with no such place is left out; its point
// is still read by pointer, keys and the Values table. show(i) rings point i; pick(x, y) is the point nearest x, y within 30 px, or -1.
function visualScatterPlot(b, shown, W, size, font) {
  const xt = visualTicks(b.items.map(p => p.xNum)), { svg, H, left, top, pw, ph, y } = visualFrame(W, visualTicks(b.items.map(p => p.yNum)), size, font, 12);
  const x = v => left + (v - xt[0]) / (xt.at(-1) - xt[0]) * pw, points = b.items.map(p => [x(p.xNum), y(p.yNum)]), toned = b.items.some(p => p.tone);
  const dot = (i, r, on = "") => visualToned(visualSvg("circle", "vis-pt" + (toned && !b.items[i].tone ? " vis-pt-dim" : "") + on, { cx: points[i][0], cy: points[i][1], r }), b.items[i].tone);
  const boxes = points.map(([px, py]) => [px - 5, py - 5, px + 5, py + 5]), meets = (p, q) => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];
  svg.append(...xt.map(v => visualSvg("line", "vis-grid", { x1: x(v), x2: x(v), y1: top, y2: top + ph })), ...points.map((_, i) => dot(i, 4.5)));
  visualAxisX(svg, xt.map(x), visualTickTexts(xt), H - size / 2, W, font);
  [...b.items.keys()].sort((p, q) => !b.items[p].tone - !b.items[q].tone).forEach(i => {
    const p = b.items[i], text = visualFit((VISUAL_TONE_MARK[p.tone] ?? "") + p.label, Math.max(60, pw / 3), font), { width: w, fontBoundingBoxAscent: up, fontBoundingBoxDescent: down } = visualMeasure(text, font), [px, py] = points[i];
    const place = [[px + 7, py + (up - down) / 2, "start", px + 7], [px - 7, py + (up - down) / 2, "end", px - 7 - w], [px, py - 7 - down, "middle", px - w / 2], [px, py + 7 + up, "middle", px - w / 2]]
      .map(([tx, base, anchor, x0]) => [tx, base, anchor, [x0, base - up, x0 + w, base + down]])
      .find(([, , , box]) => box[0] >= left && box[2] <= W && box[1] >= 0 && box[3] <= top + ph && !boxes.some((other, j) => j !== i && meets(box, other)));
    if (!place) return;
    boxes.push(place[3]);
    svg.append(visualSvg("text", "vis-pt-label", { x: place[0], y: place[1], "text-anchor": place[2] }, text));
  });
  let on = null;
  return { svg, pick: (px, py) => points.reduce(([best, near], [qx, qy], i) => ((qx - px) ** 2 + (qy - py) ** 2 < near ? [i, (qx - px) ** 2 + (qy - py) ** 2] : [best, near]), [-1, 900])[0],
    show: i => { on?.remove(); on = i < 0 ? null : svg.appendChild(dot(i, 6, " vis-on")); } };
}

let visualSizes;
// one observer for every chart in the panel: a chart whose box changes is drawn again (kwDraw), at most once a frame, and one no longer on
// the page is let go
const visualObserve = el => (visualSizes ??= new ResizeObserver(entries => { for (const { target } of entries) if (target.isConnected) target.kwDraw(); else visualSizes.unobserve(target); })).observe(el);
// A line or a scatter: its title, a line's legend, the at-line that says where the reader is, the y title, the plot, the x title and the
// Values table. Live, the plot is drawn once it has a width, and again when the width or the text size changes; the legend's buttons show
// and hide a series and the value axis follows the ones shown, but the last one shown stays. What is picked and hidden lives in this
// element alone.
function visualChartEl(b, { live, width }, scatter) {
  const n = scatter ? b.items.length : b.labels.length, shown = b.series.map(() => true), rest = scatter ? -1 : n - 1, many = n === 1 ? "1 point" : `${n} points`;
  const root = visualHold("div", "vis-chart" + (!scatter && n > 24 ? " vis-dense" : ""), b.title && footEl("p", "vis-chart-title", b.title));
  const at = footEl("p", "vis-chart-at"), plot = footEl("div", "vis-chart-plot"), said = footEl("p", "vis-sr"), name = [b.title || (scatter ? "" : b.y),
    scatter ? `${many}, ${b.y} by ${b.x}` : `${b.series.map(s => s.label).join(", ")}, ${b.labels[0]}${n > 1 ? " to " + b.labels.at(-1) : ""}`].filter(Boolean).join(". ");
  plot.setAttribute("role", "group");
  plot.setAttribute("aria-label", `${scatter ? "Scatter" : "Line"} chart: ${name}.${live ? " Arrow keys read the values." : ""}`);
  const keys = scatter ? [] : b.series.map((s, k) => {
    const key = footEl(live && b.series.length > 1 ? "button" : "span", "vis-chart-key"), value = footEl("span", "vis-num");
    const mark = visualSvg("svg", "vis-key-mark", { viewBox: "0 0 24 12", "aria-hidden": "true" });
    mark.append(visualSvg("line", `vis-line vis-s-${k + 1}`, { x1: 1, x2: 23, y1: 6, y2: 6 }), visualMarker(k, 12, 6, 7));
    value.setAttribute("aria-hidden", "true");
    key.append(mark, footEl("span", "vis-key-label", s.label), ...(live ? [value] : []));
    if (key.localName !== "button") return key;
    key.type = "button";
    key.setAttribute("aria-pressed", "true");
    key.addEventListener("click", () => {
      if (shown[k] && shown.filter(Boolean).length === 1) return;
      shown[k] = !shown[k];
      key.setAttribute("aria-pressed", shown[k]);
      draw();
    });
    return key;
  });
  const point = p => `${VISUAL_TONE_MARK[p.tone] ?? ""}${p.label}: ${b.x} ${p.xText}, ${b.y} ${p.yText}`;
  const reading = i => (scatter ? (i < 0 ? many : point(b.items[i])) : `${b.labels[i]}: ` + b.series.filter((_, k) => shown[k]).map(s => `${s.label} ${s.texts[i] || "no value"}`).join(", "));
  let on = rest, drawing = null, drawn = "";
  const select = (i, say) => {
    on = i;
    at.textContent = scatter ? reading(i) : b.labels[i];
    keys.forEach((key, k) => { key.querySelector(".vis-num").textContent = b.series[k].texts[i] || "–"; });
    drawing?.show(i);
    if (say) said.textContent = reading(i);
  };
  const draw = () => {
    const style = live && getComputedStyle(plot), size = (live ? parseFloat(style.fontSize) : 16) * 0.75, font = `${size}px ${live ? style.fontFamily : '"Source Sans 3", sans-serif'}`;
    drawing = (scatter ? visualScatterPlot : visualLinePlot)(b, shown, Math.round(live ? plot.clientWidth : width || 640), size, font);
    plot.replaceChildren(drawing.svg);
    if (live) select(on, false);
  };
  const values = visualHold("details", "vis-values", footEl("summary", "", "Values"), VISUAL_BLOCKS.matrix.draw(scatter
    ? { columns: [b.x, b.y], rows: b.items.map(p => ({ label: (VISUAL_TONE_MARK[p.tone] ?? "") + p.label, cells: [p.xText, p.yText].map(text => ({ text, state: "", num: NaN })) })) }
    : { columns: b.series.map(s => s.label), rows: b.labels.map((label, i) => ({ label, cells: b.series.map(s => ({ text: s.texts[i] || "–", state: "", num: NaN })) })) }, { live }));
  values.open = !live;
  root.append(...(keys.length ? [visualHold("ul", "vis-chart-keys", ...keys.map(key => visualHold("li", "", key)))] : []), ...(live ? [at] : []), ...(b.y ? [footEl("p", "vis-chart-y", b.y)] : []),
    plot, ...(b.x ? [footEl("p", "vis-chart-x", b.x)] : []), ...(live ? [said] : []), values);
  if (!live) { draw(); return root; }
  said.setAttribute("aria-live", "polite");
  plot.tabIndex = 0;
  select(rest, false);
  const near = e => { const box = plot.getBoundingClientRect(); return drawing ? drawing.pick(e.clientX - box.left, e.clientY - box.top) : on; };
  plot.addEventListener("pointermove", e => { const i = near(e); if (i !== on) select(i, false); });
  plot.addEventListener("pointerdown", e => select(near(e), false));
  plot.addEventListener("pointerleave", e => { if (e.pointerType !== "touch") select(rest, false); }); // a tap's pick stays after the finger lifts
  plot.addEventListener("focus", () => { said.textContent = reading(on); });
  plot.addEventListener("keydown", e => {
    const order = scatter ? [...b.items.keys()].sort((p, q) => b.items[p].xNum - b.items[q].xNum || b.items[p].yNum - b.items[q].yNum) : [...Array(n).keys()], from = order.indexOf(on);
    const next = { ArrowLeft: Math.max(0, from - 1), ArrowRight: Math.min(n - 1, from + 1), Home: 0, End: n - 1 }[e.key];
    if (next === undefined && (e.key !== "Escape" || on === rest)) return;
    e.preventDefault();
    select(next === undefined ? rest : order[next], true);
  });
  root.kwDraw = () => {
    const style = getComputedStyle(plot), key = `${plot.clientWidth} ${style.fontSize} ${style.fontFamily}`;
    if (!plot.clientWidth || key === drawn) return;
    drawn = key;
    draw();
    if (document.fonts.status !== "loaded") document.fonts.ready.then(() => { drawn = ""; if (root.isConnected) root.kwDraw(); }); // measured in a font still loading
  };
  visualObserve(root);
  return root;
}

// Grouped bars, bars or columns with series: a legend of the series, then each label's bars, a row per series of its name, a fill on a
// track and the value as written. The scale is a bars block's (visualScale) over the values at or above 0; a value below 0 runs left from a
// zero mark placed as far along as the largest one below 0 needs. Columns with no value below 0 stand upright on one baseline where every
// bar has room for its value, the value over the bar and the label under its group, a series told by its fill's hatching as by its colour.
function visualGroups(b, { live, width }) {
  const below = Math.max(0, ...b.series.flatMap(s => s.values).filter(Number.isFinite).map(v => -v));
  const whole = visualScale({ max: b.max, items: b.series.flatMap(s => s.values.map((num, i) => ({ num, value: s.texts[i] }))).filter(i => i.num >= 0) }) + below, zero = visualShare(below, whole);
  const legend = visualHold("ul", "vis-chart-keys", ...b.series.map((s, k) => { const swatch = footEl("span", "vis-swatch vis-s-" + (k + 1)); swatch.setAttribute("aria-hidden", "true"); return visualHold("li", "vis-chart-key", swatch, footEl("span", "", s.label)); }));
  const root = visualHold("div", "vis-grouped", b.title && footEl("p", "vis-chart-title", b.title), legend, b.y && footEl("p", "vis-chart-y", b.y), visualHold("ul", "vis-groups", ...b.labels.map((label, i) =>
    visualHold("li", "vis-group", footEl("p", "vis-group-label", label), visualHold("ul", "vis-gbars", ...b.series.map((s, k) => {
      const v = s.values[i], w = Number.isFinite(v) ? visualShare(Math.abs(v), whole) : 0, track = visualHold("span", "vis-track", w && footEl("span", `vis-fill vis-x-${v < 0 ? zero - w : zero} vis-w-${w}`), below && footEl("span", "vis-zero vis-x-" + zero));
      track.setAttribute("aria-hidden", "true");
      return visualHold("li", `vis-gbar vis-s-${k + 1} vis-p-${w}`, footEl("span", "vis-gname", s.label), track, footEl("span", "vis-num", s.texts[i] || "–"));
    }))))));
  if (b.type !== "columns" || below) return root;
  // a bar is as wide as its widest value, 18 px at least, with 3 px between bars and 16 between groups
  const fits = (W, font) => W >= b.labels.length * (b.series.length * (Math.max(18, ...b.series.flatMap(s => s.texts).map(text => visualMeasure(text, font).width)) + 5) + 16);
  const stand = up => { root.classList.toggle("vis-upright", up); root.querySelectorAll(".vis-gname").forEach(name => name.classList.toggle("vis-sr", up)); }; // a bar's name is read, not shown
  if (!live) { stand(fits(width || 640, '13px "Source Sans 3", sans-serif')); return root; }
  root.kwDraw = () => { const style = getComputedStyle(root); stand(fits(root.clientWidth, `${parseFloat(style.fontSize) * 0.8125}px ${style.fontFamily}`)); };
  visualObserve(root);
  return root;
}
// a line's or grouped bars' Markdown: the title, the y in italics, then a row per label of each series' value as written
const visualSeriesMd = b => [b.title && `**${b.title}**`, b.y && `*${b.y}*`, visualTable([b.x, ...b.series.map(s => s.label)], b.labels.map((label, i) => [label, ...b.series.map(s => s.texts[i])]))].filter(Boolean).join("\n\n");

VISUAL_BLOCKS.line = { has: visualSeries, draw: (b, opts) => visualChartEl(b, opts, false), md: visualSeriesMd };
VISUAL_BLOCKS.scatter = { has: b => b.items.length, draw: (b, opts) => visualChartEl(b, opts, true),
  md: b => [b.title && `**${b.title}**`, visualTable(["", b.x, b.y], b.items.map(p => [(VISUAL_TONE_MARK[p.tone] ?? "") + p.label, p.xText, p.yText]))].filter(Boolean).join("\n\n") };
