const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const src = require("../src.cjs");
const vm = require("node:vm");

// prompts.js alone, in a context with no page, no chrome and no storage: the background script loads it the same way
const ctx = vm.createContext({ URL, crypto: require("node:crypto").webcrypto, JSON });
vm.runInContext(readFileSync(src("prompts.js"), "utf8") + "\nglobalThis.api = { PROMPT_PLACES, BUILTIN_PROMPTS, promptLibrary, promptsToStore, checkPrompt, sitePattern, siteMatches, promptsHere, expandTemplate, exportPrompts, importPrompts };", ctx, { filename: "prompts.js" });
const api = vm.runInContext("api", ctx);
const plain = value => JSON.parse(JSON.stringify(value));

// The built-ins, in their order: Explain visually first
const NAMES = ["Explain visually", "Explain simply", "Key takeaways", "Summarize a paper", "Review a contract", "Critique", "Steelman", "Fact-check claims", "Action items", "Translate", "Rewrite", "Compare as table", "Timeline", "FAQ", "Glossary", "Briefing doc", "Study guide", "Pros and cons", "Slide outline", "Flashcards", "Quiz", "Mind map", "Extract data"];

test("the library ships its built-ins in order, each with a trigger of its own and a template that uses only the template placeholders", () => {
  const library = plain(api.promptLibrary());
  assert.deepEqual(library.map(p => p.name), NAMES);
  assert.equal(new Set(library.map(p => p.id)).size, library.length);
  assert.equal(new Set(library.map(p => p.trigger)).size, library.length);
  for (const p of library) {
    assert.match(p.trigger, /^[a-z0-9-]{1,24}$/, p.id);
    assert.ok(p.placements.includes("slash"), p.id + " is in the / menu");
    assert.ok(p.placements.every(place => api.PROMPT_PLACES.includes(place)), p.id);
    const names = [...p.template.matchAll(/\{\{(\w+)\}\}/g)].map(m => m[1]);
    assert.ok(names.every(name => ["selection", "page", "sources", "input", "language", "date"].includes(name)), p.id + " uses " + names);
    assert.ok(p.builtin, p.id);
  }
});

// 1.1 spelled out a diagram, a card and a chart, and a model then drew the same three whatever the source held (tests/live/quality.cjs)
test("Explain visually says what to show and leaves the form to the model, and is the first chip", () => {
  const [visual] = api.promptLibrary();
  assert.equal(visual.id, "visual");
  assert.match(visual.template, /^Explain \{\{sources\}\} visually\. Draw what they hold in the form that fits it best, and add a second or third drawing only for something the first cannot show\./);
  for (const form of ["```", "mermaid", "flowchart", "mindmap", "stats", "bars", "tiles", "pie", "xychart", "table"]) assert.ok(!visual.template.includes(form), form);
  assert.ok(visual.placements.includes("chip"));
});

// Papers and contracts cannot be told from where they came from, so the person names them: /paper and /contract carry the sentences
// of the summary focus table, word for word, and end in the Focus line every template ends in
test("Summarize a paper and Review a contract ask for what a paper and a contract hold, from the / menu", () => {
  const library = plain(api.promptLibrary()), paper = library.find(p => p.id === "paper"), contract = library.find(p => p.id === "contract");
  assert.deepEqual([paper.name, paper.trigger, paper.placements, paper.length], ["Summarize a paper", "paper", ["slash"], ""]);
  assert.deepEqual([contract.name, contract.trigger, contract.placements, contract.length], ["Review a contract", "contract", ["slash"], ""]);
  assert.ok(paper.template.includes(" Give the question, the method, the main results with their numbers, and the limitations the authors state."), paper.template);
  assert.ok(contract.template.includes(" List the parties, the term, what each party must do and pay, termination, liability limits, renewal and notice dates, and anything unusual, each with its citation. Do not give legal advice."), contract.template);
  for (const p of [paper, contract]) assert.ok(p.template.startsWith(p.id === "paper" ? "Summarize the paper in {{sources}}." : "Review the contract in {{sources}}.") && p.template.endsWith("\n\nFocus: {{selection}} {{input}}"), p.id);
});

test("a template fills its placeholders in one pass and puts the caret where {{input}} was", () => {
  const expand = (template, values) => plain(api.expandTemplate(template, values));
  assert.deepEqual(expand("Translate into {{language}}:\n\n{{selection}}", { language: "French", selection: "Hello", input: "" }), { text: "Translate into French:\n\nHello", caret: "Translate into French:\n\nHello".length });
  // the caret sits after what was typed, in the middle of the text
  assert.deepEqual(expand("Language: {{input}}\nText: {{selection}}", { input: "French", selection: "Hi" }), { text: "Language: French\nText: Hi", caret: "Language: French".length });
  // nothing typed: the caret is where the input will go
  assert.deepEqual(expand("Language: {{input}}\nText: {{selection}}", { input: "", selection: "" }), { text: "Language: \nText: ", caret: "Language: ".length });
  // a template without {{input}} takes what was typed after a blank line
  assert.deepEqual(expand("List the risks.", { input: "in the budget" }), { text: "List the risks.\n\nin the budget", caret: "List the risks.\n\nin the budget".length });
  // a name nobody defines stays as written; a value is never read as a placeholder or as a replacement pattern
  assert.equal(expand("{{nope}} {{selection}}", { selection: "{{input}} $& $1" }).text, "{{nope}} {{input}} $& $1");
  // so does a name every object answers to by inheritance, which once put a native function's source text into the request
  assert.equal(expand("{{constructor}} {{__proto__}} {{toString}} {{hasOwnProperty}} {{valueOf}} {{isPrototypeOf}} {{language}}", { language: "French", input: "" }).text,
    "{{constructor}} {{__proto__}} {{toString}} {{hasOwnProperty}} {{valueOf}} {{isPrototypeOf}} French");
});

test("the stored list holds only what differs from the built-ins, and a stored record overrides its built-in by id", () => {
  assert.deepEqual(plain(api.promptsToStore(api.promptLibrary())), []);
  const edited = { ...plain(api.BUILTIN_PROMPTS[0]), name: "See it", sites: ["*.wikipedia.org"] };
  const mine = { id: "p-1", name: "Mine", trigger: "mine", template: "Say {{input}}.", placements: ["slash", "chip", "bogus"] };
  const library = plain(api.promptLibrary([edited, mine]));
  assert.deepEqual(library.map(p => p.name), ["See it", ...NAMES.slice(1), "Mine"], "an override keeps its place, a custom prompt follows the built-ins");
  assert.equal(library[0].builtin, true);
  assert.deepEqual(library.at(-1), { id: "p-1", name: "Mine", trigger: "mine", template: "Say {{input}}.", placements: ["chip", "slash"], length: "", thinking: "", sites: [] });
  assert.deepEqual(plain(api.promptsToStore(api.promptLibrary([edited, mine]))).map(p => p.id), ["visual", "p-1"]);
  // changing it back makes it a built-in again, so the stored copy goes
  assert.deepEqual(plain(api.promptsToStore(api.promptLibrary([plain(api.BUILTIN_PROMPTS[0])]))), []);
});

test("a stored record that no longer checks out is ignored instead of breaking the library", () => {
  const library = plain(api.promptLibrary([{ id: "visual", name: "", template: "x" }, { id: "p-2", name: "No template" }, null, { id: "p-3", name: "Bad site", template: "x", sites: ["not a site"] }]));
  assert.deepEqual(library.map(p => p.name), NAMES);
});

test("checkPrompt names what is wrong, and normalizes what is right", () => {
  const check = raw => plain(api.checkPrompt(raw));
  assert.equal(check({ template: "x" }).error, "A prompt needs a name.");
  assert.equal(check({ name: "A" }).error, "“A” needs a template.");
  assert.match(check({ name: "A", template: "x", trigger: "two words" }).error, /^“A”: a trigger is up to 24 letters, digits or hyphens\.$/);
  assert.match(check({ name: "A", template: "x", sites: ["example.com", "not a site"] }).error, /“not a site” is not a site/);
  assert.match(check({ name: "A", template: "x".repeat(8001) }).error, /longer than 8,000 characters/);
  const ok = check({ id: "Bad Id", name: "  Name  ", trigger: "/Quick-Take", template: " Do it. ", placements: ["slash", "image", "nowhere"], length: "huge", thinking: "on", sites: [" *.example.com ", ""] }).prompt;
  assert.match(ok.id, /^p-[0-9a-f]{8}$/, "an id that is not usable is replaced");
  assert.deepEqual({ ...ok, id: "p" }, { id: "p", name: "Name", trigger: "quick-take", template: "Do it.", placements: ["slash", "image"], length: "", thinking: "on", sites: ["*.example.com"] });
});

test("a site is a host, a host with a path, or a match pattern, and becomes the match pattern the browser wants", () => {
  assert.deepEqual(["example.com", "*.wikipedia.org", "github.com/*/issues/*", "https://example.com/docs/*", "*://*/*"].map(api.sitePattern),
    ["*://example.com/*", "*://*.wikipedia.org/*", "*://github.com/*/issues/*", "https://example.com/docs/*", "*://*/*"]);
  for (const bad of ["", "not a site", "example.com:8080", "http://example.com", "ftp://example.com/*", "exa mple.com"]) assert.equal(api.sitePattern(bad), null, bad);
});

test("a page matches the way the browser's match patterns do: the whole host or its subdomains, the path with wildcards", () => {
  const hits = (patterns, url) => api.siteMatches(patterns, url);
  assert.equal(hits(["*.wikipedia.org"], "https://en.wikipedia.org/wiki/Tide"), true);
  assert.equal(hits(["*.wikipedia.org"], "https://wikipedia.org/"), true, "*.host also matches the host itself");
  assert.equal(hits(["*.wikipedia.org"], "https://evilwikipedia.org/"), false);
  assert.equal(hits(["example.com"], "https://www.example.com/"), false, "a plain host is that host only");
  assert.equal(hits(["example.com/docs/*"], "https://example.com/docs/a/b?x=1"), true);
  assert.equal(hits(["example.com/docs/*"], "https://example.com/other"), false);
  assert.equal(hits(["github.com/*/issues/*"], "https://github.com/example/repo/issues/4"), true);
  assert.equal(hits(["example.com"], "http://example.com/"), true, "a bare host is any web scheme");
  assert.equal(hits(["example.com"], "chrome-extension://abc/src/panel/panel.html"), false);
  assert.equal(hits(["https://example.com/*"], "http://example.com/"), false);
  assert.equal(hits(["example.com"], "not a url"), false);
  assert.deepEqual(plain(api.promptsHere(api.promptLibrary([{ ...plain(api.BUILTIN_PROMPTS[1]), sites: ["example.com"] }]), "https://other.test/")).map(p => p.id).includes("simple"), false);
  assert.deepEqual(plain(api.promptsHere(api.promptLibrary([{ ...plain(api.BUILTIN_PROMPTS[1]), sites: ["example.com"] }]), "https://example.com/")).map(p => p.id).includes("simple"), true);
});

test("export writes a file the import reads back, and an import replaces by id and keeps triggers unique", () => {
  const library = api.promptLibrary([{ id: "p-1", name: "Mine", trigger: "mine", template: "Say {{input}}.", placements: ["slash"] }]);
  const file = JSON.parse(api.exportPrompts(library));
  assert.equal(file.format, "knowledge-wizard-prompts");
  assert.equal(file.version, 1);
  assert.equal(file.prompts.length, NAMES.length + 1);
  const back = plain(api.importPrompts(api.exportPrompts(library), api.promptLibrary()));
  assert.deepEqual([back.imported, back.skipped], [NAMES.length + 1, []]);
  assert.deepEqual(back.library.map(p => p.id), [...plain(api.BUILTIN_PROMPTS).map(p => p.id), "p-1"]);
  assert.deepEqual(plain(api.promptsToStore(back.library)).map(p => p.id), ["p-1"], "built-ins as shipped need no stored copy");
  // another person's file: same id replaces, a trigger already taken gets a number, a broken record is reported and skipped
  const theirs = JSON.stringify({ format: "knowledge-wizard-prompts", version: 1, prompts: [
    { id: "p-1", name: "Mine, changed", trigger: "mine", template: "Say it twice: {{input}}", placements: ["slash"] },
    { id: "p-9", name: "Theirs", trigger: "visual", template: "Draw it.", placements: ["slash"] },
    { id: "p-8", name: "", template: "x" },
  ] });
  const merged = plain(api.importPrompts(theirs, library));
  assert.equal(merged.imported, 2);
  assert.deepEqual(merged.skipped, ["A prompt needs a name."]);
  assert.equal(merged.library.find(p => p.id === "p-1").name, "Mine, changed");
  assert.deepEqual(merged.library.find(p => p.id === "p-9").trigger, "visual-2");
  assert.equal(merged.library.filter(p => p.id === "p-1").length, 1);
  for (const text of ["{", JSON.stringify({ format: "other", version: 1, prompts: [] }), JSON.stringify({ format: "knowledge-wizard-prompts", version: 2, prompts: [] }), "[]"]) assert.match(api.importPrompts(text, library).error, /prompt file/);
});
