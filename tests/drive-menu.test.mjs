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
          this.parentNode = null;
          this.nextSibling = null;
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

function makeMockMenu(labels) {
  const container = {
    children: [],
    insertBefore(newNode, refNode) {
      const idx = this.children.indexOf(refNode);
      if (idx === -1) this.children.push(newNode);
      else this.children.splice(idx, 0, newNode);
      newNode.parentNode = container;
      newNode.nextSibling = refNode;
    },
  };

  const items = labels.map((text) => {
    const item = {
      id: '',
      textContent: text,
      parentNode: container,
      getAttribute(k) { return k === 'role' ? 'menuitem' : null; },
    };
    container.children.push(item);
    return item;
  });

  return {
    style: {},
    container,
    getAttribute() { return null; },
    getBoundingClientRect() { return { width: 260, height: 320 }; },
    querySelectorAll(sel) {
      if (sel === '[role="menuitem"]') return container.children;
      return items;
    },
  };
}

test('syncDriveContextMenu injects native-style item at top of Google Drive file menu for ZIP and triggers OPEN_DRIVE_ZIP', () => {
  const fileMenu = makeMockMenu([
    'Mở bằng',
    'Tải xuống',
    'Đổi tên Ctrl+Alt+E',
    'Tạo bản sao',
    'Chia sẻ',
    'Chuyển vào thùng rác Delete',
  ]);
  const submenu = makeMockMenu(['Zip Extractor', 'CloudConvert', 'Kết nối ứng dụng khác']);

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
  assert.equal(fileMenu.container.children[0].id, 'dsv-drive-menu-item');
  assert.equal(fileMenu.container.children[1].textContent, 'Mở bằng');

  // Clicking injected item sends OPEN_DRIVE_ZIP
  const item = createdById.get('dsv-drive-menu-item');
  assert.ok(item);
  item.dispatch('click');
  assert.equal(sentMessages.length, 1);
  assert.deepEqual({ ...sentMessages[0] }, {
    type: 'OPEN_DRIVE_ZIP',
    fileId: '1Phan11ZipId123456',
    fileName: 'Phan 1.1.zip',
    authUser: '0',
    driveHint: '10:00',
  });

  // Right-clicking a non-ZIP removes the injected menu item from the reused Drive menu
  const removed = helpers.syncDriveContextMenu(null);
  assert.equal(removed, false);
  assert.equal(createdById.get('dsv-drive-menu-item'), undefined);
  assert.equal(fileMenu.container.children[0].textContent, 'Mở bằng');
});
