const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { openPanel } = require("./harness.cjs");

// What a model answers (hand-written)
const CARDS = '{"cards":[{"front":"What pulls the sea?","back":"The Moon, mostly [S1]","source":"S1"},{"front":"How often are high tides?","back":"About every 12 h 25 min","source":"S1"},{"front":"What are neap tides?","back":"Weak tides, when the Sun and Moon pull at right angles","source":""}]}';
const QUIZ = JSON.stringify({ questions: [
  { question: "What mostly pulls the sea?", options: ["The Sun", "The Moon", "Wind", "Earth's core"], answer: 1, explanation: "The Moon's gravity is the main cause [S1]." },
  { question: "How many high tides do most coasts see in a day?", options: ["One", "Two", "Three", "Four"], answer: 1, explanation: "Most coasts see two high tides a day [S1]." },
] });
const idle = page => page.waitForFunction(() => !document.getElementById("btnSend").disabled && !document.getElementById("btnStop").offsetParent);
const open = async (t, kind, options) => {
  const page = await openPanel(t, options);
  await page.locator("#tabStudio").click();
  await page.locator("#studioKinds button", { hasText: kind }).click();
  return page;
};
const make = async (page, answer, { count, focus } = {}) => {
  await page.evaluate(answer => { testAnswers.push(answer); }, answer);
  await page.locator("#studioCount").fill(count ?? "");
  await page.locator("#studioFocus").fill(focus ?? "");
  await page.locator("#btnStudioMake").click();
  await idle(page);
};
const front = page => page.locator(".flashcard .flash-side").first().textContent();
const focused = page => page.evaluate(() => document.activeElement.textContent);

test("Flashcards is where Studio opens: a count and a focus, twelve cards unless asked", async t => {
  const page = await openPanel(t);
  await page.locator("#tabStudio").click();
  assert.deepEqual(await page.locator("#studioKinds button").evaluateAll(b => b.filter(x => x.getAttribute("aria-pressed") === "true").map(x => x.textContent)), ["Flashcards"]);
  assert.equal(await page.locator("#studioCountLabel").isVisible(), true);
  assert.equal(await page.locator("#studioColumnsLabel").isVisible(), false);
  assert.equal(await page.locator("#studioCount").getAttribute("placeholder"), "12");
  await make(page, CARDS);
  assert.ok((await page.evaluate(() => testRequests[0].body.messages.at(-1).content)).startsWith("Make 12 study flashcards from the sources."));
  await make(page, CARDS, { count: "3", focus: "the causes" });
  const sent = await page.evaluate(() => testRequests[1].body.messages.at(-1).content);
  assert.ok(sent.startsWith("Make 3 study flashcards from the sources."), sent.slice(0, 80));
  assert.ok(sent.includes("Focus on: the causes.\n\nReply with only JSON"), sent);
  const schema = await page.evaluate(() => testRequests[1].body.response_format.json_schema.schema);
  assert.deepEqual(schema.properties.cards.items.required, ["front", "back", "source"]);
});

test("a card is practised: the answer on request, Again sends it to the back, Got it takes it out, and focus follows the button", async t => {
  const page = await open(t, "Flashcards");
  await make(page, CARDS);
  assert.equal(await page.locator(".studio-result h2").textContent(), "Flashcards · 3 cards");
  assert.equal(await page.locator(".studio-body .hint").textContent(), "0 of 3 known · 3 to go");
  assert.equal(await front(page), "What pulls the sea?");
  assert.equal(await page.locator(".flash-back").count(), 0, "the answer waits");
  await page.getByRole("button", { name: "Show answer" }).focus();
  await page.keyboard.press("Enter");
  assert.equal(await page.locator(".flash-back").textContent(), "The Moon, mostly [S1]");
  assert.equal(await focused(page), "Got it", "the button that was pressed is gone, so focus moves to the one that comes next");
  await page.getByRole("button", { name: "Again" }).click();
  assert.equal(await front(page), "How often are high tides?", "the card goes to the back of the queue");
  assert.equal(await page.locator(".studio-body .hint").textContent(), "0 of 3 known · 3 to go");
  assert.equal(await focused(page), "Show answer");
  for (const known of ["How often are high tides?", "What are neap tides?"]) {
    assert.equal(await front(page), known);
    await page.getByRole("button", { name: "Show answer" }).click();
    await page.getByRole("button", { name: "Got it" }).click();
  }
  assert.equal(await page.locator(".studio-body .hint").textContent(), "2 of 3 known · 1 to go");
  assert.equal(await front(page), "What pulls the sea?", "the card that needed another look comes round again");
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.getByRole("button", { name: "Got it" }).click();
  assert.equal(await page.locator(".studio-body [role=status]").textContent(), "All 3 cards known, 1 card after another look.");
  await page.getByRole("button", { name: "Practice again" }).click();
  assert.equal(await page.locator(".studio-body .hint").textContent(), "0 of 3 known · 3 to go");
});

test("practice survives a visit to another tab, and a citation in an answer opens its source", async t => {
  const page = await open(t, "Flashcards");
  await make(page, CARDS);
  await page.getByRole("button", { name: "Show answer" }).click();
  await page.locator("#tabSummary").click();
  await page.locator("#tabStudio").click();
  assert.equal(await page.locator(".flash-back").count(), 1, "the card is still turned over");
  await page.locator(".flash-back .citation").click();
  assert.equal(await page.locator("#sourceView").isVisible(), true);
  assert.equal(await page.locator("#evidenceTitle").textContent(), "[S1] Document 1");
});

test("the deck downloads as an Anki file and as CSV, with the quoting each format wants", async t => {
  const page = await open(t, "Flashcards");
  await make(page, CARDS);
  const [anki] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "Anki (TSV)" }).click()]);
  assert.equal(anki.suggestedFilename(), "flashcards-anki.txt");
  assert.equal(readFileSync(await anki.path(), "utf8"),
    '#separator:tab\n#html:true\n"What pulls the sea?"\t"The Moon, mostly [S1]"\n"How often are high tides?"\t"About every 12 h 25 min"\n"What are neap tides?"\t"Weak tides, when the Sun and Moon pull at right angles"\n');
  const [csv] = await Promise.all([page.waitForEvent("download"), page.getByRole("button", { name: "CSV" }).click()]);
  assert.equal(csv.suggestedFilename(), "flashcards.csv");
  assert.equal(readFileSync(await csv.path(), "utf8"), 'Front,Back,Source\r\nWhat pulls the sea?,"The Moon, mostly [S1]",S1\r\nHow often are high tides?,About every 12 h 25 min,S1\r\nWhat are neap tides?,"Weak tides, when the Sun and Moon pull at right angles",\r\n');
});

test("a deck is saved to Notes as a table, and cards that are only half a card are left out", async t => {
  const page = await open(t, "Flashcards");
  await make(page, '{"cards":[{"front":"Moon","back":"Pulls the sea [S1]","source":"S1"},{"front":"No back","back":"","source":""},{"front":"","back":"No front","source":""}]}');
  assert.equal(await page.locator(".studio-result h2").textContent(), "Flashcards · 1 card");
  await page.getByRole("button", { name: "Save to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
  assert.deepEqual([note.title, note.md], ["Flashcards · 1 card · Document 1", "| Front | Back | Source |\n| --- | --- | --- |\n| Moon | Pulls the sea [S1] | S1 |"]);
  await make(page, '{"cards":[{"front":"x","back":""}]}');
  assert.equal(await page.locator("#err").textContent(), "No cards came back.");
});

test("a quiz is asked for with its own schema and the number wanted", async t => {
  const page = await open(t, "Quiz");
  assert.equal(await page.locator("#studioCount").getAttribute("placeholder"), "8");
  await make(page, QUIZ, { count: "2" });
  const body = await page.evaluate(() => testRequests[0].body);
  assert.ok(body.messages.at(-1).content.startsWith("Write a quiz of 2 multiple-choice questions from the sources, easy ones first."));
  assert.deepEqual(body.response_format.json_schema.schema.properties.questions.items.properties.answer, { type: "integer" });
  assert.equal(await page.locator(".studio-result h2").textContent(), "Quiz · 2 questions");
});

test("a quiz is scored: choose, check, the right answer and why with its citation, then the score and what was missed", async t => {
  const page = await open(t, "Quiz");
  await make(page, QUIZ);
  const check = page.getByRole("button", { name: "Check answer" });
  assert.equal(await page.locator(".quiz-q legend").textContent(), "Question 1 of 2");
  assert.equal(await check.isDisabled(), true, "nothing chosen yet");
  assert.deepEqual(await page.locator(".quiz-option span").allTextContents(), ["The Sun", "The Moon", "Wind", "Earth's core"]);
  await page.getByLabel("The Sun", { exact: true }).check();
  assert.equal(await check.isDisabled(), false);
  await check.click();
  assert.deepEqual(await page.locator(".quiz-option").evaluateAll(o => o.map(x => [x.textContent.trim(), x.className.replace("quiz-option", "").trim()])), [
    ["The Sun✗ Your answer", "wrong"], ["The Moon✓ Right answer", "right"], ["Wind", ""], ["Earth's core", ""],
  ]);
  assert.equal(await page.getByRole("radio", { name: /^The Moon/ }).isDisabled(), true, "the answer is locked once checked, and the mark is part of the option's name");
  assert.equal(await page.locator(".quiz-why").textContent(), "Not quite. The answer is B. The Moon's gravity is the main cause [S1].");
  assert.equal(await page.locator(".quiz-why .citation").count(), 1, "the citation can be opened");
  assert.equal(await focused(page), "Next question");
  await page.getByRole("button", { name: "Next question" }).click();
  assert.equal(await page.locator(".quiz-q legend").textContent(), "Question 2 of 2");
  await page.getByLabel("Two", { exact: true }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  assert.match(await page.locator(".quiz-why").textContent(), /^Correct\. Most coasts see two high tides a day \[S1\]\.$/);
  await page.getByRole("button", { name: "See your score" }).click();
  assert.equal(await page.locator(".quiz-score").textContent(), "Score: 1 of 2");
  assert.equal(await page.locator(".quiz-miss").count(), 1);
  assert.equal(await page.locator(".quiz-miss strong").textContent(), "1. What mostly pulls the sea?");
  assert.equal(await page.locator(".quiz-miss .hint").textContent(), "Your answer: The Sun · Right answer: The Moon");
  await page.locator(".quiz-miss .citation").click();
  assert.equal(await page.locator("#sourceView").isVisible(), true, "a missed question's explanation cites its source");
  await page.locator("#tabStudio").click();
  await page.getByRole("button", { name: "Try again" }).click();
  assert.equal(await page.locator(".quiz-q legend").textContent(), "Question 1 of 2");
  assert.equal(await page.getByLabel("The Sun", { exact: true }).isChecked(), false);
});

test("a quiz is worked by keyboard alone: focus goes to the button that comes next, or to the first option of a new question, and the result is said", async t => {
  const page = await open(t, "Quiz");
  await make(page, QUIZ);
  const option = () => page.evaluate(() => document.activeElement.closest(".quiz-option")?.querySelector("span").textContent ?? document.activeElement.localName);
  assert.equal(await page.getByRole("group", { name: "Question 1 of 2: What mostly pulls the sea?" }).count(), 1, "a screen reader hears the question with its number");
  await page.getByLabel("The Sun", { exact: true }).focus();
  await page.keyboard.press("ArrowDown");
  assert.equal(await option(), "The Moon");
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "Check answer");
  await page.keyboard.press("Enter");
  assert.deepEqual([await focused(page), await page.locator(".studio-body [role=status]").textContent()], ["Next question", "Correct."]);
  await page.keyboard.press("Enter");
  assert.equal(await option(), "One", "the button that was pressed is gone and Check answer waits for a pick, so focus is on the new question");
  assert.equal(await page.getByRole("group", { name: "Question 2 of 2: How many high tides do most coasts see in a day?" }).count(), 1);
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  assert.deepEqual([await focused(page), await page.locator(".studio-body [role=status]").textContent()], ["See your score", "Not quite. The answer is B."]);
  await page.keyboard.press("Enter");
  assert.deepEqual([await focused(page), await page.locator(".studio-body [role=status]").textContent(), await page.locator(".quiz-score").textContent()], ["Try again", "Score: 1 of 2", "Score: 1 of 2"]);
  await page.keyboard.press("Enter");
  assert.equal(await option(), "The Sun");
});

test("a quiz keeps only questions with text, two options and an answer among them, and saves to Notes with its answers", async t => {
  const page = await open(t, "Quiz");
  await make(page, JSON.stringify({ questions: [
    { question: "Kept", options: ["a", "", "c"], answer: 2, explanation: "Because [S1]." },
    { question: "Bad answer", options: ["a", "b"], answer: 5, explanation: "x" },
    { question: "", options: ["a", "b"], answer: 0, explanation: "x" },
  ] }));
  assert.equal(await page.locator(".studio-result h2").textContent(), "Quiz · 1 question");
  assert.deepEqual(await page.locator(".quiz-option span").allTextContents(), ["a", "c"], "the empty option is gone and the answer still points at c");
  await page.getByRole("button", { name: "Save to notes" }).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
  assert.equal(note.md, "**1. Kept**\n\n- A. a\n- B. c\n\nAnswer: **B**. Because [S1].");
  await page.locator("#tabNotes").click();
  assert.equal(await page.locator("#noteList .note-body .citation").count(), 1);
});

for (const theme of ["light", "dark"]) for (const [width, height] of [[380, 780], [1280, 800]]) test(`flashcards and a quiz pass axe at ${width}px in the ${theme} theme, in every state`, async t => {
  const page = await open(t, "Flashcards", { width, height });
  await page.evaluate(theme => document.documentElement.setAttribute("data-theme", theme), theme);
  await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
  const violations = () => page.evaluate(async () => (await axe.run(document, { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] })).violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target) })));
  await make(page, CARDS);
  assert.deepEqual(await violations(), [], "a card, front");
  await page.getByRole("button", { name: "Show answer" }).click();
  assert.deepEqual(await violations(), [], "a card, turned over");
  await page.locator("#studioKinds button", { hasText: "Quiz" }).click();
  await make(page, QUIZ);
  assert.deepEqual(await violations(), [], "a question");
  await page.getByLabel("The Sun", { exact: true }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  assert.deepEqual(await violations(), [], "a checked question");
  await page.getByRole("button", { name: "Next question" }).click();
  await page.getByLabel("One", { exact: true }).check();
  await page.getByRole("button", { name: "Check answer" }).click();
  await page.getByRole("button", { name: "See your score" }).click();
  assert.deepEqual(await violations(), [], "the score and what was missed");
});
