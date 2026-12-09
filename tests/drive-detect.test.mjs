import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function loadDriveHelpers() {
  const code = readFileSync(new URL('../extension/drive-content.js', import.meta.url), 'utf8');
  const sandbox = {
    window: { __DSV_TEST_MODE__: true },
    location: new URL('https://drive.google.com/drive/u/0/recent'),
    URL,
    URLSearchParams,
    document: {
      title: 'Gần đây - Google Drive',
      body: {},
      documentElement: { appendChild() {} },
      addEventListener() {},
      querySelector() { return null; },
      querySelectorAll() { return []; },
      getElementById() { return null; },
    },
    MutationObserver: class { observe() {} },
    chrome: {
      runtime: {
        onMessage: { addListener() {} },
        sendMessage() {},
      },
    },
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
  };
  vm.runInNewContext(code, sandbox);
  return sandbox.window.__DSV_DRIVE_HELPERS__;
}

function makeMockRow({
  id,
  ariaLabel = '',
  tooltip = '',
  innerText = '',
  mimeType = '',
  imgSrc = '',
  imgAlt = '',
  imgAriaLabel = '',
  nameTooltip = '',
}) {
  const children = [];
  if (imgSrc || imgAlt || imgAriaLabel) {
    children.push({
      tagName: 'IMG',
      getAttribute(attr) {
        if (attr === 'src') return imgSrc || null;
        if (attr === 'alt') return imgAlt || null;
        if (attr === 'aria-label') return imgAriaLabel || null;
        return null;
      },
    });
  }
  if (nameTooltip) {
    children.push({
      tagName: 'SPAN',
      textContent: nameTooltip,
      getAttribute(attr) {
        if (attr === 'data-tooltip') return nameTooltip;
        return null;
      },
    });
  }

  const row = {
    innerText,
    textContent: innerText || nameTooltip || ariaLabel,
    getAttribute(attr) {
      if (attr === 'data-id') return id;
      if (attr === 'aria-label') return ariaLabel || null;
      if (attr === 'data-tooltip') return tooltip || null;
      if (attr === 'data-mime-type') return mimeType || null;
      return null;
    },
    closest(sel) {
      return sel === '[data-id]' ? row : null;
    },
    querySelectorAll(sel) {
      if (sel.includes('img')) {
        return children.filter((c) => c.tagName === 'IMG');
      }
      if (sel.includes('[data-tooltip]')) {
        return children.filter((c) => c.getAttribute('data-tooltip') || c.getAttribute('aria-label'));
      }
      return children;
    },
  };
  return row;
}

test('extractZipNameFromText supports Vietnamese names and slashes inside Drive filenames', () => {
  const h = loadDriveHelpers();
  assert.equal(
    h.extractZipNameFromText('Bài 6 - khách hàng Điếc/khiếm thính.zip'),
    'Bài 6 - khách hàng Điếc/khiếm thính.zip',
  );
  assert.equal(
    h.extractZipNameFromText('[Mở tua] Bài 15. Hướng dẫn theo dõi.zip Tệp nén'),
    '[Mở tua] Bài 15. Hướng dẫn theo dõi.zip',
  );
});

test('extractZipInfoFromElement detects ZIP renamed without .zip suffix via Drive MIME icon', () => {
  const h = loadDriveHelpers();
  const row = makeMockRow({
    id: '1AbCdEfGhIjKlMnOpQrStUv',
    nameTooltip:
      'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính',
    innerText:
      'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính\n16:32\ntôi\n52,5 MB',
    imgSrc: 'https://drive-thirdparty.googleusercontent.com/16/type/application/zip',
    imgAlt: 'Tệp nén',
  });

  const info = h.extractZipInfoFromElement(row);
  assert.ok(info, 'Should detect ZIP file even without .zip in name');
  assert.equal(info.fileId, '1AbCdEfGhIjKlMnOpQrStUv');
  assert.equal(
    info.fileName,
    'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính',
  );
});

test('extractZipInfoFromElement detects ZIP without .zip suffix via Vietnamese row aria-label', () => {
  const h = loadDriveHelpers();
  const row = makeMockRow({
    id: '1XyZ9876543210AbCdEf',
    ariaLabel: 'Bài 6 - Giao tiếp khách hàng Tệp nén Đã sửa đổi 16:32',
    nameTooltip: 'Bài 6 - Giao tiếp khách hàng',
    imgAlt: 'Tệp nén',
  });

  const info = h.extractZipInfoFromElement(row);
  assert.ok(info);
  assert.equal(info.fileId, '1XyZ9876543210AbCdEf');
  assert.equal(info.fileName, 'Bài 6 - Giao tiếp khách hàng');
});

test('extractZipInfoFromElement detects real Google Drive Vietnamese child label "Tệp lưu trữ nén"', () => {
  const h = loadDriveHelpers();
  const childLabelDiv = {
    tagName: 'DIV',
    textContent:
      'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính',
    getAttribute(attr) {
      if (attr === 'aria-label') {
        return 'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính Tệp lưu trữ nén Đã chia sẻ';
      }
      return null;
    },
  };
  const ownerImg = {
    tagName: 'IMG',
    getAttribute(attr) {
      if (attr === 'src') return 'https://lh3.googleusercontent.com/a/avatar=s24-k-mo';
      if (attr === 'alt') return 'Người sở hữu: tôi';
      return null;
    },
  };
  const row = {
    innerText:
      'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính\n16:32\ntôi\n52,5 MB',
    textContent:
      'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính',
    getAttribute(attr) {
      if (attr === 'data-id') return '19fwYQsKvklyDkh3DbBL6K0O9Wv2OVF0C';
      return null;
    },
    closest(sel) {
      return sel === '[data-id]' ? row : null;
    },
    querySelectorAll(sel) {
      if (sel.includes('img') && !sel.includes('[aria-label]')) return [ownerImg];
      return [childLabelDiv, ownerImg];
    },
  };

  const info = h.extractZipInfoFromElement(row);
  assert.ok(info, 'Should detect ZIP via child aria-label "Tệp lưu trữ nén"');
  assert.equal(info.fileId, '19fwYQsKvklyDkh3DbBL6K0O9Wv2OVF0C');
  assert.equal(
    info.fileName,
    'Bài 6 - Một số câu giao tiếp cơ bản để cán bộ ngân hàng giao tiếp với khách hàng Điếc/khiếm thính',
  );
});

test('extractZipInfoFromElement ignores PDF, Google Docs, Sheets, and folders', () => {
  const h = loadDriveHelpers();
  const pdfRow = makeMockRow({
    id: '1PdfFileId1234567890',
    nameTooltip: 'Bài 5.pdf',
    innerText: 'Bài 5.pdf\n16:11\ntôi\n12,5 MB',
    imgSrc: 'https://drive-thirdparty.googleusercontent.com/16/type/application/pdf',
    imgAlt: 'PDF',
  });
  assert.equal(h.extractZipInfoFromElement(pdfRow), null);

  const docRow = makeMockRow({
    id: '1DocFileId1234567890',
    nameTooltip: 'LX_YC VVOB',
    innerText: 'LX_YC VVOB\n16:29\ntôi\n8,7 MB',
    imgSrc: 'https://drive-thirdparty.googleusercontent.com/16/type/application/vnd.google-apps.document',
    imgAlt: 'Google Tài liệu',
  });
  assert.equal(h.extractZipInfoFromElement(docRow), null);
});
