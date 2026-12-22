'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { fileLinkAttrs, fileViewerHtml, PDFJS_PATH, PDFJS_FILES } = require('../file-viewer');

test('fileLinkAttrs escapes uploaded file names', () => {
  const attrs = fileLinkAttrs('/leave/certificate?id=1', 'Medical certificate', `A "x" <img src=x onerror='y'>.pdf`);
  assert.match(attrs, /href="\/leave\/certificate\?id=1"/);
  assert.ok(!/[<>']/.test(attrs));
  assert.equal(attrs.split('"').length - 1, 10); // only the five attributes' own quotes
});

test('the viewer script parses and the PDF.js files it loads exist', () => {
  for (const lang of ['en', 'ta']) {
    const html = fileViewerHtml(lang);
    assert.ok(!html.includes('"viewer.'), 'every viewer string is translated');
    assert.doesNotThrow(() => new Function(html.match(/<script>([\s\S]*)<\/script>/)[1]));
  }
  for (const file of PDFJS_FILES) assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', PDFJS_PATH, file)), file);
});
