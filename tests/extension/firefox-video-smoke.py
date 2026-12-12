"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-video-smoke.py

Video and audio in Firefox: a page's <track> captions, a timestamp chip that plays the video, key frames with the colors the video has
at their times, a recording transcribed from a file and from its address through an OpenAI-style endpoint (WebAudio decoding), the
Audio settings, and the reason the tab-audio recording is missing (Firefox has no tabCapture or offscreen documents)."""
import base64
import json
import re
import struct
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
FIXTURES = ROOT / "tests/fixtures/media"
VIDEO = (FIXTURES / "colors.webm").read_bytes()
CUES = (FIXTURES / "cues.vtt").read_bytes()
REPLY = (FIXTURES / "whisper-cpp-jfk.verbose.json").read_bytes()
PAGE = b'<!doctype html><title>Colors</title><body style="margin:0"><video id="v" src="/colors.webm" muted controls width="640" height="360"><track kind="captions" srclang="en" label="English" src="/cues.vtt" default></video>'
CAPTIONS = "[0:00] The screen is red. Now it is green & calm. Blue comes next. Last, yellow."
SAID = "[0:00] And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country."
# 2 s of a 220 Hz tone as 16 kHz mono PCM16, for the recording that is transcribed
FRAMES = 2 * 16000
TONE = b"".join(struct.pack("<h", round(3000 * __import__("math").sin(2 * 3.141592653589793 * 220 * i / 16000))) for i in range(FRAMES))
WAV = b"RIFF" + struct.pack("<I", 36 + len(TONE)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 16000, 32000, 2, 16) + b"data" + struct.pack("<I", len(TONE)) + TONE
posts = []
sys.stdout.reconfigure(encoding="utf-8")


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, body, kind, status=200, extra=None):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        for key, value in (extra or {}).items():
            self.send_header(key, value)
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path == "/colors.webm":
            wanted = re.match(r"bytes=(\d+)-(\d*)", self.headers.get("Range", ""))
            if not wanted:
                return self.send(VIDEO, "video/webm", extra={"Accept-Ranges": "bytes"})
            start = int(wanted.group(1))
            end = int(wanted.group(2)) if wanted.group(2) else len(VIDEO) - 1
            return self.send(VIDEO[start:end + 1], "video/webm", 206, {"Accept-Ranges": "bytes", "Content-Range": f"bytes {start}-{end}/{len(VIDEO)}"})
        if path == "/cues.vtt":
            return self.send(CUES, "text/vtt")
        if path == "/talk.wav":
            return self.send(WAV, "audio/wav")
        self.send(PAGE, "text/html")

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        if self.path.startswith("/v1/audio/transcriptions"):
            posts.append((self.headers.get("Authorization"), body))
            return self.send(REPLY, "application/json")
        self.send(b'data: {"choices":[{"delta":{"content":"Summary"}}]}\n\ndata: [DONE]\n\n', "text/event-stream")


server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 30)
driver.set_script_timeout(60)
panel_js = lambda script, *args: driver.execute_async_script("const done = arguments[arguments.length - 1]; (async () => {" + script + "})().catch(e => done({ error: String(e) }));", *args)

try:
    addon_id = driver.install_addon(str(ROOT / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(1280, 900)
    driver.get(origin + "/video.html")
    video_handle = driver.current_window_handle
    wait.until(lambda d: d.execute_script("return document.getElementById('v').readyState >= 2"))
    driver.switch_to.new_window("tab")
    driver.get(f"moz-extension://{host}/src/sources/pdf-reader.html")  # any extension page reaches storage; the panel upgrades these 0.9.3 keys on its first load
    panel_js("chrome.storage.local.set({ endpoint: arguments[0], model: 'fixture-model', rememberHistory: false, followUps: 'off', audio: { preset: '', base: arguments[0] + '/v1', model: 'whisper-test', language: 'en' } }).then(done)", origin)
    driver.get(f"moz-extension://{host}/src/panel/panel.html")
    wait.until(lambda d: d.find_element(By.ID, "modelName").text == "fixture-model")

    # Settings -> Audio: the section is there, tab capture is explained as missing, and the test button reaches the endpoint
    driver.find_element(By.ID, "gear").click()
    note = driver.find_element(By.ID, "audioTabNote")
    assert note.is_displayed() and "needs Chrome" in note.text, "the missing tab recording is explained: %r" % note.text
    assert [o.text for o in driver.find_elements(By.CSS_SELECTOR, "#audioPreset option")] == ["Custom", "vLLM Whisper (local)", "speaches (local)", "Groq", "OpenAI"]
    driver.find_element(By.ID, "audioKey").send_keys("k-test")
    driver.find_element(By.ID, "btnAudioKey").click()
    wait.until(lambda d: d.find_element(By.ID, "audioKey").get_attribute("placeholder") == "Saved. Type to replace.")
    driver.find_element(By.ID, "btnAudioCheck").click()
    wait.until(lambda d: "answered in" in d.find_element(By.ID, "audioStatus").text)
    seen = posts[0][0] if posts else None
    assert seen == "Bearer k-test", "the key is sent as a bearer token, the server saw %r" % seen
    driver.find_element(By.ID, "btnBack").click()

    # <track> captions of the page, read through executeScript in Firefox
    tab_id = panel_js("done((await chrome.tabs.query({})).find(tab => tab.url === arguments[0]).id)", origin + "/video.html")
    page_source = panel_js("const s = await extract('auto', arguments[0], new AbortController().signal); done([s.kind, s.title, s.text, s.media.site, s.langName])", tab_id)
    assert page_source == ["video", "Colors", CAPTIONS, "html5", "English"], page_source

    # a timestamp chip plays the video in its tab
    # a saved workspace holds the video as a source (workspace is a let, which a script run by the driver cannot reach)
    panel_js("""const source = { ref: 'S1', kind: 'video', title: 'Colors', url: arguments[0], status: 'ready', text: '[0:00] x', media: { site: 'html5', duration: 8 } };
      await importWorkspace(JSON.stringify({ format: 'knowledge-wizard', version: 1, workspace: { sources: [source], turns: [], copyLog: [] } }));
      const answer = document.createElement('div'); answer.id = 'answer'; document.body.append(answer);
      renderMarkdown(answer, 'Blue starts at [0:04].', { final: true }); done(true)""", origin + "/video.html")
    driver.find_element(By.CSS_SELECTOR, "#answer button.timestamp").click()
    driver.switch_to.window(video_handle)
    wait.until(lambda d: d.execute_script("const v = document.getElementById('v'); return v.currentTime >= 4 && !v.paused"))
    driver.execute_script("document.getElementById('v').pause()")

    # key frames: the colors the video has at 1, 3, 5 and 7 seconds
    driver.switch_to.window(driver.window_handles[1])
    colors = panel_js("""const tab = (await chrome.tabs.query({})).find(t => t.url === arguments[0]), frames = await captureFrames(tab, [1, 3, 5, 7], new AbortController().signal), out = [];
      for (const f of frames) {
        const bitmap = await createImageBitmap(await (await fetch(f.image.url)).blob()), c = document.createElement('canvas'); c.width = c.height = 1;
        c.getContext('2d').drawImage(bitmap, 80, 45, 1, 1, 0, 0, 1, 1); out.push([f.at, ...c.getContext('2d').getImageData(0, 0, 1, 1).data.slice(0, 3)]);
      }
      done(out)""", origin + "/video.html")
    expected = [[1, 204, 0, 0], [3, 0, 136, 0], [5, 0, 0, 204], [7, 204, 204, 0]]
    assert all(c[0] == e[0] and all(abs(a - b) <= 24 for a, b in zip(c[1:], e[1:])) for c, e in zip(colors, expected)), colors

    # a recording from a file and from its address, decoded by Firefox's WebAudio and posted as 16 kHz mono WAV
    posts.clear()
    from_file = panel_js("""const file = new File([Uint8Array.from(atob(arguments[0]), c => c.charCodeAt(0))], 'tone.wav', { type: 'audio/wav' });
      const s = await readAttachment(file, new AbortController().signal); done([s.kind, s.text, s.media, s.transcript.model])""", base64.b64encode(WAV).decode())
    assert from_file == ["audio", SAID, {"site": "file", "duration": 2}, "whisper-test"], from_file
    from_url = panel_js("const s = await fetchSource(arguments[0], new AbortController().signal); done([s.kind, s.title, s.fetchedVia, s.text, s.media])", origin + "/talk.wav")
    assert from_url == ["audio", "talk.wav", "fetch", SAID, {"site": "url", "duration": 2}], from_url
    sent = posts[0][1]
    start = sent.index(b"RIFF")
    assert struct.unpack("<HHIIHH", sent[start + 20:start + 36]) == (1, 1, 16000, 32000, 2, 16) and struct.unpack("<I", sent[start + 40:start + 44])[0] == FRAMES * 2, "16 kHz mono 16-bit, 2 s"
    assert len(posts) == 2
    print(f"Firefox {driver.capabilities['browserVersion']}: audio settings, track captions, a timestamp chip, key frames, and transcription of a file and an address passed.")
except Exception:
    print("Firefox failure:", driver.current_url, driver.find_element(By.TAG_NAME, "body").text[:1200])
    raise
finally:
    driver.quit()
