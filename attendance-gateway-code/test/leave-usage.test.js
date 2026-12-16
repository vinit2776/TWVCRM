'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { leaveUsage } = require('../attendance-logic');

const TODAY = '2026-12-16';
const req = (start_date, end_date, status = 'approved', leave_type = 'Casual Leave') => ({ start_date, end_date, status, leave_type });
const casual = (requests, holidays) => leaveUsage(requests, 'Casual Leave', TODAY, holidays);

test('no requests means zero everywhere', () => {
  assert.deepEqual(casual([]), { usedThisMonth: 0, pendingDays: 0, takenThisYear: 0 });
});

test('approved days count this month and this year; earlier months only the year', () => {
  const usage = casual([req('2026-12-02', '2026-12-04'), req('2026-06-15', '2026-06-16')]);
  assert.deepEqual(usage, { usedThisMonth: 3, pendingDays: 0, takenThisYear: 5 });
});

test('pending days are awaiting only, and rejected ones count nowhere', () => {
  const usage = casual([req('2026-12-18', '2026-12-18', 'pending'), req('2026-12-10', '2026-12-10', 'rejected')]);
  assert.deepEqual(usage, { usedThisMonth: 0, pendingDays: 1, takenThisYear: 0 });
});

test('other leave types are ignored', () => {
  assert.equal(casual([req('2026-12-02', '2026-12-02', 'approved', 'Sick Leave')]).takenThisYear, 0);
});

test('a leave across the month or year edge counts only the days inside', () => {
  // 30 Nov is a Monday; 31 Dec 2026 a Thursday.
  assert.deepEqual(casual([req('2026-11-30', '2026-12-01')]), { usedThisMonth: 1, pendingDays: 0, takenThisYear: 2 });
  assert.deepEqual(casual([req('2026-12-31', '2027-01-02')]), { usedThisMonth: 1, pendingDays: 0, takenThisYear: 1 });
});

test('a pending leave counts in full even when it runs into next year', () => {
  assert.equal(casual([req('2026-12-31', '2027-01-02', 'pending')]).pendingDays, 3);
});

test('Sundays and holidays are not leave days', () => {
  // Sat 5 to Mon 7 Dec, with the Monday a holiday.
  const usage = casual([req('2026-12-05', '2026-12-07')], new Set(['2026-12-07']));
  assert.equal(usage.usedThisMonth, 1);
});

test('a short month is clipped at its real last day', () => {
  const usage = leaveUsage([req('2027-02-27', '2027-03-02')], 'Casual Leave', '2027-02-10');
  assert.equal(usage.usedThisMonth, 1); // Sat 27; 28 Feb is a Sunday
});
