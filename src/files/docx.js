"use strict";

// ---------- Word documents (.docx, .docm) ----------
// The body as Markdown, read as if every tracked change were accepted: headings from the paragraph styles (their names, which Word
// writes in English whatever language it runs in, or outline levels), lists, tables, text boxes, links (written out, never opened),
// image descriptions and equations. Footnotes, comments and the tracked changes follow at the end, and a first line says they are
// there, so that a cut at the end still leaves the model knowing of them. Headers and footers are left out. A chart goes to
// OFFICE_READERS.chart when one is registered, after the paragraph that holds it.
async function readDocx(doc) {
  const rel = await doc.rels(doc.main), part = type => officeRel(rel, type);
  // paragraph styles: heading level and list; a style inherits what it leaves out from the style it is based on
  const styles = new Map();
  let style = null;
  await doc.scan(part("styles"), {
    open(tag, a) {
      if (tag === "style") styles.set(xmlAttr(a, "styleId"), style = {});
      else if (!style) return;
      else if (tag === "name") { const name = (xmlAttr(a, "val") || "").toLowerCase(); if (/^heading [1-9]$/.test(name) || name === "title") style.level = +name.slice(8) || 1; }
      else if (tag === "basedOn") style.basedOn = xmlAttr(a, "val");
      else if (tag === "outlineLvl") style.level ??= +xmlAttr(a, "val") + 1;
      else if (tag === "numId") style.numId = xmlAttr(a, "val");
      else if (tag === "ilvl") style.ilvl = +xmlAttr(a, "val") || 0;
    },
    close(tag) { if (tag === "style") style = null; },
  });
  const styled = (id, key) => { for (let s = styles.get(id), hops = 0; s && hops < 20; s = styles.get(s.basedOn), hops++) if (s[key] != null) return s[key]; };
  // which list levels show numbers, which are written as bullets: num → abstractNum → lvl → numFmt
  const numberedLevels = new Map(), lists = new Map();
  let abstract = null, level = null, num = null;
  await doc.scan(part("numbering"), {
    open(tag, a) {
      if (tag === "abstractNum") numberedLevels.set(abstract = xmlAttr(a, "abstractNumId"), new Set());
      else if (tag === "lvl" && abstract != null) level = xmlAttr(a, "ilvl");
      else if (tag === "numFmt" && level != null && !/^(bullet|none)$/.test(xmlAttr(a, "val") || "")) numberedLevels.get(abstract).add(+level);
      else if (tag === "num") num = xmlAttr(a, "numId");
      else if (tag === "abstractNumId" && num != null) lists.set(num, xmlAttr(a, "val"));
    },
    close(tag) { if (tag === "abstractNum") abstract = level = null; else if (tag === "lvl") level = null; else if (tag === "num") num = null; },
  });
  // footnotes, endnotes and comments; the separators Word keeps among the notes are not notes. noted counts their characters, and
  // the first READ_MAX_CHARS of them are kept, the most the text can show
  const notes = new Map(), comments = [];
  let noted = 0;
  for (const [type, kind] of [["footnotes", "footnote"], ["endnotes", "endnote"], ["comments", "comment"]]) {
    let note = null, inText = false;
    const keep = t => { note.text += t.slice(0, Math.max(0, READ_MAX_CHARS - noted)); noted += t.length; };
    await doc.scan(part(type), {
      open(tag, a) {
        if (tag === kind && !/separator|continuation/i.test(xmlAttr(a, "type") || "")) note = { id: xmlAttr(a, "id"), author: xmlAttr(a, "author") || "", date: (xmlAttr(a, "date") || "").slice(0, 10), text: "" };
        else if (note && tag === "t") inText = true;
      },
      text(t) { if (inText) keep(t); },
      close(tag) {
        if (tag === "t") inText = false;
        else if (note && tag === "p") keep(" ");
        else if (note && tag === kind) {
          note.text = note.text.replace(/\s+/g, " ").trim();
          if (kind === "comment") comments.push(note); else notes.set(kind + note.id, note.text);
          note = null;
        }
      },
    });
  }

  // The body. frames holds the open paragraphs and tables: a paragraph inside a paragraph is a text box's, written after the one
  // that anchors it; a paragraph or table inside a table goes into its cell. Only top-level blocks count towards READ_MAX_CHARS.
  // A chart is a block of its own ({ chart: part }) after the top-level paragraph or table that holds it.
  const blocks = [], outline = [], frames = [], changes = [], opened = [], anchors = new Map(), anchoring = new Set(), noteOrder = [], charts = [], alternates = [];
  const count = { images: 0, numbered: 0, equations: 0, charts: 0, read: 0 };
  const STOP = {}, paragraph = () => frames.at(-1)?.after && frames.at(-1);
  // changed counts the tracked changes; the first 200 are kept to be listed, and last is the latest of them all
  let skip = 0, inText = false, deleted = 0, math = 0, alt = "", produced = 0, cut = false, changed = 0, last = null;
  // `s` cut to at most `n` characters, never inside a character nor between a backslash and the pipe it escapes; a code fence the cut
  // leaves open is closed, in room kept for it, so what follows (the endings) is not read as code. The fence left open is CommonMark's:
  // a line of three or more backticks or tildes opens one (a backtick fence's info string holds no backtick, which makes ```ls``` inline
  // code) and one of at least as many of the same, with only spaces or tabs after, closes it. Lines end at "\n" alone, as in Markdown:
  // a JavaScript multiline ^ would start one after U+2028 too
  const fenceOpen = t => {
    let fence = "";
    for (const line of t.split("\n")) {
      const [, run, rest] = /^ {0,3}(`{3,}|~{3,})([^]*)$/.exec(line) || [];
      if (!run) continue;
      if (!fence) { if (run[0] === "~" || !rest.includes("`")) fence = run; }
      else if (run[0] === fence[0] && run.length >= fence.length && /^[ \t]*$/.test(rest)) fence = "";
    }
    return fence;
  };
  const cutTo = (s, n) => {
    const upTo = m => s.slice(0, Math.max(0, m - (/[\uD800-\uDBFF]/.test(s[m - 1] ?? "") || (s[m - 1] === "\\" && s[m] === "|"))));
    const kept = upTo(n), opened = !fenceOpen(s) && fenceOpen(kept);
    if (!opened) return kept;
    const shorter = upTo(n - opened.length - 1), fence = fenceOpen(shorter);
    return fence ? shorter + "\n" + fence : shorter;
  };
  const emit = block => {
    const frame = frames.at(-1);
    if (!block) return;
    if (frame?.rows) { const cell = frame.rows.at(-1)?.at(-1); if (cell) cell.text += (cell.text && " ") + block.replace(/\s+/g, " "); }
    else if (frame) frame.after.push(block);
    else {
      // a block of the body that does not fit keeps what the room holds (cutTo), as a table row does, and the reading stops there: a
      // paragraph of 9,000,000 characters read as none
      if (produced + block.length + 2 > READ_MAX_CHARS) {
        const kept = cutTo(block, READ_MAX_CHARS - produced - 2);
        if (kept) { produced += kept.length + 2; blocks.push(kept); }
        throw STOP;
      }
      produced += block.length + 2; blocks.push(block);
    }
  };
  try {
    await doc.scan(doc.main, {
      open(tag, a) {
        // skipped with all they hold: VML copies of drawings, a later choice of the same content, field codes, and formatting history
        if (skip || tag === "Fallback" || tag === "instrText" || tag === "delInstrText" || tag.endsWith("Change") || (tag === "Choice" && alternates.at(-1)?.chosen)) { skip++; return; }
        // p takes formatting; live takes text, which deleted content does not add
        const p = paragraph(), live = !deleted && p, table = frames.at(-1)?.rows, cell = table?.at(-1)?.at(-1);
        switch (tag) {
          case "AlternateContent": alternates.push({ chosen: false }); break;
          case "Choice": if (alternates.length) alternates.at(-1).chosen = true; break;
          case "p": frames.push({ text: "", after: [], changes: [] }); break;
          case "pStyle": if (p) p.style = xmlAttr(a, "val"); break;
          case "outlineLvl": if (p) p.outline = +xmlAttr(a, "val") + 1; break;
          case "numId": if (p) p.numId = xmlAttr(a, "val"); break;
          case "ilvl": if (p) p.ilvl = +xmlAttr(a, "val") || 0; break;
          case "t": case "delText": inText = true; break;
          case "tab": case "ptab": if (live) p.text += " "; break;
          case "br": case "cr": if (live) p.text += xmlAttr(a, "type") === "page" ? " " : "\n"; break;
          case "noBreakHyphen": if (live) p.text += "-"; break;
          case "footnoteReference": case "endnoteReference": {
            if (!live) break;
            const key = tag.slice(0, -9) + xmlAttr(a, "id"), n = noteOrder.indexOf(key) + 1 || noteOrder.push(key);
            p.text += `[^${n}]`;
            break;
          }
          case "commentRangeStart": { const anchor = { text: "" }; anchors.set(xmlAttr(a, "id"), anchor); anchoring.add(anchor); break; }
          case "commentRangeEnd": anchoring.delete(anchors.get(xmlAttr(a, "id"))); break;
          case "ins": case "del": case "moveTo": case "moveFrom": {
            if (tag === "del" || tag === "moveFrom") deleted++;
            const author = xmlAttr(a, "author") || "";
            opened.push({ tag, author, date: (xmlAttr(a, "date") || "").slice(0, 10), text: "", p,
              // a deletion right before an insertion of the same hand is a replacement
              replaces: tag === "ins" && last?.tag === "del" && last.p === p && last.end === p?.text.length && last.author === author ? last : null });
            break;
          }
          case "hyperlink": if (live) { const link = rel.get(xmlAttr(a, "id", REL_NS)); p.link = { at: p.text.length, url: link?.external ? officeLink(link.target) : "" }; } break;
          case "docPr": alt = (xmlAttr(a, "descr") || xmlAttr(a, "title") || "").replace(/\s+/g, " ").trim(); break;
          case "pic": if (alt && live) p.text += ` [image: ${alt}] `; else if (live) count.images++; alt = ""; break;
          case "chart": {
            const target = rel.get(xmlAttr(a, "id", REL_NS))?.target;
            if (alt && live) p.text += ` [chart: ${alt}] `;
            if (target && live) { charts.push(target); count.charts++; }
            alt = "";
            break;
          }
          case "oMath": if (math++ === 0 && live) { p.text += " $"; p.math = true; count.equations++; } break;
          case "tbl": frames.push({ rows: [] }); break;
          case "tr": table?.push([]); break;
          case "gridBefore": for (let n = Math.min(+xmlAttr(a, "val") || 0, 64); n > 0 && table?.length; n--) table.at(-1).push({ text: "", span: 1 }); break;
          case "tc": table?.at(-1)?.push({ text: "", span: 1 }); break;
          case "gridSpan": if (cell) cell.span = Math.min(Math.max(+xmlAttr(a, "val") || 1, 1), 64); break;
          case "vMerge": if (cell && xmlAttr(a, "val") !== "restart") cell.merged = true; break;
        }
      },
      text(t) {
        if (skip || !inText) return;
        const change = opened.at(-1), p = paragraph();
        if (change) change.text += t;
        if (deleted || !p) return;
        p.text += t;
        // an open comment range takes text and paragraph ends until it holds the 100 characters it may show
        for (const anchor of anchoring) if ((anchor.text += t).length > 100) anchoring.delete(anchor);
      },
      close(tag) {
        if (skip) { skip--; return; }
        const p = paragraph();
        if (tag === "t" || tag === "delText") inText = false;
        else if (tag === "AlternateContent") alternates.pop();
        else if (tag === "oMath" && --math === 0 && p?.math) { p.text += "$ "; p.math = false; }
        else if (tag === "hyperlink" && p?.link) {
          const [, before, text, after] = /^(\s*)([\s\S]*?)(\s*)$/.exec(p.text.slice(p.link.at));
          if (p.link.url && text) p.text = p.text.slice(0, p.link.at) + `${before}[${text}](${p.link.url})${after}`;
          p.link = null;
        } else if (["ins", "del", "moveTo", "moveFrom"].includes(tag)) {
          const change = opened.pop();
          if (tag === "del" || tag === "moveFrom") deleted--;
          change.text = change.text.replace(/\s+/g, " ").trim();
          change.end = p?.text.length;
          // an empty one marks a paragraph's end or its formatting; a move is listed where the text went
          if (!change.text || tag === "moveFrom") return;
          if (change.replaces) change.replaces.with = change.text;
          else { last = change; if (++changed <= 200) { changes.push(change); change.p?.changes.push(change); } }
        } else if (tag === "p") {
          frames.pop();
          const text = p.text.replace(/[ \t]+/g, " ").replace(/ ?\n ?/g, "\n").trim();
          if (p.changes.length) { const line = text.replace(/\s+/g, " "); for (const change of p.changes) change.line = line; } // one line, shared: a copy each is the paragraph times its changes
          for (const anchor of anchoring) if ((anchor.text += " ").length > 100) anchoring.delete(anchor);
          if (frames.length) emit(text && (frames.at(-1).rows ? text : "> " + text.replace(/\n/g, "\n> ")));
          else if (text) {
            const level = p.outline ?? styled(p.style, "level"), numId = p.numId ?? styled(p.style, "numId"), ilvl = p.ilvl ?? styled(p.style, "ilvl") ?? 0;
            if (level >= 1 && level <= 9) {
              // a heading the limit cuts is in the outline too, where its text begins (its title is what the text keeps of it, below)
              const kept = blocks.length;
              try { emit("#".repeat(Math.min(level, 6)) + " " + text.replace(/\s+/g, " ")); }
              finally { if (blocks.length > kept) outline.push({ level, block: blocks.length - 1 }); }
            } else if (numId && numId !== "0") {
              if (numberedLevels.get(lists.get(numId))?.has(ilvl)) count.numbered++;
              emit("  ".repeat(Math.min(ilvl, 8)) + "- " + text);
            } else emit(text);
          }
          for (const block of p.after) emit(block);
          if (!frames.length) blocks.push(...charts.splice(0).map(chart => ({ chart })));
        } else if (tag === "tbl") {
          const rows = frames.pop().rows.filter(r => r.length);
          if (rows.length && frames.at(-1)?.rows) emit(rows.map(r => r.map(c => c.text).filter(Boolean).join(" / ")).join("; ")); // a table in a cell
          else if (rows.length) {
            const cells = rows.map(r => r.flatMap(c => [c.merged ? "" : c.text, ...Array(c.span - 1).fill("")])), width = Math.max(...cells.map(r => r.length));
            const escaped = cells.map(r => Array.from({ length: width }, (_, k) => (r[k] || "").replace(/\|/g, "\\|")));
            const lines = escaped.map((r, i) => `| ${r.join(" | ")} |` + (i ? "" : "\n|" + "---|".repeat(width)));
            // a table of the body that does not fit what is left of the text keeps the rows that do, and the reading stops there; the
            // first row that does not fit keeps its cells up to where the room ends, the last of them cut there (never inside a character,
            // nor between a backslash and the pipe it escapes), and the first row of all the rule under the cells it keeps
            let room = frames.length ? Infinity : READ_MAX_CHARS - produced - 2, kept = 0;
            for (const line of lines) { const size = line.length + (kept ? 1 : 0); if (size > room) break; room -= size; kept++; }
            let row = "|", rule = kept ? "" : "\n|";
            for (const cell of kept < lines.length ? escaped[kept] : []) {
              let left = room - row.length - rule.length - (kept ? 4 : 7); // the line break before a later row; " " + the cell + " |", and "---|" under the first
              if (left < cell.length) left -= /[\uD800-\uDBFF]/.test(cell[left - 1]) || (cell[left - 1] === "\\" && cell[left] === "|");
              if (left < Math.min(1, cell.length)) break;
              row += ` ${cell.slice(0, left)} |`; if (!kept) rule += "---|";
              if (left < cell.length) break;
            }
            const shown = [...lines.slice(0, kept), ...(row.length > 1 ? [row + rule] : [])];
            if (shown.length) emit(shown.join("\n"));
            if (kept < lines.length) throw STOP;
          }
          if (!frames.length) blocks.push(...charts.splice(0).map(chart => ({ chart })));
        }
      },
    });
  } catch (e) { if (e !== STOP) throw e; cut = true; }

  // the body, with each chart the chart reader gives; the items of a list on consecutive lines
  const plural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`, offsets = [];
  const listed = [comments.length && plural(comments.length, "comment"), changed && plural(changed, "tracked change"), noteOrder.length && plural(noteOrder.length, "footnote")].filter(Boolean);
  let text = listed.length ? `Document notes: ${listed.join(", ")}: listed at the end.` : "", previous = "";
  for (const [i, block] of blocks.entries()) {
    const md = block.chart ? OFFICE_READERS.chart && await OFFICE_READERS.chart(doc, block.chart) : block;
    if (!md) continue;
    if (block.chart) count.read++;
    if (text) text += /^ *- /.test(md) && /^ *- /.test(previous) ? "\n" : "\n\n";
    offsets[i] = text.length;
    text += previous = md;
  }
  const who = c => [c.author, c.date].filter(Boolean).join(", ");
  const quote = (s, n) => `“${s.length > n ? s.slice(0, n - 1) + "…" : s}”`;
  const describe = c => (c.with != null ? `replaced “${c.text}” with “${c.with}”` : `${{ ins: "inserted", del: "deleted", moveTo: "moved" }[c.tag]} “${c.text}”`)
    + (c.line ? ` ${c.tag === "moveTo" ? "to" : "in"} ${quote(c.line, 160)}` : "");
  const endings = [
    noteOrder.length && "## Footnotes\n\n" + noteOrder.map((key, i) => `[^${i + 1}]: ${notes.get(key) ?? ""}`).join("\n"),
    comments.length && "## Comments\n\n" + comments.map(c => {
      const anchor = anchors.get(c.id)?.text.replace(/\s+/g, " ").trim();
      return `- ${anchor ? `On ${quote(anchor, 100)}: ` : ""}${who(c) ? who(c) + ": " : ""}${c.text}`;
    }).join("\n"),
    changed && "## Tracked changes (the text above shows them accepted)\n\n" + changes.map(c => `- ${who(c) ? who(c) + ": " : ""}${describe(c)}`).join("\n")
      + (changed > changes.length ? `\n- and ${plural(changed - changes.length, "more change")}` : ""),
  ].filter(Boolean);
  // the endings the first line promises come after the body whatever its length: a body that leaves them no room gives up its end to
  // them (cutTo), and its outline what is past that. They take half of the limit at most, so a document whose notes alone pass it keeps
  // its body, and the notes are cut with the rest of the text (office.js)
  const tail = endings.join("\n\n"), room = READ_MAX_CHARS - Math.min(tail ? tail.length + 2 : 0, READ_MAX_CHARS / 2);
  if (text.length > room) { text = cutTo(text, room); cut = true; }
  // a fence the cut leaves open, opened in a paragraph before the one cut (Word holds code a line a paragraph), is closed as well
  const fence = cut && fenceOpen(text);
  if (fence) { text = cutTo(text, Math.min(text.length, room - fence.length - 1)); const open = fenceOpen(text); if (open) text += "\n" + open; }
  const body = text.length;
  if (tail) text += (text ? "\n\n" : "") + tail;
  return {
    kind: "document", text,
    // each heading titled as the text holds it, which a cut may have shortened, and one the cuts left only its marks of left out
    outline: outline.map(({ level, block }) => { const at = offsets[block], end = text.indexOf("\n", at); return { title: at < body ? text.slice(at, end < 0 || end > body ? body : end).replace(/^#+ ?/, "") : "", level, at }; }).filter(entry => entry.title),
    readNotes: [comments.length && plural(comments.length, "comment"), changed && plural(changed, "tracked change") + " (text shown accepted)",
      count.images && plural(count.images, "image") + " not read", count.read && plural(count.read, "chart") + " read as data",
      count.charts > count.read && plural(count.charts - count.read, "chart") + " not read",
      count.numbered && "numbered lists shown as bullets", count.equations && "equations shown as plain text",
      [...rel.values()].some(r => r.type === "header" || r.type === "footer") && "headers and footers skipped",
      (cut || noted > READ_MAX_CHARS) && `text past ${READ_MAX_CHARS.toLocaleString("en-US")} characters not read`].filter(Boolean),
  };
}
OFFICE_READERS.docx = OFFICE_READERS.docm = readDocx;
