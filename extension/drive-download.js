// Pure helpers for downloading ZIP files from Google Drive using the active browser session.

export function buildDriveDownloadUrl(fileId, authUser = '0') {
  const url = new URL('https://drive.usercontent.google.com/download');
  url.searchParams.set('id', String(fileId));
  url.searchParams.set('export', 'download');
  url.searchParams.set('confirm', 't');
  if (authUser !== undefined && authUser !== null && String(authUser) !== '') {
    url.searchParams.set('authuser', String(authUser));
  }
  return url.href;
}

export function buildDriveFallbackUrl(fileId, authUser = '0') {
  const url = new URL('https://drive.google.com/uc');
  url.searchParams.set('export', 'download');
  url.searchParams.set('id', String(fileId));
  url.searchParams.set('confirm', 't');
  if (authUser !== undefined && authUser !== null && String(authUser) !== '') {
    url.searchParams.set('authuser', String(authUser));
  }
  return url.href;
}

function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

export function extractConfirmDownloadUrl(html, baseUrl, authUser = '0') {
  if (!html || typeof html !== 'string') return null;

  // Strategy 1: Parse <form id="download-form" action="..."> with hidden inputs
  const formMatch = html.match(/<form[^>]*\bid=["']download-form["'][^>]*>([\s\S]*?)<\/form>/i);
  if (formMatch) {
    const formTagMatch = formMatch[0].match(/<form[^>]*>/i);
    const actionMatch = formTagMatch?.[0]?.match(/\baction=["']([^"']+)["']/i);
    const actionRaw = actionMatch ? decodeHtmlEntities(actionMatch[1]) : baseUrl;
    const targetUrl = new URL(actionRaw, baseUrl);

    const inputRegex = /<input\b[^>]*>/gi;
    let m;
    while ((m = inputRegex.exec(formMatch[1])) !== null) {
      const tag = m[0];
      const nameMatch = tag.match(/\bname=["']([^"']+)["']/i);
      const valueMatch = tag.match(/\bvalue=["']([^"']*)["']/i);
      if (nameMatch) {
        targetUrl.searchParams.set(
          decodeHtmlEntities(nameMatch[1]),
          valueMatch ? decodeHtmlEntities(valueMatch[1]) : '',
        );
      }
    }

    if (authUser !== undefined && authUser !== null && String(authUser) !== '' && !targetUrl.searchParams.has('authuser')) {
      targetUrl.searchParams.set('authuser', String(authUser));
    }
    if (targetUrl.searchParams.has('id') || targetUrl.searchParams.has('confirm')) {
      return targetUrl.href;
    }
  }

  // Strategy 2: Fallback legacy confirm anchor link
  const hrefMatch = html.match(/href=["']([^"']*(?:uc\?export=download|\/download\?)[^"']*confirm=[^"']+)["']/i);
  if (hrefMatch) {
    const targetUrl = new URL(decodeHtmlEntities(hrefMatch[1]), baseUrl);
    if (authUser !== undefined && authUser !== null && String(authUser) !== '' && !targetUrl.searchParams.has('authuser')) {
      targetUrl.searchParams.set('authuser', String(authUser));
    }
    return targetUrl.href;
  }

  return null;
}

export function extractDriveFileIdFromUrl(urlString) {
  if (!urlString) return null;
  const s = String(urlString);
  const fileMatch = s.match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
  if (fileMatch) return fileMatch[1];

  try {
    const parsed = new URL(s);
    if (parsed.pathname === '/open' || parsed.pathname === '/uc' || parsed.pathname === '/download') {
      const id = parsed.searchParams.get('id');
      if (id && /^[a-zA-Z0-9_-]{10,}$/.test(id)) return id;
    }
  } catch {
    // ignore invalid URL
  }
  return null;
}

export function extractAuthUserFromUrl(urlString) {
  if (!urlString) return '0';
  const s = String(urlString);
  const pathMatch = s.match(/\/u\/(\d+)(?:\/|$|\?)/);
  if (pathMatch) return pathMatch[1];

  try {
    const parsed = new URL(s);
    const param = parsed.searchParams.get('authuser');
    if (param !== null && /^\d+$/.test(param)) return param;
  } catch {
    // ignore
  }
  return '0';
}

export function isZipMagicBytes(bytes) {
  if (!bytes || bytes.byteLength < 4) return false;
  return (
    bytes[0] === 0x50 &&
    bytes[1] === 0x4b &&
    ((bytes[2] === 0x03 && bytes[3] === 0x04) ||
      (bytes[2] === 0x05 && bytes[3] === 0x06) ||
      (bytes[2] === 0x07 && bytes[3] === 0x08))
  );
}

export function parseContentRangeTotal(header) {
  if (!header || typeof header !== 'string') return 0;
  const m = header.match(/\/(\d+)\s*$/);
  if (!m) return 0;
  const total = Number.parseInt(m[1], 10);
  return Number.isFinite(total) && total > 0 ? total : 0;
}

export function uint8ArrayToBase64(bytes) {
  const CHUNK = 0x8000;
  const parts = [];
  for (let i = 0; i < bytes.byteLength; i += CHUNK) {
    const sub = bytes.subarray(i, i + CHUNK);
    parts.push(String.fromCharCode.apply(null, sub));
  }
  return btoa(parts.join(''));
}
