# Spend on tasks and work orders

Status: **stage 1 built** (migration `00787_task_spend.sql`); stages 2, 3 and 4 built.
Example case: FA-2026-00023 (painting, resolved, no vendor, amount, approval or payment recorded).

## 1. Requirement

- A task or work order starts as **No spend**. Creating one asks nothing extra.
- Spend can be added at any time, including after the work is done (flagged).
- Approval by manager or admin, with a **purchase order optional**.
- Payment mode and details captured: vendor payment, petty cash, or staff paid and is repaid.
- Visible on the task, in Material Requests and in approval surfaces, with a link to send on WhatsApp.
- At every step the screen says where it is stuck, what happens next and who to contact.

## 2. Today

- Tasks / work orders are `facility_issues`. The only money field is `parts_cost` on resolve.
- Material requests: created by admin, manager, office_admin, coordinator; approved by manager up to ₹20,000, admin above, with budget checks.
- Vendor bills can exist without a PO. They have their own approval (**admin only**) and payment batch.
- Petty cash has its own approvals and ledger. Staff repayment does not exist.
- Login always lands on the dashboard, so a shared link is lost when signed out.

## 3. Flow

Add spend → material request → approve (PO or no PO) → issue PO if chosen → add bill → check → pay.

- **One request, one status.** A task spend is a material request tagged with its ticket. The task, the MR list and approval surfaces read the same record.
- The assignee enters vendor, estimate and purpose. Centre comes from the ticket; company and department are pre-filled and editable.
- Assignees outside the procurement roles can raise a request from their own ticket, and see only that.
- Approver chooses PO or no PO. The requester may suggest.
- Without PO: vendor bill, petty cash or staff claim. With PO: vendor bill against the PO.
- Nobody approves their own request. The MR approve route does not enforce this today.
- Resolving a task never waits for payment.
- An approved no-PO request must close when paid, not sit as "waiting for order".
- One spend creates one money record.

## 4. Process review

| Friction | Change |
|---|---|
| Procurement form is long for a small job | Three fields on the ticket; the rest pre-filled |
| Up to three approvals (request, bill or expense, second petty cash stage) | Keep request approval. The later check shows "matches approved amount" for a one-tap confirm |
| Approver only finds out from the top bar icon | MR list, ticket, dashboard, notification, WhatsApp link |
| Vendor missing blocks the requester | Type the name; office admin, manager or admin adds it before the bill |
| Manager hits an error above ₹20,000 or over budget | Say "needs admin" up front |
| Requester is the only eligible approver | Check at send time and name who can; never leave it with nobody |
| Rejected requests go quiet | Reason shown, edit and resend |
| Request no longer needed | Withdraw with reason |
| Same job raised twice | Warn when the ticket or MR list already has an open request for it |

## 5. Where it is stuck and who to contact

Every spend shows **Waiting on · Next step · Since · WhatsApp button**. The task list has a "Waiting on" column and a "Waiting on me" filter. The ticket has a short "How does this work?" with the current step highlighted.

| Stuck because | Who moves it | Reminder (suggested) |
|---|---|---|
| Approval not given | Manager or admin | 1 day, then admin at 2 |
| Vendor not in list | Office admin, manager, admin | 1 day |
| PO not issued | Office admin | 1 day |
| Bill not added | Requester | 3 days after resolve |
| Rejected | Requester | 1 day |
| Bill not approved | Admin | 1 day |
| Petty cash expense not approved | Manager or admin | 1 day |
| Not paid | Accounts | Day after the batch date |

Contacts come from user records by role. A missing phone number shows the name with a link to add it.

## 6. Delivery

1. Add spend on the ticket, material request link, approval with PO choice, no self-approval, "Waiting on" strip, filters, copy link, login return-to-page.
2. Vendor bill and petty cash links, PO path (service report from task completion), payment status back on the task.
3. Staff claims.
4. Reminders and totals by centre and month.

Needs migrations (task–MR link, no-PO closure, bill and petty cash links, staff claims). Try on staging first.

Separate piece of work: making the top bar approvals harder to miss.

## 7. Stage 1 as built

- Spend card on the ticket: `src/components/facility/task-spend-card.tsx`; API `/api/facility/issues/[id]/spend`; rules in `src/lib/task-spend.ts`.
- Approval uses `PATCH /api/procurement/requests/[id]` with `po_required`; self-approval is refused for task spends only.
- Listed in Material Requests with a "From FA-…" tag, in the approval icon, in dashboard pending actions and as an in-app notification.
- Task list: spend chip, "Waiting on", and spend filters. Totals and reminders are stage 4.
- Approved spends are paid through the existing screens. (Stage 2, section 10, now brings payment status back to the ticket.)
- A typed vendor name is not added to the vendor list automatically.
- The daily digest does not list task spends yet.
- Sign-in now returns to the page that was asked for.

Rollback: revert the code; the columns can stay, or drop them with the SQL in the migration header.

## 8. Already paid (past payments)

- `00796_task_spend_paid_earlier.sql`; API `/api/facility/issues/[id]/spend/paid` and `/spend/bill`; UI `task-spend-paid.tsx`.
- A record only: no payment, vendor bill or petty cash entry is created.
- Anyone who can raise on the ticket can enter it. It names the manager or admin who approved verbally (admin above the limit, never the person owed). If they enter it themselves it is confirmed; otherwise they confirm or deny with one click.
- `created_at` and `approved_at` are set to the date paid so budgets count that month; `spend_recorded_at` keeps the entry time.
- Money a staff member paid stays "To be repaid" until accounts or an admin records the repayment.
- It cannot be ordered, edited or approved from Material Requests.

## 9. Open points

- Reminder timings above.
- Whether a bill matching the approved amount still needs the bill approval (recommended: yes, one tap).

## 10. Stage 2 as built (payment status, no-PO bills)

- `00799_vendor_bill_task_spend.sql`: `vendor_bills.task_spend_pr_id`, set only when an approved spend with no PO is billed directly (`/procurement/bills/new?spend=<request id>`, prefilled; admin, manager, office admin).
- A spend's bills are found through its PO, or through that column. The Spend card lists them and says: bill to add (office admin) → bill awaiting approval (admin) → approved, to be paid (accounts) → paid. Rejected or withdrawn bills are ignored.
- A no-PO task spend no longer counts as "approved, not ordered" on the procurement dashboard and no longer shows the order checklist on its material request.
- Not done: petty cash entries are not linked yet (pay from petty cash and quote the request number); the daily digest still omits task spends.

Rollback: revert the code; drop the column with the SQL in the migration header.

## 11. Stage 3 as built (staff claims)

- `00801_task_spend_staff_claim.sql`: `purchase_requests.spend_claim_amount`. A claim reuses the "already paid" payment columns (paid on / mode / reference / by staff / who).
- Who: anyone working on the ticket, on an approved spend with no PO and no vendor bill (**I paid this from my own pocket**). Amount up to the approved amount (above it: ask the approver to approve the extra first), date, mode, optional reference, and a bill or receipt (required; uploaded first).
- Where accounts see it: **Finance → Acc Payables → Staff claims to repay** (admin and accounts), also on the task and in the task list's "To be repaid" filter, plus an in-app notification to accounts. Accounts open the bill, tick that it matches, enter date / mode / reference and **Verify & repay**, or **Send back** with a reason. Nobody repays or returns their own claim.
- The claimant can withdraw a claim until it is repaid, and is notified when it is repaid or sent back. Repayment is recorded here only; it does not move money.
- A claim and a vendor bill cannot both exist for one spend: each refuses once the other is there.
- Not done: reminders for old unrepaid claims and totals by centre and month (stage 4); the top-bar approvals icon does not list claims.

Rollback: revert the code; drop the column with the SQL in the migration header.

## 12. Stage 4 as built (reminders and totals)

- **Totals:** Facility → Task Spend (`/facility/spend`; admin, manager, accounts, office admin). Month picker; by centre: awaiting approval, approved not paid, staff to be repaid, paid, total, count (rejected counted but not summed). A spend counts in the month it was asked for (a past payment in the month paid), the same date the budgets use. API `GET /api/facility/spend/totals?month=YYYY-MM`.
- **Stuck right now:** the same page lists every spend waiting on someone, with days, who it waits on, the next step and who to contact; "overdue" once past its quiet period. It clears itself when the step is done.
- **Reminders:** daily job `/api/cron/task-spend-reminders` (10:45 IST), rules in `src/lib/task-spend-reminders.ts`: approval 1 day (admins at 2), past payment to confirm 1, rejected 1, PO to issue 1, bill to add 3 days after the task is resolved, bill to approve 1, bill to pay 1 after its batch date, staff claim 2. One reminder per stage (a climb to the admins is a new one), in-app + push to staff only, nothing older than 30 days or before the effective date.
- **Ships dark:** `app_settings.task_spend_reminder_mode` is `off` / `dry_run` (default) / `live`; live also needs `task_spend_reminder_effective_from` (an ISO date; nothing earlier is chased). `?dry=1` previews. To switch on: insert both settings rows after reading a dry run.
- No migration. Reminder timings are the suggested ones in section 5; change `STAGE_AFTER_DAYS` to adjust.

Rollback: revert the code (no schema change).

## 13. Petty cash link as built

- `00807_petty_cash_entry_task_spend.sql`: `petty_cash_entries.task_spend_pr_id`, set only when an expense pays an approved task spend with no PO.
- On the task: **Pay from petty cash** (anyone working on it, on an approved no-PO spend) logs the expense in the person's own petty cash book with the bill; the expense is tagged with the spend. Several expenses are allowed but together may not pass the approved amount (the server refuses more, the form says how much is left).
- The expense keeps its **normal petty cash approval** (manager, then Accounts/admin from the second-approval amount). The approver sees "Pays a task spend that was already approved ... fits / exceeds" beside the expense. Petty cash balances and rules are untouched.
- The task shows where it is: petty cash expense awaiting approval (manager, or second approval) → paid from petty cash; a rejected expense shows its reason with a link to fix and resubmit. A resubmit cannot raise the amount past the approval.
- A spend is paid one way only: a vendor bill, a staff claim and a petty cash expense each refuse once another is live (rejected or withdrawn expenses do not count).
- The daily reminder job also nudges the petty cash approver after 1 day.
- Not done: paying more than one way for the same spend (e.g. part bill, part petty cash).

Rollback: revert the code; drop the column with the SQL in the migration header.

## 14. As built: daily digest

The daily digest (`/api/digest`) has a Task Spend block: the stuck spends (capped at 8) and a month
line with asked, paid and each centre. It is left out when both are empty, and left out (the email
still sends) if the data cannot be read. It and Facility → Task Spend share
`loadTaskSpendSummary` (`src/lib/task-spend-summary.ts`); the email markup is in
`src/lib/task-spend-digest.ts`. It does not depend on `task_spend_reminder_mode`.
