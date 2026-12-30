'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const ALERTS = require('../request-alerts');

const TODAY = '2026-12-15';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE employees (id TEXT PRIMARY KEY, name TEXT, email TEXT, confirmed_email TEXT, last_day TEXT, login_stopped INTEGER DEFAULT 0);
    CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, role TEXT, employee_id TEXT);
    CREATE TABLE leave_requests (id INTEGER PRIMARY KEY, employee_id TEXT, leave_type TEXT, start_date TEXT, end_date TEXT, reason TEXT, status TEXT DEFAULT 'pending', requested_at TEXT, previous_request_id INTEGER);
    CREATE TABLE permission_requests (id INTEGER PRIMARY KEY, employee_id TEXT, date TEXT, leave_time TEXT, reason TEXT, status TEXT DEFAULT 'pending', requested_at TEXT, previous_request_id INTEGER);
    CREATE TABLE correction_requests (id INTEGER PRIMARY KEY, employee_id TEXT, date TEXT, kind TEXT, check_in_time TEXT, check_out_time TEXT, reason TEXT, status TEXT DEFAULT 'pending', requested_at TEXT, previous_request_id INTEGER);
    CREATE TABLE overtime_requests (id INTEGER PRIMARY KEY, employee_id TEXT, date TEXT, planned_hours REAL, reason TEXT, status TEXT DEFAULT 'pending', requested_at TEXT, previous_request_id INTEGER);
    CREATE TABLE field_trips (id INTEGER PRIMARY KEY, employee_id TEXT, date TEXT, distance_km REAL, amount REAL, reason TEXT, status TEXT DEFAULT 'pending', recorded_at TEXT, previous_request_id INTEGER);
    INSERT INTO employees (id, name, email, confirmed_email) VALUES ('E1', 'Asha', 'asha@example.com', NULL), ('M1', 'Manoj', 'new@example.com', 'manoj@example.com'),
      ('M2', 'Meera', 'meera@example.com', NULL), ('M3', 'Mohan', NULL, NULL);
    INSERT INTO users VALUES (1, 'admin', 'admin', NULL), (2, 'E1', 'employee', 'E1'), (3, 'M1', 'manager', 'M1'), (4, 'M2', 'admin', 'M2'), (5, 'M3', 'manager', 'M3');
    INSERT INTO leave_requests VALUES (1, 'E1', 'Casual Leave', '2026-12-18', '2026-12-19', 'Family function', 'pending', '2026-12-15 11:00:00', NULL),
      (2, 'E1', 'Sick Leave', '2026-12-30', '2027-01-02', 'Fever', 'pending', '2026-12-15 12:00:00', 9),
      (3, 'E1', 'Casual Leave', '2026-12-01', '2026-12-01', 'Old', 'approved', '2026-11-30 12:00:00', NULL);
    INSERT INTO permission_requests VALUES (1, 'E1', '2026-12-15', '16:30', 'Bank', 'pending', '2026-12-14 17:10:00', NULL);
    INSERT INTO correction_requests VALUES (1, 'E1', '2026-12-12', 'out', NULL, '18:35', 'Forgot', 'pending', '2026-12-13 09:00:00', NULL);
    INSERT INTO overtime_requests VALUES (1, 'M1', '2026-12-16', 1, 'Stock count', 'pending', '2026-12-15 09:00:00', NULL);
    INSERT INTO field_trips VALUES (1, 'E1', '2026-12-12', 27.8, 222.4, 'Client visit', 'pending', '2026-12-15 09:40:00', NULL);
  `);
  return db;
}

test('lists what is waiting, longest first, described in plain words', async () => {
  const list = await ALERTS.pendingRequests(setup(), null, TODAY);
  assert.deepEqual(list.map(r => [r.name, r.when]), [
    ['Correction', '12 December, out 6:35 PM'],
    ['Permission', '15 December at 4:30 PM'],
    ['Overtime', '16 December, 1 hour'],
    ['Field trip', '12 December, 27.8 km, ₹222.40'],
    ['Casual Leave', '18 to 19 December'],
    ['Sick Leave', '30 December to 2 January 2027'],
  ]);
  assert.equal(list[1].path, '/permission?request=1#request-1');
});

test('a manager\'s own request is not waiting for them, in the list or the counts', async () => {
  const db = setup();
  assert.equal((await ALERTS.pendingRequests(db, 'M1', TODAY)).length, 5);
  assert.equal((await ALERTS.pendingCounts(db, 'M1')).overtime, 0);
  assert.deepEqual(await ALERTS.pendingCounts(db, null), { leave: 2, permission: 1, corrections: 1, overtime: 1, 'field-trip': 1 });
});

test('every admin and manager is emailed, at the confirmed address when there is one', async () => {
  const accounts = await ALERTS.approverAccounts(setup(), TODAY);
  assert.deepEqual(accounts.map(a => [a.name, a.email]),
    [['admin', ''], ['Manoj', 'manoj@example.com'], ['Meera', 'meera@example.com'], ['Mohan', '']]);
  assert.deepEqual(ALERTS.alertRecipients(accounts, ['owner@example.com', 'MEERA@example.com'], 'E1'),
    ['manoj@example.com', 'meera@example.com', 'owner@example.com']);
  assert.deepEqual(ALERTS.alertRecipients(accounts, [], 'M1'), ['meera@example.com'], 'not the manager who applied');
});

test('a manager who has left is not emailed, one on their last day still is', async () => {
  const db = setup();
  db.exec("UPDATE employees SET last_day = '2026-12-14' WHERE id = 'M1'; UPDATE employees SET last_day = '2026-12-15' WHERE id = 'M2'");
  assert.deepEqual((await ALERTS.approverAccounts(db, TODAY)).map(a => a.name), ['admin', 'Meera', 'Mohan']);
});

test('a malformed address is left out instead of failing the email for everyone', async () => {
  const db = setup();
  db.exec("UPDATE employees SET email = 'meera@example' WHERE id = 'M2'");
  assert.equal((await ALERTS.approverAccounts(db, TODAY)).find(a => a.name === 'Meera').email, '');
});

test('the email says who applied for what and links to it', async () => {
  const mail = ALERTS.alertEmail(await ALERTS.requestForAlert(setup(), 'leave_requests', 1, TODAY), 'https://app.example');
  assert.equal(mail.subject, 'Asha applied for Casual Leave');
  for (const part of ['18 to 19 December', 'Family function', 'Please review this request', 'https://app.example/leave?request=1#request-1']) {
    assert.ok(mail.text.includes(part) && mail.html.includes(part), part);
  }
});

test('a sick leave email leaves the reason out, and says when it is a second attempt', async () => {
  const mail = ALERTS.alertEmail(await ALERTS.requestForAlert(setup(), 'leave_requests', 2, TODAY), 'https://app.example');
  assert.equal(mail.subject, 'Asha applied again for Sick Leave');
  assert.ok(!/Fever/.test(mail.text + mail.html));
  assert.match(mail.text, /The reason is in the app/);
});

test('names and reasons are escaped, and a name cannot break the subject line', async () => {
  const db = setup();
  db.prepare('UPDATE employees SET name = ? WHERE id = ?').run('<b>A</b>\r\nBcc: x', 'E1');
  db.prepare('UPDATE leave_requests SET reason = ? WHERE id = 1').run('<script>');
  const request = await ALERTS.requestForAlert(db, 'leave_requests', 1, TODAY);
  const mail = ALERTS.alertEmail(request, 'https://app.example');
  assert.ok(!/[\r\n]/.test(mail.subject));
  assert.ok(!/<script>|<b>/.test(mail.html + ALERTS.waitingCardHtml([request], TODAY, '2026-12-14')));
});

test('the card shows five, counts the rest, and is gone when nothing waits', async () => {
  const list = await ALERTS.pendingRequests(setup(), null, TODAY);
  const html = ALERTS.waitingCardHtml(list, TODAY, '2026-12-14');
  assert.match(html, /Waiting for approval \(6\)/);
  assert.equal(html.match(/>Review</g).length, 5);
  assert.match(html, /1 more/);
  assert.match(html, /applied yesterday, 5:10 PM/);
  assert.equal(ALERTS.waitingCardHtml([], TODAY, '2026-12-14'), '');
});
