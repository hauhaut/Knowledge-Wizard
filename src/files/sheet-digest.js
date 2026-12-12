"use strict";

// ---------- Spreadsheet digest: what the model reads of a workbook or a CSV file ----------
// A sheet is read a row at a time (sheetRow) and keeps only what its digest needs: its first rows, its last five, its header, and
// statistics of every column over every row read. The digest (sheetDigest) puts the overview first: the workbook, then each sheet's
// line, the statistics of a sheet whose rows are not all sent, and its rows as a table with row numbers and column letters. A
// citation such as [S1 Sheet!B4:D9] is checked against that text (sheetCells).
const SHEET_FULL_ROWS = 500, SHEET_HEAD_ROWS = 30, SHEET_TAIL_ROWS = 5, SHEET_HEADER_ROWS = 10, SHEET_COLUMNS = 16384, SHEET_CELL_CHARS = 300;
const SHEET_ROWS_MAX = 1000000, SHEET_CELLS_MAX = 5000000;
// a text column lists its values with their counts up to SHEET_LISTED; distinct values are counted up to SHEET_DISTINCT in a column,
// and SHEET_DISTINCT_HELD in a sheet, past which the column holding the most stops counting
const SHEET_LISTED = 10, SHEET_DISTINCT = 10000, SHEET_DISTINCT_HELD = 100000;
const SHEET_STOP = { reason: "the workbook's bounds" };

const sheetPlural = (n, word) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const sheetColumn = c => { let s = ""; for (let n = c + 1; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
// "B4" or "$B$4" as { r: 4, c: 1 }, or null
function sheetRef(ref) {
  const m = /^\$?([A-Z]{1,3})\$?(\d{1,7})$/i.exec(String(ref ?? "").trim());
  if (!m) return null;
  let c = 0;
  for (const letter of m[1].toUpperCase()) c = c * 26 + letter.charCodeAt(0) - 64;
  return c <= SHEET_COLUMNS && +m[2] > 0 ? { r: +m[2], c: c - 1 } : null;
}

// A serial day number as [YYYY-MM-DD, HH:MM:SS], or null past what Excel shows as a date. The 1900 system counts from 1900-01-01 =
// 1 and has a 29 February 1900 that never was, at serial 60, so serials below it are one day later than the count from 1970-01-01 =
// 25569 says; Excel shows serial 0 as 1900-01-00. The 1904 system counts from 1904-01-01 = 0, which is serial 1462 of the other.
function sheetDate(serial, date1904) {
  let days = Math.floor(serial), seconds = Math.round((serial - days) * 86400);
  if (seconds === 86400) { days++; seconds = 0; }
  if (days < 0 || days > 2958465) return null;
  const day = date1904 ? new Date((days + 1462 - 25569) * 864e5).toISOString().slice(0, 10)
    : days === 60 ? "1900-02-29" : days === 0 ? "1900-01-00" : new Date((days - 25569 + (days < 60)) * 864e5).toISOString().slice(0, 10);
  return [day, new Date(seconds * 1000).toISOString().slice(11, 19)];
}

// what a digest may take: the character limit, less when the model's window holds less beside the request (budget.js, in the panel)
const sheetTarget = () => Math.min(READ_MAX_CHARS, typeof cfg === "object" && Number(cfg?.maxChars) || READ_MAX_CHARS, typeof fitChars === "function" ? fitChars() : READ_MAX_CHARS);

// ---------- reading rows ----------
// A sheet as it is read. header: the header row's number, undefined until the first ten rows have settled it, null for none.
const newSheet = (name, hidden) => ({ name, hidden, rows: 0, counted: 0, head: [], tail: [], pending: [], header: undefined, headerRow: null, labels: [], stats: [], held: 0,
  top: Infinity, bottom: 0, left: Infinity, right: -1, merges: [], hiddenRows: 0, hiddenColumns: [], formulas: [], formulaCount: 0, formulaEntries: 0, notes: [], noteCount: 0, charts: [], chartCount: 0, cut: "" });

// row: { r, cells: [{ c, kind, text, num, raw }] }; kind is text, bool, error, number, date or none (a formula without its value). A
// workbook's rows and cells are counted in bounds, and reading stops (SHEET_STOP) where they end.
function sheetRow(sheet, row, bounds) {
  if (!row.cells.length) return;
  if (bounds.rows >= SHEET_ROWS_MAX || bounds.cells + row.cells.length > SHEET_CELLS_MAX) {
    bounds.stopped = sheet.cut = bounds.rows >= SHEET_ROWS_MAX ? "rows" : "cells";
    throw SHEET_STOP;
  }
  bounds.rows++; bounds.cells += row.cells.length;
  sheet.top = Math.min(sheet.top, row.r); sheet.bottom = Math.max(sheet.bottom, row.r);
  for (const cell of row.cells) { sheet.left = Math.min(sheet.left, cell.c); sheet.right = Math.max(sheet.right, cell.c); }
  if (sheet.header !== undefined) return sheetKeep(sheet, row);
  sheet.pending.push(row);
  if (sheet.pending.length === SHEET_HEADER_ROWS) sheetHeader(sheet);
}

// The header: the first of the first ten rows with two or more cells, all of them text. Rows above it are shown as rows (titles).
function sheetHeader(sheet) {
  sheet.header ??= sheet.pending.find(row => row.cells.length > 1 && row.cells.every(cell => cell.kind === "text"))?.r ?? null;
  for (const row of sheet.pending.splice(0)) sheetKeep(sheet, row);
}

function sheetKeep(sheet, row) {
  if (row.r === sheet.header) { sheet.headerRow = row; return; }
  sheet.rows++;
  if (sheet.header === null || row.r > sheet.header) {
    sheet.counted++;
    for (const cell of row.cells) if (cell.kind !== "none") sheetCount(sheet, cell);
  }
  if (sheet.head.length < SHEET_FULL_ROWS) sheet.head.push(row);
  sheet.tail.push(row);
  if (sheet.tail.length > SHEET_TAIL_ROWS) sheet.tail.shift();
}

// A cell into its column's statistics: numbers by their stored value (their sum kept with the rounding error it lost, Neumaier's
// way), dates by their serial, anything else by its text. A duration is a number of its format's unit (cell.unit), which the column keeps
function sheetCount(sheet, cell) {
  const s = sheet.stats[cell.c] ||= { n: 0, numbers: 0, sum: 0, lost: 0, min: Infinity, max: -Infinity, places: 0, dates: 0, first: Infinity, last: -Infinity, texts: 0, values: new Map(), timed: 0 };
  s.n++;
  if (cell.kind === "number") {
    const x = cell.num, sum = s.sum + x, dot = cell.raw.indexOf(".");
    s.lost += Math.abs(s.sum) >= Math.abs(x) ? s.sum - sum + x : x - sum + s.sum;
    s.sum = sum; s.numbers++;
    if (cell.unit) { s.unit = cell.unit; s.timed++; }
    if (x < s.min) s.min = x;
    if (x > s.max) s.max = x;
    if (dot >= 0) s.places = Math.max(s.places, /e/i.test(cell.raw) ? 6 : Math.min(cell.raw.length - dot - 1, 6));
  } else if (cell.kind === "date") {
    s.dates++;
    if (cell.num < s.first) s.first = cell.num;
    if (cell.num > s.last) s.last = cell.num;
  } else {
    s.texts++;
    if (!s.values) return;
    const key = sheetShown(cell.text), n = s.values.get(key);
    if (n) return s.values.set(key, n + 1);
    if (s.values.size >= SHEET_DISTINCT) { sheet.held -= s.values.size; s.many = s.values.size; s.values = null; return; }
    s.values.set(key, 1);
    if (++sheet.held > SHEET_DISTINCT_HELD) {
      const most = sheet.stats.reduce((a, b) => b?.values && (!a || b.values.size > a.values.size) ? b : a, null);
      sheet.held -= most.values.size; most.many = most.values.size; most.values = null;
    }
  }
}

// once a sheet is read: its header if fewer than ten rows left it open, and only the counts of columns with many values
function sheetEnd(sheet) {
  if (sheet.header === undefined) sheetHeader(sheet);
  for (const s of sheet.stats) if (s?.values?.size > SHEET_LISTED) { s.distinct = s.values.size; s.values = null; }
}

// ---------- the digest ----------
// a cell's text in one line, at most SHEET_CELL_CHARS characters
const sheetShown = text => (text.length > SHEET_CELL_CHARS ? text.slice(0, SHEET_CELL_CHARS) + "…" : text).replace(/\s*[\r\n]+\s*/g, " ");
const sheetNumber = (x, digits) => (+x.toPrecision(15)).toLocaleString("en-US", { maximumFractionDigits: digits });

function sheetProfile(sheet, labels) {
  const lines = [`Columns (computed by Knowledge Wizard over all ${sheetPlural(sheet.counted, "row")}${sheet.cut ? " read" : ""}):`];
  sheet.stats.forEach((s, c) => {
    const parts = [], places = Math.min(s.places, 6), when = x => { const [day, time] = sheetDate(x, sheet.date1904) || [String(x), ""]; return day + (x % 1 ? " " + time.slice(0, 5) : ""); };
    const numbers = `min ${sheetNumber(s.min, 6)}, max ${sheetNumber(s.max, 6)}, sum ${sheetNumber(s.sum + s.lost, places)}, mean ${sheetNumber((s.sum + s.lost) / s.numbers, Math.max(2, places))}`;
    // a column of durations says the unit its numbers are in: its cells show 30:15, and its sum is 19,425 hours. Among plain numbers,
    // how many of the numbers they are
    const counted = n => s.timed === s.numbers ? `${sheetPlural(n, "duration")} in ${s.unit}` : sheetPlural(n, "number") + (s.timed ? `, ${s.timed.toLocaleString("en-US")} of them durations in ${s.unit}` : "");
    if (s.numbers === s.n) parts.push(`${counted(s.n)}: ${numbers}`);
    else {
      parts.push(sheetPlural(s.n, "value"));
      if (s.dates) parts.push(`dates ${when(s.first)} to ${when(s.last)}`);
      if (s.numbers) parts.push(`${counted(s.numbers)}: ${numbers}`);
      const distinct = s.values ? `${s.values.size.toLocaleString("en-US")} distinct: ${[...s.values].sort((a, b) => b[1] - a[1]).map(([v, n]) => `“${v}” ${n.toLocaleString("en-US")}`).join(", ")}`
        : s.many ? `more than ${s.many.toLocaleString("en-US")} distinct` : s.distinct ? `${s.distinct.toLocaleString("en-US")} distinct` : "";
      if (s.texts) parts.push(s.texts === s.n ? distinct : `${sheetPlural(s.texts, "text")}, ${distinct}`);
    }
    lines.push(`- ${sheetColumn(c)}${labels[c] ? ": " + sheetShown(labels[c]) : ""}: ${parts.join("; ")}`);
  });
  return lines.join("\n");
}

// how many of the rows sent are the sheet's first rows, in order; any after them are its last five
const sheetFirst = (sheet, rows) => { let k = 0; while (k < rows.length && rows[k] === sheet.head[k]) k++; return k; };

// One sheet's section. part: { sheet, sample (its statistics are shown), rows (those sent) }.
function sheetSection({ sheet: s, sample, rows, shown, labels }) {
  const line = [s.chart ? `## Chart sheet “${s.name}”` : `## Sheet “${s.name}”`, s.hidden && "hidden"];
  const end = [s.formulas.length && "Formulas: " + s.formulas.join(" · ") + (s.formulaEntries > s.formulas.length ? ` · and ${s.formulaEntries - s.formulas.length} more` : ""),
    s.notes.length && "Notes: " + s.notes.join(" · ") + (s.noteCount > s.notes.length ? ` · and ${s.noteCount - s.notes.length} more` : ""),
    s.charts.length && (s.charts.some(md => md.includes("\n")) ? "Charts:\n" + s.charts.join("\n\n") : "Charts: " + s.charts.join(" · "))];
  if (s.missing) line.push("missing from the file");
  else if (s.skipped) line.push(`not read: reading stopped at the workbook's first ${s.skipped === "rows" ? "1,000,000 rows" : "5,000,000 cells"}`);
  else if (!s.chart && !s.rows && !s.headerRow) line.push("empty");
  else if (!s.chart) {
    const from = sheetColumn(s.left) + s.top, to = sheetColumn(s.right) + s.bottom;
    const hiddenColumns = s.hiddenColumns.reduce((n, [a, b]) => n + Math.max(0, Math.min(b, s.right) - Math.max(a, s.left) + 1), 0);
    line.push(from === to ? from : `${from}:${to}`, sheetPlural(s.rows, "row") + (s.cut === "rows" || s.cut === "cells" ? " read, more not read" : ""),
      s.hiddenRows && sheetPlural(s.hiddenRows, "hidden row"), hiddenColumns && sheetPlural(hiddenColumns, "hidden column"),
      sample ? `${rows.length.toLocaleString("en-US")} sent, statistics over all${s.cut ? " read" : ""}` : "sent in full");
  }
  if (s.cut === "size") line.push("only its first 256 MB read");
  const out = [line.filter(Boolean).join(" · ")];
  if (s.merges.length) out.push("Merged: " + s.merges.slice(0, 50).join(", ") + (s.merges.length > 50 ? `, and ${s.merges.length - 50} more` : ""));
  if (sample) out.push(sheetProfile(s, labels));
  if (rows.length) {
    let left = Infinity, right = -1;
    for (const texts of [labels, ...rows.map(row => shown.get(row))]) texts.forEach((t, c) => { if (t) { left = Math.min(left, c); right = Math.max(right, c); } });
    const columns = Array.from({ length: right - left + 1 }, (_, i) => left + i), cell = t => sheetShown(t || "").replace(/\|/g, "\\|");
    out.push(`| Row | ${columns.map(c => sheetColumn(c) + (labels[c] ? ": " + cell(labels[c]) : "")).join(" | ")} |`, `|---|${"---|".repeat(columns.length)}`,
      ...rows.map(row => `| ${row.r} | ${columns.map(c => cell(shown.get(row)[c])).join(" | ")} |`));
  }
  if (sample && s.rows > rows.length) {
    // the rows read but not sent: those after the first rows sent, up to the last five or, once those are dropped, to the end
    const k = sheetFirst(s, rows), from = s.head[k] ? s.head[k].r : s.head.at(-1).r + 1, to = k < rows.length ? rows[k].r - 1 : s.tail.at(-1).r;
    out.push(`[${from < to ? `Rows ${from.toLocaleString("en-US")}–${to.toLocaleString("en-US")}` : `Row ${from.toLocaleString("en-US")}`} not sent. The statistics above cover them.]`);
  }
  out.push(...end.filter(Boolean));
  return out.join("\n");
}

// The digest of a workbook or a CSV file: `lines` (the workbook line, its named ranges), then each sheet in the order given (hidden
// ones last). Sheets of up to SHEET_FULL_ROWS rows are sent in full, larger ones as their statistics, their first 30 rows and their
// last 5. While the digest is over `target` characters, the largest full sheet becomes statistics and those rows; then rows are dropped
// from the end, and every sheet keeps its line and its statistics. Returns the text and, for each sheet, where its section lies.
function sheetDigest(lines, list, target) {
  const parts = list.map(sheet => {
    // what each row kept shows: its cells' text, and the text of a cell merged down over it
    const shown = new Map([...sheet.head, ...sheet.tail].map(row => [row, row.cells.reduce((texts, cell) => (texts[cell.c] = cell.text, texts), [])]));
    const byRow = new Map([...shown].map(([row, texts]) => [row.r, texts])), labels = [...sheet.labels];
    sheet.headerRow?.cells.forEach(cell => { labels[cell.c] ??= cell.text; });
    for (const ref of sheet.merges) {
      const [a, b] = ref.split(":").map(sheetRef);
      if (!a || !b) continue;
      if (a.r <= sheet.headerRow?.r && b.r >= sheet.headerRow?.r && labels[a.c]) for (let c = a.c + 1; c <= b.c; c++) labels[c] ||= labels[a.c];
      const text = byRow.get(a.r)?.[a.c];
      if (text && b.r > a.r) for (const [r, texts] of byRow) if (r > a.r && r <= b.r) texts[a.c] ||= text;
    }
    const sample = sheet.rows > SHEET_FULL_ROWS;
    return { sheet, sample, shown, labels, rows: sample ? [...sheet.head.slice(0, SHEET_HEAD_ROWS), ...sheet.tail] : [...sheet.head] };
  });
  const render = part => { const before = part.text?.length ?? -2; part.text = sheetSection(part); return part.text.length - before; };
  let total = lines.length + parts.reduce((n, part) => n + render(part), 0);
  for (let part; total > target && (part = parts.filter(p => !p.sample && p.sheet.rows > SHEET_HEAD_ROWS + SHEET_TAIL_ROWS).sort((a, b) => b.text.length - a.text.length)[0]);) {
    Object.assign(part, { sample: true, rows: [...part.sheet.head.slice(0, SHEET_HEAD_ROWS), ...part.sheet.tail] });
    total += render(part);
  }
  for (let i = parts.length - 1; i >= 0 && total > target; i--) {
    const part = parts[i];
    while (total > target && part.rows.length) {
      // the last five go together, then the first rows one at a time from the last
      const k = sheetFirst(part.sheet, part.rows);
      part.rows = part.rows.slice(0, k < part.rows.length ? k : -1);
      part.sample = true;
      total += render(part);
    }
  }
  let text = lines, at = 0;
  // header: the row whose cells are the column labels, which has no row of its own in the table (sheetCells)
  const sheets = parts.map(({ sheet, rows, text: section }) => {
    text += "\n\n"; at = text.length; text += section;
    return { name: sheet.name, hidden: sheet.hidden, rows: sheet.rows, sentRows: rows.length, start: at, end: text.length, ...(sheet.headerRow && { header: sheet.headerRow.r }) };
  });
  return { text, sheets };
}

// ---------- checking a citation of cells ----------
// What a cited range of a sheet holds in the digest: the cells of the range that were sent ([[ref, text]]), and as text to check a
// statement against, their column labels, the first text of each of their rows, the statistics of their columns when the range spans
// the rows that were not sent, and each number divided by a thousand, a million and a billion (to 1–3 decimals) where that is 1 or
// more, so "4.8 million" holds against 4,800,000. A cell of the header row holds its column's label. sent is false when no row of the
// range was sent and no statistics cover it. null when the source has no such sheet or the range is not one. Whole columns (D:E)
// are every row of them. held: the stretches of the digest a request carried, [start, end) each, when it cut the digest (all of it
// when not given): only the lines in them were sent, a row the cut runs through up to its last whole cell.
function sheetCells(source, sheet, range, held) {
  const name = String(sheet).trim().replace(/^'(.*)'$/, "$1").toLowerCase(), at = source.sheets?.find(s => s.name.toLowerCase() === name);
  const whole = /^\$?([A-Z]{1,3})\s*[:–-]\s*\$?([A-Z]{1,3})$/i.exec(String(range).trim());
  const [a, b = a, extra] = whole ? [sheetRef(whole[1] + "1"), { ...sheetRef(whole[2] + "1"), r: Infinity }] : String(range).split(/\s*[:–-]\s*/).map(sheetRef);
  if (!at || !a || !b || extra !== undefined) return null;
  const top = Math.min(a.r, b.r), bottom = Math.max(a.r, b.r), left = Math.min(a.c, b.c), right = Math.max(a.c, b.c);
  const all = source.text.slice(at.start, at.end).split("\n"), split = (line, cut) => line.slice(2, cut ? undefined : -2).split(" | ").slice(0, cut ? -1 : undefined).map(t => t.replace(/\\\|/g, "|"));
  // each line with the characters of it that were sent, from its start; stretches that touch or overlap are one (a read that goes on
  // from the request's cut gives the rest of the row the cut ran through)
  held &&= [...held].sort((x, y) => x[0] - y[0]).reduce((out, [x, y]) => { if (out.length && x <= out.at(-1)[1]) out.at(-1)[1] = Math.max(out.at(-1)[1], y); else out.push([x, y]); return out; }, []);
  let offset = at.start;
  const lines = all.map(line => {
    const from = offset, end = from + line.length;
    offset = end + 1;
    return [line, held ? Math.max(0, ...held.filter(([x, y]) => x <= from && y > from).map(([, y]) => Math.min(y, end) - from)) : line.length];
  });
  const labels = lines.find(([l]) => l.startsWith("| Row | ")) || ["| Row |", 0], columns = split(labels[0]).slice(1).map(h => ({ c: sheetRef(h.split(":")[0] + "1")?.c, label: h }));
  const inside = c => c >= left && c <= right, labelled = labels[1] < labels[0].length ? [] : columns.filter(col => inside(col.c) && col.label.includes(":")), out = labelled.map(col => col.label), cells = [];
  const head = at.header >= top && at.header <= bottom ? labelled.map(col => [sheetColumn(col.c) + at.header, col.label.slice(col.label.indexOf(":") + 2)]) : [];
  let sent = head.length > 0;
  for (const [line, seen] of lines) {
    const r = +/^\| (\d+) \| /.exec(line.slice(0, seen))?.[1];
    if (!(r >= top && r <= bottom)) continue;
    if (r > at.header) cells.push(...head.splice(0));
    const cut = seen < line.length, values = split(line.slice(0, seen), cut).slice(1);
    sent ||= !cut || values.some((_, i) => inside(columns[i]?.c));
    const first = values.find(v => v && !/^[-+]?[\d,.]+%?$/.test(v));
    if (first) out.push(first);
    values.forEach((v, i) => { if (v && inside(columns[i]?.c)) { cells.push([sheetColumn(columns[i].c) + r, v]); out.push(v); } });
  }
  cells.push(...head);
  // the rows the digest leaves out are named by a line of it, sent or not; their statistics count where their lines were sent
  const unsent = all.map(l => /^\[Rows? ([\d,]+)(?:–([\d,]+))? not sent/.exec(l)).find(Boolean);
  if (unsent && top <= +unsent[1].replace(/,/g, "") && bottom >= +(unsent[2] || unsent[1]).replace(/,/g, "")) {
    for (const [line, seen] of lines) { const c = seen === line.length && sheetRef(/^- ([A-Z]{1,3})[:\s]/.exec(line)?.[1] + "1")?.c; if (c !== false && inside(c)) { out.push(line); sent = true; } }
  }
  const scaled = new Set();
  for (const figure of out.join(" ").matchAll(/\d[\d,]*(?:\.\d+)?/g)) {
    const x = +figure[0].replace(/,/g, "");
    for (const unit of [1e3, 1e6, 1e9]) if (x / unit >= 1) for (const places of [1, 2, 3]) scaled.add(String(+(x / unit).toFixed(places)));
  }
  if (scaled.size) out.push([...scaled].join(" "));
  return { sent, cells, text: out.join("\n") };
}
