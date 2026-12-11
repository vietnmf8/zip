// Zero-dependency random-access ZIP reader (STORE + DEFLATE + ZIP64 + UTF-8)
// Works in Browser, Service Worker, and Node 20+.

const SIG_EOCD = 0x06054b50;
const SIG_ZIP64_LOCATOR = 0x07064b50;
const SIG_ZIP64_EOCD = 0x06064b50;
const SIG_CENTRAL_FILE = 0x02014b50;
const SIG_LOCAL_FILE = 0x04034b50;

const utf8Decoder = new TextDecoder('utf-8', { fatal: false });

export function normalizeZipPath(rawPath) {
  return String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '')
    .replace(/^\/+/, '');
}

async function readRangeBuffer(blob, start, length) {
  if (start < 0 || length < 0 || start + length > blob.size) {
    throw new Error(`ZIP read out of bounds (start=${start}, length=${length}, size=${blob.size})`);
  }
  return blob.slice(start, start + length).arrayBuffer();
}

function readUint64LE(view, offset) {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

function parseZip64Extra(extraBytes, needUncompressed, needCompressed, needOffset) {
  const view = new DataView(extraBytes.buffer, extraBytes.byteOffset, extraBytes.byteLength);
  let pos = 0;
  const result = {};
  while (pos + 4 <= extraBytes.byteLength) {
    const headerId = view.getUint16(pos, true);
    const dataSize = view.getUint16(pos + 2, true);
    pos += 4;
    if (pos + dataSize > extraBytes.byteLength) break;
    if (headerId === 0x0001) {
      let cursor = pos;
      if (needUncompressed && cursor + 8 <= pos + dataSize) {
        result.uncompressedSize = readUint64LE(view, cursor);
        cursor += 8;
      }
      if (needCompressed && cursor + 8 <= pos + dataSize) {
        result.compressedSize = readUint64LE(view, cursor);
        cursor += 8;
      }
      if (needOffset && cursor + 8 <= pos + dataSize) {
        result.localHeaderOffset = readUint64LE(view, cursor);
        cursor += 8;
      }
      break;
    }
    pos += dataSize;
  }
  return result;
}

export async function parseZipIndex(blob) {
  if (!blob || blob.size < 22) {
    throw new Error('Tệp không phải định dạng ZIP hợp lệ (quá nhỏ hoặc rỗng).');
  }

  const tailLen = Math.min(blob.size, 65557);
  const tailStart = blob.size - tailLen;
  const tailBuf = await readRangeBuffer(blob, tailStart, tailLen);
  const tailView = new DataView(tailBuf);

  let eocdOffsetInTail = -1;
  for (let i = tailLen - 22; i >= 0; i -= 1) {
    if (tailView.getUint32(i, true) === SIG_EOCD) {
      const commentLen = tailView.getUint16(i + 20, true);
      if (i + 22 + commentLen === tailLen) {
        eocdOffsetInTail = i;
        break;
      }
    }
  }

  if (eocdOffsetInTail === -1) {
    throw new Error('Không tìm thấy cấu trúc ZIP hợp lệ (thiếu End of Central Directory).');
  }

  let totalEntries = tailView.getUint16(eocdOffsetInTail + 10, true);
  let cdSize = tailView.getUint32(eocdOffsetInTail + 12, true);
  let cdOffset = tailView.getUint32(eocdOffsetInTail + 16, true);

  // Track true Central Directory end offset so we can validate/recover if prepended bytes exist
  const eocdAbsOffset = tailStart + eocdOffsetInTail;
  let cdEndOffset = eocdAbsOffset;
  if (
    (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) &&
    eocdAbsOffset >= 20
  ) {
    const locBuf = await readRangeBuffer(blob, eocdAbsOffset - 20, 20);
    const locView = new DataView(locBuf);
    if (locView.getUint32(0, true) === SIG_ZIP64_LOCATOR) {
      const z64EocdOffset = readUint64LE(locView, 8);
      const z64Buf = await readRangeBuffer(blob, z64EocdOffset, 56);
      const z64View = new DataView(z64Buf);
      if (z64View.getUint32(0, true) === SIG_ZIP64_EOCD) {
        totalEntries = readUint64LE(z64View, 32);
        cdSize = readUint64LE(z64View, 40);
        cdOffset = readUint64LE(z64View, 48);
        cdEndOffset = z64EocdOffset;
      }
    }
  }

  if (cdOffset + cdSize > blob.size) {
    const err = new Error('Tệp ZIP bị hỏng hoặc tải chưa hoàn chỉnh (Central Directory vượt kích thước tệp).');
    err.code = 'ZIP_CORRUPT';
    throw err;
  }

  let cdBuf = await readRangeBuffer(blob, cdOffset, cdSize);
  let cdView = new DataView(cdBuf);
  let cdBytes = new Uint8Array(cdBuf);
  let offsetDelta = 0;

  // Validate Central Directory signature; if mismatched (e.g. prepended bytes), try cdEndOffset - cdSize
  if (cdSize >= 4 && cdView.getUint32(0, true) !== SIG_CENTRAL_FILE) {
    const fallbackOffset = cdEndOffset - cdSize;
    if (fallbackOffset >= 0 && fallbackOffset !== cdOffset && fallbackOffset + cdSize <= blob.size) {
      const fbBuf = await readRangeBuffer(blob, fallbackOffset, cdSize);
      const fbView = new DataView(fbBuf);
      if (fbView.getUint32(0, true) === SIG_CENTRAL_FILE) {
        offsetDelta = fallbackOffset - cdOffset;
        cdBuf = fbBuf;
        cdView = fbView;
        cdBytes = new Uint8Array(fbBuf);
      }
    }
  }

  if (cdSize >= 4 && cdView.getUint32(0, true) !== SIG_CENTRAL_FILE) {
    const err = new Error('Tệp ZIP bị hỏng hoặc tải chưa trọn vẹn (sai chữ ký Central Directory).');
    err.code = 'ZIP_CORRUPT';
    throw err;
  }

  const entries = new Map();
  const list = [];
  let pos = 0;
  let parsedRecords = 0;

  while (pos + 46 <= cdBytes.byteLength) {
    if (cdView.getUint32(pos, true) !== SIG_CENTRAL_FILE) {
      break;
    }

    const compressionMethod = cdView.getUint16(pos + 10, true);
    let compressedSize = cdView.getUint32(pos + 20, true);
    let uncompressedSize = cdView.getUint32(pos + 24, true);
    const fileNameLen = cdView.getUint16(pos + 28, true);
    const extraLen = cdView.getUint16(pos + 30, true);
    const commentLen = cdView.getUint16(pos + 32, true);
    let localHeaderOffset = cdView.getUint32(pos + 42, true);

    const nameStart = pos + 46;
    const rawName = utf8Decoder.decode(cdBytes.subarray(nameStart, nameStart + fileNameLen));
    const extraStart = nameStart + fileNameLen;

    if (
      uncompressedSize === 0xffffffff ||
      compressedSize === 0xffffffff ||
      localHeaderOffset === 0xffffffff
    ) {
      const extraSlice = cdBytes.subarray(extraStart, extraStart + extraLen);
      const z64 = parseZip64Extra(
        extraSlice,
        uncompressedSize === 0xffffffff,
        compressedSize === 0xffffffff,
        localHeaderOffset === 0xffffffff,
      );
      if (z64.uncompressedSize !== undefined) uncompressedSize = z64.uncompressedSize;
      if (z64.compressedSize !== undefined) compressedSize = z64.compressedSize;
      if (z64.localHeaderOffset !== undefined) localHeaderOffset = z64.localHeaderOffset;
    }

    pos = extraStart + extraLen + commentLen;
    parsedRecords += 1;

    const normalized = normalizeZipPath(rawName);
    if (!normalized || normalized.endsWith('/')) {
      continue;
    }

    const entry = {
      path: normalized,
      compressionMethod,
      compressedSize,
      uncompressedSize,
      localHeaderOffset: localHeaderOffset + offsetDelta,
      dataOffset: null,
    };

    entries.set(normalized, entry);
    list.push(entry);
  }

  if (totalEntries > 0 && parsedRecords === 0) {
    const err = new Error('Tệp ZIP bị hỏng hoặc tải chưa trọn vẹn (không đọc được mục lục tệp).');
    err.code = 'ZIP_CORRUPT';
    throw err;
  }

  return { entries, list };
}

export async function resolveDataOffset(blob, entry) {
  if (typeof entry.dataOffset === 'number') {
    return entry.dataOffset;
  }
  const lfhBuf = await readRangeBuffer(blob, entry.localHeaderOffset, 30);
  const lfhView = new DataView(lfhBuf);
  if (lfhView.getUint32(0, true) !== SIG_LOCAL_FILE) {
    throw new Error(`Invalid local file header for "${entry.path}"`);
  }
  const fileNameLen = lfhView.getUint16(26, true);
  const extraLen = lfhView.getUint16(28, true);
  entry.dataOffset = entry.localHeaderOffset + 30 + fileNameLen + extraLen;
  return entry.dataOffset;
}

export async function readEntrySlice(blob, entry, start, endInclusive) {
  if (entry.compressionMethod !== 0) {
    throw new Error(`Direct byte-range slice only supports STORE entries (got method ${entry.compressionMethod})`);
  }
  const dataOffset = await resolveDataOffset(blob, entry);
  const safeStart = Math.max(0, start);
  const safeEnd = Math.min(entry.uncompressedSize - 1, endInclusive);
  if (safeStart > safeEnd || entry.uncompressedSize === 0) {
    return new Blob([]);
  }
  return blob.slice(dataOffset + safeStart, dataOffset + safeEnd + 1);
}

export async function readEntryStream(blob, entry) {
  const dataOffset = await resolveDataOffset(blob, entry);
  const rawBlob = blob.slice(dataOffset, dataOffset + entry.compressedSize);

  if (entry.compressionMethod === 0) {
    return rawBlob.stream();
  }
  if (entry.compressionMethod === 8) {
    return rawBlob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  }
  throw new Error(`Phương thức nén ZIP không được hỗ trợ (method=${entry.compressionMethod}) cho "${entry.path}"`);
}

export async function readEntryBytes(blob, entry) {
  const stream = await readEntryStream(blob, entry);
  const response = new Response(stream);
  return new Uint8Array(await response.arrayBuffer());
}

const IGNORED_HTML_BASENAMES = new Set([
  'analytics-frame.html',
  'goodbye.html',
  'blank.html',
  'empty.html',
]);

function scoreHtmlCandidate(path) {
  const lower = path.toLowerCase();
  const segments = lower.split('/');
  const depth = segments.length - 1;
  const base = segments[segments.length - 1];
  const tail2 = segments.slice(-2).join('/');

  // Exact Storyline / Rise / standard web entry priorities (allowing optional 1-level wrapper folder)
  if (base === 'story.html' && depth <= 1) return 100 - depth;
  if (base === 'story_html5.html' && depth <= 1) return 95 - depth;
  if (tail2 === 'scormcontent/index.html' && depth <= 2) return 92 - depth;
  if (tail2 === 'content/index.html' && depth <= 2) return 90 - depth;
  if (base === 'index.html' && depth <= 1) return 88 - depth;
  if (base === 'index_lms.html' && depth <= 1) return 80 - depth;
  if (base === 'index_lms_html5.html' && depth <= 1) return 78 - depth;
  if (tail2 === 'scormdriver/indexapi.html' && depth <= 2) return 75 - depth;

  if (base === 'story.html') return 70 - depth;
  if (base === 'index.html') return 60 - depth;
  if (base === 'index_lms.html') return 55 - depth;
  return Math.max(1, 40 - depth * 5);
}

export function detectEntryHtml(entriesList) {
  const htmlFiles = [];
  for (const item of entriesList || []) {
    const p = normalizeZipPath(typeof item === 'string' ? item : item.path);
    if (!p) continue;
    const lower = p.toLowerCase();
    if (lower.startsWith('__macosx/') || lower.includes('/._')) continue;
    if (!lower.endsWith('.html') && !lower.endsWith('.htm')) continue;
    const base = lower.split('/').pop();
    if (IGNORED_HTML_BASENAMES.has(base)) continue;
    htmlFiles.push(p);
  }

  htmlFiles.sort((a, b) => {
    const diff = scoreHtmlCandidate(b) - scoreHtmlCandidate(a);
    if (diff !== 0) return diff;
    return a.localeCompare(b);
  });

  return {
    primary: htmlFiles[0] || null,
    candidates: htmlFiles,
  };
}

const MIME_MAP = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  js: 'application/javascript; charset=utf-8',
  mjs: 'application/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
  xsd: 'application/xml; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  vtt: 'text/vtt; charset=utf-8',
  srt: 'text/plain; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  aac: 'audio/aac',
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
  eot: 'application/vnd.ms-fontobject',
  pdf: 'application/pdf',
  wasm: 'application/wasm',
};

export function getMimeType(path) {
  const clean = String(path || '').split('?')[0].split('#')[0];
  const dotIdx = clean.lastIndexOf('.');
  if (dotIdx === -1) return 'application/octet-stream';
  const ext = clean.slice(dotIdx + 1).toLowerCase();
  return MIME_MAP[ext] || 'application/octet-stream';
}
