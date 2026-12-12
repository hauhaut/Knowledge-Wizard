// builds firefox-build/ from the same sources with the firefox manifest.
// load: about:debugging → This Firefox → Load Temporary Add-on → firefox-build/manifest.json
// ship: cd firefox-build && zip -r ../knowledge-wizard-firefox.zip *  (upload to addons.mozilla.org)
import { cpSync, readdirSync, rmSync, writeFileSync, readFileSync } from "node:fs";

// every top-level entry ships except tooling, tests, docs, dotfiles and build output (the zip is the ship step above)
const SKIP_DIRS = new Set(["tests", "docs", "guide", "assets", "node_modules", "firefox-build"]);
const SKIP_FILES = /^(package.*\.json|manifest.*\.json|build-firefox\.mjs|.*\.md|.*\.zip)$/i;

rmSync("firefox-build", { recursive: true, force: true });
for (const entry of readdirSync(".", { withFileTypes: true })) {
  const skip = entry.name.startsWith(".") || (entry.isDirectory() ? SKIP_DIRS.has(entry.name) : SKIP_FILES.test(entry.name));
  if (!skip) cpSync(entry.name, `firefox-build/${entry.name}`, { recursive: true });
}
writeFileSync("firefox-build/manifest.json", readFileSync("manifest.firefox.json"));
console.log("firefox-build/ ready");
