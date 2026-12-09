import { getConfiguredViewerUrl, normalizeViewerUrl } from './config.js';
import { DEFAULT_DOWNLOAD_URL } from './version.js';

const input = document.getElementById('viewer-url');
const btnSave = document.getElementById('btn-save');
const btnOpen = document.getElementById('btn-open-viewer');
const statusEl = document.getElementById('status');
const versionPill = document.getElementById('version-pill');
const updateBox = document.getElementById('update-box');
const updateTitle = document.getElementById('update-title');
const updateDesc = document.getElementById('update-desc');
const btnDownloadUpdate = document.getElementById('btn-download-update');
const btnBannerReload = document.getElementById('btn-banner-reload');
const updateStatus = document.getElementById('update-status');
const btnCheckUpdate = document.getElementById('btn-check-update');
const btnReloadExt = document.getElementById('btn-reload-ext');

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('err', isError);
}

function renderUpdateInfo(info) {
  if (!info) return;
  if (info.error) {
    updateStatus.textContent = 'Không kiểm tra được bản mới';
    return;
  }
  if (info.hasUpdate && info.remoteVersion) {
    updateTitle.textContent = `Có bản mới v${info.remoteVersion} (đang dùng v${info.localVersion})`;
    updateDesc.textContent = info.notes
      ? `${info.notes} — Chạy cap-nhat.bat (hoặc tải ZIP chép đè) rồi bấm Tải lại.`
      : 'Chạy cap-nhat.bat (hoặc tải ZIP mới chép đè thư mục extension/) rồi bấm Tải lại.';
    btnDownloadUpdate.href = info.downloadUrl || DEFAULT_DOWNLOAD_URL;
    updateBox.classList.remove('hidden');
    updateStatus.textContent = `Bản mới: v${info.remoteVersion}`;
  } else {
    updateBox.classList.add('hidden');
    updateStatus.textContent = `Đã mới nhất (v${info.localVersion})`;
  }
}

async function runUpdateCheck() {
  updateStatus.textContent = 'Đang kiểm tra bản mới...';
  try {
    const res = await chrome.runtime.sendMessage({ type: 'CHECK_FOR_UPDATE' });
    if (res?.ok && res.info) {
      renderUpdateInfo(res.info);
    } else {
      updateStatus.textContent = 'Không kiểm tra được bản mới';
    }
  } catch {
    updateStatus.textContent = 'Không kiểm tra được bản mới';
  }
}

async function init() {
  const localVer = chrome.runtime.getManifest().version;
  versionPill.textContent = `v${localVer}`;
  input.value = await getConfiguredViewerUrl();

  const cached = await chrome.storage.local.get('updateInfo');
  if (cached?.updateInfo) {
    renderUpdateInfo(cached.updateInfo);
  }
  runUpdateCheck();
}

btnOpen.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_VIEWER_HOME' });
  window.close();
});

btnCheckUpdate.addEventListener('click', () => {
  runUpdateCheck();
});

const reloadExtension = () => {
  chrome.runtime.reload();
};

btnReloadExt.addEventListener('click', reloadExtension);
btnBannerReload.addEventListener('click', reloadExtension);

btnSave.addEventListener('click', async () => {
  try {
    const normalized = normalizeViewerUrl(input.value);
    const originPattern = `${new URL(normalized).origin}/*`;

    const hasPerm = await chrome.permissions.contains({ origins: [originPattern] });
    if (!hasPerm) {
      const granted = await chrome.permissions.request({ origins: [originPattern] });
      if (!granted) {
        setStatus('Cần cấp quyền truy cập tên miền Viewer để truyền file cục bộ.', true);
        return;
      }
    }

    await chrome.storage.sync.set({ viewerUrl: normalized });
    input.value = normalized;
    setStatus('Đã lưu URL Viewer!');
  } catch (err) {
    setStatus(err?.message || 'URL không hợp lệ.', true);
  }
});

init();
