import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { compareVersions, isNewerVersion } from '../extension/version.js';

test('compareVersions and isNewerVersion handle semver accurately', () => {
  assert.equal(compareVersions('1.0.3', '1.0.2'), 1);
  assert.equal(compareVersions('1.1.0', '1.0.9'), 1);
  assert.equal(compareVersions('2.0.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.0.3', '1.0.3'), 0);
  assert.equal(compareVersions('1.0.2', '1.0.3'), -1);

  assert.equal(isNewerVersion('1.0.4', '1.0.3'), true);
  assert.equal(isNewerVersion('1.0.3', '1.0.3'), false);
  assert.equal(isNewerVersion('1.0.2', '1.0.3'), false);
  assert.equal(isNewerVersion('', '1.0.3'), false);
});

test('viewer/version.json matches extension/manifest.json version', () => {
  const manifest = JSON.parse(
    readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'),
  );
  const versionInfo = JSON.parse(
    readFileSync(new URL('../viewer/version.json', import.meta.url), 'utf8'),
  );
  assert.equal(versionInfo.version, manifest.version);
  assert.match(versionInfo.downloadUrl, /^https:\/\/github\.com\/vietnmf8\/zip\//);
});
