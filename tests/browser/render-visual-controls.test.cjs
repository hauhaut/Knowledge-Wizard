// What a reader can do with a card in the panel: sort a matrix by a column and tick off steps, by mouse, touch and keyboard, with visible
// focus and names for screen readers. Expected orders and counts are worked out by hand beside each case.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools, cardProblems } = require("./render-util.cjs");

const fence = card => "```visual\n" + JSON.stringify(card) + "\n```";

async function panel(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  await page.evaluate(() => { document.getElementById("emptyState").hidden = true; });
  return page;
}

// Rows A 3, B 10, C 7, D 1: high to low is B 10, C 7, A 3, D 1, low to high the reverse, and as written puts them back. A cell that is no
// number (a state, a word, nothing) goes last both ways; names sort as words with their numbers ("Item 9" before "Item 10").
test("a matrix of four rows or more with a column of numbers sorts by a column, from a select the mouse and the keyboard reach", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  const md = fence({ blocks: [{ type: "matrix", columns: ["Score", "Note"], rows: [["A", 3, "x"], ["B", 10, "y"], ["C", 7, "z"], ["D", 1, "w"]] },
    { type: "matrix", columns: ["Score", "State", "Word"], rows: [["Item 10", "n/a", "yes", "a"], ["item 9", 5, "no", "b"], ["Item 2", "pass", 1, "c"], ["Item 1", 8, 2, "d"], ["Item 3", 6, "", "e"]] },
    { type: "matrix", columns: ["Score"], rows: [["A", 1], ["B", 2], ["C", 3]] }] });
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, md);
  const rows = n => page.evaluate(n => [...el.querySelectorAll(".vis-matrix")[n].querySelectorAll("tbody th")].map(th => th.textContent), n);
  const sorts = page.getByRole("combobox", { name: "Sort rows" });
  assert.equal(await sorts.count(), 2, "the matrix of three rows has none");
  assert.deepEqual(await page.evaluate(() => [...el.querySelectorAll("select")].map(s => [...s.options].map(o => o.textContent))),
    [["As written", "Score: high to low", "Score: low to high", "Row name: A to Z"], ["As written", "Score: high to low", "Score: low to high", "State: high to low", "State: low to high", "Row name: A to Z"]]);
  await sorts.first().selectOption({ label: "Score: high to low" });
  assert.deepEqual(await rows(0), ["B", "C", "A", "D"]);
  await sorts.first().selectOption({ label: "Score: low to high" });
  assert.deepEqual(await rows(0), ["D", "A", "C", "B"]);
  await sorts.first().selectOption({ label: "As written" });
  assert.deepEqual(await rows(0), ["A", "B", "C", "D"]);
  for (const [label, order] of [["Score: high to low", ["Item 1", "Item 3", "item 9", "Item 10", "Item 2"]], ["Score: low to high", ["item 9", "Item 3", "Item 1", "Item 10", "Item 2"]],
    ["State: high to low", ["Item 1", "Item 2", "Item 10", "item 9", "Item 3"]], ["Row name: A to Z", ["Item 1", "Item 2", "Item 3", "item 9", "Item 10"]]]) {
    await sorts.nth(1).selectOption({ label });
    assert.deepEqual(await rows(1), order, label);
  }
  // the keyboard: the select is the stop before its table, its focus is drawn, and the arrow keys choose the next order
  await page.evaluate(() => el.querySelector(".vis-matrix").focus());
  await page.keyboard.press("Shift+Tab");
  const focus = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return [document.activeElement === el.querySelector("select"), s.outlineStyle, s.outlineWidth]; });
  assert.deepEqual(focus, [true, "solid", "2px"]);
  await page.keyboard.press("ArrowDown");
  assert.deepEqual(await rows(0), ["B", "C", "A", "D"]);
});

// Steps 1 to 4: pressing 2 marks it done, "1 of 4 done", and rings step 1, the first not done; pressing 1 makes "2 of 4 done" and rings 3
test("steps are ticked off by their numbers, with the mouse, a touch or the keys, and a tally says how many are done", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, fence({ blocks: [{ type: "steps", items: ["Plan", "Build", "Test", { title: "Ship", text: "Friday" }] }] }));
  const state = () => page.evaluate(() => ({ pressed: [...el.querySelectorAll(".vis-step-num")].map(b => b.getAttribute("aria-pressed")), shown: [...el.querySelectorAll(".vis-step-num")].map(b => b.textContent || (b.querySelector(".vis-i-check") ? "✓" : "")),
    done: [...el.querySelectorAll(".vis-step")].map(li => li.classList.contains("vis-step-done")), ringed: [...el.querySelectorAll(".vis-step")].findIndex(li => li.classList.contains("vis-step-next")) + 1,
    tally: el.querySelector(".vis-tally").textContent, live: el.querySelector(".vis-tally").getAttribute("aria-live") }));
  assert.deepEqual(await state(), { pressed: ["false", "false", "false", "false"], shown: ["1", "2", "3", "4"], done: [false, false, false, false], ringed: 0, tally: "", live: "polite" });
  await page.getByRole("button", { name: "Mark step 2 done" }).click();
  assert.deepEqual(await state(), { pressed: ["false", "true", "false", "false"], shown: ["1", "✓", "3", "4"], done: [false, true, false, false], ringed: 1, tally: "1 of 4 done", live: "polite" });
  // the keyboard: the steps before are a Tab stop back, focus is drawn on the button, and Space presses it
  await page.keyboard.press("Shift+Tab");
  assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Mark step 1 done");
  await page.keyboard.press("Space");
  assert.deepEqual(await state(), { pressed: ["true", "true", "false", "false"], shown: ["✓", "✓", "3", "4"], done: [true, true, false, false], ringed: 3, tally: "2 of 4 done", live: "polite" });
  const look = await page.evaluate(() => {
    const button = el.querySelector(".vis-step-num"), s = getComputedStyle(button), box = button.getBoundingClientRect(), mid = [box.left + box.width / 2, box.top + box.height / 2];
    const dim = getComputedStyle(el.querySelector(".visual")).getPropertyValue("--dim"), title = getComputedStyle(el.querySelector(".vis-step-done .vis-words")).color;
    const probe = document.createElement("span"); probe.style.color = dim; document.body.append(probe); const dimColor = getComputedStyle(probe).color; probe.remove();
    // a touch 12 px off the middle each way still lands on the button: a target of 24 px or more
    const reach = [[-12, 0], [12, 0], [0, -12], [0, 12]].map(([x, y]) => document.elementFromPoint(mid[0] + x, mid[1] + y) === button);
    return { outline: [s.outlineStyle, s.outlineWidth], dimmed: title === dimColor, reach };
  });
  assert.deepEqual(look, { outline: ["solid", "2px"], dimmed: true, reach: [true, true, true, true] });
  // pressed again, a step is not done
  await page.keyboard.press("Enter");
  assert.deepEqual((await state()).tally, "1 of 4 done");
});

test("a sorted matrix and ticked steps fit the panel at 380 and 1240 px in both themes, and pass axe", async t => {
  const md = fence({ title: "Sorted and ticked", blocks: [{ type: "matrix", columns: ["Throughput (requests per second)", "p99 latency", "Memory"], rows: [["Northwind DB", "41,200", "19 ms", "9.1 GB"], ["Larch", "35,900", "12 ms", "6.4 GB"],
    ["Quarry", "18,400", "64 ms", "2.2 GB"], ["Juniper Cloud Store", "22,750", "31 ms", "4.0 GB"]] }, { type: "steps", items: [{ title: "Enrol the device", text: "Sign in with the company account." }, { title: "Install the toolchain" }, { title: "Clone the repository" }] }] });
  for (const width of [380, 1240]) {
    const page = await panel(t, { width, height: 800 });
    await page.evaluate(`window.cardProblems = ${cardProblems}`);
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    for (const theme of ["light", "dark"]) {
      const result = await page.evaluate(async ({ md, theme }) => {
        applyAppearance({ theme });
        const body = document.getElementById("sumBody");
        body.textContent = "";
        renderInto(body, md, { final: true });
        await settle();
        await document.fonts.ready;
        const select = body.querySelector("select");
        select.selectedIndex = 1;
        select.dispatchEvent(new Event("change"));
        body.querySelectorAll(".vis-step-num")[1].click();
        const run = await axe.run(body, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] });
        return { problems: cardProblems(), sideways: document.documentElement.scrollWidth > innerWidth, first: body.querySelector(".vis-matrix tbody th").textContent,
          violations: run.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target.join(" ")).slice(0, 3) })) };
      }, { md, theme });
      assert.deepEqual(result, { problems: [], sideways: false, first: "Northwind DB", violations: [] }, `${width} px, ${theme}`);
    }
  }
});

// A column of dates sorts by the calendar: 2022-06-30 is the oldest of the five and 2025-01-20 the newest. Figures written with a
// magnitude in words sort by what they state: -$500, then $900 thousand, $850 million, $2.1 billion, $1.5 trillion. A date is no size,
// so its column is not shaded.
test("a matrix sorts a column of dates by the calendar and figures written with words by what they state", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  const md = fence({ blocks: [{ type: "matrix", columns: ["When", "Size"], rows: [["r1", "2024-03-15", "$850 million"], ["r2", "2023-12-01", "$2.1 billion"], ["r3", "2025-01-20", "-$500"],
    ["r4", "2022-06-30", "$1.5 trillion"], ["r5", "2024-11-02", "$900 thousand"]] }] });
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, md);
  const rows = () => page.evaluate(() => [...el.querySelectorAll(".vis-matrix tbody th")].map(th => th.textContent)), sort = page.getByRole("combobox", { name: "Sort rows" });
  assert.deepEqual(await page.evaluate(() => [...el.querySelector("select").options].map(o => o.textContent)), ["As written", "When: newest first", "When: oldest first", "Size: high to low", "Size: low to high", "Row name: A to Z"]);
  for (const [label, order] of [["When: oldest first", ["r4", "r2", "r1", "r5", "r3"]], ["When: newest first", ["r3", "r5", "r1", "r2", "r4"]], ["Size: low to high", ["r3", "r5", "r1", "r2", "r4"]],
    ["Size: high to low", ["r4", "r2", "r1", "r5", "r3"]]]) {
    await sort.selectOption({ label });
    assert.deepEqual(await rows(), order, label);
  }
  assert.deepEqual(await page.evaluate(() => ["When", "Size"].map(column => el.querySelectorAll(`td[data-label="${column}"] .vis-heat`).length)), [0, 5]);
});

// The select is as wide as its longest option, a column's name and an order. In a narrow card it is cut to the card's width.
test("at 380 px the sort control of a matrix with long column names stays inside its card", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  const md = fence({ blocks: [{ type: "matrix", columns: ["Median response time at peak load (ms)", "Monthly cost per seat (USD)", "Uptime"],
    rows: [["Alpha", 420, 12, "99.9%"], ["Beta", 380, 15, "99.5%"], ["Gamma", 510, 9, "98.9%"], ["Delta", 290, 22, "99.99%"]] }] });
  await page.evaluate(async md => { window.el = mount(md); await settle(); }, md);
  assert.deepEqual(await page.evaluate(`(${cardProblems})()`), []);
  assert.equal(await page.getByRole("combobox", { name: "Sort rows" }).evaluate(select => select.options.length), 8);
});
