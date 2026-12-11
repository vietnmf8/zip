// OPFS storage manager for local ZIP caching and ranged DEFLATE extraction.

const ZIPS_DIR = 'dsv-zips';
const EXTRACTED_DIR = 'dsv-extracted';
const META_FILE = 'dsv-meta.json';
const MAX_CACHED_ZIPS = 5;
const MAX_TOTAL_BYTES = 1500 * 1024 * 1024; // 1.5 GB soft cap

export function sanitizeKey(raw) {
  return String(raw || 'zip')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .slice(0, 120);
}

// Serialize OPFS read/delete/write per ZIP key across concurrent tabs using Web Locks API
export async function withZipLock(key, fn) {
  const safe = sanitizeKey(key);
  if (typeof navigator !== 'undefined' && navigator.locks && typeof navigator.locks.request === 'function') {
    return navigator.locks.request(`dsv-zip-${safe}`, fn);
  }
  return fn();
}

async function getDir(name, create = true) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(name, { create });
}

export async function readMetaList() {
  try {
    const root = await navigator.storage.getDirectory();
    const handle = await root.getFileHandle(META_FILE);
    const file = await handle.getFile();
    const parsed = JSON.parse(await file.text());
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function writeMetaList(list) {
  const root = await navigator.storage.getDirectory();
  const handle = await root.getFileHandle(META_FILE, { create: true });
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(list, null, 2));
  await writable.close();
}

export async function getZipFile(key) {
  try {
    const dir = await getDir(ZIPS_DIR, false);
    const handle = await dir.getFileHandle(`${sanitizeKey(key)}.zip`);
    return await handle.getFile();
  } catch {
    return null;
  }
}

export async function createZipWriter(key) {
  const safe = sanitizeKey(key);
  const dir = await getDir(ZIPS_DIR, true);
  // Write to temp first then replace on commit, or overwrite directly cleanly
  const handle = await dir.getFileHandle(`${safe}.zip`, { create: true });
  return handle.createWritable();
}

export async function deleteCachedZip(key) {
  const safe = sanitizeKey(key);
  try {
    const dir = await getDir(ZIPS_DIR, false);
    await dir.removeEntry(`${safe}.zip`);
  } catch {
    // ignore if missing
  }
  try {
    const extRoot = await getDir(EXTRACTED_DIR, false);
    await extRoot.removeEntry(safe, { recursive: true });
  } catch {
    // ignore if missing
  }
  const meta = await readMetaList();
  const next = meta.filter((m) => m.key !== safe);
  await writeMetaList(next);
}

export async function clearAllCache() {
  const root = await navigator.storage.getDirectory();
  for (const dirName of [ZIPS_DIR, EXTRACTED_DIR]) {
    try {
      await root.removeEntry(dirName, { recursive: true });
    } catch {
      // ignore
    }
  }
  await writeMetaList([]);
}

export async function saveMetaEntry(entry) {
  const safe = sanitizeKey(entry.key);
  const list = await readMetaList();
  const filtered = list.filter((m) => m.key !== safe);
  const next = [{ ...entry, key: safe, updatedAt: Date.now() }, ...filtered];

  // Evict oldest entries beyond count or size cap
  let totalBytes = 0;
  const kept = [];
  const evicted = [];
  for (const item of next) {
    const itemSize = Number(item.size) || 0;
    if (kept.length === 0 || (kept.length < MAX_CACHED_ZIPS && totalBytes + itemSize <= MAX_TOTAL_BYTES)) {
      kept.push(item);
      totalBytes += itemSize;
    } else {
      evicted.push(item);
    }
  }

  for (const old of evicted) {
    try {
      const dir = await getDir(ZIPS_DIR, false);
      await dir.removeEntry(`${old.key}.zip`);
    } catch {
      // ignore
    }
    try {
      const extRoot = await getDir(EXTRACTED_DIR, false);
      await extRoot.removeEntry(old.key, { recursive: true });
    } catch {
      // ignore
    }
  }

  await writeMetaList(kept);
  return kept;
}

function hashPath(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16);
}

export async function getOrCreateExtractedFile(key, entryPath, streamFactory) {
  const safe = sanitizeKey(key);
  const extRoot = await getDir(EXTRACTED_DIR, true);
  const pkgDir = await extRoot.getDirectoryHandle(safe, { create: true });
  const fileName = `${hashPath(entryPath)}.bin`;

  try {
    const existing = await pkgDir.getFileHandle(fileName);
    const file = await existing.getFile();
    if (file.size > 0) return file;
  } catch {
    // not yet extracted
  }

  const handle = await pkgDir.getFileHandle(fileName, { create: true });
  const writable = await handle.createWritable();
  const stream = await streamFactory();
  await stream.pipeTo(writable);
  return handle.getFile();
}
