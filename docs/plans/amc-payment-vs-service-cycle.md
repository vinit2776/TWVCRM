# AMC: payment cycle and service visits are separate

Status: plan and mock only, nothing built. Mock: `mock-amc-payment-cycle.html` (Today vs After the change, Contract setup, The plan).

## What was asked
A contract has a payment cycle (how often the vendor bills, e.g. half-yearly = 2) and a number of service visits (e.g. 4). Not every visit needs an invoice. With 2 payments and 4 visits, the invoice for each payment can go up after any one of that period's visits.

## Decided (2026-12-21)
- A payment period's invoice unlocks after **any one** visit report in it.
- A visit counts toward the period its **date** falls in (as today).
- Every visit still gets its own report (for the record); the extra reports no longer hold up payment.

## Where the rule lives
Everything flows through `visitsRequiredPerCycle` in `src/lib/procurement/amc-visit-reports.ts`, used by the report dialog, `recordVisitReport`, `POST /api/procurement/service-reports` (422 `visit_reports_missing`), `withVisitProgress` (To do status) and vendor-upload accept. The rule is not stored, so no migration and no data change: existing contracts are read under the new rule.

## Build (one small PR)
1. Required reports per period becomes 1 (remove the visits/cycles division). Rewrite the unit tests and the `unlockLine` wording ("1 report is enough to bill").
2. Service-reports route: drop the 422 for periods that already have one report. Override (admin/manager) stays only for a period with no report.
3. Contract page: "Upload invoice here" on every visit row that has a report while the period is not invoiced.
4. To do: new low-priority group "Visit reports to add, not blocking payment"; overdue looks at the period only.
5. Setup (order page edit and new-service form): label the two fields "Payment cycle" and "Service visits a year", add the plain summary and year strip from the mock.
6. Help "How it works", What's New, and the AMC what-happens tips updated.

## Already locked periods
Nothing moves backward. A period with at least one report that is locked today unlocks when this ships.

## Open point
Payment periods with **no visit** in them (4 visits, paid monthly): today each still needs one report. Recommended: keep. Alternative: a "no visit due, bill anyway" reason (more to build and audit).

## Checks
Build, lint, tests; staging preview as office admin and floor manager (2 payments, 4 visits: one report unlocks, a second changes nothing); then the live site.
