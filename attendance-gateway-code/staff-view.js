// The rules behind the staff screens: what the home screen says about today, and how a
// day is coloured in My month. Pure, so they can be tested without the server.

// Three colours only. A day that can cost pay or needs a fix is never shown as fine.
const CHECK_STATUSES = new Set(['Absent', 'Half Day', 'Missed Checkout', 'Punch Error']);
const OFF_STATUSES = new Set(['Holiday', 'Week Off', 'On Leave', 'Not Employed', 'Upcoming']);
// The days a correction can fix, and which punch it asks for.
const FIX_KIND = { 'Missed Checkout': 'check_out', 'Punch Error': 'check_out', Absent: 'both' };

function dayTone(status, { isToday = false, checkedIn = false, deviationPending = false } = {}) {
  // Nobody is absent from a day that isn't over.
  if (isToday && !checkedIn && status === 'Absent') return 'none';
  if (deviationPending || CHECK_STATUSES.has(status)) return 'check';
  return OFF_STATUSES.has(status) ? 'off' : 'fine';
}

function monthSummary(days) {
  const count = (...names) => days.filter(d => names.includes(d.status) && d.tone !== 'none').length;
  return {
    present: count('Present', 'Present (Remote)', 'Late', 'Active'),
    late: count('Late'),
    halfDay: count('Half Day'),
    leave: count('On Leave'),
    absent: count('Absent'),
    toFix: count('Missed Checkout', 'Punch Error'),
  };
}

// The one line at the top of the home screen.
function todayState(dayStatus) {
  const { status, checkIn, checkOut, onBreak } = dayStatus;
  if (status === 'Active') return { key: onBreak ? 'staff.today.on_break' : 'staff.today.working', time: checkIn };
  if (checkOut) return { key: 'staff.today.out', time: checkOut };
  if (checkIn) return { key: 'staff.today.working', time: checkIn };
  if (status === 'Holiday') return { key: 'staff.today.holiday' };
  if (status === 'Week Off') return { key: 'staff.today.week_off' };
  if (status === 'On Leave') return { key: 'staff.today.on_leave' };
  return { key: 'staff.today.not_in' };
}

// The manager's home screen: people who need a look first, everyone who is fine after.
// rows: [{ employee, status }] for today.
function teamGroups(rows) {
  const groups = { notIn: [], late: [], in: [], leave: [], off: [] };
  for (const row of rows) {
    const { status, checkIn, late } = row.status;
    if (status === 'Not Employed') continue;
    if (status === 'On Leave') groups.leave.push(row);
    else if (checkIn) groups[late ? 'late' : 'in'].push(row);
    else if (status === 'Holiday' || status === 'Week Off') groups.off.push(row);
    else groups.notIn.push(row);
  }
  return groups;
}

module.exports = { FIX_KIND, dayTone, monthSummary, teamGroups, todayState };
