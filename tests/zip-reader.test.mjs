import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  parseZipIndex,
  readEntryBytes,
  readEntrySlice,
  detectEntryHtml,
  getMimeType,
  normalizeZipPath,
} from '../viewer/zip-reader.js';

function createZipBlob(filesSpec) {
  const dir = mkdtempSync(join(tmpdir(), 'dsv-test-'));
  const zipPath = join(dir, 'sample.zip');
  const script = `
import json, sys, zipfile, base64
zip_path = sys.argv[1]
specs = json.loads(sys.argv[2])
with zipfile.ZipFile(zip_path, 'w') as zf:
    for item in specs:
        comp = zipfile.ZIP_STORED if item.get('stored') else zipfile.ZIP_DEFLATED
        data = base64.b64decode(item['b64'])
        zf.writestr(item['name'], data, compress_type=comp)
`;
  const payload = JSON.stringify(
    filesSpec.map((f) => ({
      name: f.name,
      stored: Boolean(f.stored),
      b64: Buffer.from(f.content).toString('base64'),
    })),
  );
  try {
    execFileSync('python', ['-c', script, zipPath, payload], { stdio: 'pipe' });
    const buf = readFileSync(zipPath);
    return new Blob([buf], { type: 'application/zip' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('parseZipIndex reads STORE and DEFLATE entries including UTF-8 Vietnamese names', async () => {
  const mp4Bytes = Buffer.from('0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz');
  const blob = createZipBlob([
    { name: 'story.html', content: '<!doctype html><h1>Bài 3</h1>' },
    { name: 'index_lms.html', content: '<!doctype html><h1>LMS</h1>' },
    { name: 'analytics-frame.html', content: '<!doctype html>' },
    { name: 'story_content/clip.mp4', content: mp4Bytes, stored: true },
    { name: 'story_content/bài-học.txt', content: 'Xin chào giáo viên Việt Nam!' },
  ]);

  const index = await parseZipIndex(blob);
  assert.equal(index.list.length, 5);
  assert.ok(index.entries.has('story.html'));
  assert.ok(index.entries.has('story_content/clip.mp4'));
  assert.ok(index.entries.has('story_content/bài-học.txt'));

  const htmlBytes = await readEntryBytes(blob, index.entries.get('story.html'));
  assert.equal(new TextDecoder().decode(htmlBytes), '<!doctype html><h1>Bài 3</h1>');

  const vnBytes = await readEntryBytes(blob, index.entries.get('story_content/bài-học.txt'));
  assert.equal(new TextDecoder().decode(vnBytes), 'Xin chào giáo viên Việt Nam!');

  const videoEntry = index.entries.get('story_content/clip.mp4');
  assert.equal(videoEntry.compressionMethod, 0);
  const sliceBlob = await readEntrySlice(blob, videoEntry, 10, 19);
  assert.equal(await sliceBlob.text(), 'ABCDEFGHIJ');
});

test('detectEntryHtml prioritizes story.html, Rise scormcontent/index.html, index.html, and supports wrapper folders', () => {
  const storyline = detectEntryHtml([
    { path: 'analytics-frame.html' },
    { path: 'index_lms.html' },
    { path: 'story.html' },
    { path: 'html5/data/js/data.js' },
  ]);
  assert.equal(storyline.primary, 'story.html');
  assert.deepEqual(storyline.candidates, ['story.html', 'index_lms.html']);

  const wrapped = detectEntryHtml([
    { path: 'Bài 3/html5/data.js' },
    { path: 'Bài 3/index_lms.html' },
    { path: 'Bài 3/story.html' },
    { path: '__MACOSX/Bài 3/._story.html' },
  ]);
  assert.equal(wrapped.primary, 'Bài 3/story.html');
  assert.ok(!wrapped.candidates.some((p) => p.startsWith('__MACOSX/')));

  const rise = detectEntryHtml([
    { path: 'imsmanifest.xml' },
    { path: 'scormdriver/indexAPI.html' },
    { path: 'scormcontent/index.html' },
    { path: 'scormdriver/goodbye.html' },
  ]);
  assert.equal(rise.primary, 'scormcontent/index.html');

  const generic = detectEntryHtml([
    { path: 'course/sub/page.html' },
    { path: 'course/index.html' },
  ]);
  assert.equal(generic.primary, 'course/index.html');
});

test('normalizeZipPath normalizes slashes and strips leading prefixes', () => {
  assert.equal(normalizeZipPath('html5\\data\\js\\data.js'), 'html5/data/js/data.js');
  assert.equal(normalizeZipPath('./story.html'), 'story.html');
  assert.equal(normalizeZipPath('/story.html'), 'story.html');
});

test('getMimeType resolves common Storyline/Rise web and media types', () => {
  assert.equal(getMimeType('story.html'), 'text/html; charset=utf-8');
  assert.equal(getMimeType('html5/lib/scripts/app.min.js'), 'application/javascript; charset=utf-8');
  assert.equal(getMimeType('story_content/video.MP4'), 'video/mp4');
  assert.equal(getMimeType('story_content/audio.mp3'), 'audio/mpeg');
  assert.equal(getMimeType('mobile/icon.svg'), 'image/svg+xml');
  assert.equal(getMimeType('fonts/inter.woff2'), 'font/woff2');
  assert.equal(getMimeType('unknown.xyz'), 'application/octet-stream');
});

test('parseZipIndex rejects non-ZIP buffers cleanly', async () => {
  const htmlErr = new Blob(['<html><body>Access denied</body></html>'], { type: 'text/html' });
  await assert.rejects(() => parseZipIndex(htmlErr), /ZIP/i);
});
