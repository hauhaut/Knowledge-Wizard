"""Run after build-firefox.mjs: uv run --no-project --with selenium==4.48.0 python tests/extension/firefox-subscriptions-smoke.py

Firefox repeat of the loopback capture of tests/extension/subscriptions.test.cjs: the sign-in tab's redirect to http://localhost:1455/auth/callback,
where nothing listens, reaches background.js through tabs.onUpdated, which records it and closes the tab, and the panel
then exchanges the code. A proxy script sends every host but this machine to a closed local port, so the sign-in page and
the token endpoint fail locally: nothing leaves the machine, and the token exchange failing proves the panel got the code."""
import sys
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

from selenium import webdriver
from selenium.webdriver.common.by import By
from selenium.webdriver.firefox.service import Service
from selenium.webdriver.support.ui import WebDriverWait

sys.stdout.reconfigure(encoding="utf-8")
options = webdriver.FirefoxOptions()
options.add_argument("-headless")
options.set_preference("network.proxy.type", 2)  # proxy auto-config
options.set_preference("network.proxy.autoconfig_url", 'data:text/plain,function FindProxyForURL(url, host) { return host == "localhost" || host == "127.0.0.1" ? "DIRECT" : "PROXY 127.0.0.1:9"; }')
driver = webdriver.Firefox(options=options, service=Service(service_args=["--allow-system-access"]))
wait = WebDriverWait(driver, 20)
try:
    addon_id = driver.install_addon(str(Path(__file__).resolve().parents[2] / "firefox-build"), temporary=True)
    driver.set_context("chrome")
    host = driver.execute_script("return WebExtensionPolicy.getByID(arguments[0]).mozExtensionHostname", addon_id)
    driver.set_context("content")
    driver.get(f"moz-extension://{host}/src/panel/panel.html")
    panel = driver.current_window_handle
    wait.until(lambda d: d.find_element(By.ID, "hosts").get_attribute("value") == "localhost")
    driver.find_element(By.ID, "gear").click()
    driver.find_element(By.CSS_SELECTOR, "#subscriptions summary").click()
    route = driver.find_element(By.XPATH, "//div[@class='subscription'][contains(., 'ChatGPT')]")
    route.find_element(By.CSS_SELECTOR, "input[type=checkbox]").click()
    wait.until(lambda d: d.find_elements(By.XPATH, "//button[.='Sign in with ChatGPT']"))
    driver.find_element(By.XPATH, "//button[.='Sign in with ChatGPT']").click()
    tab = wait.until(lambda d: next((h for h in d.window_handles if h != panel), None))
    driver.switch_to.window(tab)
    # the authorize address, or the error page that carries it in u= when the proxy refuses it
    address = wait.until(lambda d: d.current_url if "oauth" in unquote(d.current_url) else None)
    authorize = urlparse(unquote(parse_qs(urlparse(address).query)["u"][0]) if address.startswith("about:neterror") else address)
    query = {k: v[0] for k, v in parse_qs(authorize.query).items()}
    assert authorize.netloc == "auth.openai.com" and query["redirect_uri"] == "http://localhost:1455/auth/callback", address
    # what the provider would do after the user signs in: send the tab to the redirect with a code and the state
    driver.execute_script("location.href = arguments[0]", f"http://localhost:1455/auth/callback?code=CODE-FX&state={query['state']}")
    driver.switch_to.window(panel)
    wait.until(lambda d: d.window_handles == [panel])  # background.js closed the sign-in tab
    note = lambda d: d.find_element(By.CSS_SELECTOR, ".subscription [role=status]").text
    wait.until(lambda d: "cannot reach auth.openai.com" in note(d))
    assert driver.find_elements(By.XPATH, "//input[contains(@aria-label, 'sign-in tab')]"), "the sign-in still waits, so it can be retried"
    print(f"Firefox {driver.capabilities['browserVersion']}: the sign-in tab's loopback redirect was read by tabs.onUpdated, the tab closed, and the panel went on to the token exchange.")
finally:
    driver.quit()
