// Visual cards (visuals.js): every fixture in tests/fixtures/visuals (the card shapes models write, and the extra
// components) drawn in the panel at the widths it is used at, the columns they reflow to, the stream, input written to break them, the
// citations inside them, every way an answer leaves the panel, and axe. The geometry checks are stated in the page: a card never scrolls
// or pushes the page sideways, and no text leaves the tile, pill or card that holds it or overlaps other text.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { readFile } = require("node:fs/promises");
const { resolve } = require("node:path");
const { openPanel } = require("./harness.cjs");
const { installTools, cardProblems } = require("./render-util.cjs");

const DIR = resolve(__dirname, "../fixtures/visuals");
const FIXTURES = readdirSync(DIR).filter(name => name.endsWith(".md")).sort().map(name => [name.slice(0, -3), readFileSync(resolve(DIR, name), "utf8")]);
const fixture = name => FIXTURES.find(([n]) => n === name)[1];
const fence = card => "```visual\n" + (typeof card === "string" ? card : JSON.stringify(card)) + "\n```";

async function panel(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  await page.evaluate(() => { document.getElementById("emptyState").hidden = true; });
  return page;
}

for (const [width, height] of [[320, 760], [380, 800], [1280, 800]]) test(`every fixture draws its cards inside the panel at ${width} px, light and dark`, async t => {
  const page = await panel(t, { width, height });
  await page.evaluate(`window.cardProblems = ${cardProblems}`);
  for (const theme of ["light", "dark"]) for (const [name, md] of FIXTURES) {
    const result = await page.evaluate(async ({ md, theme }) => {
      applyAppearance({ theme });
      const body = document.getElementById("sumBody");
      body.textContent = "";
      renderInto(body, md, { final: true });
      await settle();
      await document.fonts.ready;
      return { cards: body.querySelectorAll(".visual").length, fences: (md.match(/```visual/g) || []).length, errors: [...body.querySelectorAll(".diagram-error")].map(e => e.textContent), problems: cardProblems(),
        icons: [...body.querySelectorAll(".vis-i")].map(i => getComputedStyle(i).maskImage).filter(mask => !/^url\(".*vendor\/lucide\/[a-z0-9-]+\.svg"\)$/.test(mask)) };
    }, { md, theme });
    assert.deepEqual(result, { cards: result.fences, fences: result.fences, errors: [], problems: [], icons: [] }, `${name}, ${theme}`);
  }
});

test("stats and tiles stand in three columns, two at 380 px and one at 320 px; a lone last tile of a pair takes the row", async t => {
  const columns = {};
  for (const width of [320, 380, 1280]) {
    const page = await panel(t, { width, height: 800 });
    columns[width] = await page.evaluate(md => {
      const el = mount(md), count = items => new Set([...items].map(item => Math.round(item.getBoundingClientRect().left))).size;
      const lastTile = el.querySelector(".vis-tiles > :last-child").getBoundingClientRect(), firstTile = el.querySelector(".vis-tiles > :first-child").getBoundingClientRect();
      return [count(el.querySelectorAll(".vis-stats > div")), count(el.querySelectorAll(".vis-tiles > li")), Math.round(lastTile.width) > Math.round(firstTile.width)];
    }, fixture("stats") + "\n\n" + fixture("flow"));
  }
  assert.deepEqual(columns, { 320: [1, 1, false], 380: [2, 2, true], 1280: [3, 3, false] });
});

test("while a fence streams a skeleton stands under what has arrived of it, the card follows its closing line, and an answer that stops inside one shows the code", async t => {
  const page = await panel(t);
  const md = fixture("stats-note"), open = md.slice(0, md.indexOf("{ \"type\": \"divider\" }"));
  const states = await page.evaluate(async ({ open, md }) => {
    const el = mount(open, { final: false }), state = () => ({ skeleton: el.querySelector(".vis-skeleton")?.textContent ?? null, busy: !!el.querySelector("[aria-busy='true']"),
      code: !!el.querySelector("pre")?.checkVisibility(), card: el.querySelectorAll(".visual:not(.vis-partial)").length, partial: el.querySelectorAll(".vis-partial").length, note: el.querySelector(".diagram-error")?.textContent ?? null });
    const streaming = state();
    renderInto(el, md, { final: false });
    const closed = state();
    renderInto(el, open, { final: true });
    await settle();
    return { streaming, closed, cut: state() };
  }, { open, md });
  assert.deepEqual(states.streaming, { skeleton: "Building visual · 1 part…", busy: true, code: false, card: 0, partial: 1, note: null });
  assert.deepEqual(states.closed, { skeleton: null, busy: false, code: false, card: 1, partial: 0, note: null });
  assert.deepEqual(states.cut, { skeleton: null, busy: false, code: true, card: 0, partial: 0, note: "The visual was cut off before its fence closed." });
});

// Each payload is a fence a model, or a page it read, could write. None may run script, load anything or leave markup in the answer;
// a card that reads shows the words as text, and one that does not shows its code under a note.
const HOSTILE = [
  ["markup in every string", { title: "<img src=x onerror=window.__xss.push(1)>", subtitle: "<script>window.__xss.push(2)</script>", blocks: [
    { type: "stats", items: [{ label: "<b>bold</b>", value: "<svg onload=window.__xss.push(3)>", text: "<a href='javascript:window.__xss.push(4)'>x</a>" }] },
    { type: "list", items: [{ title: "<iframe src=javascript:window.__xss.push(5)>", text: "<style>@import url(https://attacker.invalid/x.css)</style>" }] }] }, "card", "<img src=x onerror=window.__xss.push(1)>"],
  ["javascript: and data: values", { blocks: [{ type: "list", items: [{ title: "javascript:window.__xss.push(6)", icon: "javascript:alert(1)", text: "[click](javascript:window.__xss.push(7)) data:text/html,<script>x</script>" }] },
    { type: "header", title: "x", icon: "x\"); background: url(https://attacker.invalid/i", badge: "b", tone: "good; background: url(https://attacker.invalid/t)" }] }, "card", "javascript:window.__xss.push(6)"],
  ["a style in a tone and a width", { blocks: [{ type: "bars", max: "100%; background:url(https://attacker.invalid/m)", items: [{ label: "x", value: "50%", tone: "good;background:url(https://attacker.invalid/b)" }] }] }, "card", "50%"],
  // 3,000 items, about 100 KB: under the 128 KB a fence may be (visuals.js visualRead), and 75 times what a card shows
  ["3,000 items", { blocks: [{ type: "status", items: Array.from({ length: 3000 }, (_, i) => ({ label: String(i + 1), state: i % 2 ? "pass" : "fail" })) }] }, "card", "and 2,960 more"],
  ["deep nesting", '{"blocks": [{"type": "list", "items": ' + "[".repeat(5000) + "]".repeat(5000) + "}]}", "code", "The visual could not be drawn: it is too large or nested too deep to be a card."],
  ["an unknown type", { blocks: [{ type: "chart", data: [1, 2] }] }, "code", "The visual could not be drawn: block 1 has the unknown type “chart”."],
  ["a type named like a prototype", { blocks: [{ type: "__proto__" }] }, "code", "The visual could not be drawn: block 1 has the unknown type “__proto__”."],
  ["an unknown icon", { blocks: [{ type: "list", items: [{ icon: "unicorn", title: "No icon" }, { icon: "rocket", title: "Rocket" }] }] }, "card", "No icon"],
  ["broken JSON", "this is { not: [ a card", "code", "The visual could not be drawn: it has no blocks."], // jsonRepair reads the [ as []
  ["not JSON at all", "Speed went up a lot.", "code", "The visual could not be drawn: its JSON could not be read."],
];

test("input written to break a card never becomes markup: it reads as text or fails soft to its code", async t => {
  const page = await panel(t);
  const remote = [];
  page.on("request", r => { if (r.url().includes("attacker.invalid")) remote.push(r.url()); });
  for (const [name, card, shown, text] of HOSTILE) {
    const found = await page.evaluate(async source => {
      window.__xss = [];
      const started = performance.now(), el = mount(source);
      await settle();
      await new Promise(r => setTimeout(r, 50));
      const visual = el.querySelector(".visual"), bad = [];
      for (const node of el.querySelectorAll(visual ? ".visual, .visual *" : "*")) {
        if (["script", "img", "svg", "use", "iframe", "a", "style", "link", "object", "embed", "form", "b"].includes(node.localName)) bad.push("element " + node.localName);
        for (const { name } of node.attributes) if (/^(on|style$|href$|src$|srcdoc$)/i.test(name)) bad.push(`${node.localName}[${name}]`);
      }
      return { ms: performance.now() - started, xss: window.__xss, bad, card: !!visual, code: !!el.querySelector(".code-block pre:not([hidden])"), note: el.querySelector(".diagram-error")?.textContent ?? "",
        text: el.textContent, icons: [...el.querySelectorAll(".vis-i")].map(i => i.className), titles: [...el.querySelectorAll(".vis-row-title")].map(t => Math.round(t.getBoundingClientRect().left)), tones: [...el.querySelectorAll("[data-tone]")].map(n => n.dataset.tone), items: el.querySelectorAll(".vis-state").length };
    }, fence(card));
    assert.deepEqual([found.xss, found.bad], [[], []], name);
    assert.equal(found.card, shown === "card", name);
    assert.equal(found.code, shown === "code", name);
    assert.ok(found.text.includes(text) || found.note === text, `${name}: ${found.note || found.text.slice(0, 120)}`);
    assert.ok(found.ms < 2000, `${name} took ${Math.round(found.ms)} ms`);
    if (name === "an unknown icon") assert.deepEqual([found.icons, new Set(found.titles).size], [["vis-i vis-i-circle-dot", "vis-i vis-i-rocket"], 1], "the row without an icon of its own has the plain mark in the icon's place");
    if (name === "javascript: and data: values") assert.deepEqual([found.icons, found.tones], [[], []]);
    if (name === "3,000 items") assert.equal(found.items, 40);
  }
  assert.deepEqual(remote, [], "nothing requested attacker.invalid");
});

test("citations in a card are buttons while it streams and once final, and a quoted one is checked against its source", async t => {
  const page = await panel(t);
  const card = fence({ title: "Release", blocks: [{ type: "stats", items: [{ label: "Users", value: "1,200", text: "Up from March [S1]" }] },
    { type: "list", items: [{ icon: "check", title: "Shipped", text: "“the first public build went out in March” [S1]" }] }] });
  const result = await page.evaluate(async md => {
    workspace.sources = [{ ref: "S1", id: "s1", title: "Release notes", text: "We are proud to say the first public build went out in March, to 1,200 users." }];
    const el = mount(md + "\n\nMore text", { final: false }), streaming = [...el.querySelectorAll(".visual button.citation")].map(b => b.textContent);
    renderInto(el, md + "\n\nMore text", { final: true });
    for (let i = 0; i < 100 && !el.querySelector(".visual button.citation[data-check]"); i++) await new Promise(r => setTimeout(r, 20));
    const final = [...el.querySelectorAll(".visual button.citation")];
    final[0].click();
    return { streaming, final: final.map(b => [b.textContent, b.dataset.check ?? ""]), inspected: document.getElementById("sourceSearch").value };
  }, card);
  assert.deepEqual(result, { streaming: ["[S1]", "[S1]"], final: [["[S1]", ""], ["[S1]", "found"]], inspected: "Up from March" });
});

// an answer with two cards, through a summary and a question, as a conversation is exported
async function conversation(page) {
  await page.evaluate(async ([summary, answer]) => {
    testAnswers.push(summary, answer);
    await summarize("auto");
    document.getElementById("chatInput").value = "Where do things stand?";
    await sendFollowUp();
    await settle();
  }, [fixture("progress"), fixture("stats-note") + "\n\n" + fixture("rounds")]);
}
const markdownForms = text => ({ fence: text.includes("```visual"), stats: text.includes("| Crates moved | 3,812 |"), bars: text.includes("| Documentation | ████░░░░░░ 40% |"),
  status: text.includes("✗ 1 · ✗ 2 · ✓ 3 · ✗ 4 · ✓ 5 · ✓ 6 · ✗ 7 · ✓ 8"), note: text.includes("✓ Both crews have finished. — The damage reports were checked"), title: text.includes("**Safety checks** · Chronological") });
const EVERY_FORM = { fence: false, stats: true, bars: true, status: true, note: true, title: true };

test("every export carries the cards: Markdown, rich text, the HTML page, the vault note and print", async t => {
  const page = await panel(t);
  await page.evaluate(() => {
    window.clip = null;
    navigator.clipboard.write = async items => { const got = {}; for (const type of items[0].types) got[type] = await (await items[0].getType(type)).text(); window.clip = got; };
  });
  await conversation(page);
  assert.equal(await page.locator(".chat-a .visual").count(), 2);
  // the workspace menu's items: some close the menu, the copies leave it open
  const menu = async id => {
    if (!(await page.evaluate(() => document.getElementById("workspaceMenu").matches(":popover-open")))) await page.locator("#btnWorkspaceMenu").click();
    await page.locator("#" + id).click();
  };
  // Markdown: copied, exported, copied per answer and saved in the vault
  await menu("btnCopy");
  assert.deepEqual(markdownForms(await page.evaluate(() => testCopied)), EVERY_FORM, "Copy as Markdown");
  const [download] = await Promise.all([page.waitForEvent("download"), menu("btnExport")]);
  assert.deepEqual(markdownForms(await readFile(await download.path(), "utf8")), EVERY_FORM, "Export as Markdown");
  await page.getByRole("button", { name: "Copy answer" }).click();
  assert.deepEqual(markdownForms(await page.evaluate(() => testCopied)), { ...EVERY_FORM, bars: false }, "Copy answer: the question's answer");
  assert.deepEqual(markdownForms(await page.evaluate(async () => (await vaultFiles(workspaceSnapshot(), "Note"))[0].data)), EVERY_FORM, "the vault note");
  // rich text: the cards as tables and lists, the plain version their Markdown
  await menu("btnCopyRich");
  await page.waitForFunction(() => window.clip);
  const rich = await page.evaluate(() => {
    const body = new DOMParser().parseFromString(clip["text/html"], "text/html").body;
    return { plain: clip["text/plain"].includes("| Crates moved | 3,812 |"), tables: [...body.querySelectorAll("table")].map(table => [...table.rows].map(row => [...row.cells].map(cell => cell.textContent))),
      leftovers: body.querySelectorAll(".visual, [data-markdown], svg, img, [class]").length, status: body.textContent.includes("✗ 7 · ✓ 8") };
  });
  assert.deepEqual(rich.tables[1], [["", "Value", "Note"], ["Old building status", "Closed", "Keys returned to the city"], ["New building status", "Open", "Open to readers since June"],
    ["Crates moved", "3,812", ""], ["Damage reports", "12", ""], ["Safety checks", "8", ""], ["Booking checks", "74", ""]]);
  assert.deepEqual(rich.tables[0][1], ["Services", "███████░░░ 68%"]);
  assert.deepEqual([rich.plain, rich.leftovers, rich.status], [true, 0, true]);
  // the HTML page: the cards as on screen, with their stylesheet, the light colors and the icons inline, loading nothing
  const [html] = await Promise.all([page.waitForEvent("download"), menu("btnExportHtml")]);
  const pageHtml = await readFile(await html.path(), "utf8");
  assert.match(pageHtml, /\.vis-i-circle-check \{ --vi: url\("data:image\/svg\+xml;base64,/);
  assert.doesNotMatch(pageHtml, /url\("vendor\/lucide|data-markdown/);
  const standalone = await page.context().newPage();
  t.after(() => standalone.close());
  const requests = [];
  standalone.on("request", r => requests.push(r.url()));
  await standalone.setContent(pageHtml);
  const shown = await standalone.evaluate(() => ({ cards: document.querySelectorAll(".visual").length, stats: document.querySelectorAll(".vis-stats > div").length,
    surface: getComputedStyle(document.querySelector(".visual")).backgroundColor, good: getComputedStyle(document.querySelector(".vis-value[data-tone='good']")).color,
    icon: getComputedStyle(document.querySelector(".vis-i-circle-check")).maskImage.slice(0, 30), fill: getComputedStyle(document.querySelector(".vis-fill")).width }));
  // the card's surface is half the light raised color (#eeeee6) and half the panel (#fffefa): (0.93333 + 1) / 2, (0.93333 + 0.99608) / 2, (0.90196 + 0.98039) / 2
  assert.deepEqual(shown, { cards: 3, stats: 6, surface: "color(srgb 0.966667 0.964706 0.941176)", good: "rgb(40, 91, 70)", icon: 'url("data:image/svg+xml;base64', fill: shown.fill });
  assert.ok(parseFloat(shown.fill) > 0);
  assert.deepEqual(requests.filter(u => !u.startsWith("about:") && !u.startsWith("data:")), [], "the page loads nothing");
  // print: the panel itself, on the light palette (theme.js), with backgrounds and masks printed as they are drawn
  await page.emulateMedia({ media: "print" });
  const print = await page.evaluate(() => {
    const card = document.querySelector(".chat-a .visual"), style = el => getComputedStyle(el);
    return { shown: card.checkVisibility(), avoid: style(card).breakInside, exact: [card, card.querySelector(".vis-i"), card.querySelector(".vis-stat")].map(el => style(el).printColorAdjust || style(el).webkitPrintColorAdjust) };
  });
  assert.deepEqual(print, { shown: true, avoid: "avoid", exact: ["exact", "exact", "exact"] });
});

test("cards pass automated accessibility checks in both themes, each a group named by its title", async t => {
  const page = await panel(t, { width: 1280, height: 800 });
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  for (const theme of ["light", "dark"]) {
    const result = await page.evaluate(async ({ md, theme }) => {
      applyAppearance({ theme });
      const body = document.getElementById("sumBody");
      body.textContent = "";
      renderInto(body, md, { final: true });
      await settle();
      const run = await axe.run(body, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] });
      return { violations: run.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target.join(" ")).slice(0, 3) })),
        groups: [...body.querySelectorAll(".visual")].map(card => [card.getAttribute("role"), card.getAttribute("aria-label")]).slice(0, 4) };
    }, { md: FIXTURES.map(([, md]) => md).join("\n\n"), theme });
    assert.deepEqual(result.violations, [], theme);
    assert.deepEqual(result.groups, [["group", "Recommended space allocation"], ["group", "Reported service speedups"], ["group", "Before and after the upgrade"], ["group", "Before the release"]], theme);
  }
});

// A panel made wider used to leave drawings in the 660px text column, a flowchart cut off both sides, the rest empty.
// What an answer draws takes the reader's width (up to 1200px), centred on the text, and gives it back when the panel narrows; the text
// keeps its measure.
test("cards, drawings, tables and code follow the panel as it widens and narrows; the text keeps its measure", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  const nodes = Array.from({ length: 9 }, (_, i) => `n${i}[Step number ${i + 1} of the pipeline]`).join(" --> ");
  await page.evaluate(async md => { mount(md); await settle(); }, ["Some prose that runs on long enough to wrap across several lines of the reading column at any width the panel has.",
    fence({ title: "Final state", blocks: [{ type: "stats", items: [{ label: "Crates moved", value: "3,812" }, { label: "Damaged", value: "0" }, { label: "Held back", value: "61" }] }] }),
    "| Stage | Time |\n|---|---|\n| Build | 4 min |", "```js\nconst a = 1;\n```", "```mermaid\nflowchart LR\n" + nodes + "\n```",
    "| " + Array.from({ length: 8 }, (_, i) => "Measured column " + i).join(" | ") + " |\n|" + "---|".repeat(8) + "\n| " + Array.from({ length: 8 }, (_, i) => "value " + i).join(" | ") + " |"].join("\n\n"));
  const widths = () => page.evaluate(() => {
    const out = document.getElementById("out"), style = getComputedStyle(out), inner = out.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    const box = (selector, n = 0) => { const r = document.querySelectorAll("#sumBody .markdown > " + selector)[n].getBoundingClientRect(); return { width: Math.round(r.width), centre: Math.round(r.left + r.width / 2) }; };
    const o = out.getBoundingClientRect();
    return { inner: Math.round(inner), centre: Math.round(o.left + parseFloat(style.paddingLeft) + inner / 2), prose: box("p"), card: box(".visual"), table: box(".table-block"), wideTable: box(".table-block", 1), code: box(".code-block:not(.diagram)"),
      drawing: box(".diagram"), sideways: out.scrollWidth > out.clientWidth };
  });
  const narrow = await widths();
  for (const name of ["card", "table", "code", "drawing"]) assert.equal(narrow[name].width, narrow.prose.width, `${name} at 380px: the column, as before`);
  await page.setViewportSize({ width: 1266, height: 900 });
  const wide = await widths();
  assert.ok(wide.prose.width <= 660, `the text keeps its measure: ${wide.prose.width}`);
  for (const name of ["card", "code", "drawing"]) assert.equal(wide[name].width, Math.min(wide.inner, 1200), `${name} takes the reader's width up to 1200px`);
  // a table is as wide as its content: two short columns keep the text's width, eight long ones take more, never past the reader
  assert.equal(wide.table.width, wide.prose.width, "two short columns keep the text's width");
  assert.ok(wide.wideTable.width > wide.prose.width && wide.wideTable.width <= Math.min(wide.inner, 1200), `eight columns take more: ${wide.wideTable.width}`);
  for (const name of ["card", "table", "wideTable", "code", "drawing"]) assert.ok(Math.abs(wide[name].centre - wide.centre) <= 1, `${name} is centred: ${wide[name].centre} against ${wide.centre}`);
  assert.equal(wide.sideways, false, "nothing scrolls the reader sideways");
  await page.setViewportSize({ width: 380, height: 800 });
  assert.deepEqual(await widths(), narrow, "and gives the room back when the panel narrows again");
});

// The draw contract: a block's draw(b, { live, width }) is live only for a card drawn in the panel from a closed fence, and has a width
// where the card's content width is fixed: 640 on an exported page and in print, the card's own while it streams
test("a block is drawn live in the panel, at 640 px for the exported page and print, and at the streaming card's width", async t => {
  const page = await panel(t, { width: 380, height: 800 });
  const got = await page.evaluate(async () => {
    const calls = [];
    VISUAL_BLOCKS.probe = { has: b => b.title, draw: (b, opts) => { calls.push(JSON.parse(JSON.stringify(opts))); return footEl("p", "vis-para", "probe " + b.title); }, md: b => "probe " + b.title };
    const el = mount('```visual\n{"title": "Card", "blocks": [{"type": "probe", "title": "one"}]', { streaming: true }), partial = el.querySelector(".vis-partial"), style = getComputedStyle(partial);
    const width = partial.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    renderInto(el, '```visual\n{"title": "Card", "blocks": [{"type": "probe", "title": "one"}]}\n```', { final: true });
    const card = el.querySelector(".visual"), kept = [card.kwCard.title, card.kwCard.blocks.map(b => [b.type, b.title]), card.dataset.markdown];
    await exportClone(conversationRoot(), true);
    window.dispatchEvent(new Event("beforeprint"));
    const printed = document.querySelector("#sumBody .visual"), swapped = printed !== card && printed.textContent === card.textContent;
    window.dispatchEvent(new Event("afterprint"));
    return { calls, width, kept, swapped, back: document.querySelector("#sumBody .visual") === card };
  });
  assert.deepEqual(got.calls, [{ width: got.width }, { live: true }, { width: 640 }, { width: 640 }]);
  assert.ok(got.width > 250 && got.width < 340, `the streaming card's content width at 380 px: ${got.width}`);
  assert.deepEqual([got.kept, got.swapped, got.back], [["Card", [["probe", "one"]], "**Card**\n\nprobe one"], true, true]);
});

// A drawing KW makes is SVG, and a citation button inside SVG text would not show: the citation pass leaves SVG alone
test("[S1] inside an SVG drawing stays text, and the citation beside it becomes a button", async t => {
  const page = await panel(t);
  const got = await page.evaluate(() => {
    workspace.sources = [{ ref: "S1", id: "s1", title: "Notes", text: "x" }];
    const el = mount("Fact [S1]"), svg = document.createElementNS("http://www.w3.org/2000/svg", "svg"), label = document.createElementNS("http://www.w3.org/2000/svg", "text");
    label.textContent = "Peak [S1]";
    svg.append(label);
    el.append(svg);
    renderCitations(el);
    return { inSvg: svg.querySelectorAll("*").length, label: label.textContent, buttons: [...el.querySelectorAll("button.citation")].map(b => b.closest("p")?.textContent) };
  });
  assert.deepEqual(got, { inSvg: 1, label: "Peak [S1]", buttons: ["Fact [S1]"] });
});
