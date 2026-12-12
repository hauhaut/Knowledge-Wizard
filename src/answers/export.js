"use strict";

// ---------- export ----------
// A rendered answer, or the whole conversation, leaves the panel as rich text on the clipboard or as one standalone
// HTML file; the browser's print dialog covers PDF. All of them start from the DOM on screen, so a formula or a drawing
// comes out as it looks.
const PAGE_CSS = `
body { margin: 0; background: #fff; color: #24362f; font: 16px/1.65 system-ui, "Segoe UI", sans-serif; }
main { max-width: 46rem; margin: 0 auto; padding: 32px 20px 64px; }
h1, h2, h3, h4, h5, h6 { margin: 1.6em 0 .5em; font-family: Georgia, serif; line-height: 1.3; }
h1 { margin-top: 0; font-size: 1.9rem; }
a { color: #285b46; }
.anchor { margin-left: .4em; text-decoration: none; opacity: .5; }
.sources { color: #626c62; font-size: .9rem; }
.q { margin: 2em 0 .6em; padding: .6em 1em; border-left: 3px solid #9dad9a; border-radius: 0 6px 6px 0; background: #eaf0e8; }
code { padding: .1em .3em; border-radius: 3px; background: #eeeee6; font: .85em ui-monospace, Consolas, monospace; }
pre { overflow: auto; padding: 12px 14px; border: 1px solid #dedfd5; border-radius: 6px; background: #f1f2eb; }
pre code { padding: 0; background: none; }
table { width: 100%; margin: 1em 0; border-collapse: collapse; font-size: .92rem; }
th, td { padding: 6px 10px; border: 1px solid #dedfd5; text-align: left; }
th { background: #eeeee6; }
[align="right"] { text-align: right; }
[align="center"] { text-align: center; }
blockquote { margin: 1em 0; padding: 0 1em; border-left: 3px solid #285b46; color: #626c62; }
blockquote.callout { padding: .1em 1em; border: 1px solid #dedfd5; border-left: 4px solid #1d5fa6; background: #f6f8f4; color: #24362f; }
.callout[data-callout="tip"] { border-left-color: #285b46; }
.callout[data-callout="important"] { border-left-color: #8b2f8f; }
.callout[data-callout="warning"] { border-left-color: #8f5000; }
.callout[data-callout="caution"] { border-left-color: #a13d2d; }
.callout-title { font-weight: 600; }
li.task { margin-left: -1.2em; list-style: none; }
.math-display { display: block; margin: 1em 0; overflow-x: auto; text-align: center; }
.diagram-view { overflow-x: auto; }
.diagram-view svg { display: block; max-width: 100%; height: auto; margin: 1em auto; }
.footnotes { margin-top: 2em; border-top: 1px solid #dedfd5; font-size: .9rem; }
.fn-ref a, .fn-back { text-decoration: none; }
.hljs-keyword, .hljs-selector-tag, .hljs-name, .hljs-built_in, .hljs-type { color: #8b2f8f; }
.hljs-string, .hljs-regexp, .hljs-symbol, .hljs-char { color: #1f6b4a; }
.hljs-number, .hljs-literal, .hljs-bullet { color: #a15a00; }
.hljs-comment, .hljs-quote, .hljs-doctag { color: #5f6b5f; font-style: italic; }
.hljs-title, .hljs-section, .hljs-attr, .hljs-attribute, .hljs-property { color: #1d5fa6; }
.hljs-meta, .hljs-params, .hljs-tag { color: #6b4aa0; }
.hljs-addition { background: #dff1e2; color: #1f4d34; }
.hljs-deletion { background: #f8e1dc; color: #7a2a1c; }
@media print {
  body { font-size: 11pt; }
  main { max-width: none; padding: 0; }
  a[href^="http"]::after { content: " (" attr(href) ")"; color: #626c62; font-size: .85em; }
  pre, table, blockquote, .diagram-view { break-inside: avoid; }
  .diagram-view svg { min-width: 0 !important; }
  h1, h2, h3, h4 { break-after: avoid; }
}`;

const dataUrl = blob => new Promise(resolve => { const reader = new FileReader(); reader.onload = () => resolve(reader.result); reader.readAsDataURL(blob); });

// A detached copy for another program. Formulas become MathML, drawings become images (rich text) or inline SVG (page),
// panel controls disappear, and for rich text so do classes, ids and aria attributes.
async function exportClone(root, forPage) {
  // each copied drawing knows its original by number: a drawing switched to its source is dropped from the copy, not the original
  const drawings = [...root.querySelectorAll(".diagram-view svg")], cards = [...root.querySelectorAll(".visual")];
  drawings.forEach((svg, i) => svg.setAttribute("data-drawing", i));
  const clone = root.cloneNode(true);
  drawings.forEach(svg => svg.removeAttribute("data-drawing"));
  // A card stays a card on a page, which carries its stylesheet: drawn again from its data (visuals.js), static and at the page's width,
  // so nothing done to it in the panel (a table sorted, steps ticked off) reaches the file. Rich text gets the tables and lists of its
  // Markdown, text that word processors and mail keep editable and searchable, where an image of it would not be.
  clone.querySelectorAll(".visual").forEach((card, i) => {
    if (!forPage) { card.outerHTML = DOMPurify.sanitize(markdown.parse(card.dataset.markdown), SANITIZE); return; }
    const drawn = visualCardEl(cards[i].kwCard, { width: 640 });
    drawn.removeAttribute("data-markdown");
    card.replaceWith(drawn);
  });
  clone.querySelectorAll(".toc, .thinking, .research-log, .q-prompt, .answer-info, .answer-actions, .answer-tools, .answer-voice, .follow-ups, .code-head, .table-tools, .diagram-actions, .table-chart, .callout-title svg, .diagram-view.pending, [hidden]").forEach(node => node.remove());
  clone.querySelectorAll("button.citation, button.timestamp").forEach(button => button.replaceWith(button.textContent));
  clone.querySelectorAll("button.sort").forEach(button => button.replaceWith(...button.childNodes));
  clone.querySelectorAll("button").forEach(button => button.remove());
  clone.querySelectorAll("input[type=checkbox]").forEach(box => box.replaceWith(box.hasAttribute("checked") ? "☑" : "☐"));
  clone.querySelectorAll(".chat-q").forEach(question => {
    const line = document.createElement("p"), strong = document.createElement("strong");
    line.className = "q";
    strong.textContent = question.textContent;
    line.append(strong);
    question.replaceWith(line);
  });
  const formulas = [...clone.querySelectorAll(".math[data-tex]:not(.math-error)")];
  if (formulas.length) await loadKatex();
  for (const math of formulas) {
    const html = katex.renderToString(math.dataset.tex, { displayMode: math.classList.contains("math-display"), output: "mathml", throwOnError: false, trust: false, strict: "ignore", maxSize: 25 });
    math.innerHTML = DOMPurify.sanitize(html.replace(/<annotation[\s\S]*?<\/annotation>/, ""), { USE_PROFILES: { html: true, mathMl: true } });
  }
  if (!forPage) for (const svg of clone.querySelectorAll(".diagram-view svg")) {
    const image = document.createElement("img");
    image.alt = "Diagram";
    image.src = await dataUrl(await svgToPng(drawings[svg.getAttribute("data-drawing")]));
    svg.replaceWith(image);
  }
  clone.querySelectorAll("[data-drawing]").forEach(svg => svg.removeAttribute("data-drawing"));
  if (forPage) {
    clone.querySelectorAll("h1, h2, h3, h4, h5, h6").forEach(h => {
      const anchor = document.createElement("a");
      anchor.className = "anchor";
      anchor.href = "#" + h.id;
      anchor.textContent = "#";
      anchor.setAttribute("aria-label", "Link to section");
      h.append(anchor);
    });
    clone.querySelectorAll("[tabindex]").forEach(node => node.removeAttribute("tabindex"));
    return clone.innerHTML;
  }
  for (const node of clone.querySelectorAll("*")) for (const { name } of [...node.attributes]) {
    if (!["href", "start", "align", "title", "src", "alt", "xmlns", "display", "mathvariant", "encoding", "colspan", "rowspan"].includes(name)) node.removeAttribute(name);
  }
  clone.querySelectorAll("table").forEach(table => { table.setAttribute("border", "1"); table.style.borderCollapse = "collapse"; });
  clone.querySelectorAll("th, td").forEach(cell => { cell.style.padding = "4px 8px"; });
  clone.querySelectorAll("pre").forEach(pre => { pre.style.cssText = "font-family: Consolas, monospace; background: #f1f2eb; padding: 8px; white-space: pre-wrap"; });
  return clone.innerHTML;
}

// the summary and the thread as one copy, whose cards keep the data they were drawn from
const conversationRoot = () => {
  const root = document.createElement("div"), shown = [$("sumBody"), $("thread")], cards = shown.flatMap(node => [...node.querySelectorAll(".visual")]);
  root.append(...shown.map(node => node.cloneNode(true)));
  root.querySelectorAll(".visual").forEach((card, i) => { card.kwCard = cards[i].kwCard; });
  return root;
};

onRendered((el, { final }) => {
  if (!final) return;
  const tools = document.createElement("div");
  tools.className = "answer-tools kw-chrome";
  tools.kwChrome = "end";
  tools.append(actionButton("Copy as rich text", button => copyText(el.kwMd, button, async () => navigator.clipboard.write([new ClipboardItem({
    "text/html": new Blob([await exportClone(el, false)], { type: "text/html" }), "text/plain": new Blob([visualMarkdown(el.kwMd)], { type: "text/plain" }),
  })])), "ghost icon-page"));
  el.append(tools);
});

$("btnCopyRich").addEventListener("click", () => copyText(copyLog.join("\n\n"), $("btnCopyRich"), async () => navigator.clipboard.write([new ClipboardItem({
  "text/html": new Blob([await exportClone(conversationRoot(), false)], { type: "text/html" }), "text/plain": new Blob([visualMarkdown(copyLog.map(visualMarkdown).join("\n\n"))], { type: "text/plain" }),
})])));

$("btnExportHtml").addEventListener("click", async () => {
  try {
    const title = workspace.name || workspace.sources[0]?.title || "Conversation", esc = escapeHtml, root = conversationRoot();
    const sources = workspace.sources.map(s => `<li>[${esc(s.ref)}] ${/^https?:\/\//.test(s.url || "") ? `<a href="${esc(s.url)}">${esc(s.title)}</a>` : esc(s.title)}</li>`).join("");
    // drawings keep the font their labels were measured in, and cards the panel's: the bundled Source Sans 3, inline
    const font = root.querySelector(".diagram-view svg, .visual") ? await diagramFontFace() : "";
    // cards keep the panel's stylesheets with the light theme's colors (render.css's chart colors among them), its font, and their icons as data URLs
    let cards = "";
    if (root.querySelector(".visual")) {
      const names = VISUAL_ICONS.filter(name => root.querySelector(".vis-i-" + name)), icons = new Map();
      for (const name of names) icons.set(name, await dataUrl(await (await fetch(`../../vendor/lucide/${name}.svg`)).blob()));
      cards = ":root { --panel: #fffefa; --raised: #eeeee6; --border: #dedfd5; --text: #24362f; --dim: #626c62; --accent: #285b46; --danger: #a13d2d; --callout-warning: #8f5000; --callout-note: #1d5fa6; --radius: 6px; --radius-lg: 8px;\n"
        + "  --chart-1: #285b46; --chart-2: #a15a00; --chart-3: #1d5fa6; --chart-4: #8b2f8f; --chart-5: #7a6b1f; --chart-6: #a13d2d; --chart-7: #2f7f86; --chart-8: #5b5f97; }\n"
        + '.visual { font-family: "Source Sans 3", system-ui, sans-serif; }\n' + (await Promise.all(["../answers/visuals.css", "../answers/visual-blocks.css", "../answers/visual-charts.css"].map(async file => (await fetch(file)).text()))).join("\n")
        + visualStyle(names, name => icons.get(name));
    }
    const page = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><style>${PAGE_CSS}${font}${cards}</style></head>\n<body><main><h1>${esc(title)}</h1><ol class="sources">${sources}</ol>\n${await exportClone(root, true)}</main></body></html>\n`;
    downloadBlob(new Blob([page], { type: "text/html;charset=utf-8" }), title.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 100) + ".html");
  } catch (e) { showError("Could not export the page: " + e.message); }
});

$("btnPrint").disabled = !EXPANDED;
$("btnPrint").title = EXPANDED ? "" : "Open the workspace in a tab or window to print";
$("btnPrint").addEventListener("click", () => window.print());
// Copy and Export as Markdown are shown only while there is a conversation (chat.js), but in this menu they are always listed
$("workspaceMenu").addEventListener("beforetoggle", () => { for (const id of ["btnCopyRich", "btnExportHtml", "btnCopy", "btnExport"]) { $(id).hidden = false; $(id).disabled = !copyLog.length; } });

// A card prints as the exported page shows it, drawn again from its data, static and at the page's width; collapsed details would print
// as closed boxes. Afterwards the panel's own cards, and the focus in one, are back as they were.
const opened = [], printed = [];
let printFocus = null;
window.addEventListener("beforeprint", () => {
  printFocus = document.activeElement;
  for (const card of document.querySelectorAll("#out .visual:not(.vis-partial)")) { const copy = visualCardEl(card.kwCard, { width: 640 }); printed.push([card, copy]); replaceBlock(card, copy); }
  document.querySelectorAll("#out details:not([open])").forEach(d => { d.open = true; opened.push(d); });
});
window.addEventListener("afterprint", () => {
  opened.splice(0).forEach(d => { d.open = false; });
  printed.splice(0).forEach(([card, copy]) => replaceBlock(copy, card));
  if (printFocus?.isConnected) printFocus.focus({ preventScroll: true });
});
