# Petty cash: remove the old system, then add corrections

Plan of 2026-12-30. Stage 1 is built; the rest is not. Found by reading code, not by clicking each case.

## Decided
- A ticket expense paid from own money becomes a **claim** linked to the ticket.

## Clean-up, in stages

### 1. Stop new old-system entries (first, small)
- With cash slips on, refuse new `petty_cash_entries` and `petty_cash_requests` on the server.
- Ticket: own money uses the ticket claim that already existed (repaid from Acc Payables → Staff claims; in cash it now comes out of the box). **I used company cash** adds a bill on the person's open slip.
- New column `petty_cash_slip_lines.task_spend_pr_id` (migration).
- Ticket status (`task-spend-server.ts`) and the double-payment check (`api/procurement/bills`) read slip lines as well as old entries.
- Before release: confirm production has no pending old entries or requests.

Change for staff: no manager approval on the expense itself. The ticket spend is already approved; Accounts checks the bill and pays. A pay-back past the monthly limit still needs admin.

### 2. Move what is still needed
Day-book email (6:30 pm), weekly digest, Analytics: read slips, slip lines and the box ledger.

### 3. Remove old parts (after 2-4 weeks on cash slips; no switching back after this)
Old tabs and components, their APIs, Accounting → Petty Cash tab, fund requests panel, dashboard widgets, old kinds in approvals / expiry / my-requests, personal-book debit on vendor payments, old settings, the `petty_cash_slips_enabled` switch.

### 4. Archive the data
Keep old tables, block writes, offer an export. Check the approved expenses are all in Tally first. Keep `petty_cash_attachments` (shared by old and new).

## Corrections (after stage 1)
Rule: never edit or delete; reverse with a reason, both entries stay in the box history.

| Case | Fix |
|---|---|
| Wrong person or amount, given twice, "I didn't get it" | Cancel the slip before any bill is accepted |
| Bill or return accepted wrongly, wrong head | Reopen the line before Tally posting |
| Pay-back or top-up recorded wrongly | Admin reverses |
| Box count differs | Count the box: count + reason, admin approves |
| Mistake found after Tally posting | Admin reverses, records correcting voucher |
| Cash lost, person leaves | Admin write-off |
| Same bill twice | Warn on same amount and date |
| Bill dated earlier | Bill date field |

Also: a bill Accounts adds for someone and accepts itself should be accepted by an admin.
