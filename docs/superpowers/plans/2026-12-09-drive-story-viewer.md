# Drive Story Viewer Implementation Plan

> **For agentic workers:** Follow TDD (write failing test -> verify failure -> implement minimal code -> verify pass -> commit) and verify end-to-end before completion.

**Goal:** Build a Chrome Extension (MV3) + zero-dependency static client-side Viewer (Service Worker + OPFS) that lets users open `.zip` Storyline 360 / Rise 360 / SCORM packages from Google Drive (or local disk) in 1 click directly in a new Chrome tab.

**Architecture:** `extension/` integrates with Google Drive (`drive-content.js`, `background.js`, `viewer-bridge.js`) to stream ZIP files directly from the user's Google Drive session to `viewer/`, where `viewer.js` writes to Chrome OPFS and `sw.js` serves `story.html` / `index.html` and assets on-demand with full CSP freedom and `206 Partial Content` media seeking.

**Tech Stack:** Vanilla ES Modules (JavaScript), Chrome Extensions Manifest V3, Web Service Workers, OPFS (`navigator.storage.getDirectory`), native `DecompressionStream('deflate-raw')`, Node.js 20 built-in `node:test`.

## Global Constraints
- Zero runtime npm dependencies in `viewer/` and `extension/` (works 100% offline once shell is cached; no build step required).
- 100% local ZIP processing in Chrome OPFS; zero course bytes uploaded externally.
- Works both at root origin (`http://127.0.0.1:4173/`, `https://app.pages.dev/`) and subpath (`https://user.github.io/repo/`).
- Handles 100–500 MB Google Drive ZIPs (virus-scan confirmation + chunked streaming + on-demand reading + `206 Partial Content`).

---

### Task 1: Core ZIP Reader & Entry HTML Detector (`viewer/zip-reader.js`)
- Create `tests/zip-reader.test.mjs` testing EOCD/Central Directory parsing (`STORE` + `DEFLATE`), UTF-8 Vietnamese filenames, wrapper folders, Storyline/Rise/SCORM entry detection, `readEntrySlice`, `readEntryStream`, `getMimeType`, and invalid ZIP errors.
- Implement `viewer/zip-reader.js` cleanly with ZIP64 + UTF-8 + Local Header offset resolution.
- Run `node --test tests/zip-reader.test.mjs` and verify all tests pass.

### Task 2: Static Viewer Shell, OPFS Storage, SCORM Mock & Service Worker (`viewer/*`)
- Create `viewer/storage.js` (OPFS ZIP storage, extracted-entry cache, LRU cleanup metadata).
- Create `viewer/scorm-mock.js` (SCORM 1.2 `window.API` + SCORM 2004 `window.API_1484_11`).
- Create `viewer/sw.js` (shell offline cache + `/preview/<cacheKey>/<path>` on-demand ZIP serving with `206 Partial Content` for both `STORE` and `DEFLATE`).
- Create `viewer/index.html`, `viewer/styles.css`, `viewer/viewer.js` (minimal 1-click full-screen player + progress bar + unobtrusive corner pill + local `.zip` dropzone fallback).
- Create `start-viewer.bat` / `scripts/serve-viewer.mjs` for instant local server testing.

### Task 3: Google Drive Download & DOM Helpers (`extension/drive-download.js`, `extension/drive-dom.js`)
- Create `tests/drive-download.test.mjs` testing Drive URL generation with `authuser`, >100 MB virus-scan HTML form extraction, `PK` ZIP signature validation, and Drive URL/DOM fileId extraction.
- Implement `extension/drive-download.js` and `extension/drive-dom.js`.
- Run `node --test tests/drive-download.test.mjs` and verify all tests pass.

### Task 4: Chrome Extension MV3 (`extension/*`)
- Create clean SVG/PNG icons (`extension/icons/icon16.png`, `icon48.png`, `icon128.png`).
- Create `extension/config.js`, `extension/manifest.json`, `extension/drive-content.js`, `extension/viewer-bridge.js`, `extension/background.js`, `extension/popup.html`, `extension/popup.js`.
- Verify JS syntax of every file (`node --check`) and `manifest.json` validity.

### Task 5: End-to-End Verification & Team Setup Guide
- Generate realistic mini Storyline 360 ZIP fixture (including inline `<script>`, `eval()`, `story_content/media.mp4`, Vietnamese filename, `index_lms.html` using `window.parent.API`).
- Run full test suite (`node --test`) + live local viewer server verification.
- Write clear Vietnamese `README.md` with 30-second install steps for the team and 10-second free HTTPS deploy steps (Cloudflare Pages / GitHub Pages).
