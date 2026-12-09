import { getConfiguredViewerUrl, normalizeViewerUrl } from './config.js';

const input = document.getElementById('viewer-url');
const btnSave = document.getElementById('btn-save');
const btnOpen = document.getElementById('btn-open-viewer');
const statusEl = document.getElementById('status');

function setStatus(text, isError = false) {
  statusEl.textContent = text;
  statusEl.classList.toggle('err', isError);
}

async function init() {
  input.value = await getConfiguredViewerUrl();
}

btnOpen.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'OPEN_VIEWER_HOME' });
  window.close();
});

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
