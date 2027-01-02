# Plan: Sales leads by day (admin dashboard)

Status: built (2 Jan 2027).

## Decisions
- No email. A panel on the admin dashboard, viewed day by day (owner, 2 Jan 2027).
- Every lead that came in is in exactly one of: acted upon, not acted upon, junk/spam.

## Buckets (checked in this order)
1. Junk / spam: `leads.status = 'junk'` (with `junk_reason`), or enquiry `resolution_outcome = 'spam'`.
2. Acted upon: a person logged a call, note, email, meeting or tour after it came in, or an
   `enquiry_updates` row exists. "No answer" and "not interested" count as acted.
   Not counted: message delivery logs, "Claimed", "Reassigned", "Follow-up closed", room booking entries
   and booking-desk messages. A proposal made for the lead or a room booking also counts (owner, 2 Jan 2027).
3. Not acted upon: everything else. Stays in the "still waiting" list until acted on.

## What counts as a lead that came in
- A lead created that day, plus an enquiry that day from an existing lead (labelled "repeat").
  One row per person per day.
- Day: midnight to midnight IST.
- Buckets show the position now, so a past day can change when a lead is acted on or junked later.

## Also on the panel
Calls, leads worked, follow-ups set, due follow-ups done, tours, proposals for the chosen day,
per sales person. Follow-up "done" is shown as of now.

## Limits
- Meta leads are typed or imported by hand: one not yet entered cannot be shown. Response time is left out.
- Junk reason is "Other" or blank on the leads of the last 30 days, so the reason says little.
- Most leads carry no location (188 of 239 in 30 days), so the panel always shows all locations.

## Where it lives
- Rules: `src/lib/sales-day.ts` (tests in `src/lib/__tests__/sales-day.test.ts`).
- `GET /api/dashboard/sales-day?date=yyyy-MM-dd`, admin only.
- Widget `sales_day`, first on the admin dashboard.
- Marking a lead junk now asks why (`junk_reason`), on the lead list, lead page and tour screens.
No new tables, no cron, no email.
