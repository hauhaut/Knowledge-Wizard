"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-libtools-smoke.py

The library tools in the Firefox build: with the model's stream scripted in the page (a search, a read, then a cited answer, as OpenAI
chat chunks), the model searches the saved library and reads one passage, the read becomes the question's [S2], the answer's footer
says what was searched and read, its [S2] opens the passage, and the setting shows in Settings, under the content security policy."""
import json
import sys
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

sys.stdout.reconfigure(encoding="utf-8")
# The driver cannot reach the page's let-bound state (cfg, workspace), so the page is driven through its functions and read through the DOM.
RUN = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const live = window.fetch, sent = [];
  const sse = events => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n');
  const call = (name, args) => [{ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_' + name, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, finish_reason: 'tool_calls' }] }];
  const script = [call('search_library', { query: 'pyrometric cones' }), call('read_library', { id: 'd1', focus: 'cones bend' }), [{ choices: [{ delta: { content: 'The cones bend as the kiln accumulates heat work [S2].' }, finish_reason: 'stop' }] }]];
  window.fetch = async (url, options = {}) => {
    if (!String(url).endsWith('/chat/completions')) return live(url, options);
    sent.push(JSON.parse(options.body));
    return sse(script.shift());
  };
  const kiln = 'A pottery firing happens in two stages.\n\nThe temperature in the chamber is judged by pyrometric cones, small pyramids of ceramic that bend as the kiln accumulates heat work.\n\nPut a witness cone on the shelf next to the pots and read it through the spy hole.';
  await storeHistory('put', { id: 'ws-1', title: 'Firing stoneware', updated: Date.now(), model: 'm', count: 1, revision: 1,
    sources: [{ id: 'k', ref: 'S1', title: 'Firing stoneware', url: 'https://clayworks.example/firing', kind: 'article', text: kiln, status: 'ready' }], turns: [], messages: [], copyLog: [], attachments: [] });
  await libraryOpen(); await libraryRebuild();
  const conn = newConnection('local', 'http://127.0.0.1:9');
  await saveCfg({ connections: [conn], rememberHistory: false, followUps: 'off' });
  await selectModel(conn.id, 'fixture-model');
  const source = { id: 'a', ref: 'S1', title: 'Open page', url: 'https://example.test/page', status: 'loaded', kind: 'article', text: 'A page about something else.' };
  await importWorkspace(JSON.stringify({ format: 'knowledge-wizard', version: 1, workspace: { sources: [source], turns: [], copyLog: [] } }));
  selectReader('summary');
  document.getElementById('chatInput').value = "How do potters judge the kiln's temperature?";
  await sendFollowUp();
  const answer = document.querySelector('.chat-a'), log = answer.querySelector('.library-log');
  log.querySelector('.citation').click();
  done({ requests: sent.length, tools: sent.map(body => (body.tools || []).map(tool => tool.function.name)), read: sent[2]?.messages.at(-1).content.slice(0, 60),
    added: sent[2]?.messages.filter(m => m.role === 'tool').reduce((n, m) => n + m.content.length, 0), log: log.textContent, answer: answer.querySelector(':scope > p').textContent,
    evidence: [document.getElementById('evidenceTitle').textContent, document.querySelector('#evidencePassage mark')?.textContent], error: document.getElementById('err').textContent, violations: window.violations || [] });
})().catch(error => done({ error: String(error), stack: String(error.stack).slice(0, 700) }));
"""

options = webdriver.FirefoxOptions()
options.add_argument("-headless")
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 30)
driver.set_script_timeout(60)
try:
    addon_id = driver.install_addon(str(Path(__file__).resolve().parents[2] / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(900, 900)
    driver.get(f"moz-extension://{host}/src/panel/panel.html")
    wait.until(lambda d: d.execute_script("return typeof sendFollowUp === 'function' && typeof libtoolsAnswer === 'function' && document.getElementById('hosts').value === 'localhost'"))
    driver.execute_script("document.addEventListener('securitypolicyviolation', e => (window.violations ||= []).push(e.violatedDirective + ' ' + e.blockedURI))")
    result = driver.execute_async_script(RUN)
    assert not result.get("error"), result
    assert result["requests"] == 3 and result["tools"] == [["search_library", "read_library"]] * 3, result
    assert result["read"].startswith("[S2] Firing stoneware (clayworks.example), saved "), result
    assert result["log"] == f"Library: searched 1\u00d7 (\u201cpyrometric cones\u201d) \u00b7 read 1 passage [S2] \u00b7 {result['added']:,} characters", result
    assert result["answer"].startswith("The cones bend as the kiln accumulates heat work"), result
    assert result["evidence"] == ["[S2] Firing stoneware", "A pottery firing happens in two stages."], result
    assert not result["violations"], result["violations"]
    driver.find_element(By.ID, "gear").click()
    wait.until(lambda d: d.find_element(By.ID, "libraryTools").is_displayed())
    assert driver.execute_script("return document.getElementById('libraryTools').value") == "all"
    print(f"Firefox {driver.capabilities['browserVersion']}: library search and read, the read as [S2], the step log and its citation, the setting and the content security policy passed.")
except Exception:
    print("Firefox failure:", driver.current_url, json.dumps(driver.execute_script("return document.body.innerText")[:800]))
    raise
finally:
    driver.quit()
