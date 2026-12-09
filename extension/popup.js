const versionPill = document.getElementById('version-pill');
const updateBox = document.getElementById('update-box');
const updateTitle = document.getElementById('update-title');
const updateDesc = document.getElementById('update-desc');
const btnReload = document.getElementById('btn-reload');
const upToDateEl = document.getElementById('up-to-date');

function renderUpdateInfo(info) {
  if (!info || info.error) return;
  if (info.hasUpdate && info.remoteVersion) {
    updateTitle.textContent = `Có bản mới v${info.remoteVersion}`;
    updateDesc.textContent = '';
    if (info.notes) {
      updateDesc.append(document.createTextNode(info.notes), document.createElement('br'));
    }
    const code = document.createElement('code');
    code.textContent = 'cap-nhat.bat';
    updateDesc.append('Chạy ', code, ' rồi bấm nút bên dưới để áp dụng bản mới.');
    updateBox.classList.remove('hidden');
    upToDateEl.classList.add('hidden');
  } else {
    updateBox.classList.add('hidden');
    upToDateEl.classList.remove('hidden');
  }
}

async function init() {
  const localVer = chrome.runtime.getManifest().version;
  versionPill.textContent = `v${localVer}`;

  const cached = await chrome.storage.local.get('updateInfo');
  if (cached?.updateInfo) {
    renderUpdateInfo(cached.updateInfo);
  }

  try {
    const res = await chrome.runtime.sendMessage({ type: 'CHECK_FOR_UPDATE' });
    if (res?.ok && res.info) {
      renderUpdateInfo(res.info);
    }
  } catch {
    // ignore transient network error
  }
}

btnReload.addEventListener('click', () => {
  chrome.runtime.reload();
});

init();
