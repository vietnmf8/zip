// Service Worker for Drive Story Viewer
// Serves ZIP contents on-demand from OPFS under <scope>preview/<cacheKey>/<entryPath>
// with full 206 Partial Content byte-range support for video/audio seeking.

import {
  parseZipIndex,
  readEntrySlice,
  readEntryStream,
  getMimeType,
  normalizeZipPath,
} from './zip-reader.js';
import { getZipFile, getOrCreateExtractedFile, sanitizeKey } from './storage.js';
import { injectAutoplayGateHtml } from './autoplay-gate.js';

const SHELL_CACHE = 'dsv-shell-v8';
const MAX_SW_MEMORY_ZIPS = 5;
const SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './viewer.js',
  './zip-reader.js',
  './storage.js',
  './scorm-mock.js',
  './cache-check.js',
  './autoplay-gate.js',
];

const SHELL_PATH_SET = new Set([
  '',
  'index.html',
  'styles.css',
  'viewer.js',
  'zip-reader.js',
  'storage.js',
  'scorm-mock.js',
  'cache-check.js',
  'autoplay-gate.js',
]);

// In-memory index cache (key -> { file, entries, lowerMap })
const zipCache = new Map();

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_ASSETS))
      .catch(() => {})
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((k) => k !== SHELL_CACHE).map((k) => caches.delete(k))),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  const msg = event.data;
  if (!msg || typeof msg !== 'object') return;
  if (msg.type === 'INVALIDATE_CACHE_KEY' && msg.key) {
    zipCache.delete(sanitizeKey(msg.key));
  } else if (msg.type === 'CLEAR_MEMORY_CACHE') {
    zipCache.clear();
  }
});

async function getLoadedZip(rawKey) {
  const key = sanitizeKey(rawKey);
  if (zipCache.has(key)) {
    // Refresh LRU recency
    const existing = zipCache.get(key);
    zipCache.delete(key);
    zipCache.set(key, existing);
    return existing;
  }
  const file = await getZipFile(key);
  if (!file) return null;
  const index = await parseZipIndex(file);
  const lowerMap = new Map();
  for (const entry of index.list) {
    lowerMap.set(entry.path.toLowerCase(), entry);
  }
  const record = { file, entries: index.entries, lowerMap };
  zipCache.set(key, record);
  while (zipCache.size > MAX_SW_MEMORY_ZIPS) {
    const oldestKey = zipCache.keys().next().value;
    zipCache.delete(oldestKey);
  }
  return record;
}

function parseRangeHeader(rangeHeader, totalSize) {
  if (!rangeHeader || !rangeHeader.startsWith('bytes=')) return null;
  const spec = rangeHeader.slice(6).split(',')[0].trim();
  const dashIdx = spec.indexOf('-');
  if (dashIdx === -1) return null;

  const startStr = spec.slice(0, dashIdx).trim();
  const endStr = spec.slice(dashIdx + 1).trim();

  let start;
  let end;
  if (startStr === '') {
    const suffix = Number.parseInt(endStr, 10);
    if (Number.isNaN(suffix) || suffix <= 0) return null;
    start = Math.max(0, totalSize - suffix);
    end = totalSize - 1;
  } else {
    start = Number.parseInt(startStr, 10);
    end = endStr === '' ? totalSize - 1 : Number.parseInt(endStr, 10);
  }

  if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= totalSize) {
    return { invalid: true };
  }
  end = Math.min(end, totalSize - 1);
  if (end < start) return { invalid: true };
  return { start, end };
}

async function handlePreviewRequest(request, key, rawEntryPath) {
  const loaded = await getLoadedZip(key);
  if (!loaded) {
    return new Response('Gói ZIP không còn trong bộ nhớ đệm. Hãy mở lại từ Google Drive.', {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  let decodedPath = rawEntryPath;
  try {
    decodedPath = decodeURIComponent(rawEntryPath);
  } catch {
    // keep raw if malformed percent encoding
  }
  const cleanPath = normalizeZipPath(decodedPath);

  const entry =
    loaded.entries.get(cleanPath) ||
    loaded.lowerMap.get(cleanPath.toLowerCase()) ||
    loaded.entries.get(`${cleanPath}/index.html`) ||
    loaded.lowerMap.get(`${cleanPath.toLowerCase()}/index.html`);

  if (!entry) {
    return new Response(`File not found in ZIP: ${cleanPath}`, {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8' },
    });
  }

  const contentType = getMimeType(entry.path);
  const totalSize = entry.uncompressedSize;
  const rangeHeader = request.headers.get('range');

  if (rangeHeader && totalSize > 0) {
    const parsed = parseRangeHeader(rangeHeader, totalSize);
    if (parsed && parsed.invalid) {
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${totalSize}` },
      });
    }
    if (parsed) {
      let chunkBlob;
      if (entry.compressionMethod === 0) {
        chunkBlob = await readEntrySlice(loaded.file, entry, parsed.start, parsed.end);
      } else {
        const extracted = await getOrCreateExtractedFile(key, entry.path, () =>
          readEntryStream(loaded.file, entry),
        );
        chunkBlob = extracted.slice(parsed.start, parsed.end + 1);
      }
      return new Response(chunkBlob, {
        status: 206,
        headers: {
          'Content-Type': contentType,
          'Content-Range': `bytes ${parsed.start}-${parsed.end}/${totalSize}`,
          'Content-Length': String(parsed.end - parsed.start + 1),
          'Accept-Ranges': 'bytes',
          'Cache-Control': 'no-store',
        },
      });
    }
  }

  const stream = await readEntryStream(loaded.file, entry);
  if (contentType.startsWith('text/html')) {
    const rawHtml = await new Response(stream).text();
    const patchedBytes = new TextEncoder().encode(injectAutoplayGateHtml(rawHtml));
    return new Response(patchedBytes, {
      status: 200,
      headers: {
        'Content-Type': contentType,
        'Content-Length': String(patchedBytes.byteLength),
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      },
    });
  }

  const headers = {
    'Content-Type': contentType,
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'no-store',
  };
  if (totalSize >= 0) {
    headers['Content-Length'] = String(totalSize);
  }
  return new Response(stream, { status: 200, headers });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin) return;

  const scopePath = new URL(self.registration.scope).pathname;
  const previewPrefix = `${scopePath}preview/`;

  if (url.pathname.startsWith(previewPrefix)) {
    const rest = url.pathname.slice(previewPrefix.length);
    const slashIdx = rest.indexOf('/');
    if (slashIdx > 0) {
      const key = rest.slice(0, slashIdx);
      const entryPath = rest.slice(slashIdx + 1);
      event.respondWith(handlePreviewRequest(event.request, key, entryPath));
      return;
    }
  }

  // Cache-first (Stale-While-Revalidate) for viewer shell files so opening a tab is instant (~5ms)
  // even when GitHub Pages is slow or temporarily unreachable.
  // Never intercept version.json or DriveStoryViewer-Team.zip.
  if (event.request.method === 'GET' && url.pathname.startsWith(scopePath)) {
    const relPath = url.pathname.slice(scopePath.length);
    const isNavigate = event.request.mode === 'navigate';
    if (!isNavigate && !SHELL_PATH_SET.has(relPath)) {
      return;
    }

    const cacheKeyUrl = isNavigate
      ? new URL('index.html', self.registration.scope).href
      : `${url.origin}${url.pathname}`;

    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => {
        const cached =
          (await cache.match(cacheKeyUrl)) ||
          (isNavigate ? await cache.match(self.registration.scope) : null);

        const networkUpdate = fetch(cacheKeyUrl, { cache: 'no-cache' })
          .then((res) => {
            if (res && res.ok && res.type === 'basic') {
              cache.put(cacheKeyUrl, res.clone()).catch(() => {});
            }
            return res;
          })
          .catch(() => null);

        if (cached) {
          event.waitUntil(networkUpdate);
          return cached;
        }

        const fresh = await networkUpdate;
        if (fresh) return fresh;
        return new Response('Không thể tải giao diện Viewer. Hãy kiểm tra mạng rồi tải lại trang.', {
          status: 503,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        });
      }),
    );
  }
});
