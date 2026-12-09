// Główna logika aplikacji: ekrany, nawigacja, ustawienia, automatyczna synchronizacja.
import * as db from './db.js';
import { sync, events, getConfig, setConfig, isRunning, sameTime, getExcludedSets, setExcludedSets } from './sync.js';
import { openViewer, closeViewer, isOpen as viewerOpen } from './viewer.js';

const APP_VERSION = '1.23.0';

const $ = id => document.getElementById(id);
const view = $('view');
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ICON_DOC = '<svg viewBox="0 0 24 24"><path d="M6 2h8l6 6v14H6zm7 1.5V9h5.5zM8 13h10v1.5H8zm0 3h10v1.5H8z"/></svg>';
const ICON_PIECE = '<svg viewBox="0 0 24 24"><path d="M2 11h20v9H2zM4 7h4v3H4zm6 0h4v3h-4zm6 0h4v3h-4z"/></svg>';
const ICON_PAGES = '<svg viewBox="0 0 24 24"><path d="M6 2h9l5 5v15H6zm8 1.5V8h4.5zM3 6h2v17h13v-2H3z" transform="translate(1 -1)"/></svg>';
const ICON_PLUS = '<svg viewBox="0 0 24 24"><path d="M12 2a10 10 0 1 1 0 20 10 10 0 0 1 0-20zm-1 5v4H7v2h4v4h2v-4h4v-2h-4V7z"/></svg>';
const ICON_BRICK = '<svg viewBox="0 0 24 24"><path d="M3 10h18v10H3zM5 6h4v3H5zm5 0h4v3h-4zm5 0h4v3h-4z"/></svg>';

let homeQ = ''; // wyszukiwanie na stronie głównej – zostaje po powrocie z instrukcji
let catalog = null, downloaded = {}, covers = {}, pageCounts = {};
const thumbUrls = new Map();

// ---------- Pomocnicze ----------
function toast(text, ms = 3500) {
  const t = $('toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, ms);
}
function fmtDate(ts) {
  if (!ts) return 'nigdy';
  const d = new Date(ts), now = new Date();
  const time = d.toLocaleTimeString('pl-PL', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === now.toDateString()) return 'dziś, ' + time;
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return 'wczoraj, ' + time;
  return d.toLocaleDateString('pl-PL') + ', ' + time;
}
function fmtSize(b) {
  if (!b) return '0 kB';
  if (b > 1e9) return (b / 1e9).toFixed(1) + ' GB';
  if (b > 1e6) return (b / 1e6).toFixed(0) + ' MB';
  return Math.max(1, Math.round(b / 1e3)) + ' kB';
}
function plural(n, one, few, many) {
  if (n === 1) return one;
  const d = n % 10, t = n % 100;
  return (d >= 2 && d <= 4 && (t < 12 || t > 14)) ? few : many;
}
// Miniaturki: wszystkie brakujące wczytujemy jednym zapytaniem do pamięci (szybciej na długich listach).
async function fillThumbs() {
  const els = [...view.querySelectorAll('[data-thumb]')];
  const missing = [...new Set(els.map(e => e.dataset.thumb).filter(id => !thumbUrls.has(id)))];
  if (missing.length) {
    const blobs = await db.getMany('thumbs', missing);
    missing.forEach((id, i) => thumbUrls.set(id, blobs[i] ? URL.createObjectURL(blobs[i]) : null));
  }
  for (const elThumb of els) {
    const url = thumbUrls.get(elThumb.dataset.thumb);
    if (url && elThumb.isConnected) { elThumb.style.backgroundImage = `url("${url}")`; elThumb.querySelector('svg')?.remove(); }
  }
}
async function loadState(light = false) {
  // light: bez ponownego czytania całej listy (po każdym pobranym pliku zmienia się tylko reszta).
  const keys = light ? ['downloaded', 'covers', 'pageCounts'] : ['catalog', 'downloaded', 'covers', 'pageCounts'];
  const v = await db.getMany('kv', keys);
  const m = Object.fromEntries(keys.map((k, i) => [k, v[i]]));
  if (!light) catalog = m.catalog || null;
  downloaded = m.downloaded || {};
  covers = m.covers || {};
  pageCounts = m.pageCounts || {};
}

// Policz strony instrukcji pobranych wcześniej – w tle, po jednej, z zapisem po każdej.
// Przerywa się, gdy otworzysz PDF, i wznawia później (przy powrocie do listy / do aplikacji).
let backfilling = false;
async function backfillPageCounts() {
  if (backfilling) return;
  backfilling = true;
  try {
    const { countPages } = await import('./pdfjs.js');
    let lastDraw = Date.now(), dirty = false;
    for (const id of Object.keys(downloaded)) {
      if (viewerOpen()) break;
      if (pageCounts[id]) continue;
      try {
        const blob = await db.get('files', id);
        if (!blob) continue;
        const n = await countPages(blob);
        pageCounts[id] = n;
        const stored = (await db.get('kv', 'pageCounts')) || {};
        stored[id] = n;
        await db.put('kv', 'pageCounts', stored);
        dirty = true;
      } catch (e) {
        console.warn('Liczenie stron', id, e);
        pageCounts[id] = pageCounts[id] || 0; // nie próbuj w kółko pliku, którego nie da się odczytać
      }
      if (dirty && Date.now() - lastDraw > 1500) { redrawList(); lastDraw = Date.now(); dirty = false; }
    }
    if (dirty) redrawList();
  } finally {
    backfilling = false;
  }
}
// Odświeżenie ekranu w tle (np. w trakcie synchronizacji) – ale nie wtedy, gdy ktoś coś wpisuje
// w Ustawieniach albo ogląda instrukcję.
function softRefresh() {
  if (viewerOpen()) return;
  if (location.hash.startsWith('#/settings') && document.activeElement?.matches('input')) return;
  route();
}
function redrawList() {
  if (!viewerOpen() && location.hash.startsWith('#/set/')) route();
}

// Kolejność i kolory zestawów (rozpoznawane po nazwie folderu na Dysku).
// color: 0 żółty, 1 czerwony, 2 zielony, 3 niebieski, 4 szary.
// Reguły sprawdzane od góry – bardziej szczegółowe (np. „EV3 2h”) muszą być przed ogólnymi („EV3”).
const SET_RULES = [
  { test: n => n.includes('ev3') && n.includes('2h'), order: 5, color: 1 }, // EV3 2h
  { test: n => n.includes('ev3'),                     order: 4, color: 1 }, // EV3
  { test: n => n.includes('wedo2'),                   order: 1, color: 3 }, // WeDo 2.0
  { test: n => n.includes('wedo'),                    order: 0, color: 0 }, // WeDo (1.0)
  { test: n => n.includes('essential'),               order: 2, color: 2 }, // SPIKE Essential
  { test: n => n.includes('prime'),                   order: 3, color: 3 }, // SPIKE Prime
  { test: n => n.includes('mindstorms'),              order: 6, color: 4 }, // Mindstorms
];
const norm = name => name.toLowerCase().replace(/[^a-z0-9]/g, '');
function setStyle(set, index) {
  const rule = SET_RULES.find(r => r.test(norm(set.name)));
  return rule ? { order: rule.order, color: rule.color } : { order: 100, color: index % 4 };
}
function orderedSets() {
  return [...(catalog?.sets || [])].sort((a, b) =>
    setStyle(a, 0).order - setStyle(b, 0).order || a.name.localeCompare(b.name, 'pl', { numeric: true }));
}

// Zestawy włączone na tym urządzeniu (Ustawienia → Zestawy na tym urządzeniu).
function visibleSets() { const ex = getExcludedSets(); return orderedSets().filter(s => !ex.has(s.id)); }

const findSet = id => catalog?.sets.find(s => s.id === id);
const findFile = id => {
  for (const s of catalog?.sets || []) { const f = s.files.find(f => f.id === id); if (f) return { set: s, file: f }; }
  return null;
};

// Wyszukiwanie bez względu na wielkość liter i polskie znaki („zaba” znajdzie „Żaba”).
const fold = t => t.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ł/g, 'l');
const matches = (name, q) => !q || q.split(/\s+/).every(w => fold(name).includes(w));

// Karta instrukcji (lista w zestawie, wyniki wyszukiwania).
// opts.set – pokaż nazwę zestawu i kolor zestawu na karcie (wyniki wyszukiwania).
function fileCard(f, i, opts = {}) {
  const ok = sameTime(downloaded[f.id], f.modified);
  const color = opts.set ? ` c${setStyle(opts.set, orderedSets().indexOf(opts.set)).color}` : '';
  const pc = pageCounts[f.id];
  return `<button class="tile${color} ${ok ? '' : 'missing'}" data-file="${esc(f.id)}" style="--i:${Math.min(i, 12)}">
    <div class="thumb"><div class="inner" ${downloaded[f.id] ? `data-thumb="${esc(f.id)}"` : ''}>${ICON_DOC}</div></div>
    <div class="tile-body"><div class="tile-title">${esc(f.name)}</div>
    ${opts.set ? `<div class="tile-sub set-name">${esc(opts.set.name)}${f.group ? ' · ' + esc(f.group) : ''}</div>` : (f.group ? `<div class="tile-sub group-name">${esc(f.group)}</div>` : '')}
    <div class="stats"><div class="pieces ${f.pieces == null ? 'none' : ''}">${ICON_PIECE}${f.pieces == null ? '? elementów' : `${f.pieces} ${plural(f.pieces, 'element', 'elementy', 'elementów')}`}</div>
    ${pc ? `<div class="pieces pages">${ICON_PAGES}${pc} ${plural(pc, 'strona', 'strony', 'stron')}</div>` : ''}
    ${extraLabel(f) ? `<div class="pieces extra" title="${esc(extraLabel(f))}">${ICON_PLUS}<span>${esc(extraLabel(f))}</span></div>` : ''}</div>
    ${ok ? '' : '<div class="tile-sub">Jeszcze nie pobrana</div>'}</div>
  </button>`;
}
function bindFileCards(root) {
  root.querySelectorAll('[data-file]').forEach(b => b.onclick = () => openFile(b.dataset.file));
}
// Instrukcja otwiera się na pełnym ekranie (bez paska systemowego u góry).
// Pełny ekran trzeba włączyć od razu w chwili stuknięcia – przeglądarka pozwala na to tylko wtedy.
let fullscreenByUs = false;
function openFile(id) {
  const el = document.documentElement;
  if (downloaded[id] && el.requestFullscreen && !document.fullscreenElement) {
    fullscreenByUs = true;
    el.requestFullscreen({ navigationUI: 'hide' }).catch(() => { fullscreenByUs = false; });
  }
  location.hash = '#/view/' + encodeURIComponent(id);
}
function leaveFullscreen() {
  if (fullscreenByUs && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  fullscreenByUs = false;
}
// Wyjście z pełnego ekranu przyciskiem „wstecz” na Androidzie (albo Esc) = powrót do listy.
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement && fullscreenByUs) {
    fullscreenByUs = false;
    if (viewerOpen()) history.back();
  }
});

// ---------- Ekrany ----------
function setHeader(title, back) {
  $('title').textContent = title;
  $('backBtn').hidden = !back;
}

async function renderHome() {
  setHeader('Katalog instrukcji', false);
  const cfg = getConfig();
  if (!cfg) {
    view.innerHTML = `
      <div class="panel">
        <img class="welcome-logo" src="icons/logo.png" alt="Lab4Kids">
        <h2>Witaj w katalogu instrukcji! 👋</h2>
        <p>Ta aplikacja pokazuje instrukcje PDF z Waszego Dysku Google i trzyma je w pamięci urządzenia, więc działają także bez internetu.</p>
        <p>Najpierw trzeba ją połączyć z Dyskiem. Najprościej: otwórz na tym urządzeniu <b>link konfiguracyjny</b>, który dostałeś. Możesz też wpisać dane ręcznie w Ustawieniach.</p>
        <button class="btn" id="goSettings">Otwórz ustawienia</button>
        <button class="btn secondary" id="goDemo">Wypróbuj na przykładowych instrukcjach</button>
      </div>`;
    $('goSettings').onclick = () => { location.hash = '#/settings'; };
    $('goDemo').onclick = async () => { setConfig({ demo: true }); await runSync(true); };
    return;
  }
  if (!catalog || !catalog.sets.length) {
    view.innerHTML = `<div class="empty"><h2>Brak instrukcji</h2>
      <p>${catalog ? 'Folder na Dysku jest pusty.' : 'Połącz się z Wi-Fi i naciśnij „Synchronizuj”, żeby pobrać instrukcje.'}</p></div>`;
    return;
  }
  if (!visibleSets().length) {
    view.innerHTML = `<div class="empty"><h2>Wszystkie zestawy są wyłączone</h2>
      <p>Włącz zestawy, których używasz na tym urządzeniu, w Ustawieniach.</p><button class="btn" id="goSettings">Otwórz ustawienia</button></div>`;
    $('goSettings').onclick = () => { location.hash = '#/settings'; };
    return;
  }
  const lastSync = await db.get('kv', 'lastSync');
  const total = visibleSets().reduce((n, s) => n + s.files.length, 0);
  const prevQ = homeQ;
  const hadFocus = document.activeElement?.id === 'hq';
  view.innerHTML = `
    <div class="page-head"><h2>Wybierz zestaw</h2>
    <p class="meta">${cfg.demo ? '<b>Tryb przykładowy</b> · ' : ''}${total} ${plural(total, 'instrukcja', 'instrukcje', 'instrukcji')} · Ostatnia pełna synchronizacja: ${fmtDate(lastSync)}</p></div>
    <div class="toolbar"><div class="search"><svg viewBox="0 0 24 24"><path d="M10 3a7 7 0 0 1 5.6 11.2l5.6 5.6-1.4 1.4-5.6-5.6A7 7 0 1 1 10 3zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z"/></svg>
      <input id="hq" type="search" placeholder="Szukaj we wszystkich zestawach…" value="${esc(prevQ)}"></div></div>
    <div id="homeResults"></div>
    <div id="homeMain">
    <div class="grid">${visibleSets().map((s, i) => {
      const have = s.files.filter(f => sameTime(downloaded[f.id], f.modified)).length;
      const first = s.files.find(f => downloaded[f.id]);
      const thumbKey = covers[s.id] ? 'cover:' + s.id : first?.id;
      return `<button class="tile set c${setStyle(s, orderedSets().indexOf(s)).color}" data-set="${esc(s.id)}" style="--i:${Math.min(i, 12)}">
        <div class="thumb"><div class="inner ${covers[s.id] ? 'cover' : ''}" ${thumbKey ? `data-thumb="${esc(thumbKey)}"` : ''}>${ICON_BRICK}</div></div>
        <div class="tile-body"><div class="title-row"><div class="tile-title">${esc(s.name)}</div>
        <svg class="chev" viewBox="0 0 24 24"><path d="M8.6 4.6 16 12l-7.4 7.4 1.4 1.4 8.8-8.8L10 3.2z"/></svg></div>
        <div class="stats"><div class="pieces count">${ICON_DOC}${s.files.length} ${plural(s.files.length, 'instrukcja', 'instrukcje', 'instrukcji')}</div>
        ${have < s.files.length ? `<div class="pieces none">pobrano ${have} z ${s.files.length}</div>` : ''}</div></div>
      </button>`;
    }).join('')}</div></div>`;
  view.querySelectorAll('[data-set]').forEach(b => b.onclick = () => { location.hash = '#/set/' + encodeURIComponent(b.dataset.set); });
  const search = () => {
    const q = fold($('hq').value.trim());
    $('homeMain').hidden = !!q;
    if (!q) { $('homeResults').innerHTML = ''; return; }
    const hits = [];
    for (const s of visibleSets()) for (const f of s.files) if (matches(f.name, q) || matches(s.name + ' ' + f.name, q)) hits.push({ s, f });
    $('homeResults').innerHTML = hits.length
      ? `<p class="meta">Znaleziono: ${hits.length}</p><div class="grid small accent-mixed">${hits.slice(0, 120).map((h, i) => fileCard(h.f, i, { set: h.s })).join('')}</div>`
      : '<div class="empty">Nic nie znaleziono.</div>';
    bindFileCards($('homeResults'));
    fillThumbs();
    setTimeout(updateFastScroll, 30);
  };
  $('hq').oninput = () => { homeQ = $('hq').value; view.classList.remove('anim'); search(); };
  if (prevQ) search();
  if (hadFocus) $('hq').focus();
  fillThumbs();
}

async function renderSet(setId) {
  const set = findSet(setId);
  if (!set) { location.replace('#/'); return; }
  setHeader(set.name, true);
  const accent = 'accent-c' + setStyle(set, orderedSets().indexOf(set)).color;
  const prev = { q: view.querySelector('#q')?.value || '', focus: document.activeElement?.id === 'q' };
  const sort = localStorage.getItem('sort') || 'name';
  view.innerHTML = `
    <div class="toolbar ${accent}">
      <div class="search"><svg viewBox="0 0 24 24"><path d="M10 3a7 7 0 0 1 5.6 11.2l5.6 5.6-1.4 1.4-5.6-5.6A7 7 0 1 1 10 3zm0 2a5 5 0 1 0 0 10 5 5 0 0 0 0-10z"/></svg>
      <input id="q" type="search" placeholder="Szukaj instrukcji…" value="${esc(prev.q)}"></div>
      <select id="sort" aria-label="Sortowanie">
        <option value="name">Nazwa A–Z</option>
        <option value="piecesAsc">Najmniej elementów (najkrótsze)</option>
        <option value="piecesDesc">Najwięcej elementów (najdłuższe)</option>
        <option value="pagesAsc">Najmniej stron</option>
        <option value="pagesDesc">Najwięcej stron</option>
        <option value="newest">Najnowsze</option>
      </select>
      ${groupChips(set)}
    </div>
    <div class="grid small accent-c${setStyle(set, orderedSets().indexOf(set)).color}" id="list"></div>`;
  $('sort').value = sort;
  const draw = () => {
    const q = fold($('q').value.trim());
    const s = $('sort').value;
    const hidden = hiddenGroups(set.id);
    let files = set.files.filter(f => !hidden.has(f.group || '') && matches(f.name, q));
    const p = f => (f.pieces ?? null);
    const pg = f => (pageCounts[f.id] ?? null);
    const cmpName = (a, b) => a.name.localeCompare(b.name, 'pl', { numeric: true });
    files.sort({
      name: cmpName,
      piecesAsc: (a, b) => (p(a) === null) - (p(b) === null) || p(a) - p(b) || cmpName(a, b),
      piecesDesc: (a, b) => (p(a) === null) - (p(b) === null) || p(b) - p(a) || cmpName(a, b),
      pagesAsc: (a, b) => (pg(a) === null) - (pg(b) === null) || pg(a) - pg(b) || cmpName(a, b),
      pagesDesc: (a, b) => (pg(a) === null) - (pg(b) === null) || pg(b) - pg(a) || cmpName(a, b),
      newest: (a, b) => b.modified - a.modified,
    }[s]);
    $('list').innerHTML = files.length ? files.map((f, i) => fileCard(f, i)).join('') : '<div class="empty">Nic nie znaleziono.</div>';
    bindFileCards($('list'));
    setTimeout(updateFastScroll, 30);
    fillThumbs();
  };
  view.querySelectorAll('[data-group]').forEach(b => b.onclick = () => {
    const h = hiddenGroups(set.id), g = b.dataset.group;
    if (h.has(g)) h.delete(g); else h.add(g);
    localStorage.setItem('hiddenGroups:' + set.id, JSON.stringify([...h]));
    b.classList.toggle('on', !h.has(g));
    b.setAttribute('aria-pressed', String(!h.has(g)));
    view.classList.remove('anim'); draw();
  });
  $('q').oninput = () => { view.classList.remove('anim'); draw(); };
  $('sort').onchange = () => { localStorage.setItem('sort', $('sort').value); view.classList.add('anim'); draw(); };
  draw();
  if (prev.focus) $('q').focus();
}

async function renderSettings() {
  setHeader('Ustawienia', true);
  const cfg = getConfig() || {};
  const lastSync = await db.get('kv', 'lastSync');
  const listInfo = await db.get('kv', 'listInfo');
  let usage = '';
  if (navigator.storage?.estimate) {
    const e = await navigator.storage.estimate();
    usage = `Zajęte miejsce: ${fmtSize(e.usage || 0)} (dostępne ok. ${fmtSize(e.quota || 0)})`;
  }
  // „Pamięć trwała” = system nie usunie instrukcji sam z siebie, gdy zabraknie miejsca.
  const persisted = navigator.storage?.persisted ? await navigator.storage.persisted().catch(() => null) : null;
  if (persisted !== null) usage += persisted ? ' · pamięć chroniona przed automatycznym czyszczeniem ✔' : ' · pamięć <b>nie</b> jest chroniona – zainstaluj aplikację na ekranie głównym';
  const link = cfg.url ? location.origin + location.pathname + '#setup=' + btoa(JSON.stringify({ url: cfg.url, key: cfg.key })) : '';
  view.innerHTML = `
    <div class="panel">
      <h2>Połączenie z Dyskiem Google</h2>
      ${cfg.demo ? '<p><b>Teraz działa tryb przykładowy.</b> Wpisz dane poniżej, żeby podłączyć prawdziwe instrukcje.</p>' : ''}
      <label for="url">Adres skryptu Google (kończy się na /exec)</label>
      <input type="text" id="url" value="${esc(cfg.url || '')}" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off">
      <label for="key">Tajny klucz</label>
      <input type="password" id="key" value="${esc(cfg.key || '')}" autocomplete="off">
      <button class="btn" id="save">Zapisz i synchronizuj</button>
    </div>
    ${link ? `<div class="panel">
      <h2>Link konfiguracyjny dla innych urządzeń</h2>
      <p>Otwórz ten link w Chrome na każdym tablecie i laptopie, a aplikacja sama się skonfiguruje. <b>Nie udostępniaj go poza firmą</b> – kto ma link, ma dostęp do instrukcji.</p>
      <input type="text" id="link" value="${esc(link)}" readonly>
      <button class="btn ghost" id="copy">Kopiuj link</button>
    </div>` : ''}
    ${setsPanel()}
    ${sizesPanel()}
    <div class="panel">
      <h2>Pamięć urządzenia</h2>
      <p>Ostatnia pełna synchronizacja: ${fmtDate(lastSync)}</p>
      <p>${usage}</p>
      <p>Pobrane instrukcje: ${Object.keys(downloaded).length}</p>
      <p>Okładki zestawów: ${coverInfo()}</p>
      <p>Ostatnie sprawdzenie listy: ${listInfoText(listInfo)}</p>
      <button class="btn ghost" id="wipe">Usuń pobrane instrukcje z urządzenia</button>
      <p class="meta" style="margin-top:14px">Wersja aplikacji: ${APP_VERSION}</p>
    </div>`;
  view.querySelectorAll('[data-sync-set]').forEach(b => b.onclick = () => {
    const ex = getExcludedSets(), id = b.dataset.syncSet;
    if (ex.has(id)) ex.delete(id); else ex.add(id);
    setExcludedSets(ex);
    b.classList.toggle('on', !ex.has(id));
    b.setAttribute('aria-checked', String(!ex.has(id)));
    $('setsNote').hidden = false;
  });
  $('syncNow') && ($('syncNow').onclick = () => runSync(true));
  $('save').onclick = async () => {
    const url = $('url').value.trim(), key = $('key').value.trim();
    if (!/^https:\/\/script\.google\.com\/.+\/exec/.test(url)) { toast('Adres powinien zaczynać się od https://script.google.com/ i kończyć na /exec'); return; }
    if (!key) { toast('Wpisz tajny klucz.'); return; }
    const wasDemo = getConfig()?.demo;
    setConfig({ url, key });
    if (wasDemo) await wipe(false);
    location.hash = '#/';
    runSync(true);
  };
  $('copy') && ($('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(link); toast('Skopiowano link'); }
    catch { $('link').select(); toast('Zaznaczono link – skopiuj go ręcznie'); }
  });
  $('wipe').onclick = async () => {
    if (isRunning()) { toast('Poczekaj, aż skończy się synchronizacja.'); return; }
    if (!confirm('Usunąć wszystkie pobrane instrukcje z tego urządzenia? Pobiorą się ponownie przy następnej synchronizacji.')) return;
    await wipe(true);
  };
}

// Grupy = podfoldery w folderze zestawu (np. „Oryginalne”, „Kupione”, „Nasze”).
// Przełączniki pokazują/ukrywają grupy; wybór zapamiętany osobno dla każdego zestawu.
function hiddenGroups(setId) {
  try { return new Set(JSON.parse(localStorage.getItem('hiddenGroups:' + setId)) || []); } catch { return new Set(); }
}
function groupChips(set) {
  const counts = new Map();
  for (const f of set.files) counts.set(f.group || '', (counts.get(f.group || '') || 0) + 1);
  const named = [...counts.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b, 'pl', { numeric: true }));
  if (!named.length) return '';
  const order = counts.has('') ? [...named, ''] : named;
  const hidden = hiddenGroups(set.id);
  return `<div class="chips" role="group" aria-label="Grupy instrukcji">${order.map(g => {
    const on = !hidden.has(g);
    return `<button class="chip ${on ? 'on' : ''}" data-group="${esc(g)}" aria-pressed="${on}">
      <span class="chip-check"><svg viewBox="0 0 24 24"><path d="M9 16.2 4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4z"/></svg></span>${esc(g || 'Pozostałe')}<span class="chip-n">${counts.get(g)}</span></button>`;
  }).join('')}</div>`;
}

// Plakietka „dodatkowe części” (kolumna w arkuszu albo „WYMAGA CZĘŚCI” w nazwie pliku).
function extraLabel(f) {
  const v = (f.extraInfo ?? f.extra ?? '').toString().trim();
  if (!v) return '';
  if (/^(tak|t|x|1|yes|y|✓|✔)$/i.test(v)) return 'Wymaga części spoza zestawu';
  return 'Wymaga części spoza zestawu: ' + v;
}

// Diagnostyka okładek: stary skrypt w ogóle nie wysyła pola „cover”.
function setsPanel() {
  const sets = orderedSets();
  if (!sets.length) return '';
  const ex = getExcludedSets();
  return `<div class="panel">
      <h2>Zestawy na tym urządzeniu</h2>
      <p>Pobierane i widoczne są tylko włączone zestawy. Pliki wyłączonych zestawów zostaną usunięte z tego urządzenia przy najbliższej synchronizacji (zwolni się miejsce). Ustawienie dotyczy tylko tego urządzenia.</p>
      <div class="set-switches">${sets.map((s, i) => {
        const on = !ex.has(s.id), n = s.files.reduce((b, f) => b + (f.size || 0), 0);
        return `<button class="set-switch c${setStyle(s, i).color} ${on ? 'on' : ''}" data-sync-set="${esc(s.id)}" role="switch" aria-checked="${on}">
          <span class="dot"></span><span class="ss-name">${esc(s.name)}<span class="ss-meta">${s.files.length} ${plural(s.files.length, 'instrukcja', 'instrukcje', 'instrukcji')} · ${fmtSize(n)}</span></span>
          <span class="switch"><span class="knob"></span></span></button>`;
      }).join('')}</div>
      <p id="setsNote" class="meta" hidden style="margin-top:12px">Zmiany zadziałają po synchronizacji. <button class="btn secondary" id="syncNow" style="margin:0 0 0 8px;padding:8px 16px">Synchronizuj teraz</button></p>
    </div>`;
}

// Rozmiary instrukcji: na Dysku (wszystkie) i pobrane na to urządzenie – łącznie i na zestaw.
function sizesPanel() {
  if (!catalog?.sets?.length) return '';
  let allB = 0, allN = 0, gotB = 0, gotN = 0;
  const rows = orderedSets().map(s => {
    let b = 0, gb = 0, gn = 0;
    for (const f of s.files) {
      b += f.size || 0;
      if (sameTime(downloaded[f.id], f.modified)) { gb += f.size || 0; gn++; }
    }
    allB += b; allN += s.files.length; gotB += gb; gotN += gn;
    const off = getExcludedSets().has(s.id);
    return `<tr class="${off ? 'off' : ''}"><td>${esc(s.name)}${off ? ' <span class="meta">(wyłączony)</span>' : ''}</td><td>${s.files.length}</td><td>${fmtSize(b)}</td><td>${gn === s.files.length ? '✓ ' : ''}${fmtSize(gb)}</td></tr>`;
  }).join('');
  return `<div class="panel">
      <h2>Rozmiar instrukcji</h2>
      <p>Wszystkie instrukcje na Dysku: <b>${fmtSize(allB)}</b> (${allN} ${plural(allN, 'plik', 'pliki', 'plików')})</p>
      <p>Pobrane na to urządzenie: <b>${fmtSize(gotB)}</b> (${gotN} z ${allN})</p>
      <div class="sizes-wrap"><table class="sizes">
        <thead><tr><th>Zestaw</th><th>Pliki</th><th>Rozmiar</th><th>Pobrane</th></tr></thead>
        <tbody>${rows}</tbody>
      </table></div>
    </div>`;
}

function listInfoText(i) {
  if (!i) return 'brak danych';
  const sec = ms => (ms / 1000).toLocaleString('pl-PL', { maximumFractionDigits: 1 }) + ' s';
  const how = { cache: 'zapamiętana lista (najszybciej)', fast: 'szybka metoda', slow: 'wolna metoda – uruchom „autoryzuj” w skrypcie', old: 'stara wersja skryptu – wklej nowy Code.gs' }[i.method] || i.method;
  return `${sec(i.ms)}${i.scriptMs != null ? ` (w tym skrypt ${sec(i.scriptMs)})` : ''} · ${how}${i.fastError ? ` · błąd: ${esc(i.fastError)}` : ''}`;
}

function coverInfo() {
  const sets = catalog?.sets || [];
  if (!sets.length) return 'brak danych (zsynchronizuj)';
  if (!sets.some(s => 'cover' in s)) return '<b>skrypt Google jest w starej wersji</b> – wdróż nową wersję skryptu i zsynchronizuj';
  const onDrive = sets.filter(s => s.cover).length;
  const here = sets.filter(s => covers[s.id]).length;
  return `na Dysku ${onDrive} z ${sets.length}, pobrane na to urządzenie: ${here}`;
}

async function wipe(showToast) {
  await db.clearAll();
  for (const u of thumbUrls.values()) u && URL.revokeObjectURL(u);
  thumbUrls.clear();
  await loadState();
  if (showToast) { toast('Usunięto pobrane instrukcje'); route(); }
}

// ---------- Nawigacja ----------
async function route() {
  await routeInner();
  setTimeout(updateFastScroll, 60);
}
async function routeInner() {
  const h = location.hash;
  if (h.startsWith('#setup=')) {
    try {
      const cfg = JSON.parse(atob(decodeURIComponent(h.slice(7))));
      if (!cfg.url || !cfg.key) throw 0;
      const wasDemo = getConfig()?.demo;
      setConfig({ url: cfg.url, key: cfg.key });
      if (wasDemo) await wipe(false);
      history.replaceState(null, '', location.pathname + '#/');
      toast('Aplikacja połączona z Dyskiem ✔');
      route();
      runSync(true);
    } catch { toast('Ten link konfiguracyjny jest niepoprawny.'); location.replace('#/'); }
    return;
  }
  const [, page, arg] = h.match(/^#\/(\w+)?\/?(.*)$/) || [];
  const id = arg ? decodeURIComponent(arg) : '';

  if (page !== 'view' && viewerOpen()) {
    closeViewer();
    leaveFullscreen();
    setTimeout(backfillPageCounts, 500);
    if (page === 'set' && view.dataset.set === id) return; // wracamy z PDF-a do tej samej listy
  }

  if (page !== 'view') view.dataset.set = page === 'set' ? id : '';
  // Animacja tylko przy przejściu na inny ekran (nie przy odświeżaniu listy w trakcie synchronizacji).
  if (page !== 'view') { view.classList.toggle('anim', animateNext); animateNext = false; }
  if (page === 'set') return renderSet(id);
  if (page === 'settings') return renderSettings();
  if (page === 'view') {
    const found = findFile(id);
    if (!found) { location.replace('#/'); return; }
    if (view.dataset.set !== found.set.id) { await renderSet(found.set.id); view.dataset.set = found.set.id; }
    const blob = await db.get('files', id);
    if (!blob) {
      leaveFullscreen();
      toast('Ta instrukcja nie jest jeszcze pobrana. Połącz się z Wi-Fi i zsynchronizuj.');
      history.back();
      return;
    }
    try { await openViewer(found.file, blob); }
    catch (e) { console.error(e); leaveFullscreen(); toast('Nie udało się otworzyć pliku PDF.'); history.back(); }
    return;
  }
  return renderHome();
}
let navigatedInApp = false, animateNext = true;
window.addEventListener('hashchange', () => { navigatedInApp = true; animateNext = true; route(); });
$('backBtn').onclick = () => {
  if (navigatedInApp) history.back(); else location.replace('#/');
};
$('settingsBtn').onclick = () => { location.hash = '#/settings'; };

// ---------- Suwak szybkiego przewijania (długie listy, np. na telefonie) ----------
// Płynność: maksymalnie jedno przewinięcie na klatkę ekranu, uchwyt idzie za palcem,
// a nazwa instrukcji liczona jednym, tanim zapytaniem.
const fsEl = $('fastScroll'), fsThumb = fsEl.querySelector('.fs-thumb'), fsLabel = fsEl.querySelector('.fs-label');
let fsDragging = false, fsRaf = 0, fsY = 0, fsGrab = 0, fsPending = false;
function fsMetrics() {
  const r = fsEl.getBoundingClientRect();
  return { top: r.top, track: r.height - fsThumb.offsetHeight, scrollable: document.documentElement.scrollHeight - window.innerHeight };
}
function setThumb(px) { fsThumb.style.transform = `translateY(${px}px)`; }
function updateFastScroll() {
  const m = fsMetrics();
  // Tylko na liście instrukcji w zestawie (na stronie głównej i w ustawieniach wystarczy zwykłe przewijanie).
  const show = !viewerOpen() && location.hash.startsWith('#/set/') && m.scrollable > window.innerHeight * 0.8;
  fsEl.hidden = !show;
  if (show && !fsDragging) setThumb(m.track * Math.min(1, window.scrollY / m.scrollable));
}
function fsFrame() {
  fsPending = false;
  const m = fsMetrics();
  const px = Math.min(m.track, Math.max(0, fsY - m.top - fsGrab));
  setThumb(px);
  window.scrollTo(0, (px / m.track) * m.scrollable);
  let hit = null;
  for (const dy of [30, 90, 160]) {
    for (const fx of [0.25, 0.5]) {
      hit = document.elementFromPoint(window.innerWidth * fx, m.top + dy)?.closest('.tile');
      if (hit) break;
    }
    if (hit) break;
  }
  const name = hit?.querySelector('.tile-title')?.textContent;
  if (name && fsLabel.textContent !== name) fsLabel.textContent = name;
}
function fsQueue(y) { fsY = y; if (!fsPending) { fsPending = true; requestAnimationFrame(fsFrame); } }
fsEl.addEventListener('pointerdown', e => {
  e.preventDefault();
  fsEl.setPointerCapture(e.pointerId);
  const t = fsThumb.getBoundingClientRect();
  // Złapany za uchwyt – trzymaj go w tym samym miejscu pod palcem; kliknięcie w tor – wyśrodkuj.
  fsGrab = (e.clientY >= t.top && e.clientY <= t.bottom) ? e.clientY - t.top : t.height / 2;
  fsDragging = true; fsEl.classList.add('active');
  fsQueue(e.clientY);
});
fsEl.addEventListener('pointermove', e => { if (fsDragging) fsQueue(e.clientY); });
const fsEnd = () => { fsDragging = false; fsEl.classList.remove('active'); };
fsEl.addEventListener('pointerup', fsEnd);
fsEl.addEventListener('pointercancel', fsEnd);
window.addEventListener('scroll', () => {
  if (fsDragging) return;
  cancelAnimationFrame(fsRaf); fsRaf = requestAnimationFrame(updateFastScroll);
}, { passive: true });
window.addEventListener('resize', () => setTimeout(updateFastScroll, 100));

// ---------- Synchronizacja ----------
const status = $('status');
function showStatus(text, value, isError) {
  status.hidden = false;
  status.classList.toggle('error', !!isError);
  status.querySelector('.status-text').textContent = text;
  const bar = status.querySelector('.progress');
  bar.hidden = value === undefined;
  status.querySelector('.progress-bar').style.width = value == null ? '15%' : Math.round(value * 100) + '%';
}
events.addEventListener('progress', e => showStatus(e.detail.text, e.detail.value));
events.addEventListener('catalog', async () => { await loadState(); softRefresh(); });
let redrawTimer;
events.addEventListener('file', async e => {
  const old = thumbUrls.get(e.detail.id);
  if (old) URL.revokeObjectURL(old);
  thumbUrls.delete(e.detail.id);
  await loadState(true);
  clearTimeout(redrawTimer);
  redrawTimer = setTimeout(softRefresh, 300);
});

async function runSync(manual) {
  if (isRunning()) return;
  $('syncBtn').classList.add('spinning'); document.querySelector('.topbar').classList.add('syncing');
  try {
    const r = await sync(!!manual);
    status.hidden = true;
    await loadState();
    softRefresh();
    if (r.failed.length || r.skipped) {
      const names = r.failed, n = names.length + (r.skipped || 0);
      const list = names.slice(0, 3).join(', ') + (n > 3 ? ` i ${n - 3} ${plural(n - 3, 'inny', 'inne', 'innych')}` : '');
      showStatus(`Nie udało się pobrać ${n} ${plural(n, 'pliku', 'plików', 'plików')} (${list}). ${r.error ? 'Powód: ' + r.error + ' ' : ''}Pozostałe są gotowe. Naciśnij „Synchronizuj”, żeby spróbować ponownie.`, undefined, true);
    } else if (r.added || r.removed) {
      toast(`Zsynchronizowano: ${r.added} ${plural(r.added, 'nowa/zmieniona', 'nowe/zmienione', 'nowych/zmienionych')}, ${r.removed} ${plural(r.removed, 'usunięta', 'usunięte', 'usuniętych')}`);
    } else if (manual) {
      toast('Wszystko aktualne ✔');
    }
  } catch (e) {
    console.error(e);
    if (manual) showStatus(e.message, undefined, true);
    else status.hidden = true;
  } finally {
    $('syncBtn').classList.remove('spinning'); document.querySelector('.topbar').classList.remove('syncing');
    setTimeout(backfillPageCounts, 500);
  }
}
status.onclick = () => { if (status.classList.contains('error')) status.hidden = true; };
$('syncBtn').onclick = () => runSync(true);

// ---------- Start aplikacji ----------
// Aktualizacja aplikacji i synchronizacja z Dyskiem dzieją się TYLKO przy uruchomieniu aplikacji
// (albo po naciśnięciu „Synchronizuj”). Najpierw sprawdzamy nową wersję aplikacji – jeśli jest,
// aplikacja przeładuje się sama, a synchronizacja ruszy już w nowej wersji.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') setTimeout(backfillPageCounts, 1500);
});

async function checkAppUpdateOnLaunch() {
  if (!('serviceWorker' in navigator)) return false;
  const hadController = !!navigator.serviceWorker.controller;
  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading || viewerOpen() || !hadController) return;
    reloading = true;
    location.reload();
  });
  try {
    const reg = await navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' });
    if (!hadController || !navigator.onLine) return false;
    await Promise.race([reg.update(), new Promise(r => setTimeout(r, 5000))]);
    return !!(reg.installing || reg.waiting); // jest nowa wersja – zaraz przeładowanie
  } catch (e) {
    console.warn('SW', e);
    return false;
  }
}

(async () => {
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  await loadState();
  await route();
  setTimeout(backfillPageCounts, 1500);
  const updating = await checkAppUpdateOnLaunch();
  if (!updating && getConfig() && navigator.onLine) runSync(false);
})();
