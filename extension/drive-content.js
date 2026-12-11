// Google Drive content script: detects selected or previewed ZIP/archive files
// (even when renamed without ".zip" suffix or containing "/") and shows
// a 1-click floating button to open story.html / index.html in a new tab.

(() => {
  if (window.__DSV_DRIVE_CONTENT_INSTALLED__) return;
  window.__DSV_DRIVE_CONTENT_INSTALLED__ = true;

  const FAB_ID = 'dsv-open-zip-fab';
  const MENU_ITEM_ID = 'dsv-drive-menu-item';
  let activeZip = null; // { fileId, fileName, authUser, driveHint }
  let lastClickedZip = null;
  let lastClickedAnyFile = null;
  let refreshTimer = null;
  const menuSyncTimers = new Set();

  const ARCHIVE_SRC_RE =
    /(?:\/type\/application\/(?:x-)?zip|x-zip-compressed|\/archive(?:[._/-]|$)|_archive[._-])/i;
  const FOLDER_SRC_RE = /(?:\/type\/application\/vnd\.google-apps\.folder|_folder[._-]|\/folder[._-])/i;
  const FOLDER_LABEL_RE =
    /(?:thư\s*mục\s*google\s*drive|google\s*drive\s*folder|thư\s*mục\s+đã\s+chia\s+sẻ|\bthư\s*mục\s*$|\bfolder\s*$)/i;
  const ARCHIVE_ICON_LABEL_RE =
    /(?:tệp\s*lưu\s*trữ\s*nén|tệp\s*nén|tệp\s*lưu\s*trữ|thư\s*mục\s*nén|compressed\s*archive|compressed\s*\(zipped\)|zip\s*archive|\bzip\b|\barchive\b)/i;
  const ARCHIVE_TEXT_LABEL_RE =
    /(?:tệp\s*lưu\s*trữ\s*nén|tệp\s*nén|tệp\s*lưu\s*trữ|thư\s*mục\s*nén|compressed\s*archive|compressed\s*\(zipped\)|zip\s*archive|\s(?:zip|archive)(?:\s+(?:shared|đã chia sẻ))?$)/i;
  const GENERIC_TYPE_LABEL_RE =
    /^(?:tệp\s*lưu\s*trữ\s*nén|tệp\s*nén|tệp\s*lưu\s*trữ|kho\s*lưu\s*trữ|compressed\s*archive|archive|zip|đã chia sẻ|shared|thêm tác vụ|more actions|thao tác khác.*)$/i;
  const TRAILING_DRIVE_META_RE =
    /\s+(?:tệp\s*lưu\s*trữ\s*nén|tệp\s*nén|tệp\s*lưu\s*trữ|compressed\s*archive|đã\s*chia\s*sẻ|shared)\b.*$/i;

  function getAuthUser() {
    const m = location.pathname.match(/\/u\/(\d+)(?:\/|$)/);
    if (m) return m[1];
    const p = new URLSearchParams(location.search).get('authuser');
    return p && /^\d+$/.test(p) ? p : '0';
  }

  function extractFileIdFromUrl(url) {
    if (!url) return null;
    const m = String(url).match(/\/file\/d\/([a-zA-Z0-9_-]{10,})/);
    if (m) return m[1];
    try {
      const u = new URL(url, location.origin);
      const id = u.searchParams.get('id');
      if (id && /^[a-zA-Z0-9_-]{10,}$/.test(id)) return id;
    } catch {
      // ignore
    }
    return null;
  }

  function isValidDriveId(id) {
    return typeof id === 'string' && /^[a-zA-Z0-9_-]{10,}$/.test(id);
  }

  function extractZipNameFromText(text) {
    if (!text) return null;
    const cleaned = String(text).replace(/\s+/g, ' ').trim();
    // Allow "/" inside Google Drive filenames (Drive permits slashes in file names)
    const match = cleaned.match(/([^\n\r\\:*?"<>|]+\.zip)(?=$|[\s,.)\]"'])/i);
    return match ? match[1].trim() : null;
  }

  function hasArchiveIndicator(container) {
    if (!container) return false;

    const mime = container.getAttribute?.('data-mime-type') || '';
    if (/zip|archive/i.test(mime)) return true;

    const rowAria = container.getAttribute?.('aria-label') || '';
    if (ARCHIVE_TEXT_LABEL_RE.test(rowAria)) return true;

    const nodes =
      container.querySelectorAll?.(
        'img, svg, [role="img"], [data-mime-type], [aria-label], [data-tooltip], [title]',
      ) || [];
    for (const node of nodes) {
      const src = node.getAttribute?.('src') || '';
      if (ARCHIVE_SRC_RE.test(src)) return true;

      const nodeMime = node.getAttribute?.('data-mime-type') || '';
      if (/zip|archive/i.test(nodeMime)) return true;

      const label = [
        node.getAttribute?.('alt'),
        node.getAttribute?.('aria-label'),
        node.getAttribute?.('title'),
        node.getAttribute?.('data-tooltip'),
      ]
        .filter(Boolean)
        .join(' ');
      if (!label) continue;
      const tag = (node.tagName || '').toUpperCase();
      const isIconNode = tag === 'IMG' || tag === 'SVG' || node.getAttribute?.('role') === 'img';
      if (isIconNode ? ARCHIVE_ICON_LABEL_RE.test(label) : ARCHIVE_TEXT_LABEL_RE.test(label)) {
        return true;
      }
    }

    return false;
  }

  function extractDisplayNameFromRow(row) {
    if (!row) return '';

    const nodes = row.querySelectorAll?.('[data-tooltip], [title]') || [];
    for (const node of nodes) {
      const val = (node.getAttribute?.('data-tooltip') || node.getAttribute?.('title') || '')
        .replace(TRAILING_DRIVE_META_RE, '')
        .trim();
      if (!val || val.length < 2) continue;
      if (GENERIC_TYPE_LABEL_RE.test(val)) continue;
      return val;
    }

    const rawText = String(row.innerText || row.textContent || '');
    const firstLine = rawText
      .split(/\r?\n/)
      .map((s) => s.replace(TRAILING_DRIVE_META_RE, '').trim())
      .find((s) => s.length > 0 && !GENERIC_TYPE_LABEL_RE.test(s));
    if (firstLine) return firstLine;

    const rowAria = (row.getAttribute?.('aria-label') || '')
      .replace(TRAILING_DRIVE_META_RE, '')
      .trim();
    return rowAria.slice(0, 120);
  }

  function extractModifiedHintFromRow(row) {
    if (!row) return '';
    const nodes = row.querySelectorAll?.('[aria-label], [data-tooltip], [title]') || [];
    for (const node of nodes) {
      const label =
        node.getAttribute?.('aria-label') ||
        node.getAttribute?.('data-tooltip') ||
        node.getAttribute?.('title') ||
        '';
      if (/^(?:ngày sửa đổi|last modified|modified|đã sửa đổi)/i.test(label.trim())) {
        return label.trim().slice(0, 80);
      }
    }
    return '';
  }

  function extractAnyFileInfoFromElement(el) {
    if (!el) return null;
    const row = el.closest?.('[data-id]');
    if (!row) return null;
    const fileId = row.getAttribute('data-id');
    if (!isValidDriveId(fileId)) return null;
    return {
      fileId,
      fileName: extractDisplayNameFromRow(row) || fileId,
      authUser: getAuthUser(),
      driveHint: extractModifiedHintFromRow(row),
    };
  }

  function isDriveFolderRow(row) {
    if (!row) return false;
    const mime = row.getAttribute?.('data-mime-type') || '';
    if (/vnd\.google-apps\.folder/i.test(mime)) return true;
    const target = row.getAttribute?.('data-target') || '';
    if (/^folder$/i.test(target)) return true;

    const rowAria = row.getAttribute?.('aria-label') || '';
    if (FOLDER_LABEL_RE.test(rowAria)) return true;

    const nodes =
      row.querySelectorAll?.('img, svg, [role="img"], [data-mime-type], [aria-label]') || [];
    for (const node of nodes) {
      const src = node.getAttribute?.('src') || '';
      if (FOLDER_SRC_RE.test(src)) return true;
      const nodeMime = node.getAttribute?.('data-mime-type') || '';
      if (/vnd\.google-apps\.folder/i.test(nodeMime)) return true;
      const aria = node.getAttribute?.('aria-label') || '';
      if (aria && FOLDER_LABEL_RE.test(aria) && !ARCHIVE_TEXT_LABEL_RE.test(aria)) {
        return true;
      }
    }
    return false;
  }

  function extractZipInfoFromElement(el) {
    if (!el) return null;
    const row = el.closest?.('[data-id]');
    if (!row) return null;
    const fileId = row.getAttribute('data-id');
    if (!isValidDriveId(fileId)) return null;
    if (isDriveFolderRow(row)) return null;
    const driveHint = extractModifiedHintFromRow(row);

    // 1. Check explicit ".zip" suffix in tooltip / aria-label / innerText
    const candidates = [
      row.getAttribute('aria-label'),
      row.getAttribute('data-tooltip'),
      ...Array.from(row.querySelectorAll?.('[data-tooltip], [aria-label], [title]') || [])
        .slice(0, 10)
        .map((n) => n.getAttribute?.('data-tooltip') || n.getAttribute?.('aria-label') || n.getAttribute?.('title')),
      row.innerText,
    ];

    for (const text of candidates) {
      const zipName = extractZipNameFromText(text);
      if (zipName) {
        return { fileId, fileName: zipName, authUser: getAuthUser(), driveHint };
      }
    }

    // 2. Also detect Drive ZIP/Archive files that were renamed without ".zip"
    if (hasArchiveIndicator(row)) {
      return {
        fileId,
        fileName: extractDisplayNameFromRow(row) || 'File ZIP',
        authUser: getAuthUser(),
        driveHint,
      };
    }

    return null;
  }

  function findRowByName(fileName) {
    if (!fileName) return null;
    const needle = fileName.toLowerCase();
    const rows = document.querySelectorAll('[data-id]');
    for (const row of rows) {
      const id = row.getAttribute('data-id');
      if (!isValidDriveId(id)) continue;
      const text = (
        row.getAttribute('aria-label') ||
        row.getAttribute('data-tooltip') ||
        row.textContent ||
        ''
      ).toLowerCase();
      if (text.includes(needle)) {
        return { fileId: id, fileName, authUser: getAuthUser() };
      }
    }
    return null;
  }

  function looksLikeArchivePreviewDialog(dlg) {
    if (hasArchiveIndicator(dlg)) return true;
    const snippet = (dlg.textContent || '').slice(0, 2000).toLowerCase();
    return (
      snippet.includes('story.html') ||
      snippet.includes('index_lms.html') ||
      snippet.includes('imsmanifest.xml') ||
      snippet.includes('scormcontent')
    );
  }

  function detectPreviewOverlayZip() {
    // 1. Direct /file/d/<id>/view page
    const urlId = extractFileIdFromUrl(location.href);
    if (urlId) {
      const heading = document.querySelector('[role="heading"], h1, [data-tooltip*=".zip"]')?.textContent?.trim();
      const titleZip = extractZipNameFromText(document.title) || extractZipNameFromText(heading);
      if (titleZip) {
        return { fileId: urlId, fileName: titleZip, authUser: getAuthUser() };
      }
      if (looksLikeArchivePreviewDialog(document.body || document.documentElement)) {
        const cleanTitle = (heading || document.title || 'File ZIP').replace(/\s*-\s*Google Drive$/i, '').trim();
        return { fileId: urlId, fileName: cleanTitle, authUser: getAuthUser() };
      }
    }

    // 2. Drive lightbox ZIP preview overlay inside a folder view
    const dialogs = document.querySelectorAll(
      '[role="dialog"], [aria-modal="true"], [data-target="doc"], .ndfHFb-c4YZDc, [role="presentation"]',
    );
    for (const dlg of dialogs) {
      const rect = dlg.getBoundingClientRect();
      if (rect.width < 300 || rect.height < 200) continue;

      const headingEl = dlg.querySelector(
        '[role="heading"], [data-tooltip*=".zip"], [title*=".zip"], .ndfHFb-c4YZDc-cYSp0e-DARUcf-NnAfwf-i5oIFb',
      );
      const headingText = headingEl?.textContent?.trim() || '';
      const headerZip =
        extractZipNameFromText(dlg.getAttribute('aria-label')) ||
        extractZipNameFromText(headingText) ||
        extractZipNameFromText(dlg.textContent?.slice(0, 600));

      const isArchivePreview = Boolean(headerZip) || looksLikeArchivePreviewDialog(dlg);
      if (!isArchivePreview) continue;

      const displayName = headerZip || headingText || lastClickedZip?.fileName || lastClickedAnyFile?.fileName || 'File ZIP';

      // Resolve fileId from dialog links / attributes -> DOM row match -> last clicked ZIP
      const linkWithId = dlg.querySelector('a[href*="/file/d/"], a[href*="id="]');
      const idFromLink = extractFileIdFromUrl(linkWithId?.getAttribute('href'));
      if (idFromLink) {
        return { fileId: idFromLink, fileName: displayName, authUser: getAuthUser() };
      }

      const dataIdNode = dlg.querySelector('[data-id]');
      const idFromAttr = dataIdNode?.getAttribute('data-id');
      if (isValidDriveId(idFromAttr)) {
        return { fileId: idFromAttr, fileName: displayName, authUser: getAuthUser() };
      }

      const matchedRow = findRowByName(displayName);
      if (matchedRow) return matchedRow;

      if (lastClickedZip?.fileId) {
        return { fileId: lastClickedZip.fileId, fileName: displayName, authUser: getAuthUser() };
      }
      if (lastClickedAnyFile?.fileId) {
        return { fileId: lastClickedAnyFile.fileId, fileName: displayName, authUser: getAuthUser() };
      }
    }

    // 3. Fallback: visible top-bar ZIP title (Google Drive lightbox header without dialog role)
    const topNodes = document.querySelectorAll('[data-tooltip*=".zip"], [aria-label*=".zip"], [role="heading"]');
    for (const node of topNodes) {
      const rect = node.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0 || rect.top > 120) continue;
      if (node.closest('[data-id]')) continue;
      const zipName =
        extractZipNameFromText(node.getAttribute('data-tooltip')) ||
        extractZipNameFromText(node.getAttribute('aria-label')) ||
        extractZipNameFromText(node.textContent);
      if (!zipName) continue;

      const matchedRow = findRowByName(zipName);
      if (matchedRow) return matchedRow;
      if (lastClickedZip?.fileId) {
        return { fileId: lastClickedZip.fileId, fileName: zipName, authUser: getAuthUser() };
      }
    }

    return null;
  }

  function detectSelectedRowZip() {
    const selected = document.querySelectorAll(
      '[data-id][aria-selected="true"], [data-id][data-selected="true"]',
    );
    for (const row of selected) {
      const info = extractZipInfoFromElement(row);
      if (info) return info;
    }
    return null;
  }

  function ensureFab() {
    let fab = document.getElementById(FAB_ID);
    if (!fab) {
      fab = document.createElement('button');
      fab.id = FAB_ID;
      fab.type = 'button';
      fab.className = 'dsv-fab dsv-hidden';
      fab.innerHTML = `
        <span class="dsv-fab-icon" aria-hidden="true">▶</span>
        <span class="dsv-fab-text">
          <span class="dsv-fab-label">Mở xem Story / HTML</span>
          <span class="dsv-fab-sub"></span>
        </span>
      `;
      fab.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!activeZip?.fileId) return;
        chrome.runtime.sendMessage({
          type: 'OPEN_DRIVE_ZIP',
          fileId: activeZip.fileId,
          fileName: activeZip.fileName,
          authUser: activeZip.authUser || getAuthUser(),
          driveHint: activeZip.driveHint || '',
        });
      });
      document.documentElement.appendChild(fab);
      // Force initial layout in hidden state so the very first show animates smoothly upward
      void fab.offsetWidth;
    }
    return fab;
  }

  let isFabVisible = false;
  let fabAnim = null;

  function animateFab(fab, show) {
    if (fabAnim) {
      fabAnim.cancel();
      fabAnim = null;
    }
    if (typeof fab.animate !== 'function') {
      fab.classList.toggle('dsv-hidden', !show);
      return;
    }
    if (show) {
      fab.classList.remove('dsv-hidden');
      fabAnim = fab.animate(
        [
          { opacity: 0, transform: 'translate3d(0, 72px, 0) scale(0.94)' },
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
        ],
        { duration: 320, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'forwards' },
      );
      fabAnim.onfinish = () => {
        if (fabAnim) {
          fabAnim.cancel();
          fabAnim = null;
        }
      };
    } else {
      fab.classList.add('dsv-hidden');
      fabAnim = fab.animate(
        [
          { opacity: 1, transform: 'translate3d(0, 0, 0) scale(1)' },
          { opacity: 0, transform: 'translate3d(0, 72px, 0) scale(0.94)' },
        ],
        { duration: 240, easing: 'cubic-bezier(0.4, 0, 1, 1)', fill: 'forwards' },
      );
      fabAnim.onfinish = () => {
        if (fabAnim) {
          fabAnim.cancel();
          fabAnim = null;
        }
      };
    }
  }

  function renderFab() {
    const fab = ensureFab();
    const shouldShow = Boolean(activeZip?.fileId);

    if (!shouldShow) {
      fab.tabIndex = -1;
      if (isFabVisible) {
        isFabVisible = false;
        animateFab(fab, false);
      } else {
        fab.classList.add('dsv-hidden');
      }
      return;
    }

    const sub = fab.querySelector('.dsv-fab-sub');
    if (sub) {
      sub.textContent = activeZip.fileName || 'File ZIP';
    }
    fab.title = `Mở xem trực tiếp: ${activeZip.fileName || activeZip.fileId}`;
    fab.tabIndex = 0;

    if (!isFabVisible) {
      isFabVisible = true;
      animateFab(fab, true);
    }
  }

  function openZipInViewer(target) {
    if (!target?.fileId) return;
    chrome.runtime.sendMessage({
      type: 'OPEN_DRIVE_ZIP',
      fileId: target.fileId,
      fileName: target.fileName || '',
      authUser: target.authUser || getAuthUser(),
      driveHint: target.driveHint || '',
    });
  }

  function isElementVisible(node, minWidth = 1, minHeight = 1) {
    if (!node) return false;
    if (node.getAttribute?.('aria-hidden') === 'true') return false;
    if (node.style?.display === 'none' || node.style?.visibility === 'hidden') return false;
    if (typeof node.getBoundingClientRect === 'function') {
      const rect = node.getBoundingClientRect();
      if (rect.width < minWidth || rect.height < minHeight) return false;
    }
    return true;
  }

  function isDriveFileActionMenu(menuEl) {
    if (!isElementVisible(menuEl, 80, 60)) return false;
    const items = Array.from(menuEl.querySelectorAll?.('[role="menuitem"]') || []).filter(
      (n) => n.id !== MENU_ITEM_ID,
    );
    if (items.length < 3) return false;

    let hasDownload = false;
    let hasFileAction = false;
    for (const item of items) {
      const txt = String(item.textContent || item.getAttribute?.('aria-label') || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!txt) continue;
      if (/(?:tải xuống|download)/i.test(txt)) hasDownload = true;
      if (/(?:đổi tên|rename|tạo bản sao|make a copy|thông tin về tệp|file information|mở bằng|open with)/i.test(txt)) {
        hasFileAction = true;
      }
      if (hasDownload && hasFileAction) return true;
    }
    return false;
  }

  function closeDriveContextMenu() {
    try {
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true }),
      );
    } catch {
      // ignore in test environments without KeyboardEvent
    }
  }

  function createDriveMenuItem() {
    const item = document.createElement('div');
    item.id = MENU_ITEM_ID;
    item.className = 'dsv-menu-item';
    item.setAttribute('role', 'menuitem');
    item.tabIndex = 0;
    // Outlined Material 3 play_circle icon (20x20, rgb(68, 71, 70)) matching native Drive icons
    item.innerHTML = `
      <span class="dsv-menu-icon" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor">
          <path d="M10 16.5l6-4.5-6-4.5v9zM12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/>
        </svg>
      </span>
      <span class="dsv-menu-label">Mở xem Story / HTML</span>
      <span class="dsv-menu-shortcut">Ctrl+Q</span>
    `;

    const triggerOpen = (e) => {
      e.preventDefault();
      e.stopPropagation();
      const target = item._dsvTarget || activeZip || lastClickedZip;
      closeDriveContextMenu();
      openZipInViewer(target);
    };

    // Prevent Google Drive's global pointerdown/mousedown listeners from closing the menu before click fires
    item.addEventListener('pointerdown', (e) => e.stopPropagation());
    item.addEventListener('mousedown', (e) => e.stopPropagation());
    item.addEventListener('click', triggerOpen);
    item.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        triggerOpen(e);
      }
    });
    return item;
  }

  function removeDriveMenuItem() {
    const existing = document.getElementById(MENU_ITEM_ID);
    if (existing) {
      existing.remove();
    }
  }

  function findMenuInsertionAnchor(targetMenu) {
    const nativeItems = Array.from(targetMenu.querySelectorAll('[role="menuitem"]')).filter(
      (n) => n.id !== MENU_ITEM_ID && isElementVisible(n, 20, 16),
    );
    if (!nativeItems.length) return null;

    // 1. Prefer right before "Chuyển vào thùng rác" / "Move to trash" / "Remove"
    // Note: Drive concatenates shortcut text without space (e.g. "Chuyển vào thùng rácDelete"), so avoid trailing \b
    const trashItem = nativeItems.find((n) => {
      const txt = String(n.textContent || n.getAttribute?.('aria-label') || '').trim();
      return /(?:chuyển vào thùng rác|move to trash|move to bin)/i.test(txt) ||
        /^(?:xóa|xoá|remove)(?:\s|delete|$)/i.test(txt);
    });
    if (trashItem && trashItem.parentNode) {
      const prev = trashItem.previousElementSibling;
      if (prev && prev.getAttribute?.('role') === 'separator' && prev.parentNode === trashItem.parentNode) {
        return { parent: prev.parentNode, before: prev };
      }
      return { parent: trashItem.parentNode, before: trashItem };
    }

    // 2. Fallback for read-only Drive folders (no Trash option): right after last visible native item
    const lastItem = nativeItems[nativeItems.length - 1];
    if (lastItem && lastItem.parentNode) {
      return { parent: lastItem.parentNode, before: lastItem.nextSibling || null };
    }
    return null;
  }

  function syncDriveContextMenu(zipOverride) {
    const targetZip = zipOverride !== undefined ? zipOverride : activeZip;
    if (!targetZip?.fileId) {
      removeDriveMenuItem();
      return false;
    }

    const menus = document.querySelectorAll('[role="menu"]');
    let targetMenu = null;
    for (const m of menus) {
      if (isDriveFileActionMenu(m)) {
        targetMenu = m;
        break;
      }
    }

    if (!targetMenu) {
      return false;
    }

    const anchor = findMenuInsertionAnchor(targetMenu);
    if (!anchor || !anchor.parent) {
      return false;
    }

    let menuItem = document.getElementById(MENU_ITEM_ID);
    if (!menuItem) {
      menuItem = createDriveMenuItem();
    }
    menuItem._dsvTarget = targetZip;
    menuItem.title = `Mở xem trực tiếp: ${targetZip.fileName || targetZip.fileId} (Ctrl+Q)`;

    if (menuItem.parentNode !== anchor.parent || menuItem.nextSibling !== anchor.before) {
      anchor.parent.insertBefore(menuItem, anchor.before);
    }
    return true;
  }

  function scheduleMenuSyncBurst() {
    for (const delay of [0, 45, 130]) {
      const t = setTimeout(() => {
        menuSyncTimers.delete(t);
        syncDriveContextMenu();
      }, delay);
      menuSyncTimers.add(t);
    }
  }

  let refreshDueAt = 0;

  function refreshActiveZip() {
    clearTimeout(refreshTimer);
    refreshTimer = null;
    refreshDueAt = 0;
    activeZip = detectPreviewOverlayZip() || detectSelectedRowZip();
    renderFab();
    syncDriveContextMenu();
  }

  function scheduleRefresh(delay = 140) {
    const due = Date.now() + delay;
    // Never push back an earlier pending refresh
    if (refreshTimer && refreshDueAt <= due) return;
    clearTimeout(refreshTimer);
    refreshDueAt = due;
    refreshTimer = setTimeout(refreshActiveZip, delay);
  }

  function recordPointerTarget(event) {
    if (event.target?.closest?.(`#${FAB_ID}, #${MENU_ITEM_ID}`)) return;
    const anyFile = extractAnyFileInfoFromElement(event.target);
    if (anyFile) {
      lastClickedAnyFile = anyFile;
    }
    const info = extractZipInfoFromElement(event.target);
    if (info) {
      lastClickedZip = info;
      activeZip = info;
      renderFab();
    } else if (anyFile) {
      // Clicked another non-ZIP file/folder row -> slide down immediately (0 ms)
      activeZip = null;
      renderFab();
      removeDriveMenuItem();
    } else {
      scheduleRefresh(16);
    }

    if (
      event.type === 'contextmenu' ||
      event.target?.closest?.('[aria-label*="Thao tác khác"], [aria-label*="More actions"], [data-tooltip*="Thao tác khác"], [data-tooltip*="More actions"]')
    ) {
      scheduleMenuSyncBurst();
    }
  }

  function handleClickOutside(event) {
    if (event.target?.closest?.(`#${FAB_ID}, #${MENU_ITEM_ID}`)) return;
    if (extractZipInfoFromElement(event.target)) return;
    // Drive clears selection on click/pointerup -> refresh on next microtask (0 ms)
    queueMicrotask(refreshActiveZip);
  }

  function isEditableElement(target) {
    if (!target) return false;
    const tag = String(target.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return Boolean(target.isContentEditable);
  }

  function handleShortcutKeydown(event) {
    if (!event || event.repeat) return;
    if (!event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const isQ = event.code === 'KeyQ' || String(event.key || '').toLowerCase() === 'q';
    if (!isQ) return;
    if (isEditableElement(event.target)) return;

    const target = activeZip || detectPreviewOverlayZip() || detectSelectedRowZip();
    if (!target?.fileId) return;

    event.preventDefault();
    event.stopPropagation();
    closeDriveContextMenu();
    openZipInViewer(target);
  }

  if (window.__DSV_TEST_MODE__) {
    window.__DSV_DRIVE_HELPERS__ = {
      extractZipNameFromText,
      hasArchiveIndicator,
      extractDisplayNameFromRow,
      extractZipInfoFromElement,
      extractAnyFileInfoFromElement,
      isDriveFileActionMenu,
      syncDriveContextMenu,
      handleShortcutKeydown,
      setActiveZipForTest(z) {
        activeZip = z;
      },
    };
    return;
  }

  document.addEventListener('pointerdown', recordPointerTarget, true);
  document.addEventListener('click', handleClickOutside, true);
  document.addEventListener('contextmenu', recordPointerTarget, true);
  document.addEventListener('dblclick', recordPointerTarget, true);
  document.addEventListener('keydown', handleShortcutKeydown, true);
  document.addEventListener('keyup', () => scheduleRefresh(40), true);

  const observer = new MutationObserver((mutations) => {
    let sawChildAdd = false;
    for (const m of mutations) {
      if (m.type === 'attributes') {
        // Drive immediately toggled aria-selected / data-selected -> react instantaneously (0 ms)
        refreshActiveZip();
        return;
      }
      if (m.type === 'childList' && m.addedNodes?.length > 0) {
        sawChildAdd = true;
      }
    }
    if (sawChildAdd) {
      syncDriveContextMenu();
    }
    scheduleRefresh(120);
  });
  observer.observe(document.body || document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['aria-selected', 'data-selected'],
  });

  // Support SPA navigation inside Google Drive
  let lastUrl = location.href;
  const urlPollTimer = setInterval(() => {
    if (location.href !== lastUrl) {
      lastUrl = location.href;
      scheduleRefresh(250);
    }
  }, 600);

  window.addEventListener('pagehide', () => {
    observer.disconnect();
    clearInterval(urlPollTimer);
    clearTimeout(refreshTimer);
    for (const t of menuSyncTimers) {
      clearTimeout(t);
    }
    menuSyncTimers.clear();
    if (fabAnim) {
      fabAnim.cancel();
      fabAnim = null;
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'GET_ACTIVE_ZIP') {
      refreshActiveZip();
      sendResponse(activeZip || lastClickedZip || lastClickedAnyFile || null);
      return true;
    }
    return false;
  });

  ensureFab();
  scheduleRefresh(400);
})();
