import { fetchLatestVersionInfo, isNewerVersion, getUpdateUiState } from './version.js';

const versionPill = document.getElementById('version-pill');
const updateBox = document.getElementById('update-box');
const updateTitle = document.getElementById('update-title');
const updateNotes = document.getElementById('update-notes');
const updateSteps = document.getElementById('update-steps');
const warnNote = document.getElementById('warn-note');
const btnReload = document.getElementById('btn-reload');
const upToDateEl = document.getElementById('up-to-date');

let currentLocalVersion = '';
let latestRemoteInfo = null;
let cachedLastReloadAttempt = '';
let diskPollTimer = null;

async function readDiskManifestVersion() {
  try {
    const res = await fetch(`${chrome.runtime.getURL('manifest.json')}?t=${Date.now()}`, {
      cache: 'no-store',
    });
    if (!res.ok) return '';
    const data = await res.json();
    return String(data.version || '').trim();
  } catch {
    return '';
  }
}

async function renderState() {
  const diskVersion = await readDiskManifestVersion();
  const remoteVersion = latestRemoteInfo?.remoteVersion || '';
  const ui = getUpdateUiState({
    localVersion: currentLocalVersion,
    diskVersion,
    remoteVersion,
    lastReloadAttemptVersion: cachedLastReloadAttempt,
  });

  if (ui.state === 'up-to-date') {
    updateBox.classList.add('hidden');
    updateBox.classList.remove('ready');
    upToDateEl.classList.remove('hidden');
    stopDiskPolling();
    if (cachedLastReloadAttempt) {
      cachedLastReloadAttempt = '';
      chrome.storage.local.remove('lastReloadAttemptVersion').catch(() => {});
    }
    return;
  }

  upToDateEl.classList.add('hidden');
  updateBox.classList.remove('hidden');

  if (latestRemoteInfo?.notes) {
    updateNotes.textContent = latestRemoteInfo.notes;
    updateNotes.classList.remove('hidden');
  } else {
    updateNotes.classList.add('hidden');
  }

  if (ui.state === 'ready-to-reload') {
    updateBox.classList.add('ready');
    updateTitle.textContent = `✓ Bản v${ui.targetVersion} đã sẵn sàng!`;
    updateSteps.classList.add('hidden');
    warnNote.classList.add('hidden');
    btnReload.textContent = `↻ Bấm để áp dụng v${ui.targetVersion} ngay`;
    stopDiskPolling();
    return;
  }

  // state === 'need-run-bat'
  updateBox.classList.remove('ready');
  updateTitle.textContent = `Có bản mới v${ui.targetVersion}`;
  updateSteps.classList.remove('hidden');
  warnNote.classList.toggle('hidden', !ui.warnNotUpdatedYet);
  btnReload.textContent = '↻ Đã chạy xong? Tải lại Extension';
  startDiskPolling();
}

function startDiskPolling() {
  if (diskPollTimer) return;
  diskPollTimer = setInterval(() => {
    renderState();
  }, 2000);
}

function stopDiskPolling() {
  if (!diskPollTimer) return;
  clearInterval(diskPollTimer);
  diskPollTimer = null;
}

async function checkDirect(localVersion) {
  const remote = await fetchLatestVersionInfo();
  const hasUpdate = isNewerVersion(remote.version, localVersion);
  if (hasUpdate) {
    chrome.action.setBadgeText({ text: 'NEW' }).catch(() => {});
    chrome.action.setBadgeBackgroundColor({ color: '#ef4444' }).catch(() => {});
  } else {
    chrome.action.setBadgeText({ text: '' }).catch(() => {});
  }
  const info = {
    localVersion,
    remoteVersion: remote.version,
    hasUpdate,
    downloadUrl: remote.downloadUrl,
    notes: remote.notes,
    checkedAt: Date.now(),
  };
  await chrome.storage.local.set({ updateInfo: info }).catch(() => {});
  return info;
}

async function init() {
  currentLocalVersion = chrome.runtime.getManifest().version;
  versionPill.textContent = `v${currentLocalVersion}`;

  const stored = await chrome.storage.local.get(['updateInfo', 'lastReloadAttemptVersion']);
  cachedLastReloadAttempt = stored?.lastReloadAttemptVersion || '';
  if (stored?.updateInfo && !stored.updateInfo.error) {
    latestRemoteInfo = stored.updateInfo;
    await renderState();
  }

  try {
    const res = await chrome.runtime.sendMessage({ type: 'CHECK_FOR_UPDATE' });
    if (res?.ok && res.info && !res.info.error) {
      latestRemoteInfo = res.info;
      await renderState();
      return;
    }
  } catch {
    // Fall back to direct check from popup if background SW wasn't ready
  }

  try {
    latestRemoteInfo = await checkDirect(currentLocalVersion);
    await renderState();
  } catch {
    await renderState();
  }
}

btnReload.addEventListener('click', async () => {
  await chrome.storage.local.set({ lastReloadAttemptVersion: currentLocalVersion }).catch(() => {});
  chrome.runtime.reload();
});

window.addEventListener('unload', stopDiskPolling);

init();
