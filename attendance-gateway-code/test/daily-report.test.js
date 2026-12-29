'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createAttendanceLogic } = require('../attendance-logic');
const { createDailyReport, renderReportEmail, parseRecipients, sendEmail, reportKindFromPath, CRON_PATH } = require('../daily-report');

const DAY = '2026-10-26'; // a Monday

// Fresh, isolated in-memory database per test — never touches the real attendance.db.
function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE employees (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, shift_start TEXT NOT NULL, shift_end TEXT NOT NULL,
      onsite_enabled INTEGER NOT NULL DEFAULT 0, date_joined TEXT, branch TEXT
    );
    CREATE TABLE punches (
      id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL, timestamp TEXT NOT NULL,
      direction TEXT NOT NULL, source TEXT NOT NULL, note TEXT DEFAULT '', location TEXT DEFAULT '',
      marked_by TEXT DEFAULT '', branch TEXT DEFAULT '', deviation INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE holidays (date TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE leave_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL, leave_type TEXT NOT NULL,
      start_date TEXT NOT NULL, end_date TEXT NOT NULL, reason TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending', requested_at TEXT NOT NULL, decided_at TEXT
    );
    CREATE TABLE permission_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL, date TEXT NOT NULL,
      leave_time TEXT NOT NULL, reason TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'pending',
      requested_at TEXT NOT NULL, decided_at TEXT
    );
    CREATE TABLE breaks (
      id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL,
      start_ts TEXT NOT NULL, end_ts TEXT
    );
    CREATE TABLE correction_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL, date TEXT NOT NULL,
      kind TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', requested_at TEXT NOT NULL
    );
    CREATE TABLE overtime_requests (
      id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL, date TEXT NOT NULL,
      planned_hours REAL, reason TEXT DEFAULT '', status TEXT NOT NULL DEFAULT 'pending', requested_at TEXT NOT NULL
    );
    CREATE TABLE field_trips (
      id INTEGER PRIMARY KEY AUTOINCREMENT, employee_id TEXT NOT NULL, date TEXT NOT NULL,
      recorded_at TEXT NOT NULL, from_address TEXT NOT NULL, to_address TEXT NOT NULL,
      distance_km REAL NOT NULL, status TEXT NOT NULL DEFAULT 'pending', stops TEXT,
      round_trip INTEGER NOT NULL DEFAULT 0, rate_per_km REAL, amount REAL
    );
  `);
  const { buildReport } = createDailyReport(db, createAttendanceLogic(db));
  return { db, buildReport };
}
function employee(db, id, name, extra = {}) {
  db.prepare('INSERT INTO employees (id, name, shift_start, shift_end, branch, date_joined) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, name, extra.shiftStart || '09:30', extra.shiftEnd || '18:30', extra.branch || 'LGF', extra.dateJoined || null);
}
function punch(db, id, time, direction, source = 'biometric', branch = 'LGF') {
  db.prepare('INSERT INTO punches (employee_id, timestamp, direction, source, branch) VALUES (?, ?, ?, ?, ?)')
    .run(id, `${DAY} ${time}:00`, direction, source, branch);
}
const names = rows => rows.map(r => r.name);

test('morning: splits on time, late, not in yet and on leave, as of 10:00', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Anjali');
  employee(db, 'E2', 'Karan');
  employee(db, 'E3', 'Rohit');
  employee(db, 'E4', 'Farhan');
  employee(db, 'E5', 'Late Comer');
  employee(db, 'E6', 'New Joiner', { dateJoined: '2026-11-01' });
  punch(db, 'E1', '09:27', 'in', 'office', 'Arcade Center');
  punch(db, 'E2', '09:52', 'in');
  db.prepare("INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, status, requested_at) VALUES ('E4', 'Sick Leave', ?, ?, 'approved', ?)")
    .run(DAY, DAY, `${DAY} 08:00:00`);
  punch(db, 'E5', '10:20', 'in'); // after the cutoff: still "not in" at 10:00

  const r = await buildReport('morning', DAY);
  assert.deepEqual(names(r.onTime), ['Anjali']);
  assert.equal(r.onTime[0].branch, 'Arcade Center');
  assert.equal(r.onTime[0].source, 'App');
  assert.deepEqual(names(r.late), ['Karan']);
  assert.equal(r.late[0].lateBy, 22);
  assert.deepEqual(names(r.notIn), ['Late Comer', 'Rohit']);
  assert.deepEqual(names(r.onLeave), ['Farhan']);
  assert.equal(r.onLeave[0].leaveType, 'Sick Leave');
  assert.equal(r.total, 5); // New Joiner hasn't started yet
});

test('morning: inside the 15-minute grace is on time', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Deepak');
  punch(db, 'E1', '09:45', 'in');
  const r = await buildReport('morning', DAY);
  assert.deepEqual(names(r.onTime), ['Deepak']);
  assert.equal(r.late.length, 0);
});

test('evening: punched out, left early, still in and absent, ignoring the auto-checkout', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Anjali');
  employee(db, 'E2', 'Neha');
  employee(db, 'E3', 'Karan');
  employee(db, 'E4', 'Rohit');
  punch(db, 'E1', '09:27', 'in');
  punch(db, 'E1', '18:34', 'out');
  punch(db, 'E2', '09:48', 'in');
  punch(db, 'E2', '16:10', 'out');
  punch(db, 'E3', '09:52', 'in');
  punch(db, 'E3', '19:00', 'out', 'auto'); // the 7 PM timer already ran: still counts as "still in"

  const r = await buildReport('evening', DAY);
  assert.deepEqual(names(r.out), ['Anjali']);
  assert.equal(Math.round(r.out[0].workedMinutes), 9 * 60 + 7);
  assert.deepEqual(names(r.leftEarly), ['Neha']);
  assert.deepEqual(names(r.stillIn), ['Karan']);
  assert.deepEqual(names(r.absent), ['Rohit']);
});

test('evening: an approved early-leave permission is not "left early"; breaks come off the hours', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Sneha');
  punch(db, 'E1', '09:30', 'in');
  punch(db, 'E1', '16:00', 'out');
  db.prepare("INSERT INTO permission_requests (employee_id, date, leave_time, status, requested_at) VALUES ('E1', ?, '16:00', 'approved', ?)")
    .run(DAY, `${DAY} 08:00:00`);
  db.prepare('INSERT INTO breaks (employee_id, start_ts, end_ts) VALUES (?, ?, ?)').run('E1', `${DAY} 13:00:00`, `${DAY} 13:30:00`);
  const r = await buildReport('evening', DAY);
  assert.deepEqual(names(r.out), ['Sneha']);
  assert.equal(Math.round(r.out[0].workedMinutes), 6 * 60);
});

test('evening: a check-out after 19:00 is not counted (snapshot as of 7 PM)', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Imran');
  punch(db, 'E1', '09:30', 'in');
  punch(db, 'E1', '19:25', 'out');
  const r = await buildReport('evening', DAY);
  assert.deepEqual(names(r.stillIn), ['Imran']);
});

test('no report on a holiday or a Sunday', async () => {
  const { db, buildReport } = setup();
  db.prepare('INSERT INTO holidays (date, name) VALUES (?, ?)').run(DAY, 'Diwali');
  assert.equal((await buildReport('morning', DAY)).skipped, 'Holiday: Diwali');
  assert.equal((await buildReport('evening', '2026-10-25')).skipped, 'Sunday');
});

test('email: subject names the report and day, and employee names are escaped', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', '<b>Mallory</b>');
  const { subject, html, text } = renderReportEmail(await buildReport('morning', DAY));
  assert.equal(subject, 'Punch-in report · Mon, 26 Oct 2026 · 10:00 AM');
  assert.ok(html.includes('&lt;b&gt;Mallory&lt;/b&gt;'));
  assert.ok(!html.includes('<b>Mallory</b>'));
  assert.ok(text.includes('Not punched in yet (1)'));
});

test('email: warns when the biometric device is offline', async () => {
  const { buildReport } = setup();
  const { html } = renderReportEmail(await buildReport('evening', DAY), { deviceOfflineSince: `${DAY} 17:05` });
  assert.ok(html.includes("hasn't reached the app since 2026-10-26 17:05"));
});

test('parseRecipients: commas, spaces or new lines; rejects anything that is not an address', () => {
  assert.deepEqual(parseRecipients('a@x.com, b@y.co\nc@z.in'), ['a@x.com', 'b@y.co', 'c@z.in']);
  assert.deepEqual(parseRecipients(''), []);
  assert.equal(parseRecipients('a@x.com, vinit'), null);
});

test('sendEmail: posts to Resend with the key, and throws on an error response', async () => {
  let call;
  const ok = async (url, init) => { call = { url, init }; return { ok: true, json: async () => ({ id: 'em_1' }) }; };
  const id = await sendEmail({ apiKey: 're_test', from: 'A <a@x.com>', to: ['b@y.com'], subject: 'S', html: '<p>h</p>', text: 't' }, ok);
  assert.equal(id, 'em_1');
  assert.equal(call.url, 'https://api.resend.com/emails');
  assert.equal(call.init.headers.Authorization, 'Bearer re_test');
  assert.deepEqual(JSON.parse(call.init.body).to, ['b@y.com']);

  const bad = async () => ({ ok: false, status: 403, text: async () => 'domain not verified' });
  await assert.rejects(sendEmail({ apiKey: 'k', from: 'f', to: ['b@y.com'], subject: 's', html: 'h', text: 't' }, bad), /Resend 403: domain not verified/);
});

test('cron path: the report kind travels as a path segment, not a query string', () => {
  // These two are what vercel.json schedules. If they ever stop resolving, the crons
  // answer 400 and the emails silently never start.
  assert.equal(reportKindFromPath(`${CRON_PATH}/morning`), 'morning');
  assert.equal(reportKindFromPath(`${CRON_PATH}/evening`), 'evening');

  // ?kind= still works, for a retry run by hand.
  assert.equal(reportKindFromPath(CRON_PATH, 'morning'), 'morning');
  assert.equal(reportKindFromPath(`${CRON_PATH}/`, 'evening'), 'evening');

  // The path wins over a contradicting query string.
  assert.equal(reportKindFromPath(`${CRON_PATH}/morning`, 'evening'), 'morning');

  // Anything else is refused rather than guessed at.
  for (const [pathname, param] of [
    [CRON_PATH, null],
    [`${CRON_PATH}/`, null],
    [`${CRON_PATH}/weekly`, null],
    [`${CRON_PATH}/morning/extra`, null],
    [CRON_PATH, 'constructor'],
    ['/internal/daily-reports/morning', null],
    ['/internal/auto-checkout', 'morning'],
  ]) {
    assert.equal(reportKindFromPath(pathname, param), null, `${pathname} ?kind=${param}`);
  }
});

// --- The redesign: month-to-date counts, overtime, field trips, tints ---

function punchOn(db, id, date, time, direction, source = 'biometric') {
  db.prepare('INSERT INTO punches (employee_id, timestamp, direction, source, branch) VALUES (?, ?, ?, ?, ?)')
    .run(id, `${date} ${time}:00`, direction, source, 'LGF');
}
// Every working day of October before DAY, so the history has something to read.
const OCT_DAYS = Array.from({ length: 24 }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`)
  .filter(d => new Date(`${d}T00:00:00Z`).getUTCDay() !== 0);

test('morning: counts late days this month and absent days running', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Riya');
  employee(db, 'E2', 'Dev');
  employee(db, 'E3', 'Pooja', { shiftStart: '10:30', shiftEnd: '19:30' });
  for (const d of OCT_DAYS) {
    punchOn(db, 'E1', d, ['2026-10-05', '2026-10-12', '2026-10-19'].includes(d) ? '10:05' : '09:25', 'in');
    if (d < '2026-10-23') punchOn(db, 'E2', d, '09:20', 'in'); // missed Fri 23 and Sat 24
    punchOn(db, 'E3', d, '10:25', 'in');
  }
  punch(db, 'E1', '09:52', 'in');

  const r = await buildReport('morning', DAY);
  assert.deepEqual(names(r.late), ['Riya']);
  assert.equal(r.late[0].lateThisMonth, 4);
  assert.deepEqual(names(r.notIn), ['Dev']);
  assert.equal(r.notIn[0].absentDays, 3);
  assert.deepEqual(names(r.notStarted), ['Pooja']); // a 10:30 shift isn't missing at 10:00
  assert.equal(r.present, 1);
  assert.equal(r.expected, 3);

  const { html, text } = renderReportEmail(r);
  assert.ok(html.includes("Dev hasn't punched in and has no leave (day 3 running)"));
  assert.ok(html.includes('No leave · day 3'));
  assert.ok(html.includes('+22m · 4th this month'));
  assert.ok(html.includes('#FCEEEE')); // Dev's row is the one tinted
  assert.ok(text.includes('Riya: 9:52 AM (+22m, 4th this month)'));
});

test('morning: someone missing only today is not tinted', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Arjun');
  for (const d of OCT_DAYS) punchOn(db, 'E1', d, '09:25', 'in');
  const r = await buildReport('morning', DAY);
  assert.equal(r.notIn[0].absentDays, 1);
  const { html } = renderReportEmail(r);
  assert.ok(html.includes('No punch yet'));
  assert.ok(!html.includes('#FCEEEE'));
});

test('evening: overtime is split into approved, no request, and a later shift still going', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Aman', { shiftStart: '09:00', shiftEnd: '17:00' });
  employee(db, 'E2', 'Vikram', { shiftStart: '09:00', shiftEnd: '17:00' });
  employee(db, 'E3', 'Meera');
  employee(db, 'E4', 'Kavya', { shiftStart: '11:00', shiftEnd: '20:00' });
  punch(db, 'E1', '09:00', 'in'); punch(db, 'E1', '18:45', 'out');
  punch(db, 'E2', '09:00', 'in'); punch(db, 'E2', '18:20', 'out');
  punch(db, 'E3', '09:30', 'in'); // still in at 7 PM, shift ended 6:30
  punch(db, 'E4', '11:00', 'in'); // still in, but her shift runs till 8
  db.prepare("INSERT INTO overtime_requests (employee_id, date, planned_hours, status, requested_at) VALUES ('E1', ?, 2, 'approved', ?)")
    .run(DAY, `${DAY} 08:00:00`);

  const r = await buildReport('evening', DAY);
  const aman = r.overtime.find(x => x.name === 'Aman');
  const vikram = r.overtime.find(x => x.name === 'Vikram');
  assert.equal(aman.overtimeMinutes, 105);
  assert.equal(aman.overtimeApproved, true);
  assert.equal(vikram.overtimeMinutes, 75);
  assert.equal(vikram.overtimeApproved, false);
  assert.equal(r.overtimeMinutes, 180);
  const meera = r.stillIn.find(x => x.name === 'Meera');
  assert.equal(meera.pastShiftEnd, true);
  assert.equal(meera.overtimeApproved, false);
  assert.equal(meera.autoOut, '18:45');
  const kavya = r.stillIn.find(x => x.name === 'Kavya');
  assert.equal(kavya.pastShiftEnd, false);

  const { html, text } = renderReportEmail(r);
  assert.ok(html.includes('OT +1h 45m · approved'));
  assert.ok(html.includes('OT +1h 15m · no request'));
  assert.ok(html.includes('Still in · no overtime request'));
  assert.ok(html.includes('auto-out 6:45 PM'));
  assert.ok(html.includes('On shift till 8:00 PM'));
  assert.ok(html.includes('Past shift end with no overtime request: Meera, Vikram'));
  assert.equal(html.split('background:#FCEEEE').length - 1, 2); // Meera and Vikram only
  assert.ok(text.includes('Vikram: +1h 15m (no request)'));
});

test('evening: a corrected check-out never counts as overtime', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Imran');
  punch(db, 'E1', '09:30', 'in');
  punch(db, 'E1', '18:55', 'out', 'correction');
  const r = await buildReport('evening', DAY);
  assert.equal(r.overtime.length, 0);
  assert.deepEqual(names(r.out), ['Imran']);
});

test('evening: field trips, attendance, branches, pending requests and return dates', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Neha', { branch: 'LGF' });
  employee(db, 'E2', 'Sara', { branch: 'Arcade Center' });
  employee(db, 'E3', 'Rohan', { branch: 'Arcade Center' });
  for (const d of OCT_DAYS) { punchOn(db, 'E1', d, '09:20', 'in'); punchOn(db, 'E1', d, '18:40', 'out'); }
  punch(db, 'E1', '09:25', 'in'); punch(db, 'E1', '18:31', 'out');
  punch(db, 'E3', '09:25', 'in'); punch(db, 'E3', '18:35', 'out');
  // Sick until Saturday 31 Oct; 1 Nov is a Sunday and 2 Nov a holiday, so back on the 3rd.
  db.prepare("INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, status, requested_at) VALUES ('E2', 'Sick Leave', ?, '2026-10-31', 'approved', ?)")
    .run(DAY, `${DAY} 08:00:00`);
  db.prepare("INSERT INTO holidays (date, name) VALUES ('2026-11-02', 'Test holiday')").run();
  db.prepare(`INSERT INTO field_trips (employee_id, date, recorded_at, from_address, to_address, distance_km, status, stops, amount)
    VALUES ('E1', ?, ?, 'LGF', 'Client office', 42.04, 'pending', ?, 420)`)
    .run(DAY, `${DAY} 17:00:00`, JSON.stringify([{ address: 'LGF' }, { address: 'Site' }, { address: 'Client office' }]));
  db.prepare("INSERT INTO field_trips (employee_id, date, recorded_at, from_address, to_address, distance_km, status) VALUES ('E3', ?, ?, 'A', 'B', 5, 'rejected')")
    .run(DAY, `${DAY} 17:00:00`);
  db.prepare("INSERT INTO correction_requests (employee_id, date, kind, status, requested_at) VALUES ('E3', ?, 'check_out', 'pending', ?)")
    .run(DAY, `${DAY} 08:00:00`);

  const r = await buildReport('evening', DAY);
  assert.equal(r.fieldTrips.length, 1); // the rejected one is left out
  assert.equal(r.fieldTrips[0].stops, 3);
  assert.equal(r.onLeave[0].backOn, '2026-11-03');
  assert.equal(r.present, 2);
  assert.equal(r.expected, 2);
  assert.deepEqual(r.branches, [
    { name: 'LGF', present: 1, expected: 1 },
    { name: 'Arcade Center', present: 1, expected: 1 },
  ]);
  assert.equal(r.pending.correction, 1);
  assert.equal(r.pending.fieldTrip, 1);
  assert.ok(r.monthAverage > 0 && r.monthAverage < 1); // Neha came every day; Rohan and Sara didn't

  const { html } = renderReportEmail(r, { appUrl: 'https://app.test' });
  assert.ok(html.includes('3 stops · 42 km'));
  assert.ok(html.includes('awaiting approval'));
  assert.ok(html.includes('Sara (Sick Leave, back 3 Nov)'));
  assert.ok(html.includes('LGF 1/1 · Arcade Center 1/1'));
  assert.ok(html.includes('href="https://app.test/corrections"'));
  assert.ok(html.includes('Full day (2)'));
});

test('evening: a little unrequested time past the shift is a full day, not overtime', async () => {
  const { db, buildReport } = setup();
  employee(db, 'E1', 'Neha');
  employee(db, 'E2', 'Omar');
  punch(db, 'E1', '09:15', 'in'); punch(db, 'E1', '18:40', 'out'); // 15 min over
  punch(db, 'E2', '09:15', 'in'); punch(db, 'E2', '18:40', 'out');
  db.prepare("INSERT INTO overtime_requests (employee_id, date, planned_hours, status, requested_at) VALUES ('E2', ?, 1, 'approved', ?)")
    .run(DAY, `${DAY} 08:00:00`);
  const r = await buildReport('evening', DAY);
  assert.deepEqual(names(r.overtime), ['Omar']); // approved overtime shows at any length
  const { html } = renderReportEmail(r);
  assert.ok(html.includes('Full day (1)</span> &mdash; Neha'));
  assert.ok(!html.includes('#FCEEEE'));
});
