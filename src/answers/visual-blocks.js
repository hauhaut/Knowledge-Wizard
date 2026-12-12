"use strict";

// ---------- visual blocks ----------
// The block types a card is made of (visuals.js reads a fence into blocks of one shape). Each has has (whether it holds anything to
// show), draw (its element, every string set as text) and md (its Markdown, arranging strings visualCardMarkdown has already escaped).
// Lengths, places and fills are classes of whole percents (visualStyle); the numbers a block shows beyond the ones it was given (shares,
// changes, conversions, ranks, counts) are worked out here.

// an element holding the given children, the empty ones left out
const visualHold = (tag, className, ...children) => { const el = footEl(tag, className); el.append(...children.filter(Boolean)); return el; };
// a quote block's quotes as { text, by, role }: without by, the title is who said it
const visualQuotes = b => (b.text ? [{ text: b.text, by: b.by || b.title, role: b.by && b.title }] : b.items.filter(i => i.text).map(i => ({ text: i.text, by: i.label, role: i.value })));
// an item's title over its line of text
const visualWords = (item, title = "vis-row-title") => visualHold("div", "vis-words", item.label && footEl("p", title, item.label), item.text && footEl("p", "vis-text", item.text));
// an item as an entry of a Markdown list: its title in bold before its text, or its title alone
const visualLine = i => visualJoin(i.text ? i.label && `**${i.label}**` : i.label || i.value, i.text);
// part of whole as a whole percent from 0 to 100; 0 of a whole that is not a positive number
const visualShare = (part, whole) => (whole > 0 ? Math.max(0, Math.min(100, Math.round(part / whole * 100) || 0)) : 0);
// whether a block's series hold a number: a line's, and those of bars or columns, which then draw them grouped (visual-charts.js)
const visualSeries = b => b.series.some(s => s.values.some(Number.isFinite));
// a set's head in a Venn of three: the outer two are what only they hold, the middle one what both do
const visualVennHead = (item, n, shared) => (shared && n !== 1 ? item.label && "Only " + item.label : item.label || (shared ? "Both" : ""));
// Boxes in reading order joined by arrows, a row that wraps where the card is wide and a column where it is narrow (visual-blocks.css
// turns the arrows down); a cycle's last box points on to the way back to its first.
const visualFlow = (b, cycle) => {
  const list = footEl("ol", "vis-flow");
  b.items.forEach((item, n) => list.append(visualToned(visualHold("li", "vis-flow-step", visualHold("div", "vis-flow-box", item.icon && visualIconEl(item.icon), visualWords(item, "vis-tile-title")),
    (cycle || n < b.items.length - 1) && visualIconEl("arrow-right", "vis-flow-arrow")), item.tone)));
  return list;
};

const VISUAL_BLOCKS = {
  stats: { has: b => b.items.length, draw: b => {
    const list = footEl("dl", "vis-stats " + visualCols(b.items.length));
    for (const item of b.items) {
      const stat = footEl("div", "vis-stat"), value = visualToned(footEl("dd", VISUAL_FIGURE.test(item.value) ? "vis-value" : "vis-value vis-word"), item.tone), from = footEl("span", "vis-from", item.from);
      from.append(visualIconEl("arrow-right"), visualSr(" to "));
      value.append(...(item.from ? [from] : []), item.value);
      stat.append(footEl("dt", "vis-label", item.label), value, ...(item.text ? [footEl("dd", "vis-detail", item.text)] : []));
      list.append(stat);
    }
    return list;
  }, md: b => { const notes = b.items.some(i => i.text); return visualTable(["", "Value", ...(notes ? ["Note"] : [])], b.items.map(i => [i.label, (i.from ? i.from + " → " : "") + i.value, ...(notes ? [i.text] : [])])); } },
  bars: { has: b => visualSeries(b) || b.items.some(i => Number.isFinite(i.num)), draw: (b, opts) => {
    if (visualSeries(b)) return visualGroups(b, opts);
    const list = footEl("ul", "vis-bars"), scale = visualScale(b);
    for (const item of b.items) {
      const row = visualToned(footEl("li", "vis-bar"), item.tone), track = footEl("div", "vis-track");
      track.setAttribute("aria-hidden", "true");
      if (Math.abs(item.num) > 0) track.append(footEl("div", "vis-fill vis-w-" + Math.min(100, Math.round(Math.abs(item.num) / scale * 100))));
      row.append(footEl("div", "vis-label", item.label), footEl("div", "vis-num", item.value), track);
      list.append(row);
    }
    return list;
  }, md: b => (visualSeries(b) ? visualSeriesMd(b) : visualTable(["", "Value"], b.items.map(i => [i.label, "█".repeat(Math.round(Math.min(1, Math.abs(i.num || 0) / visualScale(b)) * 10)).padEnd(10, "░") + " " + i.value]))) },
  tiles: { has: b => b.items.length, draw: b => {
    // a tile without an icon in a row of tiles with icons has the plain mark in its place, so the titles line up and no tile looks unfinished
    const list = footEl("ul", `vis-tiles ${visualCols(b.items.length)}${b.branch ? " vis-branch" : ""}`), iconed = b.items.some(i => i.icon);
    for (const item of b.items) {
      const tile = visualToned(footEl("li", "vis-tile"), item.tone);
      if (iconed) tile.append(visualIconEl(item.icon || "circle-dot"));
      if (item.label) tile.append(footEl("p", "vis-tile-title", item.label));
      if (item.text) tile.append(footEl("p", "vis-text", item.text));
      if (item.points.length) tile.append(visualBullets(item.points));
      list.append(tile);
    }
    return list;
  }, md: b => b.items.map(i => "- " + visualJoin(i.label && `**${i.label}**`, i.text) + i.points.map(point => "\n  - " + point).join("")).join("\n") },
  box: { has: b => b.title || b.text, draw: b => { const box = footEl("div", "vis-box"); box.append(...(b.title ? [footEl("p", "vis-box-title", b.title)] : []), ...(b.text ? [footEl("p", "vis-text", b.text)] : [])); return box; },
    md: b => visualJoin(b.title && `**${b.title}**`, b.text) },
  arrow: { has: () => true, draw: () => { const arrow = footEl("div", "vis-arrow"); arrow.append(visualIconEl("arrow-down")); return arrow; }, md: () => "↓" },
  list: { has: b => b.items.length, draw: b => {
    if (!b.items.some(i => i.text || i.icon)) return visualBullets(b.items.map(i => i.label || i.value));
    const list = footEl("ul", "vis-list"), iconed = b.items.some(i => i.icon);
    for (const item of b.items) {
      const row = visualToned(footEl("li", "vis-row"), item.tone), words = footEl("div", "vis-words");
      if (iconed) { const badge = footEl("span", "vis-badge"); badge.append(visualIconEl(item.icon || "circle-dot")); row.append(badge); }
      words.append(...(item.label ? [footEl("p", "vis-row-title", item.label)] : []), ...(item.text ? [footEl("p", "vis-text", item.text)] : []));
      row.append(words);
      list.append(row);
    }
    return list;
  }, md: b => b.items.map(i => "- " + visualJoin(i.text ? i.label && `**${i.label}**` : i.label || i.value, i.text)).join("\n") },
  status: { has: b => b.items.length, draw: b => {
    const list = footEl("ol", "vis-status" + (b.items.some(i => i.label.length > 3) ? " vis-status-wide" : ""));
    for (const item of b.items) {
      const [icon, tone, word] = VISUAL_STATES[item.state] || [], cell = visualToned(footEl("li", "vis-state"), tone);
      cell.append(...(icon ? [visualIconEl(icon)] : []), footEl("span", "vis-state-label", item.label), ...(word ? [visualSr(" " + word)] : []));
      list.append(cell);
    }
    return list;
  }, md: b => b.items.map(i => ((VISUAL_STATES[i.state]?.[3] ?? "") + " " + i.label).trim()).join(" · ") },
  header: { has: b => b.title || b.text, draw: b => {
    const head = footEl("div", "vis-header"), words = footEl("div", "vis-words");
    words.append(...(b.title ? [footEl("p", "vis-header-title", b.title)] : []), ...(b.text ? [footEl("p", "vis-text", b.text)] : []));
    head.append(...(b.icon ? [visualIconEl(b.icon)] : []), words, ...(b.badge ? [visualToned(footEl("span", "vis-pill", b.badge), b.tone)] : []));
    return head;
  }, md: b => visualJoin((b.title && `**${b.title}**`) + (b.badge ? " · " + b.badge : ""), b.text) },
  highlight: { has: b => b.value, draw: b => { const box = visualToned(footEl("div", "vis-highlight"), b.tone); box.append(footEl("p", "vis-big", b.value), ...(b.text ? [footEl("p", "vis-text", b.text)] : [])); return box; },
    md: b => visualJoin(`**${b.value}**`, b.text) },
  note: { has: b => b.title || b.text, draw: b => {
    const note = visualToned(footEl("div", "vis-note"), b.tone), words = footEl("div", "vis-words");
    words.append(...(b.title ? [footEl("p", "vis-note-title", b.title)] : []), ...(b.text ? [footEl("p", "vis-text", b.text)] : []));
    note.append(...(b.icon ? [visualIconEl(b.icon)] : []), words);
    return note;
  }, md: b => ({ good: "✓ ", bad: "✗ ", warn: "⚠ " }[b.tone] || "") + visualJoin(b.title, b.text) },
  timeline: { has: b => b.items.length, draw: b => {
    const list = footEl("ol", "vis-timeline");
    for (const item of b.items) {
      // an event's tone is its state's icon in place of the dot, and its word for a screen reader: never the colour alone
      const event = visualToned(footEl("li", "vis-event"), item.tone), state = VISUAL_STATES[VISUAL_TONE_STATE[item.tone]];
      if (state) event.append(Object.assign(visualIconEl(state[0]), { className: `vis-i vis-i-${state[0]} vis-event-mark` }), visualSr(state[2] + ": "));
      event.append(...[["vis-date", item.date], ["vis-row-title", item.label], ["vis-text", item.text]].filter(([, text]) => text).map(([name, text]) => footEl("p", name, text)));
      list.append(event);
    }
    return list;
  }, md: b => b.items.map(i => "- " + (VISUAL_STATES[VISUAL_TONE_STATE[i.tone]]?.[3] ?? "").replace(/.$/, "$& ") + visualJoin((i.date && `**${i.date}**`) + (i.date && i.label ? " " : "") + i.label, i.text)).join("\n") },
  // A matrix of three or more columns stands as rows of labelled values in a narrow card (visuals.css), so each cell carries its column's
  // name. Numbers are shaded against the others in their column, which holds one measure in one unit. In the panel, four rows or more with
  // a column of numbers sort by a column from a select above the table; a cell that is no number (a state, a word) goes last either way.
  matrix: { has: b => b.columns.length && b.rows.length, draw: (b, { live }) => {
    const wrap = footEl("div", "vis-matrix" + (b.columns.length >= 3 ? " vis-matrix-" + Math.min(b.columns.length, 4) : "")), table = document.createElement("table"), head = table.createTHead().insertRow(), body = table.createTBody();
    const number = (row, c) => (!row.cells[c].state && Number.isFinite(row.cells[c].num) ? row.cells[c].num : NaN);
    const ranges = b.columns.map((_, c) => { const nums = b.rows.map(row => number(row, c)).filter(Number.isFinite); return [Math.min(...nums), Math.max(...nums)]; });
    if (live) wrap.tabIndex = 0; // a table wider than the card scrolls by keyboard
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", "Table");
    head.append(footEl("td"), ...b.columns.map(column => { const th = footEl("th", "", column); th.scope = "col"; return th; }));
    for (const row of b.rows) {
      const tr = body.insertRow(), th = footEl("th", "", row.label);
      th.scope = "row";
      tr.append(th, ...row.cells.map((cell, c) => {
        const td = footEl("td"), [icon, tone, word] = VISUAL_STATES[cell.state] || [], [low, high] = ranges[c];
        td.dataset.label = b.columns[c];
        if (icon) td.append(visualToned(visualIconEl(icon), tone), visualSr(word));
        else if (Number.isFinite(cell.num) && high > low) td.append(footEl("span", "vis-heat vis-heat-" + Math.round((cell.num - low) / (high - low) * 4), cell.text));
        else td.append(cell.text);
        return td;
      }));
    }
    wrap.append(table);
    // what a column sorts by: its numbers, else its dates (2024-03-15, 2024-03), when two rows or more have one
    const date = (row, c) => { const [, year, month, day = 1] = VISUAL_DATE.exec(row.cells[c].text) || []; return year ? Date.UTC(year, month - 1, day) : NaN; };
    const sorts = b.columns.map((_, c) => [number, date].find(key => b.rows.filter(row => Number.isFinite(key(row, c))).length >= 2)), rows = [...body.rows];
    if (!live || b.rows.length < 4 || !sorts.some(Boolean)) return wrap;
    const orders = [["As written"], ...sorts.flatMap((key, c) => (key ? [[`${b.columns[c]}: ${key === date ? "newest first" : "high to low"}`, c, -1], [`${b.columns[c]}: ${key === date ? "oldest first" : "low to high"}`, c, 1]] : [])), ["Row name: A to Z", -1]];
    const select = visualHold("select", "", ...orders.map(([text]) => footEl("option", "", text)));
    select.addEventListener("change", () => {
      const [, c, sign] = orders[select.selectedIndex], order = [...b.rows.keys()], value = n => sorts[c](b.rows[n], c);
      if (c === -1) order.sort((p, q) => collator.compare(b.rows[p].label, b.rows[q].label));
      else if (c !== undefined) order.sort((p, q) => Number.isNaN(value(p)) - Number.isNaN(value(q)) || sign * (value(p) - value(q)) || 0);
      body.append(...order.map(n => rows[n]));
    });
    return visualHold("div", "vis-sortable", visualHold("label", "vis-sort", footEl("span", "", "Sort rows"), select), wrap);
  }, md: b => visualTable(["", ...b.columns], b.rows.map(row => [row.label, ...row.cells.map(cell => VISUAL_STATES[cell.state]?.[3] ?? cell.text)])) },
  text: { has: b => b.text, draw: b => footEl("p", "vis-para", b.text), md: b => b.text },
  caption: { has: b => b.text, draw: b => footEl("p", "vis-caption", b.text), md: b => `*${b.text}*` },
  divider: { has: () => true, draw: () => footEl("hr", "vis-divider"), md: () => "" },

  // ---- structure and process ----
  // In the panel a step's number is a button that marks it done, a check in its place and its words dimmed; once one is, the first step
  // not done is ringed and a tally says how many are. The marks are not kept.
  steps: { has: b => b.items.length, draw: (b, { live }) => {
    const list = footEl("ol", "vis-steps"), tally = footEl("p", "vis-tally");
    b.items.forEach((item, n) => {
      const number = footEl(live ? "button" : "span", "vis-step-num", String(n + 1)), step = visualToned(visualHold("li", "vis-step", number, visualWords(item)), item.tone);
      list.append(step);
      if (!live) { number.setAttribute("aria-hidden", "true"); return; } // the list numbers its entries for a screen reader
      number.type = "button";
      number.setAttribute("aria-label", `Mark step ${n + 1} done`);
      number.setAttribute("aria-pressed", "false");
      number.addEventListener("click", () => {
        const done = step.classList.toggle("vis-step-done"), steps = [...list.children], left = steps.filter(other => !other.classList.contains("vis-step-done"));
        number.setAttribute("aria-pressed", done);
        number.replaceChildren(done ? visualIconEl("check") : String(n + 1));
        steps.forEach(other => other.classList.toggle("vis-step-next", other === left[0]));
        tally.textContent = `${steps.length - left.length} of ${steps.length} done`;
      });
    });
    if (!live) return list;
    tally.setAttribute("aria-live", "polite");
    return visualHold("div", "vis-stepper", list, tally);
  }, md: b => b.items.map((i, n) => `${n + 1}. ${visualLine(i)}`).join("\n") },
  flow: { has: b => b.items.length, draw: b => visualFlow(b), md: b => (b.items.some(i => i.text) ? VISUAL_BLOCKS.steps.md(b) : b.items.map(i => i.label || i.value).join(" → ")) },
  cycle: { has: b => b.items.length, draw: b => visualHold("div", "vis-cycle", visualFlow(b, true),
    visualHold("p", "vis-back", visualIconEl("arrow-down", "vis-back-arrow"), b.items[0].label ? "Back to " + b.items[0].label : "Back to the start")),
  md: b => VISUAL_BLOCKS.flow.md(b) + "\n\n↻ back to " + (b.items[0].label || "the start") },
  layers: { has: b => b.items.length, draw: b => visualHold("ol", "vis-layers", ...b.items.map((item, n) => visualToned(visualHold("li", "vis-layer vis-p-" + visualShare(n, b.items.length - 1 || 1),
    item.icon && visualIconEl(item.icon), visualWords(item)), item.tone))), md: b => VISUAL_BLOCKS.steps.md(b) },
  // A pyramid's tiers widen from 40% at the top to the whole card at the bottom, and deepen in colour the other way.
  pyramid: { has: b => b.items.length, draw: b => visualHold("ol", "vis-pyramid", ...b.items.map((item, n) => {
    const at = visualShare(n, b.items.length - 1 || 1), tier = visualHold("li", `vis-tier vis-w-${b.items.length > 1 ? 40 + Math.round(at * 0.6) : 100} vis-p-${100 - at}`, visualWords(item));
    return visualToned(tier, item.tone);
  })), md: b => b.items.map(i => "- " + visualLine(i)).join("\n") },
  board: { has: b => b.items.length, draw: b => visualHold("ul", "vis-board vis-c" + Math.min(b.items.length, 4), ...b.items.map(item => visualToned(visualHold("li", "vis-lane",
    visualHold("p", "vis-lane-head", footEl("span", "vis-lane-title", item.label), visualHold("span", "vis-count", String(item.points.length), visualSr(item.points.length === 1 ? " card" : " cards"))),
    item.text && footEl("p", "vis-text", item.text), item.points.length && visualHold("ul", "vis-cards", ...item.points.map(point => footEl("li", "vis-card", point)))), item.tone))),
  md: b => b.items.map(i => `**${i.label}** (${i.points.length})` + i.points.map(point => "\n- " + point).join("")).join("\n\n") },
  // A quadrant's four cells are top left, top right, bottom left and bottom right; its y axis runs up the left side, its x axis along
  // the bottom, and under 300px the cells stand in a column with both axes named above them (visual-blocks.css).
  quadrant: { has: b => b.items.length, draw: b => visualHold("div", "vis-quadrant", b.y && visualHold("p", "vis-axis-y", b.y, visualIconEl("arrow-down", "vis-up")),
    visualHold("ul", "vis-quads", ...b.items.slice(0, 4).map(item => visualToned(visualHold("li", "vis-quad", item.label && footEl("p", "vis-tile-title", item.label), item.text && footEl("p", "vis-text", item.text),
      item.points.length && visualBullets(item.points)), item.tone))),
    b.x && visualHold("p", "vis-axis-x", b.x, visualIconEl("arrow-right"))),
  md: b => [(b.x || b.y) && `*${[b.x && "x: " + b.x, b.y && "y: " + b.y].filter(Boolean).join(" · ")}*`, ...b.items.slice(0, 4).map(i => [`**${i.label}**`, i.text, ...i.points.map(point => "- " + point)].filter(Boolean).join("\n"))].filter(Boolean).join("\n\n") },
  // Two sets side by side; with three, the middle one is what the outer two share, under two overlapping shapes that key the columns.
  venn: { has: b => b.items.length >= 2, draw: b => {
    const sets = b.items.slice(0, 3), shared = sets.length === 3, shapes = visualHold("div", "vis-venn-shapes", footEl("span", "vis-venn-a"), footEl("span", "vis-venn-b"));
    shapes.setAttribute("aria-hidden", "true");
    const list = visualHold("ul", "vis-venn vis-venn-" + sets.length, ...sets.map((item, n) => visualToned(visualHold("li", "vis-set", footEl("p", "vis-set-title", visualVennHead(item, n, shared)),
      item.text && footEl("p", "vis-text", item.text), item.points.length && visualBullets(item.points)), item.tone)));
    return shared ? visualHold("div", "vis-venn-wrap", shapes, list) : list;
  }, md: b => { const sets = b.items.slice(0, 3); return sets.map((i, n) => [visualVennHead(i, n, sets.length === 3) && `**${visualVennHead(i, n, sets.length === 3)}**`, i.text, ...i.points.map(point => "- " + point)].filter(Boolean).join("\n")).join("\n\n"); } },
  // A versus is a table of two sides with the aspect between them; a cell that is a state shows its icon and word.
  versus: { has: b => b.columns.length >= 2 && b.rows.length, draw: b => {
    const table = document.createElement("table"), head = table.createTHead().insertRow(), body = table.createTBody();
    const th = (text, scope) => { const cell = footEl("th", "", text); cell.scope = scope; return cell; };
    const td = cell => { const [icon, tone, word] = VISUAL_STATES[cell.state] || []; return visualHold("td", "", ...(icon ? [visualToned(visualIconEl(icon), tone), visualSr(word)] : [cell.text])); };
    table.className = "vis-versus";
    head.append(th(b.columns[0], "col"), footEl("td", "", "vs"), th(b.columns[1], "col"));
    for (const row of b.rows) body.insertRow().append(td(row.cells[0]), th(row.label, "row"), td(row.cells[1]));
    return table;
  }, md: b => visualTable([b.columns[0], "", b.columns[1]], b.rows.map(row => [row.cells[0], row.label, row.cells[1]].map(cell => (typeof cell === "string" ? cell : VISUAL_STATES[cell.state]?.[3] ?? cell.text)))) },
  proscons: { has: b => b.items.some(i => i.state === "pass" || i.state === "fail"), draw: b => visualHold("div", "vis-proscons", ...[["pass", "Pros", "thumbs-up", "Pro: "], ["fail", "Cons", "thumbs-down", "Con: "]].map(([state, title, icon, word]) => {
    const points = b.items.filter(i => i.state === state);
    return points.length && visualHold("div", "vis-side vis-side-" + state, visualHold("p", "vis-side-title", visualIconEl(icon), title),
      visualHold("ul", "vis-pcs", ...points.map(item => { const mark = footEl("span", "vis-pc-mark"); mark.setAttribute("aria-hidden", "true"); return visualHold("li", "vis-pc", mark, visualSr(word), visualWords(item, "vis-pc-title")); })));
  })), md: b => [["pass", "Pros"], ["fail", "Cons"]].map(([state, title]) => { const points = b.items.filter(i => i.state === state); return points.length ? `**${title}**` + points.map(i => "\n- " + visualLine(i)).join("") : ""; }).filter(Boolean).join("\n\n") },

  // ---- text and knowledge ----
  // A quote is said by its by, or by its title when it has no by; with both, the title is where or in what role.
  // one quote from the block's own text, or one from each item that holds a text
  quote: { has: b => visualQuotes(b).length, draw: b => visualHold("div", "vis-quotes", ...visualQuotes(b).map(q => visualHold("figure", "vis-quote", footEl("blockquote", "vis-quote-text", q.text),
    q.by && visualHold("figcaption", "vis-quote-by", footEl("span", "vis-quote-name", q.by), q.role && footEl("span", "vis-text", q.role))))),
  md: b => visualQuotes(b).map(q => `> ${q.text}` + (q.by ? `\n\n— ${[q.by, q.role].filter(Boolean).join(", ")}` : "")).join("\n\n") },
  terms: { has: b => b.items.some(i => i.label), draw: b => visualHold("dl", "vis-terms", ...b.items.filter(i => i.label).map(i => visualHold("div", "vis-term", footEl("dt", "", i.label), i.text && footEl("dd", "", i.text)))),
    md: b => b.items.filter(i => i.label).map(i => `**${i.label}**` + (i.text ? ": " + i.text : "")).join("\n\n") },
  // questions as native disclosures, the first one open
  qa: { has: b => b.items.some(i => i.label), draw: b => visualHold("div", "vis-qa", ...b.items.filter(i => i.label).map((item, n) => {
    const details = visualHold("details", "vis-q", footEl("summary", "", item.label), item.text && footEl("p", "", item.text));
    details.open = n === 0;
    return details;
  })), md: b => b.items.filter(i => i.label).map(i => [`**Q** ${i.label}`, i.text].filter(Boolean).join("\n\n")).join("\n\n") },
  facts: { has: b => b.items.some(i => i.label || i.value), draw: b => visualHold("dl", "vis-facts", ...b.items.map(i => visualHold("div", "vis-fact", footEl("dt", "", i.label), footEl("dd", "", i.value || i.text)))),
    md: b => visualTable(["", "Value"], b.items.map(i => [i.label, i.value || i.text])) },
  checklist: { has: b => b.items.length, draw: b => {
    const list = footEl("ul", "vis-checklist"), done = b.items.filter(i => i.state === "pass").length;
    for (const item of b.items) {
      const checked = item.state === "pass", box = visualHold("span", "vis-box-mark" + (checked ? " vis-checked" : ""), checked && visualIconEl("check"));
      box.setAttribute("aria-hidden", "true");
      list.append(visualHold("li", "vis-task" + (checked ? " vis-done" : ""), box, visualSr(checked ? "Done: " : "Not done: "), visualWords(item)));
    }
    return visualHold("div", "vis-checks", list, footEl("p", "vis-tally", `${done} of ${b.items.length} done`));
  }, md: b => b.items.map(i => `- [${i.state === "pass" ? "x" : " "}] ${visualLine(i)}`).join("\n") },
  tags: { has: b => b.items.some(i => i.label || i.value), draw: b => visualHold("ul", "vis-tags", ...b.items.filter(i => i.label || i.value).map(i => visualToned(footEl("li", "vis-pill", i.label || i.value), i.tone))),
    md: b => b.items.map(i => i.label || i.value).filter(Boolean).join(" · ") },
  // a person's badge holds the first letters of the first and last words of the name, colour by place in the list
  people: { has: b => b.items.some(i => i.label), draw: b => visualHold("ul", "vis-people", ...b.items.filter(i => i.label).map((item, n) => {
    const words = item.label.split(" ").map(word => word.match(/\p{L}/u)?.[0]).filter(Boolean), badge = footEl("span", "vis-avatar vis-s-" + (n % 8 + 1), (words[0] + (words.length > 1 ? words.at(-1) : "")).toLocaleUpperCase());
    badge.setAttribute("aria-hidden", "true");
    return visualToned(visualHold("li", "vis-person", words.length && badge, visualHold("div", "vis-words", footEl("p", "vis-row-title", item.label), item.value && footEl("p", "vis-role", item.value),
      item.text && footEl("p", "vis-text", item.text))), item.tone);
  })), md: b => b.items.filter(i => i.label).map(i => "- " + visualJoin([`**${i.label}**`, i.value].filter(Boolean).join(", "), i.text)).join("\n") },
  // Each new speaker takes the other side of a wide card and is named over the turn; the same speaker keeps the side and the name is
  // not repeated. A narrow card keeps every turn on the left.
  dialogue: { has: b => b.items.some(i => i.text || i.label), draw: b => {
    let right = false;
    return visualHold("ol", "vis-dialogue", ...b.items.map((item, n) => {
      const next = n > 0 && item.label !== b.items[n - 1].label;
      if (next) right = !right;
      return visualToned(visualHold("li", "vis-turn" + (right ? " vis-turn-r" : ""), item.label && (n === 0 || next) && footEl("p", "vis-speaker", item.label), (item.text || item.value) && footEl("p", "vis-said", item.text || item.value)), item.tone);
    }));
  }, md: b => b.items.map(i => (i.label ? `**${i.label}:** ` : "") + (i.text || i.value)).join("\n\n") },
};
