# Drive Story Viewer — Design Spec

Date: 2026-12-09

## 1. Goal & Scope
Enable Instructional Designers / LXD team members to select any `.zip` e-learning package on Google Drive (Articulate Storyline 360, Articulate Rise 360, or general SCORM/HTML5 packages) and open its main HTML entry file (`story.html`, `scormcontent/index.html`, `index.html`, `index_lms.html`) in a new Chrome tab with **1 click**, without manually downloading or extracting files. Also supports opening local `.zip` files by drag-and-drop without manual extraction.

**Privacy & Zero-Upload Guarantee:** 100% of ZIP data stays inside the user's local Chrome browser (OPFS). No course files are ever uploaded to any external server.

## 2. Architecture (Approach 1: Extension + Static HTTPS Client-Side Viewer)

Articulate Storyline 360 requires `'unsafe-inline'` and `'unsafe-eval'` CSP permissions, which Chrome Extension Manifest V3 forbids on `chrome-extension://` pages. Therefore, the system consists of two decoupled folders in one repository:

1. **`viewer/` (Static Client-Side Web App — Zero Backend, Zero Runtime Dependencies)**
   - Hosted once on any static HTTPS host (GitHub Pages, Cloudflare Pages, Netlify, or internal VPS) — or `http://127.0.0.1:4173` during local development.
   - Contains only static HTML/CSS/ES modules (~25 KB total). Cached offline by its own Service Worker after first visit.
   - Stores ZIP files locally in Chrome **OPFS (Origin Private File System)** and serves entries on-demand via a standard Web **Service Worker** (`sw.js`) under `<scope>/preview/<cacheKey>/<entryPath>`.
   - Because it runs on a normal HTTPS/localhost origin, Storyline 360, Rise 360, SCORM, inline scripts, `eval()`, `localStorage`, and `<video>`/`<audio>` `206 Partial Content` range seeking all work 100% natively.

2. **`extension/` (Chrome Extension Manifest V3 — Zero Build Step)**
   - Runs on `https://drive.google.com/*` to detect `.zip` files in both the **Preview overlay** and the **Folder list/grid**, injecting a clean 1-click **`▶ Mở xem`** action and a Chrome right-click context menu item.
   - Uses the user's existing Chrome Google Drive session (`credentials: 'include'`) and current `authuser` (`/u/0/`, `/u/1/`, etc.) to download ZIP files directly without OAuth setup, automatically bypassing Google Drive's >100 MB virus-scan confirmation page.
   - Streams downloaded bytes in 1 MB base64 chunks over a `chrome.runtime.Port` with backpressure to `viewer-bridge.js`, which transfers `ArrayBuffer` zero-copy via `window.postMessage` into `viewer.js` -> OPFS.

## 3. Core Modules & Interfaces

### `viewer/`
- `viewer/zip-reader.js` (ES module, works in Browser + SW + Node 20 tests)
  - `parseZipIndex(blob)` -> `Promise<{ entries: Map<string, ZipEntry>, list: ZipEntry[] }>`
    - Reads EOCD (with ZIP64 support) and Central Directory from the end of a `Blob`/`File` without loading the file into RAM.
    - Normalizes `\` -> `/`, strips leading `./` and `/`, decodes UTF-8 Vietnamese filenames cleanly.
  - `resolveDataOffset(blob, entry)` -> `Promise<number>` (reads 30-byte Local File Header to get exact data start).
  - `readEntryStream(blob, entry)` -> `Promise<ReadableStream>` (`STORE` method 0 via `blob.slice().stream()`; `DEFLATE` method 8 via `DecompressionStream('deflate-raw')`).
  - `readEntrySlice(blob, entry, start, end)` -> `Promise<Blob>` (direct O(1) byte-range slice for `STORE` entries).
  - `detectEntryHtml(entriesList)` -> `{ primary: string | null, candidates: string[] }`
    - Priority: `story.html` -> `scormcontent/index.html` -> `content/index.html` -> `index.html` -> `index_lms.html` -> shallowest `.html` (excluding `analytics-frame.html`, `goodbye.html`, `__MACOSX/*`). Supports single wrapper parent folder (e.g. `Bai3/story.html`).
  - `getMimeType(path)` -> MIME string covering HTML, JS, CSS, JSON, XML, SVG, PNG, JPG, GIF, WEBP, MP4, WEBM, MP3, OGG, WAV, M4A, WOFF, WOFF2, TTF, OTF, VTT, PDF, etc.
- `viewer/storage.js`
  - OPFS helper managing `zips/<cacheKey>.zip`, `extracted/<cacheKey>/<hash>` (for Range requests on `DEFLATE` entries), and `meta/index.json` (LRU cache metadata, automatic cleanup keeping recent entries within configurable cap, default 5 files / 1.5 GB).
- `viewer/scorm-mock.js`
  - Lightweight SCORM 1.2 (`window.API`) and SCORM 2004 (`window.API_1484_11`) stub mounted on `viewer/index.html` (`window.parent` of course iframe) so `index_lms.html` initializes cleanly without LMS error dialogs.
- `viewer/sw.js`
  - Caches viewer shell assets for offline use.
  - Intercepts requests under `<scope>/preview/<cacheKey>/<entryPath>`.
  - Lazily loads/caches the ZIP Central Directory from OPFS, serves files with accurate `Content-Type`, `Accept-Ranges: bytes`, and full `206 Partial Content` byte-range support (O(1) slice for `STORE`; decompress-once-to-OPFS for ranged `DEFLATE`).
- `viewer/index.html`, `viewer/styles.css`, `viewer/viewer.js`
  - Minimal full-screen layout:
    - When opened with `?driveId=...`: checks OPFS cache first (instant open if cached and not `forceReload=1`); otherwise requests download via `window.postMessage`, renders clean progress bar (`%` and MB), writes stream to OPFS, parses Central Directory, and mounts `<iframe id="stage">` full-screen.
    - Tiny collapsible floating pill/control in top-right corner (`auto-hidden` / unobtrusive): switch HTML entry (when multiple exist), reload from Drive, open local ZIP, clear cache.
    - When opened with no query params: clean minimal drag-and-drop card for local `.zip` files + recent cached items list.

### `extension/`
- `extension/manifest.json` (MV3)
  - Permissions: `contextMenus`, `storage`, `tabs`, `scripting`
  - Host permissions: `https://drive.google.com/*`, `https://drive.usercontent.google.com/*`, `https://*.googleusercontent.com/*`, `http://localhost/*`, `http://127.0.0.1/*`, `https://*.github.io/*`, `https://*.pages.dev/*`, `https://*.netlify.app/*`
- `extension/config.js`
  - `DEFAULT_VIEWER_URL` (single place to configure team-wide HTTPS viewer URL; defaults to `http://127.0.0.1:4173` until deployed, overridable in popup via `chrome.storage.sync`).
- `extension/drive-download.js`
  - Pure helper functions (unit-testable in Node): `buildDriveDownloadUrl(fileId, authUser)`, `extractConfirmDownloadUrl(html, baseUrl)`, `isHtmlContentType(contentType)`.
- `extension/drive-content.js`
  - Detects `authuser` from `location.pathname`.
  - Tracks selected/right-clicked `.zip` rows (`[data-id]`) and Google Drive ZIP Preview modal overlays.
  - Injects a single crisp **`▶ Mở xem`** button on the Drive ZIP preview bar and a compact floating **`▶ Mở xem`** pill when a `.zip` file is selected in a folder.
  - Sends `OPEN_DRIVE_ZIP` to `background.js` on click.
- `extension/background.js`
  - Creates Chrome context menu **`▶ Mở xem Story/HTML`** on `https://drive.google.com/*`.
  - Handles `OPEN_DRIVE_ZIP`: opens new Viewer tab with `#driveId=...&name=...&authuser=...`.
  - Handles `zip-stream` Port from `viewer-bridge.js`: downloads ZIP from Drive with `credentials: 'include'`, automatically resolves >100 MB virus-scan HTML confirmation pages, streams 1 MB base64 chunks with ACK backpressure, and reports clean Vietnamese errors on failure (401/403/404/network/not-a-zip).
- `extension/viewer-bridge.js`
  - Content script bridging `window.postMessage` <-> `chrome.runtime.connect({ name: 'zip-stream' })`, decoding base64 chunks to `Uint8Array` and transferring `ArrayBuffer` zero-copy to the page.
- `extension/popup.html`, `extension/popup.js`
  - Minimal popup: 1 button to open Viewer (for local `.zip` drop) + optional Viewer URL field so team/user can point to their deployed HTTPS URL without editing code.

## 4. Error Handling & Edge Cases
- **Large Drive files (>100 MB):** Automatically parses Google's virus-scan HTML confirmation form (`id="download-form"` / `confirm` / `uuid` / `at`) and retries download seamlessly.
- **Multi-account Google Drive (`/u/0/`, `/u/1/`):** Captures `authuser` from the active Drive tab URL and passes it through all download requests.
- **No access / session expired / non-ZIP file:** Detects non-ZIP response (`PK` magic header check `0x50 0x4B`) or HTTP 401/403/404 and displays a clear Vietnamese error message with a retry button and link to open the Drive file.
- **No HTML inside ZIP:** Shows clear message listing top files in the ZIP so the user knows immediately.
- **ZIP with single wrapper folder (`Bai3/story.html`):** Auto-detected and served cleanly with relative paths preserved.
- **Hard refresh (`F5`) on Viewer tab:** Re-opens from OPFS cache seamlessly via `driveId` URL parameter.

## 5. Verification Plan
1. **Unit Tests (`node --test`)**:
   - `tests/zip-reader.test.mjs`: Tests ZIP Central Directory parsing (`STORE` + `DEFLATE`), UTF-8 Vietnamese filenames, nested Storyline 360 / Rise 360 / SCORM entry detection, `Range` slicing, MIME mapping, and corrupt ZIP rejection using real ZIP archives generated with Python `zipfile`.
   - `tests/drive-download.test.mjs`: Tests Google Drive URL construction (`/u/0/`, `/u/1/`), >100 MB virus-scan HTML form extraction, and Drive file ID extraction helpers.
2. **End-to-End Browser Verification**:
   - Generate a realistic mini Storyline 360 SCORM ZIP fixture (`story.html` with inline `<script>`, `eval()` test, `html5/data/js/data.js`, `story_content/clip.mp4` byte-range media, `index_lms.html` calling `window.parent.API.LMSInitialize("")`, Vietnamese filename).
   - Serve `viewer/` locally on `http://127.0.0.1:4173`, test Service Worker registration, OPFS upload, on-demand HTML/JS/CSS/Range serving, and SCORM mock API in a real headless/live browser or test script.
   - Validate `extension/manifest.json` structure and JS syntax across every extension file.
