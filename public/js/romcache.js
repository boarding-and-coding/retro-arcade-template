// IndexedDB ROM cache. Storage egress is the main cost, so a ROM is
// downloaded once per browser and reused until evicted.
// Stores ArrayBuffers, not Blobs: WebKit (every iOS browser) loses the file
// behind a stored Blob, and reading it later throws "The object can not be found here."
const DB_NAME = "ra-roms";
const STORE = "roms";
const LIMIT_BYTES = 1.5 * 1024 ** 3;

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: "path" });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function run(mode, fn) {
  return open().then((db) => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const result = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(result && "result" in result ? result.result : undefined); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  }));
}

/** Returns the cached ROM as a Blob if present, readable, and the size still matches, else null. */
export async function getCachedRom(path, size) {
  try {
    const hit = await run("readonly", (s) => s.get(path));
    if (!hit || hit.size !== size) return null;
    // Older entries hold a Blob; reading it proves it's still intact.
    const data = hit.data ?? await hit.blob.arrayBuffer();
    if (data.byteLength !== size) throw new Error("ROM cache entry truncated");
    run("readwrite", (s) => s.put({ path, size, data, used: Date.now() })).catch(() => {});
    return new Blob([data]);
  } catch (e) {
    console.warn("ROM cache read failed, re-downloading", e);
    run("readwrite", (s) => s.delete(path)).catch(() => {});
    return null;
  }
}

export async function putCachedRom(path, size, blob) {
  try {
    navigator.storage?.persist?.();
    const data = await blob.arrayBuffer();
    const all = await run("readonly", (s) => s.getAll());
    let total = all.reduce((n, r) => n + r.size, 0) + size;
    const victims = all.filter((r) => r.path !== path).sort((a, b) => a.used - b.used);
    await run("readwrite", (s) => {
      while (total > LIMIT_BYTES && victims.length) {
        const v = victims.shift();
        s.delete(v.path);
        total -= v.size;
      }
      s.put({ path, size, data, used: Date.now() });
    });
  } catch (e) {
    console.warn("ROM cache write failed", e);
  }
}
