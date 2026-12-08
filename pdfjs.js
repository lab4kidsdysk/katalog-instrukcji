// Ładuje bibliotekę pdf.js (wyświetlanie PDF-ów) – tylko raz, przy pierwszym użyciu.
let lib;
const base = new URL('vendor/pdfjs/', import.meta.url).href;

export async function getPdfjs() {
  if (!lib) {
    lib = await import('./vendor/pdfjs/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.mjs';
  }
  return lib;
}

export async function openPdf(data) {
  const pdfjs = await getPdfjs();
  const task = pdfjs.getDocument({
    data,
    cMapUrl: base + 'cmaps/',
    cMapPacked: true,
    standardFontDataUrl: base + 'standard_fonts/',
    wasmUrl: base + 'wasm/',
    isEvalSupported: false,
  });
  const doc = await task.promise;
  doc.close = () => task.destroy(); // zwalnia pamięć po zamknięciu pliku
  return doc;
}

// Tworzy miniaturkę (obrazek JPG) z pierwszej strony PDF-a.
export async function makeThumbnail(blob, width = 420) {
  const doc = await openPdf(new Uint8Array(await blob.arrayBuffer()));
  try {
    const page = await doc.getPage(1);
    const vp1 = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / vp1.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, viewport }).promise;
    const thumb = await new Promise(r => canvas.toBlob(r, 'image/jpeg', 0.8));
    return { thumb, pages: doc.numPages };
  } finally {
    doc.close();
  }
}

// Liczy strony PDF-a (dla instrukcji pobranych przed dodaniem tej funkcji).
export async function countPages(blob) {
  const doc = await openPdf(new Uint8Array(await blob.arrayBuffer()));
  try { return doc.numPages; } finally { doc.close(); }
}
