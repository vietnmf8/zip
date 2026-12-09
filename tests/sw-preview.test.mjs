import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

function createStorylineFixtureZip() {
  const dir = mkdtempSync(join(tmpdir(), 'dsv-sw-'));
  const zipPath = join(dir, 'storyline.zip');
  const script = `
import sys, zipfile
zip_path = sys.argv[1]
with zipfile.ZipFile(zip_path, 'w') as zf:
    zf.writestr('story.html', '<!doctype html><script src="html5/data/js/data.js"></script><h1>Bài 3</h1>', compress_type=zipfile.ZIP_DEFLATED)
    zf.writestr('html5/data/js/data.js', 'window.COURSE_TITLE = "Bồi dưỡng chuyên môn";', compress_type=zipfile.ZIP_DEFLATED)
    zf.writestr('story_content/tài liệu.txt', 'Nội dung tiếng Việt UTF-8', compress_type=zipfile.ZIP_DEFLATED)
    zf.writestr('story_content/clip.mp4', bytes(range(256)) * 4, compress_type=zipfile.ZIP_STORED)
    zf.writestr('story_content/compressed-audio.mp3', b'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' * 10, compress_type=zipfile.ZIP_DEFLATED)
`;
  try {
    execFileSync('python', ['-c', script, zipPath], { stdio: 'pipe' });
    return new Blob([readFileSync(zipPath)], { type: 'application/zip' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function createMockOpfs(initialFiles = {}) {
  const rootMap = new Map();

  function makeFileHandle(map, name) {
    return {
      async getFile() {
        const blob = map.get(name);
        if (!blob) throw new Error('NotFoundError');
        return blob;
      },
      async createWritable() {
        const chunks = [];
        return new WritableStream({
          write(chunk) {
            chunks.push(chunk);
          },
          close() {
            map.set(name, new Blob(chunks));
          },
        });
      },
    };
  }

  function makeDirHandle(map) {
    return {
      async getDirectoryHandle(name, { create = false } = {}) {
        if (!map.has(name)) {
          if (!create) throw new Error('NotFoundError');
          map.set(name, new Map());
        }
        return makeDirHandle(map.get(name));
      },
      async getFileHandle(name, { create = false } = {}) {
        if (!map.has(name) && !create) throw new Error('NotFoundError');
        return makeFileHandle(map, name);
      },
      async removeEntry(name) {
        map.delete(name);
      },
    };
  }

  for (const [dirName, files] of Object.entries(initialFiles)) {
    const sub = new Map();
    for (const [fName, blob] of Object.entries(files)) {
      sub.set(fName, blob);
    }
    rootMap.set(dirName, sub);
  }

  return makeDirHandle(rootMap);
}

test('Service Worker serves preview HTML, UTF-8 Vietnamese path, and 206 Partial Content for STORE and DEFLATE', async () => {
  const zipBlob = createStorylineFixtureZip();
  const opfsRoot = createMockOpfs({
    'dsv-zips': {
      'drive_test123.zip': zipBlob,
    },
  });

  const listeners = new Map();
  globalThis.self = {
    location: new URL('https://team.github.io/drive-story-viewer/sw.js'),
    registration: { scope: 'https://team.github.io/drive-story-viewer/' },
    skipWaiting: async () => {},
    clients: { claim: async () => {} },
    addEventListener(type, fn) {
      listeners.set(type, fn);
    },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      storage: {
        getDirectory: async () => opfsRoot,
      },
    },
  });

  await import('../viewer/sw.js');
  const onFetch = listeners.get('fetch');
  assert.ok(onFetch, 'SW should register fetch listener');

  async function dispatchFetch(url, headers = {}) {
    let responsePromise = null;
    onFetch({
      request: new Request(url, { headers }),
      respondWith(p) {
        responsePromise = p;
      },
    });
    assert.ok(responsePromise, `SW did not intercept ${url}`);
    return await responsePromise;
  }

  // 1. Subpath HTML serve
  const htmlRes = await dispatchFetch(
    'https://team.github.io/drive-story-viewer/preview/drive_test123/story.html',
  );
  assert.equal(htmlRes.status, 200);
  assert.equal(htmlRes.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.match(await htmlRes.text(), /Bài 3/);

  // 2. Relative JS serve
  const jsRes = await dispatchFetch(
    'https://team.github.io/drive-story-viewer/preview/drive_test123/html5/data/js/data.js',
  );
  assert.equal(jsRes.status, 200);
  assert.match(await jsRes.text(), /Bồi dưỡng chuyên môn/);

  // 3. URL-encoded Vietnamese path with space
  const vnRes = await dispatchFetch(
    'https://team.github.io/drive-story-viewer/preview/drive_test123/story_content/t%C3%A0i%20li%E1%BB%87u.txt',
  );
  assert.equal(vnRes.status, 200);
  assert.equal(await vnRes.text(), 'Nội dung tiếng Việt UTF-8');

  // 4. 206 Partial Content on STORE mp4
  const rangeStoreRes = await dispatchFetch(
    'https://team.github.io/drive-story-viewer/preview/drive_test123/story_content/clip.mp4',
    { Range: 'bytes=10-19' },
  );
  assert.equal(rangeStoreRes.status, 206);
  assert.equal(rangeStoreRes.headers.get('content-type'), 'video/mp4');
  assert.equal(rangeStoreRes.headers.get('content-range'), 'bytes 10-19/1024');
  const storeBuf = new Uint8Array(await rangeStoreRes.arrayBuffer());
  assert.deepEqual(Array.from(storeBuf), [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);

  // 5. 206 Partial Content on DEFLATE mp3 (decompress-once to OPFS + slice)
  const rangeDeflateRes = await dispatchFetch(
    'https://team.github.io/drive-story-viewer/preview/drive_test123/story_content/compressed-audio.mp3',
    { Range: 'bytes=0-9' },
  );
  assert.equal(rangeDeflateRes.status, 206);
  assert.equal(rangeDeflateRes.headers.get('content-type'), 'audio/mpeg');
  assert.equal(await rangeDeflateRes.text(), 'ABCDEFGHIJ');

  // 6. 404 on missing file
  const notFoundRes = await dispatchFetch(
    'https://team.github.io/drive-story-viewer/preview/drive_test123/does-not-exist.js',
  );
  assert.equal(notFoundRes.status, 404);
});
