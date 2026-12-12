// The 29 blocks visual-blocks.js adds, drawn in the panel: the structure each one draws from known input (positions, fills and the
// numbers it works out), input written to break them, the elements and attributes a card may hold, the panel widths it is used at in
// both themes, axe, and the Markdown and HTML exports. Expected positions are worked out by hand beside each case.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { openPanel } = require("./harness.cjs");
const { installTools, cardProblems } = require("./render-util.cjs");

const fence = card => "```visual\n" + JSON.stringify(card) + "\n```";
// A card holds at most 24 blocks, so every new block is two cards
const NUMBERS = { title: "Numbers", blocks: [
  { type: "columns", items: [{ label: "Mon", value: 4 }, { label: "Tue", value: 8 }] },
  { type: "stacked", items: [{ label: "Rent", value: 5 }, { label: "Food", value: 3, tone: "warn" }, { label: "Other", value: 2 }] },
  { type: "rings", items: [{ label: "Coverage", value: "72%" }, { label: "Uptime", value: 99.5, text: "of 100" }] },
  { type: "range", items: [{ label: "Junior", from: 40, to: 55, value: 48 }, { label: "Senior", from: 70, to: 95 }] },
  { type: "scale", left: "Cheap", right: "Premium", items: [{ label: "Ours", value: 70 }, { label: "Theirs", value: 80 }, { label: "Budget", value: 5 }] },
  { type: "change", items: [{ label: "Users", from: 80, value: 100, tone: "good" }, { label: "Churn", from: "4%", value: "3%" }, { label: "Price", from: 9, value: 9 }, { label: "Plan", from: "Trial", value: "Paid", tone: "bad" }] },
  { type: "ranking", items: [{ label: "Rust", value: 9 }, { label: "Go", value: 7, text: "simple" }, { label: "Zig", value: "new" }] },
  { type: "rating", items: [{ label: "Battery", value: 4.5 }, { label: "Screen", value: 3.2 }] },
  { type: "pictogram", items: [{ label: "Adults", value: 7 }] },
  { type: "pictogram", max: 1000, items: [{ label: "Readers", value: 455 }] },
  { type: "funnel", items: [{ label: "Visits", value: 1000 }, { label: "Sign-ups", value: 400 }, { label: "Paid", value: 100 }] },
  { type: "steps", items: [{ title: "Plan", text: "Scope it" }, { title: "Build" }] },
  { type: "flow", items: [{ icon: "user", title: "Ingest" }, { title: "Queue" }, { title: "Store" }] },
  { type: "cycle", items: [{ title: "Plan" }, { title: "Do" }, { title: "Check" }] },
  { type: "tree", title: "Platform", items: [{ title: "Web", items: ["React", "Vite"] }, { title: "API", text: "Go" }] }] };
const STRUCTURE = { title: "Structure", blocks: [
  { type: "layers", items: [{ title: "UI" }, { title: "Logic", text: "rules" }, { title: "Data" }] },
  { type: "pyramid", items: [{ title: "Vision" }, { title: "Goals" }, { title: "Tasks" }] },
  { type: "board", items: [{ title: "To do", items: ["Docs", "Tests"] }, { title: "Done", tone: "good", items: ["Login"] }] },
  { type: "quadrant", x: "Effort", y: "Impact", items: [{ title: "Quick wins", items: ["Cache"] }, { title: "Big bets" }, { title: "Fill-ins" }, { title: "Money pits" }, { title: "Fifth" }] },
  { type: "venn", items: [{ title: "Cats", items: ["Purr"] }, { title: "Both", items: ["Fur"] }, { title: "Dogs", items: ["Bark"] }] },
  { type: "versus", columns: ["Postgres", "SQLite"], rows: [{ label: "Server", cells: ["yes", "no"] }, ["Size", "large", "small"]] },
  { type: "proscons", pros: ["Fast", { title: "Cheap", text: "half the price" }], cons: ["Loud"] },
  { type: "quote", text: "Simple is hard.", by: "Ana", title: "CTO" },
  { type: "terms", items: [{ term: "TTFB", definition: "Time to first byte" }] },
  { type: "qa", items: [{ question: "Is it free?", answer: "Yes." }, { question: "Offline?", answer: "No." }] },
  { type: "facts", items: [{ label: "Founded", value: 2019 }] },
  { type: "checklist", items: [{ label: "Tests", done: true }, { label: "Docs", done: false }, { label: "Review" }] },
  { type: "tags", items: ["rust", { label: "fast", tone: "good" }] },
  { type: "people", items: [{ name: "Ada Lovelace", role: "Analyst" }, { name: "Grace" }, { name: "李小龙" }] },
  { type: "dialogue", items: [{ speaker: "Ana", text: "Ship it?" }, { speaker: "Ana", text: "Today?" }, { speaker: "Ben", text: "Friday." }, { speaker: "Ana", text: "Fine." }] }] };
const ALL = fence(NUMBERS) + "\n\n" + fence(STRUCTURE);

async function panel(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  await page.evaluate(() => { document.getElementById("emptyState").hidden = true; });
  return page;
}

test("each new block draws its structure, and the numbers it works out itself", async t => {
  const page = await panel(t, { width: 1280, height: 800 });
  const got = await page.evaluate(async md => {
    const el = mount(md), q = s => [...el.querySelectorAll(s)], cls = (s, re) => q(s).map(n => (n.className.match(re) || [""])[0]), text = s => q(s).map(n => n.textContent);
    await settle();
    return {
      cards: q(".visual").length,
      // columns: 4 and 8 of the largest, 8; stacked 5, 3, 2 of 10; rings 72 of 100 and 99.5 rounded
      columns: [cls(".vis-column-bar", /vis-p-\d+/), text(".vis-column .vis-num"), text(".vis-column .vis-label")],
      stacked: [cls(".vis-seg", /vis-w-\d+/), text(".vis-share"), q(".vis-seg")[1].dataset.tone, text(".vis-key-label")],
      rings: [cls(".vis-ring", /vis-p-\d+/), text(".vis-dial-value"), text(".vis-ring-label")],
      // range: the axis runs from 40 to 95, 55 points: 40–55 is at 0 for 27 (15 of 55 is 27.3), the pin at 48 at 15 (8 of 55 is 14.5);
      // 70–95 at 55 (30 of 55 is 54.5) to 100, a width of 45
      range: [cls(".vis-band", /vis-x-\d+ vis-w-\d+/), cls(".vis-pin", /vis-x-\d+/), text(".vis-ranges .vis-num")],
      // scale: 5, 70 and 80 of 100; 70 is 65 from 5 and shares its row, 80 is 10 from 70 and goes on the next; one list in the order of the dots
      scale: [text(".vis-poles span"), cls(".vis-dot", /vis-x-\d+/), q(".vis-mark").map(li => li.querySelector(".vis-mark-label").textContent + " " + li.className.match(/vis-x-\d+ vis-p-\d+ vis-r-\d+/)[0])],
      change: [text(".vis-delta"), q(".vis-delta").map(d => d.dataset.tone ?? ""), text(".vis-now"), q(".vis-now .vis-num").map(n => n.dataset.tone ?? "")],
      ranking: [text(".vis-rank"), cls(".vis-rank-fill", /vis-w-\d+/), q(".vis-ranking")[0].localName],
      // rating: round(4.5) is 5 pips of 5, round(3.2) 3
      rating: [q(".vis-pips").map(p => p.querySelectorAll(".vis-pip-on").length + "/" + p.children.length), text(".vis-score .vis-num")],
      // pictogram: 7 of 10 dots; 455 of 1,000 is 100 dots with 46 filled (45.5 rounds up)
      pictogram: [q(".vis-dots").map(d => d.querySelectorAll(".vis-pdot-on").length + "/" + d.children.length), text(".vis-picto-head .vis-num")],
      // funnel: 1000, 400, 100 are 100%, 40% and 10% of the first
      funnel: [cls(".vis-stage-bar", /vis-w-\d+/), text(".vis-rate")],
      // in the panel a step's number is a button that marks it done
      steps: [text(".vis-step-num"), q(".vis-steps")[0].localName, q(".vis-step-num").map(n => [n.localName, n.type, n.getAttribute("aria-label"), n.getAttribute("aria-pressed")])],
      flow: [q(".vis-flow").map(f => f.querySelectorAll(".vis-flow-arrow").length), q(".vis-flow-box .vis-i-user").length, text(".vis-back")],
      tree: [text(".vis-tree-root"), text("[aria-level='1'] > .vis-limb .vis-node-title"), text("[aria-level='2'] > .vis-limb .vis-node-title")],
      layers: cls(".vis-layer", /vis-p-\d+/),
      pyramid: cls(".vis-tier", /vis-w-\d+ vis-p-\d+/),
      board: [text(".vis-lane-title"), text(".vis-count"), text(".vis-card"), q(".vis-lane")[1].dataset.tone],
      quadrant: [text(".vis-quad .vis-tile-title"), text(".vis-axis-y"), text(".vis-axis-x")],
      venn: [text(".vis-set-title"), q(".vis-venn-shapes").length],
      versus: [q(".vis-versus tr").map(tr => [...tr.cells].map(c => c.localName + ":" + c.textContent))],
      proscons: [text(".vis-side-title"), text(".vis-pc")],
      quote: [text(".vis-quote-text"), text(".vis-quote-by")],
      terms: [text(".vis-terms dt"), text(".vis-terms dd")],
      qa: q(".vis-q").map(d => [d.open, d.querySelector("summary").textContent]),
      facts: [text(".vis-facts dt"), text(".vis-facts dd")],
      checklist: [q(".vis-box-mark").map(b => b.classList.contains("vis-checked")), text(".vis-task .vis-sr"), text(".vis-checks .vis-tally")],
      tags: [text(".vis-tags > li"), q(".vis-tags > li").map(li => li.dataset.tone ?? "")],
      people: [text(".vis-avatar"), text(".vis-role")],
      dialogue: [q(".vis-turn").map(li => (li.classList.contains("vis-turn-r") ? "right" : "left") + ":" + (li.querySelector(".vis-speaker")?.textContent ?? ""))],
      hidden: q(".vis-column-bar, .vis-stack, .vis-ring, .vis-range-track, .vis-axis, .vis-rank, .vis-pips, .vis-dots, .vis-stage-bar, .vis-venn-shapes, .vis-pc-mark, .vis-box-mark, .vis-avatar")
        .filter(n => n.getAttribute("aria-hidden") !== "true").map(n => n.className),
    };
  }, ALL);
  assert.deepEqual(got, {
    cards: 2,
    columns: [["vis-p-50", "vis-p-100"], ["4", "8"], ["Mon", "Tue"]],
    stacked: [["vis-w-50", "vis-w-30", "vis-w-20"], ["50%", "30%", "20%"], "warn", ["Rent", "Food", "Other"]],
    rings: [["vis-p-72", "vis-p-100"], ["72%", "99.5"], ["Coverage", "Uptime"]],
    range: [["vis-x-0 vis-w-27", "vis-x-55 vis-w-45"], ["vis-x-15"], ["40 – 5548", "70 – 95"]],
    scale: [["Cheap", "Premium"], ["vis-x-5", "vis-x-70", "vis-x-80"], ["Budget vis-x-5 vis-p-5 vis-r-1", "Ours vis-x-70 vis-p-70 vis-r-1", "Theirs vis-x-80 vis-p-80 vis-r-2"]],
    // a change in words has no percent: its tone is on the value now, as every toned change's is
    change: [["up +25%", "down −25%", "No change"], ["good", "", ""], ["80 to 100", "4% to 3%", "9 to 9", "Trial to Paid"], ["good", "", "", "bad"]],
    ranking: [["1", "2", "3"], ["vis-w-100", "vis-w-78"], "ol"],
    rating: [["5/5", "3/5"], ["4.5 / 5", "3.2 / 5"]],
    pictogram: [["7/10", "46/100"], ["7 of 10", "455 of 1000"]],
    funnel: [["vis-w-100", "vis-w-40", "vis-w-10"], ["40% of previous", "25% of previous · 10% of first"]],
    steps: [["1", "2"], "ol", [["button", "button", "Mark step 1 done", "false"], ["button", "button", "Mark step 2 done", "false"]]],
    flow: [[2, 3], 1, ["Back to Plan"]],
    tree: [["Platform"], ["Web", "API"], ["React", "Vite"]],
    layers: ["vis-p-0", "vis-p-50", "vis-p-100"],
    pyramid: ["vis-w-40 vis-p-100", "vis-w-70 vis-p-50", "vis-w-100 vis-p-0"],
    board: [["To do", "Done"], ["2 cards", "1 card"], ["Docs", "Tests", "Login"], "good"],
    quadrant: [["Quick wins", "Big bets", "Fill-ins", "Money pits"], ["Impact"], ["Effort"]],
    venn: [["Only Cats", "Both", "Only Dogs"], 1],
    versus: [[["th:Postgres", "td:vs", "th:SQLite"], ["td:passed", "th:Server", "td:failed"], ["td:large", "th:Size", "td:small"]]],
    proscons: [["Pros", "Cons"], ["Pro: Fast", "Pro: Cheaphalf the price", "Con: Loud"]],
    quote: [["Simple is hard."], ["AnaCTO"]],
    terms: [["TTFB"], ["Time to first byte"]],
    qa: [[true, "Is it free?"], [false, "Offline?"]],
    facts: [["Founded"], ["2019"]],
    checklist: [[true, false, false], ["Done: ", "Not done: ", "Not done: "], ["1 of 3 done"]],
    tags: [["rust", "fast"], ["", "good"]],
    people: [["AL", "G", "李"], ["Analyst"]],
    dialogue: [["left:Ana", "left:", "right:Ben", "left:Ana"]],
    hidden: [],
  });
});

// Each payload is a fence a model, or a page it read, could write: markup and javascript: addresses in every field of every new block,
// 5,000 character strings, and 500 items (one block to a fence, as a fence over 128 KB is refused before it is read). None may run
// script, load anything or leave markup in the card; every string is text, cut to 300 characters (80 for a value), and a block shows 40
// items with the rest counted. A card holds only the elements and attributes below. The drawings KW makes from numbers add SVG of fixed
// shapes, whose geometry is numbers alone and whose paths and polygons are numbers and the letters M and L; controls add buttons, a select
// of rows' orders, and the state attributes of a toggle, a tree and a live region; a quiz adds its question's fieldset and radios, which
// are named as a group (name) and locked once checked (disabled), the marks it writes in words (strong), and the classes of the quiz
// Studio draws the same way.
const CARD_ELEMENTS = ["div", "p", "span", "ul", "ol", "li", "dl", "dt", "dd", "table", "thead", "tbody", "tr", "th", "td", "hr", "details", "summary", "figure", "figcaption", "blockquote",
  "svg", "path", "circle", "rect", "line", "polygon", "text", "button", "label", "select", "option", "fieldset", "legend", "input", "strong"];
const CARD_ATTRIBUTES = ["class", "role", "aria-label", "aria-hidden", "data-tone", "data-label", "data-markdown", "tabindex", "open", "scope",
  "viewBox", "width", "height", "d", "cx", "cy", "r", "x", "y", "x1", "x2", "y1", "y2", "points", "text-anchor", "aria-pressed", "aria-live", "type",
  "aria-level", "aria-setsize", "aria-posinset", "aria-expanded", "aria-selected", "name", "disabled"];
// serialized into the page: what in a card is outside those, as sentences
function cardBreaches(card) {
  const bad = [], GEOMETRY = ["viewBox", "width", "height", "cx", "cy", "r", "x", "y", "x1", "x2", "y1", "y2"];
  for (const node of [card, ...card.querySelectorAll("*")]) {
    if (!CARD_ELEMENTS.includes(node.localName)) bad.push("element " + node.localName);
    for (const { name, value } of node.attributes) {
      if (!CARD_ATTRIBUTES.includes(name)) bad.push(`${node.localName}[${name}]`);
      if (name === "class" && value.split(" ").filter(Boolean).some(c => !/^(visual|vis-[a-z0-9-]+|quiz-[a-z]+|right|wrong|hint|primary)$/.test(c))) bad.push(`class "${value}"`);
      if (name === "data-tone" && !["good", "bad", "warn", "info", "neutral"].includes(value)) bad.push(`tone "${value}"`);
      if (GEOMETRY.includes(name) && !value.split(" ").every(n => /^-?\d+(\.\d+)?$/.test(n))) bad.push(`${node.localName}[${name}="${value}"]`);
      if ((name === "d" || name === "points") && !/^[ML\d., -]+$/.test(value)) bad.push(`${node.localName}[${name}="${value}"]`);
      if (name === "type" && node.localName !== "button" && !(node.localName === "input" && value === "radio")) bad.push(`${node.localName}[type="${value}"]`);
    }
  }
  return bad;
}

test("input written to break the new blocks stays text and is cut to size", async t => {
  const page = await panel(t);
  await page.evaluate(`window.CARD_ELEMENTS = ${JSON.stringify(CARD_ELEMENTS)}; window.CARD_ATTRIBUTES = ${JSON.stringify(CARD_ATTRIBUTES)}; window.cardBreaches = ${cardBreaches}`);
  const remote = [];
  page.on("request", r => { if (r.url().includes("attacker.invalid")) remote.push(r.url()); });
  const evil = "<img src=x onerror=window.__xss.push(1)>", js = "javascript:window.__xss.push(2)", long = "L".repeat(5000);
  const item = n => ({ label: evil + n, title: evil, name: js, value: n % 2 ? long : n, x: n % 2 ? long : n, y: evil + n, from: evil, to: js, text: long, icon: "x\"); background: url(https://attacker.invalid/i", tone: "good;background:url(https://attacker.invalid/t)",
    state: n % 2 ? "pass" : "fail", done: n % 3 === 0, items: [evil, js, long], question: evil, answer: js, speaker: evil, role: js });
  const many = length => [item(0), item(1), item(2), ...Array.from({ length: length - 3 }, (_, n) => ({ label: "i" + n, value: n, state: "pass", items: ["p"] }))];
  const block = type => ({ type, title: evil, text: long, by: js, left: evil, right: long, x: js, y: evil, max: "100; background:url(https://attacker.invalid/m)",
    columns: [evil, js], rows: [[evil, long, js]], ...(type === "proscons" ? { pros: many(300), cons: [evil] } : type === "quiz" ? { items: questions(500) } : { items: many(500) }) });
  // a quiz's questions: three of 100 options, the second the right one, then short ones (100 options each would pass the 128 KB a fence may hold)
  const questions = length => [0, 1, 2].map(n => ({ question: evil + n, options: [evil, js, long, ...Array.from({ length: 97 }, (_, k) => evil + k)], answer: "B", text: long, explanation: js }))
    .concat(Array.from({ length: length - 3 }, (_, n) => ({ question: "q" + n, options: ["a", "b"], answer: "a" })));
  const types = await page.evaluate(() => Object.keys(VISUAL_BLOCKS).slice(15));
  assert.equal(types.length, 32, "the 29 after the first 15, the quiz, and the line and the scatter");
  // and a matrix that sorts: its select's options are the name of its column of numbers (the other holds no digit)
  const sorted = { type: "matrix", columns: [evil, js + long], rows: Array.from({ length: 50 }, (_, n) => [evil + n, n, "L".repeat(300)]) };
  for (const [type, given] of [...types.map(type => [type, block(type)]), ["sorted matrix", sorted]]) {
    const found = await page.evaluate(async source => {
      window.__xss = [];
      const el = mount(source);
      await settle();
      await new Promise(r => setTimeout(r, 50));
      const card = el.querySelector(".visual");
      if (!card) return { xss: window.__xss, bad: [], note: el.querySelector(".diagram-error")?.textContent };
      const longest = Math.max(...[...card.querySelectorAll("*")].flatMap(n => [...n.childNodes]).filter(n => n.nodeType === 3).map(n => n.data.length));
      return { xss: window.__xss, bad: cardBreaches(card), note: el.querySelector(".diagram-error")?.textContent ?? "", longest, more: [...card.querySelectorAll(".vis-more")].map(p => p.textContent),
        text: card.textContent.includes("<img src=x onerror=window.__xss.push(1)>"), options: [...card.querySelectorAll("option")].map(o => o.textContent) };
    }, fence({ title: evil, blocks: [given] }));
    assert.deepEqual([found.xss, found.bad, found.note], [[], [], ""], type);
    assert.ok(found.text, "the markup is shown as text");
    assert.ok(found.longest <= 300, `a text of ${found.longest} characters`);
    // a tree counts every node it leaves out: the 460 items past 40, and the one node under each of them
    assert.deepEqual(found.more, [{ proscons: "and 261 more", tree: "and 920 more", quiz: "and 488 more", "sorted matrix": "" }[type] ?? "and 460 more"].filter(Boolean), type);
    if (type === "sorted matrix") assert.deepEqual(found.options, ["As written", `${evil}: high to low`, `${evil}: low to high`, "Row name: A to Z"], "the column of numbers only, its name as text");
    // a quiz worked to its score, its first option picked each time: the marks, explanations and misses hold only the same
    if (type === "quiz") assert.deepEqual(await page.evaluate(() => {
      const card = [...document.querySelectorAll("#sumBody .visual")].at(-1), bad = [], press = () => card.querySelector("button.primary").click();
      for (let n = 0; n < 12; n++) { card.querySelector(".quiz-q input").click(); press(); bad.push(...cardBreaches(card)); press(); }
      return { bad: [...bad, ...cardBreaches(card)], score: card.querySelector(".quiz-score").textContent, xss: window.__xss };
    }), { bad: [], score: "Score: 9 of 12", xss: [] }, "the 3 written to break it answer B, the 9 short ones the first option");
  }
  assert.deepEqual(remote, [], "nothing requested attacker.invalid");
});

test("every new block fits the panel at 320, 380 and 1240 px in both themes, and passes axe", async t => {
  for (const width of [320, 380, 1240]) {
    const page = await panel(t, { width, height: 800 });
    await page.evaluate(`window.cardProblems = ${cardProblems}`);
    if (width === 1240) await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    for (const theme of ["light", "dark"]) {
      const result = await page.evaluate(async ({ md, theme, axed }) => {
        applyAppearance({ theme });
        const body = document.getElementById("sumBody");
        body.textContent = "";
        renderInto(body, md, { final: true });
        await settle();
        await document.fonts.ready;
        const run = axed ? await axe.run(body, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] }) : { violations: [] };
        return { cards: body.querySelectorAll(".visual").length, problems: cardProblems(), sideways: document.documentElement.scrollWidth > innerWidth,
          violations: run.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target.join(" ")).slice(0, 3) })) };
      }, { md: ALL, theme, axed: width === 1240 });
      assert.deepEqual(result, { cards: 2, problems: [], sideways: false, violations: [] }, `${width} px, ${theme}`);
    }
  }
});

test("the new blocks leave the panel as Markdown and on the exported HTML page", async t => {
  const page = await panel(t);
  await page.evaluate(async answer => {
    testAnswers.push("A short summary.", answer);
    await summarize("auto");
    document.getElementById("chatInput").value = "Draw it all";
    await sendFollowUp();
    await settle();
  }, ALL);
  assert.equal(await page.locator(".chat-a .visual").count(), 2);
  const menu = async id => {
    if (!(await page.evaluate(() => document.getElementById("workspaceMenu").matches(":popover-open")))) await page.locator("#btnWorkspaceMenu").click();
    await page.locator("#" + id).click();
  };
  const [download] = await Promise.all([page.waitForEvent("download"), menu("btnExport")]);
  const md = await readFile(await download.path(), "utf8");
  for (const line of ["| Rent | 5 | 50% |", "| Junior | 40 | 55 | 48 |", "Cheap ↔ Premium", "| Users | 80 | 100 | +25% |", "1. **Rust** — 9", "| Battery | 4.5 / 5 |", "- Adults: 7 of 10",
    "| Paid | 100 | 25% | 10% |", "↻ back to Plan", "- **Platform**\n  - Web\n    - React", "**To do** (2)\n- Docs", "*x: Effort · y: Impact*", "**Only Cats**\n- Purr",
    "| ✓ | Server | ✗ |", "**Pros**\n- Fast", "> Simple is hard.\n\n— Ana, CTO", "**TTFB**: Time to first byte", "**Q** Is it free?\n\nYes.", "| Founded | 2019 |",
    "- [x] Tests\n- [ ] Docs", "rust · fast", "- **Ada Lovelace**, Analyst", "**Ben:** Friday."]) assert.ok(md.includes(line), `the Markdown export holds ${JSON.stringify(line)}`);
  assert.ok(!md.includes("```visual"), "no fence is left");
  // the page: the cards as on screen with both stylesheets, the chart colours and the icons inline, loading nothing
  const [html] = await Promise.all([page.waitForEvent("download"), menu("btnExportHtml")]);
  const pageHtml = await readFile(await html.path(), "utf8");
  const standalone = await page.context().newPage();
  t.after(() => standalone.close());
  const requests = [];
  standalone.on("request", r => requests.push(r.url()));
  await standalone.setContent(pageHtml);
  const shown = await standalone.evaluate(() => {
    const style = s => getComputedStyle(document.querySelector(s)), box = s => document.querySelector(s).getBoundingClientRect();
    return { cards: document.querySelectorAll(".visual").length, segment: style(".vis-seg").backgroundColor, segments: [...document.querySelectorAll(".vis-seg")].map(s => Math.round(s.getBoundingClientRect().width)),
      ring: style(".vis-ring").backgroundImage.startsWith("conic-gradient"), column: Math.round(box(".vis-column-bar.vis-p-100").height) > Math.round(box(".vis-column-bar.vis-p-50").height),
      band: box(".vis-band").width > 0, trending: style(".vis-i-trending-up").maskImage.slice(0, 30), avatar: style(".vis-avatar").backgroundColor !== "rgba(0, 0, 0, 0)" };
  });
  const [rent, food, other] = shown.segments;
  assert.deepEqual({ ...shown, segments: undefined }, { cards: 2, segment: "rgb(40, 91, 70)", segments: undefined, ring: true, column: true, band: true, trending: 'url("data:image/svg+xml;base64', avatar: true });
  assert.ok(Math.abs(rent / (rent + food + other) - 0.5) < 0.02, `the segments stand 50, 30, 20: ${shown.segments}`);
  assert.deepEqual(requests.filter(u => !u.startsWith("about:") && !u.startsWith("data:")), [], "the page loads nothing");
});

// Line width Full in a wide panel gives a card all of it: at 1,600 px the card is 1,550 px wide and 1,514 px inside its padding. Columns
// of at least 24em (384 px, changes) with 40 px between them: three (four need 1,656 px). Of 22em (352 px, ratings and tasks): three (four
// need 1,528 px). Of 13.5em (216 px, facts): six (1,496 px; seven need 1,752 px). A ranking's bars run the width as a bar chart's do.
test("rows of a label and a figure fill a wide card in columns, level with each other, and stay one column in the panel", async t => {
  const six = make => Array.from({ length: 6 }, (_, n) => make(n + 1));
  const md = fence({ title: "Wide", blocks: [
    { type: "change", items: six(n => ({ label: "Measure " + n, from: n * 10, value: n * 12 })) },
    { type: "rating", items: six(n => ({ label: "Branch " + n, value: n % 5 + 1 })) },
    { type: "checklist", items: six(n => ({ label: "Task " + n, done: n < 3 })) },
    { type: "facts", items: six(n => ({ label: "Fact " + n, value: n })) },
    { type: "ranking", items: [{ label: "Go", value: 9 }, { label: "Rust", value: 8 }, { label: "Zig", value: 5 }] }] });
  const measure = page => page.evaluate(async md => {
    applyAppearance({ theme: "dark", lineWidth: "full" });
    const body = document.getElementById("sumBody");
    body.textContent = "";
    renderInto(body, md, { final: true });
    await settle();
    await document.fonts.ready;
    const card = body.querySelector(".visual"), style = getComputedStyle(card), box = card.getBoundingClientRect();
    const left = box.left + parseFloat(style.paddingLeft), inner = box.width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return Object.fromEntries([["change", ".vis-change"], ["rating", ".vis-rating"], ["checklist", ".vis-task"], ["facts", ".vis-fact"], ["ranking", ".vis-ranked"]].map(([name, rows]) => {
      const boxes = [...card.querySelectorAll(rows)].map(row => row.getBoundingClientRect()), columns = new Set(boxes.map(b => Math.round(b.left))).size;
      // the text of the first row of every column starts at one height
      const tops = [...card.querySelectorAll(rows)].slice(0, columns).map(row => Math.round(row.querySelector("p, dt, span").getBoundingClientRect().top));
      if (name === "change") window.inner = inner;
      return [name, { columns, filled: Math.round((Math.max(...boxes.map(b => b.right)) - left) / inner * 100) >= 95, level: new Set(tops).size === 1 }];
    }));
  }, md);
  const page = await panel(t, { width: 1600, height: 900 }), wide = await measure(page);
  assert.equal(await page.evaluate(() => inner), 1514);
  assert.deepEqual(wide, { change: { columns: 3, filled: true, level: true }, rating: { columns: 3, filled: true, level: true }, checklist: { columns: 3, filled: true, level: true },
    facts: { columns: 6, filled: true, level: true }, ranking: { columns: 1, filled: true, level: true } });
  // a list of one row stops at 46em (736 px), the same for each of these lists, so their rows end at one place in the card
  const lone = await page.evaluate(async md => {
    const body = document.getElementById("sumBody");
    body.textContent = "";
    renderInto(body, md, { final: true });
    await settle();
    return [".vis-change", ".vis-rating", ".vis-task", ".vis-fact"].map(row => Math.round(body.querySelector(row).getBoundingClientRect().width));
  }, fence({ blocks: [{ type: "change", items: [{ label: "Users", from: 80, value: 100 }] }, { type: "rating", items: [{ label: "Battery", value: 4 }] }, { type: "checklist", items: ["Tests"] }, { type: "facts", items: [{ label: "Founded", value: 2019 }] }] }));
  assert.deepEqual(lone, [736, 736, 736, 736]);
  // two rows stand in two columns of one width in each list, 40 px apart, so their second rows end at one place too
  const pair = await page.evaluate(async md => {
    const body = document.getElementById("sumBody");
    body.textContent = "";
    renderInto(body, md, { final: true });
    await settle();
    return [".vis-change", ".vis-rating", ".vis-task", ".vis-fact"].map(row => { const [first, second] = [...body.querySelectorAll(row)].map(r => r.getBoundingClientRect()); return [Math.round(second.left - first.left), Math.round(second.right - first.left)]; });
  }, fence({ blocks: [{ type: "change", items: [{ label: "Users", from: 80, value: 100 }, { label: "Churn", from: 4, value: 3 }] }, { type: "rating", items: [{ label: "Battery", value: 4 }, { label: "Screen", value: 3 }] },
    { type: "checklist", items: ["Tests", "Docs"] }, { type: "facts", items: [{ label: "Founded", value: 2019 }, { label: "Seat", value: "Oslo" }] }] }));
  // the 1,514 px hold the card's two 1 px borders: 1,512 px of content, so a column is (1,512 - 40) / 2 = 736 px and the next starts 776 px on
  assert.deepEqual(pair, Array(4).fill([776, 1512]));
  const narrow = await measure(await panel(t, { width: 380, height: 780 }));
  assert.deepEqual(Object.values(narrow).map(list => [list.columns, list.filled]), Array(5).fill([1, true]));
});

// A citation at a row's end takes the panel's focus ring: 2 px drawn 3 px off the button (panel.css :focus-visible), so 5 px past the
// row's edge. The lists that cut their rows' rules off at the top must leave that room at the sides and above the first row's text.
test("a focus ring around what stands at a row's edge is not cut off by its list", async t => {
  const page = await panel(t, { width: 380, height: 780 });
  const cut = await page.evaluate(async md => {
    const el = mount(md), found = [];
    await settle();
    for (const row of el.querySelectorAll(".vis-change, .vis-rating, .vis-task, .vis-fact")) for (const edge of [row.querySelector("p, dt, span"), [...row.querySelectorAll("span, dd")].at(-1)]) {
      const ring = edge.getBoundingClientRect();
      for (let up = edge.parentElement; up && !up.classList.contains("visual"); up = up.parentElement) {
        const style = getComputedStyle(up), box = up.getBoundingClientRect();
        if (style.overflowX !== "visible" && (ring.left - 5 < box.left || ring.right + 5 > box.right)) found.push(`${row.className} sideways in ${up.className}`);
        if (style.overflowY !== "visible" && (ring.top - 5 < box.top || ring.bottom + 5 > box.bottom)) found.push(`${row.className} upright in ${up.className}`);
      }
    }
    return found;
  }, fence({ blocks: [{ type: "change", items: [{ label: "Users", from: 80, value: 100 }, { label: "Churn", from: 4, value: 3 }] }, { type: "rating", items: [{ label: "Battery", value: 4.5 }] },
    { type: "checklist", items: [{ label: "Tests", done: true }, { label: "Docs" }] }, { type: "facts", items: [{ label: "Founded", value: 2019 }, { label: "Seat", value: "Oslo" }] }] }));
  assert.deepEqual(cut, []);
});

// A fact's label and value share a row while both fit, and the value goes under the label when they do not. In 1.2.0 they shared the
// row regardless and "Oslo" broke after its second letter. No word of either is cut in two: each stands on one line of its own box.
test("a fact's value goes under a label it does not fit beside, and no word of either breaks", async t => {
  const page = await panel(t, { width: 300, height: 780 });
  const got = await page.evaluate(async md => {
    const el = mount(md), card = el.querySelector(".visual"), range = document.createRange();
    await settle();
    const broken = node => { const text = node.firstChild, found = []; for (const m of text.data.matchAll(/\S+/g)) { range.setStart(text, m.index); range.setEnd(text, m.index + m[0].length); if (range.getClientRects().length > 1) found.push(m[0]); } return found; };
    return [...el.querySelectorAll(".vis-fact")].map(fact => { const dt = fact.querySelector("dt"), dd = fact.querySelector("dd");
      return [dd.getBoundingClientRect().top >= dt.getBoundingClientRect().bottom ? "under" : "beside", [...broken(dt), ...broken(dd)], Math.round(fact.getBoundingClientRect().right - dd.getBoundingClientRect().right)]; })
      .concat([[card.scrollWidth <= card.clientWidth]]);
  }, fence({ blocks: [{ type: "facts", items: [{ label: "Seat", value: "Oslo" }, { label: "Headquarters and main office", value: "Oslo" }, { label: "Headquarters and main office location", value: "1,240 people in 9 countries" }] }] }));
  assert.deepEqual(got, [["beside", [], 0], ["under", [], 0], ["under", [], 0], [true]]);
});
