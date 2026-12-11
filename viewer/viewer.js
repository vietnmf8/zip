import { parseZipIndex, detectEntryHtml } from './zip-reader.js';
import {
  sanitizeKey,
  withZipLock,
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
  loadingStep: document.getElementById('loading-step'),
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
  fileInput: document.getElementById('file-input'),
};

let currentSession = null; // { key, name, driveId, authUser, candidates, currentEntry }
let activeDownloadId = null;
let highestProgress = 0;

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

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0 || seconds > 3600) return '';
  const s = Math.ceil(seconds);
  if (s < 60) return `còn ~${s} giây`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return rem > 0 ? `còn ~${m} phút ${rem} giây` : `còn ~${m} phút`;
}

function resetLoadingProgress() {
  highestProgress = 0;
}

function showView(mode) {
  // Keep #stage laid out at full 100vw x 100vh behind #overlay during 'mounting'
  // so Storyline 360 measures true viewport/button widths (never 0x0 display:none).
  const stageLaidOut = mode === 'stage' || mode === 'mounting';
  const showLoadingCard = mode === 'loading' || mode === 'mounting';
  el.stage.classList.toggle('hidden', !stageLaidOut);
  el.overlay.classList.toggle('hidden', mode === 'stage');
  el.loadingCard.classList.toggle('hidden', !showLoadingCard);
  el.errorCard.classList.toggle('hidden', mode !== 'error');
  el.dropCard.classList.toggle('hidden', mode !== 'drop');
}

function setLoading(title, subtitle, percent = null, meta = '', stepText = '', viewMode = 'loading') {
  showView(viewMode);
  if (el.loadingStep) {
    el.loadingStep.textContent = stepText || '';
    el.loadingStep.classList.toggle('hidden', !stepText);
  }
  el.loadingTitle.textContent = title;
  el.loadingSubtitle.textContent = subtitle || '';
  if (percent === null) {
    el.progressFill.classList.add('indeterminate');
  } else {
    el.progressFill.classList.remove('indeterminate');
    const clamped = Math.max(0, Math.min(100, percent));
    highestProgress = Math.max(highestProgress, clamped);
    el.progressFill.style.width = `${highestProgress}%`;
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

  setLoading(
    session.name || 'Đang mở bài học',
    'Đang khởi chạy giao diện bài học...',
    99,
    'Sắp xong...',
    'Bước 3/3 • Khởi chạy',
    'mounting',
  );
  // Ensure the iframe has its full 100vw x 100vh layout box before story.html boots
  void el.stage.offsetWidth;

  let revealed = false;
  const reveal = () => {
    if (revealed) return;
    revealed = true;
    el.stage.removeEventListener('load', reveal);
    clearTimeout(safetyTimer);
    showView('stage');
  };
  const safetyTimer = setTimeout(reveal, 1800);
  el.stage.addEventListener('load', reveal, { once: true });
  el.stage.src = buildPreviewUrl(session.key, entryPath);
}

async function openCachedPackage(
  key,
  { name, driveId, authUser, etag = '', lastModified = '', driveHint = '' } = {},
) {
  const file = await getZipFile(key);
  if (!file) return false;

  setLoading(
    name || 'Đang mở gói ZIP...',
    'Đang đọc mục lục bài học từ bộ nhớ cục bộ...',
    96,
    'Mở tức thì không cần giải nén',
    'Bước 3/3 • Mở bài học',
  );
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
  resetLoadingProgress();
  try {
    setLoading(
      file.name,
      'Đang nạp tệp ZIP vào bộ nhớ cục bộ...',
      null,
      formatBytes(file.size),
      'Bước 1/2 • Đọc tệp cục bộ',
    );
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
    let started = false;
    let writtenBytes = 0;
    let receivedBytes = 0;
    let totalBytes = 0;
    let etag = '';
    let lastModified = '';
    let bridgeResponded = false;
    let settled = false;
    const speedSamples = []; // [{ t, bytes }] rolling 3s window

    const computeSpeedAndEta = (now, bytesNow, bytesTotal) => {
      speedSamples.push({ t: now, bytes: bytesNow });
      while (speedSamples.length > 2 && now - speedSamples[0].t > 3000) {
        speedSamples.shift();
      }
      if (speedSamples.length < 2) return { speedText: '', etaText: '' };
      const first = speedSamples[0];
      const dtSec = (now - first.t) / 1000;
      const dBytes = bytesNow - first.bytes;
      if (dtSec < 0.25 || dBytes <= 0) return { speedText: '', etaText: '' };
      const bps = dBytes / dtSec;
      const speedText = `${formatBytes(bps)}/s`;
      const etaText = bytesTotal > bytesNow ? formatEta((bytesTotal - bytesNow) / bps) : '';
      return { speedText, etaText };
    };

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
          fileName || 'Đang mở tệp ZIP...',
          'Google Drive đang chuẩn bị luồng tải xuống...',
          null,
          'Đang chờ dữ liệu đầu tiên từ Google Drive...',
          'Bước 1/3 • Kết nối Google Drive',
        );
        return;
      }

      if (msg.type === 'START') {
        if (started) return;
        started = true;
        totalBytes = Number(msg.totalBytes) || 0;
        if (msg.etag) etag = String(msg.etag);
        if (msg.lastModified) lastModified = String(msg.lastModified);
        const label = msg.fileName || fileName || 'tệp ZIP';
        speedSamples.length = 0;
        speedSamples.push({ t: performance.now(), bytes: 0 });
        setLoading(
          label,
          'Đang tải trực tiếp vào bộ nhớ cục bộ của Chrome...',
          totalBytes > 0 ? 2 : null,
          totalBytes > 0 ? `0% • 0 B / ${formatBytes(totalBytes)}` : 'Đang nhận dữ liệu từ Google Drive...',
          'Bước 2/3 • Đang tải xuống',
        );
        writeChain = writeChain
          .then(async () => {
            if (!writable) writable = await createZipWriter(key);
          })
          .catch((e) => fail(`Lỗi mở bộ nhớ OPFS: ${e.message}`));
        return;
      }

      if (msg.type === 'CHUNK') {
        const chunkBytes = new Uint8Array(msg.buffer);
        receivedBytes = Number(msg.receivedBytes) || receivedBytes + chunkBytes.byteLength;
        if (msg.totalBytes) totalBytes = Number(msg.totalBytes);
        const pct = totalBytes > 0 ? Math.min(95, Math.round((receivedBytes / totalBytes) * 95)) : null;
        const { speedText, etaText } = computeSpeedAndEta(performance.now(), receivedBytes, totalBytes);
        const parts = [];
        if (totalBytes > 0) {
          parts.push(`${pct}%`, `${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)}`);
        } else {
          parts.push(`Đã tải ${formatBytes(receivedBytes)}`);
        }
        if (speedText) parts.push(speedText);
        if (etaText) parts.push(etaText);
        setLoading(
          fileName || 'Đang tải tệp ZIP...',
          'Đang lưu cục bộ trên Chrome (lần mở sau sẽ tức thì)...',
          pct,
          parts.join(' • '),
          'Bước 2/3 • Đang tải xuống',
        );

        writeChain = writeChain
          .then(async () => {
            if (!writable) writable = await createZipWriter(key);
            await writable.write(chunkBytes);
            writtenBytes += chunkBytes.byteLength;
          })
          .catch((e) => fail(`Lỗi ghi bộ nhớ OPFS: ${e.message}`));
        return;
      }

      if (msg.type === 'DONE') {
        if (msg.etag) etag = String(msg.etag);
        if (msg.lastModified) lastModified = String(msg.lastModified);
        const expectedBytes = Number(msg.receivedBytes) || totalBytes || 0;
        writeChain
          .then(async () => {
            if (settled) return;
            if (!writable) throw new Error('Không nhận được dữ liệu tệp ZIP từ Google Drive.');
            if (expectedBytes > 0 && writtenBytes !== expectedBytes) {
              throw new Error(
                `Dữ liệu tệp ZIP tải về không khớp dung lượng (${writtenBytes}/${expectedBytes} bytes). Hãy thử lại.`,
              );
            }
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
  resetLoadingProgress();
  try {
    setLoading(
      fileName || 'Đang mở tệp từ Google Drive...',
      forceReload
        ? 'Đang chuẩn bị tải bản mới nhất từ Drive...'
        : 'Đang kiểm tra phiên bản mới nhất trên Drive...',
      null,
      'Chỉ mất khoảng 1 giây...',
      'Bước 1/3 • Kiểm tra Google Drive',
    );

    await withZipLock(key, async () => {
      if (!forceReload) {
        const existingFile = await getZipFile(key);
        if (existingFile) {
          const metaList = await readMetaList();
          const cachedMeta = metaList.find((m) => m.key === key) || { size: existingFile.size };
          const remoteMeta = await requestDriveMeta({ fileId, authUser });

          if (isDriveCacheValid({ ...cachedMeta, size: existingFile.size }, remoteMeta, driveHint)) {
            try {
              const openedFromCache = await openCachedPackage(key, {
                name: fileName,
                driveId: fileId,
                authUser,
                etag: remoteMeta.etag || cachedMeta.etag || '',
                lastModified: remoteMeta.lastModified || cachedMeta.lastModified || '',
                driveHint: driveHint || cachedMeta.driveHint || '',
              });
              if (openedFromCache) return;
            } catch {
              // Cached OPFS copy was corrupted/incomplete — fall through to clean re-download automatically
            }
          }

          // File changed on Drive (or metadata/cache could not be verified): purge stale cache before downloading
          setLoading(
            fileName || 'Phát hiện phiên bản mới trên Drive',
            'File trên Drive vừa được cập nhật — đang tải bản mới nhất...',
            null,
            'Đang kết nối Google Drive...',
            'Bước 1/3 • Phát hiện bản mới',
          );
          await deleteCachedZip(key);
          notifySwInvalidate(key);
        }
      } else {
        await deleteCachedZip(key);
        notifySwInvalidate(key);
      }

      const dl = await requestDriveDownload({ fileId, fileName, authUser });
      try {
        await openCachedPackage(key, {
          name: fileName,
          driveId: fileId,
          authUser,
          etag: dl.etag || '',
          lastModified: dl.lastModified || '',
          driveHint,
        });
      } catch (openErr) {
        if (openErr?.code === 'ZIP_CORRUPT') {
          await deleteCachedZip(key);
          notifySwInvalidate(key);
        }
        throw openErr;
      }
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

  el.btnRecentClear.addEventListener('click', async () => {
    await clearAllCache();
    const sw = navigator.serviceWorker.controller;
    if (sw) sw.postMessage({ type: 'CLEAR_MEMORY_CACHE' });
    el.stage.src = 'about:blank';
    showView('drop');
    await renderRecentList();
  });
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
