const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const until = async pred => { for (let i = 0; !pred(); i++) { if (i > 4000) throw new Error("timeout"); await tick(); } };
const sse = (content, finish_reason = "stop") => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content }, finish_reason }] })}\n\ndata: [DONE]\n\n`);
const source = id => ({ id: "s" + id, ref: "S1", title: "Doc " + id, url: "https://example.test/" + id, status: "loaded", kind: "article", text: "Text of " + id + ". " });

// A saved workspace whose one question was answered up to the length limit, so its answer offers Continue
async function cutOff(h, id) {
  h.ctx.s = source(id); h.ctx.id = id;
  h.run("workspace = { id, sources: [s] }; conversationTurns = []; chatMessages = []; copyLog = []");
  h.node("chatInput").value = "Question of " + id;
  const asked = h.run("sendFollowUp()"), n = h.calls.length;
  await until(() => h.calls.length > n);
  h.calls.at(-1).resolve(sse("Answer of " + id + ", cut", "length"));
  await asked;
  await h.run("saveConversation()");
}

async function askNext(h, question) {
  h.node("chatInput").value = question;
  const asked = h.run("sendFollowUp()"), n = h.calls.length;
  await until(() => h.calls.length > n);
  const sent = h.calls.at(-1).body.messages.map(m => String(m.content));
  h.calls.at(-1).resolve(sse("Yes."));
  await asked;
  return sent;
}

// A Continue or Regenerate stopped because another workspace took the panel's place belongs to the workspace it was asked in: the
// workspace that replaced it gets no turn of it, on screen, in its next question or in what it saves
for (const [action, replace] of [["Continue", "opening another workspace from History"], ["Regenerate", "a new page summary"]]) test(`a ${action} cut short by ${replace} leaves the new conversation alone`, async () => {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: true, followUps: "off" } });
  await h.run("init()");
  await cutOff(h, "Y");
  await cutOff(h, "X");
  const running = h.run(action === "Continue" ? "continueAnswer(turnBox.get(conversationTurns.at(-1)).a)" : "regenerateLast()");
  await until(() => h.calls.length === 3);
  if (replace.includes("History")) await h.run('restoreConversation("Y")');
  else {
    const summary = h.run('summarize("auto")');
    await until(() => h.calls.length === 4);
    h.calls[3].resolve(sse("Summary of the new page."));
    await summary;
  }
  await running;
  const asked = replace.includes("History") ? ["Question of Y"] : [];
  assert.deepEqual(JSON.parse(h.run("JSON.stringify(conversationTurns.map(t => t.question))")), asked);
  assert.equal((await askNext(h, "And now?")).some(text => text.includes("of X")), false);
  if (asked.length) assert.deepEqual(await h.run('storeHistory("get", "Y").then(e => JSON.stringify(e.turns.map(t => t.question)))'), JSON.stringify(["Question of Y", "And now?"]));
});
