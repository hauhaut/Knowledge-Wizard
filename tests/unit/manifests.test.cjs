const { test } = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { resolve } = require("node:path");

const manifest = name => JSON.parse(readFileSync(resolve(__dirname, "../..", name), "utf8").replace(/^\uFEFF/, ""));

// Where the extension runs. Chrome 120 is the oldest with every API the panel calls (URL.canParse, which Add URL and the digest form use,
// came in 120), so an older Chrome refuses to install it instead of installing a panel that breaks. Firefox for Android has no sidebar,
// menus or commands, and MDN's browser_specific_settings says a manifest without a gecko_android key is offered on desktop Firefox only.
// Firefox 140 brought the Custom Highlight API the citation check marks figures with.
test("the manifests offer the extension where it runs: Chrome 120 or later, and Firefox 140 or later on the desktop", () => {
  assert.equal(manifest("manifest.json").minimum_chrome_version, "120");
  const gecko = manifest("manifest.firefox.json").browser_specific_settings;
  assert.deepEqual(Object.keys(gecko), ["gecko"]);
  assert.equal(gecko.gecko.strict_min_version, "140.0");
});
