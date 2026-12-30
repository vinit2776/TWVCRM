# Petty cash box: balance and top-up requests

Status: built (2026-12-30), behind `petty_cash_slips_enabled`.

## Decided

- Only **Accounts** raise a request for more cash.
- Only **Admin** approves it (for now).
- It goes through **Accounts Payable** with the other payments. No separate payment screen.
- Money owed back to staff is also paid from **Accounts Payable**, not the Cash desk. The Cash desk shows that person's balance as **negative** until it is paid.
- The box starts at **₹1,089**. Monthly spend budget is ₹20,000 (already set on production).

## Where it sits

| Who | Where | What |
|---|---|---|
| Accounts | Petty cash → Cash desk, top of the screen | Cash in box, **Request cash**, request status, box history |
| Accounts / Admin | Finance → Acc Payables → Vendor Payments, petty cash panel at the top | **Pay & confirm** an approved top-up |
| Admin | The approvals icon in the top bar (the one place for all approvals) | Approve or reject, with a reason on reject |
| Admin | Petty cash → Cash desk | Same box card and history, no request button |
| Staff | — | Nothing |

## Flow

1. Accounts: **Request cash** — amount and why. Status *Waiting for admin*.
2. Admin: approve → *Approved, in Acc Payables*. Reject (reason) → *Rejected*; Accounts can raise a new one.
3. It appears in Acc Payables. Accounts draw the money, press **Pay & confirm**, enter method and reference (required, proof optional). Status *Paid*. **Only now does the box go up**, by the approved amount.
4. Accounts can cancel a request that is not yet paid.

One open request at a time. This reuses the path petty cash fund requests already take (`petty-cash-requests-panel.tsx`), including its pay dialog.

## Paying staff back

1. Accounts accept the lines (overspend, or a claim for own money). The person shows as a negative balance on the Cash desk.
2. It appears in Acc Payables. Accounts press **Pay & confirm**: cash, UPI or bank transfer (reference required unless cash). Only a cash payment reduces the box.
3. Past the monthly limit, Admin approves it first (unchanged), then it appears in Acc Payables.

This moves the "To pay back" list, built in phase 2, from the Cash desk to Acc Payables.

## Box balance

    1,089 opening
    + top-ups paid from Acc Payables
    + cash returned by staff (once Accounts accept it)
    − cash given on slips
    − cash paid back to staff

UPI and bank transfers never change the box. A top-up does not count against the monthly budget: the budget measures spending, the box counts notes.

## Not to be confused with what exists

"Request Funds" on My Petty Cash Book already goes Admin → Accounts Payable. It tops up **one person's old book**, not the cash box. It should be retired when slips are switched on; the box top-up takes its place in the same panel.

## Data (outline)

- `petty_cash_box_requests`: number, amount, reason, status (waiting / approved / paid / rejected / cancelled), requested, decided and paid by/at, method, reference.
- `petty_cash_box_ledger`: immutable row per movement with running balance, written only by row-locked RPCs.
- A new entry in `waiting-for-me.ts` for the approvals icon.

## Not built

- Vendor bills paid from petty cash still debit the payer's old book, not the box.

## Open

1. A cash count that does not match the box: who records the difference, and does Admin approve it?
2. Cash given on a slip is allowed even if it takes the box below zero (warned on the Cash desk); a cash pay-back is refused.
