const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

// Audio overview: the script the model writes, its chapters and how it is cut into units for the voices. Expected values are written out
// by hand from the fixtures below.
const h = panel();
const plain = value => JSON.parse(JSON.stringify(value));
const from = (input, refs = ["S1", "S2"]) => { h.ctx.input = input; h.ctx.refs = refs; return plain(h.run("overviewFrom(input, refs)")); };
const failure = (input, refs) => { h.ctx.input = input; h.ctx.refs = refs || ["S1"]; return h.run("(() => { try { overviewFrom(input, refs); return 'no error'; } catch (e) { return e.message; } })()"); };

const SCRIPT = {
  title: "Tides", turns: [
    { host: "A", chapter: "Why tides happen", text: "The Moon pulls the sea [S1]. It also pulls the land a little [S2 p4]." },
    { host: "B", chapter: "", text: "So why two high tides? Ask the Earth [S9]." },
    { host: "A", chapter: "The Sun", text: "The Sun adds a smaller pull [S1]." },
  ],
};

test("a script keeps its turns, its chapter titles and the citations of sources the workspace has, and drops the others with the space before them", () => {
  assert.deepEqual(from(JSON.stringify(SCRIPT)), {
    title: "Tides", turns: [
      { host: "A", chapter: "Why tides happen", text: "The Moon pulls the sea [S1]. It also pulls the land a little [S2 p4]." },
      { host: "B", chapter: "", text: "So why two high tides? Ask the Earth." }, // [S9] is not a source of this workspace
      { host: "A", chapter: "The Sun", text: "The Sun adds a smaller pull [S1]." },
    ],
  });
});

test("the hosts are whoever speaks first and second, however the model names them, and turns without a host take their places in turn", () => {
  const named = turns => from(JSON.stringify({ title: "T", turns }), []).turns.map(t => t.host).join("");
  assert.equal(named([{ host: "Maya", text: "a" }, { host: "Leo", text: "b" }, { host: "Maya", text: "c" }, { host: "Leo", text: "d" }]), "ABAB");
  assert.equal(named([{ host: "B", text: "a" }, { host: "A", text: "b" }]), "AB", "the first to speak is host A even when the model calls it B");
  assert.equal(named([{ text: "a" }, { text: "b" }, { text: "c" }]), "ABA");
  assert.equal(named([{ host: " host a ", text: "a" }, { host: "HOST A", text: "b" }]), "AA", "one name in different spellings is one host");
});

test("a reply in a code fence, with words around it, or cut off at the length limit still gives the turns that are complete", () => {
  const json = JSON.stringify(SCRIPT);
  assert.deepEqual(from("Here is the script:\n```json\n" + json + "\n```\nEnjoy!").turns.length, 3);
  // cut inside the third turn: its text is unfinished, so the two complete turns remain
  const cut = json.slice(0, json.indexOf('"The Sun adds') + 20);
  assert.deepEqual(from(cut).turns.map(t => t.text.slice(0, 12)), ["The Moon pul", "So why two h"]);
  // cut right after a complete turn
  assert.equal(from(json.slice(0, json.indexOf(',{"host":"A","chapter":"The Sun"'))).turns.length, 2);
});

test("a reply with no script, or a script with nothing to say, is refused with a message that says what to do", () => {
  const MESSAGE = "The model did not write a script that could be read. Try again, or choose another model.";
  assert.equal(failure("I cannot do that."), MESSAGE);
  assert.equal(failure("{ not json"), MESSAGE);
  assert.equal(failure('{"title":"T","turns":[]}'), MESSAGE);
  assert.equal(failure('{"title":"T","turns":[{"host":"A","chapter":"","text":"[S9]"}]}'), MESSAGE, "a turn that is only a citation to nowhere says nothing");
  assert.equal(failure('{"title":"T"}'), MESSAGE);
});

test("a saved script goes through the same checks, so a citation to a source that was removed is dropped when it is opened", () => {
  assert.equal(from(SCRIPT, ["S1"]).turns[0].text, "The Moon pulls the sea [S1]. It also pulls the land a little.");
  assert.equal(from({ turns: [{ host: "B", text: "x" }] }, []).title, "Audio overview", "a script without a title has one");
});

test("chapters start at the turns that carry a title, and the script's own title opens a first turn that has none", () => {
  const chapters = script => { h.ctx.script = script; return plain(h.run("overviewChapters(script)")); };
  assert.deepEqual(chapters(SCRIPT), [{ title: "Why tides happen", turn: 0 }, { title: "The Sun", turn: 2 }]);
  assert.deepEqual(chapters({ title: "T", turns: [{ host: "A", chapter: "", text: "a" }, { host: "B", chapter: "", text: "b" }] }), [{ title: "T", turn: 0 }]);
  assert.deepEqual(chapters({ title: "T", turns: [{ host: "A", chapter: "", text: "a" }, { host: "B", chapter: "Later", text: "b" }] }), [{ title: "T", turn: 0 }, { title: "Later", turn: 1 }]);
});

test("a turn is spoken in its host's voice with its citations left out, and a long one in groups of sentences that fit a unit", () => {
  // three sentences of 120 characters: the first two make 241 with the space between, which fits 280; the third would make 362, so it starts another unit
  const sentence = letter => letter.repeat(119) + ".";
  const [a, b, c] = ["A", "B", "C"].map(sentence);
  h.ctx.script = { title: "T", turns: [{ host: "A", chapter: "", text: "First sentence [S1]. Second sentence." }, { host: "B", chapter: "", text: "Yes [S1]. Really?" }, { host: "A", chapter: "", text: `${a} ${b} ${c}` }] };
  assert.deepEqual(plain(h.run("overviewUnits(script)")), [
    { text: "First sentence. Second sentence.", voice: 0, turn: 0 },
    { text: "Yes. Really?", voice: 1, turn: 1 },
    { text: `${a} ${b}`, voice: 0, turn: 2 },
    { text: c, voice: 0, turn: 2 },
  ]);
});

// What models write around and inside their JSON (extract-table.js jsonRepair reads the same): a comma before a closing bracket, and
// words after the script that hold a brace of their own
test("a script with a comma before a closing bracket, or with braces in the words after it, is still read", () => {
  const turns = '[{"host":"A","text":"The Moon pulls the sea [S1]."},{"host":"B","text":"Twice a day?"},]';
  assert.deepEqual(from(`{"title":"Tides","turns":${turns},}`).turns.map(t => t.text), ["The Moon pulls the sea [S1].", "Twice a day?"]);
  assert.deepEqual(from(`{"title":"Tides","turns":${turns.replace(",]", "]")}}\n\nThe script follows the form {title, turns}.`).turns.length, 2);
});
