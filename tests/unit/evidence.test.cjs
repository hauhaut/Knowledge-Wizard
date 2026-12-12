const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const src = require("../src.cjs");
const vm = require("node:vm");

// findPassage, quotePattern and citeCheck are pure: passages.js, evidence.js and checks.js run in an empty context, apart from the renderer hook evidence.js
// registers with, the highlight registry checks.js marks figures in and library.js
const ctx = vm.createContext({ onRendered() {}, Highlight: class extends Set {}, CSS: { highlights: new Map() }, window: { addEventListener() {} } });
// library.js: libraryTerm, the words as the library indexes them, which the statement check counts in
for (const file of ["library.js", "passages.js", "evidence.js", "checks.js"]) vm.runInContext(readFileSync(src(file), "utf8"), ctx, { filename: file });
const find = (text, query) => { ctx.input = [text, query]; return vm.runInContext("findPassage(...input)", ctx); };
const matched = (text, query) => { const m = find(text, query); return m && { related: m.related, text: text.slice(m.at, m.at + m.length) }; };
// the passage found by an exact quote match, or null when only a related passage (or nothing) was found
const exact = (text, query) => { const m = matched(text, query); return m && !m.related ? m.text : null; };

// What the extractor writes for inline markup, against the words a reader (and a model quoting the page) sees.
test("a quote spans bold, emphasis, code and link markup in the Markdown text", () => {
  const text = "Intro.\nThe server **supports 250000 tokens** per request. Use `retry.limit` with the *Retry guide*, see the [docs page](https://docs.example/retry \"Retries\") now.";
  assert.equal(exact(text, "The server supports 250000 tokens per request."), "The server **supports 250000 tokens** per request.");
  assert.equal(exact(text, "supports 250000 tokens"), "supports 250000 tokens");
  assert.equal(exact(text, "per request. Use retry.limit with the Retry guide, see the docs page now."), "per request. Use `retry.limit` with the *Retry guide*, see the [docs page](https://docs.example/retry \"Retries\") now.");
});

test("a quote that carries the markup itself matches the same passage", () => {
  const text = "The server **supports 250000 tokens** per request and the [docs page](https://docs.example/retry) agrees.";
  assert.equal(exact(text, "The server **supports 250000 tokens** per request"), "The server **supports 250000 tokens** per request");
  assert.equal(exact(text, "per request and the [docs page](https://docs.example/retry) agrees"), "per request and the [docs page](https://docs.example/retry) agrees");
});

test("escapes, list markers, headings, table pipes and block quotes between words do not break a match", () => {
  assert.equal(exact("the $remote\\_user variable is only set by basic auth", "the $remote_user variable is only set"), "the $remote\\_user variable is only set");
  assert.equal(exact("Pay by **July/August 2016\\.** or later", "Pay by July/August 2016. or later"), "Pay by **July/August 2016\\.** or later");
  assert.equal(exact("## Plan\n\n-   first item\n-   second item\n\n3.  third item", "Plan first item second item third item"), "Plan\n\n-   first item\n-   second item\n\n3.  third item");
  assert.equal(exact("| Name | Age |\n| --- | --- |\n| Alice | 42 |", "Name Age Alice 42"), "Name | Age |\n| --- | --- |\n| Alice | 42");
  assert.equal(exact("> The quoted line\n> continues here", "The quoted line continues here"), "The quoted line\n> continues here");
});

test("footnote markers the page shows are skipped", () => {
  assert.equal(exact("Pay by Friday[^1] to avoid fees[2], as noted[citation needed] earlier.", "Pay by Friday to avoid fees, as noted earlier."), "Pay by Friday[^1] to avoid fees[2], as noted[citation needed] earlier.");
  assert.equal(exact("Pay by Friday[^1] to avoid fees", "Pay by Friday[^1] to avoid fees"), "Pay by Friday[^1] to avoid fees");
});

test("plain text still matches exactly, ignoring case and line breaks, and still reports related passages", () => {
  const text = "Home\nNavigation\nThe cache is shared by concurrent requests.\nCapacity supports 250000 tokens per request.\nEnd of report.";
  assert.equal(exact(text, "THE CACHE is shared\nby concurrent requests."), "The cache is shared by concurrent requests.");
  assert.deepEqual(matched(text, "Concurrent requests share the cache."), { related: true, text: "The cache is shared by concurrent requests." });
  assert.equal(find(text, "An unrelated invented quotation"), null);
  assert.equal(find(text, "   "), null);
  assert.equal(find(text, "***"), null);
});

test("words are not merged and text between the quoted words is not skipped", () => {
  assert.equal(find("Use the retry limit", "retrylimit"), null);
  assert.equal(find("Alice 42 and Bob 17", "Alice 17").related, true);
});

test("a pattern from many long quotes builds and runs quickly on a megabyte of text", () => {
  const text = ("Filler sentence with **bold** words, `code` and [links](https://x.example/a) in it. ").repeat(12000) + "The final target sentence is here.";
  const query = "Filler sentence with bold words, code and links in it. ".repeat(4) + "The final target sentence is here.";
  const started = performance.now();
  assert.equal(matched(text, query).related, false);
  assert.ok(performance.now() - started < 2000, "took " + (performance.now() - started) + " ms");
});

// A quote looked for word by word costs the length of the source times the words compared at each place. A source of a million
// characters that repeats the quote's opening everywhere, and a quote that differs only in its last word, held the panel for 4.2 seconds
// with 200 words (0.65 s with 100). However long the quote, one search stays well under half a second; a quote longer than 300 characters
// whose differing word lies beyond them is not the source's words, only a related passage there.
// What a piece of work costs here is the least of three runs: the clock is the wall's, and what else this machine is doing (the other
// test files, other programs) only ever adds to a run. work(run) gets the run's number, for work that is remembered by a name.
const cost = work => Math.min(...[0, 1, 2].map(run => { const started = performance.now(); work(run); return performance.now() - started; }));

test("a quote built to match a million-character source at every word is looked for quickly", () => {
  const text = "a ".repeat(500000);
  for (const words of [20, 50, 100, 149, 200, 1000]) {
    const quote = "a ".repeat(words) + "b";
    let found;
    const took = cost(() => { found = matched(text, quote); });
    assert.deepEqual(found, quote.length <= 300 ? null : { related: true, text: "a ".repeat(150).trim() }, `${words} words`);
    assert.ok(took < 500, `${words} words took ${Math.round(took)} ms`);
  }
});

// A statement of a thousand words or more made a pattern the browser refuses to build ("Invalid regular expression: … Stack overflow"),
// which threw out of the hover preview, the search box and the citation check. Such a text is looked for by its first 300 characters,
// and the rest of its words are compared with the words after them.
test("a statement past a thousand words looks for its opening instead of throwing", () => {
  const text = "The quick brown fox jumps over the lazy dog. ".repeat(60), distinct = Array.from({ length: 1300 }, (_, i) => "word" + i).join(" ");
  assert.equal(find(text, distinct), null);
  assert.deepEqual(matched(text, distinct + " " + text), null, "its opening is not in the source");
  assert.deepEqual(matched(text, text + " " + distinct), { related: true, text: text.slice(0, 300) }, "its opening is, the rest is not");
  assert.deepEqual(matched(text + " " + distinct + ".", text + " " + distinct), { related: false, text: text + " " + distinct }, "all of it is");
});

// A quote is compared by its first 300 characters, then word by word: a quote that is right for 378 characters and then says the opposite
// is not "found", and a right quote with a character of two halves (𝑥, 😀) at its 300th is
test("a long quote that turns wrong after 300 characters is a related passage, and a right one is found whole", () => {
  const passage = "The trial enrolled 412 adults with moderate asthma across nine clinics between March and November. Participants were randomly assigned to the inhaled compound or to a placebo inhaler of identical appearance, and neither they nor the clinicians knew which. The primary outcome was the number of severe exacerbations over the following twelve months. Patients on the compound had more severe exacerbations than those on placebo, and the safety board stopped the trial early.";
  const page = "Intro paragraph.\n\n" + passage + "\n\nOther text.";
  const wrong = passage.replace("had more severe exacerbations than those on placebo, and the safety board stopped the trial early", "had half as many severe exacerbations as those on placebo, and the safety board found no concerns");
  assert.equal(matched(page, wrong).related, true);
  assert.deepEqual(matched(page, passage), { related: false, text: passage.slice(0, -1) }, "up to its last word");
  for (const ch of ["\u{1D465}", "\u{1F600}"]) {
    const quote = "word ".repeat(59) + "abcd" + ch + " and the rest of the quoted sentence.";
    assert.deepEqual(matched("Before. " + quote + " After.", quote), { related: false, text: quote.slice(0, -1) }, ch);
  }
});

// What the source puts between the words of a long quote that a reader does not see, or a model leaves out, does not part them
test("the rest of a long quote is read past markup, footnote markers and list numbers in the source", () => {
  const opening = "The survey covered every district of the region over three years and asked the same questions each spring, so that the answers could be compared from one year to the next without adjusting for changes in wording or order. Households were chosen at random from the electoral roll and visited in person by trained staff. ";
  const source = opening + "Its findings were **broadly stable**[12], with *two* exceptions [citation needed]: the [northern valleys](https://example.test/north \"North\") and\n\n3.  the coastal towns, where `rents` rose by 4.5 percent.";
  const quote = opening + "Its findings were broadly stable, with two exceptions: the northern valleys and the coastal towns, where rents rose by 4.5 percent.";
  assert.ok(opening.length > 300, "the markup lies past the first 300 characters");
  assert.deepEqual(matched(source, quote), { related: false, text: source.slice(0, -1) });
  assert.deepEqual(matched(source, quote.replace("exceptions:", "exceptions [citation needed]:")), { related: false, text: source.slice(0, -1) }, "or keeps them");
  assert.equal(matched(source, quote.replace("4.5 percent", "5 percent")).related, true, "a figure that differs");
  assert.equal(matched(source, quote.replace("coastal towns", "coastal cities")).related, true, "a word that differs");
  assert.equal(matched(source, quote.replace("valleys and", "valleys, the islands and")).related, true, "a word the source does not have");
});

// Sources built against the patterns that read Markdown between words: a link's "](" with no ")" after it (a source of 180,000 characters
// held the panel for 13.6 seconds), the same escaped as an extractor writes it, a run of digits after a word (a list number), and a figure
// with a run of zeros after its point. Each is read in time that grows with its length: a megabyte of each in a fraction of a second,
// and twice the source in about twice the time.
test("a source built against the Markdown between words is searched in time that grows with its length", () => {
  const shapes = {
    "an unclosed link": [n => "t](".repeat(n / 3), "The trial enrolled adults with asthma"],
    "an escaped unclosed link": [n => "t\\](".repeat(n / 4), "The trial enrolled adults with asthma"],
    "a run of digits": [n => "1".repeat(n), "1 x"],
    "a figure with a run of zeros": [n => "x 1." + "0".repeat(n) + "1 y", null],
  };
  for (const [name, [make, quote]] of Object.entries(shapes)) {
    const took = [250000, 500000, 1000000].map(n => {
      const text = make(n);
      // a source's figures are remembered by its id: each run reads a source of its own
      const ms = cost(run => { ctx.input = [text, quote, "s" + n + name + run]; vm.runInContext(quote ? "findPassage(input[0], input[1])" : "termsOf({ id: input[2], text: input[0] }, 0)", ctx); });
      assert.ok(ms < 250, `${name}, ${n.toLocaleString("en-US")} characters: ${Math.round(ms)} ms`);
      return ms;
    });
    assert.ok(took[2] < 3 * took[1] + 20 && took[1] < 3 * took[0] + 20, `${name}: ${took.map(Math.round).join(", ")} ms`);
  }
});

// The figures of every source are read before a cited answer is checked; one source of 20 million characters read whole held the panel
// for 1.2 seconds. It is read a piece at a time, and the pieces hold what the whole holds.
test("a source of 20 million characters is read for its figures and words a piece at a time", () => {
  const unit = "In 2023 the plant made 41,200 tonnes, or 250 000 crates, at 1,5 GHz and nine sites; costs rose 3.5% (Σύνολο ΟΔΟΣ). ";
  const big = unit.repeat(Math.ceil(2e7 / unit.length));
  ctx.input = [{ id: "unit", text: unit }, { id: "big", text: big }, { id: "big again", text: big }];
  const one = vm.runInContext("termsOf(input[0], 0)", ctx);
  // A piece is 200,000 characters and the rest of its sentence, so there are a hundred of them, or one or two fewer. What a piece costs
  // is the usual time of one (the median): the longest of a hundred says what else the machine was doing.
  const pieces = vm.runInContext("readTerms(input[1], 0)", ctx), times = [];
  for (let started = performance.now(); !pieces.next().done; started = performance.now()) times.push(performance.now() - started);
  const all = vm.runInContext("termsOf(input[1], 0)", ctx), count = times.length, usual = times.sort((a, b) => a - b)[count >> 1];
  assert.ok(count >= 98 && count <= 100 && usual < 100, `${count} pieces, one usually ${Math.round(usual)} ms`);
  assert.deepEqual([[...all.words].sort(), [...all.figures].sort()], [[...one.words].sort(), [...one.figures].sort()]);
  assert.ok(all.figures.has("250000") && all.figures.has("41200") && all.figures.has("9"));
});

// Text with no space in it (Chinese or Japanese, a long code, a column of digits) has no place a piece would end by the rule above, and
// was read as one piece however long. A piece looks for its end within a thousand characters and is cut there otherwise: three million
// characters are fifteen pieces of 201,000 (14 × 201,000 = 2,814,000, and the rest).
test("a source without a space in it is read a piece at a time too", () => {
  for (const [name, text] of [["Chinese", "潮汐".repeat(1500000)], ["a code", "x".repeat(3000000)], ["digits", "7".repeat(3000000)], ["numbers with spaces", "12 ".repeat(1000000)]]) {
    ctx.input = [{ id: "spaceless " + name, text }];
    const pieces = vm.runInContext("readTerms(input[0], 0)", ctx);
    let count = 0;
    while (!pieces.next().done) count++;
    assert.equal(count, 15, name);
  }
  ctx.input = [{ id: "kanji", text: "潮汐は月の引力で起こる。".repeat(50000) + "満潮は一日に二回、41,200トン。" }];
  assert.ok(vm.runInContext("termsOf(input[0], 0)", ctx).figures.has("41200"), "and its figures are read");
});

// A citation without a quote: the statement before it, checked against the cited text. The expected states are read off the fixture
// texts by hand: which words and figures each holds.
const REPORT = { id: "r", ref: "S1", title: "Benchmark", text: "Northwind DB completed 41,200 transactions per second and Larch 35 900.\nMemory use was 9.1 GB for Northwind DB.\nThe test ran nine times on 1,5 GHz cores." };
const NOTES = { id: "n", ref: "S2", title: "Notes", text: "Quarry used 2.2 GB of memory." };
const check = (statement, cites = [REPORT]) => {
  ctx.input = { source: cites[0], page: 0, quote: "", statement, group: { statement, cites: cites.map(source => ({ source, page: 0 })) } };
  return JSON.parse(JSON.stringify(vm.runInContext("citeCheck(input)", ctx)));
};

test("a statement whose words and figures are in the cited text matches it", () => {
  assert.equal(check("Northwind DB completed 41200 transactions per second").state, "matched", "41,200 and 41200 are one figure");
  assert.equal(check("Larch reached 35,900 transactions per second").state, "matched", "a space parts the thousands of 35 900");
  assert.equal(check("The benchmark ran 9 times on 1.5 GHz cores").state, "matched", "nine is 9, and 1,5 is 1.5");
  assert.equal(check("Northwind DB completed 41.200 transactions per second").state, "matched", "a dot parts the thousands of 41.200, as in German");
  const german = { id: "g", ref: "S1", title: "Bericht", text: "Northwind DB schaffte 41.200 Transaktionen pro Sekunde." };
  assert.equal(check("Northwind DB completed 41,200 transactions per second", [german]).state, "matched", "and the other way round");
  assert.equal(check("Memory use was 9.10 GB for Northwind DB").state, "matched", "9.10 is 9.1");
  assert.deepEqual(check("Northwind DB completed 41.2 transactions per second").absent, ["41.2"], "but 41.2 is not 41,200");
});

test("a statement with a figure the cited text lacks is marked partly, with that figure named", () => {
  const found = check("Northwind DB completed 42,000 transactions per second");
  assert.deepEqual([found.state, found.absent], ["figures", ["42,000"]]);
});

test("a figure may come from another source cited with the same statement", () => {
  assert.deepEqual(check("Memory use was 9.1 GB for Northwind DB and 2.2 GB for Quarry", [REPORT, NOTES]).state, "matched");
  assert.deepEqual(check("Memory use was 9.1 GB for Northwind DB and 2.2 GB for Quarry").absent, ["2.2"], "without the notes 2.2 is in no cited text");
});

test("a statement that shares no passage with the source is not found, and one too short to check is left alone", () => {
  assert.equal(check("Penguins migrate across the southern ice shelf").state, "unmatched");
  assert.equal(check("Up from March"), null, "one word that carries content and no figure");
  assert.deepEqual(check("Northwind DB runs GPT-4 on S3 with v1.2").absent, [], "names are not figures");
});
