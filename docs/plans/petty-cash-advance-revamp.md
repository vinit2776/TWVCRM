# Petty cash revamp — "cash given, account for it, cleared"

Status: **plan for review, nothing built** (2026-12-29). Interactive mock: `mock-petty-cash-advance.html`.

Supersedes the request/approve flow in `petty-cash-rework.md` (live since 2026-11-20). The ledger,
attachments and atomic database functions from that work are kept and reused.

## 1. The idea in one line

Accounts holds the cash. Every handover is one numbered **cash slip** against a named person, and it
stays open until every rupee is covered by a bill, a payment proof, a "no bill" note or cash returned.

Two waits are always shown separately, so nobody is chased for bills they have already sent:

- **Waiting on staff** = given − accepted − already sent (includes lines sent back or not yet sent). Only this can be overdue or be reminded.
- **Waiting on Accounts** = sent, not yet checked.

A slip clears when accepted spends plus returned cash equal what was given. **Cash in the box** (notes that can be counted) and the **monthly spending limit** (an allowance) are shown apart and labelled as such.

## 2. Flow

1. **Give** (accounts): person, amount, purpose, method, due date. Within budget: hand over at once.
   Beyond budget: waits for admin, then accounts hands over.
2. **Confirm** (receiver): "I received ₹X". Not blocking; unconfirmed slips are marked.
3. **Account** (receiver): add lines. Each line is *Bill*, *Payment proof only* or *No bill* (reason
   required). "Return unused cash" is also a line. Save as you go; send when ready. Part-settlement allowed.
4. **Check** (accounts): accept or send back line by line, choose the **accounting head** per line.
   Returned cash counts only when accounts confirms receiving it.
5. **Cleared**: automatic when still-to-account reaches zero. Spent more than given: "To repay" until
   accounts pays it.
6. **Post** (accounts): record the Tally voucher number and date against the lines. This is bookkeeping
   and never holds up the person's clearance.

Slip statuses: `Waiting admin` → `Ready to give` → `With person` → `Sent for check` → `Cleared`
(plus `To repay`, `Cancelled`).

## 3. Who sees what

| Role | Screen |
|---|---|
| Accounts | **Cash desk**: cash in box, month budget, who has money and since when; give cash; check; post |
| Anyone who took cash | **My cash**: what I must account for, every slip and line, add bills |
| Admin | **Approvals** (only over-budget issues), budget, everything accounts sees |

Nobody gives cash to themselves, checks their own lines or approves money meant for themselves. An admin may approve an over-limit slip they raised (decided 2026-12-30), and these appear in the top-bar approvals list, which is the one place for all approvals.

## 3a. Cash or transfer

Accounts can give a slip as **cash** or by **UPI / bank transfer**. The slip, lines, checking and due date are the same. What differs:

| | Cash | Transfer |
|---|---|---|
| Comes from | cash box | company bank account (box unchanged) |
| Proof it was given | receiver confirms | transaction reference, required; receiver still asked to confirm |
| Returning unused money | cash to Accounts | cash, or transfer back with its reference |
| Paying back an overspend | cash | cash or transfer |
| Tally voucher | from cash | from bank |

Both count against the monthly spending limit. The CRM records the transfer; it does not send money, and phase 1 stores no bank details.

## 3b. Accounting heads

Accounting happens when Accounts **accepts** a line: they pick its head then. Posting to Tally comes afterwards.

Accounts starts with a preset list and can **add a head at any time**, from the "Accounting heads" screen or from the dropdown while checking. Each head has an optional Tally ledger name. A used head is never deleted: it can be renamed, or hidden from new entries, and past lines keep it. Accounts and Admin can manage heads.

## 3c. When someone spends their own money

A person can end up owed money, never silently "negative". Two cases, both shown as **We owe ₹X**:

1. **Spent more than given**: the slip's accepted lines exceed the amount.
2. **Nothing was given**: they use **Claim what I paid**, which opens a claim with nothing given, then add bills the same way.

Accounts checks the lines, then pays back in cash or by transfer. A pay-back counts against the monthly limit when paid; one that would pass the limit needs admin approval first. A claim is never "overdue". Existing task-spend claims stay as they are in phase 1.

## 4. Budget

- Admin sets a **monthly petty cash budget** (accounts proposes the figure).
- Used = given (cash and transfers) − returned + paid back, this month.
- A slip that would take the month past budget needs admin approval, with the reason shown.
- Also shown: cash physically in the box (opening + top-ups − given + returned − repaid).

## 5. Follow-up

- Accounts list sorted by oldest unaccounted money; overdue in red (default due: 7 days).
- **Remind** button (only when something is waiting on the person): in-app notification plus a ready WhatsApp message; each reminder is logged.
- Daily staff-only reminders (day of due, +3, +7 with admin copied). Ships as `dry_run`.
- Giving new cash to someone with an overdue slip warns, does not block.

## 5a. Spending analytics (Accounts and Admin)

Built from accepted lines only. Filter by period, person and accounting head; click a person or head to drill in.

- Totals: spent, share backed by a bill, amount with no bill, average days to send bills.
- By person: spend, split into bill / payment proof only / no bill, days taken, late slips.
- By accounting head, and month by month. CSV export.

## 6. Proof rules

| Type | Needs | Accounts sees |
|---|---|---|
| Bill | photo/PDF of the bill | thumbnail |
| Payment proof only | UPI/bank screenshot | thumbnail, "no bill" tag |
| No bill | reason (e.g. loading labour) | the reason; flagged above ₹500 |

Attaching both a bill and a payment proof is allowed. A missing file warns and says how to fix it.

Bill photos are shrunk on the phone and again on the server (longest side 1600px, JPEG quality 72), roughly 130 KB for a phone photo. PDFs are kept as uploaded (10 MB cap).

## 7. Other money paths

- **Vendor bill paid in cash** (Acc Payables): comes straight from the cash box, no slip.
- **Task spend paid from petty cash**: the line is tagged to the task; the cap on the approved amount stays.
- **Staff paid from own pocket** (task claims): unchanged in phase 1; a cash repayment draws from the box.
- **People without a CRM login**: accounts gives the slip against name + phone and enters their bills for them.

## 8. What changes from today

| Today | New |
|---|---|
| Each person has a running "book" balance | Each handover is a slip with its own lines |
| Staff raise a request, admin approves, accounts pays | They walk up, accounts gives; admin only beyond budget |
| Manager/admin approve each expense | Accounts checks each line |
| Category only | Accounting head + Tally voucher record |
| Balances can go negative with no explanation | Negative becomes an explicit "To repay" |
| 14-day auto-expiry rejects waiting requests/expenses | Must not apply to slips: money already given never expires |

## 9. Data (outline)

- `petty_cash_advances`: number, person (user or name + phone), amount, purpose, method, reference,
  given by/at, due date, status, admin approval fields, received-confirmed at.
- `petty_cash_entries` + `advance_id`, `proof_type`, `no_bill_reason`, `head_id`, `posted_ref`, `posted_at`.
- `petty_cash_heads` (accounts-managed, with Tally ledger name), `petty_cash_budgets` (month, amount).
- One cash-box book in the existing ledger; attachments table reused.
- All money moves through row-locked database functions, as today.

## 10. Delivery

1. Slips: give, budget + admin approval, My cash, lines with proof types, Cash desk.
2. Check, accounting heads, Tally posting, to-repay.
3. Reminders, spending analytics (section 5a).
4. Cutover: feature switch (off by default), then turn old request/expense screens read-only.

**Cutover of live balances:** a positive book balance becomes a "brought forward" slip; a negative one
becomes "To repay", each confirmed with the person first. Unpaid approved requests are given as slips or
cancelled. Old history stays readable.

## 11. Decisions (Vinit, 2026-12-29)

1. Budget is a **monthly spend limit**.
2. **One cash box, one budget** for the company.
3. **Walk-up only**: accounts creates the slip; no in-app request.
4. Receipt confirmation is **asked, not blocking**.
5. **7 days** to account, changeable per slip.

## 12. Still open

1. ₹500 "no bill" flag amount (assumed).
2. Accounts to fill in Tally ledger names for the preset heads (needed for phase 2; they can add heads themselves).
3. Whether managers see their team's open slips (assumed: no).
