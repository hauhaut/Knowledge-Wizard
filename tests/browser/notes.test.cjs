const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

const tabs = page => page.locator("#readerTabs [role=tab]").evaluateAll(t => t.map(x => [x.textContent, x.getAttribute("aria-selected")]));
const ask = async (page, question, answer) => {
  await page.evaluate(answer => { testAnswers.push(answer); }, answer);
  await page.locator("#chatInput").fill(question);
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => !document.getElementById("btnSend").disabled && document.querySelector(".chat-a .answer-tools"));
};
const stored = page => page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()));
const addNote = async (page, md) => {
  await page.locator("#tabNotes").click();
  await page.locator("#noteInput").fill(md);
  await page.getByRole("button", { name: "Add note" }).click();
  await page.waitForFunction(count => document.querySelectorAll("#noteList .note").length === count, (await stored(page)).length);
};

test("Notes is the third reader tab and Studio the fourth, reached by click and by the arrow keys", async t => {
  const page = await openPanel(t);
  assert.deepEqual(await tabs(page), [["Conversation", "true"], ["Sources", "false"], ["Notes", "false"], ["Studio", "false"]]);
  assert.equal(await page.locator("#notesView").isVisible(), false);
  await page.locator("#tabNotes").click();
  assert.equal(await page.locator("#notesView").isVisible(), true);
  assert.deepEqual([await page.locator("#out").isVisible(), await page.locator("#sourceView").isVisible()], [false, false]);
  await page.keyboard.press("ArrowRight");
  assert.deepEqual((await tabs(page)).map(x => x[1]), ["false", "false", "false", "true"]);
  assert.equal(await page.locator("#studioView").isVisible(), true);
  await page.keyboard.press("ArrowRight");
  assert.deepEqual((await tabs(page)).map(x => x[1]), ["true", "false", "false", "false"], "the arrow keys wrap around");
  await page.locator("#tabSummary").focus();
  await page.keyboard.press("ArrowRight");
  assert.deepEqual((await tabs(page)).map(x => x[1]), ["false", "true", "false", "false"]);
  await page.keyboard.press("End");
  assert.deepEqual((await tabs(page)).map(x => x[1]), ["false", "false", "false", "true"]);
  assert.equal(await page.evaluate(() => document.activeElement.id), "tabStudio");
  await page.keyboard.press("Home");
  assert.deepEqual((await tabs(page)).map(x => x[1]), ["true", "false", "false", "false"]);
});

test("a note written in Markdown is rendered and saved, and is found again under All notes after a reload", async t => {
  const page = await openPanel(t);
  await addNote(page, "Remember **cone 6**:\n\n- 1,222 °C\n- slow cool");
  assert.equal(await page.locator("#noteList .note-body strong").textContent(), "cone 6");
  assert.deepEqual(await page.locator("#noteList .note-body li").allTextContents(), ["1,222 °C", "slow cool"]);
  assert.equal(await page.locator("#noteInput").inputValue(), "");
  const [note] = await stored(page);
  assert.deepEqual([note.kind, note.md, note.title, note.workspaceId === await page.evaluate(() => workspace.id)], ["note", "Remember **cone 6**:\n\n- 1,222 °C\n- slow cool", "Remember cone 6:", true]);
  await page.reload();
  await page.locator("#tabNotes").click();
  await page.waitForFunction(() => document.getElementById("noteEmpty").hidden === false);
  await page.locator("#notesScope").selectOption("all");
  await page.locator("#noteList .note").first().waitFor();
  assert.deepEqual(await page.locator("#noteList .note-body li").allTextContents(), ["1,222 °C", "slow cool"]);
});

test("an answer is pinned with its question and the sources it cites, and its citation still opens the source", async t => {
  const page = await openPanel(t);
  await ask(page, "What is cone 6?", "It is 1,222 °C [S1].");
  const pin = page.locator(".chat-a .answer-tools button").nth(1);
  assert.equal(await pin.textContent(), "Pin to notes");
  await pin.click();
  assert.equal(await pin.textContent(), "Pinned");
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const [note] = await stored(page);
  assert.deepEqual([note.kind, note.title, note.url, note.md], ["answer", "What is cone 6?", "", "**Q: What is cone 6?**\n\nIt is 1,222 °C [S1].\n\n---\nSources:\n- [S1] Document 1 — https://example.test/doc-1"]);
  await page.locator("#tabNotes").click();
  assert.equal(await page.locator("#noteList .badge").textContent(), "Answer");
  assert.equal(await page.locator("#noteList .note-body .citation").count(), 2, "the answer's [S1] and the one in its source list");
  await page.locator("#noteList .note-body .citation").first().click();
  assert.equal(await page.locator("#sourceView").isVisible(), true);
});

test("a selection from the conversation and a passage from the evidence pane are pinned as quotes", async t => {
  const page = await openPanel(t);
  await ask(page, "What is cone 6?", "Stoneware is fired at cone 6 in most studios.");
  await page.locator("#tabNotes").click();
  assert.equal(await page.locator("#btnPinSelection").isDisabled(), true);
  await page.locator("#tabSummary").click();
  await page.evaluate(() => {
    const text = document.querySelector(".chat-a p").firstChild, range = document.createRange();
    range.setStart(text, 0); range.setEnd(text, "Stoneware is fired at cone 6".length);
    getSelection().removeAllRanges(); getSelection().addRange(range);
    document.getElementById("out").dispatchEvent(new Event("pointerup", { bubbles: true }));
  });
  await page.locator("#tabNotes").click();
  assert.match(await page.locator("#noteSelectionHint").textContent(), /Stoneware is fired at cone 6/);
  await page.locator("#btnPinSelection").click();
  await page.evaluate(() => { inspectSource("S1", 0, "Source 1 full text."); });
  const passage = await page.locator("#evidencePassage").textContent();
  assert.ok(passage.startsWith("Source 1 full text. Source 1 full text."));
  await page.locator("#btnPinPassage").click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 2));
  const notes = (await stored(page)).sort((a, b) => a.created - b.created);
  assert.deepEqual(notes.map(n => [n.kind, n.title, n.md]), [
    ["selection", "Stoneware is fired at cone 6", "> Stoneware is fired at cone 6"],
    ["passage", "Document 1", `> ${passage}\n>\n> — [S1] Document 1`],
  ]);
  assert.equal(notes[1].url, "https://example.test/doc-1");
});

test("a note can be edited and deleted", async t => {
  const page = await openPanel(t);
  await addNote(page, "first draft");
  await page.getByRole("button", { name: /^Edit note/ }).click();
  await page.locator("#noteList textarea").fill("second **draft**");
  await page.getByRole("button", { name: "Save" }).click();
  await page.locator("#noteList .note-body strong").waitFor();
  assert.equal(await page.locator("#noteList .note-body").evaluate(body => body.innerText.trim()), "second draft");
  const [note] = await stored(page);
  assert.deepEqual([note.md, note.updated >= note.created], ["second **draft**", true]);
  await page.getByRole("button", { name: /^Delete note/ }).click();
  await page.waitForFunction(() => document.querySelectorAll("#noteList .note").length === 0);
  assert.deepEqual(await stored(page), []);
  assert.equal(await page.locator("#noteEmpty").isVisible(), true);
});

test("Include notes in context sends this workspace's notes with each question, and the choice is saved with the workspace", async t => {
  const page = await openPanel(t);
  await ask(page, "What is cone 6?", "A temperature.");
  await addNote(page, "Cone 6 is 1,222 °C.");
  await addNote(page, "Cool slowly.");
  await ask(page, "Without notes?", "Fine.");
  assert.doesNotMatch(await page.evaluate(() => testRequests.at(-1).body.messages.at(-1).content), /attached file/);
  await page.locator("#tabNotes").click();
  await page.getByLabel("Include notes in context").check();
  await ask(page, "With notes?", "Fine.");
  const content = await page.evaluate(() => testRequests.at(-1).body.messages.at(-1).content);
  assert.match(content, /^With notes\?\n\n--- attached file \[S\d+\]: Notes ---\nCone 6 is 1,222 °C\.\n\n---\n\nCool slowly\.$/);
  assert.equal(await page.evaluate(async () => (await storeHistory("get", workspace.id)).includeNotes), true);
  await page.reload();
  await page.evaluate(async () => { await restoreConversation((await storeHistory("getAll"))[0].id); });
  await page.locator("#tabNotes").click();
  assert.equal(await page.getByLabel("Include notes in context").isChecked(), true);
  const sources = await page.evaluate(() => workspace.sources.map(s => [s.title, s.kind]));
  assert.ok(sources.some(([title, kind]) => title === "Notes" && kind === "notes"));
});

// README: tick Include notes in context to send them with questions. Each question carries the notes as they are then, once: the copy
// an earlier question took is switched off when the notes change, and switched on again when they change back
test("Include notes in context sends the notes as they are now, once, however often they changed", async t => {
  const page = await openPanel(t);
  await ask(page, "What is cone 6?", "A temperature.");
  await page.locator("#tabNotes").click();
  await page.getByLabel("Include notes in context").check();
  const sent = () => page.evaluate(() => testRequests.at(-1).body.messages.map(m => typeof m.content === "string" ? m.content : m.content.map(p => p.text || "").join("")).join("\n"));
  const count = (text, words) => text.split(words).length - 1;
  await addNote(page, "Note A says alpha.");
  await ask(page, "First?", "One.");
  await addNote(page, "Note B says beta.");
  await ask(page, "Second?", "Two.");
  await addNote(page, "Note C says gamma.");
  await ask(page, "Third?", "Three.");
  const third = await sent();
  assert.deepEqual([count(third, "Note A says alpha."), count(third, "Note B says beta."), count(third, "Note C says gamma.")], [1, 1, 1]);
  assert.deepEqual(await page.evaluate(() => workspace.sources.filter(s => s.kind === "notes").map(s => s.included !== false)), [false, false, true]);
  await page.evaluate(() => dbRun("notes", "readonly", s => s.getAll()).then(notes => dbRun("notes", "readwrite", s => notes.filter(n => n.md === "Note C says gamma.").forEach(n => s.delete(n.id)))));
  await ask(page, "Fourth?", "Four.");
  const fourth = await sent();
  assert.deepEqual([count(fourth, "Note A says alpha."), count(fourth, "Note B says beta."), count(fourth, "Note C says gamma.")], [1, 1, 0]);
  assert.deepEqual(await page.evaluate(() => workspace.sources.filter(s => s.kind === "notes").map(s => s.included !== false)), [false, true, false]);
});

test("notes of other workspaces are listed under All notes, without live citations, and open their conversation", async t => {
  const page = await openPanel(t);
  await ask(page, "What is cone 6?", "It is 1,222 °C [S1].");
  await page.locator(".chat-a .answer-tools button").nth(1).click();
  await page.waitForFunction(() => dbRun("notes", "readonly", s => s.count()).then(n => n === 1));
  const first = await page.evaluate(() => workspace.id);
  await page.evaluate(() => { newWorkspace(); });
  await page.locator("#tabNotes").click();
  await page.waitForFunction(() => document.getElementById("noteEmpty").hidden === false);
  await page.locator("#notesScope").selectOption("all");
  await page.locator("#noteList .note").waitFor();
  assert.equal(await page.locator("#noteList .citation").count(), 0, "[S1] of another workspace is not this workspace's S1");
  assert.match(await page.locator("#noteList .note-body").textContent(), /It is 1,222 °C \[S1\]\./);
  await page.getByRole("button", { name: /^Open conversation/ }).click();
  await page.waitForFunction(id => workspace.id === id, first);
  assert.equal(await page.locator("#viewMain").isVisible(), true);
});

test("notes are searchable in the library as notes of their workspace", async t => {
  const page = await openPanel(t);
  await addNote(page, "Quokkas live on Rottnest Island.");
  // Whether the library holds the note is read from its list of documents, which a plain function can see: waitForFunction ends on
  // the first call of an async one, whatever it resolves with, since the promise it returns is truthy (Playwright 1.63, measured)
  const noted = () => [...libraryDocs.keys()].filter(doc => doc.startsWith("note:")).length;
  await page.waitForFunction(noted, null, { timeout: 8000 });
  const hits = await page.evaluate(() => libraryQuery("quokkas rottnest"));
  assert.equal(hits.length, 1);
  assert.deepEqual([hits[0].kind, hits[0].title, hits[0].workspaceId === await page.evaluate(() => workspace.id), hits[0].doc.startsWith("note:")], ["note", "Quokkas live on Rottnest Island.", true, true]);
  await page.getByRole("button", { name: /^Delete note/ }).click();
  await page.waitForFunction(() => ![...libraryDocs.keys()].some(doc => doc.startsWith("note:")), null, { timeout: 8000 });
  assert.deepEqual(await page.evaluate(() => libraryQuery("quokkas rottnest")), []);
});

test("in the expanded workspace the conversation stays beside Sources or Notes", async t => {
  const page = await openPanel(t, { width: 1280, height: 800 });
  await page.goto(page.url() + "?expanded=1");
  await page.waitForFunction(() => document.getElementById("target").textContent.includes("Document 1"));
  const visible = () => page.evaluate(() => ["out", "sourceView", "notesView"].map(id => !document.getElementById(id).hidden));
  assert.deepEqual(await visible(), [true, true, false]);
  await page.locator("#tabNotes").click();
  assert.deepEqual(await visible(), [true, false, true]);
  const boxes = await page.evaluate(() => ["out", "notesView"].map(id => document.getElementById(id).getBoundingClientRect()).map(r => [Math.round(r.left), Math.round(r.right)]));
  assert.ok(boxes[0][1] <= boxes[1][0] + 1, "conversation on the left, notes on the right: " + JSON.stringify(boxes));
  assert.equal(await page.locator("#tabSummary").isVisible(), false, "the conversation is always there, so it is not one of the pane's tabs");
  await page.evaluate(() => selectReader("summary"));
  assert.deepEqual(await visible(), [true, false, true], "showing the conversation keeps the pane beside it");
  await page.locator("#tabSources").click();
  assert.deepEqual(await visible(), [true, true, false]);
});
