'use strict';

// Who counts as an employee, and when. Someone who leaves keeps their row and records and
// gets a last working day; only someone added by mistake, with no records, can be deleted.
//
// On the employees row:
//   last_day       their last working day, or NULL. It still counts as a working day.
//   login_stopped  1 when their login was closed on that day rather than at its end.
//   left_reason, handover_to (who takes over their team)
//   left_settled   1 once settleStatements() has run for this departure.
//   away_periods   JSON [{ from, to }], inclusive: days between leaving and coming back.
//
// Takes the db as an argument so it can be unit-tested against an in-memory database.

const LEAVING_REASONS = ['Resigned', 'Contract ended', 'Let go', 'Other'];

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
function addDays(dateStr, n) {
  return new Date(Date.parse(`${dateStr}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}
// "29 Dec 2026"
function dayText(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
}

function awayPeriods(employee) {
  if (!employee || !employee.away_periods) return [];
  try {
    const list = JSON.parse(employee.away_periods);
    return Array.isArray(list) ? list.filter(p => p && isDate(p.from) && isDate(p.to)) : [];
  } catch { return []; }
}

// Whether they have gone, so can't log in and aren't listed with the people working here.
function hasLeft(employee, today) {
  return !!(employee && employee.last_day) && (employee.last_day < today || !!Number(employee.login_stopped));
}
// Whether a day counts for them at all. False after their last day, and while they were
// away between leaving and coming back.
function employedOn(employee, dateStr) {
  if (employee && employee.last_day && dateStr > employee.last_day) return false;
  return !awayPeriods(employee).some(p => dateStr >= p.from && dateStr <= p.to);
}
// Whether any day from `from` to `to` counts, for a monthly report.
function employedBetween(employee, from, to) {
  if (employee && employee.last_day && employee.last_day < from) return false;
  return !awayPeriods(employee).some(p => p.from <= from && p.to >= to);
}

// --- leaving ---------------------------------------------------------------------

function markAsLeftStatement(id, { lastDay, stopNow = false, reason = '', handoverTo = '' }) {
  return {
    sql: 'UPDATE employees SET last_day = ?, login_stopped = ?, left_reason = ?, handover_to = ?, left_settled = 0 WHERE id = ?',
    args: [lastDay, stopNow ? 1 : 0, reason || null, handoverTo || null, id],
  };
}
// Undoes a departure. With `backFrom`, the days in between are kept as an away period.
function returnStatement(employee, backFrom = null) {
  const periods = awayPeriods(employee);
  if (backFrom) {
    const from = addDays(employee.last_day, 1);
    const to = addDays(backFrom, -1);
    if (from <= to) periods.push({ from, to });
  }
  return {
    sql: 'UPDATE employees SET last_day = NULL, login_stopped = 0, left_reason = NULL, handover_to = NULL, left_settled = 0, away_periods = ? WHERE id = ?',
    args: [periods.length ? JSON.stringify(periods) : null, employee.id],
  };
}

// Requests for a day they won't be here. Corrections and field trips are about days
// already worked, and affect pay, so those always stay for a manager to decide.
const CANCELLED_AFTER_LAST_DAY = [['leave_requests', 'start_date'], ['permission_requests', 'date'], ['overtime_requests', 'date']];

// What happens once they have actually gone: logged out, codes voided, team handed over
// and requests for later days cancelled. Safe to run again.
function settleStatements(employee, timestamp, nowMs) {
  const { id, last_day: lastDay, handover_to: handoverTo } = employee;
  const users = 'user_id IN (SELECT id FROM users WHERE employee_id = ?)';
  return [
    { sql: 'DELETE FROM sessions WHERE employee_id = ?', args: [id] },
    { sql: `UPDATE login_codes SET used_at = ? WHERE used_at IS NULL AND ${users}`, args: [nowMs, id] },
    { sql: `UPDATE email_codes SET used_at = ? WHERE used_at IS NULL AND ${users}`, args: [nowMs, id] },
    { sql: `UPDATE email_verifications SET closed_at = ? WHERE closed_at IS NULL AND ${users}`, args: [nowMs, id] },
    // Whoever takes over may be on the team (they can't report to themselves), or may
    // have been marked as leaving since they were chosen.
    {
      sql: `UPDATE employees SET reports_to = CASE WHEN id = ? THEN NULL
              ELSE (SELECT m.id FROM employees m WHERE m.id = ? AND m.last_day IS NULL) END WHERE reports_to = ?`,
      args: [handoverTo || '', handoverTo || '', id],
    },
    ...CANCELLED_AFTER_LAST_DAY.map(([table, column]) => ({
      sql: `UPDATE ${table} SET status = 'rejected', decided_at = ?, decided_by = 'System', decision_note = ? WHERE employee_id = ? AND status = 'pending' AND ${column} > ?`,
      args: [timestamp, `Cancelled automatically: after their last working day (${dayText(lastDay)})`, id, lastDay],
    })),
    { sql: 'UPDATE employees SET left_settled = 1 WHERE id = ?', args: [id] },
  ];
}
async function leaversToSettle(db, today) {
  return (await db.prepare('SELECT * FROM employees WHERE last_day IS NOT NULL AND left_settled = 0').all())
    .filter(e => hasLeft(e, today));
}

// Still waiting for a manager, as { table, id, date }, oldest first.
async function pendingRequestsOf(db, employeeId) {
  return await db.prepare(
    `SELECT 'leave_requests' AS kind, id, start_date AS date FROM leave_requests WHERE employee_id = ? AND status = 'pending'
     UNION ALL SELECT 'permission_requests', id, date FROM permission_requests WHERE employee_id = ? AND status = 'pending'
     UNION ALL SELECT 'overtime_requests', id, date FROM overtime_requests WHERE employee_id = ? AND status = 'pending'
     UNION ALL SELECT 'correction_requests', id, date FROM correction_requests WHERE employee_id = ? AND status = 'pending'
     UNION ALL SELECT 'field_trips', id, date FROM field_trips WHERE employee_id = ? AND status = 'pending'
     ORDER BY date`
  ).all(employeeId, employeeId, employeeId, employeeId, employeeId);
}
// Days after `lastDay` with a real punch: a sign the wrong last day was picked, since
// those days would stop counting. `before` leaves out that day and later ones.
async function daysPunchedAfter(db, employeeId, lastDay, before = '9999-12-31') {
  const row = await db.prepare(
    "SELECT COUNT(DISTINCT substr(timestamp, 1, 10)) AS c FROM punches WHERE employee_id = ? AND source <> 'auto' AND timestamp > ? AND timestamp < ?"
  ).get(employeeId, `${lastDay} 23:59:59`, before);
  return Number(row.c);
}

// --- deleting someone added by mistake ---------------------------------------------

const RECORDS = {
  punches: ['punches', 'breaks', 'deviation_reviews'],
  requests: ['leave_requests', 'permission_requests', 'correction_requests', 'overtime_requests', 'field_trips'],
  documents: ['employee_documents'],
};
// A manager's approvals and changes are stored under their username, which is their ID.
const ACTED = "SELECT 1 FROM activity_log WHERE actor_username = ? AND category = 'admin'";

async function recordCounts(db, id) {
  const counts = {};
  for (const [name, tables] of Object.entries(RECORDS)) {
    const row = await db.prepare(`SELECT ${tables.map(table => `(SELECT COUNT(*) FROM ${table} WHERE employee_id = ?)`).join(' + ')} AS c`).get(...tables.map(() => id));
    counts[name] = Number(row.c);
  }
  counts.team = Number((await db.prepare('SELECT COUNT(*) AS c FROM employees WHERE reports_to = ?').get(id)).c);
  counts.acted = !!(await db.prepare(`${ACTED} LIMIT 1`).get(id));
  return counts;
}
// Why they can't be deleted, in words, or null when they can.
function deleteBlocker(counts) {
  const parts = ['punches', 'requests', 'documents'].filter(k => counts[k]).map(k => `${counts[k]} ${counts[k] === 1 ? { punches: 'punch', requests: 'request', documents: 'document' }[k] : k}`);
  if (parts.length) {
    const list = parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0];
    return `they have ${list}, which salary and reports need`;
  }
  if (counts.acted) return 'they have approved or changed things as a manager, and those records need their name';
  if (counts.team) return `${counts.team === 1 ? '1 person reports' : `${counts.team} people report`} to them. Change "Reports To" on ${counts.team === 1 ? "that person's" : "those people's"} Edit page first`;
  return null;
}

// One atomic batch. The first statement deletes the row only if there is still nothing on
// record, so a punch arriving at the same moment wins; the rest act only if it is gone.
function deleteStatements(id) {
  const tables = Object.values(RECORDS).flat();
  const gone = 'NOT EXISTS (SELECT 1 FROM employees WHERE id = ?)';
  const users = 'user_id IN (SELECT id FROM users WHERE employee_id = ?)';
  // The log is kept, but under an ID nobody can be given: otherwise it would read as the
  // history of whoever gets this Emp ID # next.
  const retired = `${id} (deleted)`;
  return [
    {
      sql: `DELETE FROM employees WHERE id = ?
        ${tables.map(table => `AND NOT EXISTS (SELECT 1 FROM ${table} WHERE employee_id = ?)`).join('\n        ')}
        AND NOT EXISTS (SELECT 1 FROM employees t WHERE t.reports_to = ?)
        AND NOT EXISTS (${ACTED})`,
      args: [id, ...tables.map(() => id), id, id],
    },
    ...['login_codes', 'email_codes', 'email_verifications'].map(table => ({ sql: `DELETE FROM ${table} WHERE ${users} AND ${gone}`, args: [id, id] })),
    ...['sessions', 'leave_balances', 'notifications', 'users'].map(table => ({ sql: `DELETE FROM ${table} WHERE employee_id = ? AND ${gone}`, args: [id, id] })),
    { sql: `UPDATE employees SET handover_to = NULL WHERE handover_to = ? AND ${gone}`, args: [id, id] },
    { sql: `UPDATE activity_log SET employee_id = ? WHERE employee_id = ? AND ${gone}`, args: [retired, id, id] },
    { sql: `UPDATE activity_log SET actor_username = ? WHERE actor_username = ? AND ${gone}`, args: [retired, id, id] },
  ];
}

module.exports = {
  LEAVING_REASONS, isDate, addDays, dayText, hasLeft, employedOn, employedBetween,
  markAsLeftStatement, returnStatement, settleStatements, leaversToSettle, pendingRequestsOf, daysPunchedAfter,
  recordCounts, deleteBlocker, deleteStatements,
};
