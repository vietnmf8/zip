// Semver comparison and remote update check helper for Drive Story Viewer.

export const VERSION_CHECK_URL = 'https://vietnmf8.github.io/zip/version.json';
export const DEFAULT_DOWNLOAD_URL = 'https://github.com/vietnmf8/zip/archive/refs/heads/main.zip';

export function compareVersions(a, b) {
  const pa = String(a || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const pb = String(b || '')
    .replace(/^v/i, '')
    .split('.')
    .map((n) => Number.parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

export function isNewerVersion(remoteVersion, localVersion) {
  if (!remoteVersion || !localVersion) return false;
  return compareVersions(remoteVersion, localVersion) > 0;
}

export function getUpdateUiState({
  localVersion,
  diskVersion = '',
  remoteVersion = '',
  lastReloadAttemptVersion = '',
} = {}) {
  if (isNewerVersion(diskVersion, localVersion)) {
    return {
      state: 'ready-to-reload',
      targetVersion: diskVersion,
      warnNotUpdatedYet: false,
    };
  }
  if (isNewerVersion(remoteVersion, localVersion)) {
    return {
      state: 'need-run-bat',
      targetVersion: remoteVersion,
      warnNotUpdatedYet: Boolean(
        lastReloadAttemptVersion && String(lastReloadAttemptVersion) === String(localVersion),
      ),
    };
  }
  return {
    state: 'up-to-date',
    targetVersion: localVersion || '',
    warnNotUpdatedYet: false,
  };
}

export async function fetchLatestVersionInfo() {
  const res = await fetch(`${VERSION_CHECK_URL}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const data = await res.json();
  return {
    version: String(data.version || '').trim(),
    downloadUrl: data.downloadUrl || DEFAULT_DOWNLOAD_URL,
    notes: data.notes || '',
  };
}
