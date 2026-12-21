// Saved copy of the FMS leads in this browser, so Lead FMS / Sales FMS open at once and refresh in the background.
const DB = "fms-cache", STORE = "data";

const open = () => new Promise((resolve, reject) => {
  const req = indexedDB.open(DB, 1);
  req.onupgradeneeded = () => req.result.createObjectStore(STORE);
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

const run = async (mode, fn) => {
  const db = await open();
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const req = fn(tx.objectStore(STORE));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
};

// a cache problem must never stop the app
export const readCache = (key) => run("readonly", (s) => s.get(key)).catch(() => null);
export const writeCache = (key, value) => run("readwrite", (s) => s.put(value, key)).catch(() => {});
export const clearCache = () => run("readwrite", (s) => s.clear()).catch(() => {});
