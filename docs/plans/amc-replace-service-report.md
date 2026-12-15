# AMC: replace a saved service report (design note, not built)

## Problem
A saved service report cannot be changed. If the wrong file, date or note went in, the only way out is an admin deleting the row by hand. People fear pressing "Upload report" because of this.

## What the code does today
- `po_service_reports` has one row per billing cycle (duplicate cycle is refused). POST only; there is no PATCH or DELETE route.
- A bill for that cycle carries `vendor_bills.service_report_id`. The bill chain page shows the report file to approvers and accounts.
- The visit date feeds the "outside the cycle" warning and the facility asset history. Nothing else reads it for money.

## Proposal
A **Fix this report** action on a saved cycle, in the cycle list.

| Item | Rule |
|---|---|
| Who | Same people who can upload (`canRecordServiceReport`). Admin always. |
| What can change | File, visit date, notes. Never the cycle number. |
| While no invoice is linked | Anyone allowed can change all three. |
| Invoice linked, still pending | Allowed, but the form says the approver is looking at this file. A note is added to the bill's timeline. |
| Invoice approved or paid | Locked. Admin must un-approve first (existing rollback order). |
| Closed cycle | Locked, same chain-lock as every other AMC write. |
| Audit | Old and new file/date/notes logged on the purchase order. |
| Old file | Kept in storage. Only the link is replaced, so nothing is lost. |

## Build
- `PATCH /api/procurement/service-reports/[id]` with zod, role check, chain-lock, linked-bill check, audit.
- `ServiceReportDialog` gets an edit mode (prefilled, same form).
- "Fix this report" button on each saved cycle; unlocks the "mistake" line in the help text.
- No migration (update policy already exists).
- Tests: state table above as a pure function.

## Open questions
1. Should changing the file while the invoice is pending also notify the approver? (Recommendation: yes, a push to the same people who approve bills.)
2. Should the visit date be editable once an invoice is linked? (Recommendation: yes, with the same warning.)
