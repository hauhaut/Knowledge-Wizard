"use strict";

// ---------- OpenDocument spreadsheets (.ods) ----------
// Read into the spreadsheet digest (sheet-digest.js) as an Excel workbook is (sheets.js): each cell's text as the file shows it, its
// stored value for the statistics (a number, percentage, amount, date, time, or true or false), its formula, its note (an annotation),
// merged cells, hidden rows, columns and sheets, named ranges and charts. Nothing is recalculated. A row or cell the file repeats
// (number-rows-repeated, number-columns-repeated) is repeated only when it holds something: the empty rows and columns that end every
// sheet, a million and more of them, cost nothing, and a row that holds something, repeated a million times, stops at the workbook's
// bounds of rows and cells with a note. Rows go to the digest between the chunks of content.xml, a slice of time at a time.
async function readOds(doc, { objects, styles, byline, modified }) {
  const sheets = [], names = [], queue = [], drawn = [], partial = {}, bounds = { rows: 0, cells: 0 }, beyond = { cells: 0 }, handlerStyles = odfStyles(styles);
  let inBody = false, sheet = null, row = null, cell = null, note = null, r = 0, column = 0, skip = 0;
  const end = s => {
    if (s.ended) return;
    s.ended = true;
    s.formulas = s.formulas.map(g => g.dir ? `${g.from}:${g.to} = ${g.text}, copied ${g.dir}` : `${g.from} = ${g.text}`);
    sheetEnd(s);
  };
  async function drain() {
    let slice = performance.now();
    for (const job of queue) {
      if (job.end) { end(job.end); continue; }
      for (let k = 0; k < job.repeat; k++) {
        sheetRow(job.sheet, k ? { r: job.r + k, cells: job.cells } : job, bounds);
        if (job.hidden) job.sheet.hiddenRows++;
        if (performance.now() - slice > OFFICE_SLICE_MS) { await officeYield(); doc.check(); slice = performance.now(); }
      }
    }
    queue.length = 0;
  }
  async function* paced() { for await (const bytes of doc.bytes("content.xml", partial)) { await drain(); yield bytes; } }

  // A cell, once read: its value in each column it repeats into (up to column XFD), its note, merge and formula
  function commit(v) {
    const at = row.at, n = v.repeat, said = v.paras.join("\n").slice(0, SHEET_CELL_CHARS + 1), s = row.sheet, ref = sheetColumn(at) + row.r;
    row.at += n;
    let value = null;
    if (v.error) value = { kind: "error", text: said };
    else if (/^(float|percentage|currency)$/.test(v.type) && v.value && Number.isFinite(+v.value)) value = { kind: "number", num: +v.value, raw: v.value, text: said || v.value };
    else if (v.type === "date" && v.date) {
      const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v.date) ? v.date : v.date + (v.date.length > 10 ? "Z" : ""));
      value = Number.isFinite(ms) ? { kind: "date", num: ms / 864e5 + 25569, text: said || v.date } : { kind: "text", text: said || v.date };
    } else if (v.type === "time" && v.time) {
      // a duration as ISO 8601 writes one (PT30H15M00S, -PT1H15M, P1DT2H), which may pass 24 hours or be less than nothing: a number
      // of hours, as a workbook's elapsed-time cells are (sheets.js). One in years or months has no length in hours: a text
      const span = /^(-)?P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/.exec(v.time), [, minus, d = 0, h = 0, m = 0, sec = 0] = span || [];
      const hours = +((minus ? -1 : 1) * (d * 86400 + h * 3600 + m * 60 + +sec) / 3600).toPrecision(15);
      value = span && Number.isFinite(hours) ? { kind: "number", num: hours, raw: String(hours), text: said || v.time, unit: "hours" } : { kind: "text", text: said || v.time };
    } else if (v.type === "boolean") value = { kind: "bool", text: said || (/^true$/i.test(v.bool || "") ? "TRUE" : "FALSE") };
    else if (said) value = { kind: "text", text: said };
    else if (v.formula) value = { kind: "none", text: "(no saved value)" };
    if (at < SHEET_COLUMNS) {
      if (v.note) { s.noteCount++; if (s.notes.length < 200) s.notes.push(`${ref}${v.note.author ? ` (${v.note.author})` : ""}: ${sheetShown(v.note.text.trim())}`); }
      if ((v.span[0] > 1 || v.span[1] > 1) && s.merges.length < 10000) s.merges.push(`${ref}:${sheetColumn(at + v.span[0] - 1)}${row.r + v.span[1] - 1}`);
      if (v.formula && value) {
        // a formula copied down a column or along a row is listed once, as Excel's shared formulas are
        s.formulaCount += n * row.repeat;
        const text = odfFormula(v.formula).trim().slice(0, SHEET_CELL_CHARS), key = odfRelative(text, row.r, at), above = s.groups.above.get(at), left = s.groups.left;
        let group = null;
        if (above?.r === row.r - 1 && above.key === key && above.group.dir !== "right") (group = above.group).dir = "down";
        else if (left?.r === row.r && left.c === at - 1 && left.key === key && left.group.dir !== "down") (group = left.group).dir = "right";
        if (group) group.to = ref;
        else { group = { from: ref, to: ref, dir: "", text }; if (++s.formulaEntries <= 50) s.formulas.push(group); }
        s.groups.above.set(at, { r: row.r, key, group }); s.groups.left = { r: row.r, c: at, key, group };
      }
    }
    if (value) for (let k = 0; k < n; k++) { if (at + k >= SHEET_COLUMNS) { row.beyond += n - k; break; } row.cells.push({ c: at + k, ...value }); }
  }

  try {
    await xmlScan(paced(), {
      open(tag, a) {
        if (!inBody) { if (tag === "body") inBody = true; else handlerStyles.open(tag, a); return; }
        if (skip) { skip++; return; }
        if (note) { if (tag === "creator") note.field = "author"; else if (tag === "p") { note.field = "text"; if (note.text) note.text += " "; } return; }
        switch (tag) {
          case "table":
            if (row) { skip++; break; }
            sheets.push(sheet = Object.assign(newSheet(odfAttr(a, "name") || `Sheet${sheets.length + 1}`, !!styles.get(odfAttr(a, "style-name"))?.hidden), { date1904: false, groups: { above: new Map(), left: null } }));
            r = column = 0;
            break;
          case "table-column": {
            const n = odfRepeat(a, "number-columns-repeated", 2 ** 31);
            if (sheet && /^(collapse|filter)$/.test(odfAttr(a, "visibility") || "") && sheet.hiddenColumns.length < 1000) sheet.hiddenColumns.push([column, column + n - 1]);
            column += n;
            break;
          }
          case "table-row": if (sheet) row = { sheet, r: r + 1, cells: [], repeat: odfRepeat(a, "number-rows-repeated", 2 ** 31), hidden: /^(collapse|filter)$/.test(odfAttr(a, "visibility") || ""), at: 0, beyond: 0 }; break;
          case "table-cell": case "covered-table-cell":
            if (row) cell = { repeat: odfRepeat(a, "number-columns-repeated", 2 ** 31), type: odfAttr(a, "value-type"), value: odfAttr(a, "value"), date: odfAttr(a, "date-value"), time: odfAttr(a, "time-value"),
              bool: odfAttr(a, "boolean-value"), formula: odfAttr(a, "formula"), error: /value-type\s*=\s*["']error/.test(a.raw), span: [odfRepeat(a, "number-columns-spanned", SHEET_COLUMNS), odfRepeat(a, "number-rows-spanned", SHEET_ROWS_MAX)], paras: [], covered: tag === "covered-table-cell" };
            break;
          case "p": if (cell) cell.paras.push(""); break;
          case "s": case "tab": case "line-break": if (cell?.paras.length) cell.paras[cell.paras.length - 1] += tag === "s" ? " ".repeat(odfRepeat(a, "c", 100)) : tag === "tab" ? " " : "\n"; break;
          case "annotation": if (cell) note = { author: "", text: "", field: null }; else skip++; break;
          case "object": { const dir = (odfAttr(a, "href") || "").replace(/^\.\//, "").replace(/\/$/, ""); if (sheet && objects.get(dir)?.chart != null) drawn.push([sheet, dir]); break; } // the file's own charts
          case "named-range": case "named-expression": {
            const address = odfAttr(a, "cell-range-address") || "";
            if (names.length < 1000) names.push(`${odfAttr(a, "name")} = ${tag === "named-range" ? odfRef(address) ?? address : odfFormula(odfAttr(a, "expression") || "")}`);
            break;
          }
          case "tracked-changes": case "forms": case "content-validations": case "database-ranges": case "event-listeners": skip++; break;
        }
      },
      text(t) {
        if (skip || !inBody) return;
        if (note) { if (note.field && note[note.field].length <= SHEET_CELL_CHARS) note[note.field] += t; }
        else if (cell?.paras.length && cell.paras.join("").length <= SHEET_CELL_CHARS) cell.paras[cell.paras.length - 1] += t;
      },
      close(tag) {
        if (!inBody) { handlerStyles.close(tag); return; }
        if (skip) { skip--; return; }
        if (note) { if (tag === "annotation") { cell.note = note; note = null; } else if (tag === "creator") note.field = null; return; }
        if (tag === "table-cell" || tag === "covered-table-cell") { if (cell) commit(cell); cell = null; }
        else if (tag === "table-row" && row) { if (row.cells.length) queue.push(row); beyond.cells += row.beyond * row.repeat; r += row.repeat; row = null; }
        else if (tag === "table" && sheet) { queue.push({ end: sheet }); sheet = null; }
      },
    }, partial);
    await drain();
  } catch (e) { if (e !== SHEET_STOP) throw e; }
  if (partial.cut && sheets.length) sheets.at(-1).cut ||= "size";
  for (const s of sheets) end(s);
  for (const [s, dir] of drawn) { s.chartCount++; if (objects.get(dir).chart) s.charts.push(objects.get(dir).chart); }

  // as an Excel workbook reads: the workbook's line, its named ranges, each sheet (hidden ones last)
  const order = [...sheets.filter(s => !s.hidden), ...sheets.filter(s => s.hidden)], hidden = sheets.filter(s => s.hidden), total = key => sheets.reduce((n, s) => n + key(s), 0);
  const head = [`Workbook ${doc.name} · ${sheetPlural(sheets.length, "sheet")}${hidden.length ? ` (${hidden.map(s => `“${s.name}”`).join(", ")} hidden)` : ""}` +
    [modified && " · modified " + modified, byline && (modified ? " by " : " · by ") + byline].filter(Boolean).join(""),
    names.length && "Named ranges: " + names.slice(0, 50).join(" · ") + (names.length > 50 ? ` · and ${names.length - 50} more` : "")].filter(Boolean).join("\n");
  const digest = sheetDigest(head, order, sheetTarget()), formulas = total(s => s.formulaCount), notes = total(s => s.noteCount), charts = total(s => s.chartCount), read = total(s => s.charts.length);
  return {
    kind: "spreadsheet", text: digest.text, sheets: digest.sheets, outline: digest.sheets.map(s => ({ title: s.name, level: 1, at: s.start })),
    readNotes: ["Workbook", sheetPlural(sheets.length, "sheet") + (hidden.length ? ` (${hidden.length} hidden)` : ""),
      ...digest.sheets.filter(s => s.sentRows < s.rows).map(s => `“${s.name}”: ${s.sentRows.toLocaleString("en-US")} of ${sheetPlural(s.rows, "row")} sent, statistics over all`),
      formulas && sheetPlural(formulas, "formula"), notes && sheetPlural(notes, "note"), read && sheetPlural(read, "chart") + " read as data", charts > read && sheetPlural(charts - read, "chart") + " not read",
      bounds.stopped && `reading stopped after ${bounds.stopped === "rows" ? "1,000,000 rows" : "5,000,000 cells"}`, ...sheets.map(s => s.cut === "size" && `“${s.name}”: only its first 256 MB read`),
      beyond.cells && `${sheetPlural(beyond.cells, "cell")} past column XFD not read`].filter(Boolean),
  };
}
