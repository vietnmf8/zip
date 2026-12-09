import { parseZipIndex, detectEntryHtml } from './zip-reader.js';
import {
  sanitizeKey,
  getZipFile,
  createZipWriter,
  deleteCachedZip,
  saveMetaEntry,
  readMetaList,
  clearAllCache,
} from './storage.js';
import { installScormMock } from './scorm-mock.js';
import { isDriveCacheValid } from './cache-check.js';

const BRIDGE_PAGE_SOURCE = 'dsv-viewer-page';
const BRIDGE_EXT_SOURCE = 'dsv-extension-bridge';

const el = {
  stage: document.getElementById('stage'),
  overlay: document.getElementById('overlay'),
  loadingCard: document.getElementById('loading-card'),
  loadingTitle: document.getElementById('loading-title'),
  loadingSubtitle: document.getElementById('loading-subtitle'),
  progressFill: document.getElementById('progress-fill'),
  progressMeta: document.getElementById('progress-meta'),
  errorCard: document.getElementById('error-card'),
  errorMessage: document.getElementById('error-message'),
  btnRetry: document.getElementById('btn-retry'),
  btnOpenDriveLink: document.getElementById('btn-open-drive-link'),
  btnErrorLocal: document.getElementById('btn-error-local'),
  dropCard: document.getElementById('drop-card'),
  dropzone: document.getElementById('dropzone'),
  btnPickFile: document.getElementById('btn-pick-file'),
  recentSection: document.getElementById('recent-section'),
  recentList: document.getElementById('recent-list'),
  btnRecentClear: document.getElementById('btn-recent-clear'),
  cornerControls: document.getElementById('corner-controls'),
  menuToggle: document.getElementById('menu-toggle'),
  menuPopover: document.getElementById('menu-popover'),
  menuFilename: document.getElementById('menu-filename'),
  entryPickerWrap: document.getElementById('entry-picker-wrap'),
  entrySelect: document.getElementById('entry-select'),
  btnReloadDrive: document.getElementById('btn-reload-drive'),
  btnOpenLocal: document.getElementById('btn-open-local'),
  btnHome: document.getElementById('btn-home'),
  btnClearCache: document.getElementById('btn-clear-cache'),
  fileInput: document.getElementById('file-input'),
};

let currentSession = null; // { key, name, driveId, authUser, candidates, currentEntry }
let activeDownloadId = null;

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let val = bytes;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val.toFixed(idx === 0 ? 0 : 1)} ${units[idx]}`;
}

function showView(mode) {
  el.stage.classList.toggle('hidden', mode !== 'stage');
  el.cornerControls.classList.toggle('hidden', mode !== 'stage');
  el.overlay.classList.toggle('hidden', mode === 'stage');
  el.loadingCard.classList.toggle('hidden', mode !== 'loading');
  el.errorCard.classList.toggle('hidden', mode !== 'error');
  el.dropCard.classList.toggle('hidden', mode !== 'drop');
}

function setLoading(title, subtitle, percent = null, meta = '') {
  showView('loading');
  el.loadingTitle.textContent = title;
  el.loadingSubtitle.textContent = subtitle || '';
  if (percent === null) {
    el.progressFill.style.width = '18%';
  } else {
    el.progressFill.style.width = `${Math.max(0, Math.min(100, percent))}%`;
  }
  el.progressMeta.textContent = meta;
}

function showError(message, { driveId, authUser, onRetry } = {}) {
  showView('error');
  el.errorMessage.textContent = message;
  el.btnRetry.classList.toggle('hidden', !onRetry);
  el.btnRetry.onclick = onRetry || null;

  if (driveId) {
    const u = authUser || '0';
    el.btnOpenDriveLink.href = `https://drive.google.com/file/d/${encodeURIComponent(driveId)}/view?authuser=${encodeURIComponent(u)}`;
    el.btnOpenDriveLink.classList.remove('hidden');
  } else {
    el.btnOpenDriveLink.classList.add('hidden');
  }
}

async function ensureServiceWorkerReady() {
  if (!('serviceWorker' in navigator)) {
    throw new Error('Trình duyệt không hỗ trợ Service Worker (cần chạy trên HTTPS hoặc localhost).');
  }
  const reg = await navigator.serviceWorker.register('./sw.js', { type: 'module' });
  await navigator.serviceWorker.ready;

  if (!navigator.serviceWorker.controller) {
    await new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true });
      setTimeout(finish, 1500);
    });
  }

  // If still unclaimed on very first install in a fresh profile, reload once cleanly
  if (!navigator.serviceWorker.controller && !sessionStorage.getItem('dsv_sw_reloaded')) {
    sessionStorage.setItem('dsv_sw_reloaded', '1');
    location.reload();
    return new Promise(() => {});
  }
  sessionStorage.removeItem('dsv_sw_reloaded');
  return reg;
}

function notifySwInvalidate(key) {
  const target = navigator.serviceWorker.controller;
  if (target) {
    target.postMessage({ type: 'INVALIDATE_CACHE_KEY', key });
  }
}

function encodePreviewPath(entryPath) {
  return entryPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

function buildPreviewUrl(key, entryPath) {
  const base = new URL('./', location.href);
  return new URL(`preview/${encodeURIComponent(sanitizeKey(key))}/${encodePreviewPath(entryPath)}`, base).href;
}

function mountCourse(session, entryPath) {
  currentSession = { ...session, currentEntry: entryPath };
  document.title = session.name ? `${session.name} — Story Viewer` : 'Drive Story Viewer';

  el.menuFilename.textContent = session.name || session.key;
  el.btnReloadDrive.classList.toggle('hidden', !session.driveId);

  if (session.candidates.length > 1) {
    el.entrySelect.innerHTML = '';
    for (const candidate of session.candidates) {
      const opt = document.createElement('option');
      opt.value = candidate;
      opt.textContent = candidate;
      opt.selected = candidate === entryPath;
      el.entrySelect.appendChild(opt);
    }
    el.entryPickerWrap.classList.remove('hidden');
  } else {
    el.entryPickerWrap.classList.add('hidden');
  }

  el.menuPopover.classList.add('hidden');
  el.menuToggle.classList.remove('active');
  el.stage.src = buildPreviewUrl(session.key, entryPath);
  showView('stage');
}

async function openCachedPackage(
  key,
  { name, driveId, authUser, etag = '', lastModified = '', driveHint = '' } = {},
) {
  const file = await getZipFile(key);
  if (!file) return false;

  setLoading('Đang mở gói ZIP...', name || '', 96, 'Đọc mục lục file HTML...');
  const index = await parseZipIndex(file);
  const detected = detectEntryHtml(index.list);

  if (!detected.primary) {
    const sample = index.list
      .slice(0, 5)
      .map((e) => e.path)
      .join(', ');
    throw new Error(
      `Không tìm thấy file .html (story.html / index.html) bên trong gói ZIP.${sample ? ` Các tệp đầu tiên: ${sample}` : ''}`,
    );
  }

  const displayName = name || key;
  const existingMeta = (await readMetaList()).find((m) => m.key === sanitizeKey(key));
  await saveMetaEntry({
    key,
    name: displayName,
    size: file.size,
    driveId: driveId || existingMeta?.driveId || null,
    authUser: authUser || existingMeta?.authUser || '0',
    etag: etag || existingMeta?.etag || '',
    lastModified: lastModified || existingMeta?.lastModified || '',
    driveHint: driveHint || existingMeta?.driveHint || '',
    primary: detected.primary,
    candidates: detected.candidates,
  });

  mountCourse(
    {
      key,
      name: displayName,
      driveId: driveId || existingMeta?.driveId || null,
      authUser: authUser || existingMeta?.authUser || '0',
      candidates: detected.candidates,
    },
    detected.primary,
  );
  return true;
}

async function openLocalZipFile(file) {
  if (!file) return;
  try {
    setLoading('Đang đọc file ZIP...', file.name, 25, formatBytes(file.size));
    const key = sanitizeKey(`local_${file.name}_${file.size}_${file.lastModified}`);
    const existing = await getZipFile(key);
    if (!existing) {
      const writable = await createZipWriter(key);
      await file.stream().pipeTo(writable);
      notifySwInvalidate(key);
    }
    await openCachedPackage(key, { name: file.name });
  } catch (err) {
    showError(err?.message || 'Không thể mở file ZIP này.');
  }
}

function requestDriveMeta({ fileId, authUser }) {
  return new Promise((resolve) => {
    const requestId = `meta_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    let settled = false;

    const finish = (meta) => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      clearTimeout(timer);
      resolve(meta || null);
    };

    const timer = setTimeout(() => finish(null), 5000);

    const onMessage = (event) => {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || msg.source !== BRIDGE_EXT_SOURCE || msg.type !== 'DRIVE_META_RESULT') return;
      if (msg.requestId !== requestId) return;
      finish(msg.meta || null);
    };

    window.addEventListener('message', onMessage);
    window.postMessage(
      {
        source: BRIDGE_PAGE_SOURCE,
        type: 'REQUEST_DRIVE_META',
        requestId,
        fileId,
        authUser,
      },
      '*',
    );
  });
}

function requestDriveDownload({ fileId, fileName, authUser }) {
  return new Promise((resolve, reject) => {
    const requestId = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    activeDownloadId = requestId;
    const key = sanitizeKey(`drive_${fileId}`);

    let writable = null;
    let writeChain = Promise.resolve();
    let receivedBytes = 0;
    let totalBytes = 0;
    let etag = '';
    let lastModified = '';
    let bridgeResponded = false;
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      clearTimeout(bridgeTimeout);
      clearTimeout(retryPostTimer);
    };

    const fail = async (errMsg) => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        if (writable) await writable.abort();
      } catch {
        // ignore
      }
      reject(new Error(errMsg));
    };

    const sendDownloadRequest = () => {
      window.postMessage(
        {
          source: BRIDGE_PAGE_SOURCE,
          type: 'REQUEST_DRIVE_DOWNLOAD',
          requestId,
          fileId,
          fileName,
          authUser,
        },
        '*',
      );
    };

    const retryPostTimer = setTimeout(() => {
      if (!bridgeResponded && !settled) {
        sendDownloadRequest();
      }
    }, 1500);

    const bridgeTimeout = setTimeout(() => {
      if (!bridgeResponded) {
        fail(
          'Không kết nối được với Chrome Extension. Hãy kiểm tra Extension "Drive Story Viewer" đã bật và được cấp quyền cho trang này.',
        );
      }
    }, 8000);

    const onMessage = (event) => {
      if (event.source !== window) return;
      const msg = event.data;
      if (!msg || msg.source !== BRIDGE_EXT_SOURCE || msg.requestId !== requestId) return;
      if (settled) return;

      bridgeResponded = true;
      clearTimeout(bridgeTimeout);
      clearTimeout(retryPostTimer);

      if (msg.type === 'ACK') {
        setLoading(
          fileName ? `Đang tải ${fileName}` : 'Đang tải tệp ZIP...',
          'Đang chờ Google Drive phản hồi dữ liệu...',
          4,
          'Đã kết nối Extension...',
        );
        return;
      }

      if (msg.type === 'START') {
        totalBytes = Number(msg.totalBytes) || 0;
        if (msg.etag) etag = String(msg.etag);
        if (msg.lastModified) lastModified = String(msg.lastModified);
        const label = msg.fileName || fileName || 'tệp ZIP';
        setLoading(
          `Đang tải ${label}`,
          'Đang tải trực tiếp vào bộ nhớ cục bộ của trình duyệt...',
          totalBytes > 0 ? 2 : null,
          totalBytes > 0 ? `0 B / ${formatBytes(totalBytes)}` : 'Đang kết nối Google Drive...',
        );
        writeChain = writeChain.then(async () => {
          writable = await createZipWriter(key);
        });
        return;
      }

      if (msg.type === 'CHUNK') {
        const chunkBytes = new Uint8Array(msg.buffer);
        receivedBytes = Number(msg.receivedBytes) || receivedBytes + chunkBytes.byteLength;
        if (msg.totalBytes) totalBytes = Number(msg.totalBytes);
        const pct = totalBytes > 0 ? Math.min(95, Math.round((receivedBytes / totalBytes) * 95)) : null;
        const meta =
          totalBytes > 0
            ? `${pct}% • ${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)}`
            : `Đã tải ${formatBytes(receivedBytes)}`;
        setLoading(`Đang tải ${fileName || 'tệp ZIP'}`, 'Đang lưu cục bộ trên Chrome...', pct, meta);

        writeChain = writeChain
          .then(async () => {
            if (!writable) writable = await createZipWriter(key);
            await writable.write(chunkBytes);
          })
          .catch((e) => fail(`Lỗi ghi bộ nhớ OPFS: ${e.message}`));
        return;
      }

      if (msg.type === 'DONE') {
        if (msg.etag) etag = String(msg.etag);
        if (msg.lastModified) lastModified = String(msg.lastModified);
        writeChain
          .then(async () => {
            if (!writable) throw new Error('Không nhận được dữ liệu tệp ZIP từ Google Drive.');
            await writable.close();
            writable = null;
            if (settled) return;
            settled = true;
            cleanup();
            notifySwInvalidate(key);
            resolve({ key, etag, lastModified });
          })
          .catch((e) => fail(e.message || 'Lỗi hoàn tất ghi tệp ZIP.'));
        return;
      }

      if (msg.type === 'ERROR') {
        fail(msg.message || 'Không thể tải tệp từ Google Drive.');
      }
    };

    window.addEventListener('message', onMessage);
    sendDownloadRequest();
  });
}

async function openDriveZip({
  fileId,
  fileName,
  authUser = '0',
  forceReload = false,
  driveHint = '',
}) {
  const key = sanitizeKey(`drive_${fileId}`);
  try {
    setLoading(
      fileName ? `Đang mở ${fileName}` : 'Đang mở tệp từ Google Drive...',
      forceReload
        ? 'Đang tải bản mới nhất từ Drive...'
        : 'Đang kiểm tra phiên bản mới nhất trên Drive...',
      10,
    );

    if (!forceReload) {
      const existingFile = await getZipFile(key);
      if (existingFile) {
        const metaList = await readMetaList();
        const cachedMeta = metaList.find((m) => m.key === key) || { size: existingFile.size };
        const remoteMeta = await requestDriveMeta({ fileId, authUser });

        if (isDriveCacheValid({ ...cachedMeta, size: existingFile.size }, remoteMeta, driveHint)) {
          const openedFromCache = await openCachedPackage(key, {
            name: fileName,
            driveId: fileId,
            authUser,
            etag: remoteMeta.etag || cachedMeta.etag || '',
            lastModified: remoteMeta.lastModified || cachedMeta.lastModified || '',
            driveHint: driveHint || cachedMeta.driveHint || '',
          });
          if (openedFromCache) return;
        }

        // File changed on Drive (or metadata could not be verified): purge stale cache before downloading
        setLoading(
          fileName ? `Phát hiện bản mới: ${fileName}` : 'Phát hiện phiên bản mới trên Drive',
          'Đang tải bản mới nhất từ Google Drive...',
          12,
        );
        await deleteCachedZip(key);
        notifySwInvalidate(key);
      }
    } else {
      await deleteCachedZip(key);
      notifySwInvalidate(key);
    }

    const dl = await requestDriveDownload({ fileId, fileName, authUser });
    await openCachedPackage(key, {
      name: fileName,
      driveId: fileId,
      authUser,
      etag: dl.etag || '',
      lastModified: dl.lastModified || '',
      driveHint,
    });
  } catch (err) {
    showError(err?.message || 'Đã xảy ra lỗi khi mở file ZIP từ Google Drive.', {
      driveId: fileId,
      authUser,
      onRetry: () => openDriveZip({ fileId, fileName, authUser, forceReload: true, driveHint }),
    });
  }
}

async function renderRecentList() {
  const list = await readMetaList();
  if (!list.length) {
    el.recentSection.classList.add('hidden');
    return;
  }
  el.recentList.innerHTML = '';
  for (const item of list) {
    const li = document.createElement('li');
    li.className = 'recent-item';
    li.innerHTML = `
      <span class="recent-name"></span>
      <span class="recent-meta"></span>
    `;
    li.querySelector('.recent-name').textContent = item.name || item.key;
    li.querySelector('.recent-meta').textContent = formatBytes(item.size);
    li.addEventListener('click', () => {
      if (item.driveId) {
        openDriveZip({
          fileId: item.driveId,
          fileName: item.name,
          authUser: item.authUser || '0',
        });
      } else {
        openCachedPackage(item.key, {
          name: item.name,
        }).catch((err) => showError(err.message));
      }
    });
    el.recentList.appendChild(li);
  }
  el.recentSection.classList.remove('hidden');
}

function wireEvents() {
  el.btnPickFile.addEventListener('click', (e) => {
    e.stopPropagation();
    el.fileInput.click();
  });
  el.dropzone.addEventListener('click', () => el.fileInput.click());
  el.dropzone.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      el.fileInput.click();
    }
  });
  el.btnErrorLocal.addEventListener('click', () => el.fileInput.click());
  el.btnOpenLocal.addEventListener('click', () => {
    el.menuPopover.classList.add('hidden');
    el.fileInput.click();
  });

  el.fileInput.addEventListener('change', () => {
    const file = el.fileInput.files?.[0];
    el.fileInput.value = '';
    if (file) openLocalZipFile(file);
  });

  for (const evName of ['dragenter', 'dragover']) {
    el.dropzone.addEventListener(evName, (e) => {
      e.preventDefault();
      el.dropzone.classList.add('drag-over');
    });
  }
  for (const evName of ['dragleave', 'drop']) {
    el.dropzone.addEventListener(evName, (e) => {
      e.preventDefault();
      el.dropzone.classList.remove('drag-over');
    });
  }
  el.dropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) openLocalZipFile(file);
  });

  el.menuToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    const isHidden = el.menuPopover.classList.toggle('hidden');
    el.menuToggle.classList.toggle('active', !isHidden);
  });

  document.addEventListener('click', (e) => {
    if (!el.cornerControls.contains(e.target)) {
      el.menuPopover.classList.add('hidden');
      el.menuToggle.classList.remove('active');
    }
  });

  el.entrySelect.addEventListener('change', () => {
    if (currentSession && el.entrySelect.value) {
      mountCourse(currentSession, el.entrySelect.value);
    }
  });

  el.btnReloadDrive.addEventListener('click', () => {
    if (currentSession?.driveId) {
      openDriveZip({
        fileId: currentSession.driveId,
        fileName: currentSession.name,
        authUser: currentSession.authUser,
        forceReload: true,
      });
    }
  });

  el.btnHome.addEventListener('click', async () => {
    el.stage.src = 'about:blank';
    showView('drop');
    await renderRecentList();
  });

  const handleClearCache = async () => {
    await clearAllCache();
    const sw = navigator.serviceWorker.controller;
    if (sw) sw.postMessage({ type: 'CLEAR_MEMORY_CACHE' });
    el.stage.src = 'about:blank';
    showView('drop');
    await renderRecentList();
  };

  el.btnClearCache.addEventListener('click', handleClearCache);
  el.btnRecentClear.addEventListener('click', handleClearCache);
}

async function boot() {
  installScormMock();
  wireEvents();

  try {
    await ensureServiceWorkerReady();
  } catch (err) {
    showError(err?.message || 'Không thể khởi tạo Service Worker.');
    return;
  }

  const params = new URLSearchParams(location.search);
  const driveId = params.get('driveId');
  const fileName = params.get('name') || '';
  const authUser = params.get('authuser') || '0';
  const forceReload = params.get('force') === '1';
  const driveHint = params.get('hint') || '';

  if (driveId) {
    await openDriveZip({ fileId: driveId, fileName, authUser, forceReload, driveHint });
  } else {
    showView('drop');
    await renderRecentList();
  }
}

boot();
