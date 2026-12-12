// README, Notes: tick Include notes in context to send them with questions. With it unticked, they are not sent.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { panel } = require("./loader.cjs");

const tick = () => new Promise(setImmediate);
const sse = text => new Response(`data: ${JSON.stringify({ choices: [{ delta: { content: text }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`);

async function ask(h, question) {
  const before = h.calls.length;
  h.node("chatInput").value = question;
  const asked = h.run("sendFollowUp()");
  for (let i = 0; i < 400 && h.calls.length === before; i++) await tick();
  h.calls[before]?.resolve(sse("An answer."));
  await asked;
  return JSON.stringify(h.calls[before]?.body ?? "");
}

test("switching Include notes in context off stops sending the notes", async () => {
  const h = panel({ stored: { endpoint: "http://localhost:8000", model: "test-model", rememberHistory: true, followUps: "off", libraryTools: "off" } });
  await h.run("init()");
  h.run('workspace = { id: "W", multi: true, nextRef: 1, sources: [{ id: "s", ref: "S1", title: "Doc", url: "https://example.test/", kind: "article", status: "loaded", text: "Kiln text. ".repeat(20) }] }; renderWorkspace()');
  await h.run('notePin({ kind: "note", title: "mine", md: "My reminder: the gate code is 4471." })');
  const include = async on => { h.node("notesInclude").checked = on; await h.node("notesInclude").listeners.change(); };
  await include(true);
  assert.ok((await ask(h, "First question?")).includes("gate code"), "sent while the switch is on");
  await include(false);
  assert.equal((await ask(h, "Second question?")).includes("gate code"), false, "not sent once it is off");
  await include(true);
  assert.ok((await ask(h, "Third question?")).includes("gate code"), "sent again once it is back on");
});
