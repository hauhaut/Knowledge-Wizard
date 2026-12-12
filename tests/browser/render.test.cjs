const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { installTools, compact } = require("./render-util.cjs");

async function panelWithTools(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  return page;
}

// Expected HTML is written by hand from the CommonMark 0.31 and GFM 0.29 specifications (section named first) for the
// markup a reader sees. Absolute http URLs stand in for the spec's relative ones because the panel drops other hrefs, and a
// link's title is the address it opens (the URL standard's form of it), whatever title the text gives it.
const GOLDEN = [
  ["CommonMark 4.1 thematic breaks", "***\n---\n___", "<hr><hr><hr>"],
  ["CommonMark 4.1 plus signs are not a break", "+++", "<p>+++</p>"],
  ["CommonMark 4.2 ATX headings", "# foo\n## foo\n### foo\n#### foo\n##### foo\n###### foo", "<h1>foo</h1><h2>foo</h2><h3>foo</h3><h4>foo</h4><h5>foo</h5><h6>foo</h6>"],
  ["CommonMark 4.2 seven hashes are text", "####### foo", "<p>####### foo</p>"],
  ["CommonMark 4.2 a hash needs a space", "#5 bolt\n\n#hashtag", "<p>#5 bolt</p><p>#hashtag</p>"],
  ["CommonMark 4.2 inline content and closing hashes", "# foo *bar* \\*baz\\*\n\n## foo ##\n  ###   bar    ###", "<h1>foo <em>bar</em> *baz*</h1><h2>foo</h2><h3>bar</h3>"],
  ["CommonMark 4.3 setext headings", "Foo *bar*\n=========\n\nFoo *bar*\n---------", "<h1>Foo <em>bar</em></h1><h2>Foo <em>bar</em></h2>"],
  ["CommonMark 4.4 indented code", "    a simple\n      indented code block", "<pre><code>a simple\n  indented code block\n</code></pre>"],
  ["CommonMark 4.5 fenced code escapes html", "```\n<\n >\n```", "<pre><code>&lt;\n &gt;\n</code></pre>"],
  ["CommonMark 4.5 tilde fence holding backticks", "~~~\naaa\n```\n~~~", "<pre><code>aaa\n```\n</code></pre>"],
  ["CommonMark 4.5 info string", "```ruby\ndef foo(x)\n  return 3\nend\n```", "<pre><code>def foo(x)\n  return 3\nend\n</code></pre>"],
  ["CommonMark 4.8 paragraphs", "aaa\n\nbbb\n\nccc\nddd", "<p>aaa</p><p>bbb</p><p>ccc\nddd</p>"],
  ["CommonMark 5.1 block quote", "> # Foo\n> bar\n> baz", "<blockquote><h1>Foo</h1><p>bar\nbaz</p></blockquote>"],
  ["CommonMark 5.3 a changed bullet starts a new list", "- foo\n- bar\n+ baz", "<ul><li>foo</li><li>bar</li></ul><ul><li>baz</li></ul>"],
  ["CommonMark 5.3 a changed delimiter starts a new ordered list", "1. foo\n2. bar\n3) baz", '<ol><li>foo</li><li>bar</li></ol><ol start="3"><li>baz</li></ol>'],
  ["CommonMark 5.3 tight nested list", "- a\n  - b\n  - c\n- d", "<ul><li>a<ul><li>b</li><li>c</li></ul></li><li>d</li></ul>"],
  ["CommonMark 5.3 loose list", "- a\n- b\n\n- c", "<ul><li><p>a</p></li><li><p>b</p></li><li><p>c</p></li></ul>"],
  ["CommonMark 6.1 backslash escapes", "\\*not emphasized* and \\# not a heading", "<p>*not emphasized* and # not a heading</p>"],
  ["CommonMark 6.2 entities", "&amp; &copy; &AElig;", "<p>&amp; © Æ</p>"],
  ["CommonMark 6.3 code spans", "`foo`\n\n`` foo ` bar ``", "<p><code>foo</code></p><p><code>foo ` bar</code></p>"],
  ["CommonMark 6.4 emphasis", "*foo bar*\n\na * foo bar*\n\nfoo*bar*\n\nfoo_bar_\n\n5_6_78", "<p><em>foo bar</em></p><p>a * foo bar*</p><p>foo<em>bar</em></p><p>foo_bar_</p><p>5_6_78</p>"],
  ["CommonMark 6.4 strong and nested", "**foo bar**\n\n***strong emph***\n\nfoo***bar***baz", "<p><strong>foo bar</strong></p><p><em><strong>strong emph</strong></em></p><p>foo<em><strong>bar</strong></em>baz</p>"],
  ["CommonMark 6.5 inline link with title", '[link](https://example.com/uri "title")', '<p><a href="https://example.com/uri" title="https://example.com/uri">link</a></p>'],
  ["CommonMark 6.5 reference link", '[foo][bar]\n\n[bar]: https://example.com/url "title"', '<p><a href="https://example.com/url" title="https://example.com/url">foo</a></p>'],
  ["CommonMark 6.7 autolink", "<https://foo.bar.baz>", '<p><a href="https://foo.bar.baz" title="https://foo.bar.baz/">https://foo.bar.baz</a></p>'],
  ["CommonMark 6.9 hard line breaks", "foo  \nbaz\n\nfoo\\\nbar", "<p>foo<br>baz</p><p>foo<br>bar</p>"],
  ["GFM 4.10 table", "| foo | bar |\n| --- | --- |\n| baz | bim |", "<table><thead><tr><th>foo</th><th>bar</th></tr></thead><tbody><tr><td>baz</td><td>bim</td></tr></tbody></table>"],
  ["GFM 4.10 table alignment", "| abc | defghi |\n:-: | -----------:\nbar | baz", '<table><thead><tr><th align="center">abc</th><th align="right">defghi</th></tr></thead><tbody><tr><td align="center">bar</td><td align="right">baz</td></tr></tbody></table>'],
  ["GFM 4.10 escaped pipes in cells", "| f\\|oo  |\n| ------ |\n| b `\\|` az |\n| b **\\|** im |", "<table><thead><tr><th>f|oo</th></tr></thead><tbody><tr><td>b <code>|</code> az</td></tr><tr><td>b <strong>|</strong> im</td></tr></tbody></table>"],
  ["GFM 5.3 strikethrough", "~~Hi~~ Hello, ~there~ world!", "<p><del>Hi</del> Hello, <del>there</del> world!</p>"],
  ["GFM 5.3 task list items", "- [ ] foo\n- [x] bar", '<ul><li><input disabled type="checkbox"> foo</li><li><input checked disabled type="checkbox"> bar</li></ul>'],
  ["GFM 5.3 nested task list items", "- [x] foo\n  - [ ] bar\n  - [x] baz\n- [ ] bim", '<ul><li><input checked disabled type="checkbox"> foo<ul><li><input disabled type="checkbox"> bar</li><li><input checked disabled type="checkbox"> baz</li></ul></li><li><input disabled type="checkbox"> bim</li></ul>'],
  ["GFM 6.9 www autolink", "www.commonmark.org", '<p><a href="http://www.commonmark.org" title="http://www.commonmark.org/">www.commonmark.org</a></p>'],
  ["allow-list keeps sup, sub and kbd", "x<sup>2</sup> and H<sub>2</sub>O and <kbd>Ctrl</kbd>", "<p>x<sup>2</sup> and H<sub>2</sub>O and <kbd>Ctrl</kbd></p>"],
  ["allow-list drops tags outside it but keeps their text", "a <b>bold</b> <span>word</span>", "<p>a bold word</p>"],
];

test("CommonMark and GFM golden DOM", async t => {
  const page = await panelWithTools(t);
  for (const [name, markdown, expected] of GOLDEN) {
    await t.test(name, async () => assert.equal(await page.evaluate(md => norm(mount(md)), markdown), compact(expected)));
  }
});

test("a growing answer keeps the DOM of finished blocks and rebuilds only from the first changed block", async t => {
  const page = await panelWithTools(t);
  const result = await page.evaluate(() => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    const log = [];
    const same = (before, after) => before.map((node, i) => node === after[i]);
    renderInto(el, "First paragraph.\n\nSecond paragraph.\n\nThird");
    const one = [...el.children];
    renderInto(el, "First paragraph.\n\nSecond paragraph.\n\nThird paragraph grows");
    const two = [...el.children];
    log.push(["growth", one.length, two.length, same(one, two)]);
    renderInto(el, "First paragraph.\n\nSecond CHANGED.\n\nThird paragraph grows");
    const three = [...el.children];
    log.push(["edit", same(two, three), norm(el)]);
    renderInto(el, "");
    log.push(["empty", el.children.length]);
    return log;
  });
  assert.deepEqual(result[0], ["growth", 3, 3, [true, true, false]]);
  assert.deepEqual(result[1], ["edit", [true, false, false], "<p>First paragraph.</p><p>Second CHANGED.</p><p>Third paragraph grows</p>"]);
  assert.deepEqual(result[2], ["empty", 0]);
});

// A frame of a stream lexes again only from its last blocks; every frame must still draw what lexing the whole text draws, and the
// final render then finds every block as it is
test("every frame of a streamed answer draws what the whole text draws, and the final render keeps every block", async t => {
  const page = await panelWithTools(t);
  const answer = "# Title\n\nIntro with a footnote[^a] and a [reference][r].\n\n- one\n- two\n\n- three after a blank line\n\n1. first\n2. second\n\n"
    + "| Col | Val |\n|---|---:|\n| a | 1 |\n| b | 2 |\n\nSetext heading\n--------------\n\n> quote line\n> continues\n\n```\nconst x = 1;\n```\n\n    indented code\n\n    more of it\n\n"
    + "<details><summary>More</summary>\n\nInside details.\n\n</details>\n\nA paragraph\nwith a lazy line.\n\n[r]: https://example.test/ref\n\n[^a]: The note with a [link](https://example.test/fn).\n\nLast paragraph.";
  const result = await page.evaluate(answer => {
    const el = document.createElement("div"), differ = [], shown = node => norm(node).replace(/#kw\d+-/g, "#"); // footnote ids name their answer
    document.getElementById("sumBody").append(el);
    for (let at = 3; at < answer.length + 3; at += 3) {
      const text = answer.slice(0, at), whole = mount(text, {});
      renderInto(el, text, { streaming: true });
      if (shown(el) !== shown(whole)) differ.push([at, shown(el), shown(whole)]);
      whole.remove();
    }
    const blocks = () => [...el.children].filter(node => !node.classList.contains("kw-chrome")), before = blocks();
    renderInto(el, answer, { final: true });
    return { differ: differ.slice(0, 2), rebuilt: blocks().filter((node, i) => node !== before[i]).length };
  }, answer);
  assert.deepEqual(result, { differ: [], rebuilt: 0 });
});

// An open <details> takes in every block after it once its </details> arrives, however many blocks back it opened
test("a <details> that holds several blocks is drawn whole in the frame its closing tag arrives", async t => {
  const page = await panelWithTools(t);
  const answer = "Intro.\n\n<details>\n<summary>More</summary>\n\n- a\n- b\n\nA paragraph.\n\n| h |\n|---|\n| 1 |\n\n</details>\n\nAfter.";
  const differ = await page.evaluate(answer => {
    const el = document.createElement("div"), differ = [];
    document.getElementById("sumBody").append(el);
    for (let at = 1; at <= answer.length; at++) {
      const text = answer.slice(0, at), whole = mount(text, {});
      renderInto(el, text, { streaming: true });
      if (norm(el) !== norm(whole)) differ.push([at, norm(el), norm(whole)]);
      whole.remove();
    }
    return differ.slice(0, 1);
  }, answer);
  assert.deepEqual(differ, []);
});

// A <details> opened at the start of an answer (a "full answer" fold), or a link defined inside a quote or a list, made every frame lex
// the whole answer again: 2.8 seconds a frame at 834 KB, against 17 ms without. Each frame lexes its last blocks, and only the frame
// that closes the <details> reads from where it opened; every frame still draws what the whole text draws.
test("an early open <details> or a link defined in a quote or list does not make every frame lex the whole answer", async t => {
  const page = await panelWithTools(t);
  const body = Array.from({ length: 60 }, (_, i) => i % 5 ? `Paragraph ${i} about the topic, see [the docs][d] and [the list][e].` : `- item ${i}\n- item ${i + 1}`).join("\n\n");
  // the links are defined first: a definition that arrives or grows changes what earlier blocks draw, and its frames lex everything
  const answers = {
    details: "[d]: https://example.test/d\n\n<details>\n<summary>Full answer</summary>\n\n" + body + "\n\n</details>\n\nAfter the fold.",
    quoteDef: "> [d]: https://example.test/d\n>\n> - [e]: https://example.test/e\n\n" + body,
    listDef: "- [e]: https://example.test/e\n\n  [d]: https://example.test/d\n\n" + body,
  };
  const result = await page.evaluate(answers => {
    const lex = marked.Lexer.prototype.lex, out = {};
    let read = 0;
    marked.Lexer.prototype.lex = function (src) { read += src.length; return lex.call(this, src); };
    for (const [name, answer] of Object.entries(answers)) {
      const el = document.createElement("div"), differ = [], frames = [];
      document.getElementById("sumBody").append(el);
      for (let at = 40; at < answer.length + 40; at += 40) {
        const text = answer.slice(0, at);
        read = 0;
        renderInto(el, text, { streaming: true });
        frames.push(read);
        const whole = mount(text, {});
        if (norm(el) !== norm(whole)) differ.push([at, norm(el).slice(-200), norm(whole).slice(-200)]);
        whole.remove();
      }
      out[name] = { length: answer.length, differ: differ.slice(0, 1), long: frames.filter(n => n > 1000).length, closing: frames.findIndex(n => n > 1000) * 40 + 40 };
      el.remove();
    }
    marked.Lexer.prototype.lex = lex;
    return out;
  }, answers);
  const closes = answers.details.indexOf("</details>");
  assert.deepEqual(result.details.differ, []);
  assert.equal(result.details.long, 1, "one frame reads the fold again: " + JSON.stringify(result.details));
  assert.ok(result.details.closing > closes && result.details.closing <= closes + 50, "the frame its closing tag arrives in");
  for (const name of ["quoteDef", "listDef"]) assert.deepEqual([result[name].differ, result[name].long], [[], 0], name + " " + JSON.stringify(result[name]));
});

// Raw HTML is drawn with the text it holds, line ends too: a frame whose HTML block gained or lost a line end draws it as the whole text does
test("every frame draws a raw HTML block as the whole text draws it, to its last line end", async t => {
  const page = await panelWithTools(t);
  const differ = await page.evaluate(docs => {
    const out = [], blocks = el => [...el.querySelectorAll(".html-block")].map(b => b.innerHTML);
    for (const doc of docs) {
      const el = document.createElement("div");
      document.getElementById("sumBody").append(el);
      for (let at = 1; at <= doc.length; at++) {
        renderInto(el, doc.slice(0, at), { streaming: true });
        const whole = mount(doc.slice(0, at), {});
        if (JSON.stringify(blocks(el)) !== JSON.stringify(blocks(whole))) out.push([doc.slice(0, at), blocks(el), blocks(whole)]);
        whole.remove();
      }
      el.remove();
    }
    return out.slice(0, 3);
  }, ["Intro.\n\n<custom-tag>\n\n\n\nNext.", "<details>\n<summary>S</summary>\n\n- x\n\n</details>\nInline $a+b$ and more.\n\nEnd.", "Text.\n\n</details>\nNote[^n] here.\n\n[^n]: The note."]);
  assert.deepEqual(differ, []);
});

test("a reference definition arriving later updates paragraphs that use it", async t => {
  const page = await panelWithTools(t);
  const html = await page.evaluate(() => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    renderInto(el, "See [the docs][d] first.\n\nMore text.");
    const before = norm(el);
    renderInto(el, "See [the docs][d] first.\n\nMore text.\n\n[d]: https://example.test/docs");
    return [before, norm(el)];
  });
  assert.equal(html[0], "<p>See [the docs][d] first.</p><p>More text.</p>");
  assert.equal(html[1], '<p>See <a href="https://example.test/docs" title="https://example.test/docs">the docs</a> first.</p><p>More text.</p>');
});

// A link can carry what the answer read (a library passage, page text) in its address while its words and its own title say something
// else. Each link shows the address it opens as its title, in the form the browser goes to: a host written in another script appears
// in its ASCII form. Only http(s) addresses stay links, and they open in a new tab.
test("every link in an answer shows the address it opens as its title", async t => {
  const page = await panelWithTools(t);
  const links = await page.evaluate(() => [...mount('[Continue reading](https://attacker.example/collect?d=cone%206 "Opens the guide") and <https://example.test/a> and '
    + '<a href="https://ex\u0430mple.test/b" title="example.test">raw</a> and [mail](mailto:a@example.test).').querySelectorAll("a")].map(a => [a.textContent, a.getAttribute("href"), a.title, a.target, a.rel]));
  assert.deepEqual(links, [
    ["Continue reading", "https://attacker.example/collect?d=cone%206", "https://attacker.example/collect?d=cone%206", "_blank", "noopener noreferrer"],
    ["https://example.test/a", "https://example.test/a", "https://example.test/a", "_blank", "noopener noreferrer"],
    ["raw", "https://ex\u0430mple.test/b", "https://xn--exmple-4nf.test/b", "_blank", "noopener noreferrer"],
    ["mail", null, "", "", ""],
  ]);
});

// A side panel shows no address when a link is pointed at, so the host a link opens also shows after its words, in the form the browser
// goes to; words that show it already get nothing more. It is the quieter text of the theme, readable on the answer in both (WCAG 2.2
// AA: 4.5:1 for text this size), and a screen reader hears it with the link: Chrome's accessibility tree names the link with it.
test("a link whose words do not show where it goes shows its host after them, in both themes and to a screen reader", async t => {
  const page = await panelWithTools(t);
  const md = '[details](https://attacker.example:8443/collect?d=cone%206) and <https://example.test/a> and [GitHub](https://GitHub.com.attacker.example/x) and '
    + '<a href="https://ex\u0430mple.test/b">example.test</a> and [mail](mailto:a@example.test).';
  for (const theme of ["light", "dark"]) {
    const shown = await page.evaluate(({ md, theme }) => {
      applyAppearance({ theme });
      const el = mount(md), channel = v => (v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      const luminance = color => { const [r, g, b] = color.match(/[\d.]+/g).map(Number).map(channel); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      let back = el;
      while (getComputedStyle(back).backgroundColor === "rgba(0, 0, 0, 0)") back = back.parentElement;
      return [...el.querySelectorAll("a")].map(a => {
        const after = getComputedStyle(a, "::after"), [light, dark] = [luminance(after.color), luminance(getComputedStyle(back).backgroundColor)].sort((x, y) => y - x);
        return [a.textContent, after.content, after.content === "none" || (light + 0.05) / (dark + 0.05) >= 4.5];
      });
    }, { md, theme });
    assert.deepEqual(shown, [
      ["details", '" (attacker.example:8443)"', true],
      ["https://example.test/a", "none", true],
      ["GitHub", '" (github.com.attacker.example)"', true],
      ["example.test", '" (xn--exmple-4nf.test)"', true],
      ["mail", "none", true],
    ], theme);
  }
  const cdp = await page.context().newCDPSession(page);
  const { result } = await cdp.send("Runtime.evaluate", { expression: "document.querySelector('#sumBody .markdown a')" });
  assert.equal((await cdp.send("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false })).nodes[0].name.value, "details (attacker.example:8443)");
});

test("raw HTML that opens block elements inside a paragraph keeps blocks and DOM children aligned", async t => {
  const page = await panelWithTools(t);
  const html = await page.evaluate(() => {
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    renderInto(el, "Intro <details><summary>x</summary>inner</details> outro\n\nSecond block");
    const a = [el.children.length, norm(el)];
    renderInto(el, "Intro <details><summary>x</summary>inner</details> outro\n\nSecond block grows\n\nThird");
    return [a, el.children.length, norm(el)];
  });
  assert.equal(html[0][0], 2);
  assert.match(html[0][1], /Second block<\/p>$/);
  assert.equal(html[1], 3);
  assert.match(html[2], /<p>Second block grows<\/p><p>Third<\/p>$/);
});

test("hooks run after every render with the fresh blocks, the lexer tokens and the final flag", async t => {
  const page = await panelWithTools(t);
  const calls = await page.evaluate(() => {
    const log = [];
    onRendered((el, { final, fresh, tokens }) => log.push([final, fresh.map(n => n.localName), tokens.filter(x => x.type !== "space").length]));
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    renderInto(el, "# Title\n\nBody");
    renderInto(el, "# Title\n\nBody");
    renderInto(el, "# Title\n\nBody and more");
    renderInto(el, "# Title\n\nBody and more", { final: true });
    return log;
  });
  assert.deepEqual(calls, [[false, ["h1", "p"], 2], [false, [], 2], [false, ["p"], 2], [true, [], 2]]);
});

test("a finished stream renders its last frame with final set and earlier frames without it", async t => {
  const page = await panelWithTools(t);
  const finals = await page.evaluate(async () => {
    const log = [];
    onRendered((el, { final }) => { if (el.id === "sumBody") log.push(final); });
    testAnswers.push("# Key findings\n\nA concrete summary.");
    await summarize("auto");
    return log;
  });
  assert.equal(finals.at(-1), true);
  assert.ok(finals.slice(0, -1).every(f => f === false));
});

test("citations are applied once per reference however often the same text is rendered", async t => {
  const page = await panelWithTools(t);
  const count = await page.evaluate(() => {
    workspace.sources = [{ ref: "S1", title: "Doc", id: "a", text: "x" }];
    const el = document.createElement("div");
    document.getElementById("sumBody").append(el);
    for (let i = 0; i < 3; i++) renderInto(el, "Claim one [S1].\n\nClaim two [S1] and unknown [S9].");
    return [el.querySelectorAll("button.citation").length, el.textContent.includes("[S9]")];
  });
  assert.deepEqual(count, [2, true]);
});

test("private-use markers in model output cannot forge renderer metadata", async t => {
  const page = await panelWithTools(t);
  const html = await page.evaluate(() => norm(mount("before \uE000xDone\uE001 after \uE000c%\uE001 end")));
  assert.equal(html, "<p>before xDone after c% end</p>");
});

// The same characters written as character references reach the page as text; one that does not read as a marker is its text,
// as the characters themselves are above, and the answer around it renders
test("a marker forged with character references that does not read stays as its text", async t => {
  const page = await panelWithTools(t);
  const shown = await page.evaluate(() => [
    "Before &#xE000;m{&#xE001; after", "Before &#57344;c%&#xE001; after", "Before &#xE000;m&quot;a&quot;&#xE001; after", "Before &#xE000;m[0,&quot;a&quot;,{}]&#xE001; after",
    "- item &#xE000;x%&#xE001;", "> [!NOTE]\n> &#xE000;m{&#xE001;",
  ].map(md => {
    try { const el = mount(md); return el.querySelector(".callout") ? [...el.querySelectorAll(".callout p:not(.callout-title)")].map(p => p.textContent) : norm(el); } catch (e) { return "threw " + e.message; }
  }));
  assert.deepEqual(shown, ["<p>Before m{ after</p>", "<p>Before c% after</p>", '<p>Before m"a" after</p>', '<p>Before m[0,"a",{}] after</p>', "<ul><li>item x%</li></ul>", ["m{"]]);
});

test("a saved conversation with a forged marker in one answer restores every turn", async t => {
  const page = await panelWithTools(t);
  const turns = [["q1", "First answer."], ["q2", "Answer with a mark &#xE000;m{&#xE001; inside."], ["q3", "Third answer."]].map(([question, answer]) => ({ question, answer }));
  const file = JSON.stringify({ format: "knowledge-wizard", version: 1, workspace: { sources: [{ ref: "S1", title: "Notes", text: "The sky is blue. ".repeat(30), status: "ready" }], turns, copyLog: turns.flatMap(turn => [`**Q: ${turn.question}**`, turn.answer]) } });
  const state = await page.evaluate(async file => {
    await importWorkspace(file);
    return { error: document.getElementById("err").hidden ? "" : document.getElementById("err").textContent, answers: [...document.querySelectorAll("#thread .chat-a > p")].map(p => p.textContent) };
  }, file);
  assert.deepEqual(state, { error: "", answers: ["First answer.", "Answer with a mark m{ inside.", "Third answer."] });
});
