// README, Export: the Markdown export is the conversation as text. A page chooses its own title, and the export puts that title and the
// source list in front of the conversation, so they get what the conversation gets: what the panel does not draw stays out, read as a
// Markdown viewer that keeps raw HTML would read it, and an ordinary title is written as it is.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { openPanel } = require("./harness.cjs");

async function exported(page, title) {
  await page.evaluate(title => {
    workspace = { id: "w", multi: true, nextRef: 1, sources: [{ id: "s", ref: "S1", title, url: "https://example.test/k", kind: "article", status: "ready", text: "Kiln text." }] };
    copyLog = ["**Q: How hot?**", "Cone 6 [S1]."];
  }, title);
  const [download] = await Promise.all([page.waitForEvent("download"), page.evaluate(() => exportConversation())]);
  const chunks = [];
  for await (const chunk of await download.createReadStream()) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

test("a page title with HTML in it does not reach the Markdown export as HTML, and an ordinary one is written as it was", async t => {
  const page = await openPanel(t);
  const hostile = await exported(page, 'Kiln guide <img src=x onerror="alert(1)">');
  const read = await page.evaluate(text => {
    const doc = new DOMParser().parseFromString(new marked.Marked().parse(text), "text/html"), outside = [...doc.body.querySelectorAll("*")].filter(node => !node.closest("pre, code"));
    return { elements: outside.map(node => node.localName).filter(tag => ["script", "iframe", "img", "svg", "object", "embed"].includes(tag)), handlers: outside.flatMap(node => [...node.attributes].map(a => a.name).filter(a => a.startsWith("on"))), title: doc.querySelector("h1")?.textContent.trim() };
  }, hostile);
  assert.deepEqual(read, { elements: [], handlers: [], title: "Kiln guide" });
  // the source line ends with what was read of it: all of "Kiln text.", 10 characters
  assert.equal(await exported(page, "Kiln guide"), "# Kiln guide\n\n- [S1] Kiln guide — https://example.test/k · Read: all 10 characters\n\n**Q: How hot?**\n\n---\n\nCone 6 [S1].\n");
});
