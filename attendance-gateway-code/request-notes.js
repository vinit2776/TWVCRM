// Rules shared by every "employee applies, manager decides" flow (leave, permission,
// corrections, overtime, field trips): the employee's reason and the manager's note
// are both required, and a rejected request can be filed again with a new reason.
// Each new attempt points at the one it replaces (previous_request_id), so the whole
// back-and-forth stays readable as one thread, however many rounds it takes.

const NOTE_MIN_LENGTH = 3;
const NOTE_MAX_LENGTH = 500;

// Tables that take part, and the column holding the employee's reason. Used to build
// the shared SQL below, so only names from this list ever reach a query string.
const REQUEST_TABLES = ['leave_requests', 'permission_requests', 'correction_requests', 'overtime_requests', 'field_trips'];

// Returns { value } with the trimmed text, or { error } with an i18n key.
function cleanNote(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (value.length < NOTE_MIN_LENGTH) return { error: 'notes.err_required' };
  if (value.length > NOTE_MAX_LENGTH) return { error: 'notes.err_too_long' };
  return { value };
}

// Nobody decides their own request. The main admin login has no employee profile, so
// it can always decide.
const OWN_REQUEST_MESSAGE = 'This is your own request. Another manager or the admin has to decide it.';
function isOwnRequest(user, employeeId) {
  return !!(user && user.employeeId) && user.employeeId === employeeId;
}

function ordinal(n) {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  return `${n}${({ 1: 'st', 2: 'nd', 3: 'rd' })[n % 10] || 'th'}`;
}

// The earlier attempts behind a request, oldest first. getById looks a request up in
// the same table (sync or async). Stops at a missing link or a loop, so a bad row can
// never hang a page.
async function earlierAttempts(request, getById) {
  const chain = [];
  const seen = new Set([request.id]);
  let previousId = request.previous_request_id;
  while (previousId != null && !seen.has(previousId) && chain.length < 50) {
    seen.add(previousId);
    const previous = await getById(previousId);
    if (!previous) break;
    chain.unshift(previous);
    previousId = previous.previous_request_id;
  }
  return chain;
}

// Whether `previous` may be filed again by this employee. reappliedAlready is true when
// another request already points at it — one rejection gets one follow-up, so the
// thread never forks into two parallel attempts. Returns null or an i18n key.
function reapplyError(previous, employeeId, reappliedAlready) {
  if (!previous || previous.employee_id !== employeeId) return 'notes.err_reapply_unknown';
  if (previous.status !== 'rejected') return 'notes.err_reapply_not_rejected';
  if (reappliedAlready) return 'notes.err_reapply_done';
  return null;
}

// "Apply again" for the same date skips the filing deadline (the first request was on
// time; the rejection may land after the window shut) — but only for this many days
// after the rejection. Past that the normal rules apply, so a rejection from months ago
// can't become a way back into a closed payroll month.
const REFILE_WAIVER_DAYS = 14;
function refilingWaiverApplies(previous, date, today) {
  if (!previous || previous.date !== date || !previous.decided_at) return false;
  const decided = new Date(`${String(previous.decided_at).slice(0, 10)}T00:00:00Z`);
  const now = new Date(`${today}T00:00:00Z`);
  if (Number.isNaN(decided.getTime()) || Number.isNaN(now.getTime())) return false;
  return (now - decided) / 86400000 <= REFILE_WAIVER_DAYS;
}

// The last day the waiver above applies, as YYYY-MM-DD, for telling the employee.
function refileWaiverEnds(previous) {
  if (!previous || !previous.decided_at) return null;
  const d = new Date(`${String(previous.decided_at).slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return null;
  d.setUTCDate(d.getUTCDate() + REFILE_WAIVER_DAYS);
  return d.toISOString().slice(0, 10);
}

// How long after the Apply-again window closes the corrections list still says so. Past
// that the note would just repeat on every old rejection.
const REFILE_CLOSED_NOTE_DAYS = 30;
// The date the window closed, if that is recent enough to mention; otherwise null (also
// when there is no decision date to count from).
function refileClosedNoteDate(previous, today) {
  const closedOn = refileWaiverEnds(previous);
  if (!closedOn) return null;
  const d = new Date(`${closedOn}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + REFILE_CLOSED_NOTE_DAYS);
  return today <= d.toISOString().slice(0, 10) ? closedOn : null;
}

// The database enforces one follow-up per rejection with a unique index on
// previous_request_id; a double-submitted "Apply again" loses the race with this error.
function isDuplicateFollowUp(err) {
  return /UNIQUE constraint failed: \w+\.previous_request_id/.test(String(err && err.message));
}

// Appended to the employee's in-app notification so they see why without opening the page.
function decisionNoteSuffix(note, decidedBy) {
  if (!note) return '';
  return ` ${decidedBy ? `${decidedBy}'s note` : 'Note'}: "${note}"`;
}

module.exports = {
  NOTE_MIN_LENGTH, NOTE_MAX_LENGTH, REQUEST_TABLES, REFILE_WAIVER_DAYS,
  cleanNote, isOwnRequest, OWN_REQUEST_MESSAGE, ordinal, earlierAttempts, reapplyError, decisionNoteSuffix, refilingWaiverApplies, refileWaiverEnds, refileClosedNoteDate, REFILE_CLOSED_NOTE_DAYS, isDuplicateFollowUp,
};
