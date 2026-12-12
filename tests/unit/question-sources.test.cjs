const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const answer = text => new Response("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\ndata: [DONE]\n\n");

// Providers in questionSources return attachment-shaped items for one question. The expected wire
// format is the 0.9.3 attachment block, "--- attached file [S#]: name ---" followed by the text.
test("question source items join that question as cited sources and do not persist as attachments", async () => {
  const h = panel();
  await h.run("init()");
  h.run('chatMessages = [{ role: "assistant", content: "summary" }]');
  h.run('questionSources.push(async (question, signal) => question.includes("library") && !signal.aborted ? [{ name: "Saved note", text: "Kilns fire at 1,280 degrees.", kind: "library" }] : [])');

  h.node("chatInput").value = "what does my library say?";
  const first = h.run("sendFollowUp()");
  while (!h.calls.length) await tick();
  assert.equal(h.calls[0].body.messages.at(-1).content, "what does my library say?\n\n--- attached file [S1]: Saved note ---\nKilns fire at 1,280 degrees.");
  h.calls[0].resolve(answer("It says 1,280 degrees [S1]."));
  await first;
  const added = h.run("workspace.sources.map(s => [s.ref, s.title, s.kind, s.status])");
  assert.deepEqual(JSON.parse(JSON.stringify(added)), [["S1", "Saved note", "library", "context"]]);
  assert.equal(h.run("conversationTurns[0].question"), "what does my library say?  📎 Saved note");
  assert.equal(h.run("attachments.length"), 0);

  h.node("chatInput").value = "anything else?";
  const second = h.run("sendFollowUp()");
  while (h.calls.length < 2) await tick();
  assert.equal(h.calls[1].body.messages.at(-1).content, "anything else?");
  h.calls[1].resolve(answer("No."));
  await second;
});

test("a question with only provider material does not pull in the current tab", async () => {
  const h = panel();
  await h.run("init()");
  h.run('questionSources.push(async () => [{ name: "Saved note", text: "Kilns fire at 1,280 degrees.", kind: "library" }])');
  h.node("chatInput").value = "what temperature?";
  const asked = h.run("sendFollowUp()");
  while (!h.calls.length) await tick();
  const sources = h.run("workspace.sources.map(s => s.title)");
  assert.deepEqual(JSON.parse(JSON.stringify(sources)), []);
  h.calls[0].resolve(answer("1,280 degrees [S1]."));
  await asked;
});
