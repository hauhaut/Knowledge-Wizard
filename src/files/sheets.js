"use strict";

// ---------- Excel workbooks (.xlsx, .xlsm), CSV and TSV files ----------
// Each reads into the spreadsheet digest (sheet-digest.js). Only the values the file saved in its cells are used: nothing is
// recalculated, and links to other workbooks, macros, data connections and pivot caches are never opened.

// Excel's built-in number formats by ID (ECMA-376 §18.8.30); 27–36 and 50–58 are dates in the East Asian editions
const SHEET_FORMATS = { 0: "General", 1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??", 14: "yyyy-mm-dd", 15: "d-mmm-yy",
  16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss", 22: "yyyy-mm-dd h:mm", 37: "#,##0 ;(#,##0)", 38: "#,##0 ;(#,##0)",
  39: "#,##0.00;(#,##0.00)", 40: "#,##0.00;(#,##0.00)", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss.0", 48: "##0.0E+0", 49: "@" };
for (const id of [27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58]) SHEET_FORMATS[id] = "yyyy-mm-dd";
const sheetFormats = new Map(), sheetDecimals = new Map();
const sheetGeneral = v => String(+v.toPrecision(15));

// What a stored number shows as under a format code, from the code's first section: dates and times as YYYY-MM-DD HH:MM, percent,
// the decimals the code gives, thousands separators, a division by 1,000 for each comma after the last digit, quoted text, \x, bare
// symbols and the currency of [$€-407]. Any other code shows the number to 15 significant digits. f.date says the code is a date.
// A duration ([h]:mm:ss, ECMA-376 §18.8.31): [h], [m] or [s] counts hours, minutes or seconds past 24 and 60, and the units after it
// run within the hour or the minute, so a day and a half shows 36:00:00. f.per says how many of the unit counted a day holds, and
// f.unit names it.
function sheetFormat(code) {
  let f = sheetFormats.get(code);
  if (f) return f;
  const first = /^(?:"[^"]*"|\\.|\[[^\]]*\]|[^;])*/.exec(code)[0], bare = first.replace(/"[^"]*"|\\.|\[[^\]]*\]|[_*]./g, ""), counts = /\[([hms])\1*\]/i.exec(first);
  if (counts) {
    // the seconds may show a fraction ([s].00, [h]:mm:ss.0); less than nothing shows as the same span with a minus before it, as
    // Excel shows it in the 1904 system
    const places = /s\]?\.(0+)/i.exec(first)?.[1].length || 0, sizes = { h: 3600, m: 60, s: 1 };
    f = v => {
      const total = +(Math.abs(v) * 86400).toFixed(places), whole = Math.floor(total);
      return (v < 0 ? "-" : "") + first.replace(/"([^"]*)"|\\(.)|\[(h+|m+|s+)\](\.0+)?|\[[^\]]*\]|[_*].|(h+|m+|s+)(\.0+)?/gi, (token, quoted, escaped, counted, more, unit, fraction) => {
        const size = sizes[(counted || unit)?.[0].toLowerCase()];
        return !size ? quoted ?? escaped ?? "" : String(Math.floor(whole / size) % (counted ? Infinity : size === 3600 ? 24 : 60)).padStart((counted || unit).length, "0") + (more || fraction ? (total - whole).toFixed(places).slice(1) : "");
      });
    };
    f.per = 86400 / sizes[counts[1].toLowerCase()];
    f.unit = { h: "hours", m: "minutes", s: "seconds" }[counts[1].toLowerCase()];
  } else if (/[dmyhs]/i.test(bare) && !/[0#?]/.test(bare)) {
    const day = /[dy]/i.test(bare) || !/[hs]/i.test(bare), time = /[hs]/i.test(bare), seconds = /s/i.test(bare);
    f = (v, date1904) => { const d = sheetDate(v, date1904); return d ? [day && d[0], time && d[1].slice(0, seconds ? 8 : 5)].filter(Boolean).join(" ") : sheetGeneral(v); };
    f.date = true;
  } else if (!/[0#?]/.test(bare) || bare.includes("/")) f = sheetGeneral;
  else {
    let before = "", after = "", digits = null, percent = false, plain = true;
    for (const [, quoted, escaped, currency, skip, placeholders, symbol] of first.matchAll(/"([^"]*)"|\\(.)|\[\$([^\]-]*)[^\]]*\]|(\[[^\]]*\]|[_*].)|([0#?.,]+(?:[eE][+-][0#?]+)?)|(.)/g)) {
      if (placeholders) { if (digits !== null) plain = false; digits = placeholders; continue; }
      if (symbol === "%") percent = true;
      const text = skip ? "" : quoted ?? escaped ?? currency ?? symbol;
      if (digits === null) before += text; else after += text;
    }
    const [mantissa, exponent] = digits.split(/[eE]/), [whole, fraction = ""] = mantissa.split(".");
    const places = (fraction.match(/[0#?]/g) || []).length, scale = /,+$/.exec(mantissa)?.[0].length || 0, grouped = /[0#?],+[0#?]/.test(whole);
    if (!plain) f = sheetGeneral;
    else if (exponent) f = v => before + v.toExponential(places).toUpperCase().replace(/E([+-])(\d+)$/, (m, sign, n) => `E${sign}${n.padStart(exponent.length - 1, "0")}`) + after;
    else {
      const key = places + (grouped ? "," : "");
      if (!sheetDecimals.has(key)) sheetDecimals.set(key, new Intl.NumberFormat("en-US", { minimumFractionDigits: places, maximumFractionDigits: places, useGrouping: grouped }));
      const nf = sheetDecimals.get(key);
      f = v => { const text = nf.format(Math.abs(v) * (percent ? 100 : 1) / 1000 ** scale); return ((v < 0 && /[1-9]/.test(text) ? "-" : "") + before + text + after).trim(); };
    }
  }
  sheetFormats.set(code, f);
  return f;
}

// ---------- workbooks ----------
async function readXlsx(doc) {
  const rels = await doc.rels(doc.main), part = type => officeRel(rels, type), list = [], names = [];
  let date1904 = false, name = null;
  await doc.scan(doc.main, {
    open(tag, a) {
      if (tag === "sheet") {
        const rel = rels.get(xmlAttr(a, "id", REL_NS));
        list.push(Object.assign(newSheet(xmlAttr(a, "name") || "", /hidden/i.test(xmlAttr(a, "state") || "")), { part: rel && !rel.external ? rel.target : null, chart: rel?.type === "chartsheet" }));
      } else if (tag === "workbookPr") date1904 = /^(1|true)$/i.test(xmlAttr(a, "date1904") || "");
      // Excel's own names (print areas, filters) and hidden ones are not the author's
      else if (tag === "definedName") name = /^_xlnm\./.test(xmlAttr(a, "name") || "") || /^(1|true)$/i.test(xmlAttr(a, "hidden") || "") ? null : { name: xmlAttr(a, "name"), ref: "" };
    },
    text(t) { if (name && name.ref.length < SHEET_CELL_CHARS) name.ref += t; },
    close(tag) { if (tag === "definedName" && name) names.push(`${name.name} = ${name.ref.trim()}`); if (tag === "definedName") name = null; },
  });
  // shared strings: the text of every t in an si, rich-text runs included, phonetic guides (rPh) not. An empty one is a gap in the
  // list, which takes no room; shared counts them all, since a list as long as the table would hold room for each gap
  const strings = [];
  let si = null, inText = false, phonetic = 0, shared = 0;
  await doc.scan(part("sharedStrings"), {
    open(tag) { if (tag === "si") si = ""; else if (tag === "rPh") phonetic++; else if (tag === "t") inText = true; },
    text(t) { if (si !== null && inText && !phonetic && si.length <= SHEET_CELL_CHARS) si += t; },
    close(tag) { if (tag === "si") { if (si) strings[shared] = si.slice(0, SHEET_CELL_CHARS + 1); shared++; si = null; } else if (tag === "rPh") phonetic--; else if (tag === "t") inText = false; },
  });
  // number formats: a cell's s is its place among the cellXfs (not cellStyleXfs), whose numFmtId is a built-in or a numFmt's code
  const codes = { ...SHEET_FORMATS }, styles = [];
  let cellStyles = false;
  await doc.scan(part("styles"), {
    open(tag, a) {
      if (tag === "numFmt") codes[xmlAttr(a, "numFmtId")] = xmlAttr(a, "formatCode") || "General";
      else if (tag === "cellXfs") cellStyles = true;
      else if (tag === "xf" && cellStyles) styles.push(xmlAttr(a, "numFmtId") || "0");
    },
    close(tag) { if (tag === "cellXfs") cellStyles = false; },
  });
  const persons = new Map();
  await doc.scan(part("person"), { open(tag, a) { if (tag === "person") persons.set(xmlAttr(a, "id"), xmlAttr(a, "displayName") || ""); } });
  // hidden sheets go last, and are read last
  const order = [...list.filter(s => !s.hidden), ...list.filter(s => s.hidden)], bounds = { rows: 0, cells: 0 }, beyond = { cells: 0, strings: 0 };
  for (const sheet of order) await readSheet(doc, sheet, { strings, shared, codes, styles, date1904, persons, bounds, beyond });
  const hidden = list.filter(s => s.hidden), props = doc.properties, count = key => order.reduce((n, s) => n + s[key], 0);
  const head = [`Workbook ${doc.name} · ${sheetPlural(list.length, "sheet")}${hidden.length ? ` (${hidden.map(s => `“${s.name}”`).join(", ")} hidden)` : ""}` +
    [props.modified && " · modified " + props.modified, props.byline && (props.modified ? " by " : " · by ") + props.byline].filter(Boolean).join(""),
    names.length && "Named ranges: " + names.slice(0, 50).join(" · ") + (names.length > 50 ? ` · and ${names.length - 50} more` : "")].filter(Boolean).join("\n");
  const digest = sheetDigest(head, order, sheetTarget()), charts = count("chartCount"), formulas = count("formulaCount"), notes = count("noteCount");
  const linked = type => [...rels.values()].some(r => r.type === type);
  return {
    kind: "spreadsheet", text: digest.text, sheets: digest.sheets, outline: digest.sheets.map(s => ({ title: s.name, level: 1, at: s.start })),
    readNotes: ["Workbook", sheetPlural(list.length, "sheet") + (hidden.length ? ` (${hidden.length} hidden)` : ""),
      ...digest.sheets.filter(s => s.sentRows < s.rows).map(s => `“${s.name}”: ${s.sentRows.toLocaleString("en-US")} of ${sheetPlural(s.rows, "row")} sent, statistics over all`),
      formulas && sheetPlural(formulas, "formula"), notes && sheetPlural(notes, "note"), charts && `${sheetPlural(charts, "chart")} ${OFFICE_READERS.chart ? "read as data" : "not read"}`,
      bounds.stopped && `reading stopped after ${bounds.stopped === "rows" ? "1,000,000 rows" : "5,000,000 cells"}`,
      ...order.map(s => s.missing ? `“${s.name}” missing from the file` : s.skipped ? `“${s.name}” not read` : s.cut === "size" && `“${s.name}”: only its first 256 MB read`),
      beyond.strings && `${sheetPlural(beyond.strings, "cell")} with a missing shared text shown empty`, beyond.cells && `${sheetPlural(beyond.cells, "cell")} past column XFD not read`,
      linked("externalLink") && "links to other workbooks not followed", linked("vbaProject") && "macros not read", linked("connections") && "data connections not used",
      linked("pivotCacheDefinition") && "pivot tables read from their cells"].filter(Boolean),
  };
}

// One sheet: its tables, notes and charts, then its cells a row at a time
async function readSheet(doc, sheet, { strings, shared, codes, styles, date1904, persons, bounds, beyond }) {
  sheet.date1904 = date1904;
  if (bounds.stopped) { sheet.skipped = bounds.stopped; return; }
  if (!sheet.part || !doc.part(sheet.part)) { sheet.missing = true; return; }
  const rels = await doc.rels(sheet.part), part = type => officeRel(rels, type);
  // charts: the drawing's chart parts, given to the chart reader when one is registered
  const drawing = part("drawing");
  if (drawing) {
    const drawn = await doc.rels(drawing), found = [];
    await doc.scan(drawing, { open(tag, a) { const rel = tag === "chart" && drawn.get(xmlAttr(a, "id", REL_NS)); if (rel?.type === "chart" && !rel.external) found.push(rel.target); } });
    sheet.chartCount = found.length;
    for (const chart of found) { const md = OFFICE_READERS.chart && (await OFFICE_READERS.chart(doc, chart))?.trim(); if (md) sheet.charts.push(md); }
  }
  if (sheet.chart) return;
  // a table part names its header row and its columns, over the rule that finds a header
  const tables = [];
  for (const rel of rels.values()) if (rel.type === "table" && !rel.external) {
    let table = null;
    await doc.scan(rel.target, { open(tag, a) {
      if (tag === "table") { const at = sheetRef((xmlAttr(a, "ref") || "").split(":")[0]); table = at && { ...at, header: xmlAttr(a, "headerRowCount") !== "0", names: [] }; }
      else if (tag === "tableColumn" && table) table.names.push(xmlAttr(a, "name") || "");
    } });
    if (table) tables.push(table);
  }
  if (tables.length) {
    tables.sort((a, b) => a.r - b.r);
    sheet.header = tables[0].header ? tables[0].r : null;
    for (const table of tables) table.names.forEach((label, i) => { sheet.labels[table.c + i] ??= label; });
  }
  // notes: threaded comments (with their author's name from the workbook's people) and the older notes; Excel keeps a note beside
  // each threaded comment that stands in for it in older versions, which is left out. Every note is counted; the 200 that come first
  // by cell are kept, to be listed
  const notes = [], threaded = new Set(), byCell = (a, b) => a.at.r - b.at.r || a.at.c - b.at.c;
  let note = null, inText = false, phonetic = 0;
  const keep = () => { sheet.noteCount++; notes.push(Object.assign(note, { at: sheetRef(note.ref) || { r: 0, c: 0 } })); if (notes.length === 400) notes.sort(byCell).length = 200; note = null; };
  await doc.scan(part("threadedComment"), {
    open(tag, a) { if (tag === "threadedComment") note = { ref: xmlAttr(a, "ref") || "", author: persons.get(xmlAttr(a, "personId")) || "", text: "" }; else if (tag === "text") inText = true; },
    text(t) { if (note && inText && note.text.length <= SHEET_CELL_CHARS) note.text += t; },
    close(tag) { if (tag === "threadedComment" && note) { threaded.add(note.ref); keep(); } else if (tag === "text") inText = false; },
  });
  const authors = [];
  let author = null;
  await doc.scan(part("comments"), {
    open(tag, a) {
      if (tag === "author") author = "";
      else if (tag === "comment") note = threaded.has(xmlAttr(a, "ref")) ? null : { ref: xmlAttr(a, "ref") || "", author: authors[+xmlAttr(a, "authorId")] || "", text: "" };
      else if (tag === "rPh") phonetic++; else if (tag === "t") inText = true;
    },
    text(t) { if (author !== null) author += t; else if (note && inText && !phonetic && note.text.length <= SHEET_CELL_CHARS) note.text += t; },
    close(tag) {
      if (tag === "author") { authors.push(author.trim()); author = null; }
      else if (tag === "comment" && note) {
        // Excel opens a note with its author's name
        if (note.author && note.text.startsWith(note.author + ":")) note.text = note.text.slice(note.author.length + 1);
        keep();
      } else if (tag === "rPh") phonetic--; else if (tag === "t") inText = false;
    },
  });
  sheet.notes = notes.sort(byCell).slice(0, 200).map(n => `${n.ref}${n.author ? ` (${n.author})` : ""}: ${sheetShown(n.text.trim())}`);

  const partial = {}, field = { v: "", f: "", t: "" };
  let row = null, cell = null, text = "", last = 0, column = -1, inline = 0;
  const commit = () => {
    if (column >= SHEET_COLUMNS || row.cells.length >= SHEET_COLUMNS) { beyond.cells++; return; }
    const { t, v, f } = cell, code = codes[styles[cell.s]] ?? "General", at = sheetColumn(column) + row.r;
    if (f) {
      sheet.formulaCount++;
      const formula = f.text.trim().slice(0, SHEET_CELL_CHARS), [a, b] = (f.ref || "").split(":").map(sheetRef);
      const copied = f.type === "shared" && a && b ? [b.r > a.r && "down", b.c > a.c && "right"].filter(Boolean).join(" and ") : "";
      if (formula && ++sheet.formulaEntries <= 50) sheet.formulas.push(f.type === "array" ? `${f.ref || at} = {${formula}}` : f.type === "shared" ? `${f.ref || at} = ${formula}${copied ? ", copied " + copied : ""}` : `${at} = ${formula}`);
    }
    let value;
    if (v === null || (v === "" && t !== "str" && t !== "inlineStr")) value = f ? { kind: "none", text: "(no saved value)" } : t === "inlineStr" && cell.is ? { kind: "text", text: cell.is } : null;
    else if (t === "s") { value = { kind: "text", text: strings[+v] ?? "" }; if (!(+v >= 0 && +v < shared && +v % 1 === 0)) beyond.strings++; }
    else if (t === "inlineStr" || t === "str") value = { kind: "text", text: cell.is || v };
    else if (t === "b") value = { kind: "bool", text: /^(1|true)$/i.test(v) ? "TRUE" : "FALSE" };
    else if (t === "e") value = { kind: "error", text: v };
    else if (t === "d") {
      // an ISO 8601 date in the cell, counted as the serial Excel gives it in the 1900 system
      const ms = Date.parse(/[zZ]|[+-]\d\d:?\d\d$/.test(v) ? v : v + (v.length > 10 ? "Z" : "")), serial = ms / 864e5 + 25569 - (date1904 ? 1462 : 0);
      value = Number.isFinite(ms) ? { kind: "date", num: serial, code: sheetFormat(code).date ? code : serial % 1 ? "yyyy-mm-dd hh:mm:ss" : "yyyy-mm-dd" } : { kind: "text", text: v };
    } else {
      // a duration is shown as its format shows it, and counted in the statistics as a number of the unit its format counts (hours)
      const n = +v, format = sheetFormat(code), counted = format.per && +(n * format.per).toPrecision(15);
      value = !Number.isFinite(n) ? { kind: "text", text: v } : format.per ? { kind: "number", num: counted, raw: String(counted), text: format(n), unit: format.unit } : { kind: format.date ? "date" : "number", num: n, raw: v, code };
    }
    if (value && (value.kind !== "text" || value.text !== "")) row.cells.push({ c: column, ...value });
  };
  try {
    await doc.scan(sheet.part, {
      open(tag, a) {
        switch (tag) {
          case "row": row = { r: +xmlAttr(a, "r") || last + 1, cells: [] }; last = row.r; column = -1; if (/^(1|true)$/i.test(xmlAttr(a, "hidden") || "")) sheet.hiddenRows++; break;
          case "c": column = sheetRef(xmlAttr(a, "r"))?.c ?? column + 1; cell = row && { t: xmlAttr(a, "t") || "n", s: +xmlAttr(a, "s") || 0, v: null, f: null, is: "" }; break;
          case "v": if (cell) { cell.v = ""; text = "v"; } break;
          case "f": if (cell) { cell.f = { text: "", type: xmlAttr(a, "t"), ref: xmlAttr(a, "ref") }; text = "f"; } break;
          case "is": inline++; break;
          case "rPh": phonetic++; break;
          case "t": if (cell && inline && !phonetic) text = "t"; break;
          case "col": if (/^(1|true)$/i.test(xmlAttr(a, "hidden") || "") && sheet.hiddenColumns.length < 1000) sheet.hiddenColumns.push([(+xmlAttr(a, "min") || 1) - 1, (+xmlAttr(a, "max") || 1) - 1]); break;
          case "mergeCell": if (sheet.merges.length < 10000) sheet.merges.push(xmlAttr(a, "ref") || ""); break;
        }
      },
      text(t) {
        if (!text || !cell) return;
        if (text === "v") { if (cell.v.length < 400) cell.v += t; }
        else if (text === "f") { if (cell.f.text.length < 400) cell.f.text += t; }
        else if (cell.is.length <= SHEET_CELL_CHARS) cell.is += t;
      },
      close(tag) {
        if (tag === "c") { if (cell) commit(); cell = null; }
        else if (tag === "row") { if (row) sheetRow(sheet, row, bounds); row = null; }
        else if (tag === "v" || tag === "f" || tag === "t") text = "";
        else if (tag === "is") inline--;
        else if (tag === "rPh") phonetic--;
      },
    }, partial);
  } catch (e) { if (e !== SHEET_STOP) throw e; }
  if (partial.cut) sheet.cut = "size";
  sheetEnd(sheet);
  // only the rows that may be sent are shown in their formats
  for (const kept of [...sheet.head, ...sheet.tail, sheet.headerRow].filter(Boolean)) for (const c of kept.cells) c.text ??= sheetFormat(c.code)(c.num, date1904);
}
OFFICE_READERS.xlsx = OFFICE_READERS.xlsm = readXlsx;

// ---------- CSV and TSV ----------
// RFC 4180 text read as it streams: tabs for a .tsv or when they are most of the separators in the first five lines, else semicolons
// when they outnumber commas there (the CSV of a European Excel), else commas. UTF-16 by its byte order mark, else UTF-8, else (bytes
// that are not UTF-8) windows-1252. A cell is a number only as digits with an optional point, or with thousands commas where the
// delimiter is not a comma; a date only in ISO form. Where the delimiter is a semicolon the comma is the decimal sign, and a point
// between groups of three digits separates thousands: 1,250 is 1.25 and 1.250,50 is 1250.5. Unless the file shows the other use:
// pandas and R write semicolons with a decimal point, so when the text read before the delimiter is chosen holds a number that only
// a decimal point explains (2.5, 0.125, 1234.5) and none that only a decimal comma explains (2,5, 1.250,50), the point is the
// decimal sign there too, and 1.005 is not 1005. Cells are shown exactly as written.
const CSV_NUMBER = /^-?\d+(\.\d+)?$/, CSV_GROUPED = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/, CSV_COMMA = /^-?(\d+|[1-9]\d{0,2}(\.\d{3})+)(,\d+)?$/, CSV_DATE = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)?$/;
const CSV_LINE_MAX = 2 ** 20, CSV_NOT_UTF8 = { reason: "not UTF-8" };

// One record of s from i: { fields, end }, or undefined when it may go on in text not read yet. stop finds the delimiter or a line end.
function csvRecord(s, i, stop, eof) {
  if (i >= s.length) return;
  const fields = [];
  for (;;) {
    let value = "";
    if (s[i] === '"') {
      for (let j = i + 1; ;) {
        const q = s.indexOf('"', j);
        if (q < 0 || (q + 1 === s.length && !eof)) return; // the quote may close, or be doubled, further on
        value += s.slice(j, q);
        if (s[q + 1] === '"') { value += '"'; j = q + 2; continue; }
        i = q + 1;
        break;
      }
    }
    stop.lastIndex = i;
    const k = stop.exec(s)?.index ?? s.length;
    if (k === s.length && !eof) return;
    fields.push(value + s.slice(i, k)); // anything after a closing quote is kept, as spreadsheets keep it
    if (k === s.length) return { fields, end: k };
    if (s[k] !== "\r" && s[k] !== "\n") { i = k + 1; continue; }
    if (s[k] === "\r" && k + 1 === s.length && !eof) return; // a CR LF cut between two reads
    return { fields, end: k + (s[k] === "\r" && s[k + 1] === "\n" ? 2 : 1) };
  }
}

async function readCsv(doc) {
  const b = new Uint8Array(await doc.blob.slice(0, 2).arrayBuffer());
  const utf16 = b[0] === 0xff && b[1] === 0xfe ? "utf-16le" : b[0] === 0xfe && b[1] === 0xff ? "utf-16be" : null;
  try { return await readRows(doc, utf16 || "utf-8"); } catch (e) { if (e !== CSV_NOT_UTF8) throw e; }
  return readRows(doc, "windows-1252");
}

async function readRows(doc, encoding) {
  const { name } = doc, sheet = newSheet(name.replace(/\.[^.]*$/, "") || name, false), bounds = { rows: 0, cells: 0 }, beyond = { cells: 0 };
  const decoder = new TextDecoder(encoding, { fatal: encoding === "utf-8" }), reader = doc.blob.stream().getReader();
  let s = "", delimiter = doc.format === "tsv" ? "\t" : null, comma = null, stop = null, record = 1, done = false, slice = performance.now(), filled = 0, head = 0;
  const decode = bytes => { try { return decoder.decode(bytes, { stream: !done }); } catch { throw CSV_NOT_UTF8; } };
  try {
    while (!done) {
      doc.check();
      const read = await reader.read();
      done = read.done;
      s += decode(read.value);
      if (!delimiter) {
        if (!done && s.length < 65536 && (s.match(/\n/g) || []).length < 5) continue;
        const lines = s.split(/\r\n?|\n/, 5).join("\n"), count = ch => lines.split(ch).length - 1;
        delimiter = count("\t") > count(",") + count(";") ? "\t" : count(";") > count(",") ? ";" : ",";
      }
      stop ||= new RegExp(`[${delimiter === "\t" ? "\\t" : delimiter}\\r\\n]`, "g");
      let at = 0;
      if (comma === null) {
        // a file separated by semicolons: whether its decimal sign is the comma, by the numbers among the fields of the records in
        // its first million characters, which csvRecord reads here as it reads them below (a quote opens a field only at its start)
        const fields = [];
        if (delimiter === ";") for (let i = 0, rec; i < 2 ** 20 && (rec = csvRecord(s, i, stop, done)); i = rec.end) fields.push(...rec.fields);
        comma = delimiter === ";" && (fields.some(f => f.includes(",") && CSV_COMMA.test(f) && !CSV_GROUPED.test(f)) || !fields.some(f => f.includes(".") && CSV_NUMBER.test(f) && !CSV_COMMA.test(f)));
      }
      for (let rec; (rec = csvRecord(s, at, stop, done)); at = rec.end, record++) {
        if (rec.end - at > CSV_LINE_MAX) throw officeError(`${name}: row ${record.toLocaleString("en-US")} is longer than 1 MB.`);
        const cells = [];
        rec.fields.forEach((field, c) => {
          if (!field) return;
          if (c >= SHEET_COLUMNS) return beyond.cells++;
          // raw: the number as digits and a decimal point, or null for a cell that is none
          const raw = comma && CSV_COMMA.test(field) ? field.replace(/\./g, "").replace(",", ".") : CSV_NUMBER.test(field) || (delimiter !== "," && CSV_GROUPED.test(field)) ? field.replace(/,/g, "") : null;
          const date = raw === null && CSV_DATE.test(field) && Date.parse(field.replace(" ", "T") + (field.length > 10 ? "Z" : ""));
          cells.push(raw !== null ? { c, kind: "number", num: +raw, raw, text: field.slice(0, SHEET_CELL_CHARS + 1) }
            : Number.isFinite(date) ? { c, kind: "date", num: date / 864e5 + 25569, text: field } : { c, kind: "text", text: field.slice(0, SHEET_CELL_CHARS + 1) });
        });
        // one column: a text over a number or a date is the column's name, which the digest's rule for a header (two texts or more) does not see
        if (cells.length && ++filled === 1) head = rec.fields.length === 1 && cells[0].kind === "text" && record;
        else if (cells.length && filled === 2 && head && rec.fields.length === 1 && cells[0].kind !== "text") { sheet.header = head; sheetHeader(sheet); }
        sheetRow(sheet, { r: record, cells }, bounds);
        if (performance.now() - slice > OFFICE_SLICE_MS) { await officeYield(); doc.check(); slice = performance.now(); }
      }
      s = s.slice(at);
      if (s.length > CSV_LINE_MAX || (done && s)) throw officeError(`${name}: row ${record.toLocaleString("en-US")} ${(s.match(/"/g) || []).length % 2 ? "has an unclosed quote" : "is longer than 1 MB"}.`);
    }
  } catch (e) { if (e !== SHEET_STOP) throw e; } finally { reader.cancel().catch(() => {}); }
  sheetEnd(sheet);
  const label = { "\t": "tabs", ";": ";", ",": "," }[delimiter || ","], kind = doc.format.toUpperCase();
  const digest = sheetDigest(`${kind} ${name} · separated by ${label}${encoding === "windows-1252" ? " · windows-1252" : ""}`, [sheet], sheetTarget()), [one] = digest.sheets;
  return {
    kind: "spreadsheet", text: digest.text, sheets: digest.sheets, outline: [{ title: one.name, level: 1, at: one.start }],
    readNotes: [kind, sheetPlural(one.rows, "row"), one.sentRows < one.rows ? `${one.sentRows.toLocaleString("en-US")} sent, statistics over all` : "sent in full", `separated by ${label}`,
      encoding === "windows-1252" && "read as windows-1252", bounds.stopped && `reading stopped after ${bounds.stopped === "rows" ? "1,000,000 rows" : "5,000,000 cells"}`,
      beyond.cells && `${sheetPlural(beyond.cells, "cell")} past column XFD not read`].filter(Boolean),
  };
}
OFFICE_READERS.csv = OFFICE_READERS.tsv = readCsv;
