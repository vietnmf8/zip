import test from 'node:test';
import assert from 'node:assert/strict';

import {
  buildDriveDownloadUrl,
  extractConfirmDownloadUrl,
  extractDriveFileIdFromUrl,
  extractAuthUserFromUrl,
  isZipMagicBytes,
  uint8ArrayToBase64,
} from '../extension/drive-download.js';

test('buildDriveDownloadUrl includes fileId, confirm=t, and authuser', () => {
  const url = buildDriveDownloadUrl('1AbCdEfGhIjKlMnOpQrStUvWxYz', '2');
  const parsed = new URL(url);
  assert.equal(parsed.origin, 'https://drive.usercontent.google.com');
  assert.equal(parsed.pathname, '/download');
  assert.equal(parsed.searchParams.get('id'), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(parsed.searchParams.get('export'), 'download');
  assert.equal(parsed.searchParams.get('confirm'), 't');
  assert.equal(parsed.searchParams.get('authuser'), '2');
});

test('extractConfirmDownloadUrl parses Google Drive >100MB virus-scan form', () => {
  const html = `
    <!DOCTYPE html>
    <html><body>
      <form id="download-form" action="https://drive.usercontent.google.com/download" method="get">
        <input type="hidden" name="id" value="1m66QMlkmeiUvjStZJw0SOpszUu3litXZ">
        <input type="hidden" name="export" value="download">
        <input type="hidden" name="confirm" value="t">
        <input type="hidden" name="uuid" value="a1b2c3d4-e5f6-7890-abcd-ef1234567890">
        <input type="hidden" name="at" value="AKSUxG_token_123">
        <input type="submit" value="Download anyway">
      </form>
    </body></html>
  `;
  const nextUrl = extractConfirmDownloadUrl(html, 'https://drive.usercontent.google.com/download', '1');
  assert.ok(nextUrl);
  const parsed = new URL(nextUrl);
  assert.equal(parsed.searchParams.get('id'), '1m66QMlkmeiUvjStZJw0SOpszUu3litXZ');
  assert.equal(parsed.searchParams.get('confirm'), 't');
  assert.equal(parsed.searchParams.get('uuid'), 'a1b2c3d4-e5f6-7890-abcd-ef1234567890');
  assert.equal(parsed.searchParams.get('at'), 'AKSUxG_token_123');
  assert.equal(parsed.searchParams.get('authuser'), '1');
});

test('extractConfirmDownloadUrl returns null for login/access-denied pages', () => {
  const html = '<html><body><h1>Sign in to continue to Google Drive</h1></body></html>';
  assert.equal(extractConfirmDownloadUrl(html, 'https://drive.google.com/uc'), null);
});

test('extractDriveFileIdFromUrl and extractAuthUserFromUrl parse Drive URLs', () => {
  assert.equal(
    extractDriveFileIdFromUrl('https://drive.google.com/file/d/1XyZ_12345-abcDE/view?usp=sharing'),
    '1XyZ_12345-abcDE',
  );
  assert.equal(
    extractDriveFileIdFromUrl('https://drive.google.com/open?id=1AbC9876543210'),
    '1AbC9876543210',
  );
  assert.equal(
    extractDriveFileIdFromUrl('https://drive.google.com/drive/u/0/folders/1folderId'),
    null,
  );
  assert.equal(
    extractAuthUserFromUrl('https://drive.google.com/drive/u/2/folders/1folderId'),
    '2',
  );
  assert.equal(
    extractAuthUserFromUrl('https://drive.google.com/file/d/1abc/view?authuser=3'),
    '3',
  );
  assert.equal(extractAuthUserFromUrl('https://drive.google.com/drive/my-drive'), '0');
});

test('isZipMagicBytes and uint8ArrayToBase64 work accurately', () => {
  assert.equal(isZipMagicBytes(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14])), true);
  assert.equal(isZipMagicBytes(new Uint8Array([0x3c, 0x21, 0x64, 0x6f])), false);

  const big = new Uint8Array(120000);
  for (let i = 0; i < big.length; i += 1) big[i] = i & 0xff;
  const b64 = uint8ArrayToBase64(big);
  const decoded = Buffer.from(b64, 'base64');
  assert.equal(decoded.length, big.length);
  assert.equal(decoded[0], 0);
  assert.equal(decoded[119999], 119999 & 0xff);
});
