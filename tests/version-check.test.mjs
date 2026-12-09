import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { compareVersions, isNewerVersion, getUpdateUiState } from '../extension/version.js';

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
  assert.match(versionInfo.downloadUrl, /^https:\/\/(?:vietnmf8\.github\.io\/zip|github\.com\/vietnmf8\/zip)\//);
});

test('getUpdateUiState distinguishes up-to-date, need-run-bat, premature reload warning, and ready-to-reload', () => {
  // 1. Up to date
  assert.deepEqual(
    getUpdateUiState({ localVersion: '1.0.9', diskVersion: '1.0.9', remoteVersion: '1.0.9' }),
    { state: 'up-to-date', targetVersion: '1.0.9', warnNotUpdatedYet: false },
  );

  // 2. Remote newer, Cap-nhat.bat not run yet
  assert.deepEqual(
    getUpdateUiState({ localVersion: '1.0.8', diskVersion: '1.0.8', remoteVersion: '1.0.9' }),
    { state: 'need-run-bat', targetVersion: '1.0.9', warnNotUpdatedYet: false },
  );

  // 3. User clicked Reload before running Cap-nhat.bat -> shows gentle reminder
  assert.deepEqual(
    getUpdateUiState({
      localVersion: '1.0.8',
      diskVersion: '1.0.8',
      remoteVersion: '1.0.9',
      lastReloadAttemptVersion: '1.0.8',
    }),
    { state: 'need-run-bat', targetVersion: '1.0.9', warnNotUpdatedYet: true },
  );

  // 4. Cap-nhat.bat finished -> diskVersion > localVersion -> ready to reload!
  assert.deepEqual(
    getUpdateUiState({
      localVersion: '1.0.8',
      diskVersion: '1.0.9',
      remoteVersion: '1.0.9',
      lastReloadAttemptVersion: '1.0.8',
    }),
    { state: 'ready-to-reload', targetVersion: '1.0.9', warnNotUpdatedYet: false },
  );
});
