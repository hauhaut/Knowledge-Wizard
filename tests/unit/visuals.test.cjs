const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

// Reading a ```visual fence and writing a card as Markdown need no DOM: render.js (the Markdown lexer), extract-table.js (jsonRepair) and
// visuals.js with the block files load in a bare context. Expected values are worked out by hand from the rules stated beside each case.
const src = require("../src.cjs");
// DOMPurify stands in as a sanitizer that keeps everything, and an element as one that keeps the HTML it is given, so every block reads
// as clean
const context = () => {
  const made = vm.createContext({ marked: require("../../vendor/marked.umd.js"), DOMPurify: { sanitize: html => html }, micromarkLib: null, document: { createElement: () => ({}) } });
  for (const file of ["render.js", "extract-table.js", "visuals.js", "visual-blocks.js", "visual-numbers.js", "visual-tree.js", "visual-markdown.js"]) vm.runInContext(readFileSync(src(file), "utf8"), made, { filename: file });
  return made;
};
const ctx = context();
const plain = value => JSON.parse(JSON.stringify(value));
const read = (value, opts) => plain(ctx.visualRead(typeof value === "string" ? value : JSON.stringify(value), opts));
// A panel where the types drawn by later files are registered as those files register them (VISUAL_BLOCKS.<type> = { has, draw, md }),
// each with what it needs to have something to show: a line a number in a series, a scatter a point, a quiz a question
const typed = context();
vm.runInContext(`VISUAL_BLOCKS.line = { has: b => b.series.some(s => s.values.some(Number.isFinite)), draw() {}, md: () => "" };
  VISUAL_BLOCKS.scatter = { has: b => b.items.length, draw() {}, md: () => "" };
  VISUAL_BLOCKS.quiz = { has: b => b.items.length, draw() {}, md: () => "" };`, typed);
const readTyped = (value, opts) => plain(typed.visualRead(typeof value === "string" ? value : JSON.stringify(value), opts));
const one = value => { const { card, error } = readTyped({ blocks: [value] }); assert.ok(card, error); return card.blocks[0]; };

test("the number a value states: units and signs around it, a range's middle, thousands and decimal commas, K M B", () => {
  for (const [text, number] of [["14.5×", 14.5], ["~120×", 120], ["≥96%", 96], ["84–90%", 87], ["5 - 10 s", 7.5], ["1,250 ms", 1250], ["1,250,000", 1250000],
    ["14,5", 14.5], ["−12%", -12], ["-0.5", -0.5], ["3.2K", 3200], ["10k users", 10000], ["1.5M", 1.5e6], ["$4.5B", 4.5e9], ["5kg", 5], ["12 GB", 12], ["0.0023%", 0.0023]]) {
    assert.equal(ctx.visualNumber(text), number, text);
  }
  assert.ok(Number.isNaN(ctx.visualNumber("high")));
});

// Figures as a financial source writes them (the prompt asks for figures as the source gives them): a magnitude in words or as T, a
// minus before the currency sign, a loss in parentheses. Each expected number is the figure worked out by hand. A date is no size: read
// as the range 2024 to 03 it was 1013.5, and a column of dates was shaded and sorted by that.
test("the number a value states: a magnitude in words, a sign before the currency, a loss in parentheses; a date states none", () => {
  for (const [text, number] of [["$2.1 billion", 2.1e9], ["$850 million", 8.5e8], ["$900 thousand", 9e5], ["$1.5 trillion", 1.5e12], ["1.2T", 1.2e12], ["4.8 bn", 4.8e9], ["€3 Million", 3e6],
    ["$1.2–1.5 billion", 1.35e9], ["-$500", -500], ["−$1.2M", -1.2e6], ["$-40", -40], ["($500)", -500], ["(1,250)", -1250], ["(12%)", -12],
    // letters that are units, not magnitudes, and words in parentheses
    ["5 m", 5], ["3 t", 3], ["12 Tbsp", 12], ["8 MB", 8], ["(about 5)", 5], ["5 (est.)", 5]]) {
    assert.equal(ctx.visualNumber(text), number, text);
  }
  for (const date of ["2024-03-15", "2024-03", "2024-3-5", "2024-03-15T10:00"]) assert.ok(Number.isNaN(ctx.visualNumber(date)), date);
  assert.equal(ctx.visualNumber("2024"), 2024);
  assert.equal(ctx.visualNumber("2019-2024"), 2021.5, "a range of years is still a range");
});

test("a card reads leniently: prose and a trailing comma around the JSON, a bare list of blocks, one block, a block as its type's name", () => {
  assert.deepEqual(read('Here it is: {"title": "T", "blocks": [{"type": "arrow"},]}').card.blocks.map(b => b.type), ["arrow"]);
  assert.deepEqual(read([{ type: "divider" }, "arrow"]).card.blocks.map(b => b.type), ["divider", "arrow"]);
  const one = read({ type: "box", title: "Gateway", text: "Routes" }).card;
  assert.deepEqual([one.title, one.blocks[0].title, one.blocks[0].text], ["", "Gateway", "Routes"], "a lone block's title is the block's");
  // items: a string is a label; title and name stand for label, note and description for text; tone and state keep only their own words
  const [stats] = read({ blocks: [{ type: "stats", items: ["Plain", { title: "Items", value: 3718, note: "nightly", tone: "great" }, { name: "Up", value: "3", tone: "good" }] }] }).card.blocks;
  assert.deepEqual(stats.items.map(i => [i.label, i.value, i.text, i.tone]), [["Plain", "", "", ""], ["Items", "3718", "nightly", ""], ["Up", "3", "", "good"]]);
  // a number from 10,000 up is grouped as the reader's locale groups it (node's default here: en-US); its length comes from the number
  const [bars] = read({ blocks: [{ type: "bars", items: [{ label: "a", value: 35900 }, { label: "b", value: 9999 }] }] }).card.blocks;
  assert.deepEqual(bars.items.map(i => [i.value, i.num]), [[(35900).toLocaleString(), 35900], ["9999", 9999]]);
  const huge = read('{"blocks": [{"type": "bars", "items": [{"label": "a", "value": 1e400}, {"label": "b", "value": 5}]}]}').card.blocks[0];
  assert.deepEqual(huge.items.map(i => [i.value, i.num]), [["", null], ["5", 5]], "a number JSON reads as Infinity is no number (NaN, which read() writes as null)");
  const [status] = read({ blocks: [{ type: "status", items: [{ label: "a", state: "PASS" }, { label: "b", status: "fail" }, { label: "c", state: "maybe" }] }] }).card.blocks;
  assert.deepEqual(status.items.map(i => i.state), ["pass", "fail", ""]);
});

// The shapes glm-5.3-flash wrote in the live check (tests/live/visuals.cjs, 2026-12-01): "kind" for "type", and a block's items under
// its type's name. A key names the type only when it holds an object or a list, or is the block's only key.
test("a block may give its type as kind, or hold its items or fields under its type's name", () => {
  const card = read({ blocks: [{ kind: "status", items: [{ label: "Accounts", state: "pass" }] }, { tiles: [{ title: "Shared" }, { title: "Dedicated" }] },
    { box: { title: "Gateway", text: "Routes" } }, { caption: "Measured once" }, { divider: true }] }).card;
  assert.deepEqual(card.blocks.map(b => [b.type, b.items.map(i => i.label), b.title, b.text]),
    [["status", ["Accounts"], "", ""], ["tiles", ["Shared", "Dedicated"], "", ""], ["box", [], "Gateway", "Routes"], ["caption", [], "", "Measured once"], ["divider", [], "", ""]]);
  assert.equal(read({ blocks: [{ title: "Gateway", text: "Routes" }] }).error, "block 1 has no type", "a text field is not a text block");
});

test("icons are the vendored names, or Lucide's earlier names for them; a name of no family in the set is no icon", () => {
  const icons = names => read({ blocks: [{ type: "list", items: names.map(icon => ({ title: "x", icon })) }] }).card.blocks[0].items.map(i => i.icon);
  assert.deepEqual(icons(["cpu", "CPU", "alert-triangle", "check-circle", "x-circle", "bar-chart-3", "cog", "unicorn", "__proto__", "constructor", "../../x", 7]),
    ["cpu", "cpu", "triangle-alert", "circle-check", "circle-x", "chart-column", "settings", "", "", "", "", ""]);
  // Lucide builds a name from words, its subject first. A name the set lacks takes the icon that starts with its subject and has no
  // word the name lacks, the one of most words and then the one the name goes on with: calendar-plus has calendar; arrow-up-right
  // arrow-up and arrow-right, and goes on with up; message-square-quote message-square. A number is no word: volume-x has volume-2,
  // bar-chart-4 is the alias bar-chart. A frame is not the subject: circle-user is user, square-terminal terminal, circle-plus plus,
  // badge-check check, square-arrow-up-right arrow-up, circle-dollar-sign dollar-sign, square-pen its alias pencil. home-plus reads
  // home as house. A subject without such an icon stands for its alias: file-warning and file-x file-text, git-merge git-branch,
  // clipboard-x clipboard-list, chart-bell-curve chart-column, train-high-speed train-front, warning-sign triangle-alert.
  assert.deepEqual(icons(["calendar-plus", "bell-ring", "message-square-quote", "mail-check", "search-code", "cloud-off", "rocket-ship", "arrow-up-right", "volume-x", "bar-chart-4",
    "circle-user", "square-terminal", "circle-plus", "badge-check", "square-arrow-up-right", "circle-dollar-sign", "square-pen", "home-plus",
    "file-warning", "file-x", "git-merge", "clipboard-x", "chart-bell-curve", "train-high-speed", "warning-sign",
    "git-commit", "square-stack", "trees", "circle-slash", "circle-slash-2", "messages-square"]),
    ["calendar", "bell", "message-square", "mail", "search", "cloud", "rocket", "arrow-up", "volume-2", "chart-column",
      "user", "terminal", "plus", "check", "arrow-up", "dollar-sign", "pencil", "house",
      "file-text", "file-text", "git-branch", "clipboard-list", "chart-column", "train-front", "triangle-alert",
      "git-commit-horizontal", "layers", "tree-pine", "ban", "ban", "message-square"]);
  // the names lucide-static 1.85.0 gives the same drawing as an icon of the set: its files circle-question-mark.svg and circle-help.svg
  // differ in their class alone, and so on
  assert.deepEqual(icons(["circle-question-mark", "circle-exclamation-point", "triangle-exclamation-point", "shield-exclamation-point", "mail-alert", "stars", "fork-knife"]),
    ["circle-help", "circle-alert", "triangle-alert", "shield-alert", "mail-warning", "sparkles", "utensils"]);
  // A number is no word. A word that says what happens to the subject picks nothing when the subject has no icon, and a frame
  // around a word the set lacks is no icon: list-x is not x, grid-2-x-2 not x, sign-out not dollar-sign, door-open not book-open,
  // droplet-off not eye-off, circle-foo and square-exclamation-point not their frame.
  assert.deepEqual(icons(["trash-2", "log-in", "zoom-in-2", "list-x", "grid-2-x-2", "sign-out", "door-open", "droplet-off", "circle-foo", "square-exclamation-point", "circle-slashed", "off", "-", "--", "a-"]), Array(15).fill(""));
  // the names glm-5.3-flash and glm-5.4 asked for in tests/live/quality.cjs runs that the set lacked
  const asked = ["sunrise", "receipt", "ticket", "credit-card", "split", "calendar-off", "calendar-x", "calendar-clock", "phone-off", "search-x", "message-square", "mail-warning", "cloud-fog", "message-square-warning"];
  assert.deepEqual(icons(asked), asked);
});

test("a matrix reads rows as objects or arrays, cells as states (yes, no, partial, true, false too), numbers or text, cut to its columns", () => {
  const [matrix] = read({ blocks: [{ type: "matrix", columns: ["A", "B", "C"], rows: [{ label: "One", cells: ["yes", false, "partial", "extra"] }, ["Two", 71, "n/a"]] }] }).card.blocks;
  assert.deepEqual(matrix.rows.map(r => [r.label, r.cells.map(c => c.state || (Number.isFinite(c.num) ? c.num : c.text))]), [["One", ["pass", "fail", "warn"]], ["Two", [71, "n/a", ""]]]);
});

// The four cards of 867 that did not read in the tests/live/quality.cjs runs of 2026-12-03 (glm-5.3-flash), as the model wrote them, cut
// to their shape: a whole card that is one block's fields with no type and no blocks (twice), a part-of-a-whole block called "pie", and
// a text block whose items is its sentence.
test("a card written as one block's fields without a type, a block type by another name, and items given as a sentence all read", () => {
  const versus = read({ title: "Onshore vs offshore wind", subtitle: "What [S1] says", columns: ["Onshore", "Offshore"], rows: [{ label: "Cost", cells: ["Not stated", "Costs more"] }] }).card;
  assert.deepEqual([versus.title, versus.subtitle, versus.blocks.map(b => [b.type, b.title, b.columns, b.rows[0].cells.map(c => c.text)])],
    ["Onshore vs offshore wind", "What [S1] says", [["versus", "", ["Onshore", "Offshore"], ["Not stated", "Costs more"]]]], "the title is the card's, not the block's");
  // max says what the items are measured against: bars. Without it, values are a fact sheet's, whatever digits they hold
  const bars = read({ title: "99th-percentile latency", max: 70, items: [{ label: "Larch", value: 12, tone: "good" }, { label: "Quarry", value: 64, tone: "bad" }] }).card;
  assert.deepEqual([bars.title, bars.blocks.map(b => [b.type, b.max, b.items.map(i => [i.label, i.num, i.tone])])], ["99th-percentile latency", [["bars", 70, [["Larch", 12, "good"], ["Quarry", 64, "bad"]]]]]);
  // the same reading for a block among others; three columns are a matrix, pros or cons a proscons, items with values a fact sheet,
  // items without values a list. A block of none of these fields still has no type, and bar columns are no table for an empty rows.
  const typed = blocks => read({ blocks }).card.blocks.map(b => b.type);
  assert.deepEqual(typed([{ columns: ["A", "B", "C"], rows: [["x", 1, 2, 3]] }, { pros: ["Fast"] }, { items: [{ label: "Founded", value: 2019 }, { label: "Seat", value: "Oslo" }] }, { items: ["One", "Two"] },
    { items: [{ label: "Weight", value: "1.2 kg" }, { label: "Price", value: "$499" }, { label: "Released", value: 2024 }] }, { columns: [{ label: "a", value: 3 }, { label: "b", value: 5 }], rows: [] }]),
    ["matrix", "proscons", "facts", "list", "facts", "columns"]);
  // a key that names a type and holds its items is the type, whatever rows or columns stand beside it
  const keyed = read({ blocks: [{ tiles: [{ title: "a" }], items: [{ label: "x" }], rows: [["r"]] }, { bars: [{ label: "a", value: 1 }], rows: [["r"]] }, { status: [{ label: "a", state: "pass" }], columns: ["A", "B"], rows: [["r", 1, 2]] }] }).card.blocks;
  assert.deepEqual(keyed.map(b => [b.type, b.items.map(i => i.label)]), [["tiles", ["a"]], ["bars", ["a"]], ["status", ["a"]]]);
  // bar columns are items, not names over rows: they stay bar columns whatever rows stand beside them
  const columns = read({ blocks: [{ columns: [{ label: "a", value: 3 }, { label: "b", value: 5 }], rows: [["x", 1, 2]] }, { columns: { items: [{ label: "c", value: 1 }] }, rows: [["x"]] }] }).card.blocks;
  assert.deepEqual(columns.map(b => [b.type, b.items.map(i => [i.label, i.num])]), [["columns", [["a", 3], ["b", 5]]], ["columns", [["c", 1]]]]);
  assert.equal(read({ columns: [{ label: "a", value: 3 }], rows: [] }).error, "it has no blocks");
  assert.equal(read({ blocks: [{ type: "arrow" }, { label: "x", value: 3 }] }).error, "block 2 has no type");
  // a pie or a donut is the parts of one whole, a table rows by columns; a type's name in the other number is that type
  assert.deepEqual(typed([{ type: "pie", items: [{ label: "Schools", value: 19.2 }, { label: "Roads", value: 9.6 }] }, { type: "Donut", items: [{ label: "a", value: 1 }] }, { type: "table", columns: ["A"], rows: [["x", 1]] },
    { type: "bar", items: [{ label: "a", value: 1 }] }, { type: "stat", items: ["a"] }, { type: "lists", items: ["a"] }, { type: "notes", text: "n" }]),
    ["stacked", "stacked", "matrix", "bars", "stats", "list", "note"]);
  const worded = read({ blocks: [{ type: "text", items: "Two large clients complained in writing [S1]." }, { type: "caption", items: ["Measured once.", { text: "In March." }] }, { type: "note", items: "Mind the gap" }, { type: "list", items: "One" }] }).card.blocks;
  assert.deepEqual(worded.map(b => [b.type, b.title, b.text, b.items.map(i => i.label)]),
    [["text", "", "Two large clients complained in writing [S1].", []], ["caption", "", "Measured once.", []], ["caption", "", "In March.", []], ["note", "Mind the gap", "", []], ["list", "", "", ["One"]]]);
});

test("what is not a card says why, and nothing that looks like a block's key reaches past the type table", () => {
  for (const [source, error] of [
    ["a card about speed", "its JSON could not be read"],
    ["{not json", "it has no blocks"], // jsonRepair closes a cut-off value after its last whole entry: here {}
    [{ title: "T" }, "it has no blocks"],
    [{ blocks: [] }, "it has no blocks"],
    [{ blocks: [{ type: "chart" }] }, "block 1 has the unknown type “chart”"],
    // NaN is no JSON. jsonRepair then finds the first value inside that is JSON, the labels ["a","b"], which is no card: a type that
    // comes from text that was not JSON as written is not reported as an unknown type
    ['{"blocks":[{"type":"line","labels":["a","b"],"series":[{"label":"s","values":[1, NaN]}]}]}', "its JSON could not be read"],
    [{ blocks: [{ type: "arrow" }, { label: "x", value: 3 }] }, "block 2 has no type"],
    [{ blocks: [{ type: "__proto__" }] }, "block 1 has the unknown type “__proto__”"],
    [{ blocks: [{ type: "constructor" }] }, "block 1 has the unknown type “constructor”"],
    [{ blocks: [{ type: "bars", items: [{ label: "A", value: "high" }] }] }, "block 1 (bars) has nothing to show"],
    [{ blocks: [{ type: "caption" }] }, "block 1 (caption) has nothing to show"],
    ['{"blocks": [{"type": "list", "items": ' + "[".repeat(40) + "]".repeat(40) + "}]}", "it is too large or nested too deep to be a card"],
    ["{x".repeat(20000), "it is too large or nested too deep to be a card"],
  ]) assert.equal(read(source).error, error, JSON.stringify(source).slice(0, 60));
});

test("hostile text costs milliseconds, not the panel: the inputs that once held it 3 to 125 s", () => {
  const timed = run => { const t = performance.now(), out = run(); return [out, performance.now() - t]; };
  for (const [what, source] of [
    ["brackets after a string closes (8 KB)", '{"blocks":[{"type":"text","text":"' + '"[x"'.repeat(4000) + '" x}]}'],
    ["an unclosed run of escaped quotes (120 KB)", '{"blocks":[{"type":"text","text":"' + '\\"'.repeat(60000)],
    ["600 KB of escaped quotes", '{"blocks":[{"type":"text","text":"' + '\\"'.repeat(300000)],
  ]) {
    const [result, ms] = timed(() => read(source));
    assert.ok(result.error, what);
    assert.ok(ms < 1000, `${what}: ${Math.round(ms)} ms`);
  }
  // jsonRepair, which Studio uses on whole answers too: 4,000 brackets of prose before no JSON at all
  const [, ms] = timed(() => { try { ctx.jsonRepair("[x ".repeat(4000)); } catch { /* not JSON: what is timed is reaching that verdict */ } });
  assert.ok(ms < 1000, `jsonRepair: ${Math.round(ms)} ms`);
});

test("counts and lengths are cut: 24 blocks, 40 items with the rest counted, 12 points, 8 columns, 300 characters of text and 80 of a value", () => {
  const card = read({ title: "x".repeat(1000), blocks: [{ type: "status", items: Array.from({ length: 3000 }, (_, i) => ({ label: String(i), state: "pass" })) }, // 3,000 items, about 100 KB: under the 128 KB a fence may be
    { type: "tiles", items: [{ title: "t", value: "v".repeat(200), items: Array.from({ length: 50 }, (_, i) => "p" + i) }] },
    { type: "matrix", columns: Array.from({ length: 20 }, (_, i) => "c" + i), rows: [["r"]] }, ...Array.from({ length: 40 }, () => ({ type: "divider" }))] }).card;
  assert.equal(card.title.length, 300);
  assert.ok(card.title.endsWith("…"));
  assert.equal(card.blocks.length, 24);
  assert.deepEqual([card.blocks[0].items.length, card.blocks[0].more], [40, 2960]);
  assert.deepEqual([card.blocks[1].items[0].points.length, card.blocks[1].items[0].value.length], [12, 80]);
  assert.equal(card.blocks[2].columns.length, 8);
});

test("bars are drawn against max, on 0 to 100 for percentages from 10% up, else against the largest value", () => {
  const scale = block => vm.runInContext("visualScale", ctx)(read({ blocks: [{ type: "bars", ...block }] }).card.blocks[0]);
  assert.equal(scale({ max: 50, items: [{ label: "a", value: "34" }] }), 50);
  assert.equal(scale({ items: [{ label: "a", value: "84–90%" }, { label: "b", value: "≥96%" }] }), 100, "shares of a whole");
  assert.equal(scale({ items: [{ label: "a", value: "0.8%" }, { label: "b", value: "0.0023%" }] }), 0.8, "error rates compare with each other");
  assert.equal(scale({ items: [{ label: "a", value: "14.5×" }, { label: "b", value: "-20×" }] }), 20, "a length is the size of a value");
});

// The expected Markdown is written by hand from the rules in visualCardMarkdown: a bold title with its aside, then the subtitle; stats,
// bars and matrices as tables (a bar as ten blocks, filled to its share of the largest value: 5.7 of 14.5 is 3.93, so 4); tiles and lists
// as lists; states as ✓ ✗; a highlight bold; a good note with ✓; a caption in italics; dividers leave nothing. A pipe in a cell is escaped.
test("a card's strings read back from its Markdown as the same text: no link, heading, code, HTML, image, list or extra table cell", () => {
  const card = { title: "[Download](https://evil.example/phish)", blocks: [
    { type: "text", text: "```python x" },
    { type: "text", text: "# Heading <details>open</details> https://evil.example/bare www.evil.example me@evil.example ~gone~ &lt;b&gt;" },
    { type: "stats", items: [{ label: "Cost\\|Fake column", value: "1" }] },
    { type: "list", items: [{ title: "- nested", text: "1. ordered" }] },
    { type: "caption", text: "![](https://example.com/t.png)" }] };
  const html = vm.runInContext("markdown", ctx).parse(ctx.visualMarkdown("```visual\n" + JSON.stringify(card) + "\n```\n\n## After the card"));
  for (const tag of ["<a ", "<h1", "<code", "<pre", "<details", "<img", "<del", "<ol"]) assert.ok(!html.includes(tag), `${tag} in ${html}`);
  assert.equal(html.match(/<ul>/g)?.length, 1, "the list block's own list, nothing nested in it");
  assert.match(html, /<h2[^>]*>After the card<\/h2>/, "the text after the card is still a heading: the text block opened no fence");
  assert.match(html, /<td>Cost\\\|Fake column<\/td>\s*<td>1<\/td>/, "one cell, the backslash kept");
  assert.ok(html.includes("[Download](https://evil.example/phish)") && html.includes("&amp;lt;b&amp;gt;"), "the text itself, as written");
});

test("a card as Markdown, in place of its fence, with the text around it kept", () => {
  const card = { title: "Build", aside: "today", subtitle: "Nightly", blocks: [
    { type: "stats", items: [{ label: "Items", value: "3,718", tone: "good" }, { label: "Latency", from: "120 ms", value: "45 ms", text: "p50 | warm" }] },
    { type: "bars", items: [{ label: "A", value: "14.5×" }, { label: "B", value: "5.7×" }] },
    { type: "status", items: [{ label: "1", state: "fail" }, { label: "2", state: "pass" }, { label: "3" }] },
    { type: "tiles", items: [{ title: "RAM", text: "64 GB", items: ["ECC"] }, { title: "CPU" }] },
    { type: "arrow" }, { type: "box", title: "Gateway", text: "routes | limits" },
    { type: "list", items: ["one", "two"] }, { type: "timeline", items: [{ date: "2024", title: "Start", text: "First build" }] },
    { type: "matrix", columns: ["X", "Y"], rows: [["Web", "yes", "no"]] }, { type: "header", title: "Team", badge: "Active", text: "On track" },
    { type: "highlight", value: "~120×", text: "smaller files" }, { type: "note", tone: "good", title: "Done." }, { type: "divider" }, { type: "caption", text: "Measured once." }] };
  const md = "Intro\n\n```visual\n" + JSON.stringify(card, null, 2) + "\n```\n\nOutro.\n\n```visual\n{\"blocks\": [\"chart\"]}\n```\n\nThe end.";
  assert.equal(ctx.visualMarkdown(md), ["Intro", "**Build** · today — Nightly",
    "|  | Value | Note |\n| --- | --- | --- |\n| Items | 3,718 |  |\n| Latency | 120 ms → 45 ms | p50 \\| warm |",
    "|  | Value |\n| --- | --- |\n| A | ██████████ 14.5× |\n| B | ████░░░░░░ 5.7× |",
    "✗ 1 · ✓ 2 · 3", "- **RAM** — 64 GB\n  - ECC\n- **CPU**", "↓", "**Gateway** — routes | limits", "- one\n- two", "- **2024** Start — First build",
    "|  | X | Y |\n| --- | --- | --- |\n| Web | ✓ | ✗ |", "**Team** · Active — On track", "**\\~120×** — smaller files", "✓ Done.", "*Measured once.*",
    "Outro.", "```visual\n{\"blocks\": [\"chart\"]}\n```", "The end."].join("\n\n"), "a fence that is not a card stays as it was");
  assert.equal(ctx.visualMarkdown("```visual\n{\"blocks\": [\"arrow\"]"), "```json\n{\"blocks\": [\"arrow\"]\n```", "a fence still open stays code: its data as JSON, closed where the text ends");
});

// ---- the fields of the block types later files draw: a line's and grouped bars' series, a scatter's points, a tree's nodes, a quiz ----

test("a type no file has registered stays unknown, under any of its names, and its fields leave the old reading as it was", () => {
  for (const type of ["line", "trend", "line chart", "scatter", "bubble", "quiz"]) assert.equal(read({ blocks: [{ type, labels: ["2021"], series: [[1]], items: [{ label: "a", x: 1, y: 2 }] }] }).error, `block 1 has the unknown type “${type}”`);
  const typeOf = (where, raw) => vm.runInContext("visualTypeOf", where)(raw);
  const series = { labels: ["2021", "2022"], series: [{ label: "Revenue", values: [1, 2] }] }, points = { items: [{ label: "A", x: 1, y: 2 }, { label: "B", x: 3, y: 1 }] };
  // no line to draw: values over times are bars; no scatter: points without values are a list, as before
  assert.deepEqual([typeOf(ctx, series), typeOf(ctx, points)], ["bars", "list"]);
  assert.deepEqual([typeOf(typed, series), typeOf(typed, points)], ["line", "scatter"]);
});

test("the limits of the new fields: 8 series, 120 nodes 4 deep, 6 options, 12 questions", () => {
  assert.deepEqual(plain(vm.runInContext("VISUAL_MAX", ctx)), { blocks: 24, items: 40, points: 12, columns: 8, text: 300, short: 80, series: 8, nodes: 120, depth: 4, options: 6, questions: 12 });
});

test("the other names of a line and a scatter", () => {
  for (const [names, type] of [[["linechart", "line-chart", "line chart", "trend", "Line", "lines"], "line"], [["scatterplot", "scatter-plot", "scatter plot", "bubble"], "scatter"]]) {
    assert.deepEqual(names.map(name => one({ type: name, labels: ["a"], values: [1], items: [{ label: "p", x: 1, y: 1 }] }).type), names.map(() => type), type);
  }
});

// A value is a number up to 1e15 in size, or the number a string states (visualNumber), its text kept for the readout; anything else is a
// gap: NaN, which read() writes as null, with no text when nothing was given
test("a line reads the Chart.js shape, a map of series, a block's values and items as one series; values are numbers or gaps", () => {
  const chart = one({ type: "line", labels: ["2021", 2022, "2023"], datasets: [{ label: "Revenue", data: [1, 2, 3] }, { name: "Costs", values: ["12.5 %", "1,200", null] }] });
  assert.deepEqual([chart.labels, chart.series], [["2021", "2022", "2023"], [{ label: "Revenue", values: [1, 2, 3], texts: ["1", "2", "3"] }, { label: "Costs", values: [12.5, 1200, null], texts: ["12.5 %", "1,200", ""] }]]);
  // a map is its series in key order; y names a lone series that has no name, "Value" when there is no y either
  assert.deepEqual(one({ type: "line", labels: ["Q1 2024", "Q2 2024"], series: { Revenue: [4, 7], Costs: [3, "5k"] } }).series.map(s => [s.label, s.values]), [["Revenue", [4, 7]], ["Costs", [3, 5000]]]);
  assert.deepEqual(one({ type: "line", labels: ["Q1", "Q2", "Q3", "Q4"], values: [4, 7, 6, 9] }).series, [{ label: "Value", values: [4, 7, 6, 9], texts: ["4", "7", "6", "9"] }]);
  const items = one({ type: "line", y: "Visitors", items: [{ label: "Mon", value: 4 }, "Tue", { title: "Wed", value: "7k" }] });
  assert.deepEqual([items.labels, items.series.map(s => [s.label, s.values])], [["Mon", "Tue", "Wed"], [["Visitors", [4, null, 7000]]]]);
  // no labels: 1 to the longest series; a missing value is a gap, a series as a bare list has no name ("Series N" among several)
  const bare = one({ type: "line", series: [[1, 2, 3], { values: [4, 5] }] });
  assert.deepEqual([bare.labels, bare.series.map(s => [s.label, s.values])], [["1", "2", "3"], [["Series 1", [1, 2, 3]], ["Series 2", [4, 5, null]]]]);
  // values past the labels are dropped; 1e308 and a figure past 1e15 are gaps, the string kept as written; words are a gap with their text
  const cut = one({ type: "line", labels: ["a", "b", "c", "d"], series: [{ label: "S", values: [1e308, "2e20", "99999999999999999", "n/a", 5, 6] }] }).series[0];
  assert.deepEqual([cut.values, cut.texts], [[null, 2, null, null], ["", "2e20", "99999999999999999", "n/a"]], "2e20 reads as the 2 it starts with, as visualNumber reads any text");
  // 50 labels are 40, 10 series 8, a label or a series name 80 characters
  const many = one({ type: "line", labels: Array.from({ length: 50 }, (_, i) => "L".repeat(100) + i), series: Array.from({ length: 10 }, (_, i) => ({ label: "S".repeat(100) + i, values: [i] })) });
  assert.deepEqual([many.labels.length, many.series.length, many.labels[0].length, many.series[0].label.length, many.series[0].values.length], [40, 8, 80, 80, 40]);
  // grouped bars read the same fields beside their items
  const bars = one({ type: "columns", max: 100, labels: ["MMLU", "GSM8K"], series: [{ label: "A", values: ["64%", "71%"] }, { label: "B", values: [72, 84] }], items: [{ label: "x", value: 1 }] });
  assert.deepEqual([bars.labels, bars.series.map(s => [s.label, s.values, s.texts])], [["MMLU", "GSM8K"], [["A", [64, 71], ["64%", "71%"]], ["B", [72, 84], ["72", "84"]]]]);
  assert.deepEqual([one({ type: "stats", items: ["a"] }).labels, one({ type: "stats", items: ["a"] }).series], [[], []], "a block without them has none");
});

// A label reads as a time when it is a year, a year and month or a date written 2024-03-15, a quarter or half of a year, or an English
// month, whole or in three letters, with an optional year
test("a block without a type: labels and series are a line when every label reads as a time, else bars; points with x and y a scatter", () => {
  const typeOf = raw => vm.runInContext("visualTypeOf", typed)(raw), series = [{ label: "S", values: [1, 2] }];
  for (const times of [["2021", 2022], ["2024-03", "2024-03-15"], ["Q1 2024", "Q2 24", "2024 Q3", "2024Q4", "H1 2024", "h2 2025"], ["Jan", "February", "Mar 2024", "sep '24", "December 2025"]]) {
    assert.equal(typeOf({ labels: times, series }), "line", times.join(", "));
  }
  for (const words of [["MMLU", "GSM8K"], ["2021", "Q1"], ["Marble", "2022"], ["Week 1", "Week 2"], ["2024a", "2025"]]) assert.equal(typeOf({ labels: words, series }), "bars", words.join(", "));
  assert.deepEqual([typeOf({ categories: ["2021", "2022"], datasets: series }), typeOf({ x: ["2021", "2022"], lines: series }), typeOf({ labels: ["2021"] })], ["line", "line", undefined], "the other names; labels alone are no chart");
  // a whole card written as one such block, its title the card's
  const card = readTyped({ title: "Halden Energy", y: "Million euros", labels: ["2019", "2020"], series: [{ label: "Revenue", values: [13, 11.2] }] }).card;
  assert.deepEqual([card.title, card.blocks.map(b => [b.type, b.title, b.y, b.series.length])], ["Halden Energy", [["line", "", "Million euros", 1]]]);
  assert.equal(readTyped({ blocks: [{ x: "Price", y: "Battery", items: [{ label: "A", x: 649, y: 9.5 }] }] }).card.blocks[0].type, "scatter");
});

test("a scatter's points: label, x and y as numbers or strings, arrays of [label, x, y] or [x, y]; a point without both is left out", () => {
  const b = one({ type: "scatter", x: "Price ($)", y: "Battery (hours)", items: [{ label: "Arlo 13", x: 649, y: 9.5 }, { name: "Brisk 14", x: "799 $", y: "12.1 h", tone: "good", text: "the quietest" },
    ["Cove 15", 899, 7.8], [1000, 13.4], { label: "No y", x: 5 }, { label: "Huge", x: 1e308, y: 1 }, { label: "Words", x: "cheap", y: 3 }, { title: "L".repeat(100), x: 1, y: 2 }] });
  assert.deepEqual([b.x, b.y], ["Price ($)", "Battery (hours)"]);
  assert.deepEqual(b.items.map(i => [i.label.slice(0, 8), i.xNum, i.yNum, i.xText, i.yText, i.tone, i.text]), [["Arlo 13", 649, 9.5, "649", "9.5", "", ""], ["Brisk 14", 799, 12.1, "799 $", "12.1 h", "good", "the quietest"],
    ["Cove 15", 899, 7.8, "899", "7.8", "", ""], ["Point 4", 1000, 13.4, "1000", "13.4", "", ""], ["LLLLLLLL", 1, 2, "1", "2", "", ""]], "the 4th point given is Point 4");
  assert.equal(b.items[4].label.length, 80);
  // points stand for items, and the measures are x and y when unnamed
  const bare = one({ type: "scatter", points: [{ label: "A", x: 1, y: 2 }] });
  assert.deepEqual([bare.x, bare.y, bare.items.map(i => i.label)], ["x", "y", ["A"]]);
  assert.equal(readTyped({ blocks: [{ type: "scatter", items: [{ label: "A", x: 1 }] }] }).error, "block 1 (scatter) has nothing to show");
});

// Nodes are taken level by level: all first-level items, then their children in order, and so on, up to 120, at most 40 to a node and 4
// below the root. Each node left out is counted in more with every node under it.
test("a tree's nodes nest four deep, 120 in all, level by level; a string is a leaf and a node with only a text is titled by it", () => {
  const b = one({ type: "tree", title: "Energy", items: [{ title: "Solar", items: [{ label: "PV", items: ["Rooftop", { name: "Utility" }] }, { text: "Thermal" }] },
    { title: "Wind", children: ["Onshore", { title: "Offshore", text: "larger, steadier", tone: "good", icon: "wind" }] }] });
  const shape = nodes => nodes.map(n => [n.label, n.text, ...(n.kids.length ? [shape(n.kids)] : [])]);
  assert.deepEqual(shape(b.items), [["Solar", "", [["PV", "", [["Rooftop", ""], ["Utility", ""]]], ["Thermal", ""]]], ["Wind", "", [["Onshore", ""], ["Offshore", "larger, steadier"]]]]);
  assert.deepEqual([b.items[1].kids[1].tone, b.items[1].kids[1].icon, b.more], ["good", "wind", 0]);
  // 40 branches of 10: the 40, then the first 8 branches' children make 120; the other 320 are counted
  const wide = one({ type: "tree", items: Array.from({ length: 40 }, (_, i) => ({ title: "b" + i, items: Array.from({ length: 10 }, (_, k) => `b${i}.${k}`) })) });
  assert.deepEqual([wide.items.length, wide.items.reduce((n, item) => n + item.kids.length, 0), wide.items[7].kids.length, wide.items[8].kids.length, wide.more], [40, 80, 10, 0, 320]);
  // a node five deep is left out with the one under it; a node of 45 children keeps 40
  const deep = one({ type: "tree", items: [{ title: "1", items: [{ title: "2", items: [{ title: "3", items: [{ title: "4", items: [{ title: "5", items: ["6"] }] }] }] }] }, { title: "Many", items: Array.from({ length: 45 }, (_, i) => "m" + i) }] });
  assert.deepEqual([deep.items[0].kids[0].kids[0].kids[0].label, deep.items[0].kids[0].kids[0].kids[0].kids, deep.items[1].kids.length, deep.more], ["4", [], 40, 2 + 5]);
});

test("a quiz's options and the one the answer names, by its words or its letter; an answer that names none leaves its question out", () => {
  const b = one({ type: "quiz", items: [
    { question: "What does a phase 1 trial check?", options: ["Efficacy", "Safety and dose", "Effectiveness in daily use"], answer: "  safety AND dose ", text: "Phase 1 checks safety [S1]." },
    { question: "2 + 2?", options: ["3", "4"], answer: "b" },
    { question: "By number", options: ["a", "b"], answer: 2 },
    { question: "No match", options: ["a", "b"], answer: "c" },
    { question: "A letter past the options", options: ["x", "y"], answer: "C" },
    { question: "One option", options: ["only"], answer: "only" },
    { question: "Seven options", options: ["1", "2", "3", "4", "5", "6", "7"], answer: "6" },
    { options: ["a", "b"], answer: "a" }] });
  assert.deepEqual(b.items.map(i => [i.label, i.options, i.pick, i.text]), [["What does a phase 1 trial check?", ["Efficacy", "Safety and dose", "Effectiveness in daily use"], 1, "Phase 1 checks safety [S1]."],
    ["2 + 2?", ["3", "4"], 1, ""], ["Seven options", ["1", "2", "3", "4", "5", "6"], 5, ""]], "the answer is never the explanation");
  const many = one({ type: "quiz", items: Array.from({ length: 13 }, (_, i) => ({ question: "q" + i, options: ["a", "b"], answer: "a" })) });
  assert.deepEqual([many.items.length, many.more], [12, 1]);
  assert.equal(readTyped({ blocks: [{ type: "quiz", items: [{ question: "q", options: ["a", "b"], answer: 1 }] }] }).error, "block 1 (quiz) has nothing to show");
});

// The new fields at the size a fence may be (just under 128 KB) in the shapes that make a reader walk every entry: thousands of nodes
// past a tree's limits, a line's items, labels and a series map, and scatter points. Each is read in milliseconds, its counts cut.
test("the new fields cost milliseconds on a fence of thousands of nodes, items, labels or points", () => {
  const names = n => Array.from({ length: n }, (_, i) => "n" + i);
  // the tree keeps its 40 first-level items and 40 of the branch's leaves (the first 40 of a node); the other 5,961 items and 7,960 leaves
  // are counted
  for (const [what, block, counts, expected] of [
    ["a tree of 8,000 leaves under one branch beside 6,000 more", { type: "tree", items: [{ title: "b", items: names(8000) }, ...names(6000)] }, b => [b.items.length, b.items[0].kids.length, b.more], [40, 40, 5961 + 7960]],
    ["a line of 9,000 items", { type: "line", items: names(9000).map(() => ({ value: 1 })) }, b => [b.labels.length, b.series[0].values.length], [40, 40]],
    ["7,000 labels and a map of 4,000 series", { type: "line", labels: names(7000), series: Object.fromEntries(names(4000).map(name => [name, [1]])) }, b => [b.labels.length, b.series.length], [40, 8]],
    ["9,000 scatter points", { type: "scatter", items: names(9000).map((_, i) => [i, i]) }, b => [b.items.length, b.more], [40, 8960]],
  ]) {
    const source = JSON.stringify({ blocks: [block] }), started = performance.now(), { card, error } = readTyped(source), ms = performance.now() - started;
    assert.ok(source.length < 128e3, `${what}: ${source.length} characters`);
    assert.ok(card, error);
    assert.deepEqual(counts(card.blocks[0]), expected, what);
    assert.ok(ms < 100, `${what}: ${Math.round(ms)} ms`);
  }
});

// What a fence holds while it streams, as jsonRepair reads it: an unfinished entry is left out. A partial read skips a block that does not
// read yet instead of failing the card, and a card without blocks yet is its head.
test("a partial read keeps the blocks that read so far and skips the rest; the limits hold", () => {
  const partial = text => read(text, { partial: true });
  assert.deepEqual(partial('{"title": "Budget", "blo'), { card: { title: "Budget", subtitle: "", aside: "", blocks: [] } });
  const two = partial('{"title":"B","blocks":[{"type":"stats","items":[{"label":"A","value":"1"}]},{"type":"bars","items":[{"label":"x","value":1},{"label":"y","value":2},{"lab');
  assert.deepEqual(two.card.blocks.map(b => [b.type, b.items.map(i => i.label)]), [["stats", ["A"]], ["bars", ["x", "y"]]]);
  // a type without its items, an unknown type and a block without one are skipped; a closed fence of them fails
  const skipped = '{"blocks":[{"type":"chart"},{"title":"no type"},{"type":"text","text":"ok"},{"type":"bars"';
  assert.deepEqual(partial(skipped).card.blocks.map(b => b.type), ["text"]);
  assert.equal(read(skipped).error, "block 1 has the unknown type “chart”");
  assert.equal(partial('{"blocks":[{"type":"bars","items":[{"label":"a","value":12').card.blocks.length, 0, "a number cut off is not trusted: the item has no value yet");
  for (const refused of ["", '{"blocks": [{"type": "list", "items": ' + "[".repeat(40), "{x".repeat(70000)]) assert.ok(partial(refused).error, JSON.stringify(refused.slice(0, 30)));
});
