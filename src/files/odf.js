"use strict";

// ---------- OpenDocument: texts (.odt), spreadsheets (.ods) and presentations (.odp) ----------
// Each reads as its Office counterpart does: a text as a Word document (docx.js), its footnotes, comments and tracked changes listed at
// the end and its body as if every change were accepted; a spreadsheet into the spreadsheet digest (sheet-digest.js); a presentation
// slide by slide as a deck (pptx.js). content.xml holds the body, meta.xml the title, author and date, styles.xml the named styles and
// the headers and footers. A chart or a formula is a document of its own inside the file (Object 1/content.xml): a chart is read as the
// values it saved in its own table, a formula as its text. Nothing is fetched: links are written out, and linked pictures, objects,
// sections and sheet data are never opened.
const ODF_FURNITURE = /^(page-number|date-time|header|footer|page|handout)$/;
const ODF_CHARTS = { bar: "bar", line: "line", area: "area", circle: "pie", ring: "doughnut", scatter: "scatter", radar: "radar", "filled-radar": "radar", bubble: "bubble", stock: "stock" };
// every attribute of OpenDocument has a prefix, of whichever namespace it binds
const odfAttr = (a, name) => xmlAttr(a, name, /./);
const odfRepeat = (a, name, most) => Math.min(Math.max(+odfAttr(a, name) || 1, 1), most);

// A reference as OpenDocument writes it ($Sheet.$B$1, .B3:.E3) as Excel does (Sheet!$B$1, B3:E3); null for one that is not a cell or a
// range of one sheet
function odfRef(ref) {
  const parts = ref.split(":").map(p => /^\$?('(?:[^']|'')*'|[^.':$]*)?\.(\$?[A-Z]{1,3}\$?\d+|\$?[A-Z]{1,3}|\$?\d+)$/.exec(p.trim()));
  if (parts.length > 2 || parts.some(p => !p) || (parts[1]?.[1] && parts[1][1] !== parts[0][1])) return null;
  return (parts[0][1] ? parts[0][1] + "!" : "") + parts.map(p => p[2]).join(":");
}
// A formula as the file gives it, its namespace (of:) and = dropped, each reference in brackets written as Excel writes it and ; between
// arguments as , outside quoted text and {arrays}. Anything else stays as written, a reference across sheets or to another file too.
const odfFormula = f => f.replace(/^[\w-]+:=|^=/, "").replace(/"(?:[^"]|"")*"|\{[^}]*\}|\[([^\]]*)\]|;/g, (m, ref) => ref !== undefined ? odfRef(ref) ?? m : m === ";" ? "," : m);
// the same formula in every cell of a group reads the same with its relative references as offsets from its cell
const odfRelative = (f, r, c) => f.replace(/"(?:[^"]|"")*"|(?<![\w.$])(\$?)([A-Z]{1,3})(\$?)(\d+)(?![\w(])/g, (m, fixedColumn, column, fixedRow, row) =>
  column === undefined ? m : (fixedColumn ? column : `C[${sheetRef(column + "1").c - c}]`) + (fixedRow ? row : `R[${row - r}]`));

// The file's title, author and date, the charts and formulas it holds by folder ("Object 1"), and the styles of its parts. A file saved
// with a password says so in its manifest, and its parts cannot be read.
async function readOdf(doc) {
  const dirs = [], objects = new Map(), meta = {}, styles = new Map();
  let locked = false, field = null;
  await doc.scan("META-INF/manifest.xml", { open(tag, a) {
    const dir = /^(.+)\/$/.exec(odfAttr(a, "full-path") || "")?.[1], type = /opendocument\.(chart|formula)$/.exec(odfAttr(a, "media-type") || "")?.[1];
    if (tag === "encryption-data") locked = true; else if (tag === "file-entry" && dir && type && dirs.length < 1000) dirs.push([dir, type]);
  } });
  if (locked) throw officeError(`${doc.name} is password-protected. Open it, remove the password, and add it again.`);
  await doc.scan("meta.xml", {
    open(tag) { field = /^(title|initial-creator|creator|date)$/.test(tag) && meta[tag] == null ? tag : null; if (field) meta[field] = ""; },
    text(t) { if (field && meta[field].length < 1000) meta[field] += t; },
    close() { field = null; },
  });
  for (const [dir, type] of dirs) {
    let said = null, plain = "";
    if (type === "chart") objects.set(dir, { chart: await odfChart(doc, dir) });
    // a formula: the text it was typed as (its annotation), else the text of its MathML
    else if (await doc.scan(dir + "/content.xml", { open(tag) { if (tag === "annotation") said ??= ""; }, text(t) { if (said != null) said += t; else plain += t; } }))
      objects.set(dir, { formula: (said || plain).replace(/\s+/g, " ").trim() });
  }
  const clean = s => s?.replace(/\s+/g, " ").trim(), title = clean(meta.title), byline = clean(meta["initial-creator"]) || clean(meta.creator), modified = /^\d{4}-\d{2}-\d{2}/.exec(meta.date?.trim() || "")?.[0];
  if (doc.format === "odt") await doc.scan("styles.xml", odfStyles(styles));
  const fields = await (doc.format === "ods" ? readOds : readOdfText)(doc, { objects, styles, byline, modified });
  return { ...(title && { title }), ...(byline && { byline }), ...(modified && { modified }), ...fields };
}

// The handler that reads styles: paragraph styles by name ({ parent, display, outline, hidden }), list styles ("list:" + name → the levels
// that show numbers), and whether a page has a header or a footer (styles.headers)
function odfStyles(styles) {
  let style = null, list = null;
  return {
    open(tag, a) {
      if (tag === "style") styles.set(odfAttr(a, "name"), style = { parent: odfAttr(a, "parent-style-name"), display: odfAttr(a, "display-name") || odfAttr(a, "name") || "", outline: +odfAttr(a, "default-outline-level") || 0 });
      else if (tag === "list-style") styles.set("list:" + odfAttr(a, "name"), list = new Set());
      else if (tag === "list-level-style-number" && list && odfAttr(a, "num-format")) list.add(+odfAttr(a, "level") || 1);
      else if (style && ((tag === "table-properties" && odfAttr(a, "display") === "false") || (tag === "drawing-page-properties" && odfAttr(a, "visibility") === "hidden"))) style.hidden = true;
      else if (/^(header|footer)(-left|-first)?$/.test(tag)) styles.headers = true;
    },
    close(tag) { if (tag === "style") style = null; else if (tag === "list-style") list = null; },
  };
}

// A chart document as Markdown, written as the chart reader writes Office charts (office-charts.js), or "" when it holds no chart. Its
// series name their values and categories by ranges; the values come from the table the chart saved (local-table): by address where
// a range is in that table, else by position, the table being laid out as LibreOffice saves it (a column of categories, then a column
// for each series, its name in the first row). Ranges in that table are the chart's own, and are not written.
async function odfChart(doc, dir) {
  const grid = [], series = [], axes = [], types = [], stack = [], flat = new Set();
  let style = null, plot = null, title = null, cats = null, row = null, cell = null, heading = null;
  await doc.scan(dir + "/content.xml", {
    open(tag, a) {
      const parent = stack.at(-1);
      stack.push(tag);
      if (tag === "style") style = odfAttr(a, "name");
      else if (tag === "chart-properties" && odfAttr(a, "vertical") === "true") flat.add(style);
      else if (tag === "chart" && odfAttr(a, "class")) types.push(odfAttr(a, "class"));
      else if (tag === "title") heading = parent === "chart" ? "chart" : parent === "axis" ? (axes.push(""), "axis") : null;
      else if (tag === "plot-area") plot = odfAttr(a, "style-name");
      else if (tag === "categories") cats ??= odfAttr(a, "cell-range-address");
      else if (tag === "series" && series.length < 1000) { series.push({ values: odfAttr(a, "values-cell-range-address"), label: odfAttr(a, "label-cell-address") }); if (odfAttr(a, "class")) types.push(odfAttr(a, "class")); }
      else if (tag === "table-row" && grid.length <= 1000) grid.push(row = []);
      else if (tag === "table-cell" && row && row.length < 1000) row.push(cell = { text: "", value: odfAttr(a, "value"), type: odfAttr(a, "value-type") });
    },
    text(t) { if (heading === "chart") title = (title ?? "") + t; else if (heading === "axis") axes[axes.length - 1] += t; else if (cell && cell.text.length < 1000) cell.text += t; },
    close(tag) { stack.pop(); if (tag === "title") heading = null; else if (tag === "table-cell") cell = null; else if (tag === "table-row") row = null; else if (tag === "p" && heading === "chart") title += " "; },
  });
  title = title?.replace(/\s+/g, " ").trim();
  if (!series.length && !title) return "";
  const own = ref => /^local-table!(.+)$/.exec(odfRef(ref || "") || "")?.[1], shown = ref => ref && !own(ref) ? odfRef(ref)?.replace(/\$/g, "") ?? "" : "";
  const local = ref => {
    const [a, b = a] = (own(ref) || "").split(":").map(sheetRef), out = [];
    if (!a || !b) return null;
    for (let r = a.r; r <= b.r && out.length < 1000; r++) for (let c = a.c; c <= b.c && out.length < 1000; c++) out.push(grid[r - 1]?.[c]);
    return out;
  };
  const value = c => !c ? "" : /^(float|percentage|currency)$/.test(c.type) && c.value != null ? chartValue(c.value, c.type === "percentage" ? "0%" : "") : c.text.replace(/\s+/g, " ").trim();
  const named = [...new Set(types.map(type => { const kind = ODF_CHARTS[type.replace(/^chart:/, "")] ?? type.replace(/^chart:/, ""); return kind === "bar" && !flat.has(plot) ? "column" : kind; }))];
  const titles = axes.map(t => t.replace(/\s+/g, " ").trim()).filter(Boolean), categories = local(cats) ?? grid.slice(1).map(r => r[0]);
  const about = [(named.length ? named.join(" and ") + " " : "") + "chart", titles.length && `axis titles ${titles.map(t => `“${t}”`).join(", ")}`, shown(cats) && `categories ${shown(cats)}`].filter(Boolean);
  const lines = series.slice(0, CHART_SERIES).map((s, k) => {
    const name = (s.label && value(local(s.label)?.[0] ?? grid[0]?.[k + 1])) || `Series ${k + 1}`, from = shown(s.values) ? ` (${shown(s.values)})` : "";
    const points = (local(s.values) ?? grid.slice(1).map(r => r[k + 1])).map((c, i) => [value(c), value(categories[i])]).filter(([v]) => v);
    if (!points.length) return `- ${name}${from}: no values saved in the file`;
    return `- ${name}${from}: ${points.slice(0, CHART_POINTS).map(([v, cat]) => (cat ? cat + ": " : "") + v).join("; ")}${points.length > CHART_POINTS ? `; and ${points.length - CHART_POINTS} more points` : ""}`;
  });
  if (series.length > CHART_SERIES) lines.push(`- and ${series.length - CHART_SERIES} more series`);
  return [`Chart${title ? ` “${title}”` : ""} (${about.join("; ")})`, ...lines].join("\n");
}

// ---------- texts and presentations ----------
// frames holds what is open: paragraphs ({ text, after, changes, link }), tables ({ rows }) and drawings ({ draw, cls, paras, image,
// object, title, desc }). A paragraph's place decides where it goes: into a table's cell, a drawing's paragraphs (a text box, a slide's
// shape), or the body. In a text, a drawing goes into the paragraph that anchors it: a picture or a formula in its text, a text box's
// paragraphs after it, a chart after the paragraph at the top. caps holds what is read aside: a footnote, a comment, a tracked change.
async function readOdfText(doc, { objects, styles }) {
  const deck = doc.format === "odp", blocks = [], outline = [], frames = [], lists = [], caps = [], notes = new Map(), noteOrder = [], comments = [], changes = [], regions = new Map(), opened = new Map(), anchoring = new Map(), pages = [];
  const count = { images: 0, numbered: 0, equations: 0, charts: 0, read: 0, objects: 0, hidden: 0, notes: 0, comments: 0 }, STOP = {}, plural = sheetPlural;
  // a style and those it is based on, which give what it leaves out
  const paragraph = () => frames.findLast(f => f.after), chain = name => { const out = []; for (let s = styles.get(name); s && out.length < 20; s = styles.get(s.parent)) out.push(s); return out; };
  let skip = 0, inBody = false, slide = null, inNotes = false, produced = 0, cut = false, text = "", changed = 0, last = null;
  const room = n => produced + n + 2 <= READ_MAX_CHARS && (produced += n + 2) > 0;
  // a tracked change is counted, and the first 200 are kept to be listed; last is the latest of them all
  const track = change => { last = change; if (++changed <= 200) { changes.push(change); change.p?.changes.push(change); } };
  const emit = block => { if (!block) return; if (!room(block.length)) throw STOP; (slide ? slide.blocks : blocks).push(block); };
  const handlerStyles = odfStyles(styles);
  try {
    await doc.scan("content.xml", {
      open(tag, a) {
        if (!inBody) { if (tag === "body") inBody = true; else handlerStyles.open(tag, a); return; }
        if (skip || /-source$|^(sequence-decls|variable-decls|user-field-decls|forms|note-citation|page-thumbnail|ruby-text|event-listeners)$/.test(tag)) { skip++; return; }
        const p = paragraph(), cap = caps.at(-1), top = frames.at(-1);
        if (cap) {
          if (tag === "creator") cap.field = "author"; else if (tag === "date") cap.field = "date";
          else if (tag === "p" || tag === "h") { cap.field = "text"; if (cap.text) cap.text += " "; }
          else if (/^(insertion|deletion|format-change)$/.test(tag)) cap.kind = tag;
          else if (tag === "s" || tag === "tab" || tag === "line-break") cap.text += " ";
          return;
        }
        switch (tag) {
          case "p": case "h": {
            const list = lists.at(-1), item = list?.item, style = chain(odfAttr(a, "style-name"));
            const level = tag === "h" ? +odfAttr(a, "outline-level") || style.find(s => s.outline)?.outline || 1 : style.some(s => /^title$/i.test(s.display)) ? 1 : 0;
            frames.push({ text: "", after: [], changes: [], link: null, level, list: item && { depth: lists.length, numbered: styles.get("list:" + list.style)?.has(lists.length), first: item.first, header: item.header } });
            if (item) item.first = false;
            break;
          }
          case "s": if (p) p.text += " ".repeat(odfRepeat(a, "c", 100)); break;
          case "tab": if (p) p.text += " "; break;
          case "line-break": if (p) p.text += "\n"; break;
          case "a": if (p) p.link = { at: p.text.length, url: officeLink(odfAttr(a, "href") || "") }; break;
          case "note": { const key = "note" + noteOrder.length, n = noteOrder.push(key); if (p) p.text += `[^${n}]`; caps.push({ note: key, text: "", field: null }); break; }
          case "annotation": caps.push({ comment: true, name: odfAttr(a, "name"), author: "", date: "", text: "", field: null }); break;
          case "annotation-end": anchoring.delete(odfAttr(a, "name")); break;
          case "changed-region": caps.push({ region: odfAttr(a, "id"), kind: "", author: "", date: "", text: "", field: null }); break;
          case "change-start": { const region = regions.get(odfAttr(a, "change-id")); if (p && region?.kind === "insertion") opened.set(odfAttr(a, "change-id"), { region, p, at: p.text.length }); break; }
          case "change-end": {
            const o = opened.get(odfAttr(a, "change-id"));
            if (!o || o.p !== p) break;
            opened.delete(odfAttr(a, "change-id"));
            const said = p.text.slice(o.at).replace(/\s+/g, " ").trim();
            // a deletion right before an insertion of the same hand is a replacement
            if (said && last?.tag === "del" && last.p === p && last.at === o.at && last.author === o.region.author && last.with == null) last.with = said;
            else if (said) track({ tag: "ins", ...o.region, text: said, p });
            break;
          }
          case "change": { const region = regions.get(odfAttr(a, "change-id")); if (region?.kind === "deletion" && region.text) track({ tag: "del", ...region, p, at: p?.text.length }); break; }
          case "frame": case "custom-shape": case "rect": case "ellipse": case "polygon": case "polyline": case "path": case "circle": case "regular-polygon": case "caption": case "measure": case "line":
            frames.push({ draw: true, cls: odfAttr(a, "class") || (inNotes ? "notes" : ""), paras: [], image: false, object: null, title: "", desc: "" });
            break;
          case "image": if (top?.draw) top.image = true; break;
          case "object": if (top?.draw) top.object = (odfAttr(a, "href") || "").replace(/^\.\//, "").replace(/\/$/, ""); break;
          case "object-ole": if (top?.draw) { top.ole = true; count.objects++; } break;
          case "title": case "desc": if (top?.draw) top.field = tag; break;
          case "table": frames.push({ rows: [] }); break;
          case "table-row": top?.rows?.push([]); break;
          case "table-cell": case "covered-table-cell": for (let n = odfRepeat(a, "number-columns-repeated", 64); n > 0; n--) top?.rows?.at(-1)?.push({ text: "" }); break;
          case "list": lists.push({ style: odfAttr(a, "style-name") || lists.at(-1)?.style, item: null }); break;
          case "list-item": case "list-header": if (lists.length) lists.at(-1).item = { first: true, header: tag === "list-header" }; break;
          case "page": slide = { title: "", hidden: !!styles.get(odfAttr(a, "style-name"))?.hidden || odfAttr(a, "visibility") === "hidden", blocks: [], notes: [], comments: [] }; break;
          case "notes": inNotes = true; break;
        }
      },
      text(t) {
        const cap = caps.at(-1), top = frames.at(-1);
        if (skip || !inBody) return;
        if (cap) { if (cap.field && cap[cap.field].length < 10000) cap[cap.field] += t; return; }
        if (top?.draw && top.field) { top[top.field] += t; return; }
        const p = paragraph();
        if (!p) return;
        p.text += t;
        // a comment's open range (anchoring, by its name) takes text and paragraph ends until it holds the 100 characters it may show
        for (const [name, on] of anchoring) if ((on.text += t).length > 100) anchoring.delete(name);
      },
      close(tag) {
        if (!inBody) { handlerStyles.close(tag); return; }
        if (skip) { skip--; return; }
        const cap = caps.at(-1);
        if (cap && !(tag === "note" && cap.note) && !(tag === "annotation" && cap.comment) && !(tag === "changed-region" && cap.region)) { if (/^(creator|date)$/.test(tag)) cap.field = "text"; return; }
        const top = frames.at(-1);
        switch (tag) {
          case "note": caps.pop(); notes.set(cap.note, cap.text.replace(/\s+/g, " ").trim()); break;
          case "annotation": {
            caps.pop();
            const comment = { author: cap.author.replace(/\s+/g, " ").trim(), date: cap.date.trim().slice(0, 10), text: cap.text.replace(/\s+/g, " ").trim() };
            if (slide && !paragraph()) slide.comments.push(comment);
            else { comments.push(comment); if (cap.name) anchoring.set(cap.name, comment.on = { text: "" }); }
            break;
          }
          case "changed-region": caps.pop(); regions.set(cap.region, { kind: cap.kind, author: cap.author.replace(/\s+/g, " ").trim(), date: cap.date.trim().slice(0, 10), text: cap.text.replace(/\s+/g, " ").trim() }); break;
          case "title": case "desc": if (top?.draw) top.field = null; break;
          case "a": {
            const p = paragraph();
            if (!p?.link) break;
            const [, before, said, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text.slice(p.link.at));
            if (p.link.url && said) p.text = p.text.slice(0, p.link.at) + `${before}[${said}](${p.link.url})${after}`;
            p.link = null;
            break;
          }
          case "p": case "h": {
            const p = frames.pop(), said = p.text.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim(), into = frames.at(-1);
            if (p.changes.length) { const line = said.replace(/\s+/g, " "); for (const change of p.changes) change.line = line; } // one line, shared: a copy each is the paragraph times its changes
            for (const [name, on] of anchoring) if ((on.text += " ").length > 100) anchoring.delete(name);
            const cell = into?.rows?.at(-1)?.at(-1);
            if (cell) { if (said) cell.text += (cell.text && " ") + said.replace(/\s+/g, " "); }
            else if (into?.draw) { if (said) into.paras.push({ text: said, list: p.list }); into.paras.push(...p.after.map(block => ({ text: block, quoted: true }))); }
            else if (!into && !deck) {
              // a heading in a list is LibreOffice's numbered heading: a heading still
              const l = p.list, indent = "  ".repeat(Math.min((l?.depth || 1) - 1, 8));
              if (p.level >= 1 && p.level <= 9 && said) { emit("#".repeat(Math.min(p.level, 6)) + " " + said.replace(/\s+/g, " ")); outline.push({ title: said.replace(/\s+/g, " "), level: p.level, block: blocks.length - 1 }); }
              else if (said && l) { if (l.numbered && l.first) count.numbered++; emit(indent + (l.first && !l.header ? "- " : "  ") + said); }
              else emit(said);
              for (const block of p.after) emit(block);
            }
            break;
          }
          case "frame": case "custom-shape": case "rect": case "ellipse": case "polygon": case "polyline": case "path": case "circle": case "regular-polygon": case "caption": case "measure": case "line": {
            const d = frames.pop(), p = paragraph(), object = objects.get(d.object), descr = (d.desc || d.title).replace(/\s+/g, " ").trim();
            if (deck && !p) { odfShape(d, slide, object, descr, count, emit); break; }
            if (object?.formula != null) { if (p && object.formula) { p.text += ` $${object.formula}$ `; count.equations++; } }
            else if (d.object && !object) count.objects++; // linked from elsewhere, never opened
            else if (object) {
              count.charts++;
              if (descr && p) p.text += ` [chart: ${descr}] `;
              if (object.chart) { count.read++; if (p) p.after.push(object.chart); else emit(object.chart); }
            } else if (d.image && !d.ole) { if (!descr) count.images++; else if (p) p.text += ` [image: ${descr}] `; else emit(`[image: ${descr}]`); }
            if (!p) for (const para of d.paras) emit(para.text);
            else for (const para of d.paras) p.after.push(para.quoted ? para.text : "> " + para.text.replace(/\n/g, "\n> "));
            break;
          }
          case "table": {
            const rows = frames.pop().rows.filter(r => r.length), into = frames.at(-1)?.rows?.at(-1)?.at(-1);
            if (!rows.length) break;
            if (into) into.text += (into.text && " ") + rows.map(r => r.map(c => c.text).filter(Boolean).join(" / ")).join("; "); // a table in a cell
            else {
              const width = Math.max(...rows.map(r => r.length));
              const md = rows.map((r, i) => `| ${Array.from({ length: width }, (_, k) => (r[k]?.text || "").replace(/\|/g, "\\|")).join(" | ")} |` + (i ? "" : "\n|" + "---|".repeat(width))).join("\n");
              const p = paragraph();
              if (p && !deck) p.after.push(md); else emit(md);
            }
            break;
          }
          case "list": lists.pop(); break;
          case "notes": inNotes = false; break;
          case "page": {
            const number = pages.length + 1, heading = `## Slide ${number}${slide.title ? ": " + slide.title : ""}${slide.hidden ? " (hidden)" : ""}`, said = [heading, ...slide.blocks];
            if (slide.notes.length) { const block = "Speaker notes: " + slide.notes.join("\n"); if (room(block.length)) { said.push(block); count.notes++; slide.hasNotes = true; } else cut = true; }
            if (slide.comments.length) {
              const block = "Comments:\n" + slide.comments.map(c => `- ${[c.author, c.date].filter(Boolean).join(", ")}${c.author || c.date ? ": " : ""}${c.text}`).join("\n");
              if (room(block.length)) { said.push(block); count.comments += slide.comments.length; } else cut = true;
            }
            produced += heading.length + 2; count.hidden += slide.hidden;
            if (text) text += "\n\n";
            pages.push({ number, start: text.length, text: said.join("\n\n"), ...(slide.title && { title: slide.title }), ...(slide.hidden && { hidden: true }), ...(slide.hasNotes && { notes: true }) });
            text += pages.at(-1).text;
            slide = null;
            if (cut) throw STOP;
            break;
          }
        }
      },
    });
  } catch (e) { if (e !== STOP) throw e; cut = true; }
  // the notes in the order the Word and PowerPoint readers give them
  const images = count.images && plural(count.images, "image") + " not read", charts = [count.read && plural(count.read, "chart") + " read as data", count.charts > count.read && plural(count.charts - count.read, "chart") + " not read"];
  const rest = [count.objects && plural(count.objects, "embedded object") + " not read", count.numbered && "numbered lists shown as bullets"], over = cut && `text past ${READ_MAX_CHARS.toLocaleString("en-US")} characters not read`;
  if (deck) return {
    kind: "slides", text, pages, pageUnit: "s", totalPages: pages.length, outline: pages.map(p => ({ title: p.title ?? `Slide ${p.number}`, level: 1, page: p.number, at: p.start })),
    readNotes: [plural(pages.length, "slide") + (count.hidden ? ` (${count.hidden} hidden)` : ""), count.notes && `speaker notes on ${count.notes}`, count.comments && plural(count.comments, "comment"), ...charts, images, ...rest, over].filter(Boolean),
  };
  // as a Word document reads: a first line that says what is listed at the end, the body, then the footnotes, comments and changes
  const listed = [comments.length && plural(comments.length, "comment"), changed && plural(changed, "tracked change"), noteOrder.length && plural(noteOrder.length, "footnote")].filter(Boolean);
  let previous = "";
  const offsets = [];
  text = listed.length ? `Document notes: ${listed.join(", ")}: listed at the end.` : "";
  for (const [i, block] of blocks.entries()) { if (text) text += /^ *- /.test(block) && /^ *- /.test(previous) ? "\n" : "\n\n"; offsets[i] = text.length; text += previous = block; }
  const who = c => [c.author, c.date].filter(Boolean).join(", "), quote = (s, n) => `“${s.length > n ? s.slice(0, n - 1) + "…" : s}”`;
  const endings = [
    noteOrder.length && "## Footnotes\n\n" + noteOrder.map((key, i) => `[^${i + 1}]: ${notes.get(key) ?? ""}`).join("\n"),
    comments.length && "## Comments\n\n" + comments.map(c => { const anchor = c.on?.text.replace(/\s+/g, " ").trim(); return `- ${anchor ? `On ${quote(anchor, 100)}: ` : ""}${who(c) ? who(c) + ": " : ""}${c.text}`; }).join("\n"),
    changed && "## Tracked changes (the text above shows them accepted)\n\n" + changes.map(c => `- ${who(c) ? who(c) + ": " : ""}` +
      (c.with != null ? `replaced “${c.text}” with “${c.with}”` : `${c.tag === "ins" ? "inserted" : "deleted"} “${c.text}”`) + (c.line ? ` in ${quote(c.line, 160)}` : "")).join("\n")
      + (changed > changes.length ? `\n- and ${plural(changed - changes.length, "more change")}` : ""),
  ].filter(Boolean);
  if (endings.length) text += (text ? "\n\n" : "") + endings.join("\n\n");
  return {
    kind: "document", text, outline: outline.map(({ title, level, block }) => ({ title, level, at: offsets[block] })),
    readNotes: [comments.length && plural(comments.length, "comment"), changed && plural(changed, "tracked change") + " (text shown accepted)", images, ...charts, ...rest,
      count.equations && "equations shown as plain text", styles.headers && "headers and footers skipped", over].filter(Boolean),
  };
}

// A shape on a slide: a title, speaker notes, furniture (page numbers, dates, headers and footers, left out), or a block of its text,
// bullets indented by list level; a picture by its description, a chart as its data
function odfShape(d, slide, object, descr, count, emit) {
  if (!slide) return;
  const said = d.paras.map(p => p.text);
  if (d.cls === "title") slide.title = [slide.title, ...said.map(s => s.replace(/\s+/g, " "))].filter(Boolean).join(" ");
  else if (d.cls === "notes") slide.notes.push(...said);
  else if (ODF_FURNITURE.test(d.cls)) return;
  else {
    if (d.object && !object) count.objects++;
    else if (object?.formula != null) { if (object.formula) emit(`$${object.formula}$`); }
    else if (object) { count.charts++; if (object.chart) { count.read++; emit(object.chart); } else if (descr) emit(`[chart: ${descr}]`); }
    else if (d.image && !d.ole) { if (descr) emit(`[image: ${descr}]`); else count.images++; }
    let block = "", previous = false;
    for (const { text, list } of d.paras) {
      const bullet = !!list && !list.header, indent = "  ".repeat(Math.min((list?.depth || 1) - 1, 8));
      if (bullet && list.numbered) count.numbered = 1;
      block += (block ? (bullet && previous ? "\n" : "\n\n") : "") + (bullet ? indent + (list.first ? "- " : "  ") + text.replace(/\n/g, "\n" + indent + "  ") : text);
      previous = bullet;
    }
    emit(block);
  }
}
OFFICE_READERS.odt = OFFICE_READERS.odp = OFFICE_READERS.ods = readOdf;
// the single-file forms (flat XML) are refused, never sent as their markup
OFFICE_READERS.fodt = OFFICE_READERS.fods = OFFICE_READERS.fodp = async doc => {
  throw officeError(`${doc.name} is a flat OpenDocument file, which Knowledge Wizard does not read. Save it as .${doc.format.slice(1)} and add it again.`);
};
