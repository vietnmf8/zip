// Single place to set the team-wide static HTTPS Viewer URL after deploying viewer/
// (e.g. 'https://your-org.github.io/drive-story-viewer/' or 'https://your-site.pages.dev/').
// Defaults to local server for instant local testing via start-viewer.bat.
export const DEFAULT_VIEWER_URL = 'http://127.0.0.1:4173/';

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
