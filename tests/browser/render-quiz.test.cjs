// A quiz in an answer: the questions it keeps, Studio's flow on them by mouse and by keyboard alone, the explanation's citation, what a
// screen reader hears, the look it shares with Studio's quiz, its fit, and the static forms of the export, print and Markdown. Which option
// is right comes from each question's own answer; the questions left out are those whose answer names no option, or more than one.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFile } = require("node:fs/promises");
const { openPanel } = require("./harness.cjs");
const { installTools, cardProblems } = require("./render-util.cjs");

const fence = card => "```visual\n" + JSON.stringify(card) + "\n```";
const PHASE1 = "Phase 1 gives the vaccine to a few dozen healthy volunteers to check safety and dose [S1].", PHASE3 = "Phase 3 compares it with a placebo in thousands of people [S1].";
const VACCINE = { type: "quiz", items: [
  { question: "What does a phase 1 trial check?", options: ["Efficacy", "Safety and dose", "Effectiveness in daily use"], answer: "safety and dose ", text: PHASE1 }, // its words: B
  { question: "How many people take part in phase 3?", options: ["A few dozen", "Several hundred", "Thousands"], answer: "C", explanation: PHASE3 }, // its letter: C
  { question: "Which phase studies the immune response?", options: ["Phase 1", "Phase 2", "Phase 3"], answer: 1, text: "Phase 2." }, // a number, 0- or 1-based: out
  { question: "Where is effectiveness measured?", options: ["In trials", "in trials", "In everyday use"], answer: "In trials" }, // the words of two options: out
  { question: "Which letter?", options: ["B", "A", "C"], answer: "A" }] }; // the words of option B and the letter of option A: out
const TWO = ["What does a phase 1 trial check?", "How many people take part in phase 3?"];

async function panel(t, options) {
  const page = await openPanel(t, options);
  await page.evaluate(installTools);
  await page.evaluate(() => { document.getElementById("emptyState").hidden = true; });
  return page;
}
// an answer holding the quiz, with the page being read as S1, so [S1] is a citation
const answer = (page, md) => page.evaluate(async md => { testAnswers.push(md); await summarize("auto"); await settle(); }, md);
const card = page => page.locator("#sumBody .visual");
const focused = page => page.evaluate(() => { const a = document.activeElement; return a.localName === "input" ? "radio: " + a.closest("label").querySelector("span").textContent : a.textContent; });
const marks = page => card(page).locator(".quiz-option").evaluateAll(o => o.map(x => [x.textContent.trim(), x.className.replace("quiz-option", "").trim()]));

test("a quiz keeps the questions whose answer names one option, by its words or its letter, at most 12 of at most 6 options", async t => {
  const page = await panel(t);
  const draw = block => page.evaluate(async md => { window.el = mount(md); await settle(); return { legend: el.querySelector(".quiz-q legend")?.textContent, note: el.querySelector(".diagram-error")?.textContent,
    options: [...el.querySelectorAll(".quiz-option span")].map(s => s.textContent), more: el.querySelector(".vis-more")?.textContent }; }, fence({ blocks: [block] }));
  assert.deepEqual(await draw(VACCINE), { legend: "Question 1 of 2", note: undefined, options: VACCINE.items[0].options, more: undefined });
  assert.deepEqual((await draw({ type: "quiz", items: VACCINE.items.slice(2) })).note, "The visual could not be drawn: block 1 (quiz) has nothing to show.");
  const many = { question: "Pick one", options: Array.from({ length: 100 }, (_, n) => "Option " + n), answer: "Option 3" };
  assert.deepEqual(await draw({ type: "quiz", items: Array(14).fill(many) }), { legend: "Question 1 of 12", note: undefined, options: ["Option 0", "Option 1", "Option 2", "Option 3", "Option 4", "Option 5"], more: "and 2 more" });
});

test("a quiz is worked as in Studio: a wrong pick is marked in words beside the right one, the explanation cites its source, then the score and the misses", async t => {
  const page = await panel(t);
  await answer(page, "Here is a quiz.\n\n" + fence({ title: "Vaccine trials", blocks: [VACCINE] }));
  const quiz = card(page), check = quiz.getByRole("button", { name: "Check answer" });
  assert.equal(await quiz.locator(".quiz-q legend").textContent(), "Question 1 of 2");
  assert.equal(await quiz.getByRole("group", { name: `Question 1 of 2: ${TWO[0]}` }).count(), 1, "a screen reader hears the question with its number");
  assert.equal(await check.isDisabled(), true, "nothing picked yet");
  await quiz.getByLabel("Efficacy", { exact: true }).check();
  await check.click();
  assert.deepEqual(await marks(page), [["Efficacy✗ Your answer", "wrong"], ["Safety and dose✓ Right answer", "right"], ["Effectiveness in daily use", ""]]);
  assert.equal(await quiz.locator(".quiz-why").textContent(), "Not quite. The answer is B. " + PHASE1);
  assert.equal(await quiz.locator("[role=status]").textContent(), "Not quite. The answer is B.", "said once checked");
  assert.equal(await quiz.getByRole("radio", { name: /^Safety and dose/ }).isDisabled(), true);
  assert.equal(await focused(page), "Next question");
  await quiz.locator(".quiz-why .citation").click();
  assert.deepEqual([await page.locator("#sourceView").isVisible(), await page.locator("#evidenceTitle").textContent()], [true, "[S1] Document 1"]);
  await page.locator("#tabSummary").click();
  await quiz.getByRole("button", { name: "Next question" }).click();
  assert.equal(await quiz.locator(".quiz-q legend").textContent(), "Question 2 of 2");
  await quiz.getByLabel("Thousands", { exact: true }).check();
  await quiz.getByRole("button", { name: "Check answer" }).click();
  assert.deepEqual([await quiz.locator(".quiz-why").textContent(), await marks(page)], ["Correct. " + PHASE3, [["A few dozen", ""], ["Several hundred", ""], ["Thousands✓ Right answer", "right"]]]);
  await quiz.getByRole("button", { name: "See your score" }).click();
  assert.deepEqual([await quiz.locator(".quiz-score").textContent(), await quiz.locator("[role=status]").textContent()], ["Score: 1 of 2", "Score: 1 of 2"]);
  assert.deepEqual(await quiz.locator(".quiz-miss").evaluateAll(m => m.map(x => [x.querySelector("strong").textContent, x.querySelector(".hint").textContent, x.querySelectorAll(".citation").length])),
    [[`1. ${TWO[0]}`, "Your answer: Efficacy · Right answer: Safety and dose", 1]]);
  await quiz.getByRole("button", { name: "Try again" }).click();
  assert.deepEqual([await quiz.locator(".quiz-q legend").textContent(), await quiz.locator("input:checked").count()], ["Question 1 of 2", 0]);
});

test("a quiz is worked by keyboard alone: focus moves to the next button after each step, and to the first option of a new question", async t => {
  const page = await panel(t);
  await answer(page, "[Before the quiz](https://example.test/before)\n\n" + fence({ blocks: [VACCINE] }));
  await page.getByRole("link", { name: "Before the quiz" }).focus();
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "radio: Efficacy");
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(page), "radio: Safety and dose");
  await page.keyboard.press("Tab");
  assert.equal(await focused(page), "Check answer");
  await page.keyboard.press("Enter");
  assert.deepEqual([await focused(page), await marks(page)], ["Next question", [["Efficacy", ""], ["Safety and dose✓ Right answer", "right"], ["Effectiveness in daily use", ""]]]);
  await page.keyboard.press("Enter");
  assert.deepEqual([await focused(page), await card(page).locator(".quiz-q legend").textContent()], ["radio: A few dozen", "Question 2 of 2"]);
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  assert.equal(await focused(page), "See your score");
  await page.keyboard.press("Enter");
  assert.deepEqual([await focused(page), await card(page).locator(".quiz-score").textContent()], ["Try again", "Score: 1 of 2"]);
  await page.keyboard.press("Enter");
  assert.equal(await focused(page), "radio: Efficacy");
});

test("the exported page shows each question with lettered options and the answer in a closed disclosure, paper an answer key; Markdown is Studio's quiz", async t => {
  const page = await panel(t, { width: 1240, height: 900 });
  await answer(page, fence({ title: "Vaccine trials", blocks: [VACCINE] }));
  await card(page).getByLabel("Efficacy", { exact: true }).check();
  await card(page).getByRole("button", { name: "Check answer" }).click();
  await card(page).getByRole("button", { name: "Next question" }).click();
  await card(page).getByLabel("Thousands", { exact: true }).check();
  await card(page).getByRole("button", { name: "Check answer" }).click();
  await card(page).getByRole("button", { name: "See your score" }).click();
  const staticForm = `root => { const quiz = root.querySelector(".visual");
    return { questions: [...quiz.querySelectorAll(".vis-quiz-q")].map(q => [q.querySelector(".vis-row-title").textContent, [...q.querySelectorAll(".vis-quiz-options li")].map(li => li.textContent),
      q.querySelector("details summary").textContent, q.querySelector("details").open, q.querySelector("details p").textContent]),
      controls: quiz.querySelectorAll("button, input, fieldset, [tabindex], [role=status]").length, score: quiz.textContent.includes("Score") };
  }`;
  const AS_WRITTEN = { questions: [["1. " + TWO[0], ["A. Efficacy", "B. Safety and dose", "C. Effectiveness in daily use"], "Answer", false, "B. Safety and dose — " + PHASE1],
    ["2. " + TWO[1], ["A. A few dozen", "B. Several hundred", "C. Thousands"], "Answer", false, "C. Thousands — " + PHASE3]], controls: 0, score: false };
  await page.locator("#btnWorkspaceMenu").click();
  const [html] = await Promise.all([page.waitForEvent("download"), page.locator("#btnExportHtml").click()]);
  const standalone = await page.context().newPage();
  t.after(() => standalone.close());
  await standalone.setContent(await readFile(await html.path(), "utf8"));
  assert.deepEqual(await standalone.evaluate(`(${staticForm})(document)`), AS_WRITTEN, "the exported page");
  await standalone.locator("summary").first().click();
  assert.equal(await standalone.locator("details p").first().isVisible(), true, "the page still tests without script: the answer opens");
  assert.equal(await standalone.locator(".vis-quiz-key").isVisible(), false, "the answers after the questions are for paper");
  // print opens every disclosure (export.js), and on paper the answers stand together after the questions
  await page.evaluate(() => window.dispatchEvent(new Event("beforeprint")));
  assert.deepEqual(await page.evaluate(`(${staticForm})(document.getElementById("out"))`), { ...AS_WRITTEN, questions: AS_WRITTEN.questions.map(q => q.with(3, true)) }, "the printed page");
  await page.emulateMedia({ media: "print" });
  assert.deepEqual(await page.evaluate(() => [[...document.querySelectorAll("#out .vis-quiz-q details")].some(d => d.checkVisibility()), [...document.querySelectorAll("#out .vis-quiz-key li")].map(li => li.checkVisibility() && li.textContent)]),
    [false, ["1. " + AS_WRITTEN.questions[0][4], "2. " + AS_WRITTEN.questions[1][4]]]);
  await page.emulateMedia({ media: "screen" });
  await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));
  assert.equal(await card(page).locator(".quiz-score").textContent(), "Score: 1 of 2", "the quiz in the panel as it was left");
  await page.locator("#btnWorkspaceMenu").click();
  const [md] = await Promise.all([page.waitForEvent("download"), page.locator("#btnExport").click()]);
  assert.ok((await readFile(await md.path(), "utf8")).includes("**Vaccine trials**\n\n**1. What does a phase 1 trial check?**\n\n- A. Efficacy\n- B. Safety and dose\n- C. Effectiveness in daily use\n\n" +
    "Answer: **B**. Phase 1 gives the vaccine to a few dozen healthy volunteers to check safety and dose \\[S1\\].\n\n**2. How many people take part in phase 3?**\n\n- A. A few dozen\n- B. Several hundred\n- C. Thousands\n\n" +
    "Answer: **C**. Phase 3 compares it with a placebo in thousands of people \\[S1\\]."));
});

// what a quiz shows at one step: its elements with their classes, words and states, and the styles of its parts (a status line's words
// are what was last said, which Studio, drawn again on each visit to its tab, starts without)
function shape(host) {
  const walk = n => (n.nodeType === 3 ? (n.parentElement.matches(".vis-sr") ? "" : n.data.trim()) : n.nodeType !== 1 ? "" : `<${n.localName}${[...n.classList].filter(c => c !== "markdown").map(c => "." + c).join("")}${n.checked ? ":checked" : ""}${n.disabled ? ":disabled" : ""}>`
    + [...n.childNodes].map(walk).join(""));
  const look = sel => { const el = host.querySelector(sel), s = el && getComputedStyle(el); return s && [s.fontSize, s.fontWeight, s.lineHeight, s.textTransform, s.padding, s.marginTop, s.marginBottom, s.borderWidth, s.borderStyle, s.borderRadius, s.minHeight, s.color, s.backgroundColor]; };
  return { tree: [...host.childNodes].map(walk).join(""), looks: [".quiz-q legend", ".quiz-text", ".quiz-option", ".quiz-option span", ".quiz-option input", ".quiz-mark", ".quiz-why", ".quiz-why p", ".quiz-score", ".quiz-miss", ".quiz-miss .hint", "button.primary"].map(look) };
}

test("Studio's quiz and a quiz card are one flow and one look: the same elements, words and styles at each step", async t => {
  const page = await panel(t);
  await answer(page, fence({ blocks: [VACCINE] }));
  await page.locator("#tabStudio").click();
  await page.locator("#studioKinds button", { hasText: "Quiz" }).click();
  await page.evaluate(questions => { testAnswers.push(JSON.stringify({ questions })); }, [{ question: TWO[0], options: VACCINE.items[0].options, answer: 1, explanation: PHASE1 },
    { question: TWO[1], options: VACCINE.items[1].options, answer: 2, explanation: PHASE3 }]);
  await page.locator("#btnStudioMake").click();
  await page.locator(".studio-body .quiz-q").waitFor();
  const studio = page.locator(".studio-body"), quiz = page.locator("#sumBody .vis-quiz");
  // each is measured on screen, in its own tab: at 380 px Studio and the answer are not shown together
  const seen = async (tab, root) => { await page.locator(tab).click(); return root.evaluate(shape); };
  const same = async where => assert.deepEqual(await seen("#tabSummary", quiz), await seen("#tabStudio", studio), where);
  const work = async steps => { for (const [tab, root] of [["#tabStudio", studio], ["#tabSummary", quiz]]) { await page.locator(tab).click(); for (const step of steps) await step(root); } };
  const press = name => root => root.getByRole("button", { name }).click(), pick = label => root => root.getByLabel(label, { exact: true }).check();
  await same("a question");
  await work([pick("Efficacy"), press("Check answer")]);
  await same("after a wrong pick");
  await work([press("Next question"), pick("A few dozen"), press("Check answer"), press("See your score")]);
  await same("the score");
});

test("a quiz card fits the panel at 320, 380 and 1240 px in both themes, and passes axe, at a question, checked and at the score", async t => {
  for (const width of [320, 380, 1240]) {
    const page = await panel(t, { width, height: 900 });
    await page.evaluate(`window.cardProblems = ${cardProblems}`);
    await page.addScriptTag({ path: require.resolve("axe-core/axe.min.js") });
    await answer(page, fence({ title: "Vaccine trials", blocks: [VACCINE] }));
    const quiz = card(page), checks = [];
    const look = async where => {
      for (const theme of ["light", "dark"]) {
        const got = await page.evaluate(async theme => {
          applyAppearance({ theme });
          await document.fonts.ready;
          const run = await axe.run(document.getElementById("sumBody"), { runOnly: ["wcag2a", "wcag2aa", "wcag21aa", "best-practice"] });
          // a control a finger can land on: 24 px at least (WCAG 2.5.8; a citation is a target inline in its sentence, which it exempts)
          const small = [...document.querySelectorAll("#sumBody .visual :is(button:not(.citation), label.quiz-option)")].filter(n => n.checkVisibility() && n.getBoundingClientRect().height < 24).map(n => n.textContent);
          return { problems: cardProblems(), small, violations: run.violations.map(v => ({ id: v.id, targets: v.nodes.map(n => n.target.join(" ")).slice(0, 3) })) };
        }, theme);
        checks.push([`${width} px, ${theme}, ${where}`, got]);
      }
    };
    await look("a question");
    await quiz.getByLabel("Efficacy", { exact: true }).check();
    await quiz.getByRole("button", { name: "Check answer" }).click();
    await look("checked");
    await quiz.getByRole("button", { name: "Next question" }).click();
    await quiz.getByLabel("Thousands", { exact: true }).check();
    await quiz.getByRole("button", { name: "Check answer" }).click();
    await quiz.getByRole("button", { name: "See your score" }).click();
    await look("the score");
    for (const [where, got] of checks) assert.deepEqual(got, { problems: [], small: [], violations: [] }, where);
  }
});
