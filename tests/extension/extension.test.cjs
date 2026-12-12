const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServer } = require("node:http");
const { resolve } = require("node:path");
const { chromium } = require("playwright");
const started = require("../launch.cjs");

for (const destination of ["window", "tab"]) test(`installed extension captures pixels and moves its workspace to a ${destination}`, async t => {
  const requests = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/chat/completions") {
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      requests.push(JSON.parse(Buffer.concat(chunks).toString()));
      res.setHeader("Content-Type", "text/event-stream");
      res.end('data: {"choices":[{"delta":{"content":"Dashboard summary"}}]}\n\ndata: [DONE]\n\n');
    } else {
      res.setHeader("Content-Type", "text/html");
      if (req.url === "/notes") await new Promise(resolve => setTimeout(resolve, 150));
      const notes = req.url === "/notes" ? '<article><h1>Capacity report</h1><p>The following limit applies to production deployments.</p><p>The server <strong>supports 250000 tokens</strong> per request.</p><p>Concurrent requests share the available cache.</p><p>' + 'Each request needs enough available capacity for its input and generated answer. '.repeat(20) + '</p></article>' : '';
      res.end('<!doctype html><title>Canvas dashboard</title><style>body{margin:0;background:#18344c;color:white}article{margin:1800px 40px 300px;font:20px/1.7 sans-serif}</style><canvas width="960" height="640"></canvas>' + notes + '<script>const ctx=document.querySelector("canvas").getContext("2d");ctx.fillStyle="#18344c";ctx.fillRect(0,0,960,640);ctx.fillStyle="white";ctx.font="40px sans-serif";ctx.fillText("Orders: 42",600,70);</script>');
    }
  });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const origin = `http://127.0.0.1:${server.address().port}`, extension = resolve(__dirname, "../..");
  const context = await started(() => chromium.launchPersistentContext("", {
    channel: "chromium", headless: true, locale: "en-US", viewport: { width: 960, height: 640 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  }));
  t.after(() => context.close());
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const id = new URL(worker.url()).host;
  await worker.evaluate(endpoint => chrome.storage.local.set({ endpoint, model: "fixture-model", rememberHistory: false, followUps: "off" }), origin);
  const dashboard = await context.newPage(); await dashboard.goto(origin);
  const panel = await context.newPage(); await panel.goto(`chrome-extension://${id}/src/panel/panel.html`);
  await panel.evaluate(() => panelReady);
  await dashboard.bringToFront();
  await panel.evaluate(() => summarize("visual"));
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.equal(requests.length, 1);
  const image = requests[0].messages[1].content.find(p => p.type === "image_url");
  assert.ok(image.image_url.url.startsWith("data:image/png;base64,"));
  const pixel = await panel.evaluate(async () => {
    const image = conversationSource.image;
    const bitmap = await createImageBitmap(await (await fetch(image.url)).blob());
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
    canvas.getContext("2d").drawImage(bitmap, 0, 0); bitmap.close();
    return { width: image.width, height: image.height, rgba: [...canvas.getContext("2d").getImageData(0, 0, 1, 1).data], text: conversationSource.text };
  });
  assert.deepEqual(pixel, { width: 960, height: 640, rgba: [24, 52, 76, 255], text: "" });
  for (const value of [99, 123]) {
    await dashboard.evaluate(value => { ctx.fillStyle = "#18344c"; ctx.fillRect(0, 0, 960, 640); ctx.fillStyle = "white"; ctx.fillText("Orders: " + value, 600, 70); }, value);
    await panel.evaluate(async () => {
      document.getElementById("refreshCapture").checked = true;
      document.getElementById("chatInput").value = "Read the current dashboard";
      await sendFollowUp();
    });
    assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  }
  assert.equal(requests.length, 3);
  const images = requests[2].messages.flatMap(m => Array.isArray(m.content) ? m.content.filter(p => p.type === "image_url") : []);
  assert.equal(images.length, 1);
  assert.notEqual(images[0].image_url.url, image.image_url.url);
  await panel.evaluate(async () => {
    await openFocusArea(conversationSource);
    document.getElementById("focusName").value = "Orders";
    for (const [id, value] of [["cropX", 590], ["cropY", 20], ["cropWidth", 330], ["cropHeight", 100]]) document.getElementById(id).value = value;
    document.getElementById("focusForm").requestSubmit();
  });
  await panel.waitForFunction(() => attachments.length === 1);
  await dashboard.evaluate(() => { ctx.fillStyle = "#18344c"; ctx.fillRect(0, 0, 960, 640); ctx.fillStyle = "white"; ctx.fillText("Orders: 456", 600, 70); });
  await panel.evaluate(() => refreshSource(attachments[0]));
  assert.equal(await panel.locator("#err").isVisible(), false, await panel.locator("#err").textContent());
  assert.deepEqual(await panel.evaluate(() => [attachments[0].image.width, attachments[0].image.height, attachments[0].image.url !== attachments[0].previous.image.url]), [330, 100, true]);
  await dashboard.setViewportSize({ width: 1000, height: 640 });
  await panel.evaluate(() => refreshSource(attachments[0]));
  assert.match(await panel.locator("#err").textContent(), /viewport/);
  await dashboard.setViewportSize({ width: 960, height: 640 });
  await panel.evaluate(() => { document.getElementById("focusDialog").close(); attachments = []; hideError(); });
  const popoutPage = context.waitForEvent("page");
  await panel.locator("#btnWorkspaceMenu").click();
  await panel.locator(destination === "tab" ? "#btnOpenTab" : "#btnExpand").click();
  const popout = await popoutPage;
  await popout.waitForLoadState("domcontentloaded");
  await popout.waitForFunction(() => workspace.sources.length === 1);
  assert.equal(await popout.evaluate(() => conversationSource.image.url), images[0].image_url.url);
  assert.equal(await panel.evaluate(() => workspace.sources.length), 0);
  const extra = await context.newPage(); await extra.goto(origin + "/notes");
  await dashboard.bringToFront();
  await popout.locator("#btnTabs").click();
  assert.ok((await popout.locator("#tabChoices").textContent()).includes("Canvas dashboard"), "source picker includes tabs from the source window");
  await popout.locator("#btnAddTabs").click();
  assert.equal(new URL(popout.url()).searchParams.has("handoff"), false, "consumed handoff is removed for reloads");
  assert.equal(await popout.evaluate(() => chrome.windows.getCurrent().then(w => w.type)), destination === "tab" ? "normal" : "popup");
  await popout.bringToFront();
  await popout.evaluate(async () => {
    document.getElementById("refreshCapture").checked = true;
    document.getElementById("chatInput").value = "Read from the workspace window";
    await sendFollowUp();
  });
  assert.equal(await popout.locator("#err").isVisible(), false, await popout.locator("#err").textContent());
  assert.equal(requests.length, 4);
  assert.equal(await popout.evaluate(async () => {
    const own = await chrome.tabs.getCurrent();
    const [active] = await chrome.tabs.query({ active: true, windowId: own.windowId });
    return own.id === active.id;
  }), true, "capture returns to the workspace");
  await popout.evaluate(() => saveCfg({ rememberHistory: true }));
  await popout.locator("#chatInput").fill("Continue this research");
  await popout.evaluate(() => saveConversation());
  await popout.reload();
  await popout.waitForFunction(() => workspace.sources.length === 1);
  assert.equal(await popout.locator("#chatInput").inputValue(), "Continue this research");
  assert.equal(await popout.locator("#err").isVisible(), false);
  await popout.evaluate(async url => {
    await addTabSources(await chrome.tabs.query({ url }));
    const source = workspace.sources.at(-1);
    await prepareSource(source, new AbortController().signal); source.status = "loaded";
    renderWorkspace(); selectReader("summary");
    renderInto(document.getElementById("sumBody"), `“The server **supports 250000 tokens** per request.” [${source.ref}]`);
  }, origin + "/notes");
  await popout.locator(".citation").click();
  assert.equal(await popout.locator("#passageKind").textContent(), "Matched passage");
  const original = await extra.locator("article").innerHTML();
  await popout.locator("#btnOpenEvidence").click();
  await popout.waitForFunction(() => document.getElementById("evidenceStatus").textContent.startsWith("Passage selected"));
  assert.equal(await extra.evaluate(() => getSelection().toString()), "The server supports 250000 tokens per request.");
  assert.equal(await extra.locator("article").innerHTML(), original, "highlight preserves the source DOM");
  assert.equal(await extra.evaluate(() => {
    const rect = getSelection().getRangeAt(0).getBoundingClientRect();
    return rect.top >= 0 && rect.bottom <= innerHeight;
  }), true, "original-page selection is visible");
  assert.equal(await popout.evaluate(async url => (await chrome.tabs.query({ active: true })).some(t => t.url === url), origin + "/notes"), true);
  await extra.close();
  const reopened = context.waitForEvent("page");
  await popout.locator("#btnOpenEvidence").click();
  const sourcePage = await reopened;
  await sourcePage.waitForLoadState();
  await popout.waitForFunction(() => !document.getElementById("btnOpenEvidence").disabled);
  assert.equal(await popout.locator("#evidenceStatus").textContent(), "Passage selected on the original page.");
  assert.equal(await sourcePage.evaluate(() => getSelection().toString()), "The server supports 250000 tokens per request.");
  await sourcePage.evaluate(() => {
    const article = document.querySelector("article");
    article.style.cssText = "height:400px;overflow:auto;margin:1200px 40px 800px";
    article.innerHTML = '<p>' + 'Earlier material. '.repeat(500) + 'The server <strong>supports 250000 tokens</strong> per request. ' + 'Later material. '.repeat(2000) + '</p>';
    getSelection().removeAllRanges();
  });
  await popout.locator("#btnOpenEvidence").click();
  await popout.waitForFunction(() => !document.getElementById("btnOpenEvidence").disabled);
  assert.equal(await sourcePage.evaluate(() => {
    const selection = getSelection(), rect = selection.getRangeAt(0).getBoundingClientRect(), box = document.querySelector("article").getBoundingClientRect();
    return rect.top >= Math.max(0, box.top) && rect.bottom <= Math.min(innerHeight, box.bottom);
  }), true, "exact selection is visible inside a long paragraph and nested scroller");
});
