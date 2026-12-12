"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-library-smoke.py

The library in Firefox: 0.9.3's history database left at version 1, the library's own database, and the search index under the extension's content security policy, the Library view,
Notes, the vault's download fallback (Firefox cannot write to a folder), and a highlight that the registered content script marks
again after a reload, that the event page marks as it starts on a page loaded without the script, and that goes when it is deleted."""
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
QUOTE = "The server supports 250000 tokens per request."
ARTICLE = '<!doctype html><title>Capacity report</title><article><h1>Capacity report</h1><p>The following limit applies to production deployments.</p><p id="target">The server <strong>supports 250000 tokens</strong> per request.</p><p>' + "Each request needs enough available capacity for its input and generated answer. " * 8 + "</p></article>"
KILN = "A pottery firing happens in two stages.\n\nThe temperature in the chamber is judged by pyrometric cones, small pyramids of ceramic that bend as the kiln accumulates heat work.\n\nPut a witness cone on the shelf next to the pots and read it through the spy hole."
sys.stdout.reconfigure(encoding="utf-8")


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write(ARTICLE.encode())


server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 30)
driver.set_script_timeout(30)
panel_js = lambda script, *args: driver.execute_async_script("const done = arguments[arguments.length - 1]; (async () => {" + script + "})().catch(e => done({ error: String(e) }));", *args)
marks = lambda: driver.execute_script("return [...document.querySelectorAll('mark.kw-highlight')].map(m => m.textContent).join('')")

try:
    addon_id = driver.install_addon(str(ROOT / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(1280, 900)
    driver.get(origin + "/article")
    page_handle = driver.current_window_handle
    driver.switch_to.new_window("tab")
    panel_handle = driver.current_window_handle
    driver.get(f"moz-extension://{host}/src/panel/panel.html?expanded=1")
    wait.until(lambda d: d.find_element(By.ID, "btnLibrary").is_displayed())

    # 0.9.3's database stays at version 1 for a rollback, the library has its own database, and the index loads and is queried
    # under the extension's policy
    found = panel_js("""await storeHistory('put', { id: 'ws-1', title: 'Firing stoneware', updated: Date.now(), model: 'm', count: 1, revision: 1,
      sources: [{ id: 'k', ref: 'S1', title: 'Firing stoneware', url: 'https://clayworks.example/firing', kind: 'article', text: arguments[0], status: 'ready' }], turns: [], messages: [], copyLog: [], attachments: [] });
      const db = await historyDB(), lib = await libraryDB();
      await libraryOpen();
      done([db.version, [...db.objectStoreNames].sort(), lib.version, [...lib.objectStoreNames].sort(), (await libraryQuery('pyrometric cones', 5)).map(hit => [hit.title, hit.kind, hit.workspaceId])]);""", KILN)
    assert found[:4] == [1, ["conversations", "history"], 1, ["handles", "highlights", "library", "libraryIndex", "notes"]], found
    assert found[4] and all(hit == ["Firing stoneware", "article", "ws-1"] for hit in found[4]), found

    # the Library view: search, then Add to workspace
    driver.find_element(By.ID, "btnLibrary").click()
    driver.find_element(By.ID, "librarySearch").send_keys("pyrometric cones")
    wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, "#libraryList mark"))  # the search, not the list of everything, has been drawn
    assert driver.find_element(By.CSS_SELECTOR, "#libraryList .library-title").text == "Firing stoneware"
    assert [m.text.lower() for m in driver.find_elements(By.CSS_SELECTOR, "#libraryList mark")][:2] == ["pyrometric", "cones"]
    driver.find_element(By.XPATH, "//button[contains(@aria-label, 'Add Firing stoneware')]").click()
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, ".source-card")) == 1)

    # Notes
    driver.find_element(By.ID, "tabNotes").click()
    driver.find_element(By.ID, "noteInput").send_keys("Remember **cone 6**")
    driver.find_element(By.CSS_SELECTOR, "#noteForm button[type=submit]").click()
    wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, "#noteList .note-body strong"))
    assert driver.find_element(By.CSS_SELECTOR, "#noteList .note-body strong").text == "cone 6"

    # the vault: Firefox cannot write to a folder, so Save to vault downloads the note
    assert driver.execute_script("return typeof showDirectoryPicker") == "undefined"
    driver.find_element(By.ID, "gear").click()
    wait.until(lambda d: "cannot write to a folder" in d.find_element(By.ID, "vaultInfo").text)
    assert not driver.find_element(By.ID, "btnVaultChoose").is_enabled()
    driver.find_element(By.ID, "btnBack").click()
    driver.find_element(By.ID, "btnWorkspaceMenu").click()
    driver.find_element(By.ID, "btnSaveVault").click()
    wait.until(lambda d: d.find_element(By.ID, "stats").text.startswith("Downloaded "))

    # a highlight: saved from the selection, marked at once, registered for this page, marked again after a reload, gone when deleted
    driver.switch_to.window(page_handle)
    driver.execute_script("const t = document.getElementById('target'), r = document.createRange(); r.setStart(t.firstChild, 0); r.setEnd(t.lastChild, t.lastChild.length); getSelection().removeAllRanges(); getSelection().addRange(r);")
    driver.switch_to.window(panel_handle)
    saved = panel_js("""const tab = (await chrome.tabs.query({})).find(t => t.url.endsWith('/article'));
      const highlight = await highlightSelection(tab.id);
      done([highlight.selector.exact, (await chrome.scripting.getRegisteredContentScripts()).map(s => [s.id, s.matches])]);""")
    assert saved == [QUOTE, [["kw-highlights", ["http://127.0.0.1/article*"]]]], saved
    driver.switch_to.window(page_handle)
    wait.until(lambda d: marks() == QUOTE)
    driver.refresh()
    wait.until(lambda d: marks() == QUOTE)
    assert driver.execute_script("return [...document.querySelectorAll('mark.kw-highlight')].map(m => m.parentElement.tagName)") == ["P", "STRONG", "P"]

    # a page that loaded without the script (the registration taken away, as an update leaves it) is marked when the event page starts
    # again (Firefox's own terminateBackground, then an event it listens for), without a reload; the next start gives the page the script
    # it has already, and the marks stay one per piece
    driver.switch_to.window(panel_handle)
    panel_js("await chrome.scripting.unregisterContentScripts(); done();")
    driver.switch_to.window(page_handle)
    driver.refresh()
    wait.until(lambda d: d.execute_script("return document.readyState") == "complete")
    time.sleep(0.5)
    assert marks() == "", "loaded without the script"
    for _ in range(2):
        driver.set_context("chrome")
        driver.execute_async_script("const done = arguments[arguments.length - 1]; WebExtensionPolicy.getByID(arguments[0]).extension.terminateBackground().then(() => done())", addon_id)
        driver.set_context("content")
        driver.switch_to.window(panel_handle)
        assert panel_js("""await chrome.scripting.unregisterContentScripts(); await chrome.storage.local.set({ wake: Date.now() });
          for (let i = 0; i < 100 && !(await chrome.scripting.getRegisteredContentScripts()).length; i++) await new Promise(r => setTimeout(r, 50));
          done((await chrome.scripting.getRegisteredContentScripts()).length);""") == 1, "the event page started and wrote the registration"
        driver.switch_to.window(page_handle)
        wait.until(lambda d: marks() == QUOTE)
    time.sleep(0.5)
    assert driver.execute_script("return document.querySelectorAll('mark.kw-highlight').length") == 3

    driver.switch_to.window(panel_handle)
    driver.find_element(By.ID, "btnLibrary").click()
    driver.find_element(By.ID, "librarySearch").clear()
    driver.find_element(By.ID, "librarySearch").send_keys("250000 tokens")
    wait.until(lambda d: d.find_elements(By.XPATH, "//button[contains(@aria-label, 'Delete highlight')]"))
    driver.find_element(By.XPATH, "//button[contains(@aria-label, 'Delete highlight')]").click()
    wait.until(lambda d: not d.find_elements(By.CSS_SELECTOR, "#libraryList li"))
    assert panel_js("done((await chrome.scripting.getRegisteredContentScripts()).length)") == 0
    driver.switch_to.window(page_handle)
    wait.until(lambda d: marks() == "")
    driver.refresh()
    wait.until(lambda d: d.execute_script("return document.readyState") == "complete")
    assert marks() == ""
    print(f"Firefox {driver.capabilities['browserVersion']}: history database kept at v1, the library database, the search index, the Library view, Notes, the vault download and a registered highlight (marked, remarked after a reload, marked once when the event page starts on a page loaded without it, deleted) passed.")
except Exception:
    print("Firefox failure:", driver.current_url, driver.find_element(By.TAG_NAME, "body").text[:1200])
    raise
finally:
    driver.quit()
    server.shutdown()
    server.server_close()
