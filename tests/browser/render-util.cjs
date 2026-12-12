// Helpers for the rendering tests. installTools() is serialized into the page, so it must stay self-contained.
//   mount(md, opts)  renders into a fresh .markdown element inside #sumBody and returns it
//   norm(node)       compact HTML of what a reader sees: enhancement chrome, classes, ids and aria attributes dropped,
//                    attributes sorted, boolean attributes bare. Expected values are written the same way by hand.
//   settle()         resolves when lazy libraries and diagrams started by the last render have finished
function installTools() {
  const VOID = new Set(["br", "hr", "input", "img"]);
  const KEEP = new Set(["align", "checked", "colspan", "disabled", "href", "open", "start", "title", "type"]);
  const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  window.mount = (md, opts = { final: true }) => {
    const el = document.createElement("div");
    el.className = "markdown";
    document.getElementById("sumBody").append(el);
    renderInto(el, md, opts);
    return el;
  };
  window.norm = (node, drop = "button:not(.sort), .kw-chrome, .code-head, .table-tools") => {
    const walk = n => {
      if (n.nodeType === 3) return esc(n.data);
      if (n.nodeType !== 1 || n.matches(drop)) return "";
      const inner = [...n.childNodes].map(walk).join("");
      if (n.matches(".code-block, .table-block, .table-wrap, .html-block, button.sort")) return inner;
      const attrs = [...n.attributes].filter(a => KEEP.has(a.name)).sort((a, b) => (a.name < b.name ? -1 : 1))
        .map(a => (a.value === "" ? ` ${a.name}` : ` ${a.name}="${a.value.replace(/"/g, "&quot;")}"`)).join("");
      return VOID.has(n.localName) ? `<${n.localName}${attrs}>` : `<${n.localName}${attrs}>${inner}</${n.localName}>`;
    };
    return [...node.childNodes].map(walk).join("").replace(/\n(?=<)|(?<=>)\n/g, "");
  };
  window.settle = async () => {
    for (let i = 0; i < 200; i++) {
      if (!document.querySelector(".math-pending, [aria-busy='true']")) return;
      await new Promise(r => setTimeout(r, 25));
    }
    throw new Error("render work did not settle");
  };
}

// both sides of a golden comparison drop newlines next to tags, the only whitespace block markup does not preserve
const compact = html => html.replace(/\n(?=<)|(?<=>)\n/g, "");

// Serialized into the page with the drawing's source: every label of a drawing with the shape it sits in (the smallest filled
// shape around its center among the children of the label's ancestors, or inside a group of shapes next to it; none for a
// free label such as an edge label or an axis), whether the label's box stays inside that shape, and whether a wrapped
// label's lines are whole words of the source. Boxes are what Mermaid measures with (getBBox), compared in the shape's own
// coordinates, so a circle or a diamond counts by its outline and not by its bounding box; box is the label's box in the
// drawing's coordinates, [x0, y0, x1, y1].
function diagramLabels(svg, source) {
  const bare = w => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  const words = new Set(source.split(/[\s[\](){}|"`:;<>]+/).map(bare));
  const area = s => s.getBBox().width * s.getBBox().height;
  const at = (text, shape, x, y) => DOMMatrix.fromMatrix(shape.getScreenCTM().inverse().multiply(text.getScreenCTM())).transformPoint({ x, y });
  const shapes = up => [...up.children].flatMap(c => c.localName !== "g" ? [c] : c.matches(".edgePaths, .edges") || c.querySelector("text") ? [] : [...c.querySelectorAll("rect, circle, ellipse, polygon, path")]);
  return [...svg.querySelectorAll("text")].filter(text => text.textContent.trim()).map(text => {
    const b = text.getBBox(), label = text.textContent.replace(/\s+/g, " ").trim();
    let shape = null;
    for (let up = text.parentElement; up && !shape && up !== svg.parentNode; up = up.parentElement) {
      shape = shapes(up).filter(s => s.matches("rect, circle, ellipse, polygon, path") && !s.matches(".background, .pieCircle, rect.section") && area(s) > 0
        && s.isPointInFill(at(text, s, b.x + b.width / 2, b.y + b.height / 2))).sort((p, q) => area(p) - area(q))[0] ?? null;
    }
    const corners = [[b.x, b.y], [b.x + b.width, b.y], [b.x, b.y + b.height], [b.x + b.width, b.y + b.height]].map(([x, y]) => [x + (x > b.x ? -0.5 : 0.5), y + (y > b.y ? -0.5 : 0.5)]);
    const outer = text.querySelectorAll(":scope > tspan.text-outer-tspan"), lines = [...(outer.length ? outer : text.querySelectorAll(":scope > tspan"))].map(line => line.textContent.trim());
    const drawn = corners.map(([x, y]) => at(text, svg, x, y)), box = [Math.min(...drawn.map(p => p.x)), Math.min(...drawn.map(p => p.y)), Math.max(...drawn.map(p => p.x)), Math.max(...drawn.map(p => p.y))];
    return { text, shape, label, box, inside: !shape || corners.every(([x, y]) => shape.isPointInFill(at(text, shape, x, y))),
      split: lines.length > 1 && lines.some(line => line.split(/\s+/).some(w => !words.has(bare(w)))) ? lines.join(" / ") : "" };
  });
}

// Serialized into the page: what is wrong with the cards on screen, as sentences; [] when nothing is. A text belongs to the box that
// draws around it (a tile, a pill, a flow box, a lane, a bubble...), or else to its card.
function cardProblems() {
  const problems = [], inside = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
  if (document.documentElement.scrollWidth > innerWidth) problems.push("the page scrolls sideways");
  for (const card of document.querySelectorAll("#sumBody .visual")) {
    const box = card.getBoundingClientRect(), name = card.getAttribute("aria-label"), texts = [];
    if (card.scrollWidth > card.clientWidth + 1) problems.push(name + ": the card scrolls sideways");
    if (card.querySelector(".undefined, .null")) problems.push(name + ": an element's class is the word undefined or null");
    for (const el of card.querySelectorAll("*")) if (!el.closest(".vis-sr") && el.checkVisibility() && el.getClientRects().length && !inside(el.getBoundingClientRect(), box)) problems.push(`${name}: ${el.className || el.localName} sticks out of the card`);
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let node; (node = walker.nextNode());) {
      if (!node.data.trim() || node.parentElement.closest(".vis-sr") || !node.parentElement.checkVisibility()) continue; // a closed disclosure's answer is not drawn
      const range = document.createRange(), holder = node.parentElement.closest(".vis-tile, .vis-state, .vis-box, .vis-pill, .vis-badge, .vis-flow-box, .vis-quad, .vis-lane, .vis-card, .vis-said, .vis-delta, .vis-avatar, .vis-tier, .vis-layer, .vis-tree-root, .vis-back, .vis-dial, .vis-rank, .vis-step-num, .vis-count, .vis-chart-plot, .vis-chart-key, .vis-gbar, .visual").getBoundingClientRect();
      range.selectNodeContents(node);
      for (const rect of range.getClientRects()) {
        if (!inside(rect, holder)) problems.push(`${name}: "${node.data.trim().slice(0, 30)}" leaves its block`);
        texts.push({ rect, text: node.data.trim().slice(0, 30), node });
      }
    }
    for (const [i, a] of texts.entries()) for (const b of texts.slice(i + 1)) {
      if (a.node !== b.node && a.rect.left < b.rect.right - 1 && b.rect.left < a.rect.right - 1 && a.rect.top < b.rect.bottom - 3 && b.rect.top < a.rect.bottom - 3) problems.push(`${name}: "${a.text}" overlaps "${b.text}"`);
    }
  }
  return problems;
}

module.exports = { installTools, compact, diagramLabels, cardProblems };
