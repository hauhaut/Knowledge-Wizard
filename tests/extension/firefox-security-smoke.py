"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-security-smoke.py

The fetch policy and content security policy in Firefox (tests/extension/security.test.cjs does the same in Chromium): an
automated read follows a redirect on the internet by hand, never one into this machine or network, and sends no cookies; a page
added by hand sends them; extension pages load no remote image. network.dns.localDomains makes public.test and other.test, names
on the internet as far as the extension can tell, resolve to this machine, where one server plays every host.

The keys: Firefox lets content scripts read storage.local and has no setAccessLevel, so the keys live in the extension's own
IndexedDB. The keys an earlier build left in storage.local move there when the panel first opens; a content script then finds no
key in storage.local, the page's own IndexedDB, or the extension's BroadcastChannel. In a private window Firefox gives extension
pages no IndexedDB: the panel opens, refuses what needs a key with a message that says so, and writes no key anywhere."""
import json
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread

from selenium import webdriver
from selenium.common.exceptions import WebDriverException
from selenium.webdriver.firefox.service import Service

ROOT = Path(__file__).resolve().parents[2]
ARTICLE = "<!doctype html><title>Locks</title><article><h1>Locks</h1>" + "<p>A lock raises boats between two stretches of a canal at different levels.</p>" * 12 + "</article>"
seen = []
sys.stdout.reconfigure(encoding="utf-8")


class Site(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        host, path, port = self.headers.get("Host", "").split(":")[0], self.path, self.server.server_port
        if path != "/favicon.ico":
            seen.append((host, path, self.headers.get("Cookie", "")))
        moves = {"/to-private": f"http://127.0.0.1:{port}/secret", "/to-public": f"http://other.test:{port}/page"}
        if path in moves:
            self.send_response(302)
            self.send_header("Location", moves[path])
            self.end_headers()
            return
        self.send_response(200 if path in ("/page", "/set-cookie") else 404)
        if path == "/set-cookie":
            self.send_header("Set-Cookie", "sid=signed-in; Path=/; SameSite=Lax")
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.end_headers()
        self.wfile.write((ARTICLE if path == "/page" else "<p>signed in</p>").encode())


server = ThreadingHTTPServer(("127.0.0.1", 0), Site)
Thread(target=server.serve_forever, daemon=True).start()
port = server.server_port
base = f"http://public.test:{port}"
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
options.set_preference("network.dns.localDomains", "public.test,other.test")
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
driver.set_script_timeout(40)
# the script sees the page's function declarations, not its top-level let and const (secrets, cfg, saveSecret)
panel_js = lambda script, *args: driver.execute_async_script("const done = arguments[arguments.length - 1]; (async () => {" + script + "})().catch(e => done({ error: String(e) }));", *args)
read = lambda url, automated: panel_js("fetchSource(arguments[0], AbortSignal.timeout(15000), arguments[1]).then(s => done({ url: s.url, text: s.text.slice(0, 20) }), e => done({ error: e.message }))", url, automated)
failures = []


def check(name, ok, detail=""):
    print(("ok   " if ok else "FAIL ") + name + ("" if ok else f": {detail}"))
    if not ok:
        failures.append(name)


try:
    addon_id = driver.install_addon(str(ROOT / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    # what the user does in about:addons, Run in Private Windows: allowed, then the add-on reloads
    allowed = driver.execute_async_script("""const done = arguments[arguments.length - 1], id = arguments[0];
      const { ExtensionPermissions } = ChromeUtils.importESModule("resource://gre/modules/ExtensionPermissions.sys.mjs");
      const { AddonManager } = ChromeUtils.importESModule("resource://gre/modules/AddonManager.sys.mjs");
      ExtensionPermissions.add(id, { permissions: ["internal:privateBrowsingAllowed"], origins: [] }).then(() => AddonManager.getAddonByID(id)).then(a => a.reload()).then(() => done(true), e => done(String(e)));""", addon_id)
    if allowed is not True:  # without it no extension page loads in the private window below
        sys.exit(f"allowing the add-on in private windows failed: {allowed}")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.get(f"{base}/set-cookie")  # the user is signed in at public.test
    driver.switch_to.new_window("tab")
    # a key where an earlier build kept it, set from an extension page that has no code of its own for keys
    driver.get(f"moz-extension://{host}/src/background/mic-grant.html")
    panel_js("await browser.storage.local.set({ secrets: { moved: { apiKey: 'sk-test-moved' } } }); done(true)")
    driver.get(f"moz-extension://{host}/src/panel/panel.html")
    panel_js("for (let i = 0; i < 100 && typeof fetchSource !== 'function'; i++) await new Promise(r => setTimeout(r, 100)); done(true)")
    seen.clear()
    refused = read(f"{base}/to-private", True)
    check("a redirect to this machine is refused", refused == {"error": f"it redirects to 127.0.0.1:{port}, which is on this machine or a private network"}, refused)
    check("the private address is never asked for", not any(p == "/secret" for _, p, _ in seen), seen)
    followed = read(f"{base}/to-public", True)
    check("a redirect on the internet is followed by hand", followed.get("url") == f"http://other.test:{port}/page" and "lock raises" in followed.get("text", ""), followed)
    check("automated reads send no cookies", all(c == "" for h, _, c in seen if h == "public.test"), seen)
    by_hand = read(f"{base}/page", False)
    check("a page added by hand is read", by_hand.get("url") == f"{base}/page", by_hand)
    check("a page added by hand sends the user's cookies", any(h == "public.test" and p == "/page" and c == "sid=signed-in" for h, p, c in seen), seen)
    image = panel_js("const img = new Image(); img.onload = () => done('loaded'); img.onerror = () => done('refused'); img.src = arguments[0];", f"http://127.0.0.1:{port}/pixel.gif")
    check("extension pages load no remote image (img-src)", image == "refused" and not any(p == "/pixel.gif" for _, p, _ in seen), image)
    access = panel_js("done(typeof browser.storage.local.setAccessLevel)")
    print(f"info storage.local.setAccessLevel in Firefox: {access}")

    # the keys: moved out of storage.local, and out of a content script's reach while the panel saves one more
    moved = panel_js("done({ key: (await kwSecretsRead()).moved?.apiKey, local: JSON.stringify(await browser.storage.local.get(null)) })")
    check("the panel moved the earlier build's key into its database", moved.get("key") == "sk-test-moved", moved)
    check("storage.local holds no key after the move", "sk-test" not in moved.get("local", "sk-test"), moved)
    from_page = panel_js("""const [tab] = await browser.tabs.query({ url: '*://public.test/*' });
      const probe = browser.scripting.executeScript({ target: { tabId: tab.id }, func: async () => {
        const heard = [], channel = new BroadcastChannel('knowledge-wizard-secrets');
        channel.onmessage = event => heard.push(String(event.data));
        const local = await browser.storage.local.get(null).then(v => JSON.stringify(v), e => 'refused: ' + e.message);
        const db = await new Promise(resolve => { const open = indexedDB.open('knowledge-wizard-secrets'); open.onsuccess = () => resolve(open.result); open.onerror = () => resolve(null); });
        const stores = db ? [...db.objectStoreNames] : [];
        await new Promise(resolve => setTimeout(resolve, 1500));
        channel.close();
        return JSON.stringify({ local, stores, heard, origin: location.origin });
      } });
      await new Promise(resolve => setTimeout(resolve, 500));
      await setSecrets({ ...(await kwSecretsRead()), probe: { apiKey: 'sk-test-secret' } });
      done(JSON.parse((await probe)[0].result));""")
    check("a content script reads no key: not from storage.local, its IndexedDB or the BroadcastChannel", "sk-test" not in json.dumps(from_page) and "local" in from_page, from_page)
    check("the database of that name a content script opens is the page's own, and empty", from_page.get("stores") == [] and from_page.get("origin") == base, from_page)
    print(f"info a content script's storage.local in Firefox: {from_page.get('local', '')[:80]}; messages it heard: {from_page.get('heard')}")
    check("the extension's own page still has both keys", panel_js("const saved = await kwSecretsRead(); done([saved.moved?.apiKey, saved.probe?.apiKey])") == ["sk-test-moved", "sk-test-secret"])

    # a private window: no IndexedDB for extension pages there, so nothing that needs a key is sent, and no key is written
    driver.set_context("chrome")
    before = set(driver.window_handles)
    driver.execute_script("OpenBrowserWindow({ private: true })")
    for _ in range(50):
        if set(driver.window_handles) - before:
            break
        time.sleep(0.1)
    driver.switch_to.window(next(iter(set(driver.window_handles) - before)))
    driver.set_context("content")
    # the window opened a moment ago and can still be on its first page, which drops the navigation: open the panel again until it has
    # loaded, which is when its browser object exists, and evaluate nothing before
    loaded, why = False, ""
    for _ in range(3):
        try:
            driver.get(f"moz-extension://{host}/src/panel/panel.html")
            for _ in range(50):
                loaded = driver.execute_script("return document.readyState === 'complete' && typeof browser === 'object'")
                if loaded:
                    break
                time.sleep(0.2)
        except WebDriverException as error:  # the window is between two pages, or the page is an error page
            loaded, why = False, str(error).splitlines()[0]
        if loaded:
            break
    check("in a private window the panel page loads: its browser object exists", loaded, f"not within 30 s ({why or 'no error'}), the window is on {driver.current_url}")
    if loaded:
        # Settings fills #hosts once loadCfg is done: the panel opened. A hosted connection's model list needs its key (connections.js)
        private = panel_js("""for (let i = 0; i < 100 && document.getElementById('hosts')?.value !== 'localhost'; i++) await new Promise(r => setTimeout(r, 100));
          done({ incognito: browser.extension.inIncognitoContext, opened: document.getElementById('hosts')?.value === 'localhost', read: await kwSecretsRead().then(() => 'read', e => e.message),
            hosted: await refreshModels({ id: 'openrouter-x', kind: 'openrouter', name: 'OpenRouter', base: 'https://openrouter.ai/api/v1' }).then(() => 'sent', e => e.message),
            save: await setSecrets({ typed: { apiKey: 'sk-test-private' } }).then(() => 'saved', e => e.message), local: JSON.stringify(await browser.storage.local.get(null)) })""")
        expected = "The API keys and sign-ins saved in Knowledge Wizard cannot be reached here (Firefox keeps no extension database in private windows: use a normal window), so nothing that needs one is sent."
        check("in a private window the panel opens and says why keys cannot be used", private.get("incognito") is True and private.get("opened") is True and private.get("read") == expected, private)
        check("in a private window a request that needs a key is refused, and saving one is too", private.get("hosted") == expected and private.get("save") == expected, private)
        check("in a private window no key is written to storage.local", "sk-test" not in private.get("local", "sk-test"), private)
finally:
    driver.quit()
    server.shutdown()

print(json.dumps({"failures": failures}))
sys.exit(1 if failures else 0)
