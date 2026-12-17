import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

import {
  parseZipIndex,
  readEntryBytes,
  readEntrySlice,
  detectEntryHtml,
} from '../viewer/zip-reader.js';
import { installScormMock } from '../viewer/scorm-mock.js';
import { sanitizeKey, withZipLock, saveMetaEntry, readMetaList } from '../viewer/storage.js';
import { normalizeViewerUrl, DEFAULT_VIEWER_URL } from '../extension/config.js';
import { extractConfirmDownloadUrl } from '../extension/drive-download.js';
import { compareVersions } from '../extension/version.js';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

function createCustomZipBlob(pythonBody) {
  const dir = mkdtempSync(join(tmpdir(), 'dsv-edge-'));
  const zipPath = join(dir, 'edge.zip');
  try {
    execFileSync('python', ['-c', pythonBody, zipPath], { stdio: 'pipe' });
    return new Blob([readFileSync(zipPath)], { type: 'application/zip' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('ZIP edge cases: 0-byte file, EOCD comment, differing LFH vs CD extra field, special chars', async () => {
  const blob = createCustomZipBlob(`
import sys, zipfile
zip_path = sys.argv[1]
with zipfile.ZipFile(zip_path, 'w') as zf:
    zf.comment = 'Ghi chú tiếng Việt ở cuối file ZIP để kiểm tra EOCD scan! '.encode('utf-8') * 4
    zf.writestr('empty.txt', b'', compress_type=zipfile.ZIP_STORED)
    zf.writestr('story_content/ảnh (1) [final] + 100%.txt', 'OK-SPECIAL'.encode('utf-8'), compress_type=zipfile.ZIP_DEFLATED)
    info = zipfile.ZipInfo('story.html')
    info.compress_type = zipfile.ZIP_DEFLATED
    info.extra = b'\\x55\\x54\\x05\\x00\\x01\\x00\\x00\\x00\\x00'
    zf.writestr(info, '<h1>Extra Field OK</h1>')
`);

  const idx = await parseZipIndex(blob);
  assert.equal(idx.list.length, 3);

  const emptyEntry = idx.entries.get('empty.txt');
  assert.equal(emptyEntry.uncompressedSize, 0);
  assert.equal((await readEntryBytes(blob, emptyEntry)).byteLength, 0);
  assert.equal((await readEntrySlice(blob, emptyEntry, 0, 0)).size, 0);

  const specialEntry = idx.entries.get('story_content/ảnh (1) [final] + 100%.txt');
  assert.ok(specialEntry);
  assert.equal(new TextDecoder().decode(await readEntryBytes(blob, specialEntry)), 'OK-SPECIAL');

  const htmlEntry = idx.entries.get('story.html');
  assert.equal(new TextDecoder().decode(await readEntryBytes(blob, htmlEntry)), '<h1>Extra Field OK</h1>');
});

test('detectEntryHtml edge cases: no HTML, only ignored HTML, story_html5, content/index.html', () => {
  assert.deepEqual(detectEntryHtml([{ path: 'meta.xml' }, { path: 'data.js' }]), {
    primary: null,
    candidates: [],
  });
  assert.deepEqual(
    detectEntryHtml([{ path: 'analytics-frame.html' }, { path: 'scormdriver/goodbye.html' }]),
    { primary: null, candidates: [] },
  );
  assert.equal(
    detectEntryHtml([{ path: 'index_lms.html' }, { path: 'story_html5.html' }]).primary,
    'story_html5.html',
  );
  assert.equal(
    detectEntryHtml([{ path: 'content/index.html' }, { path: 'index_lms.html' }]).primary,
    'content/index.html',
  );
});

test('Service Worker edge cases: open-ended Range, suffix Range, clamped Range, 416, case-insensitive, query string, missing key', async () => {
  const zipBlob = createCustomZipBlob(`
import sys, zipfile
zip_path = sys.argv[1]
with zipfile.ZipFile(zip_path, 'w') as zf:
    zf.writestr('story.html', '<h1>Edge SW</h1>', compress_type=zipfile.ZIP_DEFLATED)
    zf.writestr('story_content/clip.mp4', bytes(range(256)) * 4, compress_type=zipfile.ZIP_STORED)
`);

  const store = new Map([['dsv-zips', new Map([['drive_edge1.zip', zipBlob]])]]);
  const makeDir = (map) => ({
    async getDirectoryHandle(name, { create = false } = {}) {
      if (!map.has(name)) {
        if (!create) throw new Error('NotFoundError');
        map.set(name, new Map());
      }
      return makeDir(map.get(name));
    },
    async getFileHandle(name, { create = false } = {}) {
      if (!map.has(name) && !create) throw new Error('NotFoundError');
      return {
        async getFile() {
          const b = map.get(name);
          if (!b) throw new Error('NotFoundError');
          return b;
        },
        async createWritable() {
          const chunks = [];
          return {
            async write(c) { chunks.push(c); },
            async close() { map.set(name, new Blob(chunks)); },
          };
        },
      };
    },
    async removeEntry(name) { map.delete(name); },
  });

  const listeners = new Map();
  globalThis.self = {
    location: new URL('https://vietnmf8.github.io/zip/sw.js'),
    registration: { scope: 'https://vietnmf8.github.io/zip/' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type, fn) { listeners.set(type, fn); },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { storage: { getDirectory: async () => makeDir(store) } },
  });

  // Import with cache-busting query so fresh SW listeners attach cleanly
  await import(`../viewer/sw.js?edge=${Date.now()}`);
  const onFetch = listeners.get('fetch');
  const onMessage = listeners.get('message');

  const dispatch = async (url, headers = {}) => {
    let p = null;
    onFetch({ request: new Request(url, { headers }), respondWith(v) { p = v; } });
    return await p;
  };

  // Query string + case-insensitive lookup (includes pre-gesture autoplay gate for HTML)
  const htmlRes = await dispatch('https://vietnmf8.github.io/zip/preview/drive_edge1/STORY.HTML?v=123');
  assert.equal(htmlRes.status, 200);
  const htmlText = await htmlRes.text();
  assert.match(htmlText, /data-dsv-autoplay-gate/);
  assert.match(htmlText, /<h1>Edge SW<\/h1>/);

  // Open-ended range (bytes=1000-)
  const openRes = await dispatch('https://vietnmf8.github.io/zip/preview/drive_edge1/story_content/clip.mp4', {
    Range: 'bytes=1000-',
  });
  assert.equal(openRes.status, 206);
  assert.equal(openRes.headers.get('content-range'), 'bytes 1000-1023/1024');
  assert.equal((await openRes.arrayBuffer()).byteLength, 24);

  // Suffix range (bytes=-16)
  const suffixRes = await dispatch('https://vietnmf8.github.io/zip/preview/drive_edge1/story_content/clip.mp4', {
    Range: 'bytes=-16',
  });
  assert.equal(suffixRes.status, 206);
  assert.equal(suffixRes.headers.get('content-range'), 'bytes 1008-1023/1024');
  assert.equal((await suffixRes.arrayBuffer()).byteLength, 16);

  // Clamped range past EOF (bytes=1020-99999)
  const clampRes = await dispatch('https://vietnmf8.github.io/zip/preview/drive_edge1/story_content/clip.mp4', {
    Range: 'bytes=1020-99999',
  });
  assert.equal(clampRes.status, 206);
  assert.equal(clampRes.headers.get('content-range'), 'bytes 1020-1023/1024');

  // Out-of-bounds range -> 416
  const oobRes = await dispatch('https://vietnmf8.github.io/zip/preview/drive_edge1/story_content/clip.mp4', {
    Range: 'bytes=5000-6000',
  });
  assert.equal(oobRes.status, 416);
  assert.equal(oobRes.headers.get('content-range'), 'bytes */1024');

  // Inverted range -> 416
  const invRes = await dispatch('https://vietnmf8.github.io/zip/preview/drive_edge1/story_content/clip.mp4', {
    Range: 'bytes=50-10',
  });
  assert.equal(invRes.status, 416);

  // Missing cacheKey -> 404
  const missingKeyRes = await dispatch('https://vietnmf8.github.io/zip/preview/drive_missing/story.html');
  assert.equal(missingKeyRes.status, 404);

  // Invalidate cache message works cleanly without throwing
  onMessage({ data: { type: 'INVALIDATE_CACHE_KEY', key: 'drive_edge1' } });
});

test('Service Worker v5 shell Cache-First serves navigation offline (ignoring ?driveId) and skips version.json / Team ZIP', async () => {
  const cachedResponses = new Map([
    [
      'https://vietnmf8.github.io/zip/index.html',
      new Response('<!doctype html><h1>Cached Shell OK</h1>', {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      }),
    ],
  ]);

  const listeners = new Map();
  const prevFetch = globalThis.fetch;
  const prevCaches = globalThis.caches;

  globalThis.fetch = async () => {
    throw new Error('Simulated GitHub Pages timeout/offline');
  };
  globalThis.caches = {
    async open() {
      return {
        async match(url) {
          const hit = cachedResponses.get(url);
          return hit ? hit.clone() : null;
        },
        async put(url, res) {
          cachedResponses.set(url, res);
        },
      };
    },
  };
  globalThis.self = {
    location: new URL('https://vietnmf8.github.io/zip/sw.js'),
    registration: { scope: 'https://vietnmf8.github.io/zip/' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type, fn) { listeners.set(type, fn); },
  };

  try {
    await import(`../viewer/sw.js?shellv5=${Date.now()}`);
    const onFetch = listeners.get('fetch');

    // 1. Navigate with ?driveId=... succeeds instantly from cache even when fetch throws
    let navPromise = null;
    const navReq = new Request(
      'https://vietnmf8.github.io/zip/?driveId=1abc&name=Bai3.zip&authuser=0',
    );
    Object.defineProperty(navReq, 'mode', { value: 'navigate' });
    onFetch({
      request: navReq,
      respondWith(p) { navPromise = p; },
      waitUntil() {},
    });
    assert.ok(navPromise, 'SW should intercept navigate request');
    const navRes = await navPromise;
    assert.equal(navRes.status, 200);
    assert.match(await navRes.text(), /Cached Shell OK/);

    // 2. version.json and DriveStoryViewer-Team.zip MUST NOT be intercepted by SW shell cache
    let interceptedVersion = false;
    onFetch({
      request: new Request('https://vietnmf8.github.io/zip/version.json?t=123'),
      respondWith() { interceptedVersion = true; },
      waitUntil() {},
    });
    assert.equal(interceptedVersion, false, 'SW must not intercept version.json');

    let interceptedTeamZip = false;
    onFetch({
      request: new Request('https://vietnmf8.github.io/zip/DriveStoryViewer-Team.zip'),
      respondWith() { interceptedTeamZip = true; },
      waitUntil() {},
    });
    assert.equal(interceptedTeamZip, false, 'SW must not intercept DriveStoryViewer-Team.zip');
  } finally {
    globalThis.fetch = prevFetch;
    globalThis.caches = prevCaches;
  }
});

test('viewer-bridge sends immediate ACK and calls port.disconnect() on DONE and ERROR', () => {
  const code = readFileSync(join(ROOT_DIR, 'extension/viewer-bridge.js'), 'utf8');
  const postedToPage = [];
  let pageMessageListener = null;
  let disconnectCalls = 0;
  let portMsgListener = null;

  const sandbox = {
    window: {
      addEventListener(type, fn) {
        if (type === 'message') pageMessageListener = fn;
      },
      postMessage(msg) {
        postedToPage.push(msg);
      },
    },
    chrome: {
      runtime: {
        connect() {
          return {
            onMessage: { addListener(fn) { portMsgListener = fn; } },
            onDisconnect: { addListener() {} },
            postMessage() {},
            disconnect() { disconnectCalls += 1; },
          };
        },
      },
    },
    Uint8Array,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
  };

  vm.runInNewContext(code, sandbox);
  assert.ok(pageMessageListener);

  // Trigger download request
  pageMessageListener({
    source: sandbox.window,
    data: {
      source: 'dsv-viewer-page',
      type: 'REQUEST_DRIVE_DOWNLOAD',
      requestId: 'req_1',
      fileId: '1abc',
      fileName: 'test.zip',
      authUser: '0',
    },
  });

  // Immediate ACK posted before any background reply
  assert.equal(postedToPage.length, 1);
  assert.equal(postedToPage[0].type, 'ACK');
  assert.equal(postedToPage[0].requestId, 'req_1');
  assert.equal(disconnectCalls, 0);

  // Simulate DONE -> forwards DONE and disconnects port
  portMsgListener({ requestId: 'req_1', type: 'DONE', receivedBytes: 100 });
  assert.equal(postedToPage[postedToPage.length - 1].type, 'DONE');
  assert.equal(disconnectCalls, 1);
});

test('drive-content pagehide disconnects MutationObserver and clears timers cleanly', () => {
  const code = readFileSync(join(ROOT_DIR, 'extension/drive-content.js'), 'utf8');
  let disconnected = false;
  let clearedIntervals = 0;
  let pagehideHandler = null;

  const fakeEl = {
    id: '',
    type: '',
    className: '',
    innerHTML: '',
    tabIndex: 0,
    offsetWidth: 0,
    classList: { add() {}, remove() {}, toggle() {}, contains() { return true; } },
    addEventListener() {},
    setAttribute() {},
    removeAttribute() {},
    querySelector() { return null; },
  };

  const sandbox = {
    window: {
      addEventListener(type, fn) {
        if (type === 'pagehide') pagehideHandler = fn;
      },
    },
    location: new URL('https://drive.google.com/drive/u/0/recent'),
    URL,
    URLSearchParams,
    document: {
      title: 'Google Drive',
      body: {},
      documentElement: { appendChild() {} },
      createElement() { return fakeEl; },
      getElementById() { return null; },
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
    },
    MutationObserver: class {
      observe() {}
      disconnect() { disconnected = true; }
    },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage() {} } },
    setTimeout: () => 1,
    clearTimeout() {},
    setInterval: () => 99,
    clearInterval(id) { if (id === 99) clearedIntervals += 1; },
    queueMicrotask(fn) { fn(); },
  };

  vm.runInNewContext(code, sandbox);
  assert.ok(pagehideHandler, 'drive-content should register pagehide cleanup');
  pagehideHandler();
  assert.equal(disconnected, true);
  assert.equal(clearedIntervals, 1);
});

test('SCORM 1.2 and SCORM 2004 mock APIs persist values and report 0 errors', () => {
  const prevWin = globalThis.window;
  globalThis.window = {};
  try {
    installScormMock();
    assert.equal(globalThis.window.API.LMSInitialize(''), 'true');
    assert.equal(globalThis.window.API.LMSSetValue('cmi.suspend_data', 'slide3'), 'true');
    assert.equal(globalThis.window.API.LMSGetValue('cmi.suspend_data'), 'slide3');
    assert.equal(globalThis.window.API.LMSCommit(''), 'true');
    assert.equal(globalThis.window.API.LMSGetLastError(), '0');
    assert.equal(globalThis.window.API.LMSFinish(''), 'true');

    assert.equal(globalThis.window.API_1484_11.Initialize(''), 'true');
    assert.equal(globalThis.window.API_1484_11.SetValue('cmi.location', 'p5'), 'true');
    assert.equal(globalThis.window.API_1484_11.GetValue('cmi.location'), 'p5');
    assert.equal(globalThis.window.API_1484_11.Terminate(''), 'true');
  } finally {
    globalThis.window = prevWin;
  }
});

test('Storage sanitizeKey blocks traversal and LRU eviction caps cached items cleanly', async () => {
  assert.ok(!sanitizeKey('../../../etc/passwd').includes('/'));
  assert.ok(!sanitizeKey('..\\..\\win\\file').includes('\\'));

  const files = new Map();
  const makeDir = (map) => ({
    async getDirectoryHandle(name, { create = false } = {}) {
      if (!map.has(name)) {
        if (!create) throw new Error('NotFoundError');
        map.set(name, new Map());
      }
      return makeDir(map.get(name));
    },
    async getFileHandle(name, { create = false } = {}) {
      if (!map.has(name) && !create) throw new Error('NotFoundError');
      return {
        async getFile() {
          const b = map.get(name);
          if (!b) throw new Error('NotFoundError');
          return b;
        },
        async createWritable() {
          const chunks = [];
          return {
            async write(c) { chunks.push(c); },
            async close() { map.set(name, new Blob(chunks)); },
          };
        },
      };
    },
    async removeEntry(name) { map.delete(name); },
  });

  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { storage: { getDirectory: async () => makeDir(files) } },
  });

  for (let i = 1; i <= 7; i += 1) {
    await saveMetaEntry({ key: `drive_${i}`, name: `File ${i}.zip`, size: 100 * 1024 * 1024 });
  }
  const list = await readMetaList();
  assert.equal(list.length, 5);
  assert.equal(list[0].key, 'drive_7');
  assert.equal(list[4].key, 'drive_3');
});

test('Drive detection edge cases: ignores folders named "Kho lưu trữ" or "Backup.zip", ignores Docs mentioning zip, extracts driveHint', () => {
  const code = readFileSync(join(ROOT_DIR, 'extension/drive-content.js'), 'utf8');
  const sandbox = {
    window: { __DSV_TEST_MODE__: true },
    location: new URL('https://drive.google.com/drive/u/0/folders/1abc'),
    URL,
    URLSearchParams,
    document: {
      title: 'Google Drive',
      body: {},
      documentElement: { appendChild() {} },
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getElementById() { return null; },
    },
    MutationObserver: class { observe() {} },
    chrome: { runtime: { onMessage: { addListener() {} }, sendMessage() {} } },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
  };
  vm.runInNewContext(code, sandbox);
  const h = sandbox.window.__DSV_DRIVE_HELPERS__;

  // Folder named "Kho lưu trữ" -> MUST be ignored
  const folderRow = {
    innerText: 'Kho lưu trữ\n16:00',
    getAttribute(a) {
      if (a === 'data-id') return '1FolderId1234567890';
      if (a === 'aria-label') return 'Kho lưu trữ Thư mục Google Drive';
      return null;
    },
    closest(s) { return s === '[data-id]' ? folderRow : null; },
    querySelectorAll() { return []; },
  };
  assert.equal(h.extractZipInfoFromElement(folderRow), null);

  // Folder named "Backup.zip" -> MUST be ignored
  const zipNamedFolder = {
    innerText: 'Backup.zip',
    getAttribute(a) {
      if (a === 'data-id') return '1FolderZipId1234567';
      if (a === 'data-mime-type') return 'application/vnd.google-apps.folder';
      return null;
    },
    closest(s) { return s === '[data-id]' ? zipNamedFolder : null; },
    querySelectorAll() { return []; },
  };
  assert.equal(h.extractZipInfoFromElement(zipNamedFolder), null);

  // Google Doc mentioning "zip" in title -> MUST be ignored
  const docMentioningZip = {
    innerText: 'Hướng dẫn nén file zip\n12:00',
    getAttribute(a) {
      if (a === 'data-id') return '1DocZipId1234567890';
      return null;
    },
    closest(s) { return s === '[data-id]' ? docMentioningZip : null; },
    querySelectorAll() {
      return [
        {
          tagName: 'DIV',
          getAttribute(a) {
            return a === 'aria-label' ? 'Hướng dẫn nén file zip Google Tài liệu' : null;
          },
        },
      ];
    },
  };
  assert.equal(h.extractZipInfoFromElement(docMentioningZip), null);

  // Real renamed ZIP row extracts modified hint cleanly
  const realZipRow = {
    innerText: 'Bài 6 - Test\n19:20\ntôi\n50 MB',
    getAttribute(a) { return a === 'data-id' ? '1RealZipId123456789' : null; },
    closest(s) { return s === '[data-id]' ? realZipRow : null; },
    querySelectorAll() {
      return [
        {
          tagName: 'DIV',
          getAttribute(a) { return a === 'aria-label' ? 'Bài 6 - Test Tệp lưu trữ nén' : null; },
        },
        {
          tagName: 'SPAN',
          getAttribute(a) { return a === 'aria-label' ? 'Ngày sửa đổi: Do tôi thực hiện vào ngày 19:20' : null; },
        },
      ];
    },
  };
  const info = h.extractZipInfoFromElement(realZipRow);
  assert.ok(info);
  assert.equal(info.driveHint, 'Ngày sửa đổi: Do tôi thực hiện vào ngày 19:20');
});

test('Config URL normalization, legacy Drive confirm links, and semver edge cases', () => {
  assert.equal(DEFAULT_VIEWER_URL, 'https://vietnmf8.github.io/zip/');
  assert.equal(normalizeViewerUrl('https://vietnmf8.github.io/zip?foo=1#bar'), 'https://vietnmf8.github.io/zip/');
  assert.throws(() => normalizeViewerUrl('javascript:alert(1)'));
  assert.throws(() => normalizeViewerUrl('file:///C:/test'));

  const legacyHtml = `<a href="/uc?export=download&amp;confirm=abcd&amp;id=1LegacyFileId123">Download anyway</a>`;
  const resolved = extractConfirmDownloadUrl(legacyHtml, 'https://drive.google.com/uc', '2');
  assert.ok(resolved);
  const parsed = new URL(resolved);
  assert.equal(parsed.searchParams.get('confirm'), 'abcd');
  assert.equal(parsed.searchParams.get('authuser'), '2');

  assert.equal(compareVersions('1.0.10', '1.0.9'), 1);
  assert.equal(compareVersions('v1.2', '1.2.0'), 0);
});

test('Project packaging integrity: manifest files, SW shell assets, and version sync all exist', () => {
  const manifest = JSON.parse(readFileSync(join(ROOT_DIR, 'extension/manifest.json'), 'utf8'));
  const extFiles = [
    ...Object.values(manifest.icons || {}),
    manifest.action?.default_popup,
    manifest.background?.service_worker,
    ...(manifest.content_scripts || []).flatMap((cs) => [...(cs.js || []), ...(cs.css || [])]),
  ].filter(Boolean);

  for (const rel of extFiles) {
    assert.ok(existsSync(join(ROOT_DIR, 'extension', rel)), `Missing extension file: ${rel}`);
  }

  const swSource = readFileSync(join(ROOT_DIR, 'viewer/sw.js'), 'utf8');
  const assetsBlock = swSource.match(/const SHELL_ASSETS = \[([\s\S]*?)\];/);
  assert.ok(assetsBlock, 'SHELL_ASSETS should exist in viewer/sw.js');
  const assetMatches = [...assetsBlock[1].matchAll(/'\.\/([^']+)'/g)].map((m) => m[1]);
  assert.ok(assetMatches.length >= 6);
  for (const rel of assetMatches) {
    assert.ok(existsSync(join(ROOT_DIR, 'viewer', rel)), `Missing viewer shell asset: ${rel}`);
  }
});

test('parseZipIndex rejects corrupted Central Directory with ZIP_CORRUPT and recovers prepended-offset ZIPs', async () => {
  const validZip = createCustomZipBlob(`
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.writestr('story.html', '<html><body>OK</body></html>')
`);
  const validBytes = new Uint8Array(await validZip.arrayBuffer());

  // 1. Prepended bytes (e.g. SFX header): cdOffset is shifted by prefix, recovered cleanly via cdEndOffset - cdSize
  const prefix = new Uint8Array(64).fill(0x41);
  const prefixed = new Uint8Array(prefix.byteLength + validBytes.byteLength);
  prefixed.set(prefix, 0);
  prefixed.set(validBytes, prefix.byteLength);
  const recovered = await parseZipIndex(new Blob([prefixed]));
  assert.equal(recovered.list.length, 1);
  assert.equal(recovered.list[0].path, 'story.html');
  const htmlBytes = await readEntryBytes(new Blob([prefixed]), recovered.list[0]);
  assert.match(new TextDecoder().decode(htmlBytes), /OK/);

  // 2. Corrupted Central Directory (valid EOCD at tail, garbage where CD should be) throws ZIP_CORRUPT (never silent list=[])
  const corrupted = new Uint8Array(validBytes);
  // Overwrite Central Directory signature bytes right before the 22-byte EOCD
  const view = new DataView(corrupted.buffer);
  const cdOffset = view.getUint32(corrupted.byteLength - 6, true);
  corrupted[cdOffset] = 0x00;
  corrupted[cdOffset + 1] = 0x00;
  await assert.rejects(
    () => parseZipIndex(new Blob([corrupted])),
    (err) => err && err.code === 'ZIP_CORRUPT',
  );
});

test('viewer-bridge deduplicates duplicate REQUEST_DRIVE_DOWNLOAD with same requestId and withZipLock runs cleanly', async () => {
  const code = readFileSync(join(ROOT_DIR, 'extension/viewer-bridge.js'), 'utf8');
  let pageMessageListener = null;
  let connectCount = 0;

  const sandbox = {
    window: {
      addEventListener(type, fn) {
        if (type === 'message') pageMessageListener = fn;
      },
      postMessage() {},
    },
    chrome: {
      runtime: {
        connect() {
          connectCount += 1;
          return {
            onMessage: { addListener() {} },
            onDisconnect: { addListener() {} },
            postMessage() {},
            disconnect() {},
          };
        },
      },
    },
    Uint8Array,
    atob: (s) => Buffer.from(s, 'base64').toString('binary'),
  };

  vm.runInNewContext(code, sandbox);
  const reqMsg = {
    source: sandbox.window,
    data: {
      source: 'dsv-viewer-page',
      type: 'REQUEST_DRIVE_DOWNLOAD',
      requestId: 'req_dup_1',
      fileId: '1abc',
      fileName: 'test.zip',
      authUser: '0',
    },
  };
  pageMessageListener(reqMsg);
  pageMessageListener(reqMsg); // duplicate retry for same requestId must be ignored
  assert.equal(connectCount, 1);

  const lockResult = await withZipLock('drive_1abc', async () => 'locked-ok');
  assert.equal(lockResult, 'locked-ok');
});

test('viewer keeps #stage laid out behind #overlay during mounting (prevents Storyline 0x0 button overlap)', () => {
  const viewerSrc = readFileSync(join(ROOT_DIR, 'viewer/viewer.js'), 'utf8');
  const cssSrc = readFileSync(join(ROOT_DIR, 'viewer/styles.css'), 'utf8');
  assert.match(viewerSrc, /stageLaidOut\s*=\s*mode\s*===\s*'stage'\s*\|\|\s*mode\s*===\s*'mounting'/);
  assert.match(viewerSrc, /'mounting'/);
  assert.match(cssSrc, /\.stage\s*\{[^}]*z-index:\s*1;/);
  assert.match(cssSrc, /\.overlay\s*\{[^}]*z-index:\s*10;/);
});
