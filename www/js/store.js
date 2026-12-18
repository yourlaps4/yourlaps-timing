// Almacenamiento local persistente (IndexedDB). Todo funciona sin conexión.
const DB_NAME = 'yourlaps-timing';
const DB_VER = 1;
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, DB_VER);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('passings')) {
        const s = db.createObjectStore('passings', { keyPath: 'id' });
        s.createIndex('tp', 'tp');
      }
      if (!db.objectStoreNames.contains('statuses')) db.createObjectStore('statuses', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  return dbp;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((res, rej) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then(v => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
    t.onabort = () => rej(t.error);
  }));
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const kv = {
  get: k => tx('kv', 'readonly', s => req(s.get(k))),
  set: (k, v) => tx('kv', 'readwrite', s => { s.put(v, k); }),
  del: k => tx('kv', 'readwrite', s => { s.delete(k); })
};

export const passings = {
  all: () => tx('passings', 'readonly', s => req(s.getAll())),
  put: p => tx('passings', 'readwrite', s => { s.put(p); }),
  putMany: list => tx('passings', 'readwrite', s => { list.forEach(p => s.put(p)); }),
  clear: () => tx('passings', 'readwrite', s => { s.clear(); })
};

export const statuses = {
  all: () => tx('statuses', 'readonly', s => req(s.getAll())),
  put: p => tx('statuses', 'readwrite', s => { s.put(p); }),
  del: id => tx('statuses', 'readwrite', s => { s.delete(id); }),
  clear: () => tx('statuses', 'readwrite', s => { s.clear(); })
};

export function uid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'x' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export async function requestPersistence() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch (e) { /* ignore */ }
}
