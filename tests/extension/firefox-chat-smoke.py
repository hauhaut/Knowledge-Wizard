"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-chat-smoke.py

Asks a question in the Firefox build with the model's stream scripted in the page (reasoning, a quoted answer cut off at the limit), then
checks the reasoning block, the answer footer, the quote mark and its preview (a popover), Continue, and the content security policy."""
import json
import sys
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

sys.stdout.reconfigure(encoding="utf-8")
# The driver cannot reach the page's let-bound state (cfg, workspace), so the page is driven through its functions and read through the DOM.
RUN = r"""
const done = arguments[arguments.length - 1];
(async () => {
  const live = window.fetch, sent = [];
  const sse = events => new Response(events.map(e => 'data: ' + JSON.stringify(e) + '\n\n').join('') + 'data: [DONE]\n\n');
  window.fetch = async (url, options = {}) => {
    if (!String(url).endsWith('/chat/completions')) return live(url, options);
    sent.push(JSON.parse(options.body));
    return sent.length === 1
      ? sse([{ choices: [{ delta: { reasoning_content: 'Check the report for the limit.' } }] }, { choices: [{ delta: { content: '\u201cThe server supports 250000 tokens per request.\u201d [S1] And the rest of the' }, finish_reason: 'length' }] }, { choices: [], usage: { prompt_tokens: 321, completion_tokens: 40 } }])
      : sse([{ choices: [{ delta: { content: 'the answer is complete.' }, finish_reason: 'stop' }] }]);
  };
  const conn = newConnection('local', 'http://127.0.0.1:9');
  await saveCfg({ connections: [conn], followUps: 'off' });
  await selectModel(conn.id, 'fixture-model');
  const source = { id: 'a', ref: 'S1', title: 'Capacity report', url: 'https://example.test/report', status: 'loaded', kind: 'article', text: 'Home\nThe server supports 250000 tokens per request.\nEnd of report.' };
  await importWorkspace(JSON.stringify({ format: 'knowledge-wizard', version: 1, workspace: { sources: [source], turns: [], copyLog: [] } }));
  selectReader('summary');
  document.getElementById('chatInput').value = 'What is the limit?';
  await sendFollowUp();
  const answer = document.querySelector('.chat-a'), cite = answer.querySelector('.citation');
  const first = {
    thinking: [answer.querySelector('.thinking').open, answer.querySelector('.thinking-text').textContent, answer.querySelector('.thinking summary').textContent],
    meta: answer.querySelector('.answer-meta').textContent, quotes: answer.querySelector('.cite-summary').textContent, mark: cite.dataset.check,
    cut: answer.querySelector('.answer-cut').textContent, error: document.getElementById('err').textContent };
  cite.dispatchEvent(new PointerEvent('pointerenter'));
  const preview = document.getElementById('quotePreview');
  first.preview = [preview.matches(':popover-open'), preview.querySelector('mark')?.textContent, preview.querySelector('.quote-verdict').textContent];
  cite.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  first.previewClosed = !preview.matches(':popover-open');
  [...answer.querySelectorAll('button')].find(b => b.textContent === 'Continue').click();
  for (let i = 0; i < 100 && answer.querySelector('.answer-cut'); i++) await new Promise(r => setTimeout(r, 50));
  done({ first, continued: answer.querySelector(':scope > p').textContent, requests: sent.length, shown: sent[1]?.messages.at(-2).content, violations: window.violations || [] });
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
    wait.until(lambda d: d.execute_script("return typeof sendFollowUp === 'function' && typeof importWorkspace === 'function' && document.getElementById('hosts').value === 'localhost'"))
    driver.execute_script("document.addEventListener('securitypolicyviolation', e => (window.violations ||= []).push(e.violatedDirective + ' ' + e.blockedURI))")
    result = driver.execute_async_script(RUN)
    assert not result.get("error"), result
    first = result["first"]
    assert first["thinking"][:2] == [False, "Check the report for the limit."] and first["thinking"][2].startswith("Thought for "), first
    assert first["meta"].endswith("321 input \u00b7 40 output tokens"), first
    assert first["quotes"] == "Citations: \u2713 1 match" and first["mark"] == "found", first
    assert first["cut"] == "Stopped at the answer limit.Continue" and not first["error"], first
    assert first["preview"][:2] == [True, "The server supports 250000 tokens per request."] and first["previewClosed"], first
    assert result["continued"] == "\u201cThe server supports 250000 tokens per request.\u201d [S1] And the rest of the answer is complete.", result
    assert result["requests"] == 2 and result["shown"].endswith("And the rest of "), result
    assert not result["violations"], result["violations"]
    print(f"Firefox {driver.capabilities['browserVersion']}: reasoning block, answer footer, quote mark and preview, Continue and the content security policy passed.")
except Exception:
    print("Firefox failure:", driver.current_url, json.dumps(driver.execute_script("return document.body.innerText")[:800]))
    raise
finally:
    driver.quit()
