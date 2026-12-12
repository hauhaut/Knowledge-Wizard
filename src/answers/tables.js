"use strict";

// ---------- tables ----------
// Every table gets a sticky header, sortable columns, and copy and download actions. A column sorts numerically when
// every filled cell is a number ("1,250", "$900", "7.5K", "−3", "12%"), otherwise in natural text order.
const NUMBER = /^([+\-−])?\s*[$€£¥]?\s*(\d{1,3}(?:[,\u00a0\u202f ]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?|\.\d+)\s*(%|bn|tn|[kKmMbBtT])?$/;
const SCALE = { k: 1e3, m: 1e6, b: 1e9, bn: 1e9, t: 1e12, tn: 1e12 };
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

function numberOf(text) {
  const m = NUMBER.exec(text.trim());
  if (!m) return NaN;
  const value = Number(m[2].replace(/[,\u00a0\u202f ]/g, "")) * (SCALE[(m[3] || "").toLowerCase()] || 1);
  return m[1] === "-" || m[1] === "−" ? -value : value;
}

// header row first, then body rows in the order currently shown
const tableRows = table => [...table.rows].map(row => [...row.cells].map(plainText));
// A spreadsheet runs a cell that starts with = + - @, a tab or a carriage return as a formula, which can fetch an address or start a
// program; an apostrophe before it makes it text. A negative number stays a number.
const spreadsheetText = text => (/^[=+@\t\r]/.test(text) || (text.startsWith("-") && !/^-[\d.,]+%?$/.test(text)) ? "'" + text : text);
const quoteCsv = text => (/[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
const toCsv = rows => rows.map(row => row.map(cell => quoteCsv(spreadsheetText(cell))).join(",")).join("\r\n") + "\r\n";

// The first column labels the rows; a numeric column holds a number in every row. A table with one numeric column of
// 2 to 8 positive values under text labels is a pie of shares; any other table with a numeric column is an xychart
// with the first column as bars and the others as lines (at most 4 columns, 40 rows), where a column whose peak is
// more than ten times above or below the first one's is left out because one axis cannot show both. The value axis
// includes 0, so bar lengths compare (Mermaid's own axis runs from the smallest value to the largest). Two series or more are each named
// by their column, which Mermaid draws as a legend; one is named by the title.
function tableToMermaid(rows) {
  const [header, ...body] = rows;
  if (body.length < 2 || body.length > 40) return null;
  const labels = body.map(row => row[0] ?? ""), quote = text => text.replace(/"/g, "'"), values = c => body.map(row => numberOf(row[c] ?? ""));
  const numeric = header.map((_, c) => c).slice(1).filter(c => values(c).every(v => !Number.isNaN(v))).slice(0, 4);
  if (!numeric.length) return null;
  if (numeric.length === 1 && body.length <= 8 && values(numeric[0]).every(v => v > 0) && labels.every(label => Number.isNaN(numberOf(label)))) {
    return `pie showData\n    title ${quote(header[numeric[0]])}\n` + labels.map((label, i) => `    "${quote(label)}" : ${values(numeric[0])[i]}`).join("\n");
  }
  const peak = c => Math.max(...values(c).map(Math.abs)), series = numeric.filter((c, i) => !i || (peak(c) <= peak(numeric[0]) * 10 && peak(c) * 10 >= peak(numeric[0])));
  const charted = series.flatMap(values), low = Math.min(0, ...charted), high = Math.max(0, ...charted);
  return `xychart-beta\n    title "${series.map(c => quote(header[c])).join(", ")}"\n    x-axis [${labels.map(label => `"${quote(label)}"`).join(", ")}]\n`
    + (high > low ? `    y-axis ${low} --> ${high}\n` : "") + series.map((c, i) => `    ${i ? "line" : "bar"}${series.length > 1 ? ` "${quote(header[c])}"` : ""} [${values(c).join(", ")}]`).join("\n");
}

function enhanceTable(table) {
  const block = document.createElement("div"), tools = document.createElement("div"), wrap = document.createElement("div");
  let chart = null;
  const drawChart = async () => {
    chart.replaceChildren();
    try { await mountDiagram(chart, tableToMermaid(tableRows(table))); } catch (e) { chart.textContent = "The chart could not be drawn: " + e.message; }
  };
  block.className = "table-block";
  tools.className = "table-tools";
  tools.setAttribute("role", "group");
  tools.setAttribute("aria-label", "Table actions");
  wrap.className = "table-wrap";
  wrap.tabIndex = 0;
  wrap.setAttribute("role", "group");
  wrap.setAttribute("aria-label", "Table");
  tools.append(
    actionButton("Copy TSV", button => copyText(tableRows(table).map(row => row.map(spreadsheetText).join("\t")).join("\n"), button)),
    actionButton("Download CSV", () => downloadBlob(new Blob([toCsv(tableRows(table))], { type: "text/csv;charset=utf-8" }), "table.csv")),
  );
  if (tableToMermaid(tableRows(table))) {
    const toggle = actionButton("Chart", button => {
      if (chart) { chart.remove(); chart = null; } else { chart = document.createElement("div"); chart.className = "table-chart"; block.append(chart); drawChart(); }
      button.setAttribute("aria-pressed", String(!!chart));
    });
    toggle.setAttribute("aria-pressed", "false");
    tools.prepend(toggle);
  }
  replaceBlock(table, block);
  wrap.append(table);
  block.append(tools, wrap);
  table.tHead?.rows[0]?.querySelectorAll("th").forEach((th, column) => {
    const button = document.createElement("button");
    button.type = "button"; button.className = "sort";
    button.append(...th.childNodes);
    th.append(button);
    button.addEventListener("click", () => {
      const direction = { none: "ascending", ascending: "descending", descending: "none" }[th.getAttribute("aria-sort") || "none"];
      table.querySelectorAll("th").forEach(other => other.removeAttribute("aria-sort"));
      const body = table.tBodies[0];
      body.kwRows ||= [...body.rows];
      let rows = [...body.kwRows];
      if (direction !== "none") {
        th.setAttribute("aria-sort", direction);
        const items = rows.map(row => ({ row, text: row.cells[column] ? plainText(row.cells[column]) : "" }));
        const numeric = items.every(item => !item.text || !Number.isNaN(numberOf(item.text)));
        const sign = direction === "ascending" ? 1 : -1;
        // empty cells stay last in both directions
        items.sort((a, b) => !a.text - !b.text || (a.text && b.text ? sign * (numeric ? numberOf(a.text) - numberOf(b.text) : collator.compare(a.text, b.text)) : 0));
        rows = items.map(item => item.row);
      }
      body.append(...rows);
      if (chart) drawChart();
    });
  });
}

onRendered((el, { fresh }) => select(fresh, "table").forEach(enhanceTable));
