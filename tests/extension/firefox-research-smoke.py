"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-research-smoke.py

Research, Search settings and digests in Firefox. Research: the searches wait for approval in the step log, the SearXNG results are
read with fetchSource and the answer cites them. The result pages have names of their own (network.dns.localDomains sends them to
this test's server), because an address on this machine is one research refuses to read. Digests: Firefox has no offscreen
documents, so the event page runs them in a frame. Firefox stops an event page that has had no events for a while
(extensions.background.idle.timeout, 25 s here) and the model takes 30 s, so the run must keep its event page awake: without the
runner's messages every 20 s the frame goes with the page and the digest never ends (checked once by taking them out)."""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread
from urllib.parse import parse_qs, urlparse

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

ROOT = Path(__file__).resolve().parents[2]
ATOM = (ROOT / "tests/fixtures/feeds/leafcut-releases.atom").read_bytes()
ARTICLE = "<!doctype html><title>{0}</title><article><h1>{0}</h1>" + "<p>{1} </p>" * 6 + "</article>"
PAGES = {"news.test": ("Two bulges of water", "The Moon pulls the near ocean harder than the Earth, and the Earth harder than the far ocean."),
         "other.test": ("Spring and neap tides", "When Sun and Moon line up their bulges add up to spring tides.")}
sys.stdout.reconfigure(encoding="utf-8")
asked, requests = [], []


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, body, kind):
        self.send_response(200)
        self.send_header("Content-Type", kind)
        self.end_headers()
        self.wfile.write(body if isinstance(body, bytes) else body.encode())

    def do_GET(self):
        host, url = self.headers["Host"].split(":")[0], urlparse(self.path)
        asked.append(host + url.path)
        if url.path == "/search":
            query = parse_qs(url.query)["q"][0]
            return self.send(json.dumps({"query": query, "results": [{"url": f"http://{name}:{port}/page", "title": title, "content": text} for name, (title, text) in PAGES.items()]}), "application/json")
        if url.path == "/feed.atom":
            return self.send(ATOM, "application/atom+xml; charset=utf-8")
        if host in PAGES:
            return self.send(ARTICLE.format(*PAGES[host]), "text/html; charset=utf-8")
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        requests.append(body)
        system, said = body["messages"][0]["content"], body["messages"][-1]["content"]
        if system.startswith("You plan web searches"):
            answer = json.dumps({"queries": [] if "pages_read" in said else ["why two tides a day"]})
        elif system.startswith("You write a digest"):
            time.sleep(30)
            answer = "Version 6 is out [S1]."
        else:
            answer = "The Moon makes two bulges [S1], and spring tides come when Sun and Moon line up [S2]."
        self.send("data: " + json.dumps({"choices": [{"delta": {"content": answer}}]}) + "\n\ndata: [DONE]\n\n", "text/event-stream")


server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
port = server.server_port
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{port}"
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
options.set_preference("network.dns.localDomains", ",".join(PAGES))
options.set_preference("extensions.background.idle.timeout", 25000)
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 60)
driver.set_script_timeout(60)
panel_js = lambda script, *args: driver.execute_async_script("const done = arguments[arguments.length - 1]; (async () => {" + script + "})().catch(e => done({ error: String(e) }));", *args)

try:
    addon_id = driver.install_addon(str(ROOT / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(1280, 900)
    driver.get(f"moz-extension://{host}/src/sources/pdf-reader.html")  # any extension page reaches storage; the panel upgrades these 0.9.3 keys on its first load
    assert panel_js("await chrome.storage.local.set({ endpoint: arguments[0], model: 'fixture-model', rememberHistory: true, followUps: 'off' }); done(true)", origin) is True
    driver.get(f"moz-extension://{host}/src/panel/panel.html?expanded=1")
    wait.until(lambda d: d.find_element(By.ID, "modelName").text == "fixture-model")
    # the panel's let-bound state (cfg, workspace) is out of the reach of scripts run here: they read storage and call its functions
    assert panel_js("await saveCfg({ search: { backend: 'searxng', searxng: arguments[0] } }); done((await chrome.storage.local.get('search')).search.backend)", origin) == "searxng"

    # Research: nothing is searched until the searches are sent, then the result pages are read and cited
    driver.find_element(By.CSS_SELECTOR, '#askMode [data-mode="research"]').click()
    assert "SearXNG" in driver.find_element(By.ID, "researchModeHint").text
    driver.find_element(By.ID, "chatInput").send_keys("Why are there two tides a day?")
    driver.find_element(By.ID, "btnSend").click()
    wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, ".research-ask form"))
    note = driver.find_element(By.CSS_SELECTOR, ".research-ask p").text
    assert note == f"These searches go to SearXNG (127.0.0.1:{port}). Edit or clear any of them. Nothing is sent until you search.", note
    assert [q.get_attribute("value") for q in driver.find_elements(By.CSS_SELECTOR, ".research-query")] == ["why two tides a day"]
    assert not any("/search" in a for a in asked), asked
    driver.find_element(By.CSS_SELECTOR, '.research-ask button[type="submit"]').click()
    wait.until(lambda d: "two bulges" in d.execute_script("return document.querySelector('.chat-a')?.textContent || ''") and d.find_element(By.ID, "btnSend").is_enabled())
    assert "127.0.0.1/search" in asked and "news.test/page" in asked and "other.test/page" in asked, asked
    final = requests[-1]["messages"][-1]["content"]
    assert final.startswith("Why are there two tides a day?\n\n--- attached file [S1]: Two bulges of water ---"), final[:200]
    assert "--- attached file [S2]: Spring and neap tides ---" in final
    sources = panel_js("const { lastWorkspaceId } = await chrome.storage.local.get('lastWorkspaceId'); done((await storeHistory('get', lastWorkspaceId)).sources.map(s => [s.ref, s.url, s.status]))")
    assert sources == [["S1", f"http://news.test:{port}/page", "context"], ["S2", f"http://other.test:{port}/page", "context"]], sources
    head = driver.find_element(By.CSS_SELECTOR, ".research-log summary").text
    assert head == "Research · 1 search · 2 pages read", head

    # Settings → Search and Digests render
    driver.find_element(By.ID, "gear").click()
    wait.until(lambda d: d.find_element(By.ID, "digestsHeading").is_displayed())
    assert driver.find_element(By.CSS_SELECTOR, 'input[name="searchBackend"][value="searxng"]').is_selected()

    # A digest in the event page's frame, with a model slower than the background's idle timeout
    started = panel_js("""const { selection } = await chrome.storage.local.get('selection');
      await saveCfg({ digests: [{ id: 'd1', name: 'leafcut releases', urls: [arguments[0]], searches: [], every: 1440, at: '07:00', prompt: 'Summarize.', target: selection, localOnly: true, keep: 3, language: 'English' }] });
      done(await chrome.runtime.sendMessage({ cmd: 'digest', op: 'run', id: 'd1' }));""", origin + "/feed.atom")
    assert started == {"ok": True}, started
    last = None
    for _ in range(200):
        last = panel_js("done((await chrome.storage.local.get('digest:d1'))['digest:d1']?.last || null)")
        if last:
            break
        time.sleep(0.5)
    assert last and last["ok"] and last["items"] == 10, last
    saved = panel_js("const e = await storeHistory('get', arguments[0]); done([e.title.startsWith('Digest · leafcut releases'), e.sources.length, e.turns[0].answer])", last["workspaceId"])
    assert saved == [True, 10, "Version 6 is out [S1]."], saved
    alarms = panel_js("done((await chrome.alarms.getAll()).map(a => a.name))")
    assert "kw-digest:d1:1440:07:00" in alarms, alarms
    assert panel_js("const page = await chrome.runtime.getBackgroundPage(); done([!!page, !!page?.document.getElementById('kw-runner')])") == [True, False], "the frame went with the run"
    print(f"Firefox {driver.capabilities['browserVersion']}: research (approval, SearXNG results read and cited), Search and Digests settings, and a digest in the event page's frame that outlived a 25 s idle timeout passed.")
except Exception:
    print("Firefox failure:", driver.current_url, driver.find_element(By.TAG_NAME, "body").text[:1200])
    raise
finally:
    driver.quit()
    server.shutdown()
    server.server_close()
