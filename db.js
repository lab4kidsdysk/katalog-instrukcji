// Prosta „baza danych” w pamięci urządzenia (IndexedDB).
// Trzymamy tu pobrane PDF-y, miniaturki i listę instrukcji, żeby wszystko działało bez internetu.

const DB_NAME = 'katalog-instrukcji';
const STORES = ['files', 'thumbs', 'kv'];
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        for (const s of STORES) if (!req.result.objectStoreNames.contains(s)) req.result.createObjectStore(s);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s);
    t.oncomplete = () => resolve(req && 'result' in req ? req.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('Brak miejsca w pamięci urządzenia?'));
  });
}

export const get = (store, key) => tx(store, 'readonly', s => s.get(key));
export const put = (store, key, value) => tx(store, 'readwrite', s => s.put(value, key));
export const del = (store, key) => tx(store, 'readwrite', s => s.delete(key));
// Wiele odczytów w jednej transakcji (szybciej niż osobno, np. miniaturki całej listy).
export const getMany = async (store, keyList) => {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, 'readonly'), s = t.objectStore(store), out = new Array(keyList.length);
    keyList.forEach((k, i) => { const r = s.get(k); r.onsuccess = () => { out[i] = r.result; }; });
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
  });
};
export const keys = (store) => tx(store, 'readonly', s => s.getAllKeys());
export const clearAll = async () => { for (const s of STORES) await tx(s, 'readwrite', st => st.clear()); };
