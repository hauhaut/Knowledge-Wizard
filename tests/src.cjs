// Where a source file is, by its name: src("office.js") is <repository>/src/files/office.js. A name is in one folder of src/ only, so
// a test names the file and not its folder. Anything else is a path from the repository folder ("vendor/Readability.js").
// Not a test file: the tests that read or inject source files require it.
const { readdirSync } = require("node:fs");
const { join, resolve } = require("node:path");

const ROOT = resolve(__dirname, "..");
const files = readdirSync(join(ROOT, "src"), { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
const paths = new Map(files.map(entry => [entry.name, join(entry.parentPath, entry.name)]));
if (paths.size !== files.length) throw new Error("two files in src/ share a name: " + files.map(entry => entry.name).filter((name, i, all) => all.indexOf(name) !== i).join(", "));

module.exports = name => paths.get(name) ?? resolve(ROOT, name);
