"use strict";

// ---------- EPUB books (.epub) ----------
// A book's chapters in reading order (its spine), each a page ("## Chapter n: Title" and its text) read into Markdown the way a web page
// is (htmlToMarkdown). A chapter's title comes from the book's table of contents (the EPUB 3 navigation document, else the NCX of EPUB 2),
// else from its own first heading. Chapters are read by the XML scanner, not by the browser's XML parser: books hold HTML's named
// characters (&nbsp;) and unclosed <br> tags, on which that parser gives up the whole chapter, and the scanner lets the page paint as a
// long chapter unpacks. What it reads goes to htmlToMarkdown in pieces of about EPUB_PIECE characters, as markup that holds only text,
// structure, web links and picture descriptions: nothing a book names (pictures, styles, fonts, scripts, frames, objects) is fetched or run.
const EPUB_CHAPTERS = 2000, EPUB_PIECE = 4 * 2 ** 10, EPUB_PART = 16 * 2 ** 10;
const EPUB_VOID = /^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/;
// read with nothing they hold, and what each counts as: the head (title, styles, links), scripts, frames, objects, drawings and media
const EPUB_SKIP = { head: "", script: "", style: "", template: "", title: "", iframe: "objects", embed: "objects", object: "objects", svg: "images", video: "videos", audio: "sounds" };
// a chapter may be cut between the children of these without a change to its Markdown; a table cut in two repeats its header row
const EPUB_SPLIT = /^(html|body|div|section|article|main|header|footer|nav|aside|ul|ol|dl|table|thead|tbody|tfoot)$/;
const EPUB_LIST_ITEM = /^ *(?:-|\d+\.) /;
// fonts scrambled so that they are not copied (IDPF and Adobe font obfuscation): the rest of the book is open
const EPUB_FONT_KEYS = /^(http:\/\/www\.idpf\.org\/2008\/embedding|http:\/\/ns\.adobe\.com\/pdf\/enc#RC)$/;
const EPUB_FIX = /<(?![A-Za-z_\/!?])|<\/(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\s*>|<(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)\b((?:[^>"']|"[^"]*"|'[^']*')*?)\s*\/?>/gi;
const EPUB_DOCTYPE = /^(\s*(?:<\?[\s\S]*?\?>\s*|<!--[\s\S]*?-->\s*)*)<!DOCTYPE(?:[^>\["']|"[^"]*"|'[^']*'|\[[\s\S]*?\])*>/i;
const epubNames = new Map();

// A part's path from a link in another part, or null for an address or a path that climbs out of the book
function epubPath(from, href) {
  if (!href || /^[a-z][\w+.-]*:/i.test(href)) return null;
  let parts;
  try { parts = decodeURIComponent(href.split("#")[0]).split("/"); } catch { return null; }
  const out = href.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const p of parts) if (p === "..") { if (out.pop() === undefined) return null; } else if (p && p !== ".") out.push(p);
  return out.join("/");
}

// A part's text as the scanner takes it: without the document type that opens it (and any entities it declares). A chapter also gets
// HTML's named characters as numbers (as the browser knows them), its empty elements closed (<br> as <br/>) and a < that opens no tag
// as &lt;. state.failed says the file itself, not the markup, could not be read.
async function* epubXml(doc, path, html, state = {}) {
  const encoder = new TextEncoder(), chunks = doc.bytes(path);
  let decoder = null, s = "", head = true, done = false;
  while (!done) {
    let next;
    try { next = await chunks.next(); } catch (e) { state.failed = true; throw e; }
    done = next.done;
    if (!done) { decoder ||= new TextDecoder(next.value[0] === 0xff && next.value[1] === 0xfe ? "utf-16le" : next.value[0] === 0xfe && next.value[1] === 0xff ? "utf-16be" : "utf-8"); s += decoder.decode(next.value, { stream: true }); }
    else s += decoder?.decode() ?? "";
    if (head) { if (!done && s.length < XML_TAG_MAX) continue; s = s.replace(EPUB_DOCTYPE, "$1"); head = false; }
    // a tag or a reference cut at the end waits for the rest
    const keep = done ? s.length : /[<&][^<>&;]*$/.exec(s)?.index ?? s.length, out = s.slice(0, keep);
    s = s.slice(keep);
    // in parts of at most EPUB_PART, each ending after a tag, so that the work between two of the scanner's turns stays small
    for (let at = 0; at < out.length;) {
      let end = Math.min(out.length, at + EPUB_PART);
      if (end < out.length) { const gt = out.lastIndexOf(">", end - 1); if (gt >= at) end = gt + 1; }
      let part = out.slice(at, end);
      at = end;
      if (html) {
        const names = [...new Set(Array.from(part.matchAll(/&([A-Za-z][A-Za-z\d]{0,31});/g), m => m[1]))].filter(n => !XML_ENTITY[n] && !epubNames.has(n));
        if (names.length && epubNames.size < 10000) {
          const said = new DOMParser().parseFromString(names.map(n => `<p>&${n};</p>`).join(""), "text/html").body.children;
          names.forEach((n, i) => { const t = said[i]?.textContent ?? ""; epubNames.set(n, t && t !== `&${n};` ? Array.from(t, c => `&#${c.codePointAt(0)};`).join("") : null); });
        }
        part = part.replace(/&([A-Za-z][A-Za-z\d]{0,31});/g, (m, n) => (!XML_ENTITY[n] && epubNames.get(n)) || m)
          .replace(EPUB_FIX, (m, tag, attributes) => tag ? `<${tag}${attributes}/>` : m === "<" ? "&lt;" : "");
      }
      yield encoder.encode(part);
    }
  }
}

// One chapter: { markdown, heading (its first), cut }, or null when its markup cannot be read. room: the characters the book has left.
async function epubChapter(doc, path, count, room) {
  const stack = [], pieces = [], state = {}, escape = s => s.replace(/[&<>"]/g, c => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c]};`);
  let piece = "", skip = null, heading = null, inHeading = 0, said = "", markdown = "", last = "", cut = false;
  const closing = () => stack.map(e => e.open && `</${e.name}>`).reverse().join("");
  try {
    await xmlScan(epubXml(doc, path, true, state), {
      open(tag, a) {
        tag = tag.toLowerCase();
        if (skip) { if (tag === skip.tag) skip.n++; return; }
        if (Object.hasOwn(EPUB_SKIP, tag)) { skip = { tag, n: 1 }; if (EPUB_SKIP[tag]) count[EPUB_SKIP[tag]]++; return; }
        const table = stack.findLast(e => e.tag === "table");
        if (tag === "tr" && table) table.rows++;
        let attributes = "";
        const keep = (key, ok = /\S/) => { const v = xmlAttr(a, key); if (v != null && ok.test(v)) attributes += ` ${key}="${escape(v)}"`; };
        if (tag === "a") keep("href", /^(https?|mailto):/i);
        else if (tag === "img") { keep("alt"); if (!xmlAttr(a, "alt")?.trim()) count.images++; }
        else if (tag === "ol") keep("start", /^\d{1,9}$/);
        else if (tag === "math") { keep("alttext"); keep("display"); }
        else if (tag === "annotation") keep("encoding");
        // the first row of a table is its header, as a page's is
        const name = tag === "td" && table?.rows === 1 ? "th" : tag, open = tag === "html" || tag === "body" ? "" : `<${name}${attributes}>`;
        piece += open;
        if (EPUB_VOID.test(tag)) return;
        stack.push({ tag, name, open, rows: 0, items: 0, start: +xmlAttr(a, "start") || 1, at: piece.length - open.length });
        if (tag === "li" && stack.at(-2)?.tag === "ol") stack.at(-2).items++;
        if (/^h[1-6]$/.test(tag) && heading == null && !inHeading) { inHeading = stack.length; said = ""; }
      },
      // the spaces between a table's rows and cells are no cells
      text(t) { if (skip || (!t.trim() && /^(table|thead|tbody|tfoot|tr)$/.test(stack.at(-1)?.tag))) return; piece += escape(t); if (inHeading) said += t; },
      close(tag) {
        tag = tag.toLowerCase();
        if (skip) { if (tag === skip.tag && !--skip.n) skip = null; return; }
        const at = EPUB_VOID.test(tag) ? -1 : stack.findLastIndex(e => e.tag === tag);
        if (at < 0) return;
        while (stack.length > at) {
          const e = stack.pop();
          if (e.open) piece += `</${e.name}>`;
          if (e.tag === "tr") { const table = stack.findLast(x => x.tag === "table"); if (table?.rows === 1) table.header = piece.slice(e.at); }
          if (inHeading && stack.length < inHeading) { heading = said.replace(/\s+/g, " ").trim() || null; inHeading = 0; }
        }
        if (piece.length >= EPUB_PIECE && stack.every(e => EPUB_SPLIT.test(e.tag))) {
          pieces.push(piece + closing());
          piece = stack.map(e => e.tag === "ol" ? `<ol start="${e.start + e.items}">` : e.tag === "table" ? e.open + (e.header || "") : e.open).join("");
        }
      },
    }, { cut: true });
  } catch (e) {
    if (e.office || state.failed || doc.signal?.aborted) throw e;
    return null;
  }
  pieces.push(piece + closing());
  // The page gets a turn before each piece: a piece is a few milliseconds of work, and on a slow processor most of a turn. Turndown
  // parses each piece itself (an inert document). The text grows by appending and is never read whole here, which would copy all of it
  // each time. A piece that would pass `room` is cut at its last block that fits.
  for (const html of pieces) {
    await officeYield();
    doc.check();
    let md = htmlToMarkdown(html).trim();
    if (!md) continue;
    // the items of a list cut in two stay on consecutive lines
    const between = !markdown ? "" : EPUB_LIST_ITEM.test(md) && EPUB_LIST_ITEM.test(last) ? "\n" : "\n\n", left = room - markdown.length - between.length;
    if (md.length > left) { const end = md.lastIndexOf("\n\n", left); md = end > 0 ? md.slice(0, end) : ""; cut = true; }
    if (md) { markdown += between + md; last = md.slice(md.lastIndexOf("\n") + 1); }
    if (cut) break;
  }
  return { markdown, heading, cut };
}

async function readEpub(doc) {
  const { name } = doc, scan = (path, on, html) => path && doc.part(path) ? xmlScan(epubXml(doc, path, html), on, html && { cut: true }).then(() => true) : false;
  // DRM: a book whose encryption covers anything but its fonts
  let drm = false, data = null;
  await doc.scan("META-INF/encryption.xml", {
    open(tag, a) {
      if (tag === "EncryptedData") data = { key: "", uri: "" };
      else if (data && tag === "EncryptionMethod") data.key = xmlAttr(a, "Algorithm") || "";
      else if (data && tag === "CipherReference") data.uri = xmlAttr(a, "URI") || "";
    },
    close(tag) { if (tag === "EncryptedData" && data) { drm ||= !EPUB_FONT_KEYS.test(data.key) && !/\.(otf|ttf|woff2?)$/i.test(data.uri); data = null; } },
  });
  if (drm) throw officeError(`${name} is protected by DRM, which Knowledge Wizard cannot read.`);
  let opf = null;
  await doc.scan("META-INF/container.xml", { open(tag, a) { if (tag === "rootfile" && opf == null) opf = epubPath("", xmlAttr(a, "full-path")) || ""; } });
  if (!opf || !doc.part(opf)) throw officeError(`${name} is not a well-formed EPUB book.`);

  // the package: what the book says of itself, the files it holds and its reading order
  const items = new Map(), spine = [], meta = { creator: [] };
  let field = null, spineSize = 0, toc = null;
  await scan(opf, {
    open(tag, a) {
      if (tag === "item" && items.size < 20000) items.set(xmlAttr(a, "id"), { path: epubPath(opf, xmlAttr(a, "href")), type: (xmlAttr(a, "media-type") || "").toLowerCase(), nav: /(^|\s)nav(\s|$)/.test(xmlAttr(a, "properties") || "") });
      else if (tag === "itemref" && spineSize++ < EPUB_CHAPTERS) spine.push(xmlAttr(a, "idref"));
      else if (tag === "spine") toc = xmlAttr(a, "toc");
      else if (/^(title|creator|date)$/.test(tag) || (tag === "meta" && xmlAttr(a, "property") === "dcterms:modified")) field = { key: tag === "meta" ? "modified" : tag, text: "" };
    },
    text(t) { if (field && field.text.length < 1000) field.text += t; },
    close() {
      const text = field?.text.replace(/\s+/g, " ").trim();
      if (text && field.key === "creator") meta.creator.length < 20 && meta.creator.push(text); else if (text) meta[field.key] ??= text;
      field = null;
    },
  });

  // chapter titles: the navigation document's table of contents, else the NCX; the first entry for a chapter names it
  const titles = new Map(), entry = (path, title, level) => { title = title.replace(/\s+/g, " ").trim(); if (path && title && !titles.has(path)) titles.set(path, { title, level }); };
  const navPath = [...items.values()].find(i => i.nav && i.path)?.path;
  let inToc = false, depth = 0, link = null;
  try {
    await scan(navPath, {
      open(tag, a) {
        if (tag === "nav" && /(^|\s)toc(\s|$)/.test(xmlAttr(a, "type", /^http:\/\/www\.idpf\.org\/2007\/ops$/) || "")) inToc = true;
        else if (inToc && tag === "ol") depth++;
        else if (inToc && tag === "a") link = { path: epubPath(navPath, xmlAttr(a, "href")), text: "" };
      },
      text(t) { if (link && link.text.length < 1000) link.text += t; },
      close(tag) { if (tag === "nav") inToc = false; else if (inToc && tag === "ol") depth--; else if (tag === "a" && link) { entry(link.path, link.text, Math.max(depth, 1)); link = null; } },
    }, true);
  } catch (e) { if (e.office || doc.signal?.aborted) throw e; } // a table of contents that cannot be read names no chapter
  if (!titles.size) {
    const ncx = items.get(toc)?.path || [...items.values()].find(i => i.type === "application/x-dtbncx+xml")?.path, points = [];
    let label = null;
    await scan(ncx, {
      open(tag, a) {
        if (tag === "navPoint") points.push({ text: "" });
        else if (tag === "text" && points.length) label = points.at(-1);
        else if (tag === "content" && points.length) entry(epubPath(ncx, xmlAttr(a, "src")), points.at(-1).text, points.length);
      },
      text(t) { if (label && label.text.length < 1000) label.text += t; },
      close(tag) { if (tag === "text") label = null; else if (tag === "navPoint") points.pop(); },
    });
  }

  // the chapters, in the spine's order: a part the spine names twice is read once
  const count = { images: 0, videos: 0, sounds: 0, objects: 0, missing: 0, other: 0, damaged: 0, repeated: 0 }, pages = [], read = new Set();
  let text = "", produced = 0, cut = false;
  for (const idref of spine) {
    const item = items.get(idref);
    if (!item?.path || !doc.part(item.path)) { count.missing++; continue; }
    if (read.has(item.path)) { count.repeated++; continue; }
    read.add(item.path);
    if (!/^(application\/xhtml\+xml|text\/html)$/.test(item.type) && !(!item.type && /\.x?html?$/i.test(item.path))) { count.other++; continue; }
    const number = pages.length + 1, chapter = await epubChapter(doc, item.path, count, Math.max(0, READ_MAX_CHARS - produced));
    const toc = titles.get(item.path), title = toc?.title || chapter?.heading || "", heading = `## Chapter ${number}${title ? ": " + title : ""}`;
    if (!chapter) count.damaged++;
    const body = chapter ? chapter.markdown : "[This chapter could not be read: its markup is damaged.]", room = READ_MAX_CHARS - produced - (text ? 2 : 0);
    let page = body ? `${heading}\n\n${body}` : heading;
    if (page.length > room) { const end = page.lastIndexOf("\n\n", room); page = page.slice(0, end > 0 ? end : room); cut = true; }
    if (text) text += "\n\n";
    pages.push({ number, start: text.length, text: page, ...(title && { title }), level: toc?.level || 1 });
    text += page; produced = text.length;
    if (cut || chapter?.cut || produced >= READ_MAX_CHARS - 2) { cut = true; break; }
  }
  const plural = sheetPlural, modified = /^\d{4}-\d{2}-\d{2}/.exec(meta.modified || "")?.[0], published = /^\d{4}(-\d{2}(-\d{2})?)?/.exec(meta.date || "")?.[0];
  return {
    kind: "book", text, pages: pages.map(({ level, ...p }) => p), pageUnit: "ch", ...(pages.length && { totalPages: pages.length }),
    outline: pages.map(p => ({ title: p.title ?? `Chapter ${p.number}`, level: p.level, page: p.number, at: p.start })),
    ...(meta.title && { title: meta.title }), ...(meta.creator.length && { byline: meta.creator.join(", ") }), ...(published && { published }), ...(modified && { modified }),
    readNotes: ["Book", plural(pages.length, "chapter"), count.images && plural(count.images, "image") + " not read", count.videos && plural(count.videos, "video") + " not read",
      count.sounds && plural(count.sounds, "sound") + " not read", count.objects && plural(count.objects, "embedded object") + " not read",
      count.other && plural(count.other, "page") + " in another format not read", count.missing && plural(count.missing, "chapter") + " missing from the file",
      count.damaged && plural(count.damaged, "chapter") + " with damaged markup not read", count.repeated && plural(count.repeated, "chapter") + " listed twice, read once",
      spineSize > EPUB_CHAPTERS && `only the first ${EPUB_CHAPTERS.toLocaleString("en-US")} of ${spineSize.toLocaleString("en-US")} parts of the book read`,
      cut && `text past ${READ_MAX_CHARS.toLocaleString("en-US")} characters not read`].filter(Boolean),
  };
}
OFFICE_READERS.epub = readEpub;
