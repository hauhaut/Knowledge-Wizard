const { test } = require("node:test");
const assert = require("node:assert/strict");
const harness = require("./harness.cjs");
const { openPanel } = harness;
const { installTools, diagramLabels } = require("./render-util.cjs");
const { readFileSync } = require("node:fs");

async function panelWithClipboard(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  // the harness clipboard only has writeText; rich copy uses write() with a ClipboardItem
  await page.evaluate(() => {
    window.clip = null;
    navigator.clipboard.write = async items => { const got = {}; for (const type of items[0].types) got[type] = await (await items[0].getType(type)).text(); window.clip = got; };
  });
  return page;
}

const ANSWER = ["## Findings", "", "A **bold** claim with a citation [S1] and math $E = mc^2$.", "", "- [x] done", "- [ ] todo", "", "| Name | Qty |", "|---|---:|", "| a | 1 |", "",
  "```js", "const a = 1;", "```", "", "> [!NOTE]", "> Careful.", "", "Footnote ref[^1].", "", "[^1]: The note."].join("\n");

// The oracle for the HTML is what a word processor or mail client needs from a clipboard: semantic elements, tables
// with borders, formulas as MathML, diagrams as images, and nothing that only works inside the panel.
test("an answer copies as rich text with its markdown as the plain version", async t => {
  const page = await panelWithClipboard(t);
  await page.evaluate(md => { workspace.sources = [{ ref: "S1", title: "Doc", id: "a", text: "x" }]; window.el = mount(md, { final: true }); return settle(); }, ANSWER);
  await page.getByRole("button", { name: "Copy as rich text" }).click();
  await page.waitForFunction(() => window.clip);
  const result = await page.evaluate(() => {
    const doc = new DOMParser().parseFromString(clip["text/html"], "text/html"), body = doc.body, text = sel => body.querySelector(sel)?.textContent;
    const attributes = new Set([...body.querySelectorAll("*")].flatMap(n => [...n.attributes].map(a => a.name)));
    return {
      plain: clip["text/plain"], h2: text("h2"), strong: text("strong"), sup: !!body.querySelector("math msup"), citation: body.textContent.includes("[S1]"),
      buttons: body.querySelectorAll("button, input, svg, nav").length, attributes: [...attributes].sort(), table: [text("table th"), [...body.querySelectorAll("table td")].map(d => d.textContent), body.querySelector("table").getAttribute("border")],
      code: text("pre code"), callout: text("blockquote"), tasks: [...body.querySelectorAll("li")].map(li => li.textContent.trim()).filter(x => /done|todo/.test(x)), footnote: text("ol li"),
    };
  });
  assert.equal(result.plain, ANSWER);
  assert.deepEqual([result.h2, result.strong, result.sup, result.citation, result.buttons], ["Findings", "bold", true, true, 0]);
  assert.deepEqual(result.table, ["Name", ["a", "1"], "1"]);
  assert.equal(result.code, "const a = 1;\n");
  assert.match(result.callout, /Note[\s\S]*Careful\./);
  assert.deepEqual(result.tasks, ["☑ done", "☐ todo"]);
  assert.match(result.footnote, /The note\./);
  assert.deepEqual(result.attributes.filter(a => !["href", "start", "align", "title", "border", "style", "xmlns", "display", "mathvariant", "encoding", "colspan", "rowspan"].includes(a)), [], "no panel classes, ids or aria attributes leave the panel");
});

test("a drawing in an answer copies as an image", async t => {
  const page = await panelWithClipboard(t);
  await page.evaluate(async () => { mount("```mermaid\npie showData title Pets\n    \"Dogs\" : 3\n    \"Cats\" : 2\n```", { final: true }); await settle(); });
  await page.getByRole("button", { name: "Copy as rich text" }).click();
  await page.waitForFunction(() => window.clip);
  const src = await page.evaluate(() => new DOMParser().parseFromString(clip["text/html"], "text/html").querySelector("img")?.getAttribute("src"));
  // "iVBORw0KGgo" is the base64 form of the PNG signature 89 50 4E 47 0D 0A 1A 0A
  assert.ok(src?.startsWith("data:image/png;base64,iVBORw0KGgo"), String(src).slice(0, 60));
});

test("with the first of two drawings showing its source, the copy carries the second drawing's image", async t => {
  const page = await panelWithClipboard(t);
  await page.evaluate(async () => { window.el = mount("```mermaid\npie title First\n    \"A\" : 1\n```\n\n```mermaid\npie title Second\n    \"B\" : 1\n```", { final: true }); await settle(); });
  await page.getByRole("button", { name: "Show source" }).first().click();
  // each drawing's PNG made from its own markup, so the image says which drawing it came from
  await page.evaluate(() => { svgToPng = async svg => new Blob([svg.textContent.includes("Second") ? "second" : "first"], { type: "image/png" }); });
  const html = await page.evaluate(() => exportClone(el, false));
  const sources = await page.evaluate(html => [...new DOMParser().parseFromString(html, "text/html").querySelectorAll("img")].map(img => atob(img.getAttribute("src").split(",")[1])), html);
  assert.deepEqual(sources, ["second"]);
});

// An answer as a hostile source can make a model write it: raw HTML with handlers, script and frames, and links to javascript:, data: and
// file: addresses, beside honest Markdown. The panel draws none of the hostile parts. Its Markdown export, vault note, plain-text copies and
// the plain part of the rich copy carry none of them either, read as a Markdown viewer that keeps raw HTML would read them (marked with its
// defaults, nothing sanitized); the honest parts stay as they were written.
const HOSTILE = ["Para with [a bad one](javascript:alert(1)) and [ref][r] and [web](https://example.test/a).", "", '<img src=x onerror="alert(2)">', "",
  "<script>alert(3)</script>", "", '<iframe src="javascript:alert(4)"></iframe>', "", '<svg onload="alert(5)"><circle r="9"/></svg>', "",
  '<a href="javascript:alert(6)" target="_blank">raw anchor</a>', "", "[data]: data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==", "",
  "[file](file:///C:/Windows/win.ini) and <javascript:alert(7)>", "", "Claim[^1].", "", "[^1]: See [the note](javascript:alert(8)).", "", "[r]: javascript:alert(9)", "",
  "## Honest part", "", "<details>\n<summary>More</summary>\n\nInside, with $E = mc^2$.\n\n</details>", "", "```html\n<script>alert(10)</script>\n```"].join("\n");
const HONEST = "## Honest part\n\n<details>\n<summary>More</summary>\n\nInside, with $E = mc^2$.\n\n</details>\n\n```html\n<script>alert(10)</script>\n```";

test("what the panel does not draw of an answer stays out of its Markdown export, vault note and copies", async t => {
  const page = await panelWithClipboard(t);
  await page.evaluate(async answer => { testAnswers.push(answer); document.getElementById("chatInput").value = "What is this?"; await sendFollowUp(); }, HOSTILE);
  const [download] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => exportConversation())]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const texts = await page.evaluate(async () => {
    const vault = (await vaultFiles(workspaceSnapshot(), "Vault"))[0].data;
    document.getElementById("btnCopy").click();
    await new Promise(r => setTimeout(r, 50));
    const copied = testCopied;
    document.querySelector(".chat-a .answer-tools button").click();
    for (let i = 0; i < 100 && !window.clip; i++) await new Promise(r => setTimeout(r, 10));
    return { vault, copied, richPlain: clip["text/plain"] };
  });
  texts.markdownExport = Buffer.concat(chunks).toString("utf8");
  for (const [name, text] of Object.entries(texts)) {
    const read = await page.evaluate(text => {
      const doc = new DOMParser().parseFromString(new marked.Marked().parse(text), "text/html");
      const outside = [...doc.body.querySelectorAll("*")].filter(node => !node.closest("pre, code"));
      return {
        elements: [...new Set(outside.map(node => node.localName).filter(tag => ["script", "iframe", "img", "svg", "object", "embed"].includes(tag)))],
        handlers: outside.flatMap(node => [...node.attributes].map(a => a.name).filter(a => a.startsWith("on"))),
        links: [...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href")).filter(href => !/^(?:https?:|mailto:|#)/i.test(href)),
        web: doc.querySelector('a[href="https://example.test/a"]')?.textContent, words: ["a bad one", "raw anchor", "the note"].filter(words => !doc.body.textContent.includes(words)),
      };
    }, text);
    assert.deepEqual(read, { elements: [], handlers: [], links: [], web: "web", words: [] }, name);
    assert.ok(text.includes(HONEST), name + ": the honest part as written");
  }
});

async function conversation(page) {
  await page.evaluate(async answer => {
    testAnswers.push("## Summary\n\nThe server supports $x^2$.", answer);
    await summarize("auto");
    document.getElementById("chatInput").value = "What else?";
    await sendFollowUp();
  }, ANSWER);
}

test("the workspace menu copies the whole conversation as rich text", async t => {
  const page = await panelWithClipboard(t);
  await conversation(page);
  await page.locator("#btnWorkspaceMenu").click();
  await page.locator("#btnCopyRich").click();
  await page.waitForFunction(() => window.clip);
  const result = await page.evaluate(() => { const body = new DOMParser().parseFromString(clip["text/html"], "text/html").body; return { plain: clip["text/plain"] === copyLog.join("\n\n"), headings: [...body.querySelectorAll("h2")].map(h => h.textContent), question: body.textContent.includes("What else?"), math: body.querySelectorAll("math").length }; });
  assert.deepEqual(result, { plain: true, headings: ["Summary", "Findings"], question: true, math: 2 });
});

// The log of a research question (its searches and the pages it read, research.js) is how the panel got there, not part of the answer:
// the conversation's rich text and its page leave it out, as they do the answer's footer
test("the research step log stays out of the copied conversation and the exported page", async t => {
  const page = await panelWithClipboard(t);
  await conversation(page);
  await page.evaluate(() => {
    const box = document.getElementById("thread").lastElementChild, log = document.createElement("details");
    log.className = "research-log"; log.open = true;
    log.innerHTML = "<summary>Research · 2 searches · 3 pages read</summary><ol class=\"research-steps\"><li>Searched “cone 6 glaze”</li><li>Read example.test/kiln</li></ol>";
    box.insertBefore(log, box.lastElementChild);
  });
  const copies = await page.evaluate(async () => [await exportClone(conversationRoot(), false), await exportClone(conversationRoot(), true)]);
  for (const html of copies) {
    assert.doesNotMatch(html, /Research ·|Searched|research-/);
    assert.match(html, /What else\?/);
  }
});

test("Export HTML saves one self-contained page with the conversation, its sources and anchored headings", async t => {
  const page = await panelWithClipboard(t);
  await conversation(page);
  await page.locator("#btnWorkspaceMenu").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#btnExportHtml").click()]);
  assert.equal(download.suggestedFilename(), "Document 1.html");
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const html = Buffer.concat(chunks).toString("utf8");
  assert.match(html, /^<!doctype html>/i);
  assert.match(html, /<title>Document 1<\/title>/);
  assert.match(html, /@media print/);
  assert.doesNotMatch(html, /<script|<link|<iframe|<img[^>]+src="https?:/i);
  const standalone = await page.context().newPage();
  t.after(() => standalone.close());
  const requests = [];
  standalone.on("request", r => requests.push(r.url()));
  await standalone.setContent(html);
  const result = await standalone.evaluate(() => ({
    h1: [...document.querySelectorAll("h1")].map(h => h.textContent), sources: document.querySelector(".sources")?.textContent,
    anchors: [...document.querySelectorAll("h2 a.anchor")].map(a => [a.getAttribute("href") === "#" + a.parentElement.id, a.getAttribute("aria-label")]),
    math: document.querySelectorAll("math").length, question: [...document.querySelectorAll(".q")].map(q => q.textContent),
    buttons: document.querySelectorAll("button").length, task: document.querySelector("li.task")?.textContent.trim(),
    // panel controls leave no empty containers behind (the read-aloud row)
    emptyDivs: [...document.querySelectorAll("div")].filter(d => !d.textContent.trim() && !d.querySelector("img, svg, math, table")).map(d => d.className),
  }));
  assert.deepEqual(result.h1, ["Document 1"]);
  assert.match(result.sources, /\[S1\] Document 1/);
  assert.deepEqual(result.anchors, [[true, "Link to section"], [true, "Link to section"]]);
  assert.equal(result.math, 2);
  assert.deepEqual(result.question, ["What else?"]);
  assert.equal(result.buttons, 0);
  assert.deepEqual(result.emptyDivs, []);
  assert.equal(result.task, "☑ done");
  assert.deepEqual(requests.filter(u => !u.startsWith("about:") && !u.startsWith("data:")), [], "the page loads nothing");
});

// A page opened anywhere has none of the panel's fonts: the drawing brings its own, inline, or its labels set in a wider
// fallback run out of the shapes Mermaid measured (the mind map's root circle first)
test("an exported page draws its diagrams in the font their shapes were measured for", async t => {
  const page = await panelWithClipboard(t);
  const source = readFileSync(require.resolve("../fixtures/diagrams/mindmap-shapes.mmd"), "utf8");
  await page.evaluate(async answer => { testAnswers.push(answer); await summarize("auto"); await settle(); }, "## Map\n\n```mermaid\n" + source + "```");
  await page.locator("#btnWorkspaceMenu").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#btnExportHtml").click()]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const html = Buffer.concat(chunks).toString("utf8");
  assert.match(html, /@font-face \{ font-family: "Source Sans 3"; src: url\(data:font\/woff2;base64,/);
  const standalone = await page.context().newPage();
  t.after(() => standalone.close());
  await standalone.setContent(html);
  await standalone.evaluate(`window.diagramLabels = ${diagramLabels}`);
  const labels = await standalone.evaluate(async source => {
    await document.fonts.load('16px "Source Sans 3"');
    const found = diagramLabels(document.querySelector(".diagram-view svg"), source);
    return { nodes: found.filter(l => l.shape).length, overflow: found.filter(l => !l.inside).map(l => l.label), split: found.filter(l => l.split).map(l => l.split) };
  }, source);
  assert.deepEqual(labels, { nodes: 16, overflow: [], split: [] }, "16 labels in shapes: the root, 5 branches, 8 children, 2 grandchildren");
});

// The same for a card: an answer with cards and no diagram brings the font as well, and the cards are set in it, as in the panel
test("an exported page sets its cards in the panel's font, carried inline", async t => {
  const page = await panelWithClipboard(t);
  const card = { title: "Final state", blocks: [{ type: "stats", items: [{ label: "Rows matched", value: "3,208", tone: "good" }, { label: "Rows skipped", value: "0" }] }] };
  await page.evaluate(async answer => { testAnswers.push(answer); await summarize("auto"); await settle(); }, "## State\n\n```visual\n" + JSON.stringify(card) + "\n```");
  await page.locator("#btnWorkspaceMenu").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#btnExportHtml").click()]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const html = Buffer.concat(chunks).toString("utf8");
  assert.match(html, /@font-face \{ font-family: "Source Sans 3"; src: url\(data:font\/woff2;base64,/);
  // opened where nothing of the extension is: only the inline font can supply the face the cards ask for
  const standalone = await page.context().newPage(), requests = [];
  t.after(() => standalone.close());
  standalone.on("request", request => requests.push(request.url()));
  await standalone.setContent(html);
  const set = await standalone.evaluate(async () => {
    await document.fonts.ready;
    const card = document.querySelector(".visual"), value = card.querySelector(".vis-value");
    return { family: getComputedStyle(card).fontFamily, loaded: [...document.fonts].filter(face => face.family.replace(/"/g, "") === "Source Sans 3" && face.status === "loaded").length,
      check: document.fonts.check('700 26px "Source Sans 3"', value.textContent) };
  });
  assert.match(set.family, /^"Source Sans 3"/);
  assert.equal(set.loaded, 1, "the inline face loaded");
  assert.equal(set.check, true, "and it draws the stat values");
  assert.deepEqual(requests.filter(u => !u.startsWith("about:") && !u.startsWith("data:")), [], "the page loads nothing");
});

// A card the reader has worked with in the panel: its matrix sorted by a column and a step ticked off. The exported page and the printed
// page draw it again from its data: rows as written (A 3, B 10, C 7, D 1), plain step numbers, no control, no handler attribute and nothing
// listening (as the DevTools protocol reports listeners); print puts the panel's own card back afterwards, still sorted and ticked. The rich
// text copy is the card's Markdown, which is written from its data as well.
test("an exported page and a printed page hold no control, listener or state of a card worked with in the panel", async t => {
  const page = await panelWithClipboard(t);
  const card = { title: "Scores", blocks: [{ type: "matrix", columns: ["Score"], rows: [["A", 3], ["B", 10], ["C", 7], ["D", 1]] }, { type: "steps", items: ["Plan", "Build", "Ship"] }] };
  await page.evaluate(async answer => { testAnswers.push(answer); await summarize("auto"); await settle(); }, "## Scores\n\n```visual\n" + JSON.stringify(card) + "\n```");
  await page.getByRole("combobox", { name: "Sort rows" }).selectOption({ label: "Score: high to low" });
  await page.getByRole("button", { name: "Mark step 2 done" }).click();
  const worked = () => page.evaluate(() => {
    const card = document.querySelector("#sumBody .visual");
    return { same: card === window.workedCard, rows: [...card.querySelectorAll("tbody th")].map(th => th.textContent), pressed: card.querySelectorAll("[aria-pressed=true]").length, tally: card.querySelector(".vis-tally").textContent };
  });
  await page.evaluate(() => { window.workedCard = document.querySelector("#sumBody .visual"); });
  assert.deepEqual(await worked(), { same: true, rows: ["B", "C", "A", "D"], pressed: 1, tally: "1 of 3 done" });
  const staticForm = `root => ({ rows: [...root.querySelectorAll(".visual tbody th")].map(th => th.textContent), steps: [...root.querySelectorAll(".visual .vis-step-num")].map(n => n.textContent),
    controls: root.querySelectorAll(".visual :is(button, select, input, [tabindex], [aria-pressed], .vis-tally, .vis-step-done)").length,
    handlers: [...root.querySelectorAll(".visual, .visual *")].flatMap(n => [...n.attributes].map(a => a.name)).filter(name => name.startsWith("on")).length })`;
  const AS_WRITTEN = { rows: ["A", "B", "C", "D"], steps: ["1", "2", "3"], controls: 0, handlers: 0 };
  const listeners = async (target, expression) => {
    const cdp = await target.context().newCDPSession(target), { result } = await cdp.send("Runtime.evaluate", { expression });
    return (await cdp.send("DOMDebugger.getEventListeners", { objectId: result.objectId, depth: -1, pierce: true })).listeners.length;
  };
  assert.ok(await listeners(page, "document.querySelector('#sumBody .visual')") >= 4, "the card in the panel listens: its select and three steps");
  // the exported page
  await page.locator("#btnWorkspaceMenu").click();
  const [download] = await Promise.all([page.waitForEvent("download"), page.locator("#btnExportHtml").click()]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const standalone = await page.context().newPage();
  t.after(() => standalone.close());
  await standalone.setContent(Buffer.concat(chunks).toString("utf8"));
  assert.deepEqual(await standalone.evaluate(`(${staticForm})(document)`), AS_WRITTEN, "the exported page");
  assert.equal(await listeners(standalone, "document.querySelector('.visual')"), 0);
  // print, and after it the card as it was
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  assert.deepEqual(await page.evaluate(`(${staticForm})(document.getElementById("out"))`), AS_WRITTEN, "the printed page");
  assert.equal(await listeners(page, "document.querySelector('#sumBody .visual')"), 0);
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  assert.deepEqual(await worked(), { same: true, rows: ["B", "C", "A", "D"], pressed: 1, tally: "1 of 3 done" });
  // the rich text copy
  await page.getByRole("button", { name: "Copy as rich text" }).click();
  await page.waitForFunction(() => window.clip);
  assert.deepEqual(await page.evaluate(() => [...new DOMParser().parseFromString(clip["text/html"], "text/html").querySelectorAll("table tr")].map(tr => [...tr.cells].map(cell => cell.textContent).join("|"))), ["|Score", "A|3", "B|10", "C|7", "D|1"]);
});

test("the print stylesheet leaves only the conversation, with link addresses spelled out", async t => {
  const page = await panelWithClipboard(t);
  await page.evaluate(() => { mount("A [link](https://example.test/page) here.\n\n" + "Filler paragraph.\n\n".repeat(60), { final: true }); });
  await page.emulateMedia({ media: "print" });
  const result = await page.evaluate(() => {
    const out = document.getElementById("out"), style = el => getComputedStyle(el);
    return { header: style(document.querySelector(".app-header")).display, composer: style(document.querySelector(".composer-area")).display, tabs: style(document.getElementById("readerTabs")).display,
      overflow: style(out).overflowY, grows: out.scrollHeight === out.clientHeight, body: style(document.body).overflow,
      link: getComputedStyle(document.querySelector("#sumBody a"), "::after").content };
  });
  assert.deepEqual([result.header, result.composer, result.tabs, result.overflow, result.grows], ["none", "none", "none", "visible", true]);
  assert.equal(result.body, "visible");
  assert.match(result.link, /https:\/\/example\.test\/page/);
});

test("Print works in the expanded workspace and says why it does not in the side panel", async t => {
  const page = await panelWithClipboard(t);
  assert.deepEqual(await page.evaluate(() => [document.getElementById("btnPrint").disabled, document.getElementById("btnPrint").title]), [true, "Open the workspace in a tab or window to print"]);
  await page.goto(harness.origin + "/src/panel/panel.html?expanded=1");
  await page.waitForFunction(() => document.getElementById("btnPrint"));
  await page.evaluate(() => { window.__printed = 0; window.print = () => { window.__printed++; }; });
  assert.equal(await page.evaluate(() => document.getElementById("btnPrint").disabled), false);
  await page.locator("#btnWorkspaceMenu").click();
  await page.locator("#btnPrint").click();
  assert.equal(await page.evaluate(() => window.__printed), 1);
});

test("the answer tools pass automated accessibility checks", async t => {
  const page = await panelWithClipboard(t);
  await page.evaluate(md => { mount(md, { final: true }); }, ANSWER);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = await page.evaluate(async () => (await axe.run(document.getElementById("sumBody"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  assert.deepEqual(violations, []);
});
