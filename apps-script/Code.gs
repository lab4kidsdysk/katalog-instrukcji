/**
 * Katalog instrukcji – skrypt pomocniczy (Google Apps Script)
 *
 * Ten skrypt działa na firmowym koncie Google. Czyta folder z instrukcjami
 * na Dysku i podaje aplikacji listę plików oraz same pliki PDF.
 *
 * Jak go użyć – patrz PORADNIK.md (krok 1).
 */

// Nazwa głównego folderu na Dysku (w nim są foldery zestawów, a w nich PDF-y).
const FOLDER_NAME = 'instrukcje';

// Nazwa arkusza Google, w którym wpisujesz liczbę elementów.
const SHEET_NAME = 'Katalog instrukcji – liczba elementów';

// Wielkość jednej „paczki” przy pobieraniu pliku (w bajtach). Nie zmieniaj.
const MAX_CHUNK = 6 * 1024 * 1024;

/**
 * KROK JEDNORAZOWY: uruchom tę funkcję ręcznie w edytorze (przycisk „Uruchom”).
 * Znajdzie folder, utworzy arkusz i wygeneruje tajny klucz.
 */
function setup() {
  const props = PropertiesService.getScriptProperties();

  const folders = DriveApp.getFoldersByName(FOLDER_NAME);
  if (!folders.hasNext()) {
    throw new Error('Nie znalazłem folderu „' + FOLDER_NAME + '” na Dysku. Sprawdź nazwę.');
  }
  const folder = folders.next();
  if (folders.hasNext()) {
    Logger.log('UWAGA: jest więcej niż jeden folder „' + FOLDER_NAME + '”. Używam pierwszego: ' + folder.getUrl());
  }
  props.setProperty('FOLDER_ID', folder.getId());

  let sheetId = props.getProperty('SHEET_ID');
  if (!sheetId || !fileExists_(sheetId)) {
    const ss = SpreadsheetApp.create(SHEET_NAME);
    sheetId = ss.getId();
    props.setProperty('SHEET_ID', sheetId);
  }

  if (!props.getProperty('KEY')) {
    props.setProperty('KEY', Utilities.getUuid().replace(/-/g, ''));
  }

  // Od razu wypełnij arkusz aktualną listą instrukcji.
  const catalog = buildCatalog_();
  const count = catalog.sets.reduce(function (n, s) { return n + s.files.length; }, 0);

  Logger.log('Gotowe!');
  Logger.log('Folder: ' + folder.getUrl());
  Logger.log('Arkusz z liczbą elementów: ' + SpreadsheetApp.openById(sheetId).getUrl());
  Logger.log('Zestawów: ' + catalog.sets.length + ', instrukcji: ' + count);
  Logger.log('TAJNY KLUCZ (skopiuj go): ' + props.getProperty('KEY'));
}

/** Pokazuje klucz jeszcze raz, gdybyś go zgubił. */
function pokazKlucz() {
  Logger.log('TAJNY KLUCZ: ' + PropertiesService.getScriptProperties().getProperty('KEY'));
}

/** Tworzy nowy klucz (stare linki konfiguracyjne przestaną działać). */
function zmienKlucz() {
  const key = Utilities.getUuid().replace(/-/g, '');
  PropertiesService.getScriptProperties().setProperty('KEY', key);
  Logger.log('NOWY TAJNY KLUCZ: ' + key);
}

/** Obsługa zapytań z aplikacji. */
function doGet(e) {
  try {
    const p = (e && e.parameter) || {};
    const props = PropertiesService.getScriptProperties();
    const key = props.getProperty('KEY');
    if (!key) return json_({ ok: false, error: 'Skrypt nie jest skonfigurowany. Uruchom funkcję setup.' });
    if (p.key !== key) return json_({ ok: false, error: 'Zły klucz.' });

    if (p.action === 'list') {
      const t0 = Date.now();
      const cat = listCached_(p.force === '1');
      cat.ms = Date.now() - t0;
      return json_(Object.assign({ ok: true }, cat));
    }
    if (p.action === 'chunk') {
      return json_(chunk_(p.id, Number(p.start) || 0, Number(p.length) || MAX_CHUNK));
    }
    if (p.action === 'ping') {
      return json_({ ok: true });
    }
    return json_({ ok: false, error: 'Nieznana akcja.' });
  } catch (err) {
    return json_({ ok: false, error: String(err && err.message || err) });
  }
}

/** Czyta folder i arkusz, zwraca katalog dla aplikacji. */
function buildCatalog_() {
  const props = PropertiesService.getScriptProperties();
  const rootId = props.getProperty('FOLDER_ID');

  // 1. Pliki z Dysku. Szybka droga: kilka zapytań do Drive API zamiast setek pojedynczych
  //    (kilka sekund zamiast kilkudziesięciu). Jeśli brak uprawnień (nie uruchomiono „autoryzuj”),
  //    używamy starej, wolniejszej metody.
  let sets, method = 'fast', fastError = null;
  try {
    sets = listSetsFast_(rootId);
  } catch (e) {
    Logger.log('Szybka lista niedostępna (' + e + '), używam wolniejszej metody.');
    method = 'slow'; fastError = String(e && e.message || e).slice(0, 200);
    sets = listSetsSlow_(rootId);
  }
  sets.forEach(function (s) {
    s.files.sort(function (a, b) { return a.name.localeCompare(b.name, 'pl', { numeric: true }); });
  });
  sets.sort(function (a, b) { return a.name.localeCompare(b.name, 'pl', { numeric: true }); });

  // 2. Dane wpisane w arkuszu: liczba elementów i strona okładki.
  //    Szukamy po ID pliku, a jak nie ma – po zestawie i nazwie.
  //    Kolumny rozpoznajemy po nagłówkach, więc starszy układ arkusza też zadziała.
  const sheet = SpreadsheetApp.openById(props.getProperty('SHEET_ID')).getSheets()[0];
  const byId = {};
  const byName = {};
  const last = sheet.getLastRow();
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  if (last >= 2) {
    const head = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(function (h) { return String(h).toLowerCase(); });
    const col = function (re, fallback) {
      for (let i = 0; i < head.length; i++) if (re.test(head[i])) return i;
      return fallback;
    };
    const cSet = col(/^zestaw/, 0), cName = col(/^instrukcja/, 1), cPieces = col(/element/, 2);
    const cCover = col(/okładk|okladk/, -1), cExtra = col(/dodatkow/, -1), cId = col(/^id/, 3);
    sheet.getRange(2, 1, last - 1, lastCol).getValues().forEach(function (r) {
      const data = {
        pieces: parsePieces_(r[cPieces]),
        coverPage: cCover >= 0 ? parseCoverPage_(r[cCover]) : null,
        extra: cExtra >= 0 ? (String(r[cExtra]).trim() || null) : null
      };
      if (data.pieces === null && data.coverPage === null && data.extra === null) return;
      if (r[cId]) byId[String(r[cId])] = data;
      byName[String(r[cSet]) + '|' + String(r[cName])] = data;
    });
  }

  const rows = [];
  sets.forEach(function (s) {
    s.files.forEach(function (file) {
      const data = byId[file.id] || byName[s.name + '|' + file.name] || {};
      file.pieces = data.pieces === undefined ? null : data.pieces;
      file.coverPage = data.coverPage === undefined ? null : data.coverPage;
      file.extra = data.extra === undefined ? null : data.extra;
      // Dla aplikacji: „WYMAGA CZĘŚCI” w nazwie pliku też się liczy (do arkusza tego nie wpisujemy).
      file.extraInfo = file.extra || (/wymaga\s+cz(ę|e)ści/i.test(file.name) ? 'tak' : null);
      rows.push([
        s.name, file.name,
        file.pieces === null ? '' : file.pieces,
        file.coverPage === null ? '' : (file.coverPage === -1 ? 'ostatnia' : file.coverPage),
        file.id,
        file.extra === null ? '' : file.extra,
        file.group || ''
      ]);
    });
  });

  // 3. Zapisz aktualną listę do arkusza – tylko jeśli coś się zmieniło (zapis trwa najdłużej).
  writeSheet_(sheet, rows);

  return { generatedAt: Date.now(), sets: sets, method: method, fastError: fastError };
}

// ---- Pamięć podręczna listy ----
// Gotowa lista jest zapamiętywana. Przy każdym sprawdzeniu pytamy Dysk jednym krótkim zapytaniem
// „czy coś się zmieniło od ostatniego razu?” (lista zmian Dysku). Jeśli nie – oddajemy zapamiętaną
// listę od razu. Jeśli tak (nowy plik, zmiana nazwy, wpis w arkuszu…) – budujemy listę od nowa.
const CACHE_KEY = 'katalog-v4';
function listCached_(force) {
  const props = PropertiesService.getScriptProperties();
  if (!force) {
    try {
      const token = props.getProperty('CHANGES_TOKEN');
      const cached = token && cacheGet_();
      if (cached) {
        const r = driveGet_('changes?pageSize=1&includeRemoved=true&supportsAllDrives=true&includeItemsFromAllDrives=true' +
          '&fields=' + encodeURIComponent('changes(fileId)') + '&pageToken=' + encodeURIComponent(token));
        if (!r.changes || !r.changes.length) { cached.method = 'cache'; return cached; }
      }
    } catch (e) { Logger.log('Pamięć listy niedostępna: ' + e); }
  }
  const cat = buildCatalog_();
  if (cat.method === 'fast') {
    try {
      // Znacznik pobieramy PO zbudowaniu listy, żeby nasz własny zapis arkusza nie liczył się jako zmiana.
      props.setProperty('CHANGES_TOKEN', driveGet_('changes/startPageToken?supportsAllDrives=true').startPageToken);
      cachePut_(cat);
    } catch (e) { Logger.log('Nie udało się zapamiętać listy: ' + e); }
  }
  return cat;
}
function driveGet_(path) {
  const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/' + path,
    { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Drive API ' + res.getResponseCode());
  return JSON.parse(res.getContentText());
}
// CacheService trzyma max 100 KB na wpis i 6 godzin – dzielimy listę na kawałki.
function cachePut_(obj) {
  const str = JSON.stringify(obj), size = 90000, parts = {};
  const n = Math.ceil(str.length / size);
  for (let i = 0; i < n; i++) parts[CACHE_KEY + ':' + i] = str.slice(i * size, (i + 1) * size);
  parts[CACHE_KEY + ':n'] = String(n);
  CacheService.getScriptCache().putAll(parts, 21600);
}
function cacheGet_() {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get(CACHE_KEY + ':n'));
  if (!n) return null;
  const keys = [];
  for (let i = 0; i < n; i++) keys.push(CACHE_KEY + ':' + i);
  const got = cache.getAll(keys);
  let str = '';
  for (let i = 0; i < n; i++) { if (got[keys[i]] == null) return null; str += got[keys[i]]; }
  return JSON.parse(str);
}

/** Wszystkie wyniki zapytania do Drive API (z kolejnymi stronami). */
function driveList_(q, fields) {
  const out = [];
  let pageToken = '';
  do {
    const url = 'https://www.googleapis.com/drive/v3/files?pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true' +
      '&q=' + encodeURIComponent(q) + '&fields=' + encodeURIComponent('nextPageToken,files(' + fields + ')') +
      (pageToken ? '&pageToken=' + encodeURIComponent(pageToken) : '');
    const res = UrlFetchApp.fetch(url, { headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true });
    if (res.getResponseCode() !== 200) throw new Error('Drive API ' + res.getResponseCode());
    const data = JSON.parse(res.getContentText());
    Array.prototype.push.apply(out, data.files || []);
    pageToken = data.nextPageToken || '';
  } while (pageToken);
  return out;
}

// Podfoldery w folderze zestawu = grupy (np. „Oryginalne”, „Kupione”, „Nasze”).
// Pliki z głębszych poziomów należą do grupy swojego podfolderu najwyższego poziomu.
const MAX_DEPTH = 4;
// Ile folderów w jednym zapytaniu – Google ogranicza długość adresu zapytania (ok. 2000 znaków).
const PARENTS_PER_QUERY = 12;
function listSetsFast_(rootId) {
  const folders = driveList_("'" + rootId + "' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false", 'id,name');
  const sets = folders.map(function (f) { return { id: f.id, name: f.name, files: [], cover: null, _imgs: [] }; });
  // folderId -> { set, group } (group = null dla plików leżących bezpośrednio w folderze zestawu)
  const where = {};
  sets.forEach(function (s) { where[s.id] = { set: s, group: null }; });
  let level = sets.map(function (s) { return s.id; });
  for (let depth = 0; depth < MAX_DEPTH && level.length; depth++) {
    const nextLevel = [];
    for (let i = 0; i < level.length; i += PARENTS_PER_QUERY) {
      const parents = level.slice(i, i + PARENTS_PER_QUERY).map(function (id) { return "'" + id + "' in parents"; }).join(' or ');
      driveList_('(' + parents + ") and mimeType = 'application/vnd.google-apps.folder' and trashed = false", 'id,name,parents')
        .forEach(function (f) {
          const pid = (f.parents || []).find(function (p) { return where[p]; });
          if (!pid || where[f.id]) return;
          const w = where[pid];
          where[f.id] = { set: w.set, group: w.group || f.name };
          nextLevel.push(f.id);
        });
    }
    level = nextLevel;
  }
  const ids = Object.keys(where);
  for (let i = 0; i < ids.length; i += PARENTS_PER_QUERY) {
    const parents = ids.slice(i, i + PARENTS_PER_QUERY).map(function (id) { return "'" + id + "' in parents"; }).join(' or ');
    driveList_('(' + parents + ") and trashed = false and (mimeType = 'application/pdf' or mimeType contains 'image/')",
      'id,name,size,modifiedTime,mimeType,parents').forEach(function (f) {
      const pid = (f.parents || []).find(function (p) { return where[p]; });
      if (!pid) return;
      const w = where[pid], s = w.set;
      const modified = Date.parse(f.modifiedTime);
      if (f.mimeType === 'application/pdf') {
        s.files.push({ id: f.id, name: f.name.replace(/\.pdf$/i, ''), size: Number(f.size) || 0, modified: modified, pieces: null, group: w.group });
      } else if (!w.group && /^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(f.mimeType)) {
        s._imgs.push({ id: f.id, name: f.name, mime: f.mimeType, modified: modified });
      }
    });
  }
  sets.forEach(function (s) { s.cover = pickCover_(s._imgs); delete s._imgs; });
  return sets;
}
function listSetsSlow_(rootId) {
  const root = DriveApp.getFolderById(rootId);
  const sets = [];
  const setIter = root.getFolders();
  while (setIter.hasNext()) {
    const f = setIter.next();
    if (f.isTrashed()) continue;
    const files = [];
    const walk = function (folder, group, depth) {
      const fileIter = folder.getFilesByType(MimeType.PDF);
      while (fileIter.hasNext()) {
        const file = fileIter.next();
        if (file.isTrashed()) continue;
        files.push({ id: file.getId(), name: file.getName().replace(/\.pdf$/i, ''), size: file.getSize(),
          modified: file.getLastUpdated().getTime(), pieces: null, group: group });
      }
      if (depth >= MAX_DEPTH) return;
      const sub = folder.getFolders();
      while (sub.hasNext()) {
        const sf = sub.next();
        if (!sf.isTrashed()) walk(sf, group || sf.getName(), depth + 1);
      }
    };
    walk(f, null, 0);
    sets.push({ id: f.getId(), name: f.getName(), files: files, cover: findCover_(f) });
  }
  return sets;
}
function pickCover_(imgs) {
  if (!imgs.length) return null;
  imgs.sort(function (a, b) {
    const pa = /ok(ł|l)adka|logo|cover/i.test(a.name) ? 0 : 1, pb = /ok(ł|l)adka|logo|cover/i.test(b.name) ? 0 : 1;
    return pa - pb || a.name.localeCompare(b.name);
  });
  return { id: imgs[0].id, mime: imgs[0].mime, modified: imgs[0].modified };
}

/**
 * Okładka zestawu: obrazek (PNG/JPG/WEBP) w folderze zestawu.
 * Jeśli jest kilka, wygrywa ten z „okładka” albo „logo” w nazwie.
 */
function findCover_(folder) {
  const it = folder.getFiles();
  let best = null;
  while (it.hasNext()) {
    const file = it.next();
    if (file.isTrashed()) continue;
    const mime = file.getMimeType();
    if (!/^image\/(png|jpeg|webp|gif|svg\+xml)$/.test(mime)) continue;
    const name = file.getName();
    const preferred = /ok(ł|l)adka|logo|cover/i.test(name);
    // Zawsze ten sam wybór (Dysk zwraca pliki w losowej kolejności): najpierw „okładka/logo”,
    // potem alfabetycznie po nazwie.
    if (!best || (preferred && !best.preferred) ||
        (preferred === best.preferred && name.localeCompare(best.name) < 0)) {
      best = { id: file.getId(), mime: mime, modified: file.getLastUpdated().getTime(), preferred: preferred, name: name };
    }
  }
  if (best) { delete best.preferred; delete best.name; }
  return best;
}

function writeSheet_(sheet, rows) {
  const lastR = sheet.getLastRow();
  if (lastR >= 1 && sheet.getLastColumn() === 7 && lastR === rows.length + 1) {
    const cur = sheet.getRange(1, 1, lastR, 7).getValues();
    const same = cur[0][6] === 'Grupa (podfolder)' && rows.every(function (r, i) {
      return r.every(function (v, j) { return String(v) === String(cur[i + 1][j]); });
    });
    if (same) return; // nic się nie zmieniło – nie zapisujemy
  }
  const header = [['Zestaw', 'Instrukcja', 'Liczba elementów', 'Strona okładki', 'ID pliku (nie zmieniaj)', 'Dodatkowe części', 'Grupa (podfolder)']];
  const last = sheet.getLastRow();
  const lastCol = Math.max(sheet.getLastColumn(), 7);
  if (last >= 1) sheet.getRange(1, 1, last, lastCol).clearContent();
  sheet.getRange(1, 1, 1, 7).setValues(header).setFontWeight('bold');
  sheet.setFrozenRows(1);
  if (rows.length) sheet.getRange(2, 1, rows.length, 7).setValues(rows);
  sheet.getRange(1, 4).setNote('Numer strony PDF-a, która ma być miniaturką instrukcji (np. 2), albo słowo „ostatnia”. Puste = pierwsza strona.');
  sheet.setColumnWidth(1, 160);
  sheet.setColumnWidth(2, 320);
  sheet.setColumnWidth(3, 140);
  sheet.setColumnWidth(4, 130);
  sheet.getRange(1, 6).setNote('Jeśli instrukcja wymaga części spoza zestawu: wpisz „tak” albo krótko, jakich (np. „silnik M, 2 koła”). Puste = nie wymaga.');
  sheet.setColumnWidth(5, 120);
  sheet.setColumnWidth(6, 240);
  sheet.getRange(1, 7).setNote('Wypełniane automatycznie: podfolder w folderze zestawu. Żeby zmienić grupę, przenieś plik na Dysku.');
  sheet.setColumnWidth(7, 180);
}

/** Strona okładki: liczba, albo „ostatnia” (= -1). Puste = pierwsza strona. */
function parseCoverPage_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const t = String(v).trim().toLowerCase();
  if (/^(ostatni|ostatnia|last|-1)$/.test(t)) return -1;
  const n = parseInt(t, 10);
  return isNaN(n) || n < 1 ? null : n;
}

function parsePieces_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = parseInt(String(v).replace(/\s/g, ''), 10);
  return isNaN(n) ? null : n;
}

/**
 * Zwraca kawałek pliku (PDF albo obrazek okładki) jako tekst base64.
 * Pobiera z Dysku TYLKO potrzebny kawałek (nagłówek Range), więc działa też dla bardzo dużych
 * PDF-ów (powyżej 50 MB) i nie przekracza limitów pamięci ani czasu skryptu.
 */
function chunk_(id, start, length) {
  const props = PropertiesService.getScriptProperties();
  const file = DriveApp.getFileById(id);
  // Bezpieczeństwo: pozwalamy pobierać tylko pliki z folderu z instrukcjami.
  if (!isInsideRoot_(file, props.getProperty('FOLDER_ID'))) {
    return { ok: false, error: 'Ten plik nie jest w folderze z instrukcjami.' };
  }
  const total = file.getSize();
  const len = Math.min(length, MAX_CHUNK);
  if (start >= total) return { ok: true, total: total, start: start, data: '' };
  const end = Math.min(start + len, total) - 1;

  const res = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(id) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), Range: 'bytes=' + start + '-' + end },
    muteHttpExceptions: true
  });
  const code = res.getResponseCode();
  if (code !== 206 && code !== 200) {
    return { ok: false, error: 'Dysk Google odpowiedział błędem ' + code + ' przy pliku „' + file.getName() + '”.' };
  }
  let bytes = res.getContent();
  if (code === 200 && bytes.length > end - start + 1) bytes = bytes.slice(start, end + 1); // serwer zignorował Range
  return { ok: true, total: total, start: start, data: Utilities.base64Encode(bytes) };
}

/**
 * Uruchom raz w edytorze po wklejeniu nowej wersji skryptu: Google poprosi o zgodę
 * na nowe uprawnienie (pobieranie plików kawałkami). Bez tego pobieranie nie zadziała.
 */
function autoryzuj() {
  UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/about?fields=user', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true
  });
  DriveApp.getRootFolder();
  Logger.log('Uprawnienia OK. Teraz wdróż nową wersję: Wdróż → Zarządzaj wdrożeniami → ✏️ → Nowa wersja.');
}

function isInsideRoot_(file, rootId) {
  // Plik może leżeć w folderze zestawu albo w jego podfolderze (grupie), a nawet głębiej:
  // idziemy w górę drzewa folderów (maks. 5 poziomów) i szukamy folderu z instrukcjami.
  let level = [];
  const ps = file.getParents();
  while (ps.hasNext()) level.push(ps.next());
  for (let depth = 0; depth < 5 && level.length; depth++) {
    const next = [];
    for (const f of level) {
      if (f.getId() === rootId) return depth > 0; // plik musi być w folderze zestawu, nie luzem w głównym
      const gp = f.getParents();
      while (gp.hasNext()) next.push(gp.next());
    }
    level = next;
  }
  return false;
}

function fileExists_(id) {
  try { DriveApp.getFileById(id).getName(); return true; } catch (e) { return false; }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
