"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-smoke.py"""
import json
import os
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait
from selenium.common.exceptions import StaleElementReferenceException


requests = []
sys.stdout.reconfigure(encoding="utf-8")


class Fixture(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.send_header("Content-Type", "application/pdf" if self.path == "/citation.pdf" else "application/json" if self.path == "/v1/models" else "text/html")
        self.end_headers()
        if self.path == "/citation.pdf":
            objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>"]
            kids = []
            for number in range(1, 17):
                color = "0.1 0.6 0.9" if number == 10 else "0.8 0.2 0.1"
                stream = f"{color} rg 0 0 612 792 re f 0 g BT /F1 18 Tf 40 740 Td (Evidence on page {number}) Tj ET"
                index = len(objects) + 1
                kids.append(f"{index} 0 R")
                objects.extend([f"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents {index + 1} 0 R >>", f"<< /Length {len(stream)} >>\nstream\n{stream}\nendstream"])
            objects[1] = f"<< /Type /Pages /Count 16 /Kids [{' '.join(kids)}] >>"
            data, offsets = "%PDF-1.4\n", []
            for index, obj in enumerate(objects, 1):
                offsets.append(len(data))
                data += f"{index} 0 obj\n{obj}\nendobj\n"
            xref = len(data)
            data += f"xref\n0 {len(objects) + 1}\n0000000000 65535 f \n" + "".join(f"{offset:010} 00000 n \n" for offset in offsets)
            data += f"trailer\n<< /Size {len(objects) + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF"
            self.wfile.write(data.encode())
            return
        if self.path == "/v1/models":
            self.wfile.write(b'{"data":[{"id":"fixture-model"}]}')
            return
        if self.path == "/notes":
            self.wfile.write(('<!doctype html><title>Capacity report</title><article style="margin:2000px 40px 500px;font:20px/1.7 sans-serif"><p>The following limit applies to production deployments.</p><p>The server <strong>supports 250000 tokens</strong> per request.</p><p>Concurrent requests share the available cache.</p><p>' + 'Each request needs enough capacity for its input and generated answer. ' * 20 + '</p></article>').encode())
            return
        self.wfile.write(b'<!doctype html><title>Canvas dashboard</title><style>body{margin:0;background:#18344c;color:white}</style><canvas width="960" height="640"></canvas><script>const ctx=document.querySelector("canvas").getContext("2d");ctx.fillStyle="#18344c";ctx.fillRect(0,0,960,640);ctx.fillStyle="white";ctx.font="40px sans-serif";ctx.fillText("Orders: 42",600,70);</script>')

    def do_POST(self):
        requests.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        ref = re.search(r"\[(S\d+)\] Capacity report", json.dumps(requests[-1]))
        answer = f'“The server **supports 250000 tokens** per request.” [{ref[1]}]' if ref else "# Dashboard findings\n\nOrders: 42"
        self.wfile.write(("data: " + json.dumps({"choices": [{"delta": {"content": answer}}]}) + "\n\ndata: [DONE]\n\n").encode())


server = ThreadingHTTPServer(("127.0.0.1", 0), Fixture)
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
# the panel rebuilds its cards while a wait is looking at one: a stale reference is a reason to look again, not a failure
wait = WebDriverWait(driver, 20, ignored_exceptions=(StaleElementReferenceException,))
driver.set_script_timeout(20)

try:
    addon_id = driver.install_addon(str(Path(__file__).resolve().parents[2] / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(1440, 1000)
    driver.get(origin)
    source_handle = driver.current_window_handle
    driver.switch_to.new_window("tab")
    driver.get(f"moz-extension://{host}/src/panel/panel.html?expanded=1")
    wait.until(lambda d: d.find_element(By.ID, "hosts").get_attribute("value") == "localhost")
    driver.find_element(By.ID, "gear").click()
    wait.until(lambda d: d.find_element(By.ID, "viewSettings").is_displayed())
    driver.find_element(By.ID, "hosts").clear()
    driver.find_element(By.ID, "hosts").send_keys(origin)
    driver.find_element(By.ID, "btnScan").click()
    wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, ".model input"))
    driver.find_element(By.CSS_SELECTOR, ".model input").click()
    wait.until(lambda d: d.find_element(By.ID, "modelName").text == "fixture-model")
    # the fixture server is on 127.0.0.1, so suggested follow-ups would send one more request after each answer: the counts below are of answers
    driver.execute_script("const s = document.getElementById('followUps'); s.value = 'off'; s.dispatchEvent(new Event('change'))")
    driver.find_element(By.ID, "btnBack").click()
    driver.find_element(By.ID, "btnTabs").click()
    wait.until(lambda d: d.find_elements(By.CSS_SELECTOR, "#tabChoices input"))
    driver.find_element(By.CSS_SELECTOR, "#tabChoices input").click()
    driver.find_element(By.ID, "btnAddTabs").click()
    driver.find_element(By.ID, "btnCapture").click()
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, ".source-card")) == 2 and d.find_element(By.ID, "btnCapture").is_enabled())
    driver.find_element(By.CSS_SELECTOR, ".source-card button[aria-label^='Remove']").click()
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, ".source-card")) == 1)
    driver.find_element(By.ID, "btnGo").click()
    wait.until(lambda d: len(requests) == 1 and d.find_element(By.ID, "btnGo").is_enabled())
    assert not driver.find_element(By.ID, "err").is_displayed(), driver.find_element(By.ID, "err").text
    assert len(requests) == 1
    pixel = driver.execute_async_script("""
      const done = arguments[0];
      fetch(document.getElementById('sourceImage').src).then(r => r.blob()).then(createImageBitmap).then(image => {
        const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1;
        const ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0); image.close();
        done([...ctx.getImageData(0, 0, 1, 1).data]);
      }).catch(error => done({error: error.message}));
    """)
    assert pixel == [24, 52, 76, 255], pixel
    for button, kind in [("btnOpenTab", "normal"), ("btnExpand", "popup")]:
        old_handles = set(driver.window_handles)
        driver.find_element(By.ID, "btnWorkspaceMenu").click()
        driver.find_element(By.ID, button).click()
        handle = wait.until(lambda d: next(iter(set(d.window_handles) - old_handles), None))
        driver.switch_to.window(handle)
        wait.until(lambda d: "handoff" not in d.current_url and len(d.find_elements(By.CSS_SELECTOR, ".source-card")) == 1)
        field = driver.find_element(By.ID, "chatInput")
        field.send_keys("Continue this research")
        driver.find_element(By.ID, "workspaceName").clear()
        driver.find_element(By.ID, "workspaceName").send_keys("Research " + kind)
        driver.find_element(By.ID, "btnHistory").click()
        wait.until(lambda d: "Research " + kind in d.find_element(By.ID, "historyList").text)
        driver.find_element(By.ID, "btnHistoryBack").click()
        driver.refresh()
        wait.until(lambda d: d.find_element(By.ID, "chatInput").get_attribute("value") == "Continue this research")
        driver.find_element(By.CSS_SELECTOR, ".recapture-source").click()
        wait.until(lambda d: d.find_element(By.CSS_SELECTOR, ".recapture-source").is_enabled())
        assert not driver.find_element(By.ID, "err").is_displayed(), driver.find_element(By.ID, "err").text
        own_url = driver.current_url
        driver.set_context("chrome")
        assert driver.execute_script("return gBrowser.selectedBrowser.currentURI.spec") == own_url
        driver.set_context("content")
        before = len(requests)
        driver.find_element(By.ID, "btnSend").click()
        wait.until(lambda d: len(requests) == before + 1 and d.find_element(By.ID, "btnSend").is_enabled())
    assert len(requests) == 3
    if os.environ.get("TEST_ARTIFACTS"):
        driver.save_screenshot(str(Path(os.environ["TEST_ARTIFACTS"]) / "firefox-workspace.png"))
    workspace_handle = driver.current_window_handle
    driver.switch_to.window(source_handle)
    driver.switch_to.new_window("tab")
    driver.get(origin + "/notes")
    notes_handle = driver.current_window_handle
    driver.switch_to.window(workspace_handle)
    driver.find_element(By.ID, "btnTabs").click()
    driver.find_element(By.XPATH, "//div[@id='tabChoices']/label[contains(., 'Capacity report')]/input").click()
    driver.find_element(By.ID, "btnAddTabs").click()
    driver.find_element(By.ID, "chatInput").send_keys("Quote the server capacity.")
    driver.find_element(By.ID, "btnSend").click()
    wait.until(lambda d: len(requests) == 4 and d.find_element(By.ID, "btnSend").is_enabled())
    driver.find_element(By.CSS_SELECTOR, ".citation").click()
    assert driver.find_element(By.ID, "passageKind").text.lower() == "matched passage"
    driver.find_element(By.ID, "btnOpenEvidence").click()
    wait.until(lambda d: d.find_element(By.ID, "evidenceStatus").text == "Passage selected on the original page.")
    driver.switch_to.window(notes_handle)
    assert driver.execute_script("return getSelection().toString()") == "The server supports 250000 tokens per request."
    assert driver.execute_script("const r=getSelection().getRangeAt(0).getBoundingClientRect();return r.top>=0 && r.bottom<=innerHeight")
    driver.close()
    driver.switch_to.window(workspace_handle)
    old_handles = set(driver.window_handles)
    driver.find_element(By.ID, "btnOpenEvidence").click()
    handle = wait.until(lambda d: next(iter(set(d.window_handles) - old_handles), None))
    driver.switch_to.window(handle)
    wait.until(lambda d: d.execute_script("return getSelection().toString()") == "The server supports 250000 tokens per request.")
    if os.environ.get("TEST_ARTIFACTS"):
        driver.save_screenshot(str(Path(os.environ["TEST_ARTIFACTS"]) / "firefox-selected-passage.png"))
    driver.get(f"moz-extension://{host}/src/sources/pdf-reader.html?url={origin}/citation.pdf&page=10")
    wait.until(lambda d: d.find_element(By.ID, "pdfSheet").get_attribute("data-page") == "10")
    assert "Evidence on page 10" in driver.find_element(By.ID, "pdfText").get_attribute("textContent")
    assert driver.execute_script("return [...document.querySelector('#pdfSheet canvas').getContext('2d').getImageData(10,10,1,1).data]") == [26, 153, 230, 255]
    driver.find_element(By.ID, "pdfNext").click()
    wait.until(lambda d: d.find_element(By.ID, "pdfSheet").get_attribute("data-page") == "11")
    driver.refresh()
    wait.until(lambda d: d.find_element(By.ID, "pdfSheet").get_attribute("data-page") == "11")
    print(f"Firefox {driver.capabilities['browserVersion']}: capture, tab/window handoff, reload, recapture, focus restoration, citation selection and PDF page rendering/navigation passed.")
except Exception:
    print("Firefox failure:", driver.current_url, driver.find_element(By.TAG_NAME, "body").text[:1200])
    raise
finally:
    driver.quit()
    server.shutdown()
    server.server_close()
