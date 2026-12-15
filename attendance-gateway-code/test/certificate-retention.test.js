'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { purgeExpiredCertificates, certificatePurgeCutoff, CERTIFICATE_RETENTION_DAYS } = require('../certificate-retention');

function setup() {
  const raw = new DatabaseSync(':memory:');
  raw.exec(`
    CREATE TABLE leave_requests (id INTEGER PRIMARY KEY, status TEXT, decided_at TEXT);
    CREATE TABLE leave_certificates (id INTEGER PRIMARY KEY, leave_request_id INTEGER, data BLOB NOT NULL,
      employee_id TEXT, size_bytes INTEGER, check_status TEXT, check_summary TEXT, purged_at TEXT);
  `);
  const db = { prepare: sql => { const st = raw.prepare(sql); return { all: async (...a) => st.all(...a) }; } };
  return { raw, db };
}

const pad = n => String(n).padStart(2, '0');
const fmt = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;

test('deletes the image 30 days after the decision, keeps the check result and pending ones', async () => {
  const { raw, db } = setup();
  raw.exec(`
    INSERT INTO leave_requests VALUES (1, 'approved', '2026-10-01 10:00:00'), (2, 'rejected', '2026-11-30 10:00:00'),
      (3, 'pending', NULL), (4, 'rejected', '2026-10-15 09:00:00');
    INSERT INTO leave_certificates VALUES
      (10, 1, X'FFD8FF', 'EMP-001', 3, 'ok', 'Name and dates match the leave.', NULL),
      (11, 2, X'FFD8FF', 'EMP-002', 3, 'flagged', 'x', NULL),
      (12, 3, X'FFD8FF', 'EMP-003', 3, 'not_checked', '', NULL),
      (13, 4, X'', 'EMP-004', 0, 'ok', 'y', '2026-11-20 03:00:00');
  `);
  const now = new Date('2026-12-08T10:00:00');
  const purged = await purgeExpiredCertificates(db, fmt(now), certificatePurgeCutoff(now, fmt));
  assert.deepEqual(purged.map(r => [r.id, r.leave_request_id, r.employee_id]), [[10, 1, 'EMP-001']]);
  const rows = raw.prepare('SELECT id, length(data) AS len, size_bytes, check_summary, purged_at FROM leave_certificates ORDER BY id').all();
  assert.deepEqual(rows.map(r => [r.id, r.len, r.purged_at !== null]), [[10, 0, true], [11, 3, false], [12, 3, false], [13, 0, true]]);
  assert.equal(rows[0].check_summary, 'Name and dates match the leave.');
  assert.equal(rows[3].purged_at, '2026-11-20 03:00:00');
});

test('the cutoff is exactly the retention period before now', () => {
  const now = new Date('2026-12-08T10:00:00');
  assert.equal(certificatePurgeCutoff(now, fmt), fmt(new Date(now.getTime() - CERTIFICATE_RETENTION_DAYS * 86400000)));
  assert.equal(CERTIFICATE_RETENTION_DAYS, 30);
});
