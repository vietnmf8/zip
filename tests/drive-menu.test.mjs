import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));

function createMenuSandbox(menusList) {
  const code = readFileSync(join(ROOT_DIR, 'extension/drive-content.js'), 'utf8');
  const sentMessages = [];
  const createdById = new Map();

  function makeNode(tagName) {
    const attrs = new Map();
    const listeners = new Map();
    const node = {
      tagName: tagName.toUpperCase(),
      id: '',
      className: '',
      innerHTML: '',
      title: '',
      tabIndex: 0,
      parentNode: null,
      nextSibling: null,
      previousElementSibling: null,
      children: [],
      style: {},
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, ev = { preventDefault() {}, stopPropagation() {} }) {
        for (const fn of listeners.get(type) || []) fn(ev);
      },
      remove() {
        if (this.parentNode) {
          const idx = this.parentNode.children.indexOf(this);
          if (idx !== -1) this.parentNode.children.splice(idx, 1);
          this.parentNode.relink?.();
          this.parentNode = null;
          this.nextSibling = null;
          this.previousElementSibling = null;
        }
        if (this.id) createdById.delete(this.id);
      },
    };
    return node;
  }

  const sandbox = {
    window: { __DSV_TEST_MODE__: true },
    location: new URL('https://drive.google.com/drive/u/0/folders/1abc'),
    URL,
    URLSearchParams,
    document: {
      title: 'Google Drive',
      body: {},
      documentElement: { appendChild() {} },
      createElement(tag) {
        const el = makeNode(tag);
        const proxy = new Proxy(el, {
          set(target, prop, value) {
            target[prop] = value;
            if (prop === 'id' && value) createdById.set(value, proxy);
            return true;
          },
        });
        return proxy;
      },
      getElementById(id) {
        return createdById.get(id) || null;
      },
      querySelector() { return null; },
      querySelectorAll(sel) {
        if (sel === '[role="menu"]') return menusList;
        return [];
      },
      addEventListener() {},
      dispatchEvent() {},
    },
    MutationObserver: class { observe() {} },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage(msg) { sentMessages.push(msg); },
      },
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    queueMicrotask(fn) { fn(); },
  };

  vm.runInNewContext(code, sandbox);
  return { helpers: sandbox.window.__DSV_DRIVE_HELPERS__, sentMessages, createdById };
}

function makeMockMenu(entries) {
  const container = {
    children: [],
    relink() {
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].previousElementSibling = i > 0 ? this.children[i - 1] : null;
        this.children[i].nextSibling = i < this.children.length - 1 ? this.children[i + 1] : null;
      }
    },
    insertBefore(newNode, refNode) {
      const existingIdx = this.children.indexOf(newNode);
      if (existingIdx !== -1) this.children.splice(existingIdx, 1);
      const idx = refNode ? this.children.indexOf(refNode) : -1;
      if (idx === -1) this.children.push(newNode);
      else this.children.splice(idx, 0, newNode);
      newNode.parentNode = container;
      this.relink();
    },
  };

  for (const entry of entries) {
    const spec = typeof entry === 'string' ? { role: 'menuitem', text: entry, visible: true } : entry;
    const node = {
      id: '',
      textContent: spec.text || '',
      parentNode: container,
      previousElementSibling: null,
      nextSibling: null,
      style: {},
      getAttribute(k) { return k === 'role' ? spec.role : null; },
      getBoundingClientRect() {
        if (spec.visible === false) return { width: 0, height: 0 };
        if (spec.role === 'separator') return { width: 260, height: 1 };
        return { width: 260, height: 32 };
      },
    };
    container.children.push(node);
  }
  container.relink();

  return {
    style: {},
    container,
    getAttribute() { return null; },
    getBoundingClientRect() { return { width: 260, height: 320 }; },
    querySelectorAll(sel) {
      if (sel === '[role="menuitem"]') {
        return container.children.filter((c) => c.getAttribute('role') === 'menuitem');
      }
      return container.children;
    },
  };
}

test('syncDriveContextMenu inserts right before separator + Trash with exact real Drive text (including hidden submenu items)', () => {
  // Mirrors real Google Drive DOM dump: concatenated shortcuts ("Chuyển vào thùng rácDelete") and 0x0 hidden submenu items
  const fileMenu = makeMockMenu([
    'Mở bằng',
    { role: 'menuitem', text: 'Xem trướcCtrl+Alt+P', visible: false },
    { role: 'separator' },
    'Tải xuống',
    'Đổi tênCtrl+Alt+E',
    'Tạo bản saoCtrl+C rồi đến Ctrl+V',
    'Chia sẻ',
    'Sắp xếp',
    'Thông tin về tệp',
    { role: 'menuitem', text: 'Khoá', visible: false },
    { role: 'separator' },
    'Chuyển vào thùng rácDelete',
  ]);
  const submenu = makeMockMenu(['ZIP Extractor', 'CloudConvert', 'Kết nối các ứng dụng khác']);

  const { helpers, sentMessages, createdById } = createMenuSandbox([submenu, fileMenu]);

  assert.equal(helpers.isDriveFileActionMenu(submenu), false, 'Should skip Open With submenu');
  assert.equal(helpers.isDriveFileActionMenu(fileMenu), true, 'Should match Drive file action menu');

  const zipTarget = {
    fileId: '1Phan11ZipId123456',
    fileName: 'Phan 1.1.zip',
    authUser: '0',
    driveHint: '10:00',
  };

  const injected = helpers.syncDriveContextMenu(zipTarget);
  assert.equal(injected, true);

  // Verify exact position: immediately before the separator preceding "Chuyển vào thùng rácDelete"
  const children = fileMenu.container.children;
  const injectedIdx = children.findIndex((c) => c.id === 'dsv-drive-menu-item');
  const trashIdx = children.findIndex((c) => c.textContent === 'Chuyển vào thùng rácDelete');
  assert.ok(injectedIdx > 0, 'Injected item should not be at index 0');
  assert.equal(children[injectedIdx + 1].getAttribute('role'), 'separator');
  assert.equal(injectedIdx + 2, trashIdx, 'Injected item should sit right before separator + Trash');

  // Verify Ctrl+Q hint is shown in the menu item markup
  const item = createdById.get('dsv-drive-menu-item');
  assert.ok(item);
  assert.match(item.innerHTML, /Ctrl\+Q/);

  // Clicking injected item sends OPEN_DRIVE_ZIP
  item.dispatch('click');
  assert.equal(sentMessages.length, 1);
  assert.deepEqual({ ...sentMessages[0] }, {
    type: 'OPEN_DRIVE_ZIP',
    fileId: '1Phan11ZipId123456',
    fileName: 'Phan 1.1.zip',
    authUser: '0',
    driveHint: '10:00',
  });

  // Right-clicking a non-ZIP removes the injected menu item cleanly
  const removed = helpers.syncDriveContextMenu(null);
  assert.equal(removed, false);
  assert.equal(createdById.get('dsv-drive-menu-item'), undefined);
  assert.equal(fileMenu.container.children.some((c) => c.id === 'dsv-drive-menu-item'), false);
});

test('syncDriveContextMenu falls back to end of menu on read-only Drive folders without Trash option', () => {
  const readOnlyMenu = makeMockMenu([
    'Mở bằng',
    'Tải xuống',
    'Tạo bản saoCtrl+C rồi đến Ctrl+V',
    'Thông tin về tệp',
  ]);
  const { helpers } = createMenuSandbox([readOnlyMenu]);

  const injected = helpers.syncDriveContextMenu({
    fileId: '1ReadOnlyZipId999',
    fileName: 'Course.zip',
    authUser: '0',
    driveHint: '',
  });
  assert.equal(injected, true);
  const children = readOnlyMenu.container.children;
  assert.equal(children[children.length - 1].id, 'dsv-drive-menu-item');
});

test('Ctrl+Q keyboard shortcut opens active ZIP and ignores editable fields, repeats, or empty selection', () => {
  const { helpers, sentMessages } = createMenuSandbox([]);

  const makeKeyEvent = (overrides = {}) => {
    const ev = {
      ctrlKey: true,
      altKey: false,
      metaKey: false,
      shiftKey: false,
      repeat: false,
      key: 'q',
      code: 'KeyQ',
      target: { tagName: 'DIV', isContentEditable: false },
      defaultPrevented: false,
      stopped: false,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.stopped = true; },
      ...overrides,
    };
    return ev;
  };

  // 1. No active ZIP -> ignored
  const evNoZip = makeKeyEvent();
  helpers.handleShortcutKeydown(evNoZip);
  assert.equal(sentMessages.length, 0);
  assert.equal(evNoZip.defaultPrevented, false);

  // 2. Active ZIP set -> Ctrl+Q opens it
  helpers.setActiveZipForTest({
    fileId: '1ShortcutZipId777',
    fileName: 'Bai 6.zip',
    authUser: '0',
    driveHint: '16:32',
  });
  const evOk = makeKeyEvent();
  helpers.handleShortcutKeydown(evOk);
  assert.equal(evOk.defaultPrevented, true);
  assert.equal(evOk.stopped, true);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].fileId, '1ShortcutZipId777');

  // 3. Typing inside INPUT or contentEditable -> ignored
  const evInput = makeKeyEvent({ target: { tagName: 'INPUT', isContentEditable: false } });
  helpers.handleShortcutKeydown(evInput);
  assert.equal(sentMessages.length, 1);
  assert.equal(evInput.defaultPrevented, false);

  const evEditable = makeKeyEvent({ target: { tagName: 'DIV', isContentEditable: true } });
  helpers.handleShortcutKeydown(evEditable);
  assert.equal(sentMessages.length, 1);

  // 4. Key repeat -> ignored
  const evRepeat = makeKeyEvent({ repeat: true });
  helpers.handleShortcutKeydown(evRepeat);
  assert.equal(sentMessages.length, 1);

  // 5. Modifier combos (Ctrl+Shift+Q) -> ignored
  const evShift = makeKeyEvent({ shiftKey: true });
  helpers.handleShortcutKeydown(evShift);
  assert.equal(sentMessages.length, 1);
});
