/**
 * Words safety log (v15). A separate, append-only IndexedDB database on this
 * phone. It never syncs and nothing in the app deletes from it. Every note a
 * person types is copied here as they write, so a bug elsewhere cannot lose it.
 */

const DB = "closer-safety";
const STORE = "log";
let opening = null;

function open() {
  if (opening) return opening;
  opening = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "seq", autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      opening = null;
      reject(req.error);
    };
  });
  return opening;
}

const lastByKey = new Map();
let loaded = false;

async function primeLast() {
  if (loaded) return;
  loaded = true;
  try {
    for (const row of await allWords()) lastByKey.set(row.key, row.text);
  } catch {
    /* ignore */
  }
}

/** Append rows whose text differs from the last copy kept for the same key. */
export async function logWords(rows, source = "typed") {
  await primeLast();
  const fresh = [];
  for (const row of rows || []) {
    const text = String(row?.text || "").trim();
    if (!text || !row.key) continue;
    if (lastByKey.get(row.key) === text) continue;
    lastByKey.set(row.key, text);
    fresh.push({
      key: row.key,
      place: row.place || "Somewhere in Closer",
      text,
      who: row.who || "",
      finished: !!row.finished,
      ref: row.ref || null,
      source,
      at: Date.now(),
    });
  }
  if (!fresh.length) return 0;
  try {
    const db = await open();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const row of fresh) store.add(row);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  } catch (err) {
    // Last resort when IndexedDB is full or broken: a small localStorage copy.
    try {
      const prev = JSON.parse(localStorage.getItem("closer.safety.fallback") || "[]");
      localStorage.setItem("closer.safety.fallback", JSON.stringify(prev.concat(fresh).slice(-200)));
    } catch {
      /* nothing else to try */
    }
    for (const row of fresh) lastByKey.delete(row.key);
    throw err;
  }
  return fresh.length;
}

export async function allWords() {
  let rows = [];
  try {
    const db = await open();
    rows = await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  } catch {
    rows = [];
  }
  try {
    const extra = JSON.parse(localStorage.getItem("closer.safety.fallback") || "[]");
    rows = rows.concat(extra.map((r, i) => ({ ...r, seq: `ls-${i}` })));
  } catch {
    /* ignore */
  }
  return rows;
}

const SECRET_KEYS = new Set(["token", "passphrase", "journalKey", "authorKey", "salt", "t", "p", "iv", "ct", "sha"]);
const TEXT_KEYS = new Set(["text", "helping", "criticism", "said", "released", "keeping", "brandonHeard", "note", "body", "value"]);

/** Pull every human-looking text string out of any JSON value, skipping secrets. */
export function strayText(value, path = "", out = []) {
  if (value == null) return out;
  if (Array.isArray(value)) {
    value.forEach((v, i) => strayText(v, `${path}[${i}]`, out));
    return out;
  }
  if (typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (SECRET_KEYS.has(k)) continue;
      if (typeof v === "string" && TEXT_KEYS.has(k) && v.trim().length >= 3) out.push({ path: `${path}.${k}`, text: v.trim() });
      else if (v && typeof v === "object") strayText(v, `${path}.${k}`, out);
    }
  }
  return out;
}

/**
 * Look through everything this phone keeps (localStorage, every IndexedDB
 * database except this log, and the app caches) for text that could be a
 * person’s words. Secrets are skipped by key name and never returned.
 */
export async function scanPhone() {
  const found = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || key === "closer.settings" || key === "closer.safety.fallback") continue;
      const raw = localStorage.getItem(key) || "";
      try {
        for (const hit of strayText(JSON.parse(raw))) found.push({ where: `localStorage ${key}${hit.path}`, text: hit.text });
      } catch {
        if (raw.trim().length >= 3 && raw.length < 20000) found.push({ where: `localStorage ${key}`, text: raw.trim() });
      }
    }
  } catch {
    /* ignore */
  }
  try {
    const names = indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name).filter(Boolean) : ["closer"];
    for (const name of names) {
      if (name === DB) continue;
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
        req.onupgradeneeded = () => {
          /* the database did not exist; do not create stores */
        };
      });
      for (const storeName of [...db.objectStoreNames]) {
        if (storeName === "photos") continue;
        const rows = await new Promise((resolve) => {
          const tx = db.transaction(storeName, "readonly");
          const req = tx.objectStore(storeName).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => resolve([]);
        });
        // The live app state is read separately, record by record, so skip it here.
        const loose = rows.filter((row) => !(row && typeof row === "object" && row.days && Array.isArray(row.journal)));
        for (const hit of strayText(loose)) found.push({ where: `${name}/${storeName}${hit.path}`, text: hit.text });
      }
      db.close();
    }
  } catch {
    /* ignore */
  }
  try {
    if (typeof caches !== "undefined") {
      for (const name of await caches.keys()) {
        const cache = await caches.open(name);
        for (const req of await cache.keys()) {
          if (!/\.json($|\?)/.test(req.url) || /manifest\.json/.test(req.url)) continue;
          const res = await cache.match(req);
          try {
            for (const hit of strayText(await res.json())) found.push({ where: `cache ${name}${hit.path}`, text: hit.text });
          } catch {
            /* not JSON */
          }
        }
      }
    }
  } catch {
    /* ignore */
  }
  return found;
}
