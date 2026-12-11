// Content script bridging the static Viewer page <-> Extension background Service Worker.
// Transfers downloaded ZIP bytes locally in Chrome (zero external upload).

(() => {
  if (window.__DSV_BRIDGE_INSTALLED__) return;
  window.__DSV_BRIDGE_INSTALLED__ = true;

  const PAGE_SOURCE = 'dsv-viewer-page';
  const EXT_SOURCE = 'dsv-extension-bridge';
  const activeRequestIds = new Set();

  function base64ToUint8Array(b64) {
    const binary = atob(b64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const msg = event.data;
    if (!msg || msg.source !== PAGE_SOURCE) return;

    if (msg.type === 'REQUEST_DRIVE_META') {
      const { requestId, fileId, authUser } = msg;
      chrome.runtime
        .sendMessage({
          type: 'GET_DRIVE_META',
          fileId,
          authUser: authUser || '0',
        })
        .then((res) => {
          window.postMessage(
            {
              source: EXT_SOURCE,
              type: 'DRIVE_META_RESULT',
              requestId,
              meta: res?.ok ? res.meta : null,
            },
            '*',
          );
        })
        .catch(() => {
          window.postMessage(
            {
              source: EXT_SOURCE,
              type: 'DRIVE_META_RESULT',
              requestId,
              meta: null,
            },
            '*',
          );
        });
      return;
    }

    if (msg.type !== 'REQUEST_DRIVE_DOWNLOAD') return;

    const { requestId, fileId, fileName, authUser } = msg;
    // Deduplicate retries for the same requestId so two streams can never interleave into one OPFS file
    if (!requestId || activeRequestIds.has(requestId)) return;
    activeRequestIds.add(requestId);
    let port;
    try {
      port = chrome.runtime.connect({ name: 'zip-stream' });
    } catch (err) {
      activeRequestIds.delete(requestId);
      window.postMessage(
        {
          source: EXT_SOURCE,
          requestId,
          type: 'ERROR',
          message: `Không thể kết nối Extension: ${err.message}`,
        },
        '*',
      );
      return;
    }

    let finished = false;

    port.onMessage.addListener((reply) => {
      if (!reply || reply.requestId !== requestId) return;

      if (reply.type === 'CHUNK') {
        const bytes = base64ToUint8Array(reply.base64);
        window.postMessage(
          {
            source: EXT_SOURCE,
            requestId,
            type: 'CHUNK',
            buffer: bytes.buffer,
            receivedBytes: reply.receivedBytes,
            totalBytes: reply.totalBytes,
          },
          '*',
          [bytes.buffer],
        );
        return;
      }

      if (reply.type === 'DONE' || reply.type === 'ERROR') {
        finished = true;
        activeRequestIds.delete(requestId);
        window.postMessage({ source: EXT_SOURCE, ...reply }, '*');
        try {
          port.disconnect();
        } catch {
          // ignore if already disconnected
        }
        return;
      }

      window.postMessage({ source: EXT_SOURCE, ...reply }, '*');
    });

    port.onDisconnect.addListener(() => {
      activeRequestIds.delete(requestId);
      if (!finished) {
        const lastErr = chrome.runtime.lastError?.message;
        window.postMessage(
          {
            source: EXT_SOURCE,
            requestId,
            type: 'ERROR',
            message: lastErr
              ? `Mất kết nối trong lúc tải: ${lastErr}`
              : 'Mất kết nối với Extension trong lúc tải tệp.',
          },
          '*',
        );
      }
    });

    port.postMessage({
      type: 'DOWNLOAD_DRIVE_ZIP',
      requestId,
      fileId,
      fileName,
      authUser: authUser || '0',
    });

    // Immediately acknowledge bridge connection so viewer never mistakes slow Drive response for missing extension
    window.postMessage(
      {
        source: EXT_SOURCE,
        requestId,
        type: 'ACK',
      },
      '*',
    );
  });
})();
