const test = require('node:test');
const assert = require('node:assert');
const { dayTone, monthSummary, teamGroups, todayState } = require('../staff-view');
const { initials, managerHeader, staffHeader } = require('../staff-shell');
const { t } = require('../i18n');

test('a day that can cost pay or needs a fix is never shown as fine', () => {
  for (const status of ['Absent', 'Half Day', 'Missed Checkout', 'Punch Error']) assert.strictEqual(dayTone(status), 'check');
  assert.strictEqual(dayTone('Present', { deviationPending: true }), 'check');
  assert.strictEqual(dayTone('Present'), 'fine');
  assert.strictEqual(dayTone('Week Off'), 'off');
});

test('today is not marked absent before the day is over', () => {
  assert.strictEqual(dayTone('Absent', { isToday: true }), 'none');
  assert.strictEqual(todayState({ status: 'Absent' }).key, 'staff.today.not_in');
  assert.strictEqual(monthSummary([{ status: 'Absent', tone: 'none' }]).absent, 0);
});

test('the home line follows the day', () => {
  assert.deepStrictEqual(todayState({ status: 'Active', checkIn: 'a' }), { key: 'staff.today.working', time: 'a' });
  assert.strictEqual(todayState({ status: 'Active', checkIn: 'a', onBreak: true }).key, 'staff.today.on_break');
  assert.deepStrictEqual(todayState({ status: 'Present', checkIn: 'a', checkOut: 'b' }), { key: 'staff.today.out', time: 'b' });
  assert.strictEqual(todayState({ status: 'Week Off' }).key, 'staff.today.week_off');
});

test('staff header escapes the name and names the form page in the person\'s language', () => {
  const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  assert.strictEqual(initials('Priya Kumar'), 'PK');
  const html = staffHeader({ activeNav: 'permission', title: 'Permission', name: '<b', menu: [], extra: '', t: k => t('ta', k), escapeHtml });
  assert.ok(html.includes(t('ta', 'staff.ask.early')));
  assert.ok(html.includes('&lt;') && !html.includes('><b<'));
});

test('the team screen puts people who need a look first, and never calls a day off "not in"', () => {
  const row = status => ({ status });
  const groups = teamGroups([
    row({ status: 'Absent' }), row({ status: 'Active', checkIn: 'x', late: true }), row({ status: 'Active', checkIn: 'x' }),
    row({ status: 'On Leave' }), row({ status: 'Week Off' }), row({ status: 'Not Employed' }),
  ]);
  assert.deepStrictEqual(Object.values(groups).map(g => g.length), [1, 1, 1, 1, 1]);
});

test('the manager header marks the section and shows what is waiting', () => {
  const html = managerHeader({ activeNav: 'permission', title: 'Permission', name: 'A B', menu: [], waiting: 3, escapeHtml: s => String(s) });
  assert.match(html, /href="\/approve" class="active">Approve<span class="mgr-badge">3</);
});
