// Medical certificates are health data about a named person, so the image isn't kept
// once it has done its job: CERTIFICATE_RETENTION_DAYS after the leave request is
// approved or rejected, the file itself is deleted. The row stays, with what Claude
// read (check_status, check_summary, check_findings) and purged_at, so the decision
// and the reason for it can still be read later. Pending requests are never touched.

const CERTIFICATE_RETENTION_DAYS = 30;

// "YYYY-MM-DD HH:MM:SS" timestamps compare correctly as strings, which is how
// decided_at is stored, so the cutoff is built in the same shape.
function certificatePurgeCutoff(now, formatTimestamp) {
  return formatTimestamp(new Date(now.getTime() - CERTIFICATE_RETENTION_DAYS * 86400000));
}

// db is the app's async wrapper (prepare(sql).all(...)). Returns one row per deleted
// image ({ id, leave_request_id, employee_id }) so each deletion can be logged.
async function purgeExpiredCertificates(db, nowTimestamp, cutoffTimestamp) {
  return await db.prepare(
    `UPDATE leave_certificates SET data = X'', size_bytes = 0, purged_at = ?
     WHERE purged_at IS NULL AND leave_request_id IN (
       SELECT id FROM leave_requests
       WHERE status IN ('approved', 'rejected') AND decided_at IS NOT NULL AND decided_at < ?
     )
     RETURNING id, leave_request_id, employee_id`
  ).all(nowTimestamp, cutoffTimestamp);
}

module.exports = { CERTIFICATE_RETENTION_DAYS, certificatePurgeCutoff, purgeExpiredCertificates };
