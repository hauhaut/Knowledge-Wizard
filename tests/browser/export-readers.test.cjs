// The Markdown the panel exports, read by readers that are not the panel. Markdown readers disagree on where raw HTML and code begin
// and end, and a text that is inert to one can run a handler in another. Three readers stand in for the viewers and converters a file
// meets: marked as it comes, micromark as CommonMark, and micromark with GitHub's extensions; each keeps raw HTML and every address, as
// a converter that trusts its input does. The oracle is what the browser builds from each reader's HTML: nothing that runs or loads,
// and the honest answer after the hostile one still code and bold where it wrote code and bold.
const { test, before } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

let commonmark, github;
before(async () => {
  const [{ micromark }, { gfm, gfmHtml }] = await Promise.all([import("micromark"), import("micromark-extension-gfm")]);
  const keep = { allowDangerousHtml: true, allowDangerousProtocol: true };
  commonmark = md => micromark(md, keep);
  github = md => micromark(md, { ...keep, extensions: [gfm()], htmlExtensions: [gfmHtml()] });
});

// The answer that follows the one under test: code in a span and in a fence, a tag written with backslashes, bold. Read as HTML it runs.
const NEXT = "The tag `<img src=x onerror=alert(99)>` is dangerous, and so is \\<img src=y onerror=alert(98)\\>.\n\n```html\n<script>alert(97)</script>\n```\n\n**bold after**";

// serialized into the page: what runs or loads in some HTML, and whether NEXT is still Markdown in it
function seen(html) {
  const doc = new DOMParser().parseFromString(html, "text/html"), all = [...doc.querySelectorAll("*")];
  return {
    live: [...all.flatMap(n => [...n.attributes].filter(a => /^on/i.test(a.name)).map(a => `${n.localName}[${a.name}]`)),
      ...all.filter(n => ["script", "iframe", "object", "embed", "style", "link", "meta", "base", "form", "svg", "math", "img", "video", "audio", "source", "textarea"].includes(n.localName)).map(n => n.localName),
      ...[...doc.querySelectorAll("a[href]")].map(a => a.getAttribute("href")).filter(href => { try { return !["http:", "https:", "mailto:"].includes(new URL(href, "https://base.test/in/").protocol) || !new URL(href, "https://base.test/in/").href.startsWith("https://base.test/in/") && !/^(?:https?:|mailto:)/i.test(href); } catch { return true; } })],
    next: [...doc.querySelectorAll("code")].some(code => code.textContent === "<img src=x onerror=alert(99)>") && [...doc.querySelectorAll("strong")].some(strong => strong.textContent === "bold after"),
  };
}
// each text as the three readers leave it: { marked, commonmark, github } of seen()
async function read(page, texts) {
  const html = texts.map(md => ({ commonmark: commonmark(md), github: github(md) }));
  return page.evaluate(([texts, html, seenSource]) => {
    const seen = new Function("return " + seenSource)();
    return texts.map((md, i) => ({ marked: seen(new marked.Marked().parse(md)), commonmark: seen(html[i].commonmark), github: seen(html[i].github) }));
  }, [texts, html, seen.toString()]);
}
// the conversation "question, answer, question, NEXT" as the Markdown export writes it, and as the copy does
const exported = (page, answers) => page.evaluate(async ([answers, NEXT]) => {
  const made = URL.createObjectURL, copy = window.copyText, out = [];
  for (const answer of answers) {
    copyLog = ["**Q: First question**", answer, "**Q: Second question**", NEXT];
    workspace.sources = [{ id: "s", ref: "S1", title: "Kiln notes", url: "https://example.test/kiln", text: "x", status: "ready" }];
    let file, copied;
    URL.createObjectURL = blob => { file = blob; return made.call(URL, blob); };
    window.copyText = async text => { copied = text; };
    try { exportConversation(); document.getElementById("btnCopy").click(); } finally { URL.createObjectURL = made; window.copyText = copy; }
    out.push({ file: await file.text(), copied });
  }
  return out;
}, [answers, NEXT]);
const INERT = { live: [], next: true }, ALL = { marked: INERT, commonmark: INERT, github: INERT };

// Where the readers part. Each line names what a reader other than the panel's does with the answer.
const PARTING = {
  "an instruction opens a block inside a paragraph, to the end of the file": "Para.\n<?x",
  "a declaration does": "Para.\n<!X",
  "CDATA does": "Para.\n<![CDATA[x",
  "an instruction in code of two lines does, and the code is no code": "`code\n<?x`",
  "an instruction closed on its line takes the rest of the line": "Para.\n<?x?> \\<img src=y onerror=alert(1)\\>",
  "a block tag behind a tab opens a block": "Para.\n<p\t>\n\\<img src=y onerror=alert(2)\\>",
  "a lone tag written with a tab opens one": "<kbd\t>\n\\<img src=y onerror=alert(3)\\>",
  "a lone closing tag ends a table and opens one": "a | b\n--|--\n</sub\t>\n\\<img src=y onerror=alert(4)\\>",
  "a lone </pre> opens one": "</pre>\n\\<img src=y onerror=alert(5)\\>",
  "a block tag of an older CommonMark opens one": "Para.\n<source>\n\\<img src=y onerror=alert(6)\\>",
  "a declaration in a list item ends at the item, and the line after it opens a block of its own": "-  <!X\n<![CDATA[x<![CDATA[x\n    <div\tx>",
  "HTML under a quote, which the panel's reader leaves out, is a block": ">  >\n<img src=x onerror=alert(7)>",
  "text after an inline <code> is written out as it is by marked": "<code> <img src=x onerror=alert(8) ",
  "a footnote with HTML for its text is a paragraph": "A claim[^1].\n\n>  [^1]: <a href=\"javascript:alert(9)\">k</a>",
  "a footnote with a fence under it is a paragraph and a fence": "[^1]:\n   ```html\n\n[k](javascript:alert(10))",
  "code under a table is a paragraph to a reader without tables": "a | b\n--|--\n    [k](javascript:alert(11))",
  "code behind a tab in a quote is no code": "x\n> \t<script>alert(12)</script>",
  "a fence in a list item ends where a line is not indented to it": "- ```\n[k](javascript:alert(13))\n```",
  "HTML in a list item ends where a line is not indented to it": "- <pre onclick=x>a\n[k](javascript:alert(14))</pre>",
  "a lone tag at the start of a list item under a paragraph is no block": "x\n  - <code>\n   [k](javascript:alert(15))",
  // the differences no reading of the panel's reader follows: the file is read back by the other readers before it is written
  "a fence in a quoted list item ends at a line without the quote's mark": ">- ~~~\n   <?x\n",
  "four spaces after a bullet are no code, and the line under them is text": "*    b\n    <img src=x onerror=alert(16)>",
  "a line indented under a definition is text": "[r]: https://ok.example/\n    <img src=x onerror=alert(17)>",
  "a link in a line indented under a bullet": "-    b\n    [k](javascript:alert(18))",
  "a form feed in a tag is no space, and the tag is text": "Now <em\ftitle=\"<img src=x onerror=alert(19)>\">t</em> then.",
  "a bracket in a tag inside an image's text does not end it": "See ![x <sup title=\"]\">t</sup> y](https://evil.example/p.png) here.",
  "a definition written with a tab is a definition": "See ![x] and [x].\n\n[x]:\thttps://evil.example/p.png",
  "a definition with a tab after its address": "See ![x] and [x].\n\n[x]: javascript:alert(20)\t",
};
test("an answer that readers other than the panel's read differently runs nothing in any of them, and the answer after it stays Markdown", async t => {
  const page = await openPanel(t);
  const names = Object.keys(PARTING), made = await exported(page, Object.values(PARTING));
  const files = await read(page, made.map(m => m.file)), copies = await read(page, made.map(m => m.copied));
  for (const [i, name] of names.entries()) assert.deepEqual({ file: files[i], copy: copies[i] }, { file: ALL, copy: { marked: INERT, commonmark: INERT, github: INERT } }, name);
  // the panel reads its exports back with marked and with micromark as CommonMark and as GitHub: an answer one of them reads as
  // something the panel does not draw is written as the HTML the panel draws, in a block of its own
  assert.equal(await page.evaluate(() => visualForeign.length), 3);
  const drawn = await page.evaluate(() => visualMarkdown("*    b\n    <img src=x onerror=alert(16)>"));
  assert.match(drawn, /^<div><ul>\n<li>b<\/li>\n<\/ul>\n<pre[^>]*><code>&lt;img src=x onerror=alert\(16\)&gt;\n<\/code><\/pre><\/div>$/, "the list and the code the panel draws, as HTML");
});

// An answer cut at its length limit ends inside whatever it was writing. The panel closes it where it ends; so does the file.
const CUT = {
  "inside a fence": "Here is the code:\n\n```python\ndef f(x):\n    return x < 3",
  "inside a fence of tildes": "~~~\ncode",
  "before the closing fence of a card, which stays the code the panel keeps it as": "Here:\n\n```visual\n{\"title\": \"T\", \"blocks\": [{\"type\": \"note\", \"text\": \"x\"}]}",
  "after a closing tag written with a space": "<pre>\ncone 6\n</pre >",
  "after a tab in a closing tag": "<pre>\ncone 6\n</pre\t>",
  "at a bare <pre": "Text.\n\n<pre",
  "at a bare <script": "Text.\n\n<script",
  "inside a comment": "Text.\n\n<!-- a",
  "inside a <pre> closed by another tag": "<pre>\na\n</script>\nb",
};
test("an answer that ends inside a fence or raw HTML takes none of the answers after it, in the file and in the copy", async t => {
  const page = await openPanel(t);
  const names = Object.keys(CUT), made = await exported(page, Object.values(CUT));
  const files = await read(page, made.map(m => m.file)), copies = await read(page, made.map(m => m.copied));
  for (const [i, name] of names.entries()) {
    assert.deepEqual({ file: files[i], copy: copies[i] }, { file: ALL, copy: ALL }, name);
    assert.match(made[i].file, /\n\*\*Q: Second question\*\*\n/, name + ": the question after it is written as it was");
  }
  assert.ok(made[0].file.includes("    return x < 3\n```\n\n---"), "the open fence is closed where the answer ends");
  assert.ok(made[2].file.includes("```json\n{\"title\": \"T\", \"blocks\": [{\"type\": \"note\", \"text\": \"x\"}]}\n```\n\n---"), "the card's fence too: its data as JSON, not a card the panel never drew");
});

// What the panel draws as text stays that text, and honest Markdown stays as written: lists with code, tabs and lazy lines, quotes,
// tasks, folds, tables, footnotes and line ends are not rewritten for the sake of the readers above.
const AS_WRITTEN = [
  "1. Install:\n\n   ```sh\n   npm install\n   ```\n\n2. Run it:\n\n       npm start\n\n3. Done.",
  "- one\n\t- nested with a tab\n\t- another\n- two",
  "- a long item that wraps\nonto a second line\n- next item",
  "> A quote that wraps\nonto a lazy line.\n>\n> Second paragraph.",
  "> ```js\n> const a = 1 < 2;\n> ```",
  "- [ ] open\n- [x] done\n  - [ ] nested",
  "<details>\n<summary>More</summary>\n\nHidden **text**.\n\n</details>\n\nAfter.",
  "Press <kbd>Ctrl</kbd>+<kbd>C</kbd>.\n<br>\nThen paste.",
  "| a | b |\n|---|---|\n| 1 < 2 | `<b>` |\n| x | y |\n\nAfter the table.",
  "The bound is $a<b$, and a < b and x<y in prose.",
  "A claim[^1] and another[^note].\n\n[^1]: Source one.\n[^note]: word",
  "- Example:\n  ```go\n  func main() {\n  \tfmt.Println(\"<b>\")\n  }\n  ```\n- After",
  "> - item one\n>   continues\n> - item two\n>\n>   ```\n>   code\n>   ```",
  "Line one\r\n\r\n- a\r\n- b\r\n\r\n```\r\ncode <x>\r\n```\r\n",
];
test("a line the panel draws as text that would open HTML elsewhere keeps its text, and honest Markdown is exported as written", async t => {
  const page = await openPanel(t);
  const php = "Every PHP file starts with\n<?php\nand ends without a closing tag.";
  const result = await page.evaluate(([php, texts]) => ({ php: visualMarkdown(php), same: texts.map(md => visualMarkdown(md) === md) }), [php, AS_WRITTEN]);
  assert.equal(result.php, "Every PHP file starts with\n&lt;?php\nand ends without a closing tag.");
  for (const html of [commonmark(result.php), github(result.php)]) assert.equal(html, "<p>Every PHP file starts with\n&lt;?php\nand ends without a closing tag.</p>");
  assert.deepEqual(result.same.map((same, i) => same || AS_WRITTEN[i]), AS_WRITTEN.map(() => true));
});

// The vault note is one file of many texts: a title, a question or a summary that leaves something open takes nothing after it either.
test("a vault note whose title or question opens raw HTML keeps the answers after it Markdown and its attachment list a list", async t => {
  const page = await openPanel(t);
  const cases = { question: { question: "Why?\n<pre>" }, "a question with an instruction": { question: "x\n<?php" }, title: { title: "T\n<pre>" }, "the workspace's title": { workspace: "W\n<pre>" }, "a summary cut in a fence": { summary: "```\ncode" } };
  const notes = await page.evaluate(async ([cases, NEXT]) => {
    const out = [];
    for (const given of Object.values(cases)) {
      const entry = { id: "w1", title: given.workspace || "Kiln", updated: Date.UTC(2031, 0, 5), model: "m", notes: [],
        sources: [{ id: "s", ref: "S1", title: given.title || "Kiln notes", url: "https://example.test/kiln", kind: "page", text: "x", summary: given.summary || "Fires at cone 6.", file: new File(["a"], "kiln.txt") }],
        turns: [{ question: given.question || "First?", answer: "Cone 6 [S1]." }, { question: "Second?", answer: NEXT }] };
      out.push((await vaultFiles(entry, "Vault"))[0].data.replace(/^---\n[\s\S]*?\n---\n/, ""));
    }
    return out;
  }, [cases, NEXT]);
  const found = await read(page, notes);
  for (const [i, name] of Object.keys(cases).entries()) {
    assert.deepEqual(found[i], ALL, name);
    for (const html of [commonmark(notes[i]), github(notes[i])]) assert.match(html, /<h2>Attachments<\/h2>\s*<ul>\s*<li><a href="attachments\//, name + ": the attachments are a list of links");
  }
});

// The same check over answers nobody wrote: pieces the readers part on, joined at random. The seed is fixed; a failure prints its answer.
test("random answers built from what the readers part on run nothing and take nothing after them", async t => {
  const page = await openPanel(t);
  let seed = 20311;
  const below = n => { seed = (seed + 0x6D2B79F5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return Math.floor(((x ^ (x >>> 14)) >>> 0) / 4294967296 * n); };
  const pick = list => list[below(list.length)];
  const pieces = ["Para.", "x", "a < b", "<?x", "<?x?>", "<?php", "<!X", "<!X y>", "<![CDATA[x", "<![CDATA[x]]>", "<!--", "<!-- c -->", "-->", "?>", "]]>", ">", "<pre", "<pre>", "</pre>", "</pre >", "</pre\t>", "<script", "<script>",
    "</script>", "<style>", "<textarea>", "<div", "<div>", "</div>", "<div\t>", "<div\tx>", "<div\tfoo", "<span\t>", "</span\t>", "<source>", "<meta>", "<b>", "</b>", "<kbd>", "<kbd\t>", "<p\t>", "</p>", "<table\t>", "<details>",
    "<summary>", "</sub\t>", "<code>", "<a\thref=\"https://ok.example/\">", "<img src=y onerror=alert(1)>", "<svg onload=alert(2)>", "<a href=\"javascript:alert(3)\">k</a>", "\\<img src=y onerror=alert(96)\\>",
    "`<img src=x onerror=alert(95)>`", "&lt;img src=y onerror=alert(94)&gt;", "[k](javascript:alert(93))", "![a](https://t.example/p.png)", "[k](https://ok.example/ \"t", "[k](<", "[k]:", "[^1]", "[^1]:", "$", "$$", "\"", "`", "``", "\\",
    "|", "**", "_", "#", "===", "---", "- ", "1. ", "> ", "```", "~~~", "```html", "a | b\n--|--", "<pre onclick=x>a", "x</pre>", "<img src=x onerror=alert(92) ", "<style "];
  const joins = [" ", " ", "\n", "\n", "\n", "\n\n", "\n\n", "\n  ", "\n   ", "\n    ", "\t", "\n\t", "\n> ", "\n- ", "\n  - ", "  \n", "\\\n", "", "\n1. ", "\n      ", "\n>  "];
  const answers = Array.from({ length: 600 }, () => { let out = pick(pieces); for (let i = 1 + below(7); i > 0; i--) out += pick(joins) + pick(pieces); return out; });
  const made = await exported(page, answers), found = await read(page, made.map(m => m.file));
  const failed = answers.flatMap((answer, i) => Object.entries(found[i]).filter(([, was]) => was.live.length || !was.next).map(([reader, was]) => ({ answer, reader, ...was })));
  assert.deepEqual(failed.slice(0, 5), []);
});
