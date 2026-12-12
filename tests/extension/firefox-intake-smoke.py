"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-intake-smoke.py

Intake in Firefox: the links on a page, a pasted address, pages that are downloaded or read in a background tab,
Markdown reaching the model, a full-page capture of a page with a sticky header and a fixed footer, and a Word document."""
import json
import math
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

ROOT = Path(__file__).resolve().parents[2]
ARTICLE = '<!doctype html><title>Capacity report</title><article><h1>Capacity report</h1><p>The following limit applies to production deployments.</p><p>The server <strong>supports 250000 tokens</strong> per request.</p><p>' + "Each request needs enough available capacity for its input and generated answer. " * 6 + "</p></article>"
SHELL = '<!doctype html><title>Capacity app</title><div id="root"></div><script>setTimeout(() => { document.getElementById("root").innerHTML = "<article><p>The app renders this paragraph late. ' + "It describes how the scheduler shares the cache between concurrent requests. " * 5 + '</p></article>"; }, 700);</script>'
STICKY = (ROOT / "tests/fixtures/pages/sticky.html").read_text(encoding="utf-8").replace("Band one", '<article style="font: 16px sans-serif"><h1>Sticky capacity notes</h1><p>The server <strong>supports 250000 tokens</strong> per request.</p><p>' + "Each request needs enough available capacity for its input and generated answer. " * 4 + '</p><p><a href="/article">Capacity report</a> <a href="/guarded">Guarded report</a></p></article>')
requests, seen = [], []
sys.stdout.reconfigure(encoding="utf-8")


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        path = self.path.split("?")[0]
        seen.append((path, self.headers.get("Sec-Fetch-Dest")))
        if path == "/guarded" and self.headers.get("Sec-Fetch-Dest") != "document":
            self.send_response(403)
            self.end_headers()
            return
        if path == "/guarded":
            time.sleep(0.6)
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        page = {"/article": ARTICLE, "/app": SHELL, "/sticky": STICKY}.get(path, ARTICLE.replace("Capacity report", "Guarded report") if path == "/guarded" else "")
        self.wfile.write(page.encode())

    def do_POST(self):
        requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        self.wfile.write(b'data: {"choices":[{"delta":{"content":"Summary"}}]}\n\ndata: [DONE]\n\n')


server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 30)
driver.set_script_timeout(30)
cards = lambda d: len(d.find_elements(By.CSS_SELECTOR, ".source-card"))
panel_js = lambda script, *args: driver.execute_async_script("const done = arguments[arguments.length - 1]; (async () => {" + script + "})().catch(e => done({ error: String(e) }));", *args)
probe = lambda url: panel_js("""const bitmap = await createImageBitmap(await (await fetch(arguments[0])).blob()), canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height; const ctx = canvas.getContext('2d'); ctx.drawImage(bitmap, 0, 0);
  const at = y => [...ctx.getImageData(600, y, 1, 1).data].slice(0, 3);
  done([bitmap.width, bitmap.height, at(10), at(bitmap.height - 5)]);""", url)

try:
    addon_id = driver.install_addon(str(ROOT / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(1440, 1000)
    driver.get(origin + "/sticky")
    driver.execute_script("scrollTo(0, 300)")
    source_handle = driver.current_window_handle
    page = driver.execute_script("return [innerWidth, innerHeight, devicePixelRatio, document.documentElement.scrollHeight]")
    driver.switch_to.new_window("tab")
    driver.get(f"moz-extension://{host}/src/sources/pdf-reader.html")  # any extension page reaches storage; the panel upgrades these 0.9.3 keys on its first load
    panel_js("chrome.storage.local.set({ endpoint: arguments[0], model: 'fixture-model', rememberHistory: false, followUps: 'off' }).then(done)", origin)
    driver.get(f"moz-extension://{host}/src/panel/panel.html?expanded=1")
    wait.until(lambda d: d.find_element(By.ID, "modelName").text == "fixture-model")
    handles = len(driver.window_handles)

    driver.find_element(By.ID, "tabSources").click()
    driver.find_element(By.ID, "btnTabs").click()
    driver.find_element(By.XPATH, "//div[@id='tabChoices']/label[contains(., 'Sticky and fixed furniture')]/input").click()
    driver.find_element(By.ID, "btnAddTabs").click()
    wait.until(lambda d: cards(d) == 1)
    driver.find_element(By.ID, "btnPageLinks").click()
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, "#linkChoices label")) == 2)
    driver.find_element(By.ID, "btnSelectShown").click()
    driver.find_element(By.ID, "btnAddLinks").click()
    wait.until(lambda d: cards(d) == 3)
    driver.find_element(By.ID, "btnAddUrls").click()
    driver.find_element(By.ID, "urlList").send_keys(origin + "/app")
    driver.find_element(By.CSS_SELECTOR, "#urlForm button[type=submit]").click()
    wait.until(lambda d: cards(d) == 4)
    driver.find_element(By.ID, "fullPage").click()
    driver.find_element(By.ID, "btnCapture").click()
    wait.until(lambda d: cards(d) == 5 and d.find_element(By.ID, "btnCapture").is_enabled())
    assert not driver.find_element(By.ID, "err").is_displayed(), driver.find_element(By.ID, "err").text

    # a Word document, read from its bytes by Firefox's own inflater
    driver.find_element(By.ID, "workspaceFiles").send_keys(str(ROOT / "tests/fixtures/office/memo.docx"))
    wait.until(lambda d: cards(d) == 6)

    known = panel_js("done((await chrome.tabs.query({})).map(tab => tab.id))")
    driver.find_element(By.ID, "btnGo").click()
    behind = []
    for _ in range(200):
        behind = panel_js("done((await chrome.tabs.query({})).filter(tab => !arguments[0].includes(tab.id)).map(tab => tab.active))", known)
        if behind:
            break
        time.sleep(0.02)
    assert behind and not any(behind), "pages are read in tabs behind the one in use: %s" % behind
    wait.until(lambda d: len(requests) == 6 and d.find_element(By.ID, "btnGo").is_enabled())
    assert not driver.find_element(By.ID, "err").is_displayed(), driver.find_element(By.ID, "err").text
    assert len(driver.window_handles) == handles, "background tabs are closed"
    assert [dest for path, dest in seen if path == "/guarded"] == ["empty", "document"], "downloaded first, then navigated to: %s" % seen
    states = driver.execute_script("return [...document.querySelectorAll('.source-card')].map(card => [card.querySelector('strong').textContent, card.querySelector('.source-status').dataset.status, card.querySelector('.hint')?.textContent || ''])")
    assert [state[:2] for state in states] == [["[S1] Sticky and fixed furniture", "ready"], ["[S2] Capacity report", "ready"], ["[S3] Guarded report", "ready"], ["[S4] Capacity app", "ready"], ["[S5] Sticky and fixed furniture", "ready"], ["[S6] Larch Lane footbridge: decision memo", "ready"]], states
    assert "Downloaded from its address" in states[1][2] and all("Read in a background tab" in state[2] for state in states[2:4]), states

    contents = [request["messages"][1]["content"] for request in requests]
    text = lambda content: content if isinstance(content, str) else "".join(part.get("text", "") for part in content)
    assert sum("The server **supports 250000 tokens** per request." in text(c) for c in contents) == 4, "the tab, both downloaded articles and the page text of the capture reach the model as Markdown"
    assert sum("The app renders this paragraph late." in text(c) for c in contents) == 1
    assert sum("replaced “March” with “April” in “The deadline is April 2027.”" in text(c) for c in contents) == 1, "the Word document reaches the model as its Markdown"
    assert not any(marker in json.dumps(requests) for marker in ("PK\\u0003\\u0004", "[Content_Types]", "word/document.xml")), "and never as the bytes of its ZIP"
    urls = [part["image_url"]["url"] for content in contents if not isinstance(content, str) for part in content if part["type"] == "image_url"]
    width, height, ratio, document_height = page
    count = min(8, math.ceil(document_height / height))
    assert len(urls) == count and f"Full page in {count} screenshots" in states[4][2], (len(urls), count, states[4])
    tiles = [probe(url) for url in urls]
    assert all(tile[:2] == [round(width * ratio), round(height * ratio)] for tile in tiles[:-1]), tiles
    assert abs(tiles[-1][1] - round((document_height - (count - 1) * height) * ratio)) <= 1, "the last screenshot keeps only what the one before did not show: %s" % tiles
    assert tiles[0][2:] == [[204, 0, 0], [0, 0, 204]], "the first screenshot has the header and the footer"
    assert all(tile[2] != [204, 0, 0] and tile[3] != [0, 0, 204] for tile in tiles[1:]), "later screenshots do not repeat them: %s" % tiles

    # a slide deck, read slide by slide by Firefox's own inflater: Go reads only what is new
    known_cards, known_requests = cards(driver), len(requests)
    driver.find_element(By.ID, "workspaceFiles").send_keys(str(ROOT / "tests/fixtures/office/orchard.pptx"))
    wait.until(lambda d: cards(d) == known_cards + 1)
    driver.find_element(By.ID, "btnGo").click()
    wait.until(lambda d: len(requests) == known_requests + 1 and d.find_element(By.ID, "btnGo").is_enabled())
    # read from the page as it shows it: the script here cannot see the panel's own variables
    deck = driver.execute_script("const card = [...document.querySelectorAll('.source-card')].at(-1); return [card.querySelector('strong').textContent, card.querySelector('.source-status').dataset.status]")
    assert deck == [f"[S{known_cards + 1}] Brannock Valley Orchards: 2026 harvest review", "ready"], deck
    said = text(requests[-1]["messages"][1]["content"])
    assert said.count("\n## Slide ") == 7, said[:600]  # orchard.pptx has seven slides
    assert "Speaker notes: October was the peak month." in said and "- 2026 (Sheet1!C2:C5): Aug: 280; Sep: 575; Oct: 1,062; Nov: 333" in said, said[:600]
    assert not any(marker in json.dumps(requests[-1]) for marker in ("PK\\u0003\\u0004", "[Content_Types]", "ppt/slides/")), "and never as the bytes of its ZIP"

    driver.switch_to.window(source_handle)
    restored =driver.execute_script("return [scrollY, ['head', 'footer'].map(id => getComputedStyle(document.getElementById(id)).visibility), document.getElementById('head').getAttribute('style'), document.getElementById('footer').getAttribute('style'), document.querySelectorAll('[data-kw-style]').length]")
    assert restored == [300, ["visible", "visible"], "visibility: visible", None, 0], restored

    # a workbook and a CSV, unpacked and decoded by Firefox itself, reach the model as their spreadsheet digests
    for handle in driver.window_handles:
        driver.switch_to.window(handle)
        if driver.current_url.startswith(f"moz-extension://{host}/src/panel/panel.html"):
            break
    known_cards, known_requests = cards(driver), len(requests)
    driver.find_element(By.ID, "workspaceFiles").send_keys(str(ROOT / "tests/fixtures/office/ledger.xlsx") + "\n" + str(ROOT / "tests/fixtures/office/ledger.csv"))
    wait.until(lambda d: cards(d) == known_cards + 2)
    driver.find_element(By.ID, "btnGo").click()
    wait.until(lambda d: len(requests) == known_requests + 2 and d.find_element(By.ID, "btnGo").is_enabled())
    added = driver.execute_script("return [...document.querySelectorAll('.source-card')].slice(arguments[0]).map(card => [card.querySelector('strong').textContent, card.querySelector('.source-status').dataset.status])", known_cards)
    assert added == [[f"[S{known_cards + 1}] Department budget 2026", "ready"], [f"[S{known_cards + 2}] ledger.csv", "ready"]], added
    # ledger.xlsx's digest (make-sheets.cjs budgetDigest), and ledger.csv's rows 3 and 4 (ledgerCsv: the amount of row i is 12.50 +
    # 79.19 × i): a supplier quoted for its semicolon and doubled quote, and one whose quoted name holds a line break
    later = [text(request["messages"][1]["content"]) for request in requests[known_requests:]]
    assert sum("Workbook ledger.xlsx · 3 sheets (“Lookups” hidden) · modified 2026-11-30 by Wenna Strand\n" in c and "\n## Sheet “Transactions” · A1:D1001 · 1,000 rows · 35 sent, statistics over all\n" in c
               and "\n| 2 | 2026-01-01 | Schools | 0.00 | batch 0 & check |\n" in c for c in later) == 1, later
    assert sum("CSV ledger.csv · separated by ;\n\n## Sheet “ledger” · A1:E601 · 600 rows · 35 sent, statistics over all\n" in c for c in later) == 1, later
    assert sum('| 3 | 2026-03-02 | Roads | Brook; Sons "North" | 91.69 | yes |\n| 4 | 2026-03-03 | Parks | Quayside Haulage | 170.88 | yes |' in c for c in later) == 1, later
    assert not any(marker in json.dumps(requests) for marker in ("PK\\u0003\\u0004", "[Content_Types]", "xl/worksheets")), "and never as the bytes of its ZIP"
    print("Firefox: a workbook and a CSV reached the model as their digests.")
    print(f"Firefox {driver.capabilities['browserVersion']}: page links, pasted addresses, downloads, background-tab reads, Markdown, a Word document, full-page capture ({count} screenshots) and page restoration passed.")
except Exception:
    print("Firefox failure:", driver.current_url, driver.find_element(By.TAG_NAME, "body").text[:1200])
    raise
finally:
    driver.quit()
    server.shutdown()
    server.server_close()
