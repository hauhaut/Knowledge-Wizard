const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync, readdirSync } = require("node:fs");
const { join } = require("node:path");
const { openPanel } = require("./harness.cjs");
const { installTools } = require("./render-util.cjs");

const ROOT = join(__dirname, "..", "..");
async function panelWithTools(t) {
  const page = await openPanel(t);
  await page.evaluate(installTools);
  return page;
}

// What a Markdown viewer that keeps raw HTML makes of a whole text, read as one document: marked with its defaults (no formulas, footnotes
// or folds), nothing sanitized. Listed: elements that run or load something, event handlers, and links to anything but a web, mail or
// in-page address.
function readBack(text) {
  const doc = new DOMParser().parseFromString(new marked.Marked().parse(text), "text/html");
  const outside = [...doc.body.querySelectorAll("*")].filter(n => !n.closest("pre, code"));
  return {
    elements: [...new Set(outside.map(n => n.localName).filter(tag => ["script", "iframe", "img", "svg", "object", "embed", "video", "audio", "source", "link", "style", "form", "base", "meta", "textarea"].includes(tag)))],
    handlers: outside.flatMap(n => [...n.attributes].map(a => n.localName + "[" + a.name + "]").filter(a => /\[on/.test(a))),
    links: [...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href")).filter(href => !/^(?:https?:|mailto:|#)/i.test(href)),
  };
}

// Raw HTML cut by a blank line inside a tag, HTML inside a formula, footnotes that use a link definition written with character references
// or inside a quote or list, a footnote a plain reader takes for a link definition, a fold and a raw block that carry what the panel drops
const ROUTES = {
  "an attribute open across a blank line": "<div title='\n\n<p>' onmouseover='alert(1)' x='y'></p>",
  "a fold's attribute open across a blank line": "<details title='\n\n<p>' open ontoggle='alert(2)' x='y'></p>",
  "HTML in a $ formula": "Text $<img src=x onerror=alert(3)>$ end.",
  "HTML in a \\( formula": "Text \\(<img src=x onerror=alert(4)>\\) end.",
  "a script in a display formula": "$$\n<script>alert(5)</script>\n$$",
  "a footnote using a definition written with character references": "Claim[^1].\n\n[^1]: see [click][x] now\n\n[x]: jav&#x61;script&#x3a;alert(6)",
  "a footnote using a definition inside a quote": "Claim[^2].\n\n[^2]: see [click][y] now\n\n> [y]: javascript:alert(7)",
  "a footnote using a definition inside a list": "Claim[^3].\n\n[^3]: see [click][w] now\n\n- [w]: file:///C:/Windows/win.ini",
  "a footnote a plain reader takes for a definition": "Claim[^4].\n\n[^4]: javascript:alert(8)",
  "a fold with a handler": "<details ontoggle=alert(9) open>\n<summary>S</summary>\n\nInside the fold.\n\n</details>",
  "a raw block whose text is a link": "<div>[x](javascript:alert(10))</div>",
  "an image of a data address": "![dot](data:image/svg+xml;base64,PHN2ZyBvbmxvYWQ9YWxlcnQoMTIpPg==)",
  "a web image": "A chart: ![chart](https://example.test/c.png) as published.",
  // last: the panel draws nothing after it, and nor do the exports
  "a comment left open": "Before.\n\n<!--\n\n<img src=x onerror=alert(11)>",
};

test("an answer's export, vault note and copies carry no handler, script, image or non-web link the panel does not draw, read as one document", async t => {
  const page = await panelWithTools(t);
  const each = await page.evaluate(({ routes, readBack }) => {
    const read = new Function("return " + readBack)();
    return Object.fromEntries(Object.entries(routes).map(([name, md]) => [name, read(visualMarkdown(md))]));
  }, { routes: ROUTES, readBack: readBack.toString() });
  for (const [name, found] of Object.entries(each)) assert.deepEqual(found, { elements: [], handlers: [], links: [] }, name);
  // all of them in one answer, through the Markdown export, the vault note and both copies
  await page.evaluate(async answer => { testAnswers.push(answer); document.getElementById("chatInput").value = "What is this?"; await sendFollowUp(); }, Object.values(ROUTES).join("\n\n"));
  const [download] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => exportConversation())]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  const texts = await page.evaluate(async () => {
    const vault = (await vaultFiles(workspaceSnapshot(), "Vault"))[0].data;
    document.getElementById("btnCopy").click();
    await new Promise(r => setTimeout(r, 50));
    return { vault: vault.replace(/^---\n[\s\S]*?\n---\n/, ""), copied: testCopied };
  });
  texts.markdownExport = Buffer.concat(chunks).toString("utf8");
  for (const [name, text] of Object.entries(texts)) {
    const found = await page.evaluate(({ text, readBack }) => new Function("return " + readBack)()(text), { text, readBack: readBack.toString() });
    assert.deepEqual(found, { elements: [], handlers: [], links: [] }, name);
    for (const words of ["click", "Inside the fold.", "chart (https://example.test/c.png)"]) assert.ok(text.replace(/\\/g, "").includes(words), `${name}: ${words}`);
  }
});

// Each expected text is the rule applied by hand: an image is its alt text and its address, a link the panel does not make (relative, mail,
// in-page) is its text and its address, an address is text that reads back as itself (\: and \@ keep a viewer from making it a link), raw
// HTML is what the panel keeps of it; everything else is as written, line ends included.
const HONEST = [
  ["A chart: ![chart](https://example.test/c.png) as published.", "A chart: chart (https\\://example.test/c.png) as published.", "A chart: chart (https://example.test/c.png) as published."],
  ["See [the docs](./docs/setup.md) for setup.", "See the docs (./docs/setup.md) for setup.", "See the docs (./docs/setup.md) for setup."],
  ["Write to [us](mailto:team@example.test) or [top](#intro).", "Write to us (mailto:team\\@example.test) or top (#intro).", "Write to us (mailto:team@example.test) or top (#intro)."],
  ["[![Shot](assets/a.png)](assets/a.png)", "Shot (assets/a.png)", "Shot (assets/a.png)"],
  ["[![build](https://example.test/b.svg)](https://example.test/ci)", "[build (https\\://example.test/b.svg)](https://example.test/ci)", "build (https://example.test/b.svg)"],
  ["| A | B |\n|---|---|\n| ![i](https://example.test/i.png) | [rel](docs/a.md) |", "| A | B |\n|---|---|\n| i (https\\://example.test/i.png) | rel (docs/a.md) |", null],
  ["One\r\n\r\n![x](https://example.test/x.png)\r\n\r\nTwo\r\n", "One\r\n\r\nx (https\\://example.test/x.png)\r\n\r\nTwo\r\n", "One x (https://example.test/x.png) Two"],
  ["This is <b>bold</b> and <kbd>Ctrl</kbd>.", "This is bold and <kbd>Ctrl</kbd>.", "This is bold and Ctrl."],
  ["Line one\r\nline two\r\n\r\nNext.", null, "Line one line two Next."],
  ["Text.\n\n<!-- a note -->\n\nMore.", null, "Text. More."],
  ["Claim[^1].\n\n[^1]: See [the paper](https://example.test/p) and $x^2$.", null, null],
  ["So $a<b$ and $b > c$, and\n\n$$\n\\frac{1}{2} < 1\n$$", null, null],
  ["- [x] done\n- [ ] [web](https://example.test/w \"Title\")\n\n> quote with `<code>`", null, null],
];

test("honest Markdown stays Markdown: an image becomes its alt text and address, a link the panel does not make its text and address, the rest as written", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async cases => {
    const out = [];
    for (const [md] of cases) {
      const exported = visualMarkdown(md), el = mount(exported);
      await settle();
      out.push({ exported, drawn: [...el.children].filter(c => "kwKey" in c).map(plainText).filter(Boolean).join(" ") });
      el.remove();
    }
    return out;
  }, HONEST);
  HONEST.forEach(([md, expected, drawn], i) => {
    assert.equal(JSON.stringify(result[i].exported), JSON.stringify(expected ?? md), md);
    if (drawn) assert.equal(result[i].drawn, drawn, md);
  });
});

// Before this, the exports wrote any block the sanitizer changed as an HTML paragraph. This release's 1.3.0 wrote everything as it was but
// cards, by this function (visuals.js, v1.3.0): the oracle for text with nothing the panel drops.
function v130(md) {
  let out = "", at = 0;
  markdown.walkTokens(markdown.lexer(md), token => {
    if (token.type !== "code" || (token.lang || "").split(/\s/)[0].toLowerCase() !== "visual" || !fenceClosed(token.raw)) return;
    const start = md.indexOf(token.raw, at), { card } = visualRead(token.text);
    if (start < 0 || !card) return;
    out += md.slice(at, start) + visualCardMarkdown(card) + "\n\n";
    at = start + token.raw.length + /^\n*/.exec(md.slice(start + token.raw.length))[0].length;
  });
  return out + md.slice(at);
}

test("the README, the card fixtures and the diagram fixtures export as they did, and the README's images and relative links become their text", async t => {
  const page = await panelWithTools(t);
  const fixtures = {};
  for (const f of readdirSync(join(ROOT, "tests/fixtures/visuals"))) fixtures["card " + f] = readFileSync(join(ROOT, "tests/fixtures/visuals", f), "utf8").replace(/\r\n/g, "\n");
  for (const f of readdirSync(join(ROOT, "tests/fixtures/diagrams"))) fixtures["diagram " + f] = "Drawn:\n\n```mermaid\n" + readFileSync(join(ROOT, "tests/fixtures/diagrams", f), "utf8").replace(/\r\n/g, "\n").trim() + "\n```\n";
  const readme = readFileSync(join(ROOT, "README.md"), "utf8").replace(/\r\n/g, "\n");
  const result = await page.evaluate(async ({ fixtures, readme, v130, readBack }) => {
    const old = new Function("return " + v130)(), read = new Function("return " + readBack)();
    const differ = Object.entries(fixtures).filter(([, md]) => visualMarkdown(md) !== old(md)).map(([name]) => name);
    // a README block has something the panel does not draw when a plain reading finds an image, a link or definition to other than a web
    // address, or raw HTML in it; every other block is in the export as written, in order
    const exported = visualMarkdown(readme), plain = new marked.Marked(), missing = [];
    let at = 0, dropping = 0;
    for (const block of plain.lexer(readme)) {
      let drops = false;
      plain.walkTokens([block], t => { drops ||= t.type === "image" || t.type === "html" || (["link", "def"].includes(t.type) && !/^https?:\/\//i.test(t.href)); });
      if (drops) { dropping++; continue; }
      const found = exported.indexOf(block.raw, at);
      if (found < 0) missing.push(block.raw.slice(0, 80)); else at = found + block.raw.length;
    }
    // what the panel draws of the export, less each image's "alt (address)" and each other link's " (address)", is what it draws of the
    // README
    const added = [], text = el => [...el.children].filter(c => "kwKey" in c).map(plainText).join(" ");
    plain.walkTokens(plain.lexer(readme), t => { if (t.type === "image") added.push(`${t.text} (${t.href})`); else if (t.type === "link" && !/^https?:\/\//i.test(t.href)) added.push(` (${t.href})`); });
    const before = mount(readme), after = mount(exported);
    await settle();
    const same = s => s.replace(/\s+/g, " ").trim(), shown = added.sort((a, b) => b.length - a.length).reduce((s, part) => s.split(part).join(""), text(after));
    const want = same(text(before)), got = same(shown), at0 = [...want].findIndex((c, i) => c !== got[i]);
    return { differ, count: Object.keys(fixtures).length, missing, dropping, text: at0 < 0 ? "same" : JSON.stringify([want.slice(at0 - 40, at0 + 60), got.slice(at0 - 40, at0 + 60)]), read: read(exported) };
  }, { fixtures, readme, v130: v130.toString(), readBack: readBack.toString() });
  assert.equal(result.count, 48);
  assert.deepEqual(result.differ, [], "fixtures export as in 1.3.0");
  assert.deepEqual(result.missing, [], `blocks with nothing to drop are as written (${result.dropping} blocks have something)`);
  assert.equal(result.text, "same", "the panel draws the same text of the export, but for alt texts and addresses");
  assert.deepEqual(result.read, { elements: [], handlers: [], links: [] });
});

// A footnote's references resolve by the answer's link definitions in the panel as in the export: a link to a web address is a link in
// both, one to a relative address in neither. A formula, a task box and a reference inside a footnote draw as they do in the answer.
test("a footnote draws its formula, its reference to another footnote and its links as the answer does, and its export resolves them the same way", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(async () => {
    const md = "Claim[^1] and[^3].\n\n[^1]: See [the site][s], $x^2$ and the next[^2].\n\n[^2]: Second note.\n\n[^3]: Also [local][r].\n\n[s]: https://example.test/s\n[r]: ./local.md";
    const el = mount(md);
    await settle();
    const items = [...el.querySelectorAll(".footnotes li")];
    const exported = visualMarkdown(md), doc = new DOMParser().parseFromString(new marked.Marked().parse(exported), "text/html");
    // a stream stopped with the footnote drawn: its formula is typeset once the stream has paused for a second
    const stopped = document.createElement("div");
    stopped.className = "markdown";
    document.getElementById("sumBody").append(stopped);
    renderInto(stopped, md, { streaming: true });
    await new Promise(r => setTimeout(r, 1300));
    return {
      stopped: stopped.querySelectorAll(".footnotes .katex").length,
      items: items.map(li => li.textContent.replace(/\s+/g, " ").trim()), privateUse: /[\uE000\uE001]/.test(el.textContent),
      typeset: items[0].querySelectorAll(".katex").length, ref: items[0].querySelector("sup.fn-ref a")?.getAttribute("href")?.replace(/^#kw\d+-/, "#"),
      panelLinks: items.map(li => [...li.querySelectorAll("a[href^='http']")].map(a => a.getAttribute("href"))),
      exportLinks: [...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href")), exported,
    };
  });
  assert.equal(result.privateUse, false);
  assert.equal(result.typeset, 1, "the formula is typeset");
  assert.equal(result.stopped, 1, "and in a stopped stream");
  assert.equal(result.ref, "#fn-2", "the reference inside the footnote is numbered and links to its footnote");
  assert.equal(result.items.length, 3, result.items.join(" | "));
  assert.deepEqual(result.panelLinks, [["https://example.test/s"], [], []]);
  assert.deepEqual(result.exportLinks, ["https://example.test/s"]);
  assert.match(result.exported, /\[\^3\]: Also local \(\.\/local\.md\)\./);
});

// A footnote of one word, a citation or a link reads to a plain Markdown reader as a link definition. Its address stays inside the
// document (no scheme), so it is written as the answer has it, as the panel draws it; one that names a script, however it is spelled,
// still goes, with its reference written as text.
test("a footnote of one word, a citation or a link is exported as written; one a plain reader would take for a script's address is not", async t => {
  const page = await panelWithTools(t);
  const honest = {
    word: "A claim[^m].\n\n[^m]: Ibid.\n",
    citation: "The kiln fires at cone 6[^1].\n\n[^1]: [S1]\n",
    link: "A submitted motion[^1].\n\n[^1]:  [https\\://parish.example/motions](https://parish.example/motions)\n",
    address: "A claim[^w].\n\n[^w]: https://example.test/source\n",
    sentence: "A claim[^s].\n\n[^s]: See the second chapter.\n",
  };
  const hostile = ["[^a]: javascript:alert(1)", "[^b]: java&#9;script:alert(2)", "[^c]: JaVaScRiPt&colon;alert(3)", "[^d]: data:text/html,<script>alert(4)</script>", "[^e]: file:///C:/Windows/win.ini", "[^f]: //attacker.example/x"];
  const result = await page.evaluate(([honest, hostile, readBack]) => {
    const read = new Function("return " + readBack)();
    return { honest: Object.fromEntries(Object.entries(honest).map(([name, md]) => [name, visualMarkdown(md) === md])),
      hostile: hostile.map(def => read(visualMarkdown(`Claim[^${def[2]}] and more.\n\n${def}\n`))) };
  }, [honest, hostile, readBack.toString()]);
  assert.deepEqual(result.honest, { word: true, citation: true, link: true, address: true, sentence: true });
  for (const [i, read] of result.hostile.entries()) assert.deepEqual(read, { elements: [], handlers: [], links: [] }, hostile[i]);
});

// HTML that a Markdown reader reads on to its closing (a <pre>, a comment, an instruction, CDATA) and that an answer leaves open, as one
// cut at its length limit does, would take everything after it in the file for HTML: the next answer's code, text written with
// backslashes before its < and >. The panel closes it where the answer ends, and so does the export: each answer is closed before the
// answers are joined, and what follows reads as Markdown.
test("an answer that leaves a raw HTML block open does not turn what follows it in an export into HTML", async t => {
  const page = await panelWithTools(t);
  const openers = { pre: "Here it is:\n\n<pre>\ncone 6\n", instruction: "<? a > b", comment: "<!-- a --!> b", cdata: "<![CDATA[ a > b", declaration: "<!doctype a\nb", style: "<style>\np { color: red }" };
  const next = "The tag `<img src=x onerror=alert(1)>` is dangerous, and so is \\<img src=y onerror=alert(2)\\>.\n\n```html\n<script>alert(3)</script>\n```";
  const result = await page.evaluate(async ([openers, next]) => {
    // read as one document by a reader that keeps raw HTML: every element that runs or loads, and every handler, wherever it stands
    // (code the reader escapes makes no element)
    const read = text => {
      const doc = new DOMParser().parseFromString(new marked.Marked().parse(text), "text/html");
      return { run: [...doc.querySelectorAll("script, img, iframe, style")].map(n => n.localName), handlers: [...doc.querySelectorAll("*")].flatMap(n => [...n.attributes].filter(a => /^on/i.test(a.name)).map(a => n.localName + "[" + a.name + "]")),
        nextIsMarkdown: [...doc.querySelectorAll("code")].some(code => code.textContent === "<img src=x onerror=alert(1)>") };
    };
    const out = {}, made = URL.createObjectURL, copy = window.copyText;
    for (const [name, answer] of Object.entries(openers)) {
      copyLog = [answer, next];
      workspace.sources = [{ id: "s", ref: "S1", title: "Kiln notes", url: "https://example.test/kiln", text: "x", status: "ready" }];
      let file, copied;
      URL.createObjectURL = blob => { file = blob; return made.call(URL, blob); };
      window.copyText = async text => { copied = text; };
      try { exportConversation(); document.getElementById("btnCopy").click(); } finally { URL.createObjectURL = made; window.copyText = copy; }
      out[name] = { file: read(await file.text()), copy: read(copied) };
    }
    return out;
  }, [openers, next]);
  const clean = { run: [], handlers: [], nextIsMarkdown: true };
  for (const [name, r] of Object.entries(result)) assert.deepEqual(r, { file: clean, copy: clean }, name);
});
