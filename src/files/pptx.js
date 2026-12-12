"use strict";

// ---------- PowerPoint presentations (.pptx, and its macro, show and template forms) ----------
// Each slide in the order the deck shows it (the presentation's list, not its files' names), as "## Slide n: Title" and its text in
// reading order: paragraphs, bullets indented by level, tables as Markdown tables, SmartArt as a list, a picture by its description,
// a chart as its data (OFFICE_READERS.chart); then its speaker notes and its comments. A hidden slide is marked and kept in its place.
// Footers, dates and slide numbers are left out. Links are written out with their address; nothing a slide links to (pictures, media,
// objects, workbooks) is fetched or read.
const PPTX_COMMENTS = 50, PPTX_FURNITURE = /^(sldNum|sldImg|dt|ftr|hdr)$/;

// The text of a slide or notes part: { title, hidden, blocks, cut }, where a block is Markdown, or { chart, descr } or { smartArt },
// read after. Speaker notes have no bullets unless a paragraph sets one. room(n) says whether n more characters fit, and keeps them.
async function pptxShapes(doc, part, rels, notes, count, room) {
  const out = { title: "", hidden: false, blocks: [], cut: false }, shapes = [], alternates = [], STOP = {};
  let skip = 0, para = null, run = null, inText = false, table = null, ole = 0;
  const shape = () => shapes.at(-1);
  const emit = block => { if (!room(block.length)) throw STOP; out.blocks.push(block); };
  try {
    await doc.scan(part, {
      open(tag, a) {
        // skipped with all they hold: a later choice of the same content, and extensions
        if (skip || tag === "Fallback" || tag === "extLst" || (tag === "Choice" && alternates.at(-1)?.chosen)) { skip++; return; }
        switch (tag) {
          case "AlternateContent": alternates.push({ chosen: false }); break;
          case "Choice": if (alternates.length) alternates.at(-1).chosen = true; break;
          case "sld": out.hidden = /^(0|false)$/.test(xmlAttr(a, "show") || ""); break;
          case "sp": case "pic": case "graphicFrame": case "grpSp": case "cxnSp": shapes.push({ paras: [], size: 0 }); break;
          case "cNvPr": if (shape() && shape().descr == null) shape().descr = (xmlAttr(a, "descr") || xmlAttr(a, "title") || "").replace(/\s+/g, " ").trim(); break;
          case "ph": if (shape()) shape().ph = xmlAttr(a, "type") || "obj"; break;
          case "videoFile": case "quickTimeFile": if (shape()) shape().media = "video"; break;
          case "audioFile": case "wavAudioFile": case "audioCd": if (shape()) shape().media = "sound"; break;
          case "p": para = { text: "", level: 0, bullet: null, links: [] }; break;
          case "pPr": if (para) para.level = Math.min(+xmlAttr(a, "lvl") || 0, 8); break;
          case "buNone": if (para) para.bullet = false; break;
          case "buChar": case "buBlip": if (para) para.bullet = true; break;
          case "buAutoNum": if (para) para.bullet = para.numbered = true; break;
          case "r": case "fld": if (para) run = { at: para.text.length, url: "" }; break;
          case "hlinkClick": if (run) { const link = rels.get(xmlAttr(a, "id", REL_NS)); run.url = link?.external ? officeLink(link.target) : ""; } break;
          case "t": inText = !!para; break;
          case "br": if (para) para.text += "\n"; break;
          case "tbl": table = []; break;
          case "tr": table?.push([]); break;
          case "tc": table?.at(-1)?.push({ text: "", merged: /^(1|true)$/.test(xmlAttr(a, "hMerge") || xmlAttr(a, "vMerge") || "") }); break;
          case "chart": { const link = rels.get(xmlAttr(a, "id", REL_NS)); if (link && !link.external) out.blocks.push({ chart: link.target, descr: shape()?.descr }); break; }
          case "relIds": { const link = rels.get(xmlAttr(a, "dm", REL_NS)); if (link && !link.external) out.blocks.push({ smartArt: link.target }); break; }
          case "oleObj": ole++; count.objects++; break;
        }
      },
      text(t) {
        if (skip || !inText) return;
        para.text += t;
        if (para.text.length > READ_MAX_CHARS) throw STOP;
      },
      close(tag) {
        if (skip) { skip--; return; }
        switch (tag) {
          case "AlternateContent": alternates.pop(); break;
          case "t": inText = false; break;
          case "r": case "fld": {
            // a link over several runs is one link
            const last = para?.links.at(-1);
            if (run?.url && last?.url === run.url && last.end === run.at) last.end = para.text.length;
            else if (run?.url) para.links.push({ url: run.url, start: run.at, end: para.text.length });
            run = null;
            break;
          }
          case "p": {
            let text = para.text;
            for (const { url, start, end } of para.links.reverse()) {
              const [, before, inner, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(text.slice(start, end));
              if (inner) text = text.slice(0, start) + `${before}[${inner}](${url})${after}` + text.slice(end);
            }
            text = text.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
            const cell = table?.at(-1)?.at(-1);
            if (cell && text) cell.text += (cell.text && " ") + text.replace(/\s+/g, " ");
            else if (text && shape()) {
              // a shape's paragraphs are kept while they may still fit: each takes its text and a line break or two. One with no level
              // and no bullet of its own is kept as its text alone
              shape().paras.push(para.level || para.bullet !== null ? { ...para, text } : text);
              if ((shape().size += text.length + (notes ? 1 : 2)) > READ_MAX_CHARS) throw STOP;
            }
            para = null;
            break;
          }
          case "tbl": {
            const rows = table.filter(r => r.length), width = Math.max(0, ...rows.map(r => r.length));
            if (rows.length) emit(rows.map((r, i) => `| ${Array.from({ length: width }, (_, k) => (r[k]?.merged ? "" : r[k]?.text || "").replace(/\|/g, "\\|")).join(" | ")} |` + (i ? "" : "\n|" + "---|".repeat(width))).join("\n"));
            table = null;
            break;
          }
          case "oleObj": ole--; break;
          // a picture, a video or a sound by its description, else counted; an embedded object's picture is its preview
          case "pic": { const s = shapes.pop(); if (ole) break; if (s.descr) emit(`[${s.media || "image"}: ${s.descr}]`); else count[s.media || "image"]++; break; }
          case "graphicFrame": case "grpSp": case "cxnSp": shapes.pop(); break;
          case "sp": {
            const s = shapes.pop();
            if (PPTX_FURNITURE.test(s.ph || "")) break;
            if (s.ph === "title" || s.ph === "ctrTitle") { out.title = [out.title, ...s.paras.map(p => (p.text ?? p).replace(/\s+/g, " "))].filter(Boolean).join(" "); break; }
            // a slide's content or body shape (p:ph of type obj or body) is bulleted unless a paragraph turns it off; notes are paragraphs, a line each
            const lines = [];
            let previous = false;
            for (const kept of s.paras) {
              const p = kept.text ? kept : { text: kept, level: 0, bullet: null }, bullet = p.bullet ?? (!notes && (s.ph === "body" || s.ph === "obj")), indent = "  ".repeat(p.level);
              if (bullet && p.numbered) count.numbered = true;
              lines.push(lines.length ? (notes || (bullet && previous) ? "\n" : "\n\n") : "", bullet ? indent + "- " + p.text.replace(/\n/g, "\n" + indent + "  ") : p.text);
              previous = bullet;
            }
            if (lines.length) emit(lines.join(""));
            break;
          }
        }
      },
    });
  } catch (e) { if (e !== STOP) throw e; out.cut = true; }
  return out;
}

async function readPptx(doc) {
  const rel = await doc.rels(doc.main), ids = [], authors = new Map();
  let skip = 0;
  // the slides in the deck's order; the same list in a section extension has no relationships
  await doc.scan(doc.main, {
    open(tag, a) { if (skip || tag === "extLst") skip++; else if (tag === "sldId") ids.push(xmlAttr(a, "id", REL_NS)); },
    close() { if (skip) skip--; },
  });
  for (const type of ["commentAuthors", "authors"])
    await doc.scan(officeRel(rel, type), { open(tag, a) { if (tag === "cmAuthor" || tag === "author") authors.set(xmlAttr(a, "id"), xmlAttr(a, "name") || ""); } });
  const slides = ids.map(id => rel.get(id)).filter(r => r?.type === "slide" && !r.external && doc.part(r.target)).map(r => r.target);
  const count = { hidden: 0, notes: 0, comments: 0, read: 0, unread: 0, image: 0, video: 0, sound: 0, objects: 0, numbered: false }, pages = [];
  let produced = 0, cut = false, text = "";
  const room = n => produced + n + 2 <= READ_MAX_CHARS && (produced += n + 2) > 0;
  for (const part of slides) {
    const rels = await doc.rels(part), slide = await pptxShapes(doc, part, rels, false, count, room), blocks = [];
    cut = slide.cut;
    for (const block of slide.blocks) {
      let md = block;
      if (block.chart) {
        md = OFFICE_READERS.chart ? await OFFICE_READERS.chart(doc, block.chart) : "";
        if (md) count.read++; else { count.unread++; md = block.descr ? `[chart: ${block.descr}]` : ""; }
      } else if (block.smartArt) {
        // SmartArt: its text points as a list, in the order and depth its connections give them; points that no connection reaches last
        const nodes = new Map(), children = new Map(), lines = [], seen = new Set();
        let node = null, inRun = false, inText = false;
        await doc.scan(block.smartArt, {
          open(tag, a) {
            if (tag === "pt") nodes.set(xmlAttr(a, "modelId"), node = { type: xmlAttr(a, "type") || "node", text: "" });
            else if (tag === "cxn" && (xmlAttr(a, "type") || "parOf") === "parOf") {
              const from = xmlAttr(a, "srcId");
              if (!children.has(from)) children.set(from, []);
              children.get(from).push([+xmlAttr(a, "srcOrd") || 0, xmlAttr(a, "destId")]);
            } else if (tag === "r") inRun = true;
            else if (tag === "t") inText = inRun;
          },
          text(t) { if (inText && node) node.text += t; },
          close(tag) { if (tag === "r") inRun = false; else if (tag === "t") inText = false; else if (tag === "p" && node) node.text += " "; else if (tag === "pt") node = null; },
        });
        const todo = [...nodes].filter(([, n]) => n.type === "doc").map(([id]) => [id, 0]);
        const say = (id, depth) => { const n = nodes.get(id), said = /^(node|asst)$/.test(n?.type) && n.text.replace(/\s+/g, " ").trim(); if (said) lines.push("  ".repeat(Math.min(depth, 8)) + "- " + said); return !!said; };
        while (todo.length) {
          const [id, depth] = todo.pop();
          if (seen.has(id)) continue;
          seen.add(id);
          const below = depth + say(id, depth);
          for (const [, child] of (children.get(id) || []).sort((x, y) => y[0] - x[0])) todo.push([child, below]);
        }
        for (const id of nodes.keys()) if (!seen.has(id)) say(id, 0);
        md = lines.join("\n");
      }
      if (md && md !== block && !room(md.length)) { cut = true; break; }
      if (md) blocks.push(md);
    }
    // speaker notes, a line each, and comments, legacy and modern, at most PPTX_COMMENTS
    const notesPart = !cut && officeRel(rels, "notesSlide");
    if (notesPart) {
      let held = produced;
      const said = (await pptxShapes(doc, notesPart, await doc.rels(notesPart), true, count, n => (held += n + 1) <= READ_MAX_CHARS)).blocks.filter(b => typeof b === "string");
      const block = said.length ? "Speaker notes: " + said.join("\n") : "";
      if (block && room(block.length)) { blocks.push(block); count.notes++; slide.notes = true; } else if (block) cut = true;
    }
    const comments = [];
    for (const r of cut ? [] : rels.values()) if (r.type === "comments" && !r.external) {
      let comment = null, at = null, said = null;
      await doc.scan(r.target, {
        open(tag, a) {
          if (tag === "cm" || tag === "reply") {
            at = { author: authors.get(xmlAttr(a, "authorId")) || "", date: (xmlAttr(a, "dt") || xmlAttr(a, "created") || "").slice(0, 10), text: "", replies: [] };
            if (tag === "cm") comment = at; else comment?.replies.push(at);
          } else if (tag === "text" || tag === "t") said = at;
        },
        text(t) { if (said) said.text += t; },
        close(tag) {
          if (tag === "text" || tag === "t") said = null;
          else if (tag === "p" && at) at.text += " ";
          else if (tag === "reply") at = comment;
          // replies come before the comment's own text in the file, and after it here
          else if (tag === "cm" && comment) { comments.push(comment, ...comment.replies); comment = at = null; }
        },
      });
    }
    count.comments += comments.length;
    const listed = comments.slice(0, PPTX_COMMENTS).map(c => `- ${[c.author, c.date].filter(Boolean).join(", ")}${c.author || c.date ? ": " : ""}${c.text.replace(/\s+/g, " ").trim()}`);
    if (comments.length > PPTX_COMMENTS) listed.push(`- and ${comments.length - PPTX_COMMENTS} more comments`);
    const block = listed.length ? "Comments:\n" + listed.join("\n") : "";
    if (block && room(block.length)) blocks.push(block); else if (block) cut = true;
    // the heading, kept with whatever of its slide was read
    const number = pages.length + 1, heading = `## Slide ${number}${slide.title ? ": " + slide.title : ""}${slide.hidden ? " (hidden)" : ""}`;
    produced += heading.length + 2;
    count.hidden += slide.hidden;
    if (text) text += "\n\n";
    // hidden and notes: for the line that says what was read (chat.js readLine)
    pages.push({ number, start: text.length, text: [heading, ...blocks].join("\n\n"), ...(slide.title && { title: slide.title }), ...(slide.hidden && { hidden: true }), ...(slide.notes && { notes: true }) });
    text += pages.at(-1).text;
    if (cut) break;
  }
  const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`, missing = ids.length - slides.length;
  return {
    kind: "slides", text, pages, pageUnit: "s", totalPages: slides.length,
    outline: pages.map(p => ({ title: p.title ?? `Slide ${p.number}`, level: 1, page: p.number, at: p.start })),
    readNotes: [plural(slides.length, "slide") + (count.hidden ? ` (${count.hidden} hidden)` : ""), count.notes && `speaker notes on ${count.notes}`,
      count.comments && plural(count.comments, "comment"), count.read && plural(count.read, "chart") + " read as data", count.unread && plural(count.unread, "chart") + " not read",
      count.image && plural(count.image, "image") + " not read", count.video && plural(count.video, "video") + " not read", count.sound && plural(count.sound, "sound") + " not read",
      count.objects && plural(count.objects, "embedded object") + " not read", count.numbered && "numbered lists shown as bullets",
      missing && plural(missing, "slide") + " missing from the file", cut && `text past ${READ_MAX_CHARS.toLocaleString("en-US")} characters not read`].filter(Boolean),
  };
}
OFFICE_READERS.pptx = readPptx;
