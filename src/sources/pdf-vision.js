"use strict";

const PDF_IMAGE_HINT = "This PDF has no readable text. Choose PDF pages in Sources to include page images.";

// a source's text, each page, slide or chapter under the citation the model is asked to write for it: [S1 p3], [S1 s3], [S1 ch3]
function sourceBody(source, budget) {
  if (!source.pages?.length) return source.text.slice(0, budget);
  return source.pages.filter(p => p.start < budget && p.text).map(p => `[${source.ref || "S1"} ${source.pageUnit || "p"}${p.number}]\n${p.text.slice(0, budget - p.start)}`).join("\n\n");
}

function previewImage(source) {
  if (source?.snapshotView === "previous") return source.previous?.image;
  if (source?.pageView) return source.pageImages?.find(p => p.number === source.pageView)?.image;
  return source?.image || source?.pageImages?.[0]?.image;
}

async function renderPdfImage(pdf, number, scale, signal) {
  signal.throwIfAborted();
  const page = await pdf.getPage(number), viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas"); canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  const task = page.render({ canvasContext: canvas.getContext("2d"), viewport }), cancel = () => task.cancel();
  signal.addEventListener("abort", cancel, { once: true });
  try { await task.promise; signal.throwIfAborted(); return { url: canvas.toDataURL("image/png"), width: canvas.width, height: canvas.height }; }
  finally { signal.removeEventListener("abort", cancel); page.cleanup(); }
}

async function openPdfPages(source) {
  if (aborter) return;
  const owner = workspace, controller = aborter = new AbortController(), signal = controller.signal, dialog = $("pdfDialog");
  let pdf;
  hideError(); setBusy(true); setPhase("Reading PDF pages…");
  try {
    if (source.included === false) throw new Error("Tick this source first.");
    if (source.imported && !source.pdfBlob && !source.file) throw new Error("This source came from a workspace file without its PDF.");
    await prepareSource(source, signal); signal.throwIfAborted();
    // the storage cleanup removes a PDF's file and keeps its text: the file is downloaded again from its address, with the user's
    // cookies only where Summarize sends them for a tab at that address, and none for a PDF it read without them
    if (!source.pdfBlob) source.pdfBlob = (await pdfExtract(getPdfUrl(source.url), source.title, signal, source.signedOut ? "omit" : "include", source.url)).pdfBlob;
    const pdfjs = await import(chrome.runtime.getURL("vendor/pdf.min.mjs"));
    pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL("vendor/pdf.worker.min.mjs");
    pdf = await pdfjs.getDocument({ data: await source.pdfBlob.arrayBuffer(), isEvalSupported: false }).promise;
    signal.throwIfAborted();
    let first = 1, selected = new Set((source.pageImages || []).map(p => p.number));
    const parse = () => {
      const numbers = new Set();
      for (const part of $("pdfPageRange").value.split(",").map(s => s.trim()).filter(Boolean)) {
        if (!/^\d+(?:\s*-\s*\d+)?$/.test(part)) throw new Error("Use page numbers or ranges, such as 1, 3-5.");
        const [a, b = a] = part.split("-").map(Number);
        if (a < 1 || b < a || b > pdf.numPages) throw new Error("Choose pages between 1 and " + pdf.numPages + ".");
        for (let n = a; n <= b; n++) numbers.add(n);
      }
      return numbers;
    };
    const thumbnails = async () => {
      $("pdfPrev").disabled = $("pdfNext").disabled = true; $("pdfThumbnails").textContent = "";
      $("pdfPageStatus").textContent = `${source.title || source.name} · pages ${first}–${Math.min(first + 11, pdf.numPages)} of ${pdf.numPages}`;
      for (let number = first; number <= Math.min(first + 11, pdf.numPages); number++) {
        const image = await renderPdfImage(pdf, number, .25, signal); signal.throwIfAborted();
        const label = document.createElement("label"), check = document.createElement("input"), img = document.createElement("img");
        check.type = "checkbox"; check.value = number; check.checked = selected.has(number); check.setAttribute("aria-label", "Include page " + number);
        img.src = image.url; img.alt = "Page " + number;
        check.onchange = () => { if (check.checked) selected.add(number); else selected.delete(number); $("pdfPageRange").value = [...selected].sort((a, b) => a - b).join(", "); };
        label.append(img, check, " Page " + number); $("pdfThumbnails").appendChild(label);
      }
      $("pdfPrev").disabled = first === 1; $("pdfNext").disabled = first + 12 > pdf.numPages;
    };
    $("pdfPrev").onclick = () => { first -= 12; thumbnails().catch(e => { if (!signal.aborted) $("pdfError").textContent = e.message; }); };
    $("pdfNext").onclick = () => { first += 12; thumbnails().catch(e => { if (!signal.aborted) $("pdfError").textContent = e.message; }); };
    $("pdfPageRange").value = [...selected].join(", "); $("pdfError").textContent = ""; $("btnUsePdfPages").disabled = false;
    $("pdfPageRange").oninput = () => {
      try { selected = parse(); $("pdfError").textContent = ""; for (const check of $("pdfThumbnails").querySelectorAll("input")) check.checked = selected.has(Number(check.value)); }
      catch (e) { $("pdfError").textContent = e.message; }
    };
    $("btnCancelPdf").onclick = () => dialog.close();
    const closed = new Promise(resolve => { dialog.onclose = () => { controller.abort(); resolve(); }; });
    $("btnUsePdfPages").onclick = async () => {
      $("btnUsePdfPages").disabled = true;
      try {
        selected = parse(); const images = [];
        for (const number of [...selected].sort((a, b) => a - b)) {
          $("pdfError").textContent = `Rendering page ${number}…`;
          images.push({ number, image: await renderPdfImage(pdf, number, Number($("pdfQuality").value), signal) });
        }
        signal.throwIfAborted(); if (workspace !== owner) return;
        source.pageImages = images; source.pageView = images[0]?.number || 0; source.error = "";
        if (["queued", "error", "stopped"].includes(source.status)) source.status = "loaded";
        renderSources(); renderAttachments(); dialog.close(); await saveConversation();
      } catch (e) { if (!signal.aborted) $("pdfError").textContent = e.message; }
      finally { $("btnUsePdfPages").disabled = false; }
    };
    dialog.showModal(); await thumbnails(); await closed;
  } catch (e) { if (!signal.aborted && workspace === owner) showError("Could not read PDF pages: " + e.message); }
  finally {
    if (dialog.open) dialog.close(); await pdf?.destroy();
    if (aborter === controller) { aborter = null; setBusy(false); }
  }
}
