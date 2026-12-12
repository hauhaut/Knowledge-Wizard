"use strict";

// Cards and answers as Markdown, for the exports, the vault note and every copy: visualCardMarkdown writes one card and
// visualMarkdown every card in a text. It loads after visuals.js and the block files, whose types write their own parts.

// The card as Markdown: a bold title, then each block; tables for stats, bars and matrices, lists for tiles, ✓ and ✗ for states. Every
// string of the card is first made Markdown that reads back as the same text, as it is plain text on the card: backslashes and what starts
// emphasis, code, links, images, HTML, entities, math, headings, lists and strikethrough are escaped, line breaks become spaces, and an
// address or e-mail address cannot become a link. (Rich text parses this Markdown: the 1.1.0 release verification found card text turning
// into live links, headings and code there.)
function visualCardMarkdown(given) {
  const literal = text => text.replace(/\s*\n\s*/g, " ").replace(/[\\`*_[\]<>#!~&$@]/g, "\\$&").replace(/:\/\//g, "\\://").replace(/\bwww\./gi, www => www.slice(0, 3) + "\\.")
    .replace(/^(\d+)([.)])(?=\s|$)/, "$1\\$2").replace(/^[-+](?=\s|$)/, "\\$&"); // a list marker is a number and . or ), or - or +, then a space
  const escaped = value => (typeof value === "string" ? literal(value) : Array.isArray(value) ? value.map(escaped)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, escaped(inner)])) : value);
  const card = escaped(given);
  return [visualJoin(card.title && `**${card.title}**` + (card.aside ? " · " + card.aside : ""), card.subtitle),
    ...card.blocks.flatMap(b => [VISUAL_BLOCKS[b.type].md(b), b.more ? `*and ${b.more.toLocaleString("en-US")} more*` : ""])].filter(Boolean).join("\n\n");
}

// Every closed ```visual fence in md that reads as a card, written as that card's Markdown; the rest of md as the panel shows it. Exports,
// the vault note and every copy go through here, and a Markdown viewer or converter that keeps raw HTML would run what the panel drops. So
// md is read as the panel reads it, then as a plain Markdown reader does (no formulas, footnotes or folds), and in each reading what the
// panel does not draw is rewritten where it stands and the rest kept as written: an image (the panel loads none) becomes its alt text and
// address, a link to anything but a web address its text (and its address when that is not its text), a link definition to such an
// address goes, raw HTML stays when it is whole and the panel keeps all of it and is otherwise what the panel's sanitizer leaves, and a
// formula a plain reader would find HTML in gets \lt for its <. A footnote's links resolve by the text's definitions, as in the panel.
// A third reading finds a block of raw HTML where CommonMark does, which marked's own rules do not everywhere: such a block also opens
// inside a paragraph, a table, a heading or a definition at <?, <! and <![CDATA[, at a block tag whose name a tab or the line's end
// follows and at the block tags of each CommonMark version, and it runs to the end of the line that closes it (any of </pre>, </script>,
// </style> and </textarea> for each of those four; --> ?> ]]> and > for a comment, an instruction, CDATA and a declaration), else to a
// blank line. The three readings are repeated until none changes the text, so what one writes the others have read. A < the panel
// draws as text at the start of a line is written &lt;, which is that text to a reader of Markdown and to one of HTML, and a fence the
// text leaves open is closed where the text ends, as the panel draws it, so that a text joined to others (a conversation, a note of the
// vault) takes none of what follows it into its code or its HTML.
// Readers differ in more than these readings can follow, so the text that comes out is read back by readers that are not the panel's
// (visualForeign), and one that any of them reads as something the panel does not draw is written as the HTML the panel draws.
const visualPlainReader = new marked.Marked();
// What readers other than the panel's make of a text, each keeping raw HTML and every address, as a converter that trusts its input
// does: marked as it comes, and micromark (vendor/micromark.min.js) as CommonMark and with GitHub's extensions. null where there is
// no page to parse their HTML in (the unit tests).
const visualForeign = micromarkLib && [md => visualPlainReader.parse(md), md => micromarkLib.micromark(md, { allowDangerousHtml: true, allowDangerousProtocol: true }),
  md => micromarkLib.micromark(md, { allowDangerousHtml: true, allowDangerousProtocol: true, extensions: [micromarkLib.gfm()], htmlExtensions: [micromarkLib.gfmHtml()] })];
// A paragraph put after a text to see that the text takes nothing after it: bold, then code that would be a tag as HTML
const VISUAL_END = "\n\n---\n\n**kw-end** `<kw-end>`";
// The elements and attributes of what the panel draws (render.js SANITIZE), of the block an export writes HTML in, and of what
// readers make of tasks and footnotes
const VISUAL_HELD = new Set([...SANITIZE.ALLOWED_TAGS, "div", "section", "input"]), VISUAL_ATTRS = new Set([...SANITIZE.ALLOWED_ATTR, "class", "id", "type", "disabled", "checked"]);
// groups 1 to 5: the closing the block waits for
const HTML_OPENS = "<(?:(pre|script|style|textarea)(?=[ \\t>\\n]|$)|(!--)|(\\?)|(!\\[CDATA\\[)|(![a-z])|/?(?:address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|meta|nav|noframes|ol|optgroup|option|p|param|search|section|source|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul)(?=[ \\t\\n]|/?>|$))";
const HTML_OPEN = new RegExp("^ {0,3}" + HTML_OPENS, "i"), HTML_NEXT = new RegExp("\\n {0,3}" + HTML_OPENS, "i");
// any one tag alone on its line opens a block too, where no paragraph is open
const HTML_TAG_LINE = /^ {0,3}(?:<[a-z][a-z0-9-]*(?:[ \t]+[a-z_:][\w.:-]*(?:[ \t]*=[ \t]*(?:[^ \t\n"'=<>`]+|'[^'\n]*'|"[^"\n]*"))?)*[ \t]*\/?>|<\/[a-z][a-z0-9-]*[ \t]*>)[ \t]*(?:\n|$)/i;
const HTML_TAG_NEXT = new RegExp(HTML_NEXT.source + "|\\n" + HTML_TAG_LINE.source.slice(1), "i");
// A table, a heading of two lines and a definition end where such a block opens (at a lone tag too, with tagLine). To CommonMark a
// definition is a paragraph first: its address in <> holds no < and no > of its own, and none of its later lines opens another block.
const htmlCuts = tagLine => Object.fromEntries(["table", "lheading", "def"].map(name => [name, function (src) {
  const read = this.rules.block[name].exec(src), at = (read?.[0] ?? "").search(tagLine ? HTML_TAG_NEXT : HTML_NEXT);
  if (name === "def" && read && (/^<.*[<>]/.test(read[2].slice(0, -1)) || /\n {0,3}(?:[#>*+_=<-]|`{3}|~{3}|\d{1,9}[.)])/.test(read[0].trimEnd()))) return undefined;
  return at < 0 ? false : marked.Tokenizer.prototype[name].call(this, src.slice(0, at + 1));
}]));
const htmlBlocks = tagLine => ({
  name: "html", level: "block",
  start: src => { const at = src.search(HTML_NEXT); return at < 0 ? undefined : at + 1; },
  tokenizer(src) {
    const open = HTML_OPEN.exec(src) || (tagLine && HTML_TAG_LINE.test(src) && []);
    if (!open) return;
    const closing = open[1] ? /<\/(?:pre|script|style|textarea)>/i : open[2] ? /-->/ : open[3] ? /\?>/ : open[4] ? /\]\]>/ : open[5] && />/;
    const found = (closing || /\n[ \t]*(?:\n|$)/).exec(src), end = !found ? -1 : closing ? src.indexOf("\n", found.index + found[0].length) : found.index;
    const raw = end < 0 ? src : src.slice(0, end + 1);
    return { type: "html", block: true, raw, text: raw };
  },
});
const visualBlockReader = new marked.Marked({ tokenizer: htmlCuts(true), extensions: [htmlBlocks(true)] });
// The fourth reading is of a reader with no tables and no block for a lone tag, to which a table's lines and the lines under such a tag
// are a paragraph: what the others take for code or for HTML there is Markdown to it.
const visualBareReader = new marked.Marked({ gfm: false, tokenizer: { ...htmlCuts(false), html: () => undefined }, extensions: [htmlBlocks(false)] });
function visualMarkdown(md) {
  const template = html => Object.assign(document.createElement("template"), { innerHTML: html });
  const decode = text => Object.assign(document.createElement("textarea"), { innerHTML: text }).value;
  const web = href => /^https?:\/\//i.test(decode(href));
  // text that reads back as itself: no emphasis, code, link, image, HTML, entity, formula, table cell or autolink
  const literal = text => text.replace(/[\\`*_[\]<>!~&$|@]/g, "\\$&").replace(/:\/\//g, "\\://").replace(/\bwww\./gi, www => www.slice(0, 3) + "\\.");
  // what the panel keeps of some HTML: what its sanitizer leaves, a link only to a web address (webLinks)
  const kept = html => {
    const drawn = template(DOMPurify.sanitize(html, SANITIZE));
    drawn.content.querySelectorAll("a[href]").forEach(a => /^https?:\/\//i.test(a.getAttribute("href")) || a.removeAttribute("href"));
    return drawn;
  };
  // a comment draws nothing and runs nothing
  const uncommented = drawn => {
    const walk = document.createTreeWalker(drawn.content, NodeFilter.SHOW_COMMENT), comments = [];
    while (walk.nextNode()) comments.push(walk.currentNode);
    comments.forEach(comment => comment.remove());
    return drawn.innerHTML.trim();
  };
  // HTML written as a block of its own: in a <div>, without the blank lines that would end it and hand the rest to the Markdown reader
  const htmlBlock = drawn => { const body = drawn.innerHTML.trim().replace(/\n(?:[ \t]*\n)+/g, "\n"); return body && `<div>${body}</div>`; };
  const html = (token, held, loose) => {
    // an end tag stands for its element; HTML is whole when what follows it is not read into it: by the browser (an open attribute,
    // comment or <textarea>), or by a Markdown reader, which reads a <pre>, <script>, <style> or <textarea>, a comment, an
    // instruction, CDATA or a declaration on to a closing of its own and takes all that comes before one for HTML. In a list item
    // or a quote (held) a block is written on one line, and it is rewritten when a later line of it is not indented as far as it is
    // (loose): a reader that does not let such a line continue the item or the quote reads it, and what follows, outside the block.
    const end = /^<\/([a-z][\w-]*)\s*>$/i.exec(token.raw.trim()), source = end ? `<${end[1]}></${end[1]}>` : token.raw, clean = kept(source);
    const opens = token.block && /^ {0,3}<(?:(pre|script|style|textarea)(?=[\s>]|$)|(!--)|(\?)|(!\[CDATA\[)|(![a-z]))/i.exec(token.raw);
    const closed = !opens || (opens[1] ? new RegExp(`</${opens[1]}>`, "i") : opens[2] ? /-->/ : opens[3] ? /\?>/ : opens[4] ? /\]\]>/ : />/).test(token.raw.slice(opens[0].length));
    if (!loose && closed && uncommented(template(source)) === uncommented(clean) && template(token.raw + "<kw-end></kw-end>").content.querySelector("kw-end")) return;
    if (end) return "";
    // an inline tag's element is closed by a tag of its own; a block already written so stays
    const made = token.block ? (held ? htmlBlock(clean).replace(/\n/g, "&#10;") : htmlBlock(clean)) + /\s*$/.exec(token.raw)[0] : clean.innerHTML.replace(/<\/[\w-]+>$/, "");
    return made === token.raw ? undefined : made;
  };
  const plainHtml = text => { let found = false; marked.walkTokens(marked.Lexer.lexInline(text), t => { found ||= t.type === "html"; }); return found; };
  let links;
  // A footnote's mark and its text when that text is one word: a plain reader takes them for a link and its definition. They stay as
  // written while the address is a place in the document's own folder, as the browser resolves it: no scheme and no host of its own.
  const beside = href => { try { return new URL(href, "https://kw.invalid/in/").href.startsWith("https://kw.invalid/in/"); } catch { return false; } };
  const note = token => /^ {0,3}\[\^/.test(token.raw) && beside(decode(token.href));
  // first: whether the token starts its line, where raw HTML may open a block. Text after an inline <pre>, <code>, <kbd> or <script>
  // (escaped) is written out as it is by marked, so its < is HTML to that reader wherever it stands.
  const replace = (token, first = true, held = false, loose = false) => {
    if (token.type === "text" && !token.tokens) {
      const made = token.raw.replace(token.escaped ? /()<(?=[a-z/!?])/gi : first ? /(^|\n[ \t]*)<(?=[a-z/!?])/gi : /(\n[ \t]*)<(?=[a-z/!?])/gi, "$1&lt;");
      return made === token.raw ? undefined : made;
    }
    // code of several lines is one line to every reader, and none of its lines opens a block when it is written as one
    if (token.type === "codespan" && /\n[ \t]*</.test(token.raw)) return token.raw.replace(/\n[ \t]*(?=<)/g, " ");
    if (token.type === "image") return [literal(token.text), token.href && `(${literal(decode(token.href))})`].filter(Boolean).join(" ");
    if (token.type === "link" && !web(token.href) && !note(token)) {
      if (!token.raw.startsWith("[")) return literal(token.text); // an autolink's text is its address
      const text = splice(token.text, edits(token.text, token.tokens)), address = literal(decode(token.href));
      return [text, address && !text.includes(address) && `(${address})`].filter(Boolean).join(" ");
    }
    if (token.type === "def") return web(token.href) || note(token) ? undefined : "";
    if (token.type === "html") return html(token, held, loose);
    if (/^math/.test(token.type)) return plainHtml(token.raw) || /\n[ \t]*<[a-z/!?]/i.test(token.raw) ? token.raw.replace(/<(?=[a-z/!?])/gi, "\\lt ") : undefined;
    const card = token.type === "code" && (token.lang || "").split(/\s/)[0].toLowerCase() === "visual" && fenceClosed(token.raw) && visualRead(token.text).card;
    if (card) return visualCardMarkdown(card) + "\n\n";
  };
  // Where each of tokens is in src from `at` on (its raw text, in order, as written or with the marks of quotes and lists that hold it,
  // and a table's escaped |), and what is written instead of each that changes. Throws when one is not found.
  const edits = (src, tokens, at = 0) => {
    const out = [];
    // deep: in a list item or a quote; need: where the first block of that item or quote stands on its line. Gives where this one does.
    const visit = (token, deep, need) => {
      let start = at, end = at;
      if (token.raw != null) { // a table cell has none
        const spot = spaces => {
          const find = new RegExp(token.raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ +/g, spaces).replace(/\n(?!$)/g, "\\n[ \\t>]*").replace(/\\\|/g, "\\\\?\\|"), "g");
          find.lastIndex = at;
          return find.exec(src);
        };
        const found = spot("$&") || spot("[ \\t]+"); // as written, else with a list's tabs, which are read as spaces
        if (!found) throw new Error("token not found");
        [start, end] = [found.index, found.index + found[0].length];
      }
      const lead = src.slice(src.lastIndexOf("\n", start - 1) + 1, start), held = deep && token.type === "html" && token.block, code = token.type === "code";
      // the column its first character stands in, and the marks of quotes before it
      const stands = { col: width(lead + /^[ \t]*/.exec(src.slice(start, end))[0]), quotes: lead.split(">").length - 1, start, end }, holder = holds(token) || token.type === "list_item";
      const loose = (held || deep && code) && src.slice(start, end).split("\n").slice(1).some(line => line.trim() && width(/^[ \t>]*/.exec(line)[0]) < stands.col);
      // A block of an item or a quote that opens on a line that only continues them (less indented than the item, or without the
      // quote's mark) is outside them to a reader that lets such a line continue a paragraph and nothing else: a blank line before
      // it ends the item or the quote to every reader.
      if (need && token.type !== "space" && (stands.col < need.col || stands.quotes < need.quotes)) out.push([start - lead.length, start - lead.length, "\n"]);
      let made = replace(token, /^(?:[ \t>]|[-+*][ \t]|\d{1,9}[.)][ \t])*$/.test(lead), held, held && loose);
      // a card is written for a fence that stands in the text as it was read
      const card = code && made !== undefined && src.slice(start, end) === token.raw;
      if (code && !card) {
        // Code in a list item or a quote. Behind a tab, readers count its indentation differently, and to some it is no code: its
        // list or quote is written as HTML. With a later line not indented as far as it is, it ends there to a reader that does
        // not let such a line continue the item or the quote: its lines are indented alike.
        if (deep && (/\t/.test(lead) || token.codeBlockStyle === "indented" && /(?:^|\n)[ >]*\t/.test(src.slice(start, end)))) throw new Error("code behind a tab");
        made = loose ? token.raw.replace(/\n(?=[^\n])/g, "\n" + lead.replace(/[^>\s]/g, " ")) : undefined;
      }
      if (made !== undefined) {
        if (card) end += /^\n*/.exec(src.slice(end))[0].length; // the card's own blank line stands for the ones after the fence
        // the block written for some HTML ends at a blank line, and takes the line after it when none stands between
        if (token.type === "html" && token.block && /^<div>[^]*[^\n]\n$/.test(made) && src[end] && src[end] !== "\n") made += "\n";
        out.push([start, end, made]);
        at = end;
        return stands;
      }
      at = start;
      // a quote's blocks stand behind one more mark; an item's first block stands past its mark, and its others where the first does
      let first = token.type === "blockquote" ? { col: 0, quotes: stands.quotes + 1 } : token.type === "list_item" ? { col: stands.col + 2, quotes: stands.quotes } : undefined, read = start;
      // a list or a quote whose text the reader leaves out of what it reads (it draws nothing for it) is written as HTML
      const marks = text => { if (holder && !/^(?:[\s>]|[-+*]|\d{1,9}[.)]|\[[ xX]\])*$/.test(text)) throw new Error("text left out"); };
      for (const [i, part] of inner(token).entries()) {
        const stood = visit(part, deep || holds(token), first);
        marks(src.slice(read, stood.start));
        read = Math.max(read, stood.end);
        if (token.type === "list_item" && !i) first = stood;
      }
      marks(src.slice(read, end));
      at = Math.max(at, end);
      return stands;
    };
    for (const token of tokens) visit(token, false);
    return out;
  };
  const holds = token => token.type === "list" || token.type === "blockquote";
  // the columns some indentation takes: a tab reaches the next fourth
  const width = text => [...text].reduce((col, c) => c === "\t" ? col + 4 - col % 4 : col + 1, 0);
  const inner = token => token.type === "footnote" ? footnoteTokens(token.text, links) : token.type === "table" ? [...token.header, ...token.rows.flat()]
    : token.type === "list" ? token.items : token.type === "details" ? [...token.summary, ...token.tokens] : token.tokens || [];
  // whether anything in a block may change: a block with nothing to change is kept as it is, wherever its parts are. A list and a
  // quote are decided where they stand in the text.
  const changes = token => { try { return holds(token) || replace(token) !== undefined || inner(token).some(changes); } catch { return true; } };
  const splice = (src, changes, at = i => i) => {
    let out = "", from = 0;
    for (const [start, end, text] of changes) { out += src.slice(from, at(start)) + text; from = at(end); }
    return out + src.slice(from);
  };
  const given = md;
  let was;
  for (let rounds = 0; was !== md && rounds < 5; rounds++) for (const reader of (was = md, [markdown, visualPlainReader, visualBlockReader, visualBareReader])) {
    // the reader reads \r\n as \n; the text keeps its line ends where nothing changes
    const text = md.replace(/\r\n?/g, "\n"), tokens = reader.lexer(text), written = [], at = [], last = tokens.at(-1);
    // a fence the text leaves open: [all of its opening up to its language, its marks]
    const fence = last?.type === "code" && !fenceClosed(last.raw) && /^ {0,3}(`{3,}|~{3,})[ \t]*/.exec(last.raw);
    if (md.includes("\r")) for (let i = 0; i <= md.length; i++) if (md[i] !== "\n" || md[i - 1] !== "\r") at.push(i);
    links = tokens.links;
    let from = 0;
    for (const block of tokens) {
      if (changes(block)) try { written.push(...edits(text, [block], from)); } catch {
        // a block that cannot be rewritten in place is written as the HTML the panel draws for it
        const drawn = kept(reader.parser([block]));
        restoreMarkers([drawn.content]);
        written.push([from, from + block.raw.length, htmlBlock(drawn) + "\n\n"]);
      }
      from += block.raw.length;
    }
    // It is closed where the text ends. A card's stays the code the panel keeps it as: its data, under the name of what it is written in.
    const named = fence && /^visual(?=\s|$)/i.test(last.raw.slice(fence[0].length)) && text.length - last.raw.length + fence[0].length;
    if (named) written.push([named, named + 6, "json"]);
    md = splice(md, written, at.length ? i => at[i] : undefined);
    if (fence) md = md.replace(/\n?$/, "\n") + fence[1];
  }
  // Whether a reader's HTML of the text and VISUAL_END holds nothing the panel would not draw (an element or attribute of its own, a
  // box that is no disabled checkbox, a link to anything but a web address, a place in the document or a file beside it), and ends
  // with that paragraph as it was written, at the top level: nothing before it is left open.
  const read = reader => {
    try {
      const held = template(reader(md + VISUAL_END)).content, end = [...held.children].findLast(el => el.localName === "p");
      return [...held.querySelectorAll("*")].every(el => VISUAL_HELD.has(el.localName) && [...el.attributes].every(a => VISUAL_ATTRS.has(a.name) || /^(?:data|aria)-/.test(a.name))
          && (el.localName !== "input" || el.type === "checkbox" && el.disabled) && (!el.hasAttribute("href") || el.localName === "a" && (web(el.getAttribute("href")) || beside(el.getAttribute("href")))))
        && end?.children.length === 2 && end.innerHTML === "<strong>kw-end</strong> <code>&lt;kw-end&gt;</code>";
    } catch { return false; }
  };
  if (was === md && (!visualForeign || visualForeign.every(read))) return md;
  // A text the readings do not settle on (what closes a fence to one opens one to another), or one another reader reads as something
  // the panel does not draw, is written as the HTML the panel draws for it.
  const drawn = kept(markdown.parse(given));
  restoreMarkers([drawn.content]);
  return htmlBlock(drawn);
}
