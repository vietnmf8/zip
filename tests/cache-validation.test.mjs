import test from 'node:test';
import assert from 'node:assert/strict';

import { isDriveCacheValid } from '../viewer/cache-check.js';
import { parseContentRangeTotal } from '../extension/drive-download.js';

test('parseContentRangeTotal extracts total byte size from Content-Range header', () => {
  assert.equal(parseContentRangeTotal('bytes 0-0/54982112'), 54982112);
  assert.equal(parseContentRangeTotal('bytes 0-1023/2048'), 2048);
  assert.equal(parseContentRangeTotal('bytes */12345'), 12345);
  assert.equal(parseContentRangeTotal('bytes 0-0/*'), 0);
  assert.equal(parseContentRangeTotal(''), 0);
  assert.equal(parseContentRangeTotal(null), 0);
});

test('isDriveCacheValid returns true when etag, lastModified, size, and driveHint all match', () => {
  const cached = {
    size: 52500000,
    etag: '"abc123"',
    lastModified: 'Wed, 09 Dec 2026 09:32:00 GMT',
    driveHint: '16:32',
  };
  const remote = {
    remoteSize: 52500000,
    etag: '"abc123"',
    lastModified: 'Wed, 09 Dec 2026 09:32:00 GMT',
  };
  assert.equal(isDriveCacheValid(cached, remote, '16:32'), true);
});

test('isDriveCacheValid returns false when colleague overwrites ZIP (changed etag, lastModified, size, or driveHint)', () => {
  const cached = {
    size: 52500000,
    etag: '"v1"',
    lastModified: 'Wed, 09 Dec 2026 09:32:00 GMT',
    driveHint: '16:32',
  };

  // Same size, different ETag -> must re-download
  assert.equal(
    isDriveCacheValid(cached, { remoteSize: 52500000, etag: '"v2"', lastModified: cached.lastModified }, '16:32'),
    false,
  );

  // Same size, different Last-Modified -> must re-download
  assert.equal(
    isDriveCacheValid(cached, { remoteSize: 52500000, etag: '"v1"', lastModified: 'Wed, 09 Dec 2026 12:15:00 GMT' }, '16:32'),
    false,
  );

  // Different byte size -> must re-download
  assert.equal(
    isDriveCacheValid(cached, { remoteSize: 52500128, etag: '"v1"', lastModified: cached.lastModified }, '16:32'),
    false,
  );

  // Drive UI modified timestamp hint changed -> must re-download
  assert.equal(
    isDriveCacheValid(cached, { remoteSize: 52500000, etag: '"v1"', lastModified: cached.lastModified }, '19:20'),
    false,
  );
});

test('isDriveCacheValid fails safe (returns false) when remote metadata is missing, empty, or cached entry lacks validator', () => {
  const cached = { size: 52500000, etag: '"v1"', lastModified: 'Wed, 09 Dec 2026 09:32:00 GMT' };

  assert.equal(isDriveCacheValid(null, { remoteSize: 52500000, etag: '"v1"' }), false);
  assert.equal(isDriveCacheValid(cached, null), false);
  assert.equal(isDriveCacheValid(cached, { remoteSize: 0, etag: '', lastModified: '' }), false);

  // Old cached entry created before v1.0.7 (has no etag/lastModified) -> auto-refresh
  const legacyCached = { size: 52500000 };
  assert.equal(isDriveCacheValid(legacyCached, { remoteSize: 52500000, etag: '"v1"' }), false);
  assert.equal(
    isDriveCacheValid(legacyCached, { remoteSize: 52500000, lastModified: 'Wed, 09 Dec 2026 09:32:00 GMT' }),
    false,
  );
});
