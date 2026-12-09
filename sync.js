// Synchronizacja: pobiera listę instrukcji ze skryptu Google i ściąga nowe/zmienione PDF-y
// do pamięci urządzenia. Usunięte z Dysku instrukcje znikają też z urządzenia.
import * as db from './db.js';
import { makeThumbnail } from './pdfjs.js';

export const events = new EventTarget();
const emit = (type, detail) => events.dispatchEvent(new CustomEvent(type, { detail }));
// Daty zmian porównujemy z tolerancją 2 s (różne sposoby odczytu z Dysku mogą różnić się o milisekundy).
export const sameTime = (a, b) => a === b || (typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= 2000);

// ---- Ustawienia połączenia (zapisane na tym urządzeniu) ----
export function getConfig() {
  try { return JSON.parse(localStorage.getItem('config')) || null; } catch { return null; }
}
export function setConfig(cfg) {
  if (cfg) localStorage.setItem('config', JSON.stringify(cfg));
  else localStorage.removeItem('config');
}

// ---- Które zestawy synchronizować na tym urządzeniu (Ustawienia) ----
export function getExcludedSets() {
  try { return new Set(JSON.parse(localStorage.getItem('excludedSets')) || []); } catch { return new Set(); }
}
export function setExcludedSets(set) { localStorage.setItem('excludedSets', JSON.stringify([...set])); }

// ---- Komunikacja ze skryptem Google (albo z danymi demo) ----
// timeoutMs: po tym czasie przerywamy zapytanie, żeby synchronizacja nigdy nie „zawisła”.
async function callScript(cfg, params, timeoutMs = 90000) {
  const url = new URL(cfg.url);
  for (const [k, v] of Object.entries({ ...params, key: cfg.key })) url.searchParams.set(k, v);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res, data;
  try {
    try {
      res = await fetch(url, { redirect: 'follow', signal: ctrl.signal });
    } catch (e) {
      if (ctrl.signal.aborted) throw new Error(`Skrypt Google nie odpowiedział w ciągu ${Math.round(timeoutMs / 1000)} s.`);
      throw new Error('Brak połączenia z internetem albo zły adres skryptu.');
    }
    if (!res.ok) throw new Error('Skrypt Google odpowiedział błędem (' + res.status + ').');
    try { data = await res.json(); } catch {
      if (ctrl.signal.aborted) throw new Error(`Skrypt Google nie odpowiedział w ciągu ${Math.round(timeoutMs / 1000)} s.`);
      throw new Error('Skrypt Google nie zwrócił danych. Sprawdź, czy jest wdrożony z dostępem „Każdy”.');
    }
  } finally {
    clearTimeout(timer);
  }
  if (!data.ok) throw new Error(data.error || 'Nieznany błąd skryptu.');
  return data;
}

async function fetchList(cfg, force) {
  if (cfg.demo) {
    const res = await fetch('demo/catalog.json', { cache: 'no-store' });
    return res.json();
  }
  const t0 = Date.now();
  const list = await callScript(cfg, force ? { action: 'list', force: '1' } : { action: 'list' }, 150000);
  // Do podglądu w Ustawieniach: ile trwało sprawdzenie i jaką metodą.
  await db.put('kv', 'listInfo', { at: Date.now(), ms: Date.now() - t0, scriptMs: list.ms ?? null,
    method: list.method || 'old', fastError: list.fastError || null });
  return list;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Ponów zapytanie kilka razy – Google czasem odrzuca pojedyncze zapytania przy dużym ruchu.
async function withRetry(fn, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); }
    catch (e) {
      last = e;
      if (/Zły klucz|nie jest w folderze/.test(e.message)) break;
      await new Promise(r => setTimeout(r, 1000 * (i + 1) * (i + 1)));
    }
  }
  throw last;
}

async function downloadFile(cfg, file, onProgress) {
  if (cfg.demo) {
    const res = await fetch(file.demoPath || ('demo/files/' + file.id + '.pdf'), { cache: 'no-store' });
    if (!res.ok) throw new Error('Nie udało się pobrać pliku demo.');
    onProgress(1);
    return res.blob();
  }
  const parts = [];
  let start = 0, total = Infinity;
  while (start < total) {
    const r = await withRetry(() => callScript(cfg, { action: 'chunk', id: file.id, start }));
    total = r.total;
    const bytes = b64ToBytes(r.data);
    if (!bytes.length && start < total) throw new Error('Pusty fragment pliku.');
    parts.push(bytes);
    start += bytes.length;
    onProgress(total ? start / total : 1);
  }
  return new Blob(parts, { type: file.mime || 'application/pdf' });
}

const PARALLEL = 10; // ile plików pobierać naraz (limit Google: ok. 30 zapytań naraz na cały skrypt)
// Kolejka: zadania przekazane tutaj wykonują się po jednym (zapis do pamięci + miniaturka).
let chain = Promise.resolve();
function serial(fn) { const p = chain.then(fn); chain = p.catch(() => {}); return p; }

async function setThumbPage(id, page) {
  const m = (await db.get('kv', 'thumbPages')) || {};
  m[id] = page;
  await db.put('kv', 'thumbPages', m);
}

// ---- Główna funkcja synchronizacji ----
let running = null;
export function isRunning() { return !!running; }

export function sync(force = false) {
  if (!running) running = doSync(force).finally(() => { running = null; });
  return running;
}

async function doSync(force) {
  const cfg = getConfig();
  if (!cfg) throw new Error('Aplikacja nie jest jeszcze połączona z Dyskiem. Otwórz Ustawienia.');
  if (!navigator.onLine) throw new Error('Brak internetu. Synchronizacja będzie możliwa po połączeniu z Wi-Fi.');

  emit('progress', { text: 'Sprawdzam listę instrukcji…', value: null });
  const list = await fetchList(cfg, force);
  const catalog = { generatedAt: list.generatedAt || Date.now(), sets: list.sets || [] };
  await db.put('kv', 'catalog', catalog);
  emit('catalog');

  const downloaded = (await db.get('kv', 'downloaded')) || {};
  // Wyłączone w Ustawieniach zestawy nie są pobierane, a ich pliki znikają z urządzenia (zwalnia miejsce).
  const excluded = getExcludedSets();
  const all = catalog.sets.filter(s => !excluded.has(s.id)).flatMap(s => s.files);
  const wanted = new Set(all.map(f => f.id));

  // Usuń z urządzenia instrukcje, których nie ma już na Dysku.
  let removed = 0;
  for (const id of Object.keys(downloaded)) {
    if (!wanted.has(id)) {
      await db.del('files', id);
      await db.del('thumbs', id);
      delete downloaded[id];
      const counts = (await db.get('kv', 'pageCounts')) || {};
      if (id in counts) { delete counts[id]; await db.put('kv', 'pageCounts', counts); }
      removed++;
    }
  }
  await db.put('kv', 'downloaded', downloaded);

  const coverFailed = [];
  // Najpierw okładki zestawów (małe obrazki), żeby pojawiły się od razu.
  const covers = (await db.get('kv', 'covers')) || {};
  for (const s of catalog.sets) {
    const c = s.cover, have = covers[s.id];
    if (!c) {
      if (have) { await db.del('thumbs', 'cover:' + s.id); delete covers[s.id]; }
      continue;
    }
    if (have && have.id === c.id && sameTime(have.modified, c.modified)) continue;
    try {
      emit('progress', { text: 'Pobieram okładkę zestawu: ' + s.name, value: null });
      const blob = await downloadFile(cfg, c, () => {});
      await db.put('thumbs', 'cover:' + s.id, blob);
      covers[s.id] = { id: c.id, modified: c.modified };
      await db.put('kv', 'covers', covers);
      emit('file', { id: 'cover:' + s.id });
    } catch (e) { console.warn('Okładka', s.name, e); coverFailed.push('okładka ' + s.name); }
  }
  for (const id of Object.keys(covers)) {
    if (!catalog.sets.some(s => s.id === id)) { await db.del('thumbs', 'cover:' + id); delete covers[id]; }
  }
  await db.put('kv', 'covers', covers);

  // Zmieniona w arkuszu „Strona okładki” → nowa miniaturka z już pobranego pliku (bez internetu).
  const thumbPages = (await db.get('kv', 'thumbPages')) || {};
  for (const f of all) {
    if (!sameTime(downloaded[f.id], f.modified)) continue;
    if ((thumbPages[f.id] ?? null) === (f.coverPage ?? null)) continue;
    try {
      const blob = await db.get('files', f.id);
      if (!blob) continue;
      emit('progress', { text: 'Odświeżam miniaturkę: ' + f.name, value: null });
      const { thumb } = await makeThumbnail(blob, f.coverPage ?? null);
      if (thumb) await db.put('thumbs', f.id, thumb);
      await setThumbPage(f.id, f.coverPage ?? null);
      emit('file', { id: f.id });
    } catch (e) { console.warn('Miniaturka', f.name, e); }
  }

  // Pobierz nowe i zmienione – kilka plików naraz (szybciej), ale miniaturki robimy po kolei,
  // żeby nie zapchać pamięci tabletu przy dużych PDF-ach.
  const todo = all.filter(f => !sameTime(downloaded[f.id], f.modified));
  const totalBytes = todo.reduce((n, f) => n + (f.size || 1), 0) || 1;
  const partial = new Map(); // plik -> pobrane bajty (do paska postępu)
  let doneBytes = 0, done = 0, added = 0, failed = [], firstError = '', stop = false, next = 0;
  const report = (label) => {
    let b = doneBytes; for (const v of partial.values()) b += v;
    emit('progress', { text: label, value: b / totalBytes });
  };
  const worker = async () => {
    while (!stop && next < todo.length) {
      const f = todo[next++];
      const label = () => `Pobieram ${Math.min(done + 1, todo.length)} z ${todo.length}: ${f.name}`;
      try {
        const blob = await downloadFile(cfg, f, p => { partial.set(f.id, p * (f.size || 1)); report(label()); });
        await serial(async () => {
          await db.put('files', f.id, blob);
          try {
            const { thumb, pages } = await makeThumbnail(blob, f.coverPage ?? null);
            if (thumb) await db.put('thumbs', f.id, thumb);
            await setThumbPage(f.id, f.coverPage ?? null);
            const counts = (await db.get('kv', 'pageCounts')) || {};
            counts[f.id] = pages;
            await db.put('kv', 'pageCounts', counts);
          } catch (e) { console.warn('Miniaturka nie powstała', f.name, e); }
          downloaded[f.id] = f.modified;
          await db.put('kv', 'downloaded', downloaded);
        });
        added++;
        emit('file', { id: f.id });
      } catch (e) {
        console.error(e);
        failed.push(f.name);
        if (!firstError) firstError = e.message;
        if (/internet|połączenia|miejsca|quota/i.test(e.message) || e?.name === 'QuotaExceededError') {
          stop = true;
          if (e?.name === 'QuotaExceededError' || /miejsca|quota/i.test(e.message)) firstError = 'Brak miejsca w pamięci urządzenia.';
        }
      }
      partial.delete(f.id);
      doneBytes += f.size || 1;
      done++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, todo.length) }, worker));
  const skipped = todo.length - done; // przerwane (brak internetu / miejsca)

  failed.push(...coverFailed);
  const result = { added, removed, skipped, failed, error: firstError, at: Date.now() };
  if (!failed.length && !skipped) await db.put('kv', 'lastSync', result.at);
  return result;
}
