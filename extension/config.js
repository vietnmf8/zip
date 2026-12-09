// Team-wide static HTTPS Viewer URL deployed on GitHub Pages (100% client-side, zero upload).
export const DEFAULT_VIEWER_URL = 'https://vietnmf8.github.io/zip/';

export function normalizeViewerUrl(raw) {
  const input = String(raw || '').trim();
  if (!input) return DEFAULT_VIEWER_URL;
  const parsed = new URL(input);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('URL Viewer phải bắt đầu bằng https:// hoặc http://');
  }
  parsed.search = '';
  parsed.hash = '';
  if (!parsed.pathname.endsWith('/')) {
    parsed.pathname += '/';
  }
  return parsed.href;
}

export async function getConfiguredViewerUrl() {
  try {
    const data = await chrome.storage.sync.get({ viewerUrl: DEFAULT_VIEWER_URL });
    return normalizeViewerUrl(data.viewerUrl || DEFAULT_VIEWER_URL);
  } catch {
    return DEFAULT_VIEWER_URL;
  }
}
