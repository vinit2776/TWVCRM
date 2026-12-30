'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const E = require('../employment');
const { createAttendanceLogic } = require('../attendance-logic');

const TODAY = '2026-12-29';
const NOW = '2026-12-29 10:00:00';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE employees (id TEXT PRIMARY KEY, name TEXT, reports_to TEXT, date_joined TEXT, shift_start TEXT DEFAULT '09:30', shift_end TEXT DEFAULT '18:30',
      last_day TEXT, login_stopped INTEGER NOT NULL DEFAULT 0, left_reason TEXT, handover_to TEXT, left_settled INTEGER NOT NULL DEFAULT 0, away_periods TEXT);
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, employee_id TEXT);
    CREATE TABLE sessions (token TEXT, employee_id TEXT);
    CREATE TABLE login_codes (user_id INTEGER, used_at INTEGER);
    CREATE TABLE email_codes (user_id INTEGER, used_at INTEGER);
    CREATE TABLE email_verifications (user_id INTEGER, closed_at INTEGER);
    CREATE TABLE notifications (employee_id TEXT);
    CREATE TABLE leave_balances (employee_id TEXT);
    CREATE TABLE activity_log (category TEXT, employee_id TEXT, actor_username TEXT);
    CREATE TABLE punches (id INTEGER PRIMARY KEY, employee_id TEXT, timestamp TEXT, direction TEXT, source TEXT, deviation INTEGER DEFAULT 0);
    CREATE TABLE breaks (employee_id TEXT, start_ts TEXT, end_ts TEXT);
    CREATE TABLE deviation_reviews (employee_id TEXT, date TEXT, decision TEXT);
    CREATE TABLE employee_documents (employee_id TEXT);
    CREATE TABLE holidays (date TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE leave_requests (id INTEGER PRIMARY KEY, employee_id TEXT, start_date TEXT, end_date TEXT, leave_type TEXT, status TEXT DEFAULT 'pending', decided_at TEXT, decided_by TEXT, decision_note TEXT);
    INSERT INTO employees (id, name, reports_to) VALUES ('EMP-001', 'Asha', NULL), ('EMP-002', 'Manoj', NULL), ('EMP-003', 'Ravi', 'EMP-002'), ('EMP-004', 'Meera', 'EMP-002');
    INSERT INTO users VALUES (1, 'EMP-001', 'EMP-001'), (2, 'EMP-002', 'EMP-002'), (3, 'EMP-003', 'EMP-003');
    INSERT INTO sessions VALUES ('a', 'EMP-001'), ('m', 'EMP-002');
    INSERT INTO login_codes VALUES (1, NULL), (2, NULL);
    INSERT INTO email_codes VALUES (2, NULL);
    INSERT INTO email_verifications VALUES (1, NULL), (2, NULL);
  `);
  for (const table of ['permission_requests', 'overtime_requests', 'correction_requests', 'field_trips']) {
    db.exec(`CREATE TABLE ${table} (id INTEGER PRIMARY KEY, employee_id TEXT, date TEXT, leave_time TEXT, kind TEXT, status TEXT DEFAULT 'pending', decided_at TEXT, decided_by TEXT, decision_note TEXT)`);
  }
  return db;
}
// Like the server's atomic batch.
function run(db, statements) {
  db.exec('BEGIN');
  try { for (const { sql, args } of statements) db.prepare(sql).run(...args); db.exec('COMMIT'); } catch (err) { db.exec('ROLLBACK'); throw err; }
}
const row = (db, id) => db.prepare('SELECT * FROM employees WHERE id = ?').get(id);
const count = (db, sql, ...args) => db.prepare(`SELECT COUNT(*) AS c FROM ${sql}`).get(...args).c;

test('someone has gone from the day after their last day, or at once if their login was stopped', () => {
  assert.equal(E.hasLeft({ last_day: null }, TODAY), false);
  assert.equal(E.hasLeft({ last_day: TODAY, login_stopped: 0 }, TODAY), false, 'can still punch out');
  assert.equal(E.hasLeft({ last_day: TODAY, login_stopped: 1 }, TODAY), true);
  assert.equal(E.hasLeft({ last_day: '2026-12-28' }, TODAY), true);
  assert.equal(E.hasLeft({ last_day: '2027-01-05' }, TODAY), false);
  assert.equal(E.hasLeft(undefined, TODAY), false);
});

test('the last day counts, later days do not, and days away are skipped after coming back', () => {
  const gone = { last_day: '2026-12-10', login_stopped: 1 };
  assert.deepEqual(['2026-12-10', '2026-12-11'].map(d => E.employedOn(gone, d)), [true, false]);
  const back = { last_day: null, away_periods: '[{"from":"2026-11-15","to":"2026-12-28"}]' };
  assert.deepEqual(['2026-11-14', '2026-11-15', '2026-12-28', '2026-12-29'].map(d => E.employedOn(back, d)), [true, false, false, true]);
  assert.equal(E.employedOn({ away_periods: 'not json' }, TODAY), true);
  assert.equal(E.employedOn({}, TODAY), true, 'rows without the new columns');
});

test('a leaver is in every month they worked and none after', () => {
  const gone = { last_day: '2026-11-15' };
  assert.equal(E.employedBetween(gone, '2026-11-01', '2026-11-30'), true);
  assert.equal(E.employedBetween(gone, '2026-12-01', '2026-12-31'), false);
  const back = { away_periods: '[{"from":"2026-10-15","to":"2026-12-05"}]' };
  assert.deepEqual([['2026-10-01', '2026-10-31'], ['2026-11-01', '2026-11-30'], ['2026-12-01', '2026-12-31']].map(m => E.employedBetween(back, ...m)), [true, false, true]);
});

test('isDate refuses impossible dates', () => {
  assert.deepEqual(['2026-12-29', '2026-02-30', '29-12-2026', '', undefined, ['2026-12-29']].map(E.isDate), [true, false, false, false, false, false]);
});

test('coming back keeps the days in between as away; the next day back leaves no gap', () => {
  const db = setup();
  run(db, [E.markAsLeftStatement('EMP-001', { lastDay: '2026-11-14', reason: 'Resigned' })]);
  run(db, [E.returnStatement(row(db, 'EMP-001'), '2026-12-29')]);
  let e = row(db, 'EMP-001');
  assert.deepEqual([e.last_day, e.left_reason, e.away_periods], [null, null, '[{"from":"2026-11-15","to":"2026-12-28"}]']);
  // A second departure adds to the first one's gap rather than replacing it.
  run(db, [E.markAsLeftStatement('EMP-001', { lastDay: '2026-12-30' })]);
  run(db, [E.returnStatement(row(db, 'EMP-001'), '2027-01-02')]);
  assert.equal(JSON.parse(row(db, 'EMP-001').away_periods).length, 2);
  run(db, [E.markAsLeftStatement('EMP-002', { lastDay: '2026-12-28' })]);
  run(db, [E.returnStatement(row(db, 'EMP-002'), '2026-12-29')]);
  assert.equal(row(db, 'EMP-002').away_periods, null);
});

test('settling logs them out, hands over the team and cancels only requests for later days', async () => {
  const db = setup();
  db.exec(`
    INSERT INTO leave_requests (id, employee_id, start_date) VALUES (1, 'EMP-002', '2026-12-28'), (2, 'EMP-002', '2027-01-04'), (3, 'EMP-001', '2027-01-04');
    INSERT INTO leave_requests (id, employee_id, start_date, status) VALUES (4, 'EMP-002', '2027-01-10', 'approved');
    INSERT INTO correction_requests (id, employee_id, date) VALUES (1, 'EMP-002', '2026-12-20');
    INSERT INTO overtime_requests (id, employee_id, date) VALUES (1, 'EMP-002', '2026-12-30');
  `);
  run(db, [E.markAsLeftStatement('EMP-002', { lastDay: '2026-12-29', handoverTo: 'EMP-003' })]);
  assert.equal((await E.leaversToSettle(db, TODAY)).length, 0, 'not on the last day itself');
  const due = await E.leaversToSettle(db, '2026-12-30');
  assert.deepEqual(due.map(e => e.id), ['EMP-002']);
  run(db, E.settleStatements(due[0], NOW, 5));
  assert.equal((await E.leaversToSettle(db, '2026-12-30')).length, 0);

  assert.equal(count(db, "sessions WHERE employee_id = 'EMP-002'"), 0);
  assert.equal(count(db, 'sessions'), 1, 'nobody else is logged out');
  assert.deepEqual(db.prepare('SELECT used_at FROM login_codes ORDER BY user_id').all().map(r => r.used_at), [null, 5]);
  assert.equal(row(db, 'EMP-004').reports_to, 'EMP-003');
  assert.equal(row(db, 'EMP-003').reports_to, null, 'the new manager does not report to themselves');
  assert.deepEqual(db.prepare('SELECT status FROM leave_requests ORDER BY id').all().map(r => r.status), ['pending', 'rejected', 'pending', 'approved']);
  assert.match(db.prepare('SELECT decision_note FROM leave_requests WHERE id = 2').get().decision_note, /29 Dec 2026/);
  assert.equal(db.prepare('SELECT status FROM overtime_requests').get().status, 'rejected');
  assert.equal(db.prepare('SELECT status FROM correction_requests').get().status, 'pending');
  assert.equal((await E.pendingRequestsOf(db, 'EMP-002')).length, 2);
});

test('a team is not handed to someone who is leaving too', () => {
  const db = setup();
  db.exec("UPDATE employees SET last_day = '2027-01-10' WHERE id = 'EMP-001'");
  run(db, E.settleStatements({ id: 'EMP-002', last_day: '2026-12-28', handover_to: 'EMP-001' }, NOW, 5));
  assert.equal(row(db, 'EMP-004').reports_to, null);
});

test('punches after the chosen last day are noticed, automatic punch-outs are not', async () => {
  const db = setup();
  db.exec(`INSERT INTO punches (employee_id, timestamp, direction, source) VALUES ('EMP-001', '2026-12-20 18:00:00', 'out', 'device'),
    ('EMP-001', '2026-12-21 09:00:00', 'in', 'device'), ('EMP-001', '2026-12-21 18:00:00', 'out', 'device'), ('EMP-001', '2026-12-22 18:00:00', 'out', 'auto')`);
  assert.equal(await E.daysPunchedAfter(db, 'EMP-001', '2026-12-20'), 1);
  assert.equal(await E.daysPunchedAfter(db, 'EMP-001', '2026-12-21'), 0);
});

test('any record, team or manager action blocks a delete, in words and in the database', async () => {
  const blocks = [
    ["INSERT INTO punches (employee_id, timestamp) VALUES ('EMP-001', '2026-12-01 09:00:00')", /1 punch,/],
    ["INSERT INTO breaks (employee_id) VALUES ('EMP-001')", /1 punch,/],
    ["INSERT INTO deviation_reviews (employee_id) VALUES ('EMP-001')", /1 punch,/],
    ["INSERT INTO leave_requests (employee_id) VALUES ('EMP-001')", /1 request,/],
    ["INSERT INTO permission_requests (employee_id) VALUES ('EMP-001')", /1 request,/],
    ["INSERT INTO correction_requests (employee_id) VALUES ('EMP-001')", /1 request,/],
    ["INSERT INTO overtime_requests (employee_id) VALUES ('EMP-001')", /1 request,/],
    ["INSERT INTO field_trips (employee_id) VALUES ('EMP-001')", /1 request,/],
    ["INSERT INTO employee_documents (employee_id) VALUES ('EMP-001')", /1 document,/],
    ["UPDATE employees SET reports_to = 'EMP-001' WHERE id = 'EMP-003'", /1 person reports/],
    ["INSERT INTO activity_log VALUES ('admin', 'EMP-003', 'EMP-001')", /as a manager/],
  ];
  for (const [sql, words] of blocks) {
    const db = setup();
    assert.equal(E.deleteBlocker(await E.recordCounts(db, 'EMP-001')), null);
    db.exec(sql);
    assert.match(E.deleteBlocker(await E.recordCounts(db, 'EMP-001')), words, sql);
    // The same record arriving after that check still stops it, and touches nothing.
    run(db, E.deleteStatements('EMP-001'));
    assert.ok(row(db, 'EMP-001'), sql);
    assert.equal(count(db, "users WHERE employee_id = 'EMP-001'"), 1, sql);
    assert.equal(count(db, "sessions WHERE employee_id = 'EMP-001'"), 1, sql);
  }
  assert.equal(E.deleteBlocker({ punches: 2, requests: 1, documents: 3 }), 'they have 2 punches, 1 request and 3 documents, which salary and reports need');
});

test('deleting removes the profile and login, touches nobody else, and retires the log entries', () => {
  const db = setup();
  db.exec(`INSERT INTO activity_log VALUES ('admin', 'EMP-001', 'admin'), ('sign_in', 'EMP-001', 'EMP-001'), ('sign_in', 'EMP-002', 'EMP-002');
    INSERT INTO leave_balances VALUES ('EMP-001'), ('EMP-002'); INSERT INTO notifications VALUES ('EMP-001');
    UPDATE employees SET handover_to = 'EMP-001' WHERE id = 'EMP-004'`);
  run(db, E.deleteStatements('EMP-001'));
  assert.equal(row(db, 'EMP-001'), undefined);
  for (const table of ['users', 'sessions', 'leave_balances', 'notifications', 'activity_log']) assert.equal(count(db, `${table} WHERE employee_id = 'EMP-001'`), 0, table);
  assert.equal(count(db, 'login_codes'), 1);
  assert.equal(count(db, 'employees'), 3);
  assert.equal(count(db, 'users'), 2);
  assert.equal(count(db, "activity_log WHERE employee_id = 'EMP-001 (deleted)'"), 2, 'the log itself is kept');
  assert.equal(row(db, 'EMP-004').handover_to, null);
});

test('a day after the last day is not employed, even with a punch; the last day still counts', async () => {
  const db = setup();
  db.exec(`UPDATE employees SET last_day = '2026-12-15' WHERE id = 'EMP-001';
    INSERT INTO punches (employee_id, timestamp, direction, source) VALUES
      ('EMP-001', '2026-12-15 09:25:00', 'in', 'device'), ('EMP-001', '2026-12-15 18:35:00', 'out', 'device'),
      ('EMP-001', '2026-12-16 09:25:00', 'in', 'device'), ('EMP-001', '2026-12-16 18:35:00', 'out', 'device')`);
  const { computeDayStatus } = createAttendanceLogic(db);
  assert.equal((await computeDayStatus('EMP-001', '2026-12-15')).status, 'Present');
  const after = await computeDayStatus('EMP-001', '2026-12-16');
  assert.deepEqual([after.status, after.hoursWorked], ['Not Employed', 0]);
  assert.equal((await computeDayStatus('EMP-001', '2026-12-17')).status, 'Not Employed');
  assert.equal((await computeDayStatus('EMP-002', '2026-12-17')).status, 'Absent', 'everyone else is unaffected');
});

test('days worked between a wrong last day and coming back are counted, so the page can warn', async () => {
  const db = setup();
  db.exec(`INSERT INTO punches (employee_id, timestamp, direction, source) VALUES
    ('EMP-001', '2026-12-22 18:30:00', 'out', 'web'), ('EMP-001', '2026-12-23 09:30:00', 'in', 'web'), ('EMP-001', '2026-12-23 18:30:00', 'out', 'web'),
    ('EMP-001', '2026-12-24 09:30:00', 'in', 'device'), ('EMP-001', '2026-12-25 18:30:00', 'out', 'auto'), ('EMP-001', '2026-12-29 00:00:00', 'in', 'web')`);
  assert.equal(await E.daysPunchedAfter(db, 'EMP-001', '2026-12-22', '2026-12-29'), 2, 'not the last day, the first day back or an automatic punch-out');
  assert.equal(await E.daysPunchedAfter(db, 'EMP-001', '2026-12-22', '2026-12-23'), 0, 'back the next day: nothing is lost');
  assert.equal(await E.daysPunchedAfter(db, 'EMP-001', '2026-12-22'), 3);
});
