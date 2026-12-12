"use strict";

// ---------- math ----------
// $…$, $$…$$, \(…\) and \[…\] become markers that KaTeX, loaded on the first formula, turns into typeset nodes. Dollar
// delimiters follow pandoc: the opening $ needs a non-space after it, the closing $ a non-space before it and no digit
// after it, so "costs $5 and $10" stays text. A formula without its closing delimiter, like one still streaming, never
// matches and stays plain text.
const MATH_BODY = String.raw`(?:\\[\s\S]|(?!\n[ \t]*\n)[^\\$])+?`;
const MATH_INLINE = [
  [new RegExp(String.raw`^\$\$(${MATH_BODY})\$\$`), true],
  [new RegExp(String.raw`^\$(?![\s$])(${MATH_BODY})(?<=\S)\$(?!\d)`), false],
  [/^\\\(((?:(?!\n[ \t]*\n)[\s\S])+?)\\\)/, false],
  [/^\\\[((?:(?!\n[ \t]*\n)[\s\S])+?)\\\]/, true],
];
const mathMarker = token => mark("m", JSON.stringify([token.display ? 1 : 0, token.raw.trim(), token.tex]));

markdown.use({ extensions: [
  {
    name: "math", level: "inline",
    start: src => src.search(/\$|\\[([]/),
    tokenizer(src, tokens) {
      // a $ inside a citation's brackets is a cell's, as in [S1 Sheet!$B$4:$D$9], not a formula's
      const before = tokens.at(-1);
      if (src[0] === "$" && before?.type === "text" && /[[(]S\d+[^\])]*$/.test(before.raw.slice(-200))) return;
      for (const [pattern, display] of MATH_INLINE) {
        const m = pattern.exec(src);
        if (m) return { type: "math", raw: m[0], tex: m[1], display };
      }
    },
    renderer: mathMarker,
  },
  {
    name: "mathBlock", level: "block",
    start: src => src.search(/(?<=\n) {0,3}(?:\$\$|\\\[)/),
    tokenizer(src) {
      const m = new RegExp(String.raw`^ {0,3}\$\$(${MATH_BODY})\$\$[ \t]*(?:\n|$)`).exec(src) || /^ {0,3}\\\[((?:(?!\n[ \t]*\n)[\s\S])+?)\\\][ \t]*(?:\n|$)/.exec(src);
      if (m) return { type: "mathBlock", raw: m[0], tex: m[1], display: true };
    },
    renderer: token => "<p>" + mathMarker(token) + "</p>\n",
  },
] });

let katexReady = false, katexLoading;
const loadKatex = () => katexLoading ||= loadScript("../../vendor/katex/katex.min.js").then(() => loadScript("../../vendor/katex/mhchem.min.js")).then(() => {
  katexReady = true;
  document.addEventListener("copy", copyMath);
});

// A formula is built, sanitized and laid out on the panel's own thread: one of 3,000 fractions (74,000 characters) held it for a second.
// KaTeX's part follows the TeX (100 ms at the most for MATH_MAX characters); the rest, most of it, follows the size of what KaTeX makes,
// and that is not the size of the TeX: a derivation of 6,200 characters makes 480,000 characters of HTML, as many chemical equations
// 2,100,000. A layout nested hundreds of levels deep costs twice as much for its size. A formula longer than MATH_MAX, nested deeper
// than MATH_MAX_DEPTH (groups and \left…\right pairs), or whose HTML is longer than MATH_MAX_HTML, is shown as its source.
const MATH_MAX = 20000, MATH_MAX_DEPTH = 50, MATH_MAX_HTML = 500000;

function typeset(node) {
  node.classList.remove("math-pending");
  try {
    const tex = node.dataset.tex;
    if (tex.length > MATH_MAX) throw new Error(`The formula is longer than ${MATH_MAX.toLocaleString("en-US")} characters, too long to typeset here.`);
    let depth = 0, deepest = 0;
    for (const [part] of tex.matchAll(/\\(?:left|right)\b|\\.|[{}]/g)) if (part === "{" || part === "\\left") deepest = Math.max(deepest, ++depth); else if (part === "}" || part === "\\right") depth--;
    if (deepest > MATH_MAX_DEPTH) throw new Error("The formula is nested too deeply to typeset here.");
    const html = katex.renderToString(tex, { displayMode: node.classList.contains("math-display"), throwOnError: true, strict: "ignore", trust: false, maxSize: 25, output: "htmlAndMathml" });
    if (html.length > MATH_MAX_HTML) throw new Error("The formula is too large to typeset here.");
    // the TeX source lives in data-tex; dropping the annotation keeps it out of text search and selections
    node.innerHTML = DOMPurify.sanitize(html.replace(/<annotation[\s\S]*?<\/annotation>/, ""), { USE_PROFILES: { html: true, mathMl: true, svg: true } });
  } catch (e) {
    node.classList.add("math-error");
    node.title = e.message;
  }
}

// the node shows its source until it is typeset, and keeps it with the parser message when the TeX is invalid
markers.m = payload => {
  const [display, raw, tex] = JSON.parse(payload);
  if (typeof raw !== "string" || typeof tex !== "string") throw new Error("not a formula");
  const node = document.createElement("span");
  node.className = display ? "math math-display math-pending" : "math math-pending";
  node.dataset.tex = tex;
  node.textContent = raw;
  return node;
};

const typesetAll = nodes => {
  if (katexReady) nodes.forEach(typeset);
  else if (nodes.length) loadKatex().then(() => nodes.forEach(node => node.classList.contains("math-pending") && typeset(node)));
};
// Formulas are typeset once their render is done. While an answer streams, its last block grows and is drawn again on every frame:
// the formulas in it are typeset once the next block starts, the answer is final, or the stream pauses for a second (as a stopped
// one does).
onRendered((el, { streaming }) => {
  clearTimeout(el.kwMathPause);
  const growing = streaming ? [...el.children].findLast(child => "kwKey" in child) : null;
  typesetAll([...el.querySelectorAll(".math-pending")].filter(node => !growing?.contains(node)));
  if (growing) el.kwMathPause = setTimeout(() => typesetAll([...growing.querySelectorAll(".math-pending")]), 1000);
});

// a copied selection carries the TeX of every formula it touches instead of the doubled MathML and layout text
function copyMath(event) {
  const selection = getSelection();
  if (!selection.rangeCount) return;
  const copy = document.createElement("div");
  copy.append(selection.getRangeAt(0).cloneContents());
  const formulas = copy.querySelectorAll("[data-tex]");
  if (!formulas.length) return;
  for (const formula of formulas) formula.replaceWith(formula.classList.contains("math-display") ? `$$${formula.dataset.tex}$$` : `$${formula.dataset.tex}$`);
  event.clipboardData.setData("text/plain", copy.textContent);
  event.clipboardData.setData("text/html", copy.innerHTML);
  event.preventDefault();
}
