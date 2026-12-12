const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const vm = require("node:vm");

// render.js and math.js only need marked at load time, so the lexer rules can be tested without a DOM
const src = require("../src.cjs");
const ctx = vm.createContext({ marked: require("../../vendor/marked.umd.js"), DOMPurify: { sanitize: html => html } });
for (const file of ["render.js", "math.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });

function formulas(source) {
  const found = [];
  const tokens = vm.runInContext("markdown", ctx).lexer(source);
  vm.runInContext("markdown", ctx).walkTokens(tokens, t => { if (t.type === "math" || t.type === "mathBlock") found.push({ tex: t.tex, display: t.display }); });
  return found;
}

// Delimiter rules: pandoc manual, "Math" > extension tex_math_dollars. The opening $ needs a non-space to its right,
// the closing $ a non-space to its left and no digit after it, and \$ is a literal dollar.
for (const [name, source, expected] of [
  ["the manual's own example of prices", "$20,000 and $30,000", []],
  ["two prices in a sentence", "$5 and $10", []],
  ["a price range", "It costs between $5 and $10 per seat.", []],
  ["a price then a formula", "Pay $5, then solve $x+1$.", [{ tex: "x+1", display: false }]],
  ["escaped dollars", "costs \\$5 and \\$10", []],
  ["a plain inline formula", "so $x$ holds", [{ tex: "x", display: false }]],
  ["space after the opening dollar", "$ x$", []],
  ["space before the closing dollar", "$x $", []],
  ["a digit right after the closing dollar", "$x$5", []],
  ["punctuation after the closing dollar", "if $x$.", [{ tex: "x", display: false }]],
  ["two formulas in a line", "$a$ and $b$", [{ tex: "a", display: false }, { tex: "b", display: false }]],
  ["a formula spanning a line break", "$a +\nb$", [{ tex: "a +\nb", display: false }]],
  ["a formula cannot span a blank line", "$a\n\nb$", []],
  ["a lone opening dollar while streaming", "The value is $x^2", []],
  ["escaped parentheses form", "so \\(x^2\\) holds", [{ tex: "x^2", display: false }]],
  ["unfinished parentheses form", "so \\(x^2 holds", []],
  ["inline display with double dollars", "so $$x^2$$ holds", [{ tex: "x^2", display: true }]],
  ["inline display with brackets", "so \\[x^2\\] holds", [{ tex: "x^2", display: true }]],
  ["display block on its own lines", "$$\nE = mc^2\n$$", [{ tex: "\nE = mc^2\n", display: true }]],
  ["display block on one line", "$$E = mc^2$$", [{ tex: "E = mc^2", display: true }]],
  ["bracket display block", "\\[\n\\int_0^1 x\\,dx\n\\]", [{ tex: "\n\\int_0^1 x\\,dx\n", display: true }]],
  ["unfinished display block while streaming", "$$\nE = mc", []],
  ["display block interrupting a paragraph", "Energy is:\n$$\nE = mc^2\n$$\nand so on", [{ tex: "\nE = mc^2\n", display: true }]],
  ["display block cannot hold a blank line", "$$\na\n\nb\n$$", []],
  ["code span", "write `$x$` literally", []],
  ["fenced code", "```\n$x$ and $$y$$\n```", []],
  ["indented code", "    $x$", []],
  ["inside a list item", "- the value $x$\n- and $y$", [{ tex: "x", display: false }, { tex: "y", display: false }]],
  ["inside a block quote", "> $$\n> x\n> $$", [{ tex: "\nx\n", display: true }]],
  ["inside a heading", "# Energy $E=mc^2$", [{ tex: "E=mc^2", display: false }]],
  ["inside link text", "[the $x$ case](https://example.test)", [{ tex: "x", display: false }]],
  ["inside a table cell", "| f |\n|---|\n| $x_1$ |", [{ tex: "x_1", display: false }]],
  ["emphasis markers inside a formula are not markdown", "$a_1 * b_2 * c$", [{ tex: "a_1 * b_2 * c", display: false }]],
  ["an escaped dollar does not close a formula", "$a\\$ and $b$", [{ tex: "b", display: false }]],
]) test("math delimiters: " + name, () => assert.deepEqual(formulas(source), expected));
