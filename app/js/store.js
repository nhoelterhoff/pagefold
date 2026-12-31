// IndexedDB: settings, downloaded books, and reading data waiting to be pushed.
let opening;

function open() {
  opening ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('pagefold', 1);
    request.onupgradeneeded = () => {
      for (const name of ['kv', 'files', 'books', 'sidecars']) request.result.createObjectStore(name);
    };
    request.onsuccess = () => {
      request.result.onclose = () => { opening = null; };
      resolve(request.result);
    };
    request.onerror = () => { opening = null; reject(request.error); };
  });
  return opening;
}

async function attempt(store, mode, action) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const request = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(request.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

/** iOS can drop the connection while the app is in the background. A new one works, and doing any of this twice does no harm. */
async function run(...work) {
  try { return await attempt(...work); } catch (error) {
    if (error?.name === 'QuotaExceededError') throw error;
    opening = null;
    return attempt(...work);
  }
}

const table = (name) => ({
  get: (key) => run(name, 'readonly', (s) => s.get(key)),
  has: (key) => run(name, 'readonly', (s) => s.count(key)).then(Boolean), // without reading the value
  set: (key, value) => run(name, 'readwrite', (s) => s.put(value, key)),
  delete: (key) => run(name, 'readwrite', (s) => s.delete(key)),
  keys: () => run(name, 'readonly', (s) => s.getAllKeys()),
  all: () => run(name, 'readonly', (s) => s.getAll()),
  clear: () => run(name, 'readwrite', (s) => s.clear()),
});

export const kv = table('kv'); // settings, account, last file list
export const files = table('files'); // EPUB bytes by Git blob SHA
export const books = table('books'); // title, position and annotations by Git blob SHA
export const sidecars = table('sidecars'); // parsed Kindle backups by Git blob SHA

export const clearAll = () => Promise.all([...[kv, files, books, sidecars].map((t) => t.clear()), globalThis.caches?.delete('shared-books')]);
