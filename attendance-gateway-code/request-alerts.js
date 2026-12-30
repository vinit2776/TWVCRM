'use strict';

// Telling admins and managers that someone has applied for something: the "Waiting for
// approval" card, the counts in the menu, and the email sent for each new request.
// Kept out of server.js so it can be unit-tested against an in-memory database.

const { hasLeft } = require('./employment');

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

// 2026-12-18 -> "18 December"; the year only when it isn't this one.
function dateText(date, today) {
  const [y, m, d] = String(date).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}${String(today).startsWith(`${y}-`) ? '' : ` ${y}`}`;
}
function dateRangeText(from, to, today) {
  if (from === to) return dateText(from, today);
  const sameMonth = from.slice(0, 7) === to.slice(0, 7);
  return `${sameMonth ? Number(from.slice(8)) : dateText(from, today)} to ${dateText(to, today)}`;
}
// "16:30" -> "4:30 PM"
function timeText(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function appliedText(timestamp, today, yesterday) {
  const [date, time] = timestamp.split(' ');
  const day = date === today ? 'today' : date === yesterday ? 'yesterday' : dateText(date, today);
  return `${day}, ${timeText(time)}`;
}

// One entry per kind of request. `page` is where it's decided and `nav` its menu key;
// `appliedFor` finishes "Priya applied for ...".
const TYPES = {
  leave_requests: {
    page: '/leave', nav: 'leave', at: 'requested_at',
    name: r => r.leave_type, appliedFor: r => r.leave_type, field: 'Dates',
    when: (r, today) => dateRangeText(r.start_date, r.end_date, today),
  },
  permission_requests: {
    page: '/permission', nav: 'permission', at: 'requested_at',
    name: () => 'Permission', appliedFor: () => 'permission to leave early', field: 'When',
    when: (r, today) => `${dateText(r.date, today)} at ${timeText(r.leave_time)}`,
  },
  correction_requests: {
    page: '/corrections', nav: 'corrections', at: 'requested_at',
    name: () => 'Correction', appliedFor: () => 'a punch correction', field: 'Correction',
    when: (r, today) => [dateText(r.date, today), r.check_in_time && `in ${timeText(r.check_in_time)}`,
      r.check_out_time && `out ${timeText(r.check_out_time)}`].filter(Boolean).join(', '),
  },
  overtime_requests: {
    page: '/overtime', nav: 'overtime', at: 'requested_at',
    name: () => 'Overtime', appliedFor: () => 'overtime', field: 'Overtime',
    when: (r, today) => `${dateText(r.date, today)}, ${r.planned_hours} ${Number(r.planned_hours) === 1 ? 'hour' : 'hours'}`,
  },
  field_trips: {
    page: '/field-trip', nav: 'field-trip', at: 'recorded_at',
    name: () => 'Field trip', appliedFor: () => 'field trip reimbursement', field: 'Trip',
    when: (r, today) => `${dateText(r.date, today)}, ${r.distance_km} km${r.amount != null ? `, ₹${Number(r.amount).toFixed(2)}` : ''}`,
  },
};

function describe(table, row, today) {
  const type = TYPES[table];
  return {
    id: row.id,
    employeeId: row.employee_id,
    employeeName: String(row.employee_name || row.employee_id).replace(/\s+/g, ' ').trim(),
    nav: type.nav,
    name: type.name(row),
    appliedFor: type.appliedFor(row),
    again: row.previous_request_id != null,
    field: type.field,
    when: type.when(row, today),
    reason: row.reason || '',
    // Why someone is ill is health information, so it stays inside the app.
    hideReason: table === 'leave_requests' && row.leave_type === 'Sick Leave',
    appliedAt: row[type.at],
    path: `${type.page}?request=${row.id}#request-${row.id}`,
  };
}

// `viewerEmployeeId` is whoever is looking: their own requests are for someone else to
// decide, so they don't count as waiting for them.
async function pendingCounts(db, viewerEmployeeId) {
  const rows = await db.prepare(Object.entries(TYPES)
    .map(([table, type]) => `SELECT '${type.nav}' AS nav, COUNT(*) AS c FROM ${table} WHERE status = 'pending' AND employee_id <> ?`)
    .join(' UNION ALL ')).all(...Object.keys(TYPES).map(() => viewerEmployeeId || ''));
  return Object.fromEntries(rows.map(r => [r.nav, Number(r.c)]));
}

// Everything waiting, longest-waiting first.
async function pendingRequests(db, viewerEmployeeId, today) {
  const lists = await Promise.all(Object.keys(TYPES).map(async table =>
    (await db.prepare(
      `SELECT r.*, e.name AS employee_name FROM ${table} r LEFT JOIN employees e ON e.id = r.employee_id
       WHERE r.status = 'pending' AND r.employee_id <> ?`
    ).all(viewerEmployeeId || '')).map(row => describe(table, row, today))));
  return lists.flat().sort((a, b) => a.appliedAt.localeCompare(b.appliedAt) || a.id - b.id);
}

async function requestForAlert(db, table, id, today) {
  const row = await db.prepare(
    `SELECT r.*, e.name AS employee_name FROM ${table} r LEFT JOIN employees e ON e.id = r.employee_id WHERE r.id = ?`
  ).get(id);
  return row ? describe(table, row, today) : null;
}

// Every admin and manager account still working here, with the address its alerts go to: the confirmed one,
// or the one on file until it's confirmed. '' for an account that has neither.
async function approverAccounts(db, today) {
  const rows = await db.prepare(
    `SELECT u.username, u.employee_id, e.name, e.email, e.confirmed_email, e.last_day, e.login_stopped
     FROM users u LEFT JOIN employees e ON e.id = u.employee_id
     WHERE u.role IN ('admin', 'manager') ORDER BY u.id`
  ).all();
  return rows.filter(r => !hasLeft(r, today)).map(r => {
    const email = String(r.confirmed_email || r.email || '').trim();
    return {
      username: r.username, employeeId: r.employee_id, name: r.name || r.username,
      // One malformed address would make the provider refuse the email for everybody.
      email: /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email) ? email : '',
    };
  });
}

// Addresses for one alert, without repeats and without the person who applied.
function alertRecipients(accounts, extraEmails, applicantId) {
  const seen = new Map();
  const others = accounts.filter(a => !a.employeeId || a.employeeId !== applicantId).map(a => a.email);
  for (const email of [...others, ...extraEmails]) {
    if (email && !seen.has(email.toLowerCase())) seen.set(email.toLowerCase(), email);
  }
  return [...seen.values()];
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Email clients ignore stylesheets, so everything is inline.
function alertEmail(request, appUrl) {
  const subject = `${request.employeeName} applied ${request.again ? 'again ' : ''}for ${request.appliedFor}`;
  const rows = [['Employee', `${request.employeeName} (${request.employeeId})`], ['Request', request.name], [request.field, request.when]];
  if (!request.hideReason && request.reason) rows.push(['Reason', request.reason]);
  const ask = `Please review this request and approve or reject it.${request.hideReason ? ' The reason is in the app.' : ''}`;
  const link = `${appUrl}${request.path}`;
  const html = `<!DOCTYPE html><html lang="en"><body style="margin:0;padding:24px 12px;background:#F5F6F8;font-family:-apple-system,'Segoe UI',Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#ffffff;border:1px solid #E1E5E9;border-radius:12px;"><tr><td style="padding:28px;">
<h1 style="margin:0 0 16px;font-size:20px;line-height:1.35;color:#1B2430;">${escapeHtml(subject)}</h1>
<table role="presentation" cellpadding="0" cellspacing="0" style="font-size:15px;line-height:1.5;">${rows.map(([label, value]) => `
<tr><td style="padding:4px 18px 4px 0;color:#5F6B78;vertical-align:top;">${escapeHtml(label)}</td><td style="padding:4px 0;color:#1B2430;vertical-align:top;">${escapeHtml(value)}</td></tr>`).join('')}
</table>
<p style="margin:18px 0;font-size:15px;line-height:1.6;color:#1B2430;">${escapeHtml(ask)}</p>
<p style="margin:0 0 20px;"><a href="${escapeHtml(link)}" style="display:inline-block;padding:11px 20px;background:#1565C0;color:#ffffff;border-radius:8px;font-size:15px;font-weight:600;text-decoration:none;">Review request</a></p>
<p style="margin:0;font-size:13px;color:#5F6B78;">Sent automatically by TWV Attendance.</p>
</td></tr></table></td></tr></table></body></html>`;
  const text = [subject, '', ...rows.map(([label, value]) => `${label}: ${value}`), '', ask, link].join('\n') + '\n';
  return { subject, html, text };
}

const CARD_LIMIT = 5;

function waitingCardHtml(requests, today, yesterday) {
  if (requests.length === 0) return '';
  const rows = requests.slice(0, CARD_LIMIT).map(r => `
      <div style="display:flex;align-items:center;gap:14px;padding:12px 0;border-top:1px solid #EEF1F3;">
        <div style="flex:1;min-width:0;">
          <strong>${escapeHtml(r.employeeName)}</strong> &middot; ${escapeHtml(r.name)}${r.again ? ' (applied again)' : ''}
          <div style="color:#5F6B78;font-size:0.88em;">${escapeHtml(r.when)} &middot; applied ${escapeHtml(appliedText(r.appliedAt, today, yesterday))}</div>
        </div>
        <a href="${escapeHtml(r.path)}" aria-label="Review ${escapeHtml(r.employeeName)}, ${escapeHtml(r.name)}" style="color:#1565C0;font-weight:600;text-decoration:none;padding:10px 0;">Review</a>
      </div>`).join('');
  const more = requests.length - CARD_LIMIT;
  return `
    <div class="card" id="waitingForApproval" style="border-color:#E3B15A;padding-bottom:8px;">
      <div style="font-weight:700;margin-bottom:10px;">Waiting for approval (${requests.length})</div>${rows}
      ${more > 0 ? `<div style="color:#5F6B78;font-size:0.88em;padding:12px 0;border-top:1px solid #EEF1F3;">${more} more. The counts in the menu show where they are.</div>` : ''}
    </div>`;
}

module.exports = {
  TYPES, describe, pendingCounts, pendingRequests, requestForAlert, approverAccounts, alertRecipients, alertEmail, waitingCardHtml, appliedText,
};
