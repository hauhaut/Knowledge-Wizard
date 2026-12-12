import { getDocument, GlobalWorkerOptions, TextLayer } from "../../vendor/pdf.min.mjs";

GlobalWorkerOptions.workerSrc = new URL("../../vendor/pdf.worker.min.mjs", import.meta.url).href;
const $ = id => document.getElementById(id), params = new URL(location.href).searchParams;
let pdf, loadingTask, renderTask, textTask, revision = 0, resizeTimer;

async function renderPage() {
  if (!pdf) return;
  const number = Number($("pdfPage").value);
  if (!Number.isInteger(number) || number < 1 || number > pdf.numPages) {
    $("pdfStatus").textContent = `Choose a PDF page from 1 to ${pdf.numPages}.`;
    return;
  }
  const current = ++revision;
  renderTask?.cancel(); textTask?.cancel();
  $("pdfStatus").textContent = `Loading page ${number}…`;
  $("pdfSheet").hidden = true;
  try {
    const page = await pdf.getPage(number);
    if (current !== revision) return;
    const fit = Math.min(1200, $("pdfViewport").clientWidth - 40) / page.getViewport({ scale: 1 }).width;
    const viewport = page.getViewport({ scale: Number($("pdfZoom").value) || fit });
    const canvas = document.createElement("canvas"), pixelScale = Math.min(devicePixelRatio || 1, 2);
    canvas.width = Math.ceil(viewport.width * pixelScale); canvas.height = Math.ceil(viewport.height * pixelScale);
    canvas.style.width = viewport.width + "px"; canvas.style.height = viewport.height + "px";
    canvas.setAttribute("role", "img"); canvas.setAttribute("aria-label", `PDF page ${number}`);
    renderTask = page.render({ canvasContext: canvas.getContext("2d"), viewport, transform: [pixelScale, 0, 0, pixelScale, 0, 0] });
    await renderTask.promise;
    if (current !== revision) return;
    const text = document.createElement("div"); text.id = "pdfText";
    text.style.setProperty("--scale-factor", viewport.scale);
    textTask = new TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport });
    await textTask.render();
    if (current !== revision) return;
    $("pdfSheet").replaceChildren(canvas, text);
    $("pdfSheet").style.width = viewport.width + "px";
    $("pdfSheet").setAttribute("aria-label", `PDF page ${number} of ${pdf.numPages}`);
    $("pdfSheet").dataset.page = number; $("pdfSheet").hidden = false;
    $("pdfViewport").scrollTo(0, 0);
    $("pdfPrev").disabled = number === 1; $("pdfNext").disabled = number === pdf.numPages;
    $("pdfStatus").textContent = `PDF page ${number} of ${pdf.numPages} · Page numbers include the cover.`;
    const url = new URL(location.href); url.searchParams.set("page", number); history.replaceState(null, "", url);
  } catch (error) {
    if (current === revision) $("pdfStatus").textContent = "Could not display this page: " + error.message;
  }
}

$("pdfNavigation").onsubmit = event => { event.preventDefault(); renderPage(); };
$("pdfPage").onchange = renderPage;
$("pdfPrev").onclick = () => { $("pdfPage").value = Number($("pdfPage").value) - 1; renderPage(); };
$("pdfNext").onclick = () => { $("pdfPage").value = Number($("pdfPage").value) + 1; renderPage(); };
$("pdfZoom").onchange = renderPage;
window.addEventListener("resize", () => { if ($("pdfZoom").value === "fit") { clearTimeout(resizeTimer); resizeTimer = setTimeout(renderPage, 150); } });
window.addEventListener("pagehide", () => { renderTask?.cancel(); textTask?.cancel(); loadingTask?.destroy(); });

try {
  const source = new URL(params.get("url"));
  if (!["https:", "http:", "file:"].includes(source.protocol)) throw new Error("Use an HTTP, HTTPS or local-file PDF URL.");
  source.hash = "";
  $("pdfOriginal").href = source.href; $("pdfOriginal").hidden = false;
  $("pdfTitle").textContent = params.get("title") || "PDF document";
  document.title = $("pdfTitle").textContent + " · Knowledge Wizard";
  loadingTask = getDocument({ url: source.href, isEvalSupported: false });
  pdf = await loadingTask.promise;
  $("pdfCount").textContent = "of " + pdf.numPages; $("pdfPage").max = pdf.numPages;
  $("pdfPage").value = params.get("page") || "1";
  $("pdfPage").disabled = $("pdfZoom").disabled = false;
  await renderPage();
} catch (error) { $("pdfStatus").textContent = "Could not open PDF: " + error.message; }
