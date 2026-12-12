"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-commands-smoke.py

Prompts and Studio in the Firefox build: the / and @ lists as comboboxes driven with real keys, a prompt dropped into the question box,
the prompt library in Settings, the context menus Firefox itself accepts and rebuilds (built in a second copy of the background scripts,
which Firefox serves as a page, once the real one has finished its own rebuild), and Studio's table (a server that refuses response_format is asked in words), flashcards with an Anki
file, and a mind map drawn under the content security policy."""
import json
import sys
import time
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.common.keys import Keys
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

sys.stdout.reconfigure(encoding="utf-8")
# The driver cannot reach the page's let-bound state (cfg, workspace), so the page is driven through its functions and read through the DOM.
SETUP = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const live = window.fetch;
  window.sent = [];
  window.replies = [];
  const sse = text => new Response('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\ndata: [DONE]\n\n');
  window.fetch = async (url, options = {}) => {
    if (!String(url).endsWith('/chat/completions')) return live(url, options);
    const body = JSON.parse(options.body);
    window.sent.push(body);
    if (body.response_format) return new Response('{"error":{"message":"response_format type json_schema is not supported"}}', { status: 400 });
    return sse(window.replies.shift());
  };
  const conn = newConnection('local', 'http://127.0.0.1:9');
  await saveCfg({ connections: [conn], followUps: 'off' });
  await selectModel(conn.id, 'fixture-model');
  const source = { id: 'a', ref: 'S1', title: 'Capacity report', url: 'https://example.test/report', status: 'loaded', kind: 'article', text: 'Home\nThe server supports 250000 tokens per request.\nEnd of report.' };
  await importWorkspace(JSON.stringify({ format: 'knowledge-wizard', version: 1, workspace: { sources: [source], turns: [], copyLog: [] } }));
  selectReader('summary');
  done({ ok: true });
})().catch(error => done({ error: String(error), stack: String(error.stack).slice(0, 700) }));
"""
STUDIO = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const $ = id => document.getElementById(id), pause = ms => new Promise(r => setTimeout(r, ms));
  const until = async test => { for (let i = 0; i < 400 && !test(); i++) await pause(50); };
  const made = async (kind, reply, fill) => {
    window.replies.push(reply);
    selectReader('studio');
    document.querySelector(`#studioKinds [data-kind=${kind}]`).click();
    fill?.();
    const before = document.querySelectorAll('.studio-result').length;
    $('btnStudioMake').click();
    await until(() => document.querySelectorAll('.studio-result').length > before && !$('btnStop').offsetParent);
  };
  const out = {};
  // a table: the first request carries response_format and is refused, the second asks in words
  await made('table', '```json\n{"rows":[{"name":"Capacity","limit":"250000 tokens"},]}\n```', () => { $('studioColumns').value = 'Name\nLimit: with its unit'; });
  const result = document.querySelector('.studio-result');
  out.table = { title: result.querySelector('h2').textContent, hint: result.querySelector('.hint').textContent, head: [...result.querySelectorAll('th')].map(c => c.textContent), cells: [...result.querySelectorAll('tbody td')].map(c => c.textContent), requests: window.sent.map(b => !!b.response_format), error: $('err').hidden ? '' : $('err').textContent };
  // flashcards, practised once, and the Anki file as the browser would be handed it
  const files = [], real = URL.createObjectURL;
  URL.createObjectURL = blob => { files.push(blob); return real(blob); };
  await made('flashcards', JSON.stringify({ cards: [{ front: 'What is the limit?', back: '250000 tokens [S1]', source: 'S1' }, { front: 'Per what?', back: 'Per request', source: 'S1' }] }));
  const deck = document.querySelector('.studio-result');
  out.cards = { title: deck.querySelector('h2').textContent, front: deck.querySelector('.flash-side').textContent, progress: deck.querySelector('.studio-body .hint').textContent };
  [...deck.querySelectorAll('button')].find(b => b.textContent === 'Show answer').click();
  out.cards.back = deck.querySelector('.flash-back').textContent;
  out.cards.focus = document.activeElement.textContent;
  [...deck.querySelectorAll('button')].find(b => b.textContent === 'Anki (TSV)').click();
  out.cards.anki = await files.at(-1).text();
  // a mind map: its outline first, then, at a press, the drawing Mermaid makes under the extension's policy
  await made('mindmap', JSON.stringify({ title: 'Limits', branches: [{ label: 'Requests', children: [{ label: 'Tokens (max)', children: ['250000'] }] }, { label: 'Cache [shared]', children: [] }] }));
  await until(() => document.querySelector('.studio-result .visual'));
  const outline = document.querySelector('.studio-result .visual').textContent;
  [...document.querySelectorAll('.studio-result button')].find(b => b.textContent === 'Show as diagram').click();
  await until(() => document.querySelector('.studio-result .diagram[data-state=ready] svg') || document.querySelector('.studio-result .diagram[data-state=error]'));
  const svg = document.querySelector('.studio-result .diagram svg');
  out.map = { title: document.querySelector('.studio-result h2').textContent, outline, ready: !!svg, labels: svg ? [...svg.querySelectorAll('text, tspan, p, span')].map(n => n.textContent.trim()).filter(Boolean) : [], error: document.querySelector('.diagram-error')?.textContent || '' };
  // a prompt saved to the library, then seen in the stored list the background script reads
  const editor = document.querySelector('#promptList details');
  editor.open = true;
  const name = editor.querySelector('input');
  name.value = 'See it';
  name.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => $('promptStatus').textContent.startsWith('Saved'));
  await until(() => document.querySelector('#promptChips button')?.textContent === 'See it'); // the chips are drawn once the tab's address is known
  // a prompt of the user's, tied to sites, on links and images: the background script rebuilds the menus when it is stored
  const { prompts } = await chrome.storage.local.get({ prompts: [] });
  await chrome.storage.local.set({ prompts: [...prompts, { id: 'p-wiki', name: 'Wiki facts', trigger: 'wiki', template: 'List the facts.', placements: ['link', 'image', 'selection'], sites: ['*.wikipedia.org', 'example.com/docs/*'] }] });
  out.library = { count: document.querySelectorAll('#promptList details').length, status: $('promptStatus').textContent, stored: (await chrome.storage.local.get({ prompts: [] })).prompts.map(p => [p.id, p.name]), chip: document.querySelector('#promptChips button').textContent };
  out.violations = window.violations || [];
  done(out);
})().catch(error => done({ error: String(error), stack: String(error.stack).slice(0, 700) }));
"""
MENUS = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const log = [], real = chrome.contextMenus.create.bind(chrome.contextMenus);
  chrome.contextMenus.create = (item, callback) => real(item, () => { log.push({ id: item.id, contexts: item.contexts, patterns: item.documentUrlPatterns, error: chrome.runtime.lastError?.message || null }); callback?.(); });
  await rebuildMenus();
  await rebuildMenus(); // the second starts by removing the first one's items
  await new Promise(r => setTimeout(r, 500)); // the browser answers each create a moment after it is made
  done({ log });
})().catch(error => done({ error: String(error), stack: String(error.stack).slice(0, 700) }));
"""

options = webdriver.FirefoxOptions()
options.add_argument("-headless")
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 30)
driver.set_script_timeout(120)
try:
    addon_id = driver.install_addon(str(Path(__file__).resolve().parents[2] / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(900, 900)
    driver.get(f"moz-extension://{host}/src/panel/panel.html")
    wait.until(lambda d: d.execute_script("return typeof sendFollowUp === 'function' && typeof importWorkspace === 'function' && document.getElementById('hosts').value === 'localhost' && document.querySelectorAll('#promptList details').length > 0"))
    driver.execute_script("document.addEventListener('securitypolicyviolation', e => (window.violations ||= []).push(e.violatedDirective + ' ' + e.blockedURI))")
    setup = driver.execute_async_script(SETUP)
    assert setup.get("ok"), setup

    # the / list: a combobox on the box's wrapper, a listbox, real keys
    box = driver.find_element(By.ID, "chatInput")
    combo = driver.find_element(By.ID, "chatCombo")
    assert combo.get_attribute("role") == "combobox" and combo.get_attribute("aria-expanded") == "false"
    box.click()
    box.send_keys("/vis")
    wait.until(lambda d: combo.get_attribute("aria-expanded") == "true")
    options_ = driver.find_elements(By.CSS_SELECTOR, "#commandList [role=option]")
    assert [o.text.split("\n")[0] for o in options_] == ["Explain visually"], [o.text for o in options_]
    assert box.get_attribute("aria-activedescendant") == options_[0].get_attribute("id") and options_[0].get_attribute("aria-selected") == "true"
    box.send_keys(Keys.ESCAPE)
    assert combo.get_attribute("aria-expanded") == "false" and box.get_attribute("aria-activedescendant") is None
    box.send_keys(Keys.BACKSPACE * 4)
    box.send_keys("/")
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, "#commandList [role=option]")) == 23)
    box.send_keys(Keys.ARROW_DOWN)
    assert box.get_attribute("aria-activedescendant") == "cmd-1"
    box.send_keys(Keys.ARROW_UP)
    box.send_keys(Keys.ENTER)
    wait.until(lambda d: d.find_element(By.ID, "commandList").get_attribute("hidden") is not None)
    dropped = box.get_attribute("value")
    assert dropped.startswith("Explain the sources ([S1] Capacity report) visually. Draw what they hold") and dropped.endswith("Focus:  "), dropped[-60:]
    assert driver.execute_script("return window.sent.length") == 0, "choosing a prompt fills the box and sends nothing"
    # @ lists this workspace's sources and writes the mention into the question
    box.clear()
    box.send_keys("see @Cap")
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, "#commandList [role=option]")) == 1)
    assert driver.find_element(By.CSS_SELECTOR, "#commandList [role=group]").get_attribute("aria-label") == "In this workspace"
    box.send_keys(Keys.ENTER)
    assert box.get_attribute("value") == "see @S1 ", box.get_attribute("value")
    box.clear()

    studio = driver.execute_async_script(STUDIO)
    assert not studio.get("error"), studio
    table = studio["table"]
    assert table["title"] == "Table \u00b7 1 row" and table["head"] == ["Name", "Limit"] and table["cells"] == ["Capacity", "250000 tokens"], table
    assert table["hint"] == "Made by fixture-model. This server does not take a JSON schema, so the model was asked for JSON in words." and table["requests"] == [True, False] and not table["error"], table
    cards = studio["cards"]
    assert cards["title"] == "Flashcards \u00b7 2 cards" and cards["front"] == "What is the limit?" and cards["progress"] == "0 of 2 known \u00b7 2 to go", cards
    assert cards["back"] == "250000 tokens [S1]" and cards["focus"] == "Got it", cards
    assert cards["anki"] == '#separator:tab\n#html:true\n"What is the limit?"\t"250000 tokens [S1]"\n"Per what?"\t"Per request"\n', cards["anki"]
    mind = studio["map"]
    assert all(label in mind["outline"] for label in ["Requests", "Tokens (max)", "Cache [shared]"]), mind["outline"]
    assert mind["ready"] and not mind["error"] and mind["title"] == "Mind map \u00b7 Limits", mind
    for label in ["Limits", "Requests", "Tokens max", "250000", "Cache shared"]:
        assert label in mind["labels"], (label, mind["labels"])
    library = studio["library"]
    assert library["count"] == 23 and library["stored"] == [["visual", "See it"], ["p-wiki", "Wiki facts"]] and library["chip"] == "See it" and library["status"] == "Saved \u201cSee it\u201d.", library
    assert not studio["violations"], studio["violations"]

    # the context menus, built in a second copy of the background scripts: Firefox says whether it takes every item
    time.sleep(3)  # the background script has rebuilt the menus for the prompt that was stored; this copy builds them on its own after that
    driver.switch_to.new_window("tab")
    driver.get(f"moz-extension://{host}/_generated_background_page.html")
    menus = driver.execute_async_script(MENUS)
    assert not menus.get("error"), menus
    log = menus["log"]
    assert [m for m in log if m["error"]] == [], [m for m in log if m["error"]]
    ids = [m["id"] for m in log]
    assert ids[:4] == ["sum-page", "sum-selection", "add-links", "highlight"] and ids.count("prompt:visual") == 2, ids
    assert ids[4:ids.index("prompt:p-wiki") + 1] == ["prompt:visual", "prompt:simple", "prompt:takeaways", "prompt:factcheck", "prompt:actions", "prompt:translate", "prompt:rewrite", "prompt:p-wiki"], ids
    wiki = [m for m in log if m["id"] == "prompt:p-wiki"]
    assert len(wiki) == 2 and wiki[1]["contexts"] == ["selection", "link", "image"] and wiki[1]["patterns"] == ["*://*.wikipedia.org/*", "*://example.com/docs/*"], (wiki, ids)
    print(f"Firefox {driver.capabilities['browserVersion']}: / and @ comboboxes, a prompt in the box, the Prompts settings, {len(log)} context menu items accepted, Studio's table (worded fallback), flashcards with an Anki file and a mind map passed.")
except Exception:
    print("Firefox failure:", driver.current_url, json.dumps(driver.execute_script("return document.body.innerText")[:800]))
    raise
finally:
    driver.quit()
