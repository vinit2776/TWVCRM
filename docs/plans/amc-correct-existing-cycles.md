# AMC: correct the payment cycle and visits of an existing contract

Status: plan and mock only, nothing built. Mock: `mock-amc-correct-cycles.html` (Contract A no reports, Contract B running, The plan).

## Asked
AMCs set up before the payment-cycle / service-visit split need correcting. Admin, manager and office admin can do it.

## Decided (2026-12-21)
- Covers contracts that are already running too.
- Amounts: contract total before GST is kept, cost per cycle recalculated.

## Today
`update_amc_details` (PATCH `/api/procurement/orders/[id]`, admin/manager/office_admin) edits dates, visits covered and contacts. Payment cycle, number of cycles and cost per cycle cannot change after creation. The schedule is derived from (start, end, billing_cycle) alone (`cycleSchedule` in `src/lib/procurement/amc-running.ts`), so a naive change would renumber cycles that already have reports.

## Rule
- No report yet: re-split the whole contract. Recalculate billing_cycle, cycle_count, cost per cycle and the PO line together.
- Running: cycles with a report stay as they are (report, invoice, payment). The change starts at the first cycle without a report. Remaining months and remaining amount are re-split; a shorter last cycle is priced pro rata by months.
- Blocked with a reason: an invoice awaiting approval or rejected on a cycle that would change; visits below the number used; a combined AMC whose lines would end on different cycles.
- Reason required (5+ characters). Audit entry and contract activity: who, when, before, after, reason.
- Roles: admin, manager, office_admin.

## Build
1. PR 1, no report yet: Correct dialog on the Service contract block; one server action that updates the cycle fields and PO line(s) in one transaction (RPC) and audits. No migration.
2. PR 2, running: two columns on `purchase_orders` (cycle before the change, date the new cycle starts). `cycleSchedule` takes them so numbering stays continuous. Same change in `cycleSpan`, `cycleOfDate`, report state (To do), bill panel, reminders. One migration: staging first, production only on the owner's word.

## Checks
Staging with an invoiced and a paid settled cycle (must not move); combined AMC refusal; visit counts; reports tied to old cycles keep their cycle; build, lint, tests; live site after merge. No production contract is touched until someone presses Apply.
