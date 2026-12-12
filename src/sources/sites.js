"use strict";

// Page-side code shared by the tab (injected with the vendored libraries) and the panel (fetchSource).
// Function declarations and var only: injecting the file into the same page again must not throw.
// The Google adapters (googleDoc, googleFile) are in sites-google.js, which goes wherever this file does.

var turndownService, turndownBase = "";

function htmlToMarkdown(input, url = "") {
  turndownBase = (input.baseURI || url).split("#")[0];
  if (!turndownService) {
    const td = turndownService = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced", bulletListMarker: "-", emDelimiter: "*", hr: "---" });
    td.use(turndownPluginGfm.gfm);
    // Rules added later win. Image addresses and data URIs only cost characters; alt text keeps the words.
    td.addRule("image", { filter: "img", replacement: (_, node) => node.alt ? `[image: ${node.alt}]` : "" });
    td.addRule("emptyLink", { filter: node => node.nodeName === "A" && !node.textContent.trim(), replacement: content => content });
    // Permalinks and footnote numbers point into the page: they say nothing to a reader of the text
    td.addRule("pageLink", {
      filter: node => node.nodeName === "A" && /^#|^$/.test((node.getAttribute("href") || "").replace(turndownBase + "#", "#")),
      replacement: content => /^[\s\p{P}\p{S}]*$/u.test(content) ? "" : content,
    });
    td.addRule("footnoteMarker", { filter: node => node.nodeName === "SUP" && /^\s*\[[^\]]{1,40}\]\s*$/.test(node.textContent), replacement: () => "" });
    td.addRule("blockSpan", { filter: node => node.hasAttribute("data-kw-block"), replacement: content => "\n" + content.trim() + "\n" });
    td.addRule("task", { filter: "kw-task", replacement: content => content === "x" ? "[x]" : "[ ]" });
    td.addRule("checkbox", { filter: node => node.type === "checkbox", replacement: (_, node) => node.checked ? "[x]" : "[ ]" });
    td.addRule("cell", {
      filter: ["th", "td"],
      replacement: (content, node) => (node.parentNode.firstElementChild === node ? "| " : " ") + content.replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim() + " |",
    });
    td.addRule("preformatted", {
      filter: node => node.nodeName === "PRE" && node.firstChild?.nodeName !== "CODE",
      replacement: (_, node) => "\n\n```\n" + node.textContent.replace(/\n$/, "") + "\n```\n\n",
    });
    td.addRule("math", {
      filter: "math",
      replacement: (_, node) => {
        const tex = (node.querySelector('annotation[encoding="application/x-tex"]')?.textContent || node.getAttribute("alttext") || node.textContent).trim();
        return node.getAttribute("display") === "block" ? "\n\n$$" + tex + "$$\n\n" : "$" + tex + "$";
      },
    });
  }
  return turndownService.turndown(input);
}

// HTML text -> Document whose relative links resolve against the page's address (and its own <base>, if it has one)
function parsePageHtml(html, url) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  const base = doc.createElement("base");
  base.href = new URL(doc.querySelector("base[href]")?.getAttribute("href") || "", url).href;
  doc.head.prepend(base);
  return doc;
}

// Text in open shadow roots is read (web components keep theirs there): each root whole, in reading order, up to SHADOW_ROOTS_MAX roots
// and PAGE_ELEMENTS_MAX nodes in them (with the page's own elements for the page Readability is given, as many as it takes). Past
// either, a host keeps only its own children. Closed roots cannot be reached.
var SHADOW_ROOTS_MAX = 10000, PAGE_ELEMENTS_MAX = 100000;

// The elements and text in a shadow root (not those of roots inside it), counted to limit + 1 at most
function shadowSize(root, limit) {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let n = 0;
  while (n <= limit && walker.nextNode()) n++;
  return n;
}

// Document -> { kind, url, title, site, byline, published, text, totalChars }; `text` is Markdown cut at
// maxChars, or "" when Readability found no article of at least 200 characters and the caller should use its plain-text extractor.
function extractFromDocument(doc, url, maxChars = Infinity) {
  const meta = n => doc.querySelector(`meta[property="${n}"], meta[name="${n}"]`)?.content || "";
  const day = value => (String(value || "").match(/^\d{4}-\d\d-\d\d/) || [""])[0];
  let article = null, text = "";
  try {
    text = githubThread(doc, url);
    const clone = text ? null : doc.cloneNode(true);
    if (clone && doc.defaultView) {
      // Readability sees a clone without styles or shadow roots; carry over what the live page shows. Hidden content is dropped, spans
      // the stylesheet lays out as blocks stay on their own lines, and a host holds what its open root shows: the root's nodes, a slot
      // replaced by the page's nodes it shows, else by its own. The walk goes down the page and the clone in step, in reading order,
      // keeping a host's own nodes aside for its slots. A slot met through another slot is walked in turn, so each is checked for being
      // hidden and walked once. The root's nodes are copied into the clone's document, which runs no code and loads nothing.
      const pairs = [doc.body, clone.body], slotted = new Map(); // live, copy, live, copy, …
      let roots = 0, left = PAGE_ELEMENTS_MAX - clone.getElementsByTagName("*").length;
      while (pairs.length) {
        const copy = pairs.pop(), live = pairs.pop();
        if (live !== doc.body) {
          const display = doc.defaultView.getComputedStyle(live).display;
          if (display === "none" && copy.tagName !== "SCRIPT") { copy.remove(); continue; }
          if (/^(SPAN|LABEL|SMALL|TIME|CITE|MARK|ABBR)$/.test(copy.tagName) && !/^(inline|contents)/.test(display)) copy.setAttribute("data-kw-block", "");
        }
        const root = roots < SHADOW_ROOTS_MAX && left >= 0 && live.shadowRoot, size = root && shadowSize(root, left), shown = live.tagName === "SLOT" && live.assignedNodes();
        let from = live; // whose element children are walked next, beside the copy's
        if (root && size > left) left = -1; // a root too large ends the reading of roots
        else if (root) {
          roots++; left -= size;
          live.childNodes.forEach((node, i) => slotted.set(node, copy.childNodes[i]));
          copy.replaceChildren(); // node by node below: a spread of a host's or a root's nodes can pass the limit on a call's arguments
          for (const node of root.childNodes) copy.append(clone.importNode(node, true));
          from = root;
        } else if (shown?.length) {
          for (let i = shown.length - 1; i >= 0; i--) { const node = slotted.get(shown[i]); copy.after(node); if (node.nodeType === 1) pairs.push(shown[i], node); }
          copy.remove();
          continue;
        }
        for (let l = from.lastElementChild, c = copy.lastElementChild; l; l = l.previousElementSibling, c = c.previousElementSibling) pairs.push(l, c);
      }
    }
    if (clone) {
      // MediaWiki's "[edit]" links make Readability treat every section heading as clutter and drop it
      for (const el of clone.querySelectorAll(".mw-editsection")) el.remove();
      // Tables with headers are data: class names such as "ltx_guessed_headers" must not get them dropped as page furniture
      for (const table of clone.querySelectorAll("table:has(th)")) table.removeAttribute("class");
      // Readability removes form controls; checklists keep their state as a marker Turndown writes out
      for (const box of clone.querySelectorAll('input[type="checkbox"]')) box.replaceWith(Object.assign(clone.createElement("kw-task"), { textContent: box.checked ? "x" : "-" }), " ");
      // Pages above 100,000 elements skip Readability (it needs about 0.3 s there) so a tab is never held up for long
      article = new Readability(clone, { keepClasses: true, maxElemsToParse: PAGE_ELEMENTS_MAX, serializer: el => el }).parse();
    }
    if (article?.textContent.trim().length >= 200) {
      const root = article.content;
      for (const a of root.querySelectorAll("a[title]")) a.removeAttribute("title");
      // LaTeXML (arXiv) lays display equations out in tables: keep the formula, not the table
      for (const eq of root.querySelectorAll("table.ltx_equation, table.ltx_eqn_table")) eq.replaceWith(...eq.querySelectorAll("math"));
      // GFM tables need a heading row: promote the first row of tables without one, and drop empty rows
      for (const table of root.querySelectorAll("table")) {
        for (const row of [...table.rows]) if (!row.textContent.trim()) row.remove();
        const first = table.rows[0];
        if (!first) table.remove();
        else if (![...first.cells].every(cell => cell.nodeName === "TH")) {
          for (const cell of first.cells) { const th = root.ownerDocument.createElement("th"); th.append(...cell.childNodes); cell.replaceWith(th); }
        }
      }
      text = htmlToMarkdown(root, url);
    }
  } catch (e) {
    text = ""; // a parser failed on this page: the caller falls back to its plain-text extractor
  }
  return {
    kind: "article",
    url,
    title: meta("og:title") || article?.title || doc.title,
    site: meta("og:site_name") || article?.siteName || "",
    byline: meta("author") || meta("article:author"),
    published: day(meta("article:published_time")) || day(article?.publishedTime),
    text: text.slice(0, maxChars),
    totalChars: text.length,
  };
}

// The text an element shows, as innerText gives it, with what open shadow roots in it show, where they show it: innerText reads none of
// a root, and gives the nodes a slot shows where they sit in the page. Roots are read within the bounds above. Hosts, slots
// that show nodes and the elements holding them are walked, as innerText would: a block on its own lines, a table cell followed by a
// tab and a table row by a line, a walked element's own text spaced as its white-space style says. Everything else is read by innerText.
function pageText(el) {
  const doc = document, hosts = new Set(), walked = new Set(), trees = [doc.createTreeWalker(el, NodeFilter.SHOW_ELEMENT)]; // the tab's page
  const mark = node => { while (node && !walked.has(node)) { walked.add(node); node = node.parentNode?.nodeType === 11 ? node.parentNode.host : node.parentNode; } };
  let left = PAGE_ELEMENTS_MAX;
  while (trees.length) { // the roots to read, each right after its host, and what they hold
    const node = trees.at(-1).nextNode();
    if (!node) { trees.pop(); continue; }
    if (trees.length > 1 && node.tagName === "SLOT" && node.assignedNodes().length) mark(node);
    const root = hosts.size < SHADOW_ROOTS_MAX && left >= 0 && node.shadowRoot, size = root && shadowSize(root, left);
    if (root && size > left) left = -1; // a root too large ends the reading of roots
    else if (root) { left -= size; hosts.add(node); mark(node); trees.push(doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT)); }
  }
  if (!hosts.size) return el.innerText;
  const view = doc.defaultView;
  // the line breaks a block asks for around its text (MathML's elements are "block math")
  const lines = (node, display) => node.tagName === "P" ? 2 : /^(block|flow-root|flex|grid|table|list-item|table-caption)( |$)/.test(display) ? 1 : 0;
  // those an element read by innerText asks for at its start (or end), with those of the blocks it opens (or ends) with, which its
  // innerText leaves out: down its first (last) shown children, to the first text
  const edge = (node, display, end) => {
    let n = lines(node, display);
    for (let kid = end ? node.lastChild : node.firstChild; kid;) {
      const shown = kid.nodeType === 1 && kid.tagName !== "BR" && view.getComputedStyle(kid).display;
      if (shown && shown !== "none") { n = Math.max(n, lines(kid, shown)); kid = end ? kid.lastChild : kid.firstChild; }
      else if ((kid.nodeType === 3 && kid.data.trim()) || kid.tagName === "BR") break;
      else kid = end ? kid.previousSibling : kid.nextSibling;
    }
    return n;
  };
  // items: text, numbers of line breaks a block asks for, [text, pre] for a walked element's own text, and true for a box on the line
  // that holds no text, after which a space is not at the start of the line. An element with no innerText (SVG, MathML) is walked.
  const items = [], stack = [el];
  while (stack.length) {
    const node = stack.pop();
    if (typeof node !== "object" || Array.isArray(node)) { items.push(node); continue; }
    if (node.tagName === "BR") { items.push("\n"); continue; }
    const style = view.getComputedStyle(node), display = style.display, after = display === "table-cell" ? (node.nextElementSibling ? "\t" : "") : display === "table-row" && (node.nextElementSibling || node.parentElement?.nextElementSibling) ? "\n" : "";
    if (display === "none" || (display !== "contents" && !node.checkVisibility())) continue;
    if (!walked.has(node) && display !== "contents" && typeof node.innerText === "string") {
      const text = node.innerText;
      items.push(edge(node, display), text || (display.startsWith("inline") && node.getBoundingClientRect().width > 0), edge(node, display, true), after);
      continue;
    }
    const shown = node.tagName === "SLOT" ? node.assignedNodes() : [], pre = /pre|break-spaces/.test(style.whiteSpace), visible = style.visibility === "visible";
    items.push(lines(node, display));
    stack.push(after, lines(node, display));
    for (const kid of [...(hosts.has(node) ? node.shadowRoot.childNodes : shown.length ? shown : node.childNodes)].reverse())
      if (kid.nodeType === 1) stack.push(kid);
      else if (kid.nodeType === 3 && visible) stack.push([kid.data, pre]);
  }
  // A run of line breaks is the longest of them, and none stands at either end. Spaces collapse, and one waits for what follows it: a
  // line break or a cell's end drops it (the end of a line), text or a box keeps it unless the line, or the cell, is empty so far, and
  // a box makes the line not empty for spaces, though it holds no text for the line breaks around it.
  // (the text's last character is kept aside: asking the growing string for it would copy the whole string each time)
  let text = "", last = "", breaks = 0, space = false, boxed = false;
  const put = piece => {
    const lead = space && (boxed || !(!text || breaks || last === "\n" || last === "\t")) && last !== " " ? " " : "";
    if (!piece && !lead) return;
    text += (text && breaks ? "\n".repeat(breaks) : "") + lead + piece;
    last = (piece || lead).at(-1); breaks = 0; space = false;
  };
  for (const item of items) {
    if (item === true) { put(""); boxed = true; }
    else if (item === "\t" || item === "\n") { space = boxed = false; put(item); }
    else if (typeof item === "number") { if (item) { breaks = Math.max(breaks, item); space = boxed = false; } }
    else if (Array.isArray(item) && !item[1]) {
      const words = item[0].replace(/[ \t\n\r\f]+/g, " "), core = words.trim();
      space ||= words.startsWith(" ");
      if (core) { put(core); space = words.endsWith(" "); }
    } else if (item) put(Array.isArray(item) ? item[0] : item);
  }
  return text;
}

// Issues and pull requests: the title, then every comment with its author, read from the page's own markup
function githubThread(doc, url) {
  if (!/^https:\/\/github\.com\/[^/]+\/[^/]+\/(issues|pull)\/\d+/.test(url)) return "";
  const heading = (doc.querySelector('meta[property="og:title"]')?.content || doc.title).replace(/ · GitHub$/, "");
  const actors = [...doc.querySelectorAll('[data-testid="actor-link"], a.author')], times = [...doc.querySelectorAll("relative-time[datetime]")];
  const before = (list, node) => list.filter(el => el.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
  const posts = [...doc.querySelectorAll('[data-testid="markdown-body"], .timeline-comment .comment-body')].map(body => {
    const who = before(actors, body)?.textContent.trim() || "unknown", when = before(times, body)?.getAttribute("datetime").slice(0, 10);
    return `**${who}**${when ? " · " + when : ""}:\n\n${htmlToMarkdown(body, url)}`;
  });
  return posts.length ? `# ${heading}\n\n` + posts.join("\n\n---\n\n") : "";
}

// ---------- site adapters ----------
// An address -> the page's content from the site's own interface. Each adapter takes (URL, signal, credentials) and returns a
// source, { pdfUrl }, a file to download and read ({ fileUrl, format, title, site, readNotes }), null when the site had nothing to give,
// or in a tab { error } when it says why it gives nothing (in the panel that message is thrown). They run in the tab (same origin, signed in) and in the panel,
// where an automated read (research, digests) passes credentials "omit" and sends no cookies (extract.js downloadSource); without
// it each request keeps its own (a tab's cross-origin APIs answer Access-Control-Allow-Origin *, which a credentialed request
// fails). Each asks a fixed host of that site's company, so a redirect is that company's.

var SITE_COMMENT_LIMIT = 200;
// A Google Docs, Sheets or Slides file (on docs.google.com) or a Drive file (on drive.google.com): its kind, the signed-in account it
// is opened in (/u/1/) and its ID, which is all [\w-] or no ID at all
var GOOGLE_FILE = /^\/(document|spreadsheets|presentation|file)\/(u\/\d+\/)?d\/([\w-]+)(?:\/|$)/;

function siteAdapter(url) {
  if (!URL.canParse(url)) return null;
  const { hostname, pathname, searchParams } = new URL(url), parts = pathname.split("/").filter(Boolean), google = GOOGLE_FILE.exec(pathname)?.[1];
  if (google && hostname === (google === "file" ? "drive.google.com" : "docs.google.com")) return google === "document" ? googleDoc : googleFile;
  if (/(^|\.)reddit\.com$/.test(hostname) && /^\/(r\/[^/]+\/)?comments\/\w+/.test(pathname)) return redditThread;
  if (hostname === "news.ycombinator.com" && pathname === "/item" && /^\d+$/.test(searchParams.get("id"))) return hackerNewsItem;
  if (hostname === "arxiv.org" && /^\/(abs|pdf)\/./.test(pathname)) return arxivPaper;
  if (hostname === "github.com" && parts.length >= 2) {
    if (parts[2] === "blob" && parts.length > 4) return githubFile;
    if (parts.length === 2 || (parts[2] === "tree" && parts.length === 4)) return githubRepo;
  }
  return null;
}

async function siteSource(url, signal, credentials) {
  const adapter = siteAdapter(url);
  if (!adapter) return null;
  try { return await adapter(new URL(url), signal, credentials); }
  // the site did not answer as expected: the caller reads the page itself. A message for the user (e.site) says why there is nothing to read.
  catch (e) { if (e.name === "AbortError" || e.site) throw e; return null; }
}

function sitePoints(n) { return n + (n === 1 ? " point" : " points"); }

// Code in a fence one backtick longer than any run of backticks inside it
function siteFence(code, info = "") {
  const fence = "`".repeat((code.match(/`+/g) || []).reduce((n, run) => Math.max(n, run.length + 1), 3));
  return `${fence}${info}\n${code}\n${fence}`;
}

// Comment trees as nested Markdown lists. nodes: [{ who, body, replies }]; shows SITE_COMMENT_LIMIT comments and says how many it left out.
function siteComments(nodes) {
  let left = SITE_COMMENT_LIMIT;
  const size = items => items.reduce((n, node) => n + 1 + size(node.replies), 0);
  const list = (items, depth) => {
    const pad = "  ".repeat(depth), lines = [];
    for (const node of items) {
      if (left-- <= 0) break;
      const [first, ...rest] = node.body.trim().split("\n");
      lines.push(`${pad}- ${node.who}${first ? ": " + first : ""}`, ...rest.map(line => line && pad + "  " + line));
      const replies = node.replies.length && list(node.replies, depth + 1);
      if (replies) lines.push(replies);
    }
    return lines.join("\n");
  };
  const text = list(nodes, 0), omitted = size(nodes) - SITE_COMMENT_LIMIT;
  return omitted > 0 ? `${text}\n\n${omitted} more ${omitted === 1 ? "comment is" : "comments are"} not shown.` : text;
}

async function hackerNewsItem(url, signal, credentials) {
  const res = await fetch(`https://hn.algolia.com/api/v1/items/${url.searchParams.get("id")}`, { signal, credentials });
  if (!res.ok) return null;
  const item = await res.json();
  const tree = items => items.map(c => ({ who: `**${c.author || "[deleted]"}**`, body: c.text ? htmlToMarkdown(c.text) : "", replies: tree(c.children || []) }));
  const title = item.title || `Comment by ${item.author}`, day = item.created_at.slice(0, 10);
  const text = [`# ${title}`, [item.points != null && sitePoints(item.points), item.author, day].filter(Boolean).join(" · "), item.url && `Link: ${item.url}`, item.text && htmlToMarkdown(item.text),
    item.children?.length && "## Comments\n\n" + siteComments(tree(item.children))].filter(Boolean).join("\n\n");
  return { kind: "article", url: url.href, title, site: "Hacker News", byline: item.author, published: day, text };
}

async function redditThread(url, signal, credentials) {
  const res = await fetch(`${url.origin}${url.pathname.replace(/\/$/, "")}.json?raw_json=1&limit=200&sort=top`, { signal, credentials: credentials ?? "include" });
  if (!res.ok) return null;
  const [listing, discussion] = await res.json(), post = listing.data.children[0].data;
  const tree = children => children.filter(c => c.kind === "t1").sort((a, b) => b.data.score - a.data.score).map(({ data: c }) => ({
    who: `**${c.author === "[deleted]" ? c.author : "u/" + c.author}** (${sitePoints(c.score)})`, body: c.body, replies: tree(c.replies?.data?.children || []),
  }));
  const day = new Date(post.created_utc * 1000).toISOString().slice(0, 10), comments = tree(discussion.data.children);
  const text = [`# ${post.title}`, `r/${post.subreddit} · u/${post.author} · ${sitePoints(post.score)} · ${day}`, !post.is_self && `Link: ${post.url}`, post.selftext,
    comments.length && "## Comments\n\n" + siteComments(comments)].filter(Boolean).join("\n\n");
  return { kind: "article", url: url.href, title: post.title, site: "Reddit", byline: post.author, published: day, text };
}

async function arxivPaper(url, signal, credentials) {
  const id = url.pathname.replace(/^\/(abs|pdf)\//, "").replace(/\.pdf$/, ""), html = `https://arxiv.org/html/${id}`;
  const res = await fetch(html, { signal, credentials });
  const page = res.ok && /html/.test(res.headers.get("content-type") || "") && extractFromDocument(parsePageHtml(await res.text(), html), html);
  return page?.text ? { ...page, site: "arXiv" } : { pdfUrl: `https://arxiv.org/pdf/${id}` };
}

async function githubRepo(url, signal, credentials) {
  const [owner, repo, , ref] = url.pathname.split("/").filter(Boolean), api = `https://api.github.com/repos/${owner}/${repo}`;
  const [readme, tree] = await Promise.all([
    fetch(`${api}/readme${ref ? "?ref=" + encodeURIComponent(ref) : ""}`, { signal, credentials, headers: { Accept: "application/vnd.github.raw+json" } }),
    fetch(`${api}/git/trees/${encodeURIComponent(ref || "HEAD")}?recursive=1`, { signal, credentials }),
  ]);
  if (!readme.ok && !tree.ok) return null;
  const files = tree.ok ? (await tree.json()).tree.filter(entry => entry.path.split("/").length <= 2).slice(0, 150).map(entry => `- ${entry.path}${entry.type === "tree" ? "/" : ""}`) : [];
  const text = [`# ${owner}/${repo}`, readme.ok && (await readme.text()).replace(/\r\n?/g, "\n").trim(), files.length && "## Files\n\n" + files.join("\n")].filter(Boolean).join("\n\n");
  return { kind: "article", url: url.href, title: `${owner}/${repo}`, site: "GitHub", text };
}

async function githubFile(url, signal, credentials) {
  const [owner, repo, , ref, ...path] = url.pathname.split("/").filter(Boolean);
  const res = await fetch(`https://raw.githubusercontent.com/${owner}/${repo}/${[ref, ...path].join("/")}`, { signal, credentials });
  if (!res.ok) return null;
  const code = (await res.text()).replace(/\r\n?/g, "\n").trimEnd(), extension = path.at(-1).match(/\.(\w+)$/)?.[1] || "";
  const notebook = /^ipynb$/i.test(extension) && notebookMarkdown(code, path.at(-1));
  const body = notebook ? notebook.text : /^(md|markdown)$/i.test(extension) ? code : siteFence(code, extension);
  return { kind: "article", url: url.href, title: `${owner}/${repo}/${path.join("/")}`, site: "GitHub", text: `# ${path.join("/")}\n\n${owner}/${repo} @ ${ref}\n\n${body}`, ...(notebook && { readNotes: notebook.readNotes }) };
}

// ---------- Jupyter notebooks ----------
// A notebook's JSON (nbformat 4) as Markdown: Markdown cells as written, code cells fenced in the notebook's language, each followed
// by its outputs: text to NOTEBOOK_OUTPUT_CHARS, an error as "name: value", a picture or HTML as a mark, never their data. Read on
// GitHub and from an attached file (extract.js); name is the file's, for its messages.
var NOTEBOOK_MAX_CHARS = 50 * 2 ** 20, NOTEBOOK_MAX_CELLS = 5000, NOTEBOOK_OUTPUT_CHARS = 2000;

function notebookMarkdown(json, name) {
  const fail = text => Object.assign(new Error(text), { office: true }); // a message for the user, as the file readers give one
  if (json.length > NOTEBOOK_MAX_CHARS) throw fail(`${name} is more than 50 MB; Knowledge Wizard reads notebooks up to 50 MB.`);
  let notebook = null;
  try { notebook = JSON.parse(json); } catch { /* not JSON: refused below */ }
  if (!Array.isArray(notebook?.cells)) throw fail(`${name} is not a Jupyter notebook.`);
  const meta = notebook.metadata || {}, language = String(meta.language_info?.name || meta.kernelspec?.language || "").replace(/[^\w+#.-]/g, "");
  const lines = value => (Array.isArray(value) ? value.join("") : String(value ?? "")).replace(/\r\n?/g, "\n").trimEnd();
  const count = (n, what) => `${n.toLocaleString("en-US")} ${what}${n === 1 ? "" : "s"}`;
  let images = 0;
  const output = out => {
    const data = out?.data || {};
    if (out?.output_type === "error") return siteFence(`${out.ename}: ${out.evalue}`, "output");
    if (Object.keys(data).some(type => type.startsWith("image/")) || (data["text/html"] && data["text/plain"] == null)) return images++, "[image output]";
    const text = lines(out?.output_type === "stream" ? out.text : data["text/plain"]);
    return text.length > NOTEBOOK_OUTPUT_CHARS ? siteFence(text.slice(0, NOTEBOOK_OUTPUT_CHARS), "output") + `\n[Output cut: 2,000 of ${text.length.toLocaleString("en-US")} characters]`
      : text && siteFence(text, "output");
  };
  const cells = notebook.cells.slice(0, NOTEBOOK_MAX_CELLS).map(cell => {
    const source = lines(cell?.source);
    if (cell?.cell_type === "code") return [source && siteFence(source, language), ...(Array.isArray(cell.outputs) ? cell.outputs : []).map(output)].filter(Boolean).join("\n\n");
    return source.replace(/!\[([^\]]*)\]\(data:[^)]*\)/g, (_, alt) => alt ? `[image: ${alt}]` : ""); // a picture in the text keeps its description
  });
  const left = notebook.cells.length - NOTEBOOK_MAX_CELLS;
  return { text: cells.filter(Boolean).join("\n\n"), readNotes: ["Notebook", count(notebook.cells.length, "cell"), images && count(images, "image output") + " not read", left > 0 && count(left, "cell") + " past 5,000 not read"].filter(Boolean) };
}
