// Shared by the library-tools tests: a library of the thirty fixture sources, and helpers that ask the fake model a question and read what
// it was sent. The fake model answers with the chat completion chunks a test gives it (harness.cjs).
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");
const { DAY, makeEntries, seed } = require("./library-util.cjs");

// a turn of the fake model that calls tools (OpenAI chat chunks, as tests/fixtures/tool-streams.cjs documents them)
const calls = (...list) => ({ chunks: [{ choices: [{ delta: { tool_calls: list.map(([name, args], index) => ({ index, id: `call_${name}_${index}_${JSON.stringify(args).length}`, type: "function", function: { name, arguments: JSON.stringify(args) } })) }, finish_reason: "tool_calls" }] }] });
const ready = async (t, entries = makeEntries(Date.now() - 9 * DAY), options) => {
  const page = await openPanel(t, options);
  await seed(page, entries);
  return page;
};
const ask = async (page, question, answers) => {
  await page.evaluate(answers => testAnswers.push(...answers), answers);
  await page.locator("#chatInput").fill(question);
  await page.locator("#btnSend").click();
  await page.waitForFunction(() => !document.getElementById("btnSend").disabled);
  assert.equal(await page.locator("#err").isVisible(), false, await page.locator("#err").textContent());
};
const requests = page => page.evaluate(() => testRequests.map(r => r.body));
const toolText = body => body.messages.filter(m => m.role === "tool").map(m => m.content);
// the fake model as its server's model list would describe it (discovery puts it in the connection's catalog)
const listed = (page, entry = {}) => page.evaluate(entry => saveCfg({ catalogs: { [cfg.selection.connectionId]: catalogWith(cfg.selection.connectionId, [{ id: "test-model", ctx: 1000000, ...entry }]) } }), entry);

module.exports = { calls, ready, ask, requests, toolText, listed };
