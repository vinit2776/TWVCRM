'use strict';

// The two daily attendance emails: who has punched in by 10:00, and how the day went by
// 19:00. Built from the punches table directly rather than computeDayStatus(), because
// each report is a snapshot "as of" its cutoff: Vercel's Hobby cron can fire anywhere in
// the hour, so a 10:00 run may really start at 10:40, and the 19:00 run may land after
// an auto punch-out. Punches after the cutoff and synthetic auto punch-outs are both
// ignored, so the email reads the same either way.
// Kept out of server.js so it can be unit-tested against an in-memory database.

const {
  LAUNCH_DATE, GRACE_LATE_MINUTES, GRACE_EARLY_MINUTES, AUTO_CHECKOUT_AFTER_SHIFT_MINUTES,
  parseTimeToMinutes, timeOfDayMinutes, isSunday, effectivePunches,
} = require('./attendance-logic');
const { employeeBranchLabel } = require('./geofence');

const REPORTS = {
  morning: { cutoff: '10:00', title: 'Punch-in report', label: 'Morning' },
  evening: { cutoff: '19:00', title: 'Punch-out report', label: 'Evening' },
};

const CRON_PATH = '/internal/daily-report';

// Same rounding as computeOvertimeMinutes() in server.js, so the email and the Overtime
// page agree: worked span minus the scheduled shift, in whole quarter-hours.
const OVERTIME_ROUND_MINUTES = 15;
// Below this, unrequested time past the shift isn't reported as overtime in the email.
const UNREQUESTED_OVERTIME_MIN_MINUTES = 30;
// How far back an "absent N days running" streak is followed. Past this the email just
// says "day 15+"; it keeps the history query to a few weeks.
const STREAK_LOOKBACK_DAYS = 14;

// Which report a cron request asks for. Vercel's cron config documents `path` as a
// path and is silent on query strings, so the kind travels as a path segment
// (/internal/daily-report/morning) rather than ?kind=: a query string the platform
// dropped would leave the route answering 400 every morning, and a cron log nobody
// reads is the only place that would show. ?kind= still works for a hand-run retry.
// Returns null for anything that isn't a known report.
function reportKindFromPath(pathname, kindParam = null) {
  if (pathname !== CRON_PATH && !pathname.startsWith(`${CRON_PATH}/`)) return null;
  const kind = pathname.slice(CRON_PATH.length + 1) || kindParam;
  return Object.hasOwn(REPORTS, kind || '') ? kind : null;
}

const SOURCE_LABELS = {
  biometric: 'Biometric', office: 'App', wifi: 'App', remote: 'Remote', correction: 'Correction',
};

function minutesBetween(fromTs, toTs) {
  return (new Date(toTs.replace(' ', 'T')).getTime() - new Date(fromTs.replace(' ', 'T')).getTime()) / 60000;
}
function addDays(dateStr, n) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function overtimeFrom(checkInTs, checkOutTs, shift) {
  const scheduled = parseTimeToMinutes(shift.end) - parseTimeToMinutes(shift.start);
  const raw = Math.max(0, minutesBetween(checkInTs, checkOutTs) - scheduled);
  return Math.floor(raw / OVERTIME_ROUND_MINUTES) * OVERTIME_ROUND_MINUTES;
}

function createDailyReport(db, logic) {
  // Everything the report needs about one employee, as of the cutoff on dateStr.
  async function employeeSnapshot(emp, dateStr, cutoff) {
    const cutoffTs = `${dateStr} ${cutoff}:59`;
    const dayPunches = (await logic.getPunchesForDay(emp.id, dateStr))
      .filter(p => p.source !== 'auto' && p.timestamp <= cutoffTs);
    const punches = effectivePunches(dayPunches);
    const shift = logic.getShiftForDate(emp, dateStr, dayPunches);
    const homeBranch = employeeBranchLabel(emp.branch);
    const base = {
      id: emp.id, name: emp.name, branch: homeBranch, homeBranch, shiftStart: shift.start, shiftEnd: shift.end,
      shiftMinutes: parseTimeToMinutes(shift.end) - parseTimeToMinutes(shift.start),
    };
    if (punches.length === 0) {
      const leave = await logic.getApprovedLeaveForDate(emp.id, dateStr);
      if (leave) return { ...base, state: 'leave', leaveType: leave.leave_type, leaveEnd: leave.end_date };
      // A shift that hasn't started (plus grace) by the cutoff isn't "missing" yet.
      const started = parseTimeToMinutes(shift.start) + GRACE_LATE_MINUTES < parseTimeToMinutes(cutoff);
      return { ...base, state: started ? 'absent' : 'not_started', leaveType: null };
    }
    const checkIn = punches[0];
    const lateBy = timeOfDayMinutes(checkIn.timestamp) - parseTimeToMinutes(shift.start);
    const snap = {
      ...base,
      // Where they actually punched in, when the punch knows (remote punches don't).
      branch: checkIn.branch || (checkIn.source === 'remote' ? '' : base.branch),
      checkIn: checkIn.timestamp,
      source: SOURCE_LABELS[checkIn.source] || checkIn.source,
      lateBy: lateBy > GRACE_LATE_MINUTES ? lateBy : 0,
      overtimeMinutes: 0,
    };
    const breaks = await logic.getBreaksForDay(emp.id, dateStr);
    const breakMinutes = breaks
      .filter(b => b.end_ts && b.end_ts <= cutoffTs)
      .reduce((sum, b) => sum + minutesBetween(b.start_ts, b.end_ts), 0);
    if (punches.length % 2 !== 0) {
      const pastShiftEnd = parseTimeToMinutes(cutoff) >= parseTimeToMinutes(shift.end);
      const autoOutMin = Math.min(parseTimeToMinutes(shift.end) + AUTO_CHECKOUT_AFTER_SHIFT_MINUTES, 23 * 60 + 59);
      return {
        ...snap,
        state: 'in',
        pastShiftEnd,
        autoOut: `${String(Math.floor(autoOutMin / 60)).padStart(2, '0')}:${String(autoOutMin % 60).padStart(2, '0')}`,
        overtimeMinutes: pastShiftEnd ? overtimeFrom(checkIn.timestamp, cutoffTs, shift) : 0,
        workedMinutes: Math.max(0, minutesBetween(checkIn.timestamp, cutoffTs) - breakMinutes),
      };
    }
    const checkOut = punches[punches.length - 1];
    const outMin = timeOfDayMinutes(checkOut.timestamp);
    let leftEarly = outMin < parseTimeToMinutes(shift.end) - GRACE_EARLY_MINUTES;
    // Same rule as the calendar: an approved early-leave permission excuses it, as long as
    // they didn't leave even earlier than what was approved.
    const permission = leftEarly ? await logic.getApprovedPermissionForDate(emp.id, dateStr) : null;
    if (permission && outMin >= parseTimeToMinutes(permission.leave_time)) leftEarly = false;
    return {
      ...snap,
      state: leftEarly ? 'left_early' : 'out',
      checkOut: checkOut.timestamp,
      earlyBy: leftEarly ? parseTimeToMinutes(shift.end) - outMin : 0,
      // A typed-in correction isn't a recorded check-out, so it never earns overtime here
      // either (same rule as the Overtime page).
      overtimeMinutes: checkOut.source === 'correction' ? 0 : overtimeFrom(checkIn.timestamp, checkOut.timestamp, shift),
      workedMinutes: Math.max(0, minutesBetween(checkIn.timestamp, checkOut.timestamp) - breakMinutes),
    };
  }

  // Each employee's working days before dateStr, for the "4th late this month" and
  // "absent, day 3" counts and the month's attendance average. One query per table for
  // everyone, then walked in memory: the report runs for ~30 people, not per request.
  async function history(employees, dateStr, holidays) {
    const monthStart = `${dateStr.slice(0, 8)}01`;
    let from = addDays(dateStr, -STREAK_LOOKBACK_DAYS);
    if (monthStart < from) from = monthStart;
    if (from < LAUNCH_DATE) from = LAUNCH_DATE;
    const punchRows = await db.prepare(
      'SELECT employee_id, timestamp, direction, source, branch FROM punches WHERE timestamp >= ? AND timestamp < ? ORDER BY timestamp ASC'
    ).all(`${from} 00:00:00`, `${dateStr} 00:00:00`);
    const leaveRows = await db.prepare(
      "SELECT employee_id, start_date, end_date FROM leave_requests WHERE status = 'approved' AND end_date >= ? AND start_date < ?"
    ).all(from, dateStr);

    const punchesBy = new Map();
    for (const p of punchRows) {
      const key = `${p.employee_id}|${p.timestamp.slice(0, 10)}`;
      if (!punchesBy.has(key)) punchesBy.set(key, []);
      punchesBy.get(key).push(p);
    }
    const days = [];
    for (let d = from; d < dateStr; d = addDays(d, 1)) {
      if (!isSunday(d) && !holidays.has(d)) days.push(d);
    }

    const out = new Map();
    for (const emp of employees) {
      const mine = leaveRows.filter(l => l.employee_id === emp.id);
      const statusOf = (d) => {
        if (emp.date_joined && d < emp.date_joined) return null;
        if (mine.some(l => l.start_date <= d && d <= l.end_date)) return 'leave';
        const dayPunches = punchesBy.get(`${emp.id}|${d}`) || [];
        const punches = effectivePunches(dayPunches);
        if (punches.length === 0) return 'absent';
        const shift = logic.getShiftForDate(emp, d, dayPunches);
        return timeOfDayMinutes(punches[0].timestamp) - parseTimeToMinutes(shift.start) > GRACE_LATE_MINUTES ? 'late' : 'present';
      };
      const statuses = days.map(d => [d, statusOf(d)]).filter(([, s]) => s);
      const inMonth = statuses.filter(([d]) => d >= monthStart);
      let absentBefore = 0;
      for (let i = statuses.length - 1; i >= 0 && statuses[i][1] === 'absent'; i--) absentBefore++;
      out.set(emp.id, {
        lateBefore: inMonth.filter(([, s]) => s === 'late').length,
        absentBefore,
        streakCapped: absentBefore === statuses.length && absentBefore > 0 && from > LAUNCH_DATE,
        monthPresent: inMonth.filter(([, s]) => s === 'late' || s === 'present').length,
        monthExpected: inMonth.filter(([, s]) => s !== 'leave').length,
      });
    }
    return out;
  }

  // The first working day after a leave ends, for "back Thu".
  function backOn(endDate, holidays) {
    let d = addDays(endDate, 1);
    for (let i = 0; i < 60 && (isSunday(d) || holidays.has(d)); i++) d = addDays(d, 1);
    return d;
  }

  async function pendingCounts() {
    const count = async (table) => (await db.prepare(`SELECT COUNT(*) AS c FROM ${table} WHERE status = 'pending'`).get()).c;
    return {
      leave: await count('leave_requests'),
      correction: await count('correction_requests'),
      overtime: await count('overtime_requests'),
      permission: await count('permission_requests'),
      fieldTrip: await count('field_trips'),
    };
  }

  async function fieldTripsFor(dateStr, employees) {
    const names = new Map(employees.map(e => [e.id, e.name]));
    const rows = await db.prepare(
      "SELECT * FROM field_trips WHERE date = ? AND status IN ('pending', 'approved') ORDER BY recorded_at ASC"
    ).all(dateStr);
    return rows.filter(t => names.has(t.employee_id)).map(t => {
      let stops = 2;
      try {
        const parsed = JSON.parse(t.stops || 'null');
        if (Array.isArray(parsed) && parsed.length) stops = parsed.length;
      } catch { /* older trips have no stops column: just from and to */ }
      return {
        name: names.get(t.employee_id),
        from: t.from_address, to: t.to_address, roundTrip: !!t.round_trip,
        stops, km: t.distance_km, amount: t.amount, status: t.status,
      };
    });
  }

  function branchSplit(rows) {
    const map = new Map();
    for (const r of rows) {
      if (r.state === 'leave' || !r.homeBranch) continue;
      const b = map.get(r.homeBranch) || { name: r.homeBranch, present: 0, expected: 0 };
      b.expected++;
      if (r.checkIn) b.present++;
      map.set(r.homeBranch, b);
    }
    return [...map.values()].sort((a, b) => b.expected - a.expected);
  }

  // { skipped } on a holiday or Sunday; otherwise the rows for that kind of report.
  async function buildReport(kind, dateStr) {
    const def = REPORTS[kind];
    if (!def) throw new Error(`Unknown report kind: ${kind}`);
    const holiday = await logic.getHoliday(dateStr);
    if (holiday) return { kind, date: dateStr, skipped: `Holiday: ${holiday.name}` };
    if (isSunday(dateStr)) return { kind, date: dateStr, skipped: 'Sunday' };

    const employees = (await db.prepare('SELECT * FROM employees ORDER BY name').all())
      .filter(e => !e.date_joined || e.date_joined <= dateStr);
    const holidayRows = await db.prepare('SELECT date FROM holidays WHERE date >= ? AND date <= ?')
      .all(addDays(dateStr, -45), addDays(dateStr, 75));
    const holidays = new Set(holidayRows.map(h => h.date));

    const rows = [];
    for (const emp of employees) rows.push(await employeeSnapshot(emp, dateStr, def.cutoff));
    const past = await history(employees, dateStr, holidays);
    for (const r of rows) {
      const h = past.get(r.id);
      r.lateThisMonth = h.lateBefore + (r.lateBy ? 1 : 0);
      r.absentDays = r.state === 'absent' ? h.absentBefore + 1 : 0;
      r.absentCapped = r.state === 'absent' && h.streakCapped;
      if (r.state === 'leave') r.backOn = backOn(r.leaveEnd, holidays);
    }
    // Overtime approval only matters for the people actually past their shift.
    for (const r of rows) {
      if (r.overtimeMinutes > 0 || (r.state === 'in' && r.pastShiftEnd)) {
        const ot = await db.prepare(
          "SELECT planned_hours FROM overtime_requests WHERE employee_id = ? AND date = ? AND status = 'approved'"
        ).get(r.id, dateStr);
        r.overtimeApproved = !!ot;
        r.overtimePlannedHours = ot ? ot.planned_hours : null;
      }
    }

    const monthPresent = [...past.values()].reduce((s, h) => s + h.monthPresent, 0);
    const monthExpected = [...past.values()].reduce((s, h) => s + h.monthExpected, 0);
    const byTime = (key) => (a, b) => (a[key] || '').localeCompare(b[key] || '');
    const onLeave = rows.filter(r => r.state === 'leave');
    const absent = rows.filter(r => r.state === 'absent').sort((a, b) => b.absentDays - a.absentDays || a.name.localeCompare(b.name));
    const punchedIn = rows.filter(r => r.checkIn).sort(byTime('checkIn'));
    const report = {
      kind, date: dateStr, cutoff: def.cutoff, title: def.title, label: def.label,
      total: rows.length, onLeave,
      expected: rows.length - onLeave.length,
      present: punchedIn.length,
      monthAverage: monthExpected > 0 ? monthPresent / monthExpected : null,
      branches: branchSplit(rows),
      pending: await pendingCounts(),
    };
    if (kind === 'morning') {
      return {
        ...report,
        notIn: absent,
        notStarted: rows.filter(r => r.state === 'not_started'),
        late: punchedIn.filter(r => r.lateBy),
        onTime: punchedIn.filter(r => !r.lateBy),
      };
    }
    const stillIn = punchedIn.filter(r => r.state === 'in');
    const out = rows.filter(r => r.state === 'out').sort(byTime('checkOut'));
    // Overtime counts once it's real: a finished day past the shift, or someone still in
    // on approved overtime. Still in with no request is more likely a missed punch-out,
    // so it's flagged on its own rather than added to the overtime total.
    // A quarter-hour past shift with no request is usually just leaving a little late,
    // so unrequested overtime only shows from UNREQUESTED_OVERTIME_MIN_MINUTES.
    const overtime = punchedIn.filter(r => r.overtimeMinutes > 0
      && (r.overtimeApproved || r.overtimeMinutes >= UNREQUESTED_OVERTIME_MIN_MINUTES)
      && (r.state === 'out' || (r.state === 'in' && r.overtimeApproved)));
    for (const r of out) if (!overtime.includes(r)) r.overtimeMinutes = 0;
    const done = [...out, ...rows.filter(r => r.state === 'left_early')];
    return {
      ...report,
      stillIn,
      leftEarly: rows.filter(r => r.state === 'left_early').sort(byTime('checkOut')),
      out,
      absent,
      overtime,
      overtimeMinutes: overtime.reduce((s, r) => s + r.overtimeMinutes, 0),
      averageWorkedMinutes: done.length ? done.reduce((s, r) => s + r.workedMinutes, 0) / done.length : null,
      fieldTrips: await fieldTripsFor(dateStr, employees),
    };
  }

  return { buildReport };
}

// --- Email rendering. Inline styles and tables only: that's what mail clients render.
// Fixed colours (no CSS variables or media queries) so Gmail and Outlook show the same
// thing; the tints are pale enough that a client's own dark mode can recolour them. ---

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
function clock(ts) {
  const [h, m] = ts.split(' ')[1].split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function clock24(hhmm) {
  return clock(`x ${hhmm}`);
}
function shortClock(ts) {
  return clock(ts).replace(/ (AM|PM)$/, '');
}
function hoursText(minutes) {
  const m = Math.round(minutes);
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
}
function durationText(minutes) {
  const m = Math.round(minutes);
  const h = Math.floor(m / 60);
  if (!h) return `${m}m`;
  return m % 60 ? `${h}h ${m % 60}m` : `${h}h`;
}
function longDate(dateStr) {
  return new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}
function headingDate(dateStr) {
  return new Date(`${dateStr}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
}
function ordinal(n) {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return `${n}${s}`;
}
function percent(fraction) {
  return `${Math.round(fraction * 100)}%`;
}
function backText(report, r) {
  const days = Math.round((new Date(`${r.backOn}T00:00:00Z`) - new Date(`${report.date}T00:00:00Z`)) / 86400000);
  if (days === 1) return 'Back tomorrow';
  const opts = days <= 6 ? { weekday: 'short' } : { day: 'numeric', month: 'short' };
  return `Back ${new Date(`${r.backOn}T00:00:00Z`).toLocaleDateString('en-GB', { ...opts, timeZone: 'UTC' })}`;
}
function absentText(r) {
  if (r.absentDays < 2) return '';
  return `day ${r.absentDays}${r.absentCapped ? '+' : ''}`;
}
function initials(name) {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  const first = parts[0] ? parts[0][0] : '?';
  const last = parts.length > 1 ? parts[parts.length - 1][0] : '';
  return (first + last).toUpperCase();
}

const C = {
  text: '#1F2933', sub: '#5F6B7A', muted: '#8A94A3', line: '#EEF0F3', card: '#F5F7FA', page: '#F4F3EF', white: '#FFFFFF',
  link: '#185FA5', rowTint: '#FCEEEE', tintTag: '#F8DCDC',
};
const TONE = {
  green: { bg: '#EAF3DE', fg: '#3B6D11', fill: '#639922' },
  amber: { bg: '#FAEEDA', fg: '#854F0B', fill: '#EF9F27' },
  purple: { bg: '#EEEDFE', fg: '#534AB7', fill: '#7F77DD' },
  blue: { bg: '#E6F1FB', fg: '#185FA5', fill: '#378ADD' },
  red: { bg: '#FCEBEB', fg: '#A32D2D', fill: '#E24B4A' },
  grey: { bg: '#F1EFE8', fg: '#5F5E5A', fill: '#B4B2A9' },
  pale: { bg: '#F5F7FA', fg: '#5F6B7A', fill: '#D3D1C7' },
};

function pill(text, tone, tinted = false) {
  const bg = tinted ? C.tintTag : tone.bg;
  return `<span style="display:inline-block;background:${bg};color:${tone.fg};border-radius:10px;padding:2px 9px;font-size:11px;line-height:16px;white-space:nowrap;">${escapeHtml(text)}</span>`;
}
function hoursBar(minutes, ofMinutes, tone, label) {
  const pct = ofMinutes > 0 ? Math.max(0, Math.min(100, Math.round((minutes / ofMinutes) * 100))) : 0;
  const fill = pct > 0 ? `<td width="${pct}%" height="6" style="background:${tone.fill};border-radius:3px;font-size:0;line-height:0;">&nbsp;</td>` : '';
  const rest = pct < 100 ? '<td height="6" style="font-size:0;line-height:0;">&nbsp;</td>' : '';
  return `<table role="presentation" width="84" cellpadding="0" cellspacing="0" style="border-collapse:separate;background:${C.line};border-radius:3px;"><tr>${fill}${rest}</tr></table>
    <div style="font-size:11px;color:${C.muted};text-align:right;margin-top:2px;">${escapeHtml(label)}</div>`;
}
// One person: initials circle, name over a muted line, an optional hours bar, then the
// time and tag on the right. `tinted` is for the few rows that need someone to act.
function personRow({ name, sub = '', tone, tag = '', time = '', bar = '', tinted = false }) {
  const edge = tinted ? '10px' : '0';
  const frame = tinted
    ? `background:${C.rowTint};border-radius:8px;margin:4px 0;`
    : `border-top:1px solid ${C.line};`;
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;${frame}"><tr>
    <td width="38" valign="middle" style="padding:8px 0 8px ${edge};">
      <div style="width:28px;height:28px;line-height:28px;border-radius:14px;background:${tinted ? C.tintTag : tone.bg};color:${tone.fg};font-size:11px;font-weight:600;text-align:center;">${escapeHtml(initials(name))}</div></td>
    <td valign="middle" style="padding:8px 8px 8px 0;font-size:13px;color:${C.text};">${escapeHtml(name)}${sub ? `<div style="font-size:11px;color:${C.muted};margin-top:1px;">${escapeHtml(sub)}</div>` : ''}</td>
    ${bar ? `<td width="92" valign="middle" style="padding:8px 10px 8px 0;">${bar}</td>` : ''}
    <td align="right" valign="middle" style="padding:8px ${edge} 8px 0;white-space:nowrap;">${time ? `<span style="font-size:12px;color:${C.sub};margin-right:6px;">${escapeHtml(time)}</span>` : ''}${tag}</td>
  </tr></table>`;
}
function section(title, rightLabel, rowsHtml) {
  if (rowsHtml.length === 0) return '';
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:20px 0 4px;"><tr>
      <td style="font-size:12px;font-weight:600;color:${C.sub};">${escapeHtml(title)}</td>
      <td align="right" style="font-size:12px;color:${C.muted};">${escapeHtml(rightLabel)}</td></tr></table>
    ${rowsHtml.join('')}`;
}
function namesLine(title, people) {
  if (people.length === 0) return '';
  return `<div style="font-size:12px;color:${C.sub};line-height:1.6;margin-top:14px;"><span style="color:${C.text};font-weight:600;">${escapeHtml(title)} (${people.length})</span> &mdash; ${escapeHtml(people.join(', '))}</div>`;
}
function attentionBox(lines) {
  if (lines.length === 0) return '';
  return `<div style="background:${TONE.red.bg};color:${TONE.red.fg};border-radius:10px;padding:10px 14px;font-size:13px;line-height:1.5;margin-top:16px;">
    <div style="font-weight:600;margin-bottom:2px;">Needs attention</div>${lines.map(l => `<div>${escapeHtml(l)}</div>`).join('')}</div>`;
}
function statTile(value, label, tone) {
  const bg = tone ? tone.bg : C.card;
  const fg = tone ? tone.fg : C.text;
  const lc = tone ? tone.fg : C.muted;
  return `<td width="25%" valign="top" style="background:${bg};border-radius:10px;padding:10px 12px;">
    <div style="font-size:20px;font-weight:600;color:${fg};line-height:1.2;">${escapeHtml(value)}</div>
    <div style="font-size:11px;color:${lc};margin-top:2px;">${escapeHtml(label)}</div></td>`;
}
function statusBar(segments) {
  const shown = segments.filter(s => s.count > 0);
  const total = shown.reduce((s, x) => s + x.count, 0);
  if (!total) return '';
  const cells = shown.map((s, i) => `<td width="${Math.max(1, Math.round((s.count / total) * 100))}%" height="8" style="background:${s.tone.fill};font-size:0;line-height:0;${i ? `border-left:2px solid ${C.white};` : ''}">&nbsp;</td>`).join('');
  const legend = shown.map(s => `<span style="white-space:nowrap;margin-right:14px;"><span style="display:inline-block;width:8px;height:8px;border-radius:4px;background:${s.tone.fill};margin-right:5px;"></span>${s.count} ${escapeHtml(s.label)}</span>`).join(' ');
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:separate;border-radius:4px;overflow:hidden;margin:12px 0 8px;"><tr>${cells}</tr></table>
    <div style="font-size:11px;color:${C.sub};line-height:1.8;">${legend}</div>`;
}
function chip(text, tone) {
  return `<span style="display:inline-block;background:${tone.bg};color:${tone.fg};border-radius:12px;padding:4px 10px;font-size:12px;margin:0 6px 6px 0;">${escapeHtml(text)}</span>`;
}
function branchText(report) {
  return report.branches.map(b => `${b.name} ${b.present}/${b.expected}`).join(' · ');
}
const PENDING_LINKS = [
  ['leave', 'leave', '/leave'], ['correction', 'correction', '/corrections'], ['overtime', 'overtime', '/overtime'],
  ['permission', 'early leave', '/permission'], ['fieldTrip', 'field trip', '/field-trip'],
];
function pendingHtml(report, appUrl) {
  const parts = PENDING_LINKS.filter(([key]) => report.pending[key] > 0).map(([key, label, path]) => {
    const text = `${report.pending[key]} ${label}`;
    return appUrl ? `<a href="${escapeHtml(appUrl + path)}" style="color:${C.link};text-decoration:none;">${escapeHtml(text)}</a>` : escapeHtml(text);
  });
  return parts.length ? `Waiting on you: ${parts.join(' · ')}` : 'No requests waiting';
}
function pendingText(report) {
  const parts = PENDING_LINKS.filter(([key]) => report.pending[key] > 0).map(([key, label]) => `${report.pending[key]} ${label}`);
  return parts.length ? `Waiting on you: ${parts.join(', ')}` : '';
}

// Everyone not in yet, worst first: missing for days, then missing today, then a later
// shift that simply hasn't started.
function morningBody(report) {
  const lines = [];
  for (const r of report.notIn.filter(x => x.absentDays >= 2)) {
    lines.push(`${r.name} hasn't punched in and has no leave (${absentText(r)} running)`);
  }
  const todayOnly = report.notIn.filter(x => x.absentDays < 2);
  if (todayOnly.length) lines.push(`Not in yet, no leave: ${todayOnly.map(r => r.name).join(', ')}`);
  for (const r of report.late.filter(x => x.lateThisMonth >= 3)) {
    lines.push(`${r.name} is late for the ${ordinal(r.lateThisMonth)} time this month`);
  }

  const pct = report.expected ? ` <span style="font-size:12px;color:${C.sub};">${percent(report.present / report.expected)}</span>` : '';
  const hero = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
      <td style="font-size:14px;color:${C.sub};"><span style="font-size:34px;font-weight:600;color:${C.text};line-height:1;">${report.present}</span>&nbsp; of ${report.expected} working today are in</td>
      <td align="right" style="white-space:nowrap;">${pct}</td></tr></table>
    ${statusBar([
    { count: report.onTime.length, label: 'on time', tone: TONE.green },
    { count: report.late.length, label: 'late', tone: TONE.amber },
    { count: report.notIn.length, label: 'not in', tone: TONE.red },
    { count: report.notStarted.length, label: 'shift later', tone: TONE.pale },
    { count: report.onLeave.length, label: 'on leave', tone: TONE.grey },
  ])}`;

  const notInRows = [
    ...report.notIn.map(r => personRow({
      name: r.name, sub: [r.homeBranch, `shift ${clock24(r.shiftStart)}`].filter(Boolean).join(' · '),
      tone: TONE.red, tinted: r.absentDays >= 2,
      tag: pill(r.absentDays >= 2 ? `No leave · ${absentText(r)}` : 'No punch yet', TONE.red, r.absentDays >= 2),
    })),
    ...report.notStarted.map(r => personRow({
      name: r.name, sub: r.homeBranch, tone: TONE.grey, tag: pill(`Shift ${clock24(r.shiftStart)}`, TONE.pale),
    })),
  ];
  const lateRows = report.late.map(r => personRow({
    name: r.name, sub: [r.branch, r.source].filter(Boolean).join(' · '), tone: TONE.amber, time: shortClock(r.checkIn),
    tag: pill(`+${durationText(r.lateBy)}${r.lateThisMonth >= 2 ? ` · ${ordinal(r.lateThisMonth)} this month` : ''}`, TONE.amber),
  }));
  const leaveRows = report.onLeave.map(r => personRow({
    name: r.name, sub: r.leaveType || 'Leave', tone: TONE.grey, tag: pill(backText(report, r), TONE.grey),
  }));
  return {
    lines,
    top: hero,
    body: [
      section('Not in yet', String(notInRows.length), notInRows),
      section('Late', String(lateRows.length), lateRows),
      section('On leave', String(leaveRows.length), leaveRows),
      namesLine('On time', report.onTime.map(r => r.name)),
    ].join(''),
    footerLeft: escapeHtml(branchText(report)),
  };
}

function eveningBody(report) {
  const noRequest = report.overtime.filter(r => !r.overtimeApproved);
  const strandedIn = report.stillIn.filter(r => r.pastShiftEnd && !r.overtimeApproved);
  const lines = [];
  if (report.absent.length) lines.push(`Absent with no leave: ${report.absent.map(r => r.name + (r.absentDays >= 2 ? ` (${absentText(r)})` : '')).join(', ')}`);
  const unapproved = [...new Set([...strandedIn, ...noRequest].map(r => r.name))];
  if (unapproved.length) lines.push(`Past shift end with no overtime request: ${unapproved.join(', ')}`);

  const attendanceLabel = report.monthAverage === null ? 'Attendance today' : `Attendance · avg ${percent(report.monthAverage)}`;
  const tiles = `<table role="presentation" width="100%" cellpadding="0" cellspacing="6" style="border-collapse:separate;margin:0 -6px;"><tr>
    ${statTile(report.expected ? percent(report.present / report.expected) : '—', attendanceLabel, null)}
    ${statTile(report.averageWorkedMinutes === null ? '—' : hoursText(report.averageWorkedMinutes), 'Avg hours worked', null)}
    ${statTile(report.overtimeMinutes ? durationText(report.overtimeMinutes) : '0h', `Overtime · ${report.overtime.length} ${report.overtime.length === 1 ? 'person' : 'people'}`, report.overtimeMinutes ? TONE.purple : null)}
    ${statTile(String(report.absent.length), 'Absent, no leave', report.absent.length ? TONE.red : null)}
  </tr></table>`;
  const leftIn = report.stillIn.filter(r => r.pastShiftEnd);
  const chips = [
    leftIn.length ? chip(`${leftIn.length} still punched in`, TONE.amber) : '',
    report.leftEarly.length ? chip(`${report.leftEarly.length} left early`, TONE.amber) : '',
    noRequest.length ? chip(`${noRequest.length} overtime not requested`, TONE.red) : '',
  ].join('');

  const inOut = r => `${shortClock(r.checkIn)} → ${r.checkOut ? clock(r.checkOut) : 'still in'}`;
  const sub = r => [r.branch, inOut(r)].filter(Boolean).join(' · ');
  const bar = (r, tone) => hoursBar(r.workedMinutes, r.shiftMinutes, tone, r.state === 'in' ? `${hoursText(r.workedMinutes)} so far` : hoursText(r.workedMinutes));
  const look = [];
  // 1. Past shift end with no approved overtime: forgot to punch out, or unapproved hours.
  for (const r of report.stillIn.filter(x => x.pastShiftEnd && !x.overtimeApproved)) {
    look.push(personRow({ name: r.name, sub: `${sub(r)} · auto-out ${clock24(r.autoOut)}`, tone: TONE.red, tinted: true, bar: bar(r, TONE.purple), tag: pill('Still in · no overtime request', TONE.red, true) }));
  }
  for (const r of report.out.filter(x => x.overtimeMinutes > 0 && !x.overtimeApproved)) {
    look.push(personRow({ name: r.name, sub: sub(r), tone: TONE.red, tinted: true, bar: bar(r, TONE.purple), tag: pill(`OT +${durationText(r.overtimeMinutes)} · no request`, TONE.red, true) }));
  }
  // 2. Absent with no leave.
  for (const r of report.absent) {
    look.push(personRow({ name: r.name, sub: [r.homeBranch, 'no punches'].filter(Boolean).join(' · '), tone: TONE.red, tinted: true, bar: hoursBar(0, 1, TONE.red, '—'), tag: pill(`Absent, no leave${r.absentDays >= 2 ? ` · ${absentText(r)}` : ''}`, TONE.red, true) }));
  }
  // 3. Approved overtime, finished or still going.
  for (const r of report.overtime.filter(x => x.overtimeApproved)) {
    const text = r.state === 'in' ? `OT +${durationText(r.overtimeMinutes)} so far · approved` : `OT +${durationText(r.overtimeMinutes)} · approved`;
    look.push(personRow({ name: r.name, sub: sub(r), tone: TONE.purple, bar: bar(r, TONE.purple), tag: pill(text, TONE.purple) }));
  }
  for (const r of report.stillIn.filter(x => x.pastShiftEnd && x.overtimeApproved && !x.overtimeMinutes)) {
    look.push(personRow({ name: r.name, sub: sub(r), tone: TONE.purple, bar: bar(r, TONE.purple), tag: pill('Overtime approved', TONE.purple) }));
  }
  // 4. Left early.
  for (const r of report.leftEarly) {
    look.push(personRow({ name: r.name, sub: sub(r), tone: TONE.amber, bar: bar(r, TONE.amber), tag: pill(`Left ${durationText(r.earlyBy)} early`, TONE.amber) }));
  }
  // 5. A later shift that's still going at 7 PM.
  for (const r of report.stillIn.filter(x => !x.pastShiftEnd)) {
    look.push(personRow({ name: r.name, sub: sub(r), tone: TONE.grey, bar: bar(r, TONE.green), tag: pill(`On shift till ${clock24(r.shiftEnd)}`, TONE.pale) }));
  }

  const tripRows = report.fieldTrips.map(t => personRow({
    name: t.name,
    sub: [`${t.from} → ${t.to}${t.roundTrip ? ' (round trip)' : ''}`, t.amount ? `₹${Math.round(t.amount)}` : '', t.status === 'pending' ? 'awaiting approval' : ''].filter(Boolean).join(' · '),
    tone: TONE.blue,
    tag: pill(`${t.stops} stops · ${Math.round(t.km * 10) / 10} km`, TONE.blue),
  }));
  const fullDay = report.out.filter(r => !r.overtimeMinutes).map(r => r.name);
  const leave = report.onLeave.map(r => `${r.name} (${r.leaveType || 'Leave'}, ${backText(report, r).replace(/^Back/, 'back')})`);
  return {
    lines,
    top: tiles,
    body: [
      chips ? `<div style="margin-top:14px;">${chips}</div>` : '',
      section('Needs a look', 'Hours vs shift', look),
      section('Field trips', String(tripRows.length), tripRows),
      namesLine('Full day', fullDay),
      leave.length ? `<div style="font-size:12px;color:${C.sub};line-height:1.6;margin-top:8px;"><span style="color:${C.text};font-weight:600;">On leave (${leave.length})</span> &mdash; ${escapeHtml(leave.join(', '))}</div>` : '',
    ].join(''),
    footerLeft: escapeHtml(branchText(report)),
  };
}

function renderReportEmail(report, { deviceOfflineSince = null, appUrl = '' } = {}) {
  const heading = `${report.title} · ${longDate(report.date)} · ${clock24(report.cutoff)}`;
  const part = report.kind === 'morning' ? morningBody(report) : eveningBody(report);
  const subline = report.kind === 'morning'
    ? `Snapshot at ${clock24(report.cutoff)} · ${report.total} employees`
    : `Day wrap-up at ${clock24(report.cutoff)} · ${report.total} employees`;
  const warning = deviceOfflineSince
    ? `<div style="background:${TONE.amber.bg};color:${TONE.amber.fg};border-radius:10px;padding:10px 14px;font-size:13px;margin-top:16px;">The biometric device hasn't reached the app since ${escapeHtml(deviceOfflineSince)}. Biometric punches after that may be missing here until it reconnects.</div>`
    : '';
  const open = appUrl
    ? `<a href="${escapeHtml(appUrl)}/admin/attendance" style="color:${C.link};text-decoration:none;">Open attendance &rarr;</a>`
    : '';
  const html = `<!doctype html><html><body style="margin:0;padding:24px 12px;background:${C.page};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:620px;margin:0 auto;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.white};border:1px solid #E4E7EB;border-radius:12px;border-collapse:separate;">
    <tr><td style="padding:20px 22px 4px;">
      <div style="font-size:11px;color:${C.muted};letter-spacing:0.06em;text-transform:uppercase;">TWV Attendance · ${escapeHtml(report.label)}</div>
      <div style="font-size:20px;font-weight:600;color:${C.text};margin-top:2px;">${escapeHtml(headingDate(report.date))}</div>
      <div style="font-size:12px;color:${C.sub};margin-bottom:14px;">${escapeHtml(subline)}</div>
    </td></tr>
    <tr><td style="padding:0 22px 20px;">
      ${part.top}
      ${warning}
      ${attentionBox(part.lines)}
      ${part.body}
    </td></tr>
    <tr><td style="background:${C.card};border-radius:0 0 12px 12px;padding:12px 22px;font-size:12px;color:${C.sub};line-height:1.6;">
      ${part.footerLeft ? `<div>${part.footerLeft}</div>` : ''}
      <div>${pendingHtml(report, appUrl)}${open ? ` &nbsp;·&nbsp; ${open}` : ''}</div>
    </td></tr>
  </table>
  <div style="font-size:11px;color:${C.muted};text-align:center;margin-top:12px;">Sent automatically by TWV Attendance.</div>
  </div></body></html>`;
  return { subject: heading, html, text: renderText(report) };
}

// Plain-text part, for clients that don't show HTML (and spam filters that want one).
function renderText(report) {
  const lines = [`${report.title} — ${longDate(report.date)}, as of ${clock24(report.cutoff)}`];
  if (report.expected) lines.push(`${report.present} of ${report.expected} working today are in (${percent(report.present / report.expected)})`);
  lines.push('');
  const list = (title, rows, fmt) => {
    if (rows.length === 0) return;
    lines.push(`${title} (${rows.length})`);
    for (const r of rows) lines.push(`  - ${fmt(r)}`);
    lines.push('');
  };
  if (report.kind === 'morning') {
    list('Not punched in yet', report.notIn, r => `${r.name}${r.absentDays >= 2 ? ` (no leave, ${absentText(r)})` : ''}`);
    list('Shift starts later', report.notStarted, r => `${r.name}: ${clock24(r.shiftStart)}`);
    list('Punched in late', report.late, r => `${r.name}: ${clock(r.checkIn)} (+${r.lateBy}m${r.lateThisMonth >= 2 ? `, ${ordinal(r.lateThisMonth)} this month` : ''})`);
    list('On time', report.onTime, r => `${r.name}: ${clock(r.checkIn)}`);
  } else {
    list('Still punched in at 7 PM', report.stillIn, r => `${r.name}: in ${clock(r.checkIn)}${r.pastShiftEnd ? (r.overtimeApproved ? ', overtime approved' : ', no overtime request') : `, shift till ${clock24(r.shiftEnd)}`}`);
    list('Absent today, no leave', report.absent, r => `${r.name}${r.absentDays >= 2 ? ` (${absentText(r)})` : ''}`);
    list('Overtime', report.overtime, r => `${r.name}: +${durationText(r.overtimeMinutes)}${r.state === 'in' ? ' so far' : ''} (${r.overtimeApproved ? 'approved' : 'no request'})`);
    list('Left before shift end', report.leftEarly, r => `${r.name}: ${clock(r.checkIn)} - ${clock(r.checkOut)}`);
    list('Punched out', report.out, r => `${r.name}: ${clock(r.checkIn)} - ${clock(r.checkOut)} (${hoursText(r.workedMinutes)})`);
    list('Field trips', report.fieldTrips, t => `${t.name}: ${t.from} -> ${t.to}, ${t.stops} stops, ${Math.round(t.km * 10) / 10} km`);
  }
  list('On leave', report.onLeave, r => `${r.name}: ${r.leaveType || 'Leave'}, ${backText(report, r).replace(/^Back/, 'back')}`);
  const pending = pendingText(report);
  if (pending) lines.push(pending);
  return lines.join('\n').trim() + '\n';
}

// "a@x.com, b@y.com\nc@z.com" -> ['a@x.com', 'b@y.com', 'c@z.com'], or null if any is invalid.
function parseRecipients(raw) {
  const list = String(raw || '').split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
  if (list.some(e => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) return null;
  return list;
}

// Resend's HTTP API, called directly so the gateway keeps a single dependency.
async function sendEmail({ apiKey, from, to, subject, html, text }, fetchImpl = fetch) {
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to, subject, html, text }),
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`Resend ${res.status}: ${body.slice(0, 300)}`);
  }
  return (await res.json()).id;
}

module.exports = { createDailyReport, renderReportEmail, parseRecipients, sendEmail, reportKindFromPath, CRON_PATH, REPORTS };
