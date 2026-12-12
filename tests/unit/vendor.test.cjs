const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createHash } = require("node:crypto");
const { existsSync, readFileSync } = require("node:fs");
const { resolve } = require("node:path");

// Pins from vendor/README.md: the SHA256 of the files as published in the npm tarballs (LF line endings).
const vendor = resolve(__dirname, "../../vendor");
const readme = readFileSync(resolve(vendor, "README.md"), "utf8");

for (const [file, license] of [["Readability.js", "readability-LICENSE"], ["turndown.js", "turndown-LICENSE"], ["turndown-plugin-gfm.js", "turndown-plugin-gfm-LICENSE"], ["minisearch.js", "minisearch-LICENSE"], ["diff.min.js", "diff-LICENSE"],
  ["marked.umd.js", "marked-LICENSE"], ["purify.min.js", "purify-LICENSE"], ["micromark.min.js", "micromark-LICENSE"], ["pdf.min.mjs", "pdf-LICENSE"], ["pdf.worker.min.mjs", "pdf-LICENSE"]]) test(`vendor/${file} is the pinned release with its license`, () => {
  const row = readme.split("\n").find(line => line.startsWith("| `" + file + "`"));
  assert.ok(row, "listed in vendor/README.md");
  const pinned = row.match(/`([0-9A-F]{64})`/)?.[1];
  const bytes = readFileSync(resolve(vendor, file), "utf8").replace(/\r\n/g, "\n");
  assert.equal(createHash("sha256").update(bytes).digest("hex").toUpperCase(), pinned);
  assert.ok(existsSync(resolve(vendor, license)), license + " ships next to the library");
});

// The one file here that no package publishes as it is: micromark and its GitHub extension, pinned in package-lock.json, made into one
// script that sets micromarkLib by the pinned esbuild. KW_VENDOR_WRITE=1 writes it again (then its SHA256 in vendor/README.md changes).
test("vendor/micromark.min.js is what the pinned esbuild makes of the pinned micromark and micromark-extension-gfm", () => {
  const made = require("esbuild").buildSync({ stdin: { contents: 'export { micromark } from "micromark";\nexport { gfm, gfmHtml } from "micromark-extension-gfm";\n', resolveDir: resolve(vendor, "..") },
    bundle: true, format: "iife", globalName: "micromarkLib", minify: true, legalComments: "none", target: "es2022", write: false }).outputFiles[0].text;
  if (process.env.KW_VENDOR_WRITE) require("node:fs").writeFileSync(resolve(vendor, "micromark.min.js"), made);
  assert.equal(readFileSync(resolve(vendor, "micromark.min.js"), "utf8").replace(/\r\n/g, "\n"), made);
});

test("vendor/lucide holds the pinned icons, one for each name a card can draw, and their license", () => {
  const sums = readFileSync(resolve(vendor, "lucide/SHA256SUMS"), "utf8");
  assert.equal(createHash("sha256").update(sums).digest("hex").toUpperCase(), readme.match(/\| `lucide\/SHA256SUMS` \| `([0-9A-F]{64})` \|/)?.[1], "the list is the one vendor/README.md pins");
  const listed = sums.trim().split("\n").map(line => line.split(/\s+\*?/));
  for (const [hash, file] of listed) assert.equal(createHash("sha256").update(readFileSync(resolve(vendor, "lucide", file))).digest("hex"), hash, file);
  // the names visuals.js draws, read from its source (vm-free: a list literal)
  const names = JSON.parse(readFileSync(require("../src.cjs")("visuals.js"), "utf8").match(/const VISUAL_ICONS = (\[[^\]]+\])/)[1]);
  assert.deepEqual(listed.map(([, file]) => file).filter(file => file.endsWith(".svg")).sort(), names.map(name => name + ".svg").sort());
  assert.ok(listed.some(([, file]) => file === "LICENSE"));
});

// Licence texts the README pins by hash; each must also be the licence it says (elkjs's EPL-2.0, PDF.js's Apache-2.0, the KaTeX fonts' OFL-1.1 under their copyright lines).
for (const [file, content] of [
  ["mermaid/elk-LICENSE.md", /^# Eclipse Public License - v 2\.0\n/],
  ["pdf-LICENSE", /^\s*Apache License\s+Version 2\.0, January 2004/],
  ["katex/fonts-LICENSE", /^Copyright \(c\) 2009-2010, Design Science, Inc\.[^]*Khan Academy[^]*SIL OPEN FONT LICENSE Version 1\.1 - 26 February 2007/],
  ["marked-LICENSE", /Copyright \(c\) 2018\+, MarkedJS[^]*Permission is hereby granted, free of charge/],
  ["purify-LICENSE", /Apache License/],
  ["mermaid/BUNDLED-LICENSES", /^Licences of the code Mermaid 12\.4\.0 bundles[^]*\n58 packages: [^]*\nchevrotain@13\.2\.0 \(Apache-2\.0\)\n[^]*SAP SE[^]*\nd3-sankey@0\.12\.3 \(BSD-3-Clause\)\n/],
  ["pdf-BUNDLED-LICENSES", /^Licences of the code bundled in pdf\.min\.mjs and pdf\.worker\.min\.mjs[^]*\ncore-js@3\.38\.1 \(MIT\)\n[^]*\nOpenJPEG 2\.5\.2 \(BSD-2-Clause\)\n[^]*Universite catholique de Louvain/],
]) test(`vendor/${file} is the license text vendor/README.md pins`, () => {
  const row = readme.split("\n").find(line => line.startsWith("| `" + file + "`"));
  assert.ok(row, "listed in vendor/README.md");
  const bytes = readFileSync(resolve(vendor, file));
  assert.equal(createHash("sha256").update(bytes).digest("hex").toUpperCase(), row.match(/`([0-9A-F]{64})`/)?.[1]);
  assert.match(bytes.toString("utf8"), content);
});
