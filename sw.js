// Service worker: zapisuje pliki aplikacji w pamięci urządzenia, żeby otwierała się bez internetu.
// Po każdej zmianie w plikach aplikacji podnieś numer wersji poniżej.
const VERSION = 'v1.11.0';
const CACHE = 'katalog-app-' + VERSION;

const CORE = [
  './', 'index.html', 'styles.css', 'app.js', 'db.js', 'sync.js', 'viewer.js', 'pdfjs.js',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/logo.png', 'icons/favicon-48.png',
  'fonts/quicksand-latin-wght-normal.woff2', 'fonts/quicksand-latin-ext-wght-normal.woff2',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs',
  'vendor/pdfjs/wasm/openjpeg.wasm', 'vendor/pdfjs/wasm/openjpeg_nowasm_fallback.js',
  'vendor/pdfjs/wasm/jbig2.wasm', 'vendor/pdfjs/wasm/jbig2_nowasm_fallback.js',
  'vendor/pdfjs/wasm/qcms_bg.wasm',
  ...['FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb',
    'FoxitFixedItalic.pfb', 'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb',
    'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb', 'LiberationSans-Bold.ttf', 'LiberationSans-BoldItalic.ttf',
    'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf'].map(f => 'vendor/pdfjs/standard_fonts/' + f),
];

self.addEventListener('install', e => {
  // cache: 'reload' = zawsze pobieraj świeże pliki z serwera, nie z pamięci podręcznej przeglądarki.
  e.waitUntil(caches.open(CACHE)
    .then(c => c.addAll(CORE.map(u => new Request(u, { cache: 'reload' }))))
    .then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k.startsWith('katalog-app-') && k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  // Zapytania do skryptu Google i dane demo zawsze idą do sieci.
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.includes('/demo/')) return;
  e.respondWith(
    caches.match(e.request, { ignoreSearch: true }).then(hit => hit || fetch(e.request).then(res => {
      if (res.ok && url.pathname.includes('/vendor/')) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(e.request, copy));
      }
      return res;
    }).catch(() => e.request.mode === 'navigate' ? caches.match('index.html') : Response.error()))
  );
});
