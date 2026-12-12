"use strict";

// ---------- visual blocks: numbers ----------
// The blocks of figures past bars, in a file of their own (visual-blocks.js holds the others): columns, parts of a whole, dials, ranges,
// scales, changes, rankings, ratings, pictograms and funnels, with the numbers they work out themselves.

// a percentage as it is read: one decimal under 10, whole from there ("4.6%", "25%")
const visualPct = x => (Math.abs(x) < 10 ? Math.round(Math.abs(x) * 10) / 10 : Math.round(Math.abs(x))) + "%";
const visualRound = n => String(Math.round(n * 10) / 10);
// Shares of a stacked bar's total in whole percents that add up to 100 (largest remainder): each share's floor, then one point each to
// the largest remainders, the earlier item first among equal ones. An item without a positive number has no share.
const visualShares = b => {
  const nums = b.items.map(i => (i.num > 0 ? i.num : 0)), total = nums.reduce((sum, n) => sum + n, 0), exact = nums.map(n => n / total * 100), shares = exact.map(Math.floor);
  [...exact.keys()].sort((p, q) => exact[q] % 1 - exact[p] % 1).slice(0, 100 - shares.reduce((sum, n) => sum + n, 0)).forEach(n => shares[n]++);
  return shares;
};
// an item's change from its earlier value: the way it went, and by how much in percent of the earlier value when that is a number other than 0
const visualChange = item => {
  const was = visualNumber(item.from), now = item.num;
  if (!Number.isFinite(was) || !Number.isFinite(now)) return ["", ""];
  return [now > was ? "up" : now < was ? "down" : "same", was ? (now > was ? "+" : now < was ? "−" : "") + visualPct((now - was) / Math.abs(was) * 100) : ""];
};
// each funnel stage's conversion from the stage before and from the first, none for the first stage or from a stage without a number
const visualRates = b => b.items.map((item, n) => [b.items[n - 1]?.num, b.items[0].num].map(base => (n && base > 0 && Number.isFinite(item.num) ? visualPct(item.num / base * 100) : "")));
const visualOutOf = b => (b.max ? Math.min(10, Math.max(1, Math.round(b.max))) : 5); // a rating's scale: 5 unless given, at most 10

Object.assign(VISUAL_BLOCKS, {
  // Columns stand on one baseline with the value over each bar and the label under it: eight to a row at most, rows of equal count past
  // that. A bar's height is a share of a fixed height in em (--p), so a value that wraps lifts the row and not one bar off the line.
  columns: { has: b => visualSeries(b) || b.items.some(i => Number.isFinite(i.num)), draw: (b, opts) => {
    if (visualSeries(b)) return visualGroups(b, opts);
    const scale = visualScale(b), list = footEl("ul", "vis-columns vis-k-" + Math.ceil(b.items.length / Math.ceil(b.items.length / 8)));
    for (const item of b.items) {
      const bar = footEl("span", "vis-column-bar vis-p-" + visualShare(Math.abs(item.num), scale));
      bar.setAttribute("aria-hidden", "true");
      list.append(visualToned(visualHold("li", "vis-column", visualHold("div", "vis-plot", footEl("p", "vis-num", item.value), bar), footEl("p", "vis-label", item.label)), item.tone));
    }
    return list;
  }, md: b => VISUAL_BLOCKS.bars.md(b) },
  stacked: { has: b => b.items.some(i => i.num > 0), draw: b => {
    const shares = visualShares(b), bar = footEl("div", "vis-stack"), legend = footEl("ul", "vis-legend");
    bar.setAttribute("aria-hidden", "true");
    b.items.forEach((item, n) => {
      // an item without a tone of its own takes the chart colour of its place, the same in the bar and the legend
      const colour = "vis-s-" + (n % 8 + 1), swatch = visualToned(footEl("span", "vis-swatch " + colour), item.tone);
      swatch.setAttribute("aria-hidden", "true");
      if (shares[n]) bar.append(visualToned(footEl("span", `vis-seg ${colour} vis-w-${shares[n]}`), item.tone));
      legend.append(visualHold("li", "vis-key", swatch, footEl("span", "vis-key-label", item.label), footEl("span", "vis-num", item.value), footEl("span", "vis-share", shares[n] + "%")));
    });
    return visualHold("div", "vis-stacked", bar, legend);
  }, md: b => { const shares = visualShares(b); return visualTable(["", "Value", "Share"], b.items.map((i, n) => [i.label, i.value, shares[n] + "%"])); } },
  rings: { has: b => b.items.some(i => Number.isFinite(i.num)), draw: b => {
    const list = footEl("ul", "vis-rings");
    for (const item of b.items) {
      const ring = footEl("span", "vis-ring vis-p-" + visualShare(item.num, b.max || 100));
      ring.setAttribute("aria-hidden", "true");
      list.append(visualToned(visualHold("li", "vis-ring-item", visualHold("div", "vis-dial", ring, footEl("span", "vis-dial-value", item.value)),
        item.label && footEl("p", "vis-ring-label", item.label), item.text && footEl("p", "vis-text", item.text)), item.tone));
    }
    return list;
  }, md: b => visualTable(["", "Value"], b.items.map(i => [i.label, i.value])) },
  // Ranges share one axis from the lowest number of any row to the highest: a band from each row's from to its to, a pin at its value,
  // and the figures as text beside the label, the value after a pin like the one on the track.
  range: { has: b => b.items.some(i => Number.isFinite(visualNumber(i.from)) && Number.isFinite(visualNumber(i.to))), draw: b => {
    const ends = b.items.map(i => [visualNumber(i.from), visualNumber(i.to), i.num]), all = ends.flat().filter(Number.isFinite), low = Math.min(...all);
    const at = n => visualShare(n - low, Math.max(...all) - low || 1), list = footEl("ul", "vis-bars vis-ranges");
    b.items.forEach((item, n) => {
      const [from, to, value] = ends[n], track = footEl("div", "vis-range-track"), figures = footEl("p", "vis-num", [item.from, item.to].filter(Boolean).join(" – "));
      track.setAttribute("aria-hidden", "true");
      if (Number.isFinite(from) && Number.isFinite(to)) track.append(footEl("span", `vis-band vis-x-${at(Math.min(from, to))} vis-w-${at(Math.max(from, to)) - at(Math.min(from, to))}`));
      if (Number.isFinite(value)) {
        const key = footEl("span", "vis-pin-key");
        key.setAttribute("aria-hidden", "true");
        track.append(footEl("span", "vis-pin vis-x-" + at(value)));
        figures.append(visualHold("span", "vis-range-at", key, item.value));
      }
      list.append(visualToned(visualHold("li", "vis-bar", footEl("div", "vis-label", item.label), figures, track), item.tone));
    });
    return list;
  }, md: b => { const valued = b.items.some(i => i.value); return visualTable(["", "From", "To", ...(valued ? ["Value"] : [])], b.items.map(i => [i.label, i.from, i.to, ...(valued ? [i.value] : [])])); } },
  // A scale is one axis between two poles with a dot per item and its label under the axis, shifted back over the dot by as much of its
  // own width as the dot is along the axis. A label is at most 25% of the axis wide, so two whose dots are 35 points or more apart cannot
  // meet (they would need 25 / (100 - 25), 33.3): closer ones go on the next row of labels (vis-r-N). The labels are one list in the
  // order of their dots, which a narrow card shows a line each.
  scale: { has: b => b.items.some(i => Number.isFinite(i.num)), draw: b => {
    const axis = footEl("div", "vis-axis"), rows = [], list = footEl("ul", "vis-marks");
    axis.setAttribute("aria-hidden", "true");
    for (const [x, item] of b.items.filter(i => Number.isFinite(i.num)).map(item => [visualShare(item.num, b.max || 100), item]).sort((p, q) => p[0] - q[0])) {
      const row = rows.findIndex(at => x - at >= 35), r = row < 0 ? rows.push(x) : (rows[row] = x, row + 1);
      axis.append(visualToned(footEl("span", "vis-dot vis-x-" + x), item.tone));
      list.append(visualToned(visualHold("li", `vis-mark vis-x-${x} vis-p-${x} vis-r-${r}`, footEl("span", "vis-mark-label", item.label), item.value && footEl("span", "vis-num", item.value)), item.tone));
    }
    return visualHold("div", "vis-scale", (b.left || b.right) && visualHold("p", "vis-poles", footEl("span", "", b.left), footEl("span", "", b.right)), axis, list);
  }, md: b => [(b.left || b.right) && `${b.left} ↔ ${b.right}`.trim(), b.items.map(i => `- ${i.label}: ${i.value}`).join("\n")].filter(Boolean).join("\n\n") },
  // A change is the earlier value, an arrow and the value now, and the change as an icon of its way with the word for it and the percent.
  // The value now and the change take the item's tone and no colour of their own, as a rise is not always good.
  change: { has: b => b.items.some(i => i.from || i.value), draw: b => {
    const list = footEl("ul", "vis-changes");
    for (const item of b.items) {
      const [way, pct] = visualChange(item), now = footEl("p", "vis-now");
      now.append(...(item.from ? [footEl("span", "vis-was", item.from), visualIconEl("arrow-right"), visualSr(" to ")] : []), visualToned(footEl("span", "vis-num", item.value), item.tone));
      const delta = way && visualToned(visualHold("p", "vis-delta", ...(way === "same" ? ["No change"] : [visualIconEl("trending-" + way), visualSr(way === "up" ? "up " : "down "), pct])), item.tone);
      list.append(visualHold("li", "vis-change", visualWords(item), visualHold("div", "vis-figures", now, delta)));
    }
    return list;
  }, md: b => visualTable(["", "From", "To", "Change"], b.items.map(i => { const [way, pct] = visualChange(i); return [i.label, i.from, i.value, way === "same" ? "no change" : pct || way]; })) },
  ranking: { has: b => b.items.length, draw: b => {
    const top = Math.max(0, ...b.items.map(i => Math.abs(i.num) || 0)), list = footEl("ol", "vis-ranking");
    b.items.forEach((item, n) => {
      const rank = footEl("span", "vis-rank", String(n + 1)), words = visualWords(item);
      rank.setAttribute("aria-hidden", "true"); // the list numbers its entries for a screen reader
      if (top && Number.isFinite(item.num)) {
        const track = visualHold("span", "vis-rank-track", footEl("span", "vis-rank-fill vis-w-" + visualShare(Math.abs(item.num), top)));
        track.setAttribute("aria-hidden", "true");
        words.append(track);
      }
      list.append(visualToned(visualHold("li", "vis-ranked", rank, words, item.value && footEl("span", "vis-num", item.value)), item.tone));
    });
    return list;
  }, md: b => b.items.map((i, n) => `${n + 1}. ` + visualJoin(i.label && `**${i.label}**`, i.value, i.text)).join("\n") },
  rating: { has: b => b.items.some(i => Number.isFinite(i.num)), draw: b => {
    const max = visualOutOf(b), list = footEl("ul", "vis-ratings");
    for (const item of b.items) {
      const rated = Number.isFinite(item.num), pips = footEl("span", "vis-pips");
      pips.setAttribute("aria-hidden", "true");
      pips.append(...Array.from({ length: max }, (_, n) => footEl("span", n < Math.round(item.num) ? "vis-pip vis-pip-on" : "vis-pip")));
      list.append(visualToned(visualHold("li", "vis-rating", visualWords(item), visualHold("div", "vis-score", rated && pips, footEl("span", "vis-num", rated ? `${visualRound(item.num)} / ${max}` : item.value))), item.tone));
    }
    return list;
  }, md: b => visualTable(["", "Rating"], b.items.map(i => [i.label, Number.isFinite(i.num) ? `${visualRound(i.num)} / ${visualOutOf(b)}` : i.value])) },
  // A pictogram is max dots, value of them filled; past 100 dots it is 100, each standing for max / 100.
  pictogram: { has: b => b.items.some(i => Number.isFinite(i.num)), draw: b => {
    const max = b.max || 10, dots = Math.min(100, Math.max(1, Math.round(max))), list = footEl("ul", "vis-pictograms");
    for (const item of b.items.filter(i => Number.isFinite(i.num))) {
      const filled = Math.min(dots, Math.max(0, Math.round(item.num / max * dots))), grid = footEl("span", "vis-dots");
      grid.setAttribute("aria-hidden", "true");
      grid.append(...Array.from({ length: dots }, (_, n) => footEl("span", n < filled ? "vis-pdot vis-pdot-on" : "vis-pdot")));
      list.append(visualToned(visualHold("li", "vis-pictogram", visualHold("p", "vis-picto-head", footEl("span", "vis-label", item.label), footEl("span", "vis-num", `${visualRound(item.num)} of ${visualRound(max)}`)), grid), item.tone));
    }
    return list;
  }, md: b => b.items.filter(i => Number.isFinite(i.num)).map(i => `- ${i.label}: ${visualRound(i.num)} of ${visualRound(b.max || 10)}`).join("\n") },
  // A funnel's stages are bars centred under their words, as wide as their share of the first stage (of the largest when the first has
  // no number); between two stages, the share that went on.
  funnel: { has: b => b.items.some(i => Number.isFinite(i.num)), draw: b => {
    const rates = visualRates(b), base = b.items[0].num > 0 ? b.items[0].num : Math.max(...b.items.map(i => i.num).filter(Number.isFinite)), list = footEl("ol", "vis-funnel");
    b.items.forEach((item, n) => {
      const bar = footEl("span", "vis-stage-bar vis-w-" + visualShare(item.num, base)), [previous, first] = rates[n];
      bar.setAttribute("aria-hidden", "true");
      list.append(visualToned(visualHold("li", "vis-stage", previous && visualHold("p", "vis-rate", visualIconEl("arrow-down"), `${previous} of previous` + (n > 1 && first ? ` · ${first} of first` : "")),
        visualHold("p", "vis-stage-words", footEl("span", "vis-stage-label", item.label), item.value && footEl("span", "vis-num", item.value)), bar), item.tone));
    });
    return list;
  }, md: b => { const rates = visualRates(b); return visualTable(["Stage", "Value", "Of previous", "Of first"], b.items.map((i, n) => [i.label, i.value, ...rates[n]])); } },
});
