"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-render-smoke.py

Renders math, code, every diagram type and visual cards in the Firefox build, under its content security policy, then
switches to the dark theme and checks the page picked up the dark palette."""
import json
import sys
from pathlib import Path

from selenium import webdriver
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

sys.stdout.reconfigure(encoding="utf-8")
FENCES = {
    "flowchart": ("flowchart TD\n    A[Start] --> B{Choice}\n    B -->|yes| C[Ship]", ["Start", "Choice", "Ship"]),
    "sequence": ("sequenceDiagram\n    Alice->>Bob: Hello Bob", ["Alice", "Bob", "Hello Bob"]),
    "mindmap": ("mindmap\n  root((Plan))\n    Research\n    Build", ["Plan", "Research", "Build"]),
    "timeline": ("timeline\n    title History\n    2002 : LinkedIn", ["History", "2002", "LinkedIn"]),
    "gantt": ("gantt\n    dateFormat YYYY-MM-DD\n    section Build\n    Code :a1, 2026-01-01, 5d", ["Build", "Code"]),
    "pie": ('pie showData title Pets\n    "Dogs" : 386\n    "Cats" : 85', ["Pets", "Dogs", "Cats"]),
    "xychart": ('xychart-beta\n    title "Sales"\n    x-axis [jan, feb]\n    bar [5, 8]', ["Sales", "jan", "feb"]),
}
RENDER = """
const [markdown, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  document.getElementById('emptyState').hidden = true;
  const el = document.getElementById('sumBody');
  renderInto(el, markdown, { final: true });
  for (let i = 0; i < 600 && document.querySelector(".math-pending, [aria-busy='true']"); i++) await new Promise(r => setTimeout(r, 25));
  done({ math: el.querySelectorAll('.math .katex').length, mathError: el.querySelectorAll('.math-error').length,
    highlighted: el.querySelectorAll('code.hljs span').length, svgs: [...el.querySelectorAll('.diagram-view svg')].map(s => s.textContent),
    errors: [...el.querySelectorAll('.diagram-error')].map(e => e.textContent), violations: window.violations || [] });
})().catch(error => done({ error: String(error) }));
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
    wait.until(lambda d: d.execute_script("return typeof renderInto === 'function' && typeof loadCfg === 'function'"))
    driver.execute_script("document.addEventListener('securitypolicyviolation', e => (window.violations ||= []).push(e.violatedDirective + ' ' + e.blockedURI))")
    mixed = driver.execute_async_script(RENDER, "Energy $E = mc^2$ and $\\ce{H2O}$.\n\n```js\nconst answer = 42;\n```")
    assert not mixed.get("error"), mixed
    assert (mixed["math"], mixed["mathError"]) == (2, 0) and mixed["highlighted"] > 0, mixed
    for name, (source, labels) in FENCES.items():
        result = driver.execute_async_script(RENDER, "```mermaid\n" + source + "\n```")
        assert not result.get("error") and not result["errors"] and len(result["svgs"]) == 1, (name, result)
        for label in labels:
            assert label in result["svgs"][0], (name, label)
        assert not result["violations"], (name, result["violations"])
    # the mind map's own layout, then its PNG: the drawing as an image with the bundled font inline, under the same policy
    driver.execute_async_script(RENDER, "```mermaid\n" + FENCES["mindmap"][0] + "\n```")
    png = driver.execute_async_script("""
const done = arguments[arguments.length - 1];
svgToPng(document.querySelector('#sumBody .diagram-view svg')).then(blob => done({ type: blob.type, size: blob.size, violations: window.violations || [] }), error => done({ error: String(error) }));
""")
    assert png.get("type") == "image/png" and png["size"] > 1000 and not png["violations"], png
    # a visual card: its icon and width classes are a stylesheet the page adds, and an icon is a mask of the add-on's own file
    card = driver.execute_async_script("""
const [markdown, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const el = document.getElementById('sumBody');
  renderInto(el, markdown, { final: true });
  await new Promise(r => setTimeout(r, 300));
  const icon = el.querySelector('.vis-i-circle-check');
  done({ cards: el.querySelectorAll('.visual').length, text: el.querySelector('.visual')?.textContent, mask: getComputedStyle(icon).maskImage,
    fill: el.querySelector('.vis-fill').getBoundingClientRect().width, icon: icon.getBoundingClientRect().width, violations: window.violations || [] });
})().catch(error => done({ error: String(error) }));
""", "```visual\n" + json.dumps({"title": "Speed", "blocks": [{"type": "bars", "items": [{"label": "Cold start", "value": "14.5×"}]}, {"type": "note", "icon": "circle-check", "tone": "good", "title": "Done"}]}) + "\n```")
    assert not card.get("error") and card["cards"] == 1 and "Cold start" in card["text"] and card["fill"] > 100 and card["icon"] > 10, card
    assert card["mask"] == f'url("moz-extension://{host}/vendor/lucide/circle-check.svg")' and not card["violations"], card
    # the blocks of visual-blocks.css that lean on newer CSS: columns on a subgrid, a ring's conic fill, a layer's tint mixed by --p,
    # a Venn's shapes, a quadrant's turned axis name
    blocks = driver.execute_async_script("""
const [markdown, done] = [arguments[0], arguments[arguments.length - 1]];
(async () => {
  const el = document.getElementById('sumBody'), box = s => el.querySelector(s).getBoundingClientRect(), style = s => getComputedStyle(el.querySelector(s));
  renderInto(el, markdown, { final: true });
  await new Promise(r => setTimeout(r, 300));
  done({ cards: el.querySelectorAll('.visual').length, bars: [...el.querySelectorAll('.vis-column-bar')].map(b => Math.round(b.getBoundingClientRect().height)),
    baseline: new Set([...el.querySelectorAll('.vis-plot')].map(p => Math.round(p.getBoundingClientRect().bottom))).size, ring: style('.vis-ring').backgroundImage.slice(0, 15),
    layers: [...el.querySelectorAll('.vis-layer')].map(l => getComputedStyle(l).backgroundColor), venn: box('.vis-venn-a').width > 0, axis: style('.vis-axis-y').writingMode,
    violations: window.violations || [] });
})().catch(error => done({ error: String(error) }));
""", "```visual\n" + json.dumps({"title": "Blocks", "blocks": [
        {"type": "columns", "items": [{"label": "Mon", "value": 4}, {"label": "Tuesday, a long label that wraps", "value": 8}]},
        {"type": "rings", "items": [{"label": "Coverage", "value": "72%"}]},
        {"type": "layers", "items": [{"title": "UI"}, {"title": "Data"}]},
        {"type": "venn", "items": [{"title": "A", "items": ["a"]}, {"title": "Both", "items": ["b"]}, {"title": "B", "items": ["c"]}]},
        {"type": "quadrant", "x": "Effort", "y": "Impact", "items": ["One", "Two", "Three", "Four"]}]}) + "\n```")
    assert not blocks.get("error") and blocks["cards"] == 1 and not blocks["violations"], blocks
    assert blocks["bars"][1] == 2 * blocks["bars"][0] and blocks["baseline"] == 1, blocks
    assert blocks["ring"] == "conic-gradient(" and len(set(blocks["layers"])) == 2 and blocks["venn"] and blocks["axis"] == "vertical-rl", blocks
    # the theme: the same page in dark, applied through the extension's own switch
    driver.execute_script("applyAppearance({ theme: 'dark' })")
    assert driver.execute_async_script(RENDER, "Energy $E = mc^2$.")["math"] == 1
    state = driver.execute_script("return [document.documentElement.dataset.theme, getComputedStyle(document.body).backgroundColor, getComputedStyle(document.querySelector('#sumBody .katex')).color]")
    assert state == ["dark", "rgb(27, 28, 24)", "rgb(233, 231, 221)"], state
    print(f"Firefox {driver.capabilities['browserVersion']}: math, code, all seven diagram types and visual cards (with the blocks that use subgrid, conic fills and mixed tints) rendered under the extension policy, a mind map saved as PNG; dark theme applied.")
except Exception:
    print("Firefox failure:", driver.current_url, json.dumps(driver.execute_script("return document.body.innerText")[:800]))
    raise
finally:
    driver.quit()
