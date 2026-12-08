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
      return json_(Object.assign({ ok: true }, buildCatalog_()));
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
  const root = DriveApp.getFolderById(props.getProperty('FOLDER_ID'));

  // 1. Pliki z Dysku.
  const sets = [];
  const setIter = root.getFolders();
  while (setIter.hasNext()) {
    const f = setIter.next();
    if (f.isTrashed()) continue;
    const files = [];
    const fileIter = f.getFilesByType(MimeType.PDF);
    while (fileIter.hasNext()) {
      const file = fileIter.next();
      if (file.isTrashed()) continue;
      files.push({
        id: file.getId(),
        name: file.getName().replace(/\.pdf$/i, ''),
        size: file.getSize(),
        modified: file.getLastUpdated().getTime(),
        pieces: null
      });
    }
    files.sort(function (a, b) { return a.name.localeCompare(b.name, 'pl', { numeric: true }); });
    sets.push({ id: f.getId(), name: f.getName(), files: files, cover: findCover_(f) });
  }
  sets.sort(function (a, b) { return a.name.localeCompare(b.name, 'pl', { numeric: true }); });

  // 2. Liczba elementów z arkusza (szukamy po ID pliku, a jak nie ma – po zestawie i nazwie).
  const sheet = SpreadsheetApp.openById(props.getProperty('SHEET_ID')).getSheets()[0];
  const byId = {};
  const byName = {};
  const last = sheet.getLastRow();
  if (last >= 2) {
    sheet.getRange(2, 1, last - 1, 4).getValues().forEach(function (r) {
      const pieces = parsePieces_(r[2]);
      if (pieces === null) return;
      if (r[3]) byId[String(r[3])] = pieces;
      byName[String(r[0]) + '|' + String(r[1])] = pieces;
    });
  }

  const rows = [];
  sets.forEach(function (s) {
    s.files.forEach(function (file) {
      let pieces = byId[file.id];
      if (pieces === undefined) pieces = byName[s.name + '|' + file.name];
      file.pieces = pieces === undefined ? null : pieces;
      rows.push([s.name, file.name, file.pieces === null ? '' : file.pieces, file.id]);
    });
  });

  // 3. Zapisz aktualną listę do arkusza (nowe instrukcje pojawią się z pustą liczbą).
  writeSheet_(sheet, rows);

  return { generatedAt: Date.now(), sets: sets };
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
    const preferred = /ok(ł|l)adka|logo|cover/i.test(file.getName());
    if (!best || (preferred && !best.preferred)) {
      best = { id: file.getId(), mime: mime, modified: file.getLastUpdated().getTime(), preferred: preferred };
    }
  }
  if (best) delete best.preferred;
  return best;
}

function writeSheet_(sheet, rows) {
  const header = [['Zestaw', 'Instrukcja', 'Liczba elementów', 'ID pliku (nie zmieniaj)']];
  sheet.getRange(1, 1, 1, 4).setValues(header).setFontWeight('bold');
  sheet.setFrozenRows(1);
  const last = sheet.getLastRow();
  if (last >= 2) sheet.getRange(2, 1, last - 1, 4).clearContent();
  if (rows.length) sheet.getRange(2, 1, rows.length, 4).setValues(rows);
  sheet.setColumnWidth(1, 160);
  sheet.setColumnWidth(2, 320);
  sheet.setColumnWidth(3, 140);
  sheet.setColumnWidth(4, 120);
}

function parsePieces_(v) {
  if (v === '' || v === null || v === undefined) return null;
  const n = parseInt(String(v).replace(/\s/g, ''), 10);
  return isNaN(n) ? null : n;
}

/** Zwraca kawałek pliku PDF jako tekst base64. */
function chunk_(id, start, length) {
  const props = PropertiesService.getScriptProperties();
  const file = DriveApp.getFileById(id);
  // Bezpieczeństwo: pozwalamy pobierać tylko pliki z folderu z instrukcjami.
  if (!isInsideRoot_(file, props.getProperty('FOLDER_ID'))) {
    return { ok: false, error: 'Ten plik nie jest w folderze z instrukcjami.' };
  }
  const bytes = file.getBlob().getBytes();
  const len = Math.min(length, MAX_CHUNK);
  const part = bytes.slice(start, start + len);
  return { ok: true, total: bytes.length, start: start, data: Utilities.base64Encode(part) };
}

function isInsideRoot_(file, rootId) {
  const parents = file.getParents();
  while (parents.hasNext()) {
    const setFolder = parents.next();
    const grand = setFolder.getParents();
    while (grand.hasNext()) {
      if (grand.next().getId() === rootId) return true;
    }
  }
  return false;
}

function fileExists_(id) {
  try { DriveApp.getFileById(id).getName(); return true; } catch (e) { return false; }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
