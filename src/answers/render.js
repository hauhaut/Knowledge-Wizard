"use strict";

// ---------- markdown ----------
// Answers are lexed with marked, sanitized one top-level block at a time and inserted after the blocks that did not
// change, so finished blocks keep their DOM (selection, open details, sort order, rendered diagrams) while a stream
// grows. DOMPurify strips classes and attributes, so renderers hand metadata through it as text between private-use
// characters (markers) that an element pass turns into nodes. Hooks added with onRendered() run after every render.
const MARK = "\uE000", MARK_END = "\uE001";
const mark = (kind, payload = "") => MARK + kind + encodeURIComponent(payload) + MARK_END;
const markers = {};
const renderedHooks = [];
const onRendered = fn => { renderedHooks.push(fn); };
const select = (roots, css) => roots.flatMap(root => [...(root.matches(css) ? [root] : []), ...root.querySelectorAll(css)]);

const SANITIZE = {
  ALLOWED_TAGS: ["p", "br", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "li", "strong", "em", "del", "blockquote", "hr", "pre", "code", "a", "table", "thead", "tbody", "tr", "th", "td", "details", "summary", "sup", "sub", "kbd"],
  ALLOWED_ATTR: ["href", "title", "start", "align", "open"],
  ALLOW_DATA_ATTR: false, ALLOW_ARIA_ATTR: false,
};
const escapeHtml = text => text.replace(/[&<>"']/g, c => "&#" + c.charCodeAt(0) + ";");
// whether a code token's raw text ends with the fence that opened it, which a fence still streaming does not
const fenceClosed = raw => { const fence = /^ {0,3}(`{3,}|~{3,})/.exec(raw); return !!fence && new RegExp(`\\n {0,3}${fence[1][0]}{${fence[1].length},}[ \\t]*\\n?$`).test(raw); };
const markdown = new marked.Marked({
  renderer: {
    code({ text, lang, raw }) {
      return `<pre><code>${mark("c", (lang || "").split(/\s/)[0] + " " + (fenceClosed(raw) ? 1 : 0))}${escapeHtml(text.replace(/\n$/, ""))}\n</code></pre>\n`;
    },
    checkbox: ({ checked }) => mark(checked ? "x" : "o") + " ",
  },
});

markers.c = (payload, node) => {
  const [lang, closed] = payload.split(" "), pre = node.parentElement.closest("pre");
  if (pre) Object.assign(pre.dataset, { lang, closed });
};
markers.x = markers.o = (_, node, kind) => {
  node.parentElement.closest("li")?.classList.add("task");
  const box = document.createElement("input");
  box.type = "checkbox"; box.disabled = true; box.toggleAttribute("checked", kind === "x");
  box.setAttribute("aria-label", kind === "x" ? "Done" : "Not done");
  return box;
};

function restoreMarkers(roots) {
  for (const root of roots) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT), nodes = [];
    for (let node; (node = walker.nextNode());) if (node.data.includes(MARK)) nodes.push(node);
    for (const node of nodes) {
      const out = document.createDocumentFragment();
      let at = 0;
      for (const m of node.data.matchAll(/\uE000(.)([^\uE001]*)\uE001/g)) {
        out.append(node.data.slice(at, m.index));
        // the text can forge a marker with character references: one that does not decode or read is its text
        let made;
        try { made = markers[m[1]]?.(decodeURIComponent(m[2]), node, m[1]); } catch { made = m[1] + m[2]; }
        if (made) out.append(made);
        at = m.index + m[0].length;
      }
      out.append(node.data.slice(at));
      node.replaceWith(out);
    }
  }
}

// Only an http(s) address stays a link. It opens in a new tab, and its title is the address it opens, so words or a title that say
// something else cannot hide where it goes. A side panel shows no address when a link is pointed at, so the host it opens also shows
// after its words (render.css), unless they show it already.
function webLinks(roots) {
  for (const a of select(roots, "a")) {
    if (!/^https?:\/\//i.test(a.getAttribute("href") || "")) a.removeAttribute("href");
    else {
      Object.assign(a, { target: "_blank", rel: "noopener noreferrer", title: a.href });
      if (!a.textContent.toLowerCase().includes(a.host)) a.dataset.host = a.host;
    }
  }
}

// swaps a block's element for a wrapper or replacement and keeps the key that marks the block as rendered
function replaceBlock(old, replacement) {
  if ("kwKey" in old) replacement.kwKey = old.kwKey;
  old.replaceWith(replacement);
}

function renderMarkdown(el, md, { final = false, streaming = false } = {}) {
  el.kwMd = md;
  // marked reads \r\n as \n; done here, the tokens' raw text adds up to this text
  const text = md.replace(/[\uE000\uE001]/g, "").replace(/\r\n?/g, "\n"), last = streaming && el.kwLexed;
  let tokens;
  // A frame of a stream lexes again only from its second last block (blank lines aside): the blocks before it are what the frames
  // before lexed, and text added after them does not change them, unless it defines a link any block may use or closes a <details>
  // opened further back, which then takes in every block after it (blocks.js): the frame whose new text holds a closing tag (one that
  // ends here starts after the last ">" before) lexes from that <details>. The lexer starts with the links the kept blocks define, in
  // quotes and lists too. A <details> closed on a line of its own is whole whatever follows, so a frame may start after it. Any other
  // render, and a frame whose link definitions changed, lexes the whole text.
  if (last && text.startsWith(last.text)) {
    const closing = /<\/details(?:\s[^>]*)?>/gi;
    closing.lastIndex = last.text.lastIndexOf(">") + 1;
    const open = closing.test(text) ? last.tokens.findIndex(t => t.type === "html" && /^ {0,3}<details[\s>]/i.test(t.raw)) : -1;
    const blocks = last.tokens.flatMap((t, i) => (t.type === "space" ? [] : [i]));
    let at = blocks.at(-2) ?? 0;
    for (const i of blocks.slice(-2)) if (last.tokens[i].type === "details" && last.tokens[i].raw.endsWith("\n")) at = i + 1;
    at = Math.min(at, open < 0 ? Infinity : open);
    const kept = last.tokens.slice(0, at), from = kept.reduce((n, t) => n + t.raw.length, 0);
    if (at && text.startsWith(last.tokens[at]?.raw ?? "", from)) {
      const lexer = new marked.Lexer(markdown.defaults);
      const define = tokens => { for (const t of tokens) {
        if (t.type === "def") lexer.tokens.links[t.tag] ??= { href: t.href, title: t.title };
        else for (const inner of t.type === "list" ? t.items : t.type === "blockquote" || t.type === "details" ? [t] : []) define(inner.tokens);
      } };
      define(kept);
      const tail = lexer.lex(text.slice(from));
      if (JSON.stringify(tail.links) === JSON.stringify(last.tokens.links)) tokens = Object.assign([...kept, ...tail], { links: tail.links });
    }
  }
  tokens ??= markdown.lexer(text);
  if (streaming) el.kwLexed = { text, tokens }; else delete el.kwLexed;
  const sig = JSON.stringify(tokens.links);
  // a block's line ends after it change nothing it draws, but raw HTML is drawn with them
  const groups = tokens.filter(t => !["space", "def", "footnote"].includes(t.type)).map(token => ({ token, key: (token.type === "html" ? token.raw : token.raw.replace(/\n+$/, "")) + "\0" + sig }));
  const children = [...el.children];
  children.filter(c => c.kwChrome === "end").forEach(c => c.remove());
  const blocks = children.filter(c => "kwKey" in c);
  let keep = 0;
  while (keep < groups.length && blocks[keep]?.kwKey === groups[keep].key) keep++;
  const html = groups.slice(keep).map(({ token }) => {
    const clean = DOMPurify.sanitize(markdown.parser([token]), SANITIZE);
    let raw = token.type === "html";
    if (!raw) markdown.walkTokens([token], t => { raw ||= t.type === "html"; });
    // raw HTML can open several top-level elements; one wrapper keeps blocks and DOM children one to one
    return raw ? `<div class="html-block">${clean}</div>` : clean.trim();
  }).join("");
  if (keep) {
    blocks.slice(keep).forEach(b => b.remove());
    el.insertAdjacentHTML("beforeend", html);
  } else {
    const start = children.filter(c => c.kwChrome === "start"); // chrome before the answer (the reasoning block) outlives the first block
    el.innerHTML = html;
    if (start.length) el.prepend(...start);
  }
  const fresh = [...el.children].filter(c => !("kwKey" in c) && !c.kwChrome);
  fresh.forEach((c, i) => { c.kwKey = groups[keep + i].key; });
  restoreMarkers(fresh);
  webLinks(fresh);
  for (const hook of renderedHooks) hook(el, { final, streaming, fresh, tokens });
}

// entry for answers in the reader: renders, then keeps the reading position unless the reader is at the bottom
function renderInto(el, md, opts) {
  const out = $("out");
  const follow = out.scrollHeight - out.scrollTop - out.clientHeight < 80;
  const top = out.scrollTop;
  renderMarkdown(el, md, opts);
  out.scrollTop = follow ? out.scrollHeight : top;
  $("jumpLatest").hidden = follow;
}

// The element of a button that holds its words: an icon button (actionButton) keeps them in .btn-label
const labelOf = button => button.querySelector(".btn-label") ?? button;

// A button says `text` for a moment, then its own words again; data-done lets a row of icon buttons show the words meanwhile
function flashLabel(button, text) {
  const el = labelOf(button), label = el.textContent;
  el.textContent = text;
  button.dataset.done = "1";
  setTimeout(() => { el.textContent = label; delete button.dataset.done; }, 1200);
}

// write defaults to plain text; rich copy passes its own clipboard write and keeps the "Copied" feedback
async function copyText(text, button, write = () => navigator.clipboard.writeText(text)) {
  try {
    await write();
    flashLabel(button, "Copied");
  } catch (e) { showError("Could not copy: " + e.message); }
}

// text as a reader takes it in: line breaks are spaces and a formula is its TeX
function plainText(node) {
  const copy = node.cloneNode(true);
  copy.querySelectorAll("br").forEach(br => br.replaceWith(" "));
  copy.querySelectorAll("[data-tex]").forEach(math => math.replaceWith(math.dataset.tex));
  return copy.textContent.replace(/\s+/g, " ").trim();
}

// A button for `label`. A class icon-<name> makes it an icon button: chat.css draws the icon (icons/ui/<name>.svg) and the label, kept
// in .btn-label and as the tooltip, is what the bar of icon buttons draws out of sight. No SVG goes into an answer's DOM.
function actionButton(label, onClick, className = "ghost") {
  const button = document.createElement("button");
  button.type = "button";
  button.className = className;
  if (/\bicon-\w+/.test(className)) {
    button.title = label;
    button.append(Object.assign(document.createElement("span"), { className: "btn-label", textContent: label }));
  } else button.textContent = label;
  button.addEventListener("click", () => onClick(button));
  return button;
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob), link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// heavy libraries load on first use; one script element per file however many blocks ask
const scriptLoads = new Map();
function loadScript(src) {
  if (!scriptLoads.has(src)) scriptLoads.set(src, new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.onload = resolve;
    script.onerror = () => { scriptLoads.delete(src); script.remove(); reject(new Error("Could not load " + src)); };
    document.head.append(script);
  }));
  return scriptLoads.get(src);
}
