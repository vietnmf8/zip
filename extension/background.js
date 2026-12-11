import { getConfiguredViewerUrl } from './config.js';
import {
  buildDriveDownloadUrl,
  buildDriveFallbackUrl,
  extractConfirmDownloadUrl,
  extractDriveFileIdFromUrl,
  extractAuthUserFromUrl,
  isZipMagicBytes,
  parseContentRangeTotal,
  uint8ArrayToBase64,
} from './drive-download.js';
import { fetchLatestVersionInfo, isNewerVersion } from './version.js';

const CONTEXT_MENU_ID = 'dsv-open-drive-zip';
const UPDATE_ALARM_NAME = 'dsv-check-update';
const INITIAL_CHUNK_BYTES = 256 * 1024; // 256 KB for fast first progress ticks
const STEADY_CHUNK_BYTES = 512 * 1024; // 512 KB steady-state for smooth bar & low peak RAM

function registerContextMenu() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: CONTEXT_MENU_ID,
      title: '▶ Mở xem Story / HTML từ ZIP',
      contexts: ['page', 'link', 'selection', 'frame'],
      documentUrlPatterns: ['https://drive.google.com/*'],
    });
  });
}

async function checkForUpdate() {
  const localVersion = chrome.runtime.getManifest().version;
  try {
    const remote = await fetchLatestVersionInfo();
    const hasUpdate = isNewerVersion(remote.version, localVersion);

    if (hasUpdate) {
      await chrome.action.setBadgeText({ text: 'NEW' });
      await chrome.action.setBadgeBackgroundColor({ color: '#ef4444' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }

    const result = {
      localVersion,
      remoteVersion: remote.version,
      hasUpdate,
      downloadUrl: remote.downloadUrl,
      notes: remote.notes,
      checkedAt: Date.now(),
    };
    await chrome.storage.local.set({ updateInfo: result });
    return result;
  } catch (err) {
    return {
      localVersion,
      hasUpdate: false,
      error: err?.message || 'Không thể kiểm tra cập nhật',
      checkedAt: Date.now(),
    };
  }
}

function scheduleUpdateAlarm() {
  chrome.alarms?.create(UPDATE_ALARM_NAME, { periodInMinutes: 360 });
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenu();
  scheduleUpdateAlarm();
  checkForUpdate();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenu();
  scheduleUpdateAlarm();
  checkForUpdate();
});

chrome.alarms?.onAlarm.addListener((alarm) => {
  if (alarm?.name === UPDATE_ALARM_NAME) {
    checkForUpdate();
  }
});

async function openViewerTab({ fileId, fileName, authUser = '0', forceReload = false, driveHint = '' }) {
  const viewerBase = await getConfiguredViewerUrl();
  const target = new URL(viewerBase);
  target.searchParams.set('driveId', fileId);
  if (fileName) target.searchParams.set('name', fileName);
  target.searchParams.set('authuser', String(authUser || '0'));
  if (driveHint) target.searchParams.set('hint', driveHint);
  if (forceReload) target.searchParams.set('force', '1');

  const tab = await chrome.tabs.create({ url: target.href });

  // Ensure bridge script is also injected if user configured a custom domain via optional permissions
  if (tab?.id) {
    const tabId = tab.id;
    const onUpdated = (updatedId, info) => {
      if (updatedId !== tabId || info.status !== 'loading') return;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.scripting
        .executeScript({ target: { tabId }, files: ['viewer-bridge.js'] })
        .catch(() => {
          // Already injected via manifest content_scripts or permission not granted
        });
    };
    chrome.tabs.onUpdated.addListener(onUpdated);
    setTimeout(() => chrome.tabs.onUpdated.removeListener(onUpdated), 15000);
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;

  if (msg.type === 'OPEN_DRIVE_ZIP' && msg.fileId) {
    openViewerTab({
      fileId: msg.fileId,
      fileName: msg.fileName || '',
      authUser: msg.authUser || extractAuthUserFromUrl(sender.tab?.url || ''),
      forceReload: Boolean(msg.forceReload),
      driveHint: msg.driveHint || '',
    })
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'OPEN_VIEWER_HOME') {
    getConfiguredViewerUrl()
      .then((url) => chrome.tabs.create({ url }))
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'CHECK_FOR_UPDATE') {
    checkForUpdate()
      .then((info) => sendResponse({ ok: true, info }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  if (msg.type === 'GET_DRIVE_META' && msg.fileId) {
    fetchDriveFileMeta(msg.fileId, msg.authUser || '0')
      .then((meta) => sendResponse({ ok: true, meta }))
      .catch((err) => sendResponse({ ok: false, error: err.message }));
    return true;
  }

  return false;
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== CONTEXT_MENU_ID || !tab?.id) return;

  let target = null;
  try {
    target = await chrome.tabs.sendMessage(tab.id, { type: 'GET_ACTIVE_ZIP' });
  } catch {
    // fallback to URL parsing below
  }

  if (!target?.fileId) {
    const idFromLink = extractDriveFileIdFromUrl(info.linkUrl || tab.url || '');
    if (idFromLink) {
      target = {
        fileId: idFromLink,
        fileName: '',
        authUser: extractAuthUserFromUrl(tab.url || ''),
      };
    }
  }

  if (target?.fileId) {
    await openViewerTab(target);
  }
});

function extractMetaFromResponse(res) {
  const etag = (res.headers.get('etag') || '').trim();
  const lastModified = (res.headers.get('last-modified') || '').trim();
  let remoteSize = parseContentRangeTotal(res.headers.get('content-range'));
  if (!remoteSize && res.status === 200) {
    remoteSize = Number(res.headers.get('content-length')) || 0;
  }
  return { etag, lastModified, remoteSize };
}

async function probeRangeUrl(url) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: { Range: 'bytes=0-0' },
      credentials: 'include',
      redirect: 'follow',
      signal: controller.signal,
    });
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) {
      controller.abort();
      return { ok: false, status: res.status };
    }
    if (ct.includes('text/html')) {
      const html = await res.text();
      return { ok: true, isHtml: true, html, url: res.url || url };
    }
    const meta = extractMetaFromResponse(res);
    // Cancel body immediately so at most 0-1 byte is transferred
    try {
      await res.body?.cancel();
    } catch {
      controller.abort();
    }
    return { ok: true, isHtml: false, meta };
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchDriveFileMeta(fileId, authUser) {
  const candidates = [
    buildDriveDownloadUrl(fileId, authUser),
    buildDriveFallbackUrl(fileId, authUser),
  ];

  for (const url of candidates) {
    try {
      const probe = await probeRangeUrl(url);
      if (!probe.ok) continue;
      if (!probe.isHtml) {
        return probe.meta;
      }
      const confirmUrl = extractConfirmDownloadUrl(probe.html, probe.url, authUser);
      if (confirmUrl) {
        const confirmed = await probeRangeUrl(confirmUrl);
        if (confirmed.ok && !confirmed.isHtml) {
          return confirmed.meta;
        }
      }
    } catch {
      // try next candidate or fall through to null (fail-safe re-download)
    }
  }
  return null;
}

async function fetchDriveZipResponse(fileId, authUser) {
  const candidates = [
    buildDriveDownloadUrl(fileId, authUser),
    buildDriveFallbackUrl(fileId, authUser),
  ];

  let lastResponse = null;

  for (const url of candidates) {
    const res = await fetch(url, {
      method: 'GET',
      credentials: 'include',
      redirect: 'follow',
    });

    lastResponse = res;
    if (!res.ok) continue;

    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (!ct.includes('text/html')) {
      return res;
    }

    // Google Drive returned an HTML page (likely >100 MB virus-scan confirmation)
    const html = await res.text();
    const confirmUrl = extractConfirmDownloadUrl(html, res.url || url, authUser);
    if (confirmUrl) {
      const confirmedRes = await fetch(confirmUrl, {
        method: 'GET',
        credentials: 'include',
        redirect: 'follow',
      });
      if (confirmedRes.ok) {
        const confirmCt = (confirmedRes.headers.get('content-type') || '').toLowerCase();
        if (!confirmCt.includes('text/html')) {
          return confirmedRes;
        }
      }
      lastResponse = confirmedRes;
    }
  }

  if (!lastResponse) {
    throw new Error('Không thể kết nối tới Google Drive.');
  }
  if (lastResponse.status === 401 || lastResponse.status === 403) {
    throw new Error(
      'Không có quyền tải file này từ tài khoản Google hiện tại. Hãy kiểm tra quyền truy cập hoặc đăng nhập đúng tài khoản trên Drive.',
    );
  }
  if (lastResponse.status === 404) {
    throw new Error('Không tìm thấy file trên Google Drive (có thể đã bị xóa hoặc đổi quyền).');
  }
  throw new Error(
    'Google Drive không trả về tệp ZIP (có thể cần đăng nhập lại hoặc file không hỗ trợ tải trực tiếp).',
  );
}

function parseContentDispositionName(header) {
  if (!header) return '';
  const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim());
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = header.match(/filename\s*=\s*"?([^";]+)"?/i);
  return plainMatch ? plainMatch[1].trim() : '';
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'zip-stream') return;

  let disconnected = false;
  port.onDisconnect.addListener(() => {
    disconnected = true;
  });

  port.onMessage.addListener(async (msg) => {
    if (!msg || msg.type !== 'DOWNLOAD_DRIVE_ZIP') return;
    const { requestId, fileId, fileName, authUser } = msg;

    const safePost = (payload) => {
      if (disconnected) return false;
      try {
        port.postMessage(payload);
        return true;
      } catch {
        disconnected = true;
        return false;
      }
    };

    try {
      const response = await fetchDriveZipResponse(fileId, authUser);
      const totalBytes = Number(response.headers.get('content-length')) || 0;
      const etag = (response.headers.get('etag') || '').trim();
      const lastModified = (response.headers.get('last-modified') || '').trim();
      const resolvedName =
        fileName || parseContentDispositionName(response.headers.get('content-disposition')) || '';

      if (!response.body) {
        throw new Error('Trình duyệt không nhận được luồng dữ liệu từ Google Drive.');
      }

      const reader = response.body.getReader();
      let receivedBytes = 0;
      let chunksSent = 0;
      let checkedHeader = false;
      let headerProbe = new Uint8Array(0);
      let pending = [];
      let pendingLen = 0;

      const checkZipHeaderAndStart = (bytes) => {
        if (checkedHeader) return true;
        const combined = new Uint8Array(headerProbe.byteLength + bytes.byteLength);
        combined.set(headerProbe, 0);
        combined.set(bytes, headerProbe.byteLength);
        headerProbe = combined;
        if (headerProbe.byteLength < 4) return true;

        checkedHeader = true;
        const validZip = isZipMagicBytes(headerProbe);
        headerProbe = null;
        if (!validZip) {
          throw new Error(
            'Dữ liệu tải về không phải file ZIP hợp lệ (Google Drive có thể đã trả về trang đăng nhập hoặc tệp bị lỗi).',
          );
        }
        return safePost({
          type: 'START',
          requestId,
          totalBytes,
          fileName: resolvedName,
          etag,
          lastModified,
        });
      };

      const flushPending = () => {
        if (pendingLen === 0) return true;
        const merged = new Uint8Array(pendingLen);
        let offset = 0;
        for (const piece of pending) {
          merged.set(piece, offset);
          offset += piece.byteLength;
        }
        pending = [];
        pendingLen = 0;

        if (!checkedHeader) {
          throw new Error(
            'Dữ liệu tải về không phải file ZIP hợp lệ (tệp quá ngắn hoặc bị lỗi).',
          );
        }

        chunksSent += 1;
        return safePost({
          type: 'CHUNK',
          requestId,
          base64: uint8ArrayToBase64(merged),
          receivedBytes,
          totalBytes,
        });
      };

      while (!disconnected) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value || value.byteLength === 0) continue;

        if (!checkZipHeaderAndStart(value)) {
          await reader.cancel().catch(() => {});
          return;
        }

        receivedBytes += value.byteLength;
        pending.push(value);
        pendingLen += value.byteLength;

        const targetChunkBytes = chunksSent < 4 ? INITIAL_CHUNK_BYTES : STEADY_CHUNK_BYTES;
        if (pendingLen >= targetChunkBytes) {
          if (!flushPending()) {
            await reader.cancel().catch(() => {});
            return;
          }
        }
      }

      if (disconnected) {
        await reader.cancel().catch(() => {});
        return;
      }

      if (!flushPending()) return;
      if (!checkedHeader) {
        throw new Error('Tệp ZIP trống hoặc không nhận được dữ liệu.');
      }
      if (totalBytes > 0 && receivedBytes !== totalBytes) {
        throw new Error(
          `Tải tệp ZIP từ Google Drive bị ngắt giữa chừng (${receivedBytes}/${totalBytes} bytes). Hãy bấm Thử lại.`,
        );
      }

      safePost({
        type: 'DONE',
        requestId,
        receivedBytes,
        totalBytes,
        etag,
        lastModified,
        remoteSize: totalBytes || receivedBytes,
      });
    } catch (err) {
      safePost({
        type: 'ERROR',
        requestId,
        message: err?.message || 'Lỗi tải file ZIP từ Google Drive.',
      });
    }
  });
});
