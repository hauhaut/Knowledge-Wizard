"use strict";

// ---------- Charts in Word documents, slide decks and workbooks ----------
// A chart as the data it shows: its title, its type, its axis titles, and for each series its name, the cells it plots and the
// categories and values the file saved with it. Nothing is recalculated, and a workbook the chart links to is never opened: the values
// are the ones saved in the chart itself. At most CHART_SERIES series of CHART_POINTS points each are written, and the rest is counted.
// OFFICE_READERS.chart(doc, part) gives the chart as Markdown, or "" when the part holds no chart it can read; a reader counts the
// first in its readNotes as "n charts read as data", the second as "n charts not read".
const CHART_SERIES = 10, CHART_POINTS = 50;

// A saved value as the chart shows it: a date, a percentage, or the number, grouped when its format groups thousands
function chartValue(v, format, date1904) {
  const n = Number(v), code = format.replace(/"[^"]*"|\\.|\[[^\]]*\]/g, "");
  if (!v.trim() || !Number.isFinite(n)) return v.trim();
  if (/[dmy]/i.test(code) && !/[0#]/.test(code)) { // serial days, from 1899-12-30, or from 1904-01-01
    const iso = new Date(Date.UTC(1899, 11, 30) + (n + (date1904 ? 1462 : 0)) * 864e5).toISOString();
    return /h/i.test(code) ? iso.slice(0, 16).replace("T", " ") : iso.slice(0, 10);
  }
  const percent = code.includes("%");
  return (percent ? n * 100 : n).toLocaleString("en-US", { maximumSignificantDigits: 15, useGrouping: /[0#],[0#]/.test(code) }) + (percent ? "%" : "");
}

OFFICE_READERS.chart = async (doc, part) => {
  const rels = await doc.rels(part), stack = [], series = [], types = [], axes = [];
  // slot: the name, categories or values of the series being read, { range, format, points: Map(index → text), count, numeric }
  let title = null, heading = null, ser = null, slot = null, point = null, level = 0, skip = 0, linked = false, date1904 = false;
  await doc.scan(part, {
    open(tag, a) {
      const parent = stack.at(-1);
      stack.push(tag);
      // extensions hold series filtered out of the chart, and other things it does not show
      if (skip || tag === "extLst") { skip++; return; }
      if (tag === "date1904") date1904 = /^(1|true)$/.test(xmlAttr(a, "val") ?? "1");
      else if (tag === "externalData") linked = !!rels.get(xmlAttr(a, "id", REL_NS))?.external;
      else if (tag === "title") heading = parent === "chart" ? "chart" : /Ax$/.test(parent) ? (axes.push(""), "axis") : null;
      else if (parent === "plotArea" && tag.endsWith("Chart")) types.push(tag.replace(/(3D)?Chart$/, "").replace(/^ofPie$/, "pie of pie"));
      else if (tag === "barDir") types[types.length - 1] = xmlAttr(a, "val") === "col" ? "column" : "bar";
      else if (tag === "ser" && parent?.endsWith("Chart")) series.push(ser = {});
      else if (ser && parent === "ser" && /^(tx|cat|val|xVal|yVal)$/.test(tag)) { slot = ser[{ xVal: "cat", yVal: "val" }[tag] || tag] = { range: "", format: "", points: new Map(), count: 0 }; level = 0; }
      else if (slot && (tag === "numCache" || tag === "numLit")) slot.numeric = true; // text caches are written as they are
      else if (slot && tag === "lvl") level++; // categories of several levels: the first is the one next to the axis
      else if (slot && tag === "pt" && level <= 1) { point = +xmlAttr(a, "idx") || 0; slot.count++; }
    },
    text(t) {
      const top = stack.at(-1);
      if (skip) return;
      if (heading && (top === "t" || top === "v")) {
        if (heading === "chart") title = (title ?? "") + t; else axes[axes.length - 1] += t;
      } else if (slot && top === "v" && (point !== null || stack.at(-2) === "tx")) {
        // a slot keeps the first points it meets, enough for any series written out
        const at = point ?? 0;
        if (slot.points.size < 1000 || slot.points.has(at)) slot.points.set(at, (slot.points.get(at) ?? "") + t);
      } else if (slot && top === "f") slot.range += t;
      else if (slot && top === "formatCode") slot.format += t;
    },
    close(tag) {
      stack.pop();
      if (skip) { skip--; return; }
      if (tag === "title") heading = null;
      else if (tag === "p" && heading) { if (heading === "chart") title = (title ?? "") + " "; else axes[axes.length - 1] += " "; }
      else if (tag === "pt") point = null;
      else if (tag === "ser") ser = slot = null;
      else if (slot && stack.at(-1) === "ser") slot = null;
    },
  });
  title = title?.replace(/\s+/g, " ").trim();
  if (!series.length && !title) return "";
  const range = f => f.replace(/\$/g, "").trim(), named = [...new Set(types)];
  const cats = series.find(s => s.cat)?.cat, titles = axes.map(t => t.replace(/\s+/g, " ").trim()).filter(Boolean);
  const about = [(named.length ? named.join(" and ") + " " : "") + "chart", titles.length && `axis titles ${titles.map(t => `“${t}”`).join(", ")}`,
    cats?.range && `categories ${range(cats.range)}`, linked && "values as last saved from a linked workbook"].filter(Boolean);
  const show = (cache, v) => cache.numeric ? chartValue(v, cache.format, date1904) : v.trim();
  const lines = series.slice(0, CHART_SERIES).map((s, i) => {
    const name = s.tx?.points.get(0)?.replace(/\s+/g, " ").trim() || `Series ${i + 1}`, from = s.val?.range ? ` (${range(s.val.range)})` : "";
    const values = [...(s.val?.points || [])].sort((x, y) => x[0] - y[0]).slice(0, CHART_POINTS), labels = s.cat || cats;
    if (!values.length) return `- ${name}${from}: no values saved in the file`;
    const shown = values.map(([at, v]) => (labels?.points.has(at) ? show(labels, labels.points.get(at)) + ": " : "") + show(s.val, v));
    return `- ${name}${from}: ${shown.join("; ")}${s.val.count > values.length ? `; and ${s.val.count - values.length} more points` : ""}`;
  });
  if (series.length > CHART_SERIES) lines.push(`- and ${series.length - CHART_SERIES} more series`);
  return [`Chart${title ? ` “${title}”` : ""} (${about.join("; ")})`, ...lines].join("\n");
};
