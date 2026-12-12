// A PDF with an outline (bookmarks), built by hand for the browser tests: pdf-outline.test.cjs and source-tools.test.cjs.
// It holds `pages` content streams with an outline. Each item: [title, destination, children], the destination a page number (an
// explicit [page /Fit]), a name of the document's /Dests (a named destination), or a raw PDF value. Object numbers: 1 catalog, 2 pages,
// 3 font, 4 + 2k page k and 5 + 2k its stream, then the outline root, its items, and the named destinations.
function outlinedPdf(streams, items, names = {}, root) {
  const n = streams.length, pageId = p => 4 + 2 * (p - 1), objects = [];
  objects[1] = `<< /Type /Catalog /Pages 2 0 R /Outlines ${4 + 2 * n} 0 R /Dests ${4 + 2 * n + 1} 0 R >>`;
  objects[2] = `<< /Type /Pages /Count ${n} /Kids [${streams.map((_, k) => `${4 + 2 * k} 0 R`).join(" ")}] >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>";
  streams.forEach((stream, k) => {
    objects[4 + 2 * k] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + 2 * k} 0 R >>`;
    objects[5 + 2 * k] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  const rootId = 4 + 2 * n;
  objects[rootId + 1] = `<< ${Object.entries(names).map(([name, p]) => `/${name} [${pageId(p)} 0 R /Fit]`).join(" ")} >>`;
  let next = rootId + 2;
  const write = (list, parent) => {
    const ids = list.map(() => next++);
    list.forEach(([title, dest, kids = []], i) => {
      const kidIds = write(kids, ids[i]), target = typeof dest === "number" ? `[${pageId(dest)} 0 R /Fit]` : /^[[(/]/.test(dest) ? dest : `/${dest}`;
      objects[ids[i]] = `<< /Title (${title}) /Parent ${parent} 0 R${i ? ` /Prev ${ids[i - 1]} 0 R` : ""}${i < list.length - 1 ? ` /Next ${ids[i + 1]} 0 R` : ""}${kidIds.length ? ` /First ${kidIds[0]} 0 R /Last ${kidIds.at(-1)} 0 R /Count ${kidIds.length}` : ""} /Dest ${target} >>`;
    });
    return ids;
  };
  const top = write(items, rootId);
  objects[rootId] = root || `<< /Type /Outlines /First ${top[0]} 0 R /Last ${top.at(-1)} 0 R /Count ${top.length} >>`;
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (let id = 1; id < objects.length; id++) { offsets[id] = pdf.length; pdf += `${id} 0 obj\n${objects[id]}\nendobj\n`; }
  const start = pdf.length;
  pdf += `xref\n0 ${objects.length}\n0000000000 65535 f \n` + offsets.slice(1).map(o => String(o).padStart(10, "0") + " 00000 n \n").join("");
  return Buffer.from(pdf + `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`);
}
module.exports = { outlinedPdf };
