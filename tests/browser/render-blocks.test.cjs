const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools, compact } = require("./render-util.cjs");

async function panelWithTools(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  return page;
}

// GitHub documentation, "Alerts": a blockquote whose first line is [!NOTE], [!TIP], [!IMPORTANT], [!WARNING] or
// [!CAUTION] (any case, alone on that line) is an alert titled with that word; anything else stays a blockquote.
test("alert blockquotes become callouts with a title and the rest of their text", async t => {
  const page = await panelWithTools(t);
  for (const [kind, title] of [["NOTE", "Note"], ["TIP", "Tip"], ["IMPORTANT", "Important"], ["WARNING", "Warning"], ["CAUTION", "Caution"]]) await t.test(kind, async () => {
    const result = await page.evaluate(md => {
      const quote = mount(md).querySelector("blockquote");
      return [quote.classList.contains("callout"), quote.dataset.callout, quote.querySelector(".callout-title")?.textContent, quote.querySelector(".callout-title svg") !== null, [...quote.querySelectorAll("p:not(.callout-title)")].map(p => p.textContent)];
    }, `> [!${kind}]\n> Useful information.\n>\n> A second paragraph.`);
    assert.deepEqual(result, [true, kind.toLowerCase(), title, true, ["Useful information.", "A second paragraph."]]);
  });
});

test("each callout kind has its own color", async t => {
  const page = await panelWithTools(t);
  const colors = await page.evaluate(() => ["NOTE", "TIP", "IMPORTANT", "WARNING", "CAUTION"].map(k => getComputedStyle(mount(`> [!${k}]\n> x`).querySelector("blockquote")).borderLeftColor));
  assert.equal(new Set(colors).size, 5, colors.join(" "));
});

test("callout markers are case-insensitive, must stand alone on their line, and unknown ones stay quotes", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(() => ["> [!warning]\n> low", "> [!NOTE] same line", "> [!NOPE]\n> unknown", "> plain quote"].map(md => { const q = mount(md).querySelector("blockquote"); return [q.classList.contains("callout"), q.textContent.trim().replace(/\s+/g, " ")]; }));
  assert.deepEqual(result, [[true, "Warning low"], [false, "[!NOTE] same line"], [false, "[!NOPE] unknown"], [false, "plain quote"]]);
});

// Footnotes (pandoc and GitHub): numbered in the order they are first referenced, listed once each at the end with a
// link back, and a reference without a definition stays literal text.
test("footnotes number by first reference, list their text at the end and link both ways", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(() => {
    const el = mount("Claim[^b] and another[^a], then the first again[^b], and a stray[^zzz].\n\n[^a]: Note **A**.\n[^b]: Note B.\n[^unused]: Never cited.");
    const refs = [...el.querySelectorAll("sup.fn-ref")].map(s => [s.dataset.label, s.textContent, s.querySelector("a")?.getAttribute("href")]);
    const items = [...el.querySelectorAll(".footnotes li")].map(li => { const back = li.querySelector("a.fn-back"), copy = li.cloneNode(true); copy.querySelector("a.fn-back").remove(); return [li.id, copy.textContent.trim(), back.getAttribute("href"), back.getAttribute("aria-label")]; });
    return { refs, items, last: el.querySelector(".footnotes")?.nextElementSibling?.className, scope: el.querySelector("sup.fn-ref a").getAttribute("href").split("-")[0] };
  });
  const s = result.scope;
  assert.deepEqual(result.refs, [["b", "1", `${s}-fn-b`], ["a", "2", `${s}-fn-a`], ["b", "1", `${s}-fn-b`], ["zzz", "[^zzz]", undefined]]);
  assert.deepEqual(result.items.map(i => i.slice(1)), [["Note B.", `${s}-fnref-b`, "Back to reference 1"], ["Note A.", `${s}-fnref-a`, "Back to reference 2"]]);
  assert.match(result.last, /answer-tools/, "the footnote list comes before the answer tools");
});

test("a footnote that arrives after its reference turns the literal text into a link", async t => {
  const page = await panelWithTools(t);
  const states = await page.evaluate(() => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    const out = [];
    for (const text of ["Claim[^1].", "Claim[^1].\n\n[^1]: Source."]) { renderInto(el, text); out.push([el.querySelector("sup.fn-ref").textContent, el.querySelectorAll(".footnotes li").length]); }
    return out;
  });
  assert.deepEqual(states, [["[^1]", 0], ["1", 1]]);
});

// A link in a footnote follows the rule of the answer's own links: only an http(s) address is a link, it opens in a new tab and shows
// the address it opens as its title, so a click never takes the panel itself to another page
test("links in footnotes open in a new tab, show their address, and only http(s) ones stay links", async t => {
  const page = await panelWithTools(t);
  const links = await page.evaluate(() => [...mount("Claim[^1].\n\n[^1]: The original: [Original study](https://example.test/b), [protocol relative](//example.test/p) and [script](javascript:alert(1)).")
    .querySelectorAll(".footnotes li a:not(.fn-back)")].map(a => [a.textContent, a.getAttribute("href"), a.target, a.rel, a.title]));
  assert.deepEqual(links, [["Original study", "https://example.test/b", "_blank", "noopener noreferrer", "https://example.test/b"], ["protocol relative", null, "", "", ""], ["script", null, "", "", ""]]);
  const panel = page.url();
  await page.locator(".footnotes a", { hasText: "Original study" }).click();
  await page.waitForTimeout(300);
  assert.equal(page.url(), panel, "the panel stays where it is");
});

// HTML Living Standard, "The details element": the first summary child is the always visible label, the rest is content.
test("details blocks keep markdown inside and nest", async t => {
  const page = await panelWithTools(t);
  const html = await page.evaluate(() => norm(mount("<details>\n<summary>More *info*</summary>\n\nHidden **text**.\n\n- one\n- two\n\n<details open>\n<summary>Inner</summary>\n\nDeep.\n\n</details>\n\n</details>\n\nAfter.")));
  assert.equal(html, compact('<details><summary>More <em>info</em></summary><p>Hidden <strong>text</strong>.</p><ul><li>one</li><li>two</li></ul><details open><summary>Inner</summary><p>Deep.</p></details></details><p>After.</p>'));
});

test("a details block without a summary is labelled Details, and an unclosed one never breaks the answer", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(() => [norm(mount("<details>\n\nBody.\n\n</details>")), mount("<details>\n<summary>Open</summary>\n\nStreaming text").children.length > 0]);
  assert.deepEqual(result, [compact("<details><summary>Details</summary><p>Body.</p></details>"), true]);
});

test("whether a details block is open survives later frames", async t => {
  const page = await panelWithTools(t);
  const open = await page.evaluate(() => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    const base = "<details>\n<summary>S</summary>\n\nBody.\n\n</details>";
    renderInto(el, base);
    el.querySelector("details").open = true;
    renderInto(el, base + "\n\nA paragraph that arrives later.");
    return el.querySelector("details").open;
  });
  assert.equal(open, true);
});

// Headings get stable ids (letters and digits of the text, lower case, hyphen separated, repeats numbered) and an
// answer with four or more gets a contents list that links to them.
test("headings get ids and repeated titles are numbered", async t => {
  const page = await panelWithTools(t);
  const ids = await page.evaluate(() => [...mount("# Intro\n\n## Café résumé!\n\n## Intro\n\n### ???\n\n## Intro").querySelectorAll("h1,h2,h3")].map(h => h.id.replace(/^kw\d+-/, "")));
  assert.deepEqual(ids, ["intro", "café-résumé", "intro-2", "section", "intro-3"]);
});

test("four headings add a contents list whose links lead to them", async t => {
  const page = await panelWithTools(t);
  const filler = "Paragraph text that makes the answer long enough to scroll.\n\n".repeat(30);
  const state = await page.evaluate(filler => {
    const few = mount("# One\n\n## Two\n\n## Three").querySelector("nav.toc");
    window.el = mount(["# One", "## Two", "### Three", "## Four"].map(h => h + "\n\n" + filler).join(""));
    const toc = el.querySelector("nav.toc");
    return { few: few === null, entries: [...toc.querySelectorAll("a")].map(a => [a.textContent, a.getAttribute("href") === "#" + [...el.querySelectorAll("h1,h2,h3")].find(h => h.textContent === a.textContent).id]), first: el.firstElementChild === toc, label: toc.getAttribute("aria-label") };
  }, filler);
  assert.deepEqual(state, { few: true, entries: [["One", true], ["Two", true], ["Three", true], ["Four", true]], first: true, label: "Contents" });
  await page.locator("nav.toc summary").last().click();
  await page.locator("nav.toc a", { hasText: "Four" }).last().click();
  const visible = await page.evaluate(() => { const box = document.getElementById("out").getBoundingClientRect(), h = [...el.querySelectorAll("h2")].find(x => x.textContent === "Four").getBoundingClientRect(); return h.top >= box.top - 1 && h.bottom <= box.bottom + 1; });
  assert.equal(visible, true, "following the link brings the heading into view");
});

test("the contents list appears while the answer streams without rebuilding finished blocks", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(() => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    const part = ["# One\n\ntext", "# One\n\ntext\n\n## Two\n\ntext\n\n## Three\n\ntext", "# One\n\ntext\n\n## Two\n\ntext\n\n## Three\n\ntext\n\n## Four\n\ntext"];
    renderInto(el, part[0]);
    renderInto(el, part[1]);
    const first = el.querySelector("h1"), noToc = el.querySelector("nav.toc") === null;
    renderInto(el, part[2]);
    return { sameNode: el.querySelector("h1") === first, noToc, toc: el.querySelectorAll("nav.toc a").length, order: el.firstElementChild.className.includes("toc") };
  });
  assert.deepEqual(result, { sameNode: true, noToc: true, toc: 4, order: true });
});

// Continue on a restored answer puts its reasoning block first, ahead of the contents list the restore drew: the answer keeps one list
test("an answer keeps one contents list when a reasoning block comes before it", async t => {
  const page = await panelWithTools(t);
  const lists = await page.evaluate(() => {
    const el = document.createElement("div"), answer = "# One\n\ntext\n\n## Two\n\ntext\n\n## Three\n\ntext\n\n## Four\n\ntext";
    document.getElementById("sumBody").append(el);
    renderInto(el, answer, { final: true });
    thinkingBlock(el, "Thinking about the rest.");
    renderInto(el, answer + " and more", { streaming: true });
    renderInto(el, answer + " and more.", { final: true });
    return [el.querySelectorAll("nav.toc").length, el.querySelectorAll("nav.toc a").length];
  });
  assert.deepEqual(lists, [1, 4]);
});

test("task list items carry a labelled disabled checkbox and no bullet", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(() => {
    const el = mount("- [x] done\n- [ ] todo\n- plain");
    return [[...el.querySelectorAll("li")].map(li => li.classList.contains("task")), [...el.querySelectorAll("input")].map(i => [i.type, i.disabled, i.checked, i.getAttribute("aria-label")]), getComputedStyle(el.querySelector("li.task")).listStyleType];
  });
  assert.deepEqual(result, [[true, true, false], [["checkbox", true, true, "Done"], ["checkbox", true, false, "Not done"]], "none"]);
});

test("callouts, footnotes, details and the contents list pass automated accessibility checks", async t => {
  const page = await panelWithTools(t);
  await page.evaluate(() => {
    mount("# One\n\n> [!WARNING]\n> Careful.\n\n## Two\n\nClaim[^1].\n\n### Three\n\n<details>\n<summary>More</summary>\n\nBody.\n\n</details>\n\n## Four\n\n- [x] done\n\n[^1]: A note.", { final: true });
  });
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document.getElementById("sumBody"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
});
