"use strict";

// ---------- diagrams ----------
// A closed ```mermaid fence, or a table's chart, becomes a drawing. Mermaid (about 6 MB in 100 files, each diagram type
// in its own chunk) loads on the first one, draws
// with securityLevel "strict" and plain SVG text labels, and the result passes DOMPurify plus a filter that drops every
// reference to something outside the document, so a diagram cannot fetch anything or run anything. Drawings are cached
// per theme; a theme change redraws the ones on screen.
const diagramCache = new Map();
let drawing = Promise.resolve(), diagramCount = 0, svgPurifier, themeWatched = false, diagramFont, diagramScratch;
const cssVar = name => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const EXTERNAL_URL = /url\(\s*(?!["']?#)/i;
const DIAGRAM_FONT = '"Source Sans 3", sans-serif';
// Mermaid's own front matter: an indent of spaces, ---, the body, --- on a line of its own and any whitespace; one block or several
const FRONT_MATTER = /^[^\S\r\n]*(?:---[\s\S]*?[\r\n][^\S\r\n]*---\s*(?:[\r\n]|$))+/;
// Mermaid draws on the panel's own thread: a mind map of 2,350 nodes held it for five seconds. What a drawing takes follows its kind
// and its parts: its lines, the statements ; and & put on one line, what a kind sets side by side on a line (a flowchart's chained
// edges, a timeline's events, an xychart's values, a block diagram's blocks), and its text, every 60 characters one more part. Measured
// in Chrome, a part took up to 2.7 ms in a mind map, 2 in a kanban board, 1 in an ER diagram, 0.7 in a flowchart, 0.2 in a sequence
// diagram and 0.15 in a gantt chart. A diagram of more parts than its kind draws in about 250 ms, or longer than DIAGRAM_MAX_CHARS, is not
// drawn. A mind map may be as large as the largest Studio asks for (7 branches of 4 children with 3 notes each, every label four words:
// about 350 ms), and a kind not measured gets the fewest parts.
const DIAGRAM_MAX_PARTS = { mindmap: 175, timeline: 235, flowchart: 290, graph: 290, stateDiagram: 290, classDiagram: 250, erDiagram: 215, gitGraph: 450, sequenceDiagram: 830, journey: 600, sankey: 600, gantt: 1600, xychart: 1350, quadrantChart: 1150, pie: 1600, kanban: 125, block: 180 };
const DIAGRAM_PARTS = { flowchart: /[\n;&]|--|==|-\./, graph: /[\n;&]|--|==|-\./, timeline: /[\n;&:]/, xychart: /[\n;&,]/, block: /\s+/ };
const DIAGRAM_MAX_CHARS = 30000;

async function drawDiagram(source, theme) {
  const { default: mermaid } = await import("../../vendor/mermaid/mermaid.esm.min.mjs");
  await document.fonts.load('600 16px "Source Sans 3"');
  // Mermaid puts its drawing into the live page before it returns it, so whatever the source can make the browser fetch
  // is fetched at that point. Config blocks (frontmatter and init directives can set theme css and security), css
  // escapes and urls in style rules, and node image sources are removed from the source instead of the output.
  // A directive ends at }%% or at the end of the source (Mermaid makes the closing optional). Front matter may carry any
  // whitespace after its closing line, and front matter behind a directive heads the text once the directive is gone, so it
  // is cut again after the directives.
  // A node's @{ … } block (read as Mermaid reads it: to the first } outside double quotes), and a sequence diagram's properties of an
  // actor (to the end of the line or a ;), that name an image or an icon in any spelling YAML or JSON allows (the word itself, quoted or
  // not, or any escape) are dropped whole: the node keeps its plain shape, the actor its box.
  const imageless = part => (/\b(?:img|icon)\b|\\/i.test(part) ? "" : part);
  let safe = source
    .replace(FRONT_MATTER, "")
    .replace(/%%\{[\s\S]*?(?:\}%%|$)/g, "")
    .replace(FRONT_MATTER, "")
    .replace(/^.*\b(?:classDef|style|linkStyle)\b.*$/gim, line => line.replace(/\\|url\s*\(/gi, ""))
    .replace(/@\{(?:[^"}]|"[^"]*(?:"|$))*(?:\}|$)/g, imageless)
    .replace(/(?<=^|;)[ \t]*properties[ \t][^\n;]*/gim, imageless);
  const kind = /^(?:\s*%%.*\n)*\s*([\w-]+)/.exec(safe)?.[1], measure = document.createElement("canvas").getContext("2d"), family = kind?.replace(/-.*/, "");
  // a block's label is one part with its block, however many words it has: it counts by its length, as all text does
  const counted = family === "block" ? safe.replace(/"[^"\n]*"/g, '""') : safe;
  if (safe.length > DIAGRAM_MAX_CHARS || counted.split(DIAGRAM_PARTS[family] || /[\n;&]/).length + safe.length / 60 > (DIAGRAM_MAX_PARTS[family] ?? 100)) {
    throw new Error("it is too large to draw here.");
  }
  measure.font = "14px " + DIAGRAM_FONT;
  // a journey wraps a task name only in an HTML label, which these drawings leave out: the name gets line breaks between
  // words that keep each line inside the 150-pixel task box
  if (kind === "journey") safe = safe.replace(/^([ \t]+)([^:\n]+?)([ \t]*:[ \t]*\d)/gm, (line, indent, task, rest) => indent + task.split(/\s+/).reduce((lines, word) => {
    if (lines.length && measure.measureText(lines.at(-1) + " " + word).width <= 128) lines[lines.length - 1] += " " + word; else lines.push(word);
    return lines;
  }, []).join("<br>") + rest);
  // an xychart whose category names do not fit side by side under the bars (400 of its 480 pixels, shared out, 8 apart)
  // is drawn on its side with the names down the left, up to 12 of them; Mermaid lets them run into each other
  const names = /^xychart/.test(kind) && /^\s*x-axis[^[\n]*\[([^\]\n]*)\]/m.exec(safe)?.[1].match(/"[^"]*"|[^,\s][^,]*/g) || [];
  if (names.length && names.length <= 12 && Math.max(...names.map(name => measure.measureText(name.trim().replace(/^"|"$/g, "")).width)) > 400 / names.length - 8) {
    safe = safe.replace(/^(\s*xychart(?:-beta)?)[ \t]*$/m, "$1 horizontal");
  }
  const chart = Array.from({ length: 8 }, (_, i) => cssVar("--chart-" + (i + 1))), text = cssVar("--text"), panel = cssVar("--panel"), dim = cssVar("--dim");
  const mix = (color, share) => "#" + [1, 3, 5].map(i => Math.round(parseInt(color.slice(i, i + 2), 16) * share + parseInt(panel.slice(i, i + 2), 16) * (1 - share)).toString(16).padStart(2, "0")).join("");
  // A mind map is laid out as two tidy trees either side of its root, the classic mind map: every node gets a band as tall
  // as its subtree, children stack inside their parent's band, and branches run clockwise from the top right, so no edge
  // crosses a node. Mermaid's own layout for it (cose-bilkent, force-directed) runs edges through nodes and crowds the middle.
  mermaid.registerLayoutLoaders([{ name: "kw-mindmap", loader: async () => ({ render: async (data, svg, { insertEdge, insertEdgeLabel, insertMarkers, insertNode, positionEdgeLabel }) => {
    const group = svg.select("g"), items = new Map(), depth = new Map();
    insertMarkers(group, data.markers, data.type, data.diagramId);
    const edges = group.insert("g").attr("class", "edgePaths"), labels = group.insert("g").attr("class", "edgeLabels"), nodes = group.insert("g").attr("class", "nodes");
    // a node's level in Mermaid's data is its indentation in the source; the depth in the tree comes from the tree
    (function walk(node, level) { depth.set(String(node.id), level); node.children.forEach(child => walk(child, level + 1)); })(data.rootNode, 0);
    for (const node of data.nodes) {
      if (depth.get(node.id) > 1) node.cssClasses += " kw-leaf";
      const element = await insertNode(nodes, node, { config: data.config, dir: "LR" }), box = element.node().getBBox();
      items.set(node.id, { element, level: depth.get(node.id), w: box.width, h: box.height, kids: [] });
    }
    for (const edge of data.edges) items.get(edge.start).kids.push(items.get(edge.end));
    const gap = kids => (kids[0]?.level > 1 ? 8 : 20), height = kids => kids.reduce((sum, kid) => sum + kid.band, 0) + gap(kids) * (kids.length - 1);
    const band = item => { item.kids.forEach(band); item.band = Math.max(item.h, height(item.kids)); };
    // a column of subtrees centered on y, their near sides at x = edge, growing to the right (side 1) or to the left (-1)
    const column = (kids, edge, y, side) => {
      let top = y - height(kids) / 2;
      for (const kid of kids) {
        Object.assign(kid, { x: edge + side * kid.w / 2, y: top + kid.band / 2 });
        column(kid.kids, kid.x + side * (kid.w / 2 + 44), kid.y, side);
        top += kid.band + gap(kids);
      }
    };
    const root = [...items.values()].find(item => !item.level);
    band(root);
    // branches go right in order while their middle falls in the first half of the total height, the rest go left
    let filled = 0, split = 0;
    while (split < root.kids.length && (!split || filled + root.kids[split].band / 2 < height(root.kids) / 2)) filled += root.kids[split++].band + gap(root.kids);
    Object.assign(root, { x: 0, y: 0 });
    column(root.kids.slice(0, split), root.w / 2 + 44, 0, 1);
    column(root.kids.slice(split).reverse(), -root.w / 2 - 44, 0, -1);
    for (const item of items.values()) item.element.attr("transform", `translate(${item.x}, ${item.y})`);
    for (const edge of data.edges) {
      const from = items.get(edge.start), to = items.get(edge.end), side = Math.sign(to.x - from.x), start = from.x + side * from.w / 2, end = to.x - side * to.w / 2;
      const drawn = { ...edge, classes: edge.classes.replace(/edge-depth-\d+/, "kw-edge-" + Math.min(to.level, 3)), skipCornerFix: true,
        points: [{ x: start, y: from.y }, { x: (start + end) / 2, y: from.y }, { x: (start + end) / 2, y: to.y }, { x: end, y: to.y }] };
      await insertEdgeLabel(labels, drawn);
      positionEdgeLabel(drawn, insertEdge(edges, drawn, {}, data.type, {}, {}, data.diagramId));
    }
  } }) }]);
  mermaid.initialize({
    startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, htmlLabels: false, theme: "base", fontFamily: DIAGRAM_FONT, maxTextSize: DIAGRAM_MAX_CHARS,
    // Mermaid adds these to its own list of keys no directive or front matter may change
    secure: ["htmlLabels"],
    ...(kind === "mindmap" && { layout: "kw-mindmap" }),
    // labels wrap between words at 200 pixels; Mermaid 12 wraps flowchart and state labels at 120, which splits longer words
    flowchart: { wrappingWidth: 200 }, state: { wrappingWidth: 200 },
    // charts are drawn at a size a side panel can show at 80% (Mermaid's xychart is 700 wide, its gantt chart as wide as
    // the page, its pie legend beside the pie)
    gantt: { axisFormat: "%b %d", useWidth: 640, fontSize: 13, sectionFontSize: 13, barHeight: 24 },
    xyChart: { width: 480, height: 340 }, pie: { legendPosition: "bottom" },
    journey: { textPlacement: "tspan", taskFontFamily: DIAGRAM_FONT, titleFontFamily: DIAGRAM_FONT, titleFontSize: "20px" },
    themeVariables: {
      darkMode: theme === "dark", background: panel, fontFamily: DIAGRAM_FONT, fontSize: "14px",
      primaryColor: cssVar("--tint"), primaryTextColor: text, primaryBorderColor: cssVar("--accent"), secondaryColor: cssVar("--raised"), tertiaryColor: cssVar("--bg"),
      lineColor: dim, textColor: text, mainBkg: cssVar("--tint"), nodeBorder: cssVar("--accent"), clusterBkg: cssVar("--raised"), clusterBorder: cssVar("--border"),
      noteBkgColor: cssVar("--highlight"), noteTextColor: cssVar("--on-highlight"), edgeLabelBackground: panel,
      // the shadow under a node: Mermaid's light grey one reads as a glow on the dark theme
      dropShadow: theme === "dark" ? "drop-shadow(0 1px 2px rgba(0, 0, 0, .5))" : "drop-shadow(0 1px 2px rgba(36, 54, 47, .16))",
      pie1: chart[0], pie2: chart[1], pie3: chart[2], pie4: chart[3], pie5: chart[4], pie6: chart[5], pie7: chart[6], pie8: chart[7],
      // mindmap and timeline sections color from this scale; without it Mermaid derives near-black fills in the dark theme,
      // and white for the rule under each node (cScaleInv)
      ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => ["cScale", "cScalePeer", "cScaleInv"].map(name => [name + i, chart[i % 8]]).concat([["cScaleLabel" + i, cssVar("--chart-on")]])).flat()),
      // a mind map's root: the primary color under the primary label color, the strongest fill in the drawing
      git0: cssVar("--primary"), gitBranchLabel0: cssVar("--on-primary"),
      // a journey's people (Mermaid's own are lime and cyan, and its actorColours option adds to them instead of replacing them)
      ...Object.fromEntries(Array.from({ length: 6 }, (_, i) => ["actor" + i, chart[(i + 1) % 8]])),
      // gantt bars: plain and critical tasks in a chart color under the chart label color; active ones a tint of theirs
      // under the text color, which Mermaid also gives done tasks and labels beside a bar
      taskBkgColor: chart[0], taskBorderColor: chart[0], taskTextColor: cssVar("--chart-on"), taskTextLightColor: cssVar("--chart-on"), taskTextDarkColor: text, taskTextOutsideColor: text,
      activeTaskBkgColor: mix(chart[2], 0.3), activeTaskBorderColor: chart[2], critBkgColor: chart[5], critBorderColor: chart[5],
      doneTaskBkgColor: cssVar("--border"), doneTaskBorderColor: dim, gridColor: cssVar("--border"), sectionBkgColor: cssVar("--raised"), altSectionBkgColor: cssVar("--bg"),
      pieOpacity: "1", pieSectionTextColor: cssVar("--chart-on"), pieTitleTextColor: text, pieLegendTextColor: text, pieStrokeColor: panel, pieOuterStrokeColor: cssVar("--border"),
      xyChart: { backgroundColor: panel, titleColor: text, xAxisLabelColor: text, xAxisTitleColor: text, xAxisTickColor: dim, xAxisLineColor: dim, yAxisLabelColor: text, yAxisTitleColor: text, yAxisTickColor: dim, yAxisLineColor: dim, plotColorPalette: chart.join(",") },
    },
    // Rectangular nodes get rounded corners; journey section and task names, which Mermaid fills in their section's own
    // color or in white, the text color; a timeline's axis and connectors, which it draws in a label color (white, or
    // black on the dark theme), the line color; gantt axis dates 12 pixels instead of d3's 10. A mind map's first level
    // is filled with its branch color, deeper nodes are a tint of it with a rule in the full color, edges thin out level
    // by level, and the root's label is set larger and semibold. Mind map sections count from 0, each in chart color s + 1.
    themeCSS: [".node rect.label-container { rx: 5px; ry: 5px; }", `:is(text.journey-section, text.task) { fill: ${text}; }`, `.lineWrapper line { stroke: ${dim}; }`, ".grid .tick text { font-size: 12px; }",
      ".section-root :is(text, tspan) { font-size: 16px; font-weight: 600; }", ".kw-edge-1 { stroke-width: 4px; } .kw-edge-2 { stroke-width: 2.5px; } .kw-edge-3 { stroke-width: 1.5px; }",
      ...Array.from({ length: 11 }, (_, s) => `.section-${s}.kw-leaf :is(path, rect, circle, polygon) { fill: ${mix(chart[(s + 1) % 8], 0.16)}; } .section-${s}.kw-leaf text { fill: ${text}; } .section-${s}.kw-leaf line { stroke: ${chart[(s + 1) % 8]}; }`)].join("\n"),
  });
  // Mermaid draws in a box of its own while it measures (render's third argument), here one out of the page's flow: without it the box
  // went into the body, a full-height flex column, and took 156px from the panel for as long as a drawing took
  if (!diagramScratch) {
    diagramScratch = document.body.appendChild(Object.assign(document.createElement("div"), { className: "diagram-scratch" }));
    diagramScratch.setAttribute("aria-hidden", "true");
  }
  let { svg } = await mermaid.render("kw-diagram-" + ++diagramCount, safe, diagramScratch);
  // A number axis along the top or bottom of an xychart (a sideways chart's values, a linear x-axis) keeps every k-th label when
  // its labels would touch, as chart libraries skip tick labels (Chart.js autoSkip): Mermaid labels each of d3's up to 15 ticks
  const parsed = /^xychart/.test(kind) && new DOMParser().parseFromString(svg, "image/svg+xml");
  if (parsed && !parsed.querySelector("parsererror")) {
    for (const axis of parsed.querySelectorAll(".top-axis, .bottom-axis")) {
      const labels = [...axis.querySelectorAll(".label text")], at = labels.map(label => Number(/translate\(\s*([-\d.]+)/.exec(label.getAttribute("transform"))?.[1]));
      if (labels.length < 3 || !labels.every(label => /^[-+]?[\d.,]+%?$/.test(label.textContent.trim()))) continue;
      const every = Math.ceil((Math.max(...labels.map(label => measure.measureText(label.textContent).width)) + 8) / Math.abs(at[1] - at[0]));
      labels.forEach((label, i) => i % every && label.remove());
    }
    svg = new XMLSerializer().serializeToString(parsed);
  }
  if (!svgPurifier) {
    svgPurifier = DOMPurify(window);
    // anything that points outside the drawing is dropped: remote urls in attributes and style rules, links, imports
    svgPurifier.addHook("uponSanitizeAttribute", (node, event) => {
      if (EXTERNAL_URL.test(event.attrValue) || (/^(xlink:)?href$/.test(event.attrName) && !event.attrValue.startsWith("#"))) event.keepAttr = false;
    });
    svgPurifier.addHook("uponSanitizeElement", node => {
      if (node.nodeName.toLowerCase() === "style") node.textContent = node.textContent.replace(/@import[^;]*;?/gi, "").replace(new RegExp(EXTERNAL_URL.source + "[^)]*\\)", "gi"), "none");
    });
  }
  return svgPurifier.sanitize(svg, { USE_PROFILES: { svg: true, svgFilters: true }, FORBID_TAGS: ["a", "image", "use", "foreignObject", "script", "animate", "set"] });
}

// A drawing shrinks with its figure down to 80% of its size, where 14-pixel labels are still 11 pixels; past that it keeps
// that scale and scrolls inside the figure. It opens at its middle, where a mind map's root and a top-down flowchart's
// start sit, unless it reads from the left (a sequence, timeline, gantt chart, journey, xychart with its labels on the
// left, or left-to-right flowchart). A region that scrolls takes the keyboard.
const diagramScroll = (view, source) => {
  const svg = view.querySelector("svg");
  svg.style.minWidth = Math.round(svg.viewBox.baseVal.width * 0.8) + "px";
  if (view.scrollWidth <= view.clientWidth) return view.removeAttribute("tabindex");
  view.tabIndex = 0;
  if (!/^(?:\s*%%.*\n)*\s*(?:sequenceDiagram|timeline|gantt|journey|xychart|(?:flowchart|graph)\s+LR)\b/.test(source)) view.scrollLeft = (view.scrollWidth - view.clientWidth) / 2;
};

// drawings queue one after another because Mermaid keeps a single global configuration
function renderDiagram(source) {
  const theme = document.documentElement.dataset.theme || "light", key = theme + "\0" + source;
  if (!diagramCache.has(key)) {
    const turn = drawing.then(() => drawDiagram(source, theme));
    drawing = turn.catch(() => {});
    diagramCache.set(key, turn);
    turn.catch(() => diagramCache.delete(key));
    if (diagramCache.size > 60) diagramCache.delete(diagramCache.keys().next().value);
  }
  return diagramCache.get(key);
}

// The bundled Source Sans 3 as a font rule with the font inline, for drawings that leave the panel. A downloaded SVG, the
// image a PNG is drawn from and an exported page have none of the panel's fonts, and labels set in a wider fallback font
// run out of the shapes Mermaid measured for this one.
const diagramFontFace = () => (diagramFont ??= fetch("../../vendor/source-sans-3.woff2").then(response => response.blob()).then(dataUrl)
  .then(url => `@font-face { font-family: "Source Sans 3"; src: url(${url}) format("woff2"); font-weight: 200 900; }`));

// standalone SVG text with explicit pixel size and its font, for the SVG download and for rasterizing
async function svgMarkup(svg) {
  const copy = svg.cloneNode(true), box = svg.viewBox.baseVal, font = document.createElementNS(svg.namespaceURI, "style");
  copy.setAttribute("width", box.width);
  copy.setAttribute("height", box.height);
  font.textContent = await diagramFontFace();
  copy.prepend(font);
  return new XMLSerializer().serializeToString(copy);
}

// the drawing at twice its size on the panel color, as a PNG
async function svgToPng(svg) {
  const box = svg.viewBox.baseVal, image = new Image(), canvas = document.createElement("canvas");
  image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(await svgMarkup(svg));
  await image.decode();
  canvas.width = Math.ceil(box.width * 2);
  canvas.height = Math.ceil(box.height * 2);
  const context = canvas.getContext("2d");
  context.fillStyle = cssVar("--panel");
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  return new Promise(resolve => canvas.toBlob(resolve, "image/png"));
}

// View larger opens the drawing whole, which the readout calls 100%: as large as the stage holds it, up to twice its own
// size. It zooms in until its smallest label is twice the answer's text size. The stage scrolls; a zoom sets the drawing's
// size, then scrolls so the point of the drawing under the pointer, or under the middle of the view, stays where it was.
const ZOOM_STEP = 1.25, stagePointers = new Map();
let stageZoom = 1, stageGesture;

function zoomStage(zoom, x, y, point) {
  const stage = $("diagramStage"), svg = stage.querySelector("svg"), box = svg.viewBox.baseVal, frame = stage.getBoundingClientRect(), style = getComputedStyle(stage);
  const inset = 2 * (parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft));
  const fit = Math.min((stage.offsetWidth - inset) / box.width, (stage.offsetHeight - inset) / box.height, 2);
  svg.kwLabel ??= Math.min(...[...svg.querySelectorAll("text, tspan")].filter(text => text.textContent.trim()).map(text => parseFloat(getComputedStyle(text).fontSize)));
  const limit = Math.max(1, 2 * parseFloat(getComputedStyle($("out")).fontSize) / (svg.kwLabel * fit)), before = svg.getBoundingClientRect();
  x ??= frame.left + stage.clientLeft + stage.clientWidth / 2;
  y ??= frame.top + stage.clientTop + stage.clientHeight / 2;
  point ??= [(x - before.left) / before.width, (y - before.top) / before.height];
  stageZoom = Math.min(limit, Math.max(1, zoom));
  svg.style.width = box.width * fit * stageZoom + "px";
  svg.style.height = box.height * fit * stageZoom + "px";
  const after = svg.getBoundingClientRect();
  stage.scrollLeft += after.left + point[0] * after.width - x;
  stage.scrollTop += after.top + point[1] * after.height - y;
  stage.classList.toggle("pannable", stage.scrollWidth > stage.clientWidth || stage.scrollHeight > stage.clientHeight);
  $("diagramZoom").lastChild.data = Math.round(stageZoom * 100) + "%";
  $("btnZoomOut").setAttribute("aria-disabled", stageZoom <= 1);
  $("btnZoomFit").setAttribute("aria-disabled", stageZoom <= 1);
  $("btnZoomIn").setAttribute("aria-disabled", stageZoom >= limit);
}

// one pointer drags the view, two pinch about their midpoint; a finger put down or lifted starts the gesture again from where things are
const gripStage = () => {
  const [a, b] = stagePointers.values(), stage = $("diagramStage"), box = stage.querySelector("svg").getBoundingClientRect();
  if (b) {
    const x = (a.clientX + b.clientX) / 2, y = (a.clientY + b.clientY) / 2;
    stageGesture = { zoom: stageZoom, spread: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), point: [(x - box.left) / box.width, (y - box.top) / box.height] };
  } else if (a) stageGesture = { x: a.clientX, y: a.clientY, left: stage.scrollLeft, top: stage.scrollTop };
};
// a press on the view of the drawing, not on its scrollbars
const onStageView = event => {
  const stage = $("diagramStage"), frame = stage.getBoundingClientRect();
  return event.clientX - frame.left - stage.clientLeft <= stage.clientWidth && event.clientY - frame.top - stage.clientTop <= stage.clientHeight;
};
$("diagramStage").addEventListener("pointerdown", event => {
  if (event.button || !onStageView(event)) return;
  $("diagramStage").setPointerCapture(event.pointerId);
  stagePointers.set(event.pointerId, event);
  gripStage();
});
$("diagramStage").addEventListener("pointermove", event => {
  if (!stagePointers.has(event.pointerId)) return;
  stagePointers.set(event.pointerId, event);
  const [a, b] = stagePointers.values();
  if (b) zoomStage(stageGesture.zoom * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / stageGesture.spread, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2, stageGesture.point);
  else $("diagramStage").scrollTo(stageGesture.left - (a.clientX - stageGesture.x), stageGesture.top - (a.clientY - stageGesture.y));
});
for (const type of ["pointerup", "pointercancel"]) $("diagramStage").addEventListener(type, event => stagePointers.delete(event.pointerId) && gripStage());
$("diagramStage").addEventListener("dblclick", event => onStageView(event) && zoomStage(stageZoom * 2, event.clientX, event.clientY));
// Ctrl+wheel, which is also what a touchpad pinch sends, zooms the drawing anywhere over the dialog and never the page: about the
// pointer over the drawing, about its middle elsewhere. A wheel notch is one step; the small amounts of a pinch zoom by their share.
// A run of notches with the pointer and the view left alone holds the point its first one was over: a drawing that does not yet fill
// the stage one way stays centred that way, and that point comes back under the pointer once the view can scroll to it.
let stageHeld;
$("diagramDialog").addEventListener("wheel", event => {
  if (!event.ctrlKey) return;
  event.preventDefault();
  const stage = $("diagramStage"), svg = stage.querySelector("svg"), box = svg.getBoundingClientRect(), over = stage.contains(event.target), x = over ? event.clientX : undefined, y = over ? event.clientY : undefined;
  const pixels = event.deltaY * [1, 16, stage.clientHeight][event.deltaMode], run = stageHeld?.svg === svg && stageHeld.x === x && stageHeld.y === y && stageHeld.left === stage.scrollLeft && stageHeld.top === stage.scrollTop;
  const point = run ? stageHeld.point : over ? [(x - box.left) / box.width, (y - box.top) / box.height] : undefined;
  zoomStage(stageZoom * ZOOM_STEP ** Math.max(-1, Math.min(1, -pixels / 25)), x, y, point);
  stageHeld = { svg, x, y, point, left: stage.scrollLeft, top: stage.scrollTop };
}, { passive: false });
$("btnZoomIn").addEventListener("click", () => zoomStage(stageZoom * ZOOM_STEP));
$("btnZoomOut").addEventListener("click", () => zoomStage(stageZoom / ZOOM_STEP));
$("btnZoomFit").addEventListener("click", () => zoomStage(1));
// + or = and - zoom (with Ctrl too, the browser's own zoom keys), 0 fits, the arrow keys move the view 40px, Home goes to the top left
$("diagramDialog").addEventListener("keydown", event => {
  const stage = $("diagramStage"), button = { "+": "btnZoomIn", "=": "btnZoomIn", "-": "btnZoomOut", 0: "btnZoomFit" }[event.key];
  const move = { ArrowLeft: [-40, 0], ArrowRight: [40, 0], ArrowUp: [0, -40], ArrowDown: [0, 40], Home: [-stage.scrollLeft, -stage.scrollTop] }[event.key];
  if (event.altKey || !(button || move)) return;
  event.preventDefault();
  if (button) $(button).click(); else stage.scrollBy(...move);
});
// a panel resized while the dialog is open (the stage takes its size from the window) fits the drawing again at the same zoom
window.addEventListener("resize", () => $("diagramDialog").open && zoomStage(stageZoom));

// host holds the drawing and its actions; a drawing that fails rejects and the caller shows the source instead
async function mountDiagram(host, source) {
  const view = document.createElement("div"), actions = document.createElement("div"), pre = host.querySelector("pre");
  if (!themeWatched) {
    themeWatched = true;
    document.addEventListener("kw-appearance", () => document.querySelectorAll(".diagram[data-state='ready']").forEach(shown =>
      renderDiagram(shown.kwSource).then(svg => { const view = shown.querySelector(".diagram-view"); view.innerHTML = svg; diagramScroll(view, shown.kwSource); }, e => showError("Could not redraw a diagram: " + e.message))));
  }
  host.classList.add("diagram");
  host.dataset.state = "rendering";
  host.setAttribute("aria-busy", "true");
  host.kwSource = source;
  view.className = "diagram-view";
  view.setAttribute("role", "group");
  view.setAttribute("aria-label", "Diagram: " + source.trim().split(/\s/)[0]);
  actions.className = "diagram-actions";
  actions.hidden = true;
  view.classList.add("pending");
  view.textContent = "Drawing diagram…";
  if (pre) { pre.hidden = true; pre.before(view, actions); } else host.append(view, actions);
  const svgOf = () => view.querySelector("svg");
  actions.append(
    // a copy of the drawing, opened whole; its sizing in the answer (no wider than itself, no narrower than 80%) does not come along
    actionButton("View larger", () => {
      const copy = svgOf().cloneNode(true);
      copy.removeAttribute("style");
      $("diagramStage").replaceChildren(copy);
      $("diagramDialog").showModal();
      $("diagramStage").focus();
      zoomStage(1);
    }),
    actionButton("SVG", async () => downloadBlob(new Blob([await svgMarkup(svgOf())], { type: "image/svg+xml" }), "diagram.svg")),
    actionButton("PNG", async () => {
      try { downloadBlob(await svgToPng(svgOf()), "diagram.png"); } catch (e) { showError("Could not save the PNG: " + e.message); }
    }),
  );
  if (pre) actions.append(actionButton("Show source", button => {
    const showing = pre.hidden;
    pre.hidden = !showing;
    view.hidden = showing;
    button.textContent = showing ? "Show diagram" : "Show source";
  }));
  else actions.append(actionButton("Copy source", button => copyText(source, button)));
  try {
    view.innerHTML = await renderDiagram(source);
    view.classList.remove("pending");
    diagramScroll(view, source);
    actions.hidden = false;
    host.dataset.state = "ready";
  } catch (error) {
    view.remove();
    actions.remove();
    host.dataset.state = "error";
    throw error;
  } finally { host.removeAttribute("aria-busy"); }
}
