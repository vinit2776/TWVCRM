const test = require('node:test');
const assert = require('node:assert');
// server.js builds its database client at import time, so give it a throwaway URL.
process.env.TURSO_DATABASE_URL = process.env.TURSO_DATABASE_URL || 'file::memory:';
const { dateParam } = require('../server.js');

test('a real date is kept', () => {
  assert.strictEqual(dateParam('2026-12-30', 'today'), '2026-12-30');
});

test('anything else gives the fallback', () => {
  for (const raw of [null, '', '"><script>alert(1)</script>', '2026-12-30"><b>', '2026-13-01', '2026-02-30', '30-12-2026']) {
    assert.strictEqual(dateParam(raw, 'today'), 'today', String(raw));
  }
});
