# AMC step 2: To do tab and one upload

Built from `docs/plans/amc-simplification.md` (phase 2), with the unlock rule the owner chose: an invoice unlocks after all visits due in its billing cycle have a report.

- **One upload** (`POST /api/procurement/amc/[id]/visit-report`): logs a scheduled visit with its report file. The cycle is found from the visit date. Visits are counted by the shared `logServiceEvent` helper, also used by the plain visit form.
- **Unlock**: visits per cycle = visits covered / total cycles, at least 1. When every visit due (per asset on a combined contract) has a report, the cycle's `po_service_reports` row is filed and the visits are linked to it. One visit per cycle unlocks at once, as before.
- **Early unlock**: the direct cycle-report route refuses a cycle that is short of visit reports, unless an admin or manager gives a reason (stored in `unlock_override_reason`, audited).
- **To do tab**: AMC opens on it. Groups: Overdue, Breakdowns, Invoice to upload, Reports due, Waiting on others (`src/lib/procurement/amc-todo.ts`). Floor managers see report and breakdown work only.
- **Migration 00822** adds `amc_service_events.service_report_id` and `po_service_reports.unlock_override_reason`. The old report route sends the new column only when used, so it works before the migration.

Not in this step: reminders and vendor QR uploads (step 3). A visit report uploaded after its cycle is already unlocked is kept on the visit and does not change the cycle report.

Rollback: drop the two columns (see the migration header).
