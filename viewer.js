// Przeglądarka PDF: jedna strona na ekranie, przyciski/przesunięcie palcem, powiększanie.
import { openPdf } from './pdfjs.js';
import * as db from './db.js';

const $ = id => document.getElementById(id);
const el = {
  root: $('viewer'), stage: $('vStage'), canvas: $('vCanvas'),
  prev: $('vPrev'), next: $('vNext'), close: $('vClose'), first: $('vFirst'),
  progress: $('vProgress'), bar: document.querySelector('#vProgress .v-progress-bar'),
};
const ZOOMS = [1, 1.5, 2, 3];

let doc = null, fileId = null, pageNum = 1, zoomIdx = 0, renderTask = null, onCloseCb = null;

export function isOpen() { return !el.root.hidden; }
export function state() { return { fileId, page: pageNum }; }

export async function openViewer(file, blob, onClose) {
  onCloseCb = onClose;
  fileId = file.id;
  el.root.setAttribute('aria-label', file.name);
  el.root.hidden = false;
  document.body.style.overflow = 'hidden';
  zoomIdx = 0;
  keepAwake();
  const pages = (await db.get('kv', 'pages')) || {};
  doc = await openPdf(new Uint8Array(await blob.arrayBuffer()));
  pageNum = Math.min(pages[fileId] || 1, doc.numPages);
  await renderPage();
}

export function closeViewer() {
  if (!isOpen()) return;
  el.root.hidden = true;
  document.body.style.overflow = '';
  if (renderTask) renderTask.cancel();
  if (doc) doc.close();
  doc = null;
  previewCache.clear();
  pageCache.clear();
  releaseWakeLock();
  const ctx = el.canvas.getContext('2d');
  el.canvas.width = el.canvas.height = 0;
  ctx && ctx.reset && ctx.reset();
  if (onCloseCb) onCloseCb();
}

// Błędy po zamknięciu pliku (np. szybkie wyjście w trakcie rysowania) ignorujemy.
function render() { return renderPage().catch(e => { if (doc) console.error(e); }); }
async function renderPage() {
  if (!doc) return;
  const n = pageNum;
  const frac = doc.numPages > 1 ? (n - 1) / (doc.numPages - 1) : 1;
  // Na pierwszej stronie pokaż mały kawałek, żeby było widać, że to pasek postępu.
  const shown = Math.max(frac, 0.04);
  el.bar.style.width = `${(shown * 100).toFixed(2)}%`;
  el.bar.style.backgroundSize = `${(100 / shown).toFixed(2)}% 100%`; // kolory rozłożone na całą długość paska
  el.progress.setAttribute('aria-valuetext', `Strona ${n} z ${doc.numPages}`);
  el.prev.disabled = n <= 1;
  el.first.disabled = n <= 1;
  el.next.disabled = n >= doc.numPages;
  el.stage.style.touchAction = zoomIdx ? 'pan-x pan-y' : 'none';
  savePage(n);

  const page = await doc.getPage(n);
  if (n !== pageNum || !doc) return;
  const vp1 = page.getViewport({ scale: 1 });
  const W = el.stage.clientWidth, H = el.stage.clientHeight;
  const fit = Math.min(W / vp1.width, H / vp1.height) * ZOOMS[zoomIdx];
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  let scale = fit * dpr;
  const maxPixels = 16e6;
  if (vp1.width * vp1.height * scale * scale > maxPixels) scale = Math.sqrt(maxPixels / (vp1.width * vp1.height));
  const key = n + '|' + scale.toFixed(4);
  let off;
  if (pageCache.has(key)) {
    off = await pageCache.get(key); // gotowa (przygotowana wcześniej w tle) – pokazuje się od razu
    if (!off) pageCache.delete(key);
  }
  if (!off) {
    if (renderTask) renderTask.cancel();
    const viewport = page.getViewport({ scale });
    off = document.createElement('canvas');
    off.width = Math.floor(viewport.width);
    off.height = Math.floor(viewport.height);
    renderTask = page.render({ canvas: off, viewport });
    try { await renderTask.promise; } catch (e) { if (e?.name === 'RenderingCancelledException') return; throw e; }
    renderTask = null;
    if (!zoomIdx) remember(key, Promise.resolve(off));
  }
  if (n !== pageNum || !doc) return;
  el.canvas.width = off.width;
  el.canvas.height = off.height;
  el.canvas.getContext('2d').drawImage(off, 0, 0);
  el.canvas.classList.remove('flip'); void el.canvas.offsetWidth; el.canvas.classList.add('flip');
  el.canvas.style.width = Math.floor(vp1.width * fit) + 'px';
  el.canvas.style.height = Math.floor(vp1.height * fit) + 'px';
  // W tle przygotuj następną stronę, żeby „dalej” działało natychmiast.
  if (n < doc.numPages && !zoomIdx) setTimeout(() => { if (pageNum === n && !zoomIdx) prerender(n + 1, scale); }, 120);
}

// Pamięć kilku ostatnich wyrenderowanych stron (klucz: strona + skala).
const pageCache = new Map();
function remember(key, promise) {
  pageCache.delete(key);
  pageCache.set(key, promise);
  while (pageCache.size > 3) pageCache.delete(pageCache.keys().next().value);
}
async function prerender(n, scale) {
  const key = n + '|' + scale.toFixed(4);
  if (!doc || pageCache.has(key)) return;
  const d = doc;
  const p = (async () => {
    try {
      const page = await d.getPage(n);
      const viewport = page.getViewport({ scale });
      const off = document.createElement('canvas');
      off.width = Math.floor(viewport.width);
      off.height = Math.floor(viewport.height);
      await page.render({ canvas: off, viewport }).promise;
      return off;
    } catch { return null; }
  })();
  remember(key, p);
}

let saveTimer;
function savePage(n) {
  clearTimeout(saveTimer);
  const id = fileId;
  saveTimer = setTimeout(async () => {
    const pages = (await db.get('kv', 'pages')) || {};
    pages[id] = n;
    await db.put('kv', 'pages', pages);
  }, 400);
}

function go(delta) {
  if (!doc) return;
  const n = Math.max(1, Math.min(doc.numPages, pageNum + delta));
  if (n === pageNum) return;
  pageNum = n;
  el.stage.scrollTo(0, 0);
  render();
}
function zoom(delta) {
  const z = Math.max(0, Math.min(ZOOMS.length - 1, zoomIdx + delta));
  if (z === zoomIdx) return;
  zoomIdx = z;
  render();
}

el.prev.onclick = () => go(-1);
el.next.onclick = () => go(1);
el.close.onclick = () => history.back();
el.first.onclick = () => go(-Infinity);
// Pasek postępu: stuknięcie = skok do strony; przytrzymanie i przesuwanie = przewijanie
// z podglądem strony nad palcem / kursorem.
const scrub = { el: $('vScrub'), canvas: $('vScrubCanvas'), label: $('vScrubLabel') };
const previewCache = new Map(); // numer strony -> ImageBitmap/canvas (kilkadziesiąt ostatnich)
let scrubbing = false, scrubPage = 1, previewTask = null, previewWanted = 0;

function pageFromX(x) {
  const r = el.progress.getBoundingClientRect();
  const f = Math.min(1, Math.max(0, (x - r.left) / r.width));
  return Math.round(f * (doc.numPages - 1)) + 1;
}
function showScrub(x, n) {
  const r = el.progress.getBoundingClientRect();
  const half = scrub.el.offsetWidth / 2 || 80;
  const left = Math.min(window.innerWidth - half - 8, Math.max(half + 8, x));
  scrub.el.style.left = left + 'px';
  scrub.el.style.bottom = (window.innerHeight - r.top + 6) + 'px';
  scrub.label.textContent = `Strona ${n} z ${doc.numPages}`;
  const frac = doc.numPages > 1 ? (n - 1) / (doc.numPages - 1) : 1;
  const shown = Math.max(frac, 0.04);
  el.bar.style.width = `${(shown * 100).toFixed(2)}%`;
  el.bar.style.backgroundSize = `${(100 / shown).toFixed(2)}% 100%`;
  drawPreview(n);
}
async function drawPreview(n) {
  previewWanted = n;
  const cached = previewCache.get(n);
  const ctx = scrub.canvas.getContext('2d');
  if (cached) {
    scrub.canvas.width = cached.width; scrub.canvas.height = cached.height;
    ctx.drawImage(cached, 0, 0);
    return;
  }
  if (previewTask) return; // jeden render naraz; po skończeniu dorysujemy najnowszą stronę
  try {
    const page = await doc.getPage(n);
    const vp1 = page.getViewport({ scale: 1 });
    const w = 200 * Math.min(window.devicePixelRatio || 1, 2);
    const viewport = page.getViewport({ scale: w / vp1.width });
    const off = document.createElement('canvas');
    off.width = Math.round(viewport.width); off.height = Math.round(viewport.height);
    previewTask = page.render({ canvas: off, viewport });
    await previewTask.promise;
    previewCache.set(n, off);
    if (previewCache.size > 60) previewCache.delete(previewCache.keys().next().value);
  } catch (e) { /* przerwane – nic nie szkodzi */ }
  previewTask = null;
  if (scrubbing) drawPreview(previewWanted);
}

el.progress.addEventListener('pointerdown', e => {
  if (!doc) return;
  e.preventDefault();
  el.progress.setPointerCapture(e.pointerId);
  scrubbing = true;
  scrubPage = pageFromX(e.clientX);
  scrub.el.hidden = false;
  showScrub(e.clientX, scrubPage);
});
el.progress.addEventListener('pointermove', e => {
  if (!scrubbing) return;
  const n = pageFromX(e.clientX);
  if (n !== scrubPage) { scrubPage = n; }
  showScrub(e.clientX, n);
});
const endScrub = () => {
  if (!scrubbing) return;
  scrubbing = false;
  scrub.el.hidden = true;
  go(scrubPage - pageNum);
  if (scrubPage === pageNum) render();
};
el.progress.addEventListener('pointerup', endScrub);
el.progress.addEventListener('pointercancel', endScrub);

document.addEventListener('keydown', e => {
  if (!isOpen()) return;
  if (['ArrowRight', 'PageDown', ' '].includes(e.key)) { e.preventDefault(); go(1); }
  if (['ArrowLeft', 'PageUp'].includes(e.key)) { e.preventDefault(); go(-1); }
  if (e.key === 'Home') { e.preventDefault(); go(-Infinity); }
  if (e.key === '+' || e.key === '=') zoom(1);
  if (e.key === '-') zoom(-1);
  if (e.key === 'Escape') history.back();
});

// Przesuwanie palcem w lewo/prawo = następna/poprzednia strona (gdy nie ma powiększenia).
let sx = null, sy = null;
el.stage.addEventListener('pointerdown', e => { sx = e.clientX; sy = e.clientY; });
el.stage.addEventListener('pointerup', e => {
  if (sx === null || zoomIdx !== 0) return;
  const dx = e.clientX - sx, dy = e.clientY - sy;
  sx = null;
  if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
});
// Dwukrotne stuknięcie = powiększ / wróć do całej strony.
el.stage.addEventListener('dblclick', () => { zoomIdx = zoomIdx ? 0 : 2; render(); });

let resizeTimer;
window.addEventListener('resize', () => {
  if (!isOpen()) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(render, 150);
});

// Ekran nie gaśnie, gdy instrukcja jest otwarta (ważne przy budowaniu na zajęciach).
let wakeLock = null;
async function keepAwake() {
  try { if ('wakeLock' in navigator && !wakeLock) { wakeLock = await navigator.wakeLock.request('screen'); wakeLock.addEventListener('release', () => { wakeLock = null; }); } }
  catch { /* np. oszczędzanie baterii – trudno */ }
}
function releaseWakeLock() { if (wakeLock) { wakeLock.release().catch(() => {}); wakeLock = null; } }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && isOpen()) keepAwake(); });
