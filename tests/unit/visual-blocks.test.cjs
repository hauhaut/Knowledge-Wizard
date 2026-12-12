const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

// The 29 blocks visual-blocks.js adds to the first 15: how a card of them reads, which of them have nothing to show, the numbers the
// renderer works out itself, and their Markdown. Expected values are worked out by hand from the rule stated beside each case.
const src = require("../src.cjs");
const ctx = vm.createContext({ marked: require("../../vendor/marked.umd.js"), DOMPurify: { sanitize: html => html }, micromarkLib: null });
for (const file of ["render.js", "extract-table.js", "visuals.js", "visual-blocks.js", "visual-numbers.js", "visual-tree.js", "visual-charts.js", "visual-markdown.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
const read = value => JSON.parse(JSON.stringify(ctx.visualRead(typeof value === "string" ? value : JSON.stringify(value))));
const one = given => { const { card, error } = read({ blocks: [given] }); assert.ok(card, error); return card.blocks[0]; };
const md = given => ctx.visualCardMarkdown(read({ blocks: [given] }).card);
const NEW = ["columns", "stacked", "rings", "range", "scale", "change", "ranking", "rating", "pictogram", "funnel", "steps", "flow", "cycle", "tree", "layers", "pyramid",
  "board", "quadrant", "venn", "versus", "proscons", "quote", "terms", "qa", "facts", "checklist", "tags", "people", "dialogue"];

// the blocks of figures (columns to funnel), the tree and the charts register from files of their own, after the others
test("46 block types: the first 15, the 29 new ones and the two charts", () => {
  assert.deepEqual(Object.keys(vm.runInContext("VISUAL_BLOCKS", ctx)), ["stats", "bars", "tiles", "box", "arrow", "list", "status", "header", "highlight", "note", "timeline", "matrix", "text",
    "caption", "divider", ...NEW.slice(10).filter(type => type !== "tree"), ...NEW.slice(0, 10), "tree", "line", "scatter"]);
});

test("every new block with nothing in it has nothing to show, and the fence stays code", () => {
  for (const type of NEW) assert.equal(read({ blocks: [{ type }] }).error, `block 1 (${type}) has nothing to show`, type);
  // blocks of numbers without a number, a range without both ends, a Venn of one set, a versus of one side, points without a side
  for (const [type, given] of [["columns", { items: [{ label: "a", value: "high" }] }], ["stacked", { items: [{ label: "a", value: 0 }] }], ["rings", { items: ["a"] }],
    ["range", { items: [{ label: "a", from: 3 }] }], ["scale", { left: "Cheap", right: "Dear", items: ["a"] }], ["change", { items: ["a"] }], ["rating", { items: [{ label: "a", value: "good" }] }],
    ["pictogram", { items: ["a"] }], ["funnel", { items: [{ label: "a", value: "many" }] }], ["venn", { items: [{ title: "A" }] }], ["versus", { columns: ["A"], rows: [["x", "1"]] }],
    ["proscons", { items: ["Fast", "Loud"] }], ["terms", { items: [{ text: "a definition of nothing" }] }], ["qa", { items: [{ answer: "an answer to nothing" }] }]]) {
    assert.equal(read({ blocks: [{ type, ...given }] }).error, `block 1 (${type}) has nothing to show`, type);
  }
});

test("the new fields: to, done, role; a question, term or speaker is a label, an answer or definition a text; left, right, x, y, by", () => {
  assert.deepEqual(one({ type: "range", items: [{ name: "Junior", from: 40, to: "55k", value: 48 }] }).items.map(i => [i.label, i.from, i.to, i.value, i.num]), [["Junior", "40", "55k", "48", 48]]);
  // done true or yes is pass, done false is skip; a state given is kept
  assert.deepEqual(one({ type: "checklist", items: [{ label: "a", done: true }, { label: "b", done: false }, { label: "c", done: "yes" }, { label: "d", state: "fail" }, { label: "e" }] }).items.map(i => i.state),
    ["pass", "skip", "pass", "fail", ""]);
  assert.deepEqual(one({ type: "qa", items: [{ question: "Is it free?", answer: "Yes." }] }).items.map(i => [i.label, i.text]), [["Is it free?", "Yes."]]);
  assert.deepEqual(one({ type: "terms", items: [{ term: "TTFB", definition: "Time to first byte" }] }).items.map(i => [i.label, i.text]), [["TTFB", "Time to first byte"]]);
  assert.deepEqual(one({ type: "people", items: [{ name: "Ada Lovelace", role: "Analyst", description: "Wrote the first program" }] }).items.map(i => [i.label, i.value, i.text]),
    [["Ada Lovelace", "Analyst", "Wrote the first program"]]);
  assert.deepEqual(one({ type: "dialogue", items: [{ speaker: "Ana", note: "Ship it?" }] }).items.map(i => [i.label, i.text]), [["Ana", "Ship it?"]]);
  const scale = one({ type: "scale", left: "Cheap", right: "Premium", items: [{ label: "Ours", value: 70 }] }), quadrant = one({ type: "quadrant", x: "Effort", y: "Impact", items: ["A"] });
  assert.deepEqual([scale.left, scale.right, quadrant.x, quadrant.y, one({ type: "quote", text: "Simple is hard.", by: "Ana" }).by], ["Cheap", "Premium", "Effort", "Impact", "Ana"]);
});

test("pros and cons are items with the state pass or fail, strings or items, and count toward the 40 a block shows", () => {
  const block = one({ type: "proscons", pros: ["Fast", { title: "Cheap", text: "Half the price" }], cons: ["Loud"] });
  assert.deepEqual(block.items.map(i => [i.label, i.text, i.state]), [["Fast", "", "pass"], ["Cheap", "Half the price", "pass"], ["Loud", "", "fail"]]);
  const many = one({ type: "proscons", pros: Array.from({ length: 30 }, (_, i) => "p" + i), cons: Array.from({ length: 30 }, (_, i) => "c" + i) });
  assert.deepEqual([many.items.length, many.more, many.items.filter(i => i.state === "fail").length], [40, 20, 10]);
});

// The shapes models write: a block's items under its type's name, a pros-and-cons block as an object under its name, aliases, trailing commas
test("sloppy JSON reads: items under the type's name, fields under it, aliases and trailing commas", () => {
  const { card } = read(`{"title": "Sign-ups", "blocks": [
    {"funnel": [{"name": "Visits", "value": 1000}, {"name": "Paid", "value": 100},],},
    {"proscons": {"pros": ["Fast",], "cons": ["Loud"]}},
    {"kind": "qa", "items": [{"question": "Why?", "answer": "Because.",}]},
  ]}`);
  assert.deepEqual(card.blocks.map(b => [b.type, b.items.map(i => i.label + (i.state ? ":" + i.state : "") + (i.text ? "=" + i.text : ""))]),
    [["funnel", ["Visits", "Paid"]], ["proscons", ["Fast:pass", "Loud:fail"]], ["qa", ["Why?=Because."]]]);
  assert.equal(read('["steps"]').error, "block 1 (steps) has nothing to show", "a block given as its bare name, with nothing in it");
});

test("derived numbers: shares that add up to 100, changes in percent, conversions, the funnel's widths", () => {
  const run = name => (...args) => JSON.parse(JSON.stringify(vm.runInContext(name, ctx)(...args)));
  const shares = values => run("visualShares")(one({ type: "stacked", items: values.map((value, i) => ({ label: "s" + i, value })) }));
  assert.deepEqual(shares([5, 3, 2]), [50, 30, 20]); // 5, 3 and 2 of 10
  assert.deepEqual(shares([2, 3, 6]), [18, 27, 55]); // 18.18, 27.27, 54.55: floors add up to 99, the largest remainder (.55) gets the point left
  assert.deepEqual(shares([1, 1, 1]), [34, 33, 33]); // three equal remainders of .33: the first in order gets the point
  assert.deepEqual(shares([1, 0, "n/a"]), [100, 0, 0]); // nothing and no number are no share
  // the change from an earlier value: 80 to 100 is +25%, 200 to 150 is −25%, 1000 to 1046 is +4.6% (one decimal under 10), 7 to 7 no change,
  // from 0 the direction only, from no number nothing
  const change = (from, value) => run("visualChange")(one({ type: "change", items: [{ label: "a", from, value }] }).items[0]);
  assert.deepEqual([change(80, 100), change(200, 150), change(1000, 1046), change(7, 7), change(0, 5), change("n/a", 5)],
    [["up", "+25%"], ["down", "−25%"], ["up", "+4.6%"], ["same", "0%"], ["up", ""], ["", ""]]);
  // a funnel of 1000, 400 and 100: 40% and 25% of the stage before, 40% and 10% of the first
  assert.deepEqual(run("visualRates")(one({ type: "funnel", items: [{ label: "a", value: 1000 }, { label: "b", value: 400 }, { label: "c", value: 100 }] })), [["", ""], ["40%", "40%"], ["25%", "10%"]]);
  assert.deepEqual([run("visualShare")(48 - 40, 95 - 40), run("visualShare")(150, 100), run("visualShare")(5, 0)], [15, 100, 0], "8 of 55 is 14.5%, 15; past the whole is 100; of nothing 0");
});

// Each block's Markdown, written by hand from its rule in visual-blocks.js. Columns are bars (4 of 8 is five blocks of ten); stacked shows
// shares; range, change, rating, facts and funnel are tables; flows without text are arrows; the rest are lists and bold heads.
test("every new block as Markdown", () => {
  const cases = [
    [{ type: "columns", items: [{ label: "Mon", value: 4 }, { label: "Tue", value: 8 }] }, "|  | Value |\n| --- | --- |\n| Mon | █████░░░░░ 4 |\n| Tue | ██████████ 8 |"],
    [{ type: "stacked", items: [{ label: "Rent", value: 5 }, { label: "Food", value: 3 }, { label: "Other", value: 2 }] }, "|  | Value | Share |\n| --- | --- | --- |\n| Rent | 5 | 50% |\n| Food | 3 | 30% |\n| Other | 2 | 20% |"],
    [{ type: "rings", items: [{ label: "Coverage", value: "72%" }] }, "|  | Value |\n| --- | --- |\n| Coverage | 72% |"],
    [{ type: "range", items: [{ label: "Junior", from: 40, to: 55, value: 48 }, { label: "Senior", from: 70, to: 95 }] }, "|  | From | To | Value |\n| --- | --- | --- | --- |\n| Junior | 40 | 55 | 48 |\n| Senior | 70 | 95 |  |"],
    [{ type: "range", items: [{ label: "Junior", from: 40, to: 55 }] }, "|  | From | To |\n| --- | --- | --- |\n| Junior | 40 | 55 |"],
    [{ type: "scale", left: "Cheap", right: "Premium", items: [{ label: "Ours", value: 70 }] }, "Cheap ↔ Premium\n\n- Ours: 70"],
    [{ type: "change", items: [{ label: "Users", from: 80, value: 100 }, { label: "Churn", from: "4%", value: "3%" }, { label: "Price", from: 9, value: 9 }] },
      "|  | From | To | Change |\n| --- | --- | --- | --- |\n| Users | 80 | 100 | +25% |\n| Churn | 4% | 3% | −25% |\n| Price | 9 | 9 | no change |"],
    [{ type: "ranking", items: [{ label: "Rust", value: 9 }, { label: "Go", value: 7, text: "simple" }] }, "1. **Rust** — 9\n2. **Go** — 7 — simple"],
    [{ type: "rating", items: [{ label: "Battery", value: 4.5 }, { label: "Screen", value: "good" }] }, "|  | Rating |\n| --- | --- |\n| Battery | 4.5 / 5 |\n| Screen | good |"],
    [{ type: "rating", max: 10, items: [{ label: "Taste", value: "8/10" }] }, "|  | Rating |\n| --- | --- |\n| Taste | 8 / 10 |"],
    [{ type: "pictogram", items: [{ label: "Adults", value: 7 }] }, "- Adults: 7 of 10"],
    [{ type: "funnel", items: [{ label: "Visits", value: 1000 }, { label: "Sign-ups", value: 400 }, { label: "Paid", value: 100 }] },
      "| Stage | Value | Of previous | Of first |\n| --- | --- | --- | --- |\n| Visits | 1000 |  |  |\n| Sign-ups | 400 | 40% | 40% |\n| Paid | 100 | 25% | 10% |"],
    [{ type: "steps", items: [{ title: "Plan", text: "Scope it" }, { title: "Build" }] }, "1. **Plan** — Scope it\n2. Build"],
    [{ type: "flow", items: ["Ingest", "Queue", "Store"] }, "Ingest → Queue → Store"],
    [{ type: "flow", items: [{ title: "Ingest", text: "from clients" }, { title: "Store" }] }, "1. **Ingest** — from clients\n2. Store"],
    [{ type: "cycle", items: [{ title: "Plan" }, { title: "Do" }, { title: "Check" }] }, "Plan → Do → Check\n\n↻ back to Plan"],
    [{ type: "tree", title: "Platform", items: [{ title: "Web", items: ["React", "Vite"] }, { title: "API", text: "Go" }] }, "- **Platform**\n  - Web\n    - React\n    - Vite\n  - **API** — Go"],
    [{ type: "tree", items: [{ title: "Web", items: ["React"] }] }, "- Web\n  - React"],
    [{ type: "layers", items: [{ title: "UI" }, { title: "Logic", text: "rules" }] }, "1. UI\n2. **Logic** — rules"],
    [{ type: "pyramid", items: [{ title: "Vision" }, { title: "Goals", text: "yearly" }] }, "- Vision\n- **Goals** — yearly"],
    [{ type: "board", items: [{ title: "To do", items: ["Docs"] }, { title: "Done", items: [] }] }, "**To do** (1)\n- Docs\n\n**Done** (0)"],
    [{ type: "quadrant", x: "Effort", y: "Impact", items: [{ title: "Quick wins", items: ["Cache"] }, { title: "Big bets" }, { title: "Fill-ins" }, { title: "Money pits" }] },
      "*x: Effort · y: Impact*\n\n**Quick wins**\n- Cache\n\n**Big bets**\n\n**Fill-ins**\n\n**Money pits**"],
    [{ type: "venn", items: [{ title: "Cats", items: ["Purr"] }, { title: "Both", items: ["Fur"] }, { title: "Dogs", items: ["Bark"] }] }, "**Only Cats**\n- Purr\n\n**Both**\n- Fur\n\n**Only Dogs**\n- Bark"],
    [{ type: "venn", items: [{ title: "Cats", items: ["Purr"] }, { title: "Dogs" }] }, "**Cats**\n- Purr\n\n**Dogs**"],
    [{ type: "versus", columns: ["Postgres", "SQLite"], rows: [{ label: "Server", cells: ["yes", "no"] }, ["Size", "large", "small"]] }, "| Postgres |  | SQLite |\n| --- | --- | --- |\n| ✓ | Server | ✗ |\n| large | Size | small |"],
    [{ type: "proscons", pros: ["Fast", { title: "Cheap", text: "half the price" }], cons: ["Loud"] }, "**Pros**\n- Fast\n- **Cheap** — half the price\n\n**Cons**\n- Loud"],
    [{ type: "quote", text: "Simple is hard.", by: "Ana", title: "CTO" }, "> Simple is hard.\n\n— Ana, CTO"],
    [{ type: "quote", text: "Simple is hard.", title: "Ana" }, "> Simple is hard.\n\n— Ana"], // without by, the title is who said it
    // several quotes as items, each with who said it: what glm-5.3-flash wrote for three founders (tests/live/quality.cjs)
    [{ type: "quote", items: [{ text: "We ran out of ways to grow alone.", by: "Mara Olsen, chief executive" }, { text: "I expect eighteen months of plumbing.", by: "Ivo Brandt" }] },
      "> We ran out of ways to grow alone.\n\n— Mara Olsen, chief executive\n\n> I expect eighteen months of plumbing.\n\n— Ivo Brandt"],
    [{ type: "terms", items: [{ term: "TTFB", definition: "Time to first byte" }, { term: "RPS" }] }, "**TTFB**: Time to first byte\n\n**RPS**"],
    [{ type: "qa", items: [{ question: "Is it free?", answer: "Yes." }, { question: "Offline?" }] }, "**Q** Is it free?\n\nYes.\n\n**Q** Offline?"],
    [{ type: "facts", items: [{ label: "Founded", value: 2019 }, { label: "Staff", value: "40" }] }, "|  | Value |\n| --- | --- |\n| Founded | 2019 |\n| Staff | 40 |"],
    [{ type: "checklist", items: [{ label: "Tests", done: true }, { label: "Docs", text: "the README" }] }, "- [x] Tests\n- [ ] **Docs** — the README"],
    [{ type: "tags", items: ["rust", { label: "fast", tone: "good" }] }, "rust · fast"],
    [{ type: "people", items: [{ name: "Ada Lovelace", role: "Analyst", text: "Wrote the first program" }, { name: "Ben" }] }, "- **Ada Lovelace**, Analyst — Wrote the first program\n- **Ben**"],
    [{ type: "dialogue", items: [{ speaker: "Ana", text: "Ship it?" }, { speaker: "Ben", text: "Friday." }] }, "**Ana:** Ship it?\n\n**Ben:** Friday."],
  ];
  for (const [given, expected] of cases) assert.equal(md(given), expected, given.type);
  assert.deepEqual(NEW.filter(type => !cases.some(([given]) => given.type === type)), [], "every new type has its case");
});

// A card holds at most 24 blocks, so the 29 new ones are two cards here
test("cards of every new block read, and their Markdown escapes what the model wrote", () => {
  const block = type => ({ type, title: "*t*", text: "# x", left: "<b>", right: "[r](https://evil.example)", x: "x", y: "y", by: "_by_",
    columns: ["A", "B"], rows: [["row", "yes", "1"]], ...(type === "proscons" ? { pros: ["`p`"], cons: ["~c~"] } : {}),
    items: [{ label: "<img src=x>", value: 5, from: 1, to: 9, text: "![i](https://evil.example/i.png)", done: true, items: ["**leaf**"] }, { label: "two", value: 3, from: 2, to: 4, items: ["l2"] }] });
  const cards = [NEW.slice(0, 15), NEW.slice(15)].map(types => read({ title: "All", blocks: types.map(block) }).card);
  assert.deepEqual(cards.flatMap(card => card.blocks.map(b => b.type)), NEW);
  const html = vm.runInContext("markdown", ctx).parse(cards.map(card => ctx.visualCardMarkdown(card)).join("\n\n"));
  for (const tag of ["<a ", "<img", "<b>", "<code", "<del", "<h1"]) assert.ok(!html.includes(tag), `${tag} in the Markdown's HTML`);
});

// A block that holds one thing (a highlight, a note, a header, a box, a text, a caption) written with items, as blocks that hold several
// are: glm-5.3-flash wrote {"type":"highlight","items":[{"value":"A month away","text":"…","tone":"info"}]} (tests/live/quality.cjs)
test("a single block given as items is one such block for each item", () => {
  const got = read({ title: "Essay", blocks: [
    { type: "highlight", items: [{ value: "A month away", text: "He missed very little.", tone: "info" }, { value: "Read later", text: "and longer" }] },
    { type: "note", items: [{ title: "Caveat", text: "One author's month.", tone: "warn", icon: "info" }] },
    { type: "caption", items: [{ text: "From the essay [S1]" }] },
    { type: "highlight", value: "42", items: [{ value: "its own value comes first" }] }] });
  assert.equal(got.error, undefined);
  assert.deepEqual(got.card.blocks.map(b => [b.type, b.value, b.title, b.text, b.tone, b.icon]), [
    ["highlight", "A month away", "", "He missed very little.", "info", ""], ["highlight", "Read later", "", "and longer", "", ""],
    ["note", "", "Caveat", "One author's month.", "warn", "info"], ["caption", "", "", "From the essay [S1]", "", ""],
    ["highlight", "42", "", "", "", ""]]);
  assert.equal(read({ blocks: [{ type: "highlight", items: [] }] }).error, "block 1 (highlight) has nothing to show");
  // 100 notes after a title block: 23 more blocks fit a card of 24, and the last of them says how many items are not shown, 100 - 23
  const many = read({ blocks: [{ type: "text", text: "Notes" }, { type: "note", items: Array.from({ length: 100 }, (_, i) => ({ text: "note " + i })) }, { type: "caption", text: "never reached" }] }).card.blocks;
  assert.deepEqual([many.length, many.at(-1).text, many.at(-1).more, many.slice(0, -1).some(b => b.more)], [24, "note 22", 77, false]);
});
