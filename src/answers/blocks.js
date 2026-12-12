"use strict";

// ---------- blocks ----------
// GitHub-style callouts, footnotes, <details> with markdown inside, and heading ids with a contents list.
const CALLOUTS = { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" };
let scopeCount = 0;

markdown.use({ extensions: [
  {
    // a closed <details>…</details> pair holds markdown blocks; an unclosed one, as in a stream, stays raw html
    name: "details", level: "block",
    start: src => src.search(/(?<=\n) {0,3}<details[\s>]/i),
    tokenizer(src) {
      const open = /^ {0,3}<details(\s[^>]*)?>[ \t]*(?:\n|$)/i.exec(src);
      if (!open) return;
      const tags = /<(\/?)details(?:\s[^>]*)?>/gi;
      tags.lastIndex = open[0].length;
      for (let depth = 1, tag; (tag = tags.exec(src));) {
        depth += tag[1] ? -1 : 1;
        if (depth) continue;
        const after = /^[ \t]*(?:\n|$)/.exec(src.slice(tags.lastIndex));
        if (!after) return;
        const inner = src.slice(open[0].length, tag.index), summary = /^\s*<summary(?:\s[^>]*)?>([\s\S]*?)<\/summary>\s*/i.exec(inner);
        const top = this.lexer.state.top;
        this.lexer.state.top = true;
        const tokens = this.lexer.blockTokens(summary ? inner.slice(summary[0].length) : inner, []);
        this.lexer.state.top = top;
        return { type: "details", raw: src.slice(0, tags.lastIndex + after[0].length), open: /\bopen\b/i.test(open[1] || ""), summary: this.lexer.inlineTokens((summary?.[1] || "Details").trim()), tokens };
      }
    },
    renderer(token) { return `<details${token.open ? " open" : ""}><summary>${this.parser.parseInline(token.summary)}</summary>${this.parser.parse(token.tokens)}</details>\n`; },
    childTokens: ["summary", "tokens"],
  },
  {
    name: "footnote", level: "block",
    start: src => src.search(/(?<=\n)\[\^[^\]\s]+\]:/),
    tokenizer(src) {
      const m = /^\[\^([^\]\s]+)\]:[ \t]*([^\n]*(?:\n(?: {2,4}|\t)[^\n]*)*)(?:\n|$)/.exec(src);
      if (m) return { type: "footnote", raw: m[0], label: m[1], text: m[2].replace(/\n(?: {2,4}|\t)/g, "\n") };
    },
    renderer: () => "",
  },
  {
    name: "footref", level: "inline",
    start: src => src.indexOf("[^"),
    tokenizer(src) {
      const m = /^\[\^([^\]\s]+)\]/.exec(src);
      if (m) return { type: "footref", raw: m[0], label: m[1] };
    },
    renderer: token => mark("f", token.label),
  },
] });

// a reference starts as its literal text; the pass below numbers it once the definitions are known
markers.f = label => {
  const ref = document.createElement("sup");
  ref.className = "fn-ref";
  ref.dataset.label = label;
  ref.textContent = `[^${label}]`;
  return ref;
};

const scopeOf = el => (el.kwScope ??= "kw" + ++scopeCount);

onRendered((el, { fresh }) => {
  for (const quote of select(fresh, "blockquote")) {
    const lead = quote.firstElementChild, first = lead?.firstChild;
    const m = lead?.localName === "p" && first?.nodeType === 3 && /^\[!(note|tip|important|warning|caution)\][ \t]*(?:\n|$)/i.exec(first.data);
    if (!m) continue;
    const kind = m[1].toLowerCase(), title = document.createElement("p");
    first.data = first.data.slice(m[0].length);
    if (!lead.textContent && !lead.firstElementChild) lead.remove();
    title.className = "callout-title";
    title.innerHTML = `<svg class="icon" aria-hidden="true"><use href="#i-${kind}"/></svg>`;
    title.append(CALLOUTS[kind]);
    quote.className = "callout";
    quote.dataset.callout = kind;
    quote.prepend(title);
  }
});

// a footnote's text as inline tokens, its links resolved by the definitions of the text it is in (the export reads it the same way)
const footnoteTokens = (text, links) => {
  const lexer = new marked.Lexer(markdown.defaults);
  lexer.tokens.links = links;
  return lexer.inlineTokens(text);
};

// footnotes: numbered by first reference, the defined text listed once each after the answer; a reference inside a footnote is
// numbered when its footnote is listed
onRendered((el, { tokens, streaming }) => {
  clearTimeout(el.kwNoteMath);
  const scope = scopeOf(el), defs = new Map(tokens.filter(t => t.type === "footnote").map(t => [t.label, t.text])), numbers = new Map();
  const number = refs => { for (const ref of refs) {
    const label = ref.dataset.label;
    if (!defs.has(label)) { ref.replaceChildren(`[^${label}]`); ref.removeAttribute("id"); continue; }
    const first = !numbers.has(label);
    if (first) numbers.set(label, numbers.size + 1);
    const link = document.createElement("a");
    link.href = `#${scope}-fn-${label}`;
    link.textContent = numbers.get(label);
    link.setAttribute("aria-label", "Footnote " + numbers.get(label));
    ref.replaceChildren(link);
    if (first) ref.id = `${scope}-fnref-${label}`; else ref.removeAttribute("id");
  } };
  number(el.querySelectorAll("sup.fn-ref"));
  if (!numbers.size) return;
  const section = document.createElement("section"), list = document.createElement("ol");
  section.className = "footnotes kw-chrome";
  section.kwChrome = "end";
  section.setAttribute("aria-label", "Footnotes");
  for (const [label, n] of numbers) { // a label numbered inside a footnote joins the list here
    const item = document.createElement("li"), back = document.createElement("a");
    item.id = `${scope}-fn-${label}`;
    item.innerHTML = DOMPurify.sanitize(marked.Parser.parseInline(footnoteTokens(defs.get(label), tokens.links), markdown.defaults), SANITIZE);
    restoreMarkers([item]);
    webLinks([item]);
    number(item.querySelectorAll("sup.fn-ref"));
    back.className = "fn-back";
    back.href = `#${scope}-fnref-${label}`;
    back.textContent = "↩";
    back.setAttribute("aria-label", "Back to reference " + n);
    item.append(" ", back);
    list.append(item);
  }
  section.append(list);
  el.append(section);
  // the list is drawn after the answer's formulas are typeset (math.js), and again on every frame of a stream: its own are typeset when
  // the answer is final, or when the stream pauses for a second (as a stopped one does)
  const pending = [...section.querySelectorAll(".math-pending")];
  if (!streaming) typesetAll(pending);
  else if (pending.length) el.kwNoteMath = setTimeout(() => typesetAll(pending.filter(node => node.isConnected)), 1000);
});

// heading ids (letters and digits of the text, repeats numbered) and, from four headings on, a contents list
onRendered(el => {
  const scope = scopeOf(el), headings = [...el.querySelectorAll("h1, h2, h3, h4, h5, h6")], seen = new Map();
  for (const h of headings) {
    const slug = plainText(h).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "") || "section", count = (seen.get(slug) || 0) + 1;
    seen.set(slug, count);
    h.id = `${scope}-${slug}${count > 1 ? "-" + count : ""}`;
  }
  // a reasoning block drawn later (Continue) goes before the list, so the list is not always the first child
  let toc = [...el.children].find(child => child.kwChrome === "toc") ?? null;
  if (headings.length < 4) { toc?.remove(); return; }
  if (!toc) {
    toc = document.createElement("nav");
    toc.className = "toc kw-chrome";
    toc.kwChrome = "toc";
    toc.setAttribute("aria-label", "Contents");
    toc.innerHTML = "<details><summary>Contents</summary><ol></ol></details>";
    el.prepend(toc);
  }
  const top = Math.min(...headings.map(h => Number(h.localName[1]))), signature = headings.map(h => h.id + h.localName).join();
  if (toc.kwSignature === signature) return;
  toc.kwSignature = signature;
  toc.querySelector("ol").replaceChildren(...headings.map(h => {
    const item = document.createElement("li"), link = document.createElement("a");
    item.className = "toc-l" + Math.min(Number(h.localName[1]) - top, 3);
    link.href = "#" + h.id;
    link.textContent = plainText(h);
    item.append(link);
    return item;
  }));
});
