"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-voice-smoke.py

Voice in Firefox: the speech settings, dictation through Firefox's fake microphone and a transcription endpoint, the microphone grant tab,
an answer read aloud through a speech server (the sentence highlight moves, Stop ends it), and an audio overview written by a fake model,
played turn by turn and chapter by chapter with two voices, and kept with the workspace across a reload."""
import base64
import json
import struct
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import Select, WebDriverWait

ROOT = Path(__file__).resolve().parents[2]
REPLY = (ROOT / "tests/fixtures/media/whisper-cpp-jfk.verbose.json").read_bytes()
SAID = "And so, my fellow Americans, ask not what your country can do for you. Ask what you can do for your country."
SCRIPT = {"title": "Tides", "turns": [
    {"host": "A", "chapter": "The Moon", "text": "The Moon pulls on the sea [S1]. That makes the tide."},
    {"host": "B", "chapter": "", "text": "And the Sun? [S1]"},
    {"host": "A", "chapter": "The Sun", "text": "A smaller pull [S1]."},
]}
# the model answers in order: the question, then the script
ANSWERS = ["The Moon pulls the sea [S1]. High tide comes twice a day. The Sun adds a smaller pull.", json.dumps(SCRIPT)]
# 0.4 s of a 440 Hz tone, 16 kHz mono 16-bit: what the speech server answers with
FRAMES = 6400
TONE = b"".join(struct.pack("<h", round(3000 * __import__("math").sin(2 * 3.141592653589793 * 440 * i / 16000))) for i in range(FRAMES))
WAV = b"RIFF" + struct.pack("<I", 36 + len(TONE)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 1, 16000, 32000, 2, 16) + b"data" + struct.pack("<I", len(TONE)) + TONE
transcriptions, speech, chats = [], [], []
sys.stdout.reconfigure(encoding="utf-8")


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, body, kind, status=200):
        self.send_response(status)
        self.send_header("Content-Type", kind)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        self.send(b"[]", "application/json")

    def do_POST(self):
        body = self.rfile.read(int(self.headers["Content-Length"]))
        path = self.path.split("?")[0]
        if path == "/v1/audio/transcriptions":
            transcriptions.append((self.headers.get("Authorization"), body))
            return self.send(REPLY, "application/json")
        if path == "/v1/audio/speech":
            speech.append(json.loads(body))
            return self.send(WAV, "audio/wav")
        chats.append(json.loads(body))
        text = ANSWERS.pop(0) if ANSWERS else "Answer."
        self.send(("data: " + json.dumps({"choices": [{"delta": {"content": text}, "finish_reason": "stop"}]}) + "\n\ndata: [DONE]\n\n").encode(), "text/event-stream")


server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
Thread(target=server.serve_forever, daemon=True).start()
origin = f"http://127.0.0.1:{server.server_port}"
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
for pref, value in {"media.navigator.streams.fake": True, "media.navigator.permission.disabled": True, "media.autoplay.default": 0, "media.autoplay.blocking_policy": 0}.items():
    options.set_preference(pref, value)
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 30)
driver.set_script_timeout(60)
panel_js = lambda script, *args: driver.execute_async_script("const done = arguments[arguments.length - 1]; (async () => {" + script + "})().catch(e => done({ error: String(e) }));", *args)
by = lambda css: driver.find_element(By.CSS_SELECTOR, css)
text_of = lambda css: by(css).text.strip()

try:
    addon_id = driver.install_addon(str(ROOT / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.set_window_size(1280, 900)
    driver.get(f"moz-extension://{host}/src/sources/pdf-reader.html")  # any extension page reaches storage; the panel upgrades these 0.9.3 keys on its first load
    panel_js("chrome.storage.local.set({ endpoint: arguments[0], model: 'fixture-model', rememberHistory: true, followUps: 'off', audio: { preset: '', base: arguments[0] + '/v1', model: 'whisper-test', language: 'en' } }).then(done)", origin)
    driver.get(f"moz-extension://{host}/src/panel/panel.html")
    wait.until(lambda d: d.find_element(By.ID, "modelName").text == "fixture-model")
    panel_handle = driver.current_window_handle

    # Settings -> Audio -> Speech: browser voices by default, a speech server with presets once chosen
    driver.find_element(By.ID, "gear").click()
    engine = Select(driver.find_element(By.ID, "speechEngine"))
    assert engine.first_selected_option.get_attribute("value") == "browser"
    assert "Speech is made by" in text_of("#speechPrivacy"), text_of("#speechPrivacy")
    engine.select_by_value("server")
    wait.until(lambda d: d.find_element(By.ID, "speechServer").is_displayed() and not d.find_element(By.ID, "speechBrowser").is_displayed())
    assert text_of("#speechPrivacy") == "A speech server is not set up. Choose an endpoint and model in Settings → Audio.", text_of("#speechPrivacy")
    assert [o.text for o in driver.find_elements(By.CSS_SELECTOR, "#speechPreset option")] == ["Custom", "OpenAI", "Kokoro-FastAPI (local)", "speaches (local)"]
    Select(driver.find_element(By.ID, "speechPreset")).select_by_value("kokoro")
    wait.until(lambda d: d.find_element(By.ID, "speechBase").get_attribute("value") == "http://localhost:8880/v1")
    assert [driver.find_element(By.ID, i).get_attribute("value") for i in ("speechModel", "speechName0", "speechName1")] == ["kokoro", "af_bella", "am_michael"]
    for field, value in (("speechBase", origin + "/v1"), ("speechModel", "kokoro"), ("speechName0", "af_bella"), ("speechName1", "am_michael")):
        box = driver.find_element(By.ID, field)
        box.clear()
        box.send_keys(value)
        box.send_keys("\t")
    wait.until(lambda d: "Speech is made by 127.0.0.1" in d.find_element(By.ID, "speechPrivacy").text)
    driver.find_element(By.ID, "btnSpeechTest").click()
    wait.until(lambda d: d.find_element(By.ID, "speechStatus").text.startswith("Spoke with"))
    assert [(r["input"], r["voice"], r["response_format"]) for r in speech] == [("This is the first voice.", "af_bella", "mp3"), ("And this is the second.", "am_michael", "mp3")], speech
    driver.find_element(By.ID, "btnBack").click()

    # dictation: Firefox's fake microphone records, the recording is transcribed through the endpoint, the words land in the composer
    mic = driver.find_element(By.ID, "btnMic")
    mic.click()
    wait.until(lambda d: d.find_element(By.ID, "btnMic").get_attribute("aria-pressed") == "true")
    assert text_of("#dictationStatus").startswith("Recording"), text_of("#dictationStatus")
    time.sleep(1.5)
    mic.click()
    wait.until(lambda d: d.find_element(By.ID, "chatInput").get_attribute("value") != "")
    assert driver.find_element(By.ID, "chatInput").get_attribute("value") == SAID
    body = transcriptions[0][1]
    start = body.index(b"RIFF")
    assert struct.unpack("<HHIIHH", body[start + 20:start + 36]) == (1, 1, 16000, 32000, 2, 16) and b'filename="audio.wav"' in body, "16 kHz mono 16-bit WAV of the recording"
    driver.find_element(By.ID, "chatInput").clear()

    # the grant tab asks, tells the panel, and closes itself
    driver.switch_to.new_window("tab")
    driver.get(f"moz-extension://{host}/src/background/mic-grant.html")
    wait.until(lambda d: len(d.window_handles) == 1)
    driver.switch_to.window(panel_handle)
    wait.until(lambda d: d.find_element(By.ID, "dictationStatus").text == "The microphone is allowed. Press the microphone to dictate.")

    # a workspace with a source (workspace is a let, which a script run by the driver cannot reach), then an answer, read aloud through the speech server
    panel_js("""const source = { ref: 'S1', kind: 'article', title: 'Tides', url: 'https://example.test/tides', status: 'ready', text: 'The Moon pulls on the sea.' };
      await importWorkspace(JSON.stringify({ format: 'knowledge-wizard', version: 1, workspace: { sources: [source], turns: [], copyLog: [] } })); done(true)""")
    driver.find_element(By.ID, "chatInput").send_keys("Why?")
    driver.find_element(By.ID, "btnSend").click()
    wait.until(lambda d: len(d.find_elements(By.CSS_SELECTOR, ".chat-a .answer-voice")) == 1)
    voice_row = by(".chat-a .answer-voice")
    speech.clear()
    voice_row.find_element(By.CSS_SELECTOR, ".voice-play").click()
    marks = lambda: driver.execute_script("return [...(CSS.highlights.get('kw-reading') || [])].map(r => r.toString())")
    seen = []
    deadline = time.time() + 20
    while time.time() < deadline and len(seen) < 3:
        for sentence in marks():
            if not seen or seen[-1] != sentence:
                seen.append(sentence)
        time.sleep(0.05)
    assert seen == ["The Moon pulls the sea [S1].", "High tide comes twice a day.", "The Sun adds a smaller pull."], seen
    # the units are asked for ahead of playing, together, so the server may see them in any order
    assert sorted(r["input"] for r in speech)[:3] == sorted(["The Moon pulls the sea.", "High tide comes twice a day.", "The Sun adds a smaller pull."]), speech
    wait.until(lambda d: d.find_element(By.CSS_SELECTOR, ".chat-a .voice-play").text == "Read aloud")
    voice_row.find_element(By.CSS_SELECTOR, ".voice-play").click()
    wait.until(lambda d: d.find_element(By.CSS_SELECTOR, ".chat-a .voice-play").text == "Pause")
    voice_row.find_element(By.CSS_SELECTOR, ".voice-stop").click()
    wait.until(lambda d: d.find_element(By.CSS_SELECTOR, ".chat-a .voice-play").text == "Read aloud" and marks() == [])

    # an audio overview: the model's script comes back as chapters and a transcript, plays turn by turn with the two voices, and is kept
    driver.find_element(By.ID, "tabStudio").click()
    driver.find_element(By.ID, "btnOverview").click()
    driver.find_element(By.ID, "btnOverviewMake").click()
    wait.until(lambda d: d.find_element(By.ID, "overviewPlayer").is_displayed())
    assert chats[1]["messages"][0]["content"].startswith("You write the script of an audio overview"), "the second request is the script's"
    assert [b.text for b in driver.find_elements(By.CSS_SELECTOR, "#overviewChapters button")] == ["The Moon", "The Sun"]
    assert len(driver.find_elements(By.CSS_SELECTOR, "#overviewTranscript li")) == 3
    speech.clear()
    driver.find_element(By.ID, "btnOverviewPlay").click()
    turns, chapters = [], []

    def sample():
        current = driver.find_elements(By.CSS_SELECTOR, '#overviewTranscript li[aria-current="true"]')
        if current and (not turns or turns[-1] != current[0].get_attribute("data-turn")):
            turns.append(current[0].get_attribute("data-turn"))
            chapters.append(driver.find_element(By.CSS_SELECTOR, '#overviewChapters button[aria-current="true"]').text)

    deadline = time.time() + 30
    while time.time() < deadline and (driver.find_element(By.ID, "btnOverviewPlay").text != "Play" or len(turns) < 3):
        sample()
        time.sleep(0.05)
    sample()  # the player is back at the start
    assert turns == ["0", "1", "2", "0"], turns  # the end brings it back to the start
    assert chapters == ["The Moon", "The Moon", "The Sun", "The Moon"], chapters
    assert sorted((r["input"], r["voice"]) for r in speech) == sorted([("The Moon pulls on the sea. That makes the tide.", "af_bella"), ("And the Sun?", "am_michael"), ("A smaller pull.", "af_bella")]), speech
    driver.find_element(By.ID, "btnOverviewSave").click()
    wait.until(lambda d: d.find_element(By.ID, "btnOverviewSave").get_attribute("aria-pressed") == "true")
    driver.get(f"moz-extension://{host}/src/panel/panel.html")  # the last workspace comes back from IndexedDB with its kept overview
    wait.until(lambda d: d.find_element(By.ID, "modelName").text == "fixture-model" and d.find_elements(By.CSS_SELECTOR, ".source-card"))
    driver.find_element(By.ID, "tabStudio").click()
    driver.find_element(By.ID, "btnOverview").click()
    wait.until(lambda d: d.find_element(By.ID, "overviewPlayer").is_displayed())
    assert text_of("#overviewMeta") == "Written by fixture-model · 3 turns · kept with this workspace", text_of("#overviewMeta")
    assert len(chats) == 2, "the kept script was not asked for again"
    print(f"Firefox {driver.capabilities['browserVersion']}: speech settings, dictation, the grant tab, read aloud with its highlight, and an audio overview played, kept and restored passed.")
except Exception:
    print("Firefox failure:", driver.current_url, driver.find_element(By.TAG_NAME, "body").text[:1500])
    raise
finally:
    driver.quit()
