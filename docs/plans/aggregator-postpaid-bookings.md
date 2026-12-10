# Aggregator room bookings, paid later, billed per event

Status: built on `feat/booking-aggregators`, not committed or deployed (10 Dec 2026). Planned against `origin/main` at `ce842270`.

**Apply `supabase/migrations/00815_booking_aggregators.sql` before deploying**: the booking page and Receivables select its new columns.

As built, differing from the plan below:

- The aggregator pays by bank transfer only: no payment link on its proforma.
- Who pays cannot be changed after booking, by anyone: cancel and book again.
- "Cancel after check-in" needed no rule: only confirmed bookings can be cancelled.
- The "not sent" list is on the Booking Aggregators page.

## What was asked

- Conference room bookings made for aggregators are collected after the event.
- One bill per event, sent to the aggregator.
- Each bill refers to the attendee's name and phone number.
- The bill covers the booked amount only. Extended use and extras are collected from the attendee on site and are never shown to the aggregator.
- Checkout is not blocked by an unpaid balance.

## Booking aggregators are not virtual office aggregators

They are different parties (confirmed 10 Dec 2026). Room bookings get their own list, **Booking Aggregators**, under Operations. Nothing in the virtual office Aggregators module is read, reused or changed.

## How it would work

1. **Set up once.** An admin adds the booking aggregator: name, company, billing email, contact mobile, GST number, billing address and state, payment terms (days).
2. **Booking.** Staff choose "Booking aggregator (pay later)" and pick one. Attendee name, phone and the aggregator's booking ID are required.
3. **Check-in.** No payment asked, no manager override.
4. **Checkout.** Check Out opens a popup: the booked amount to bill the aggregator, a "Send the proforma" tick (on by default), and any extras to collect from the attendee now. Checkout is not blocked either way.
5. **Send.** Manual, from that popup. No automatic or scheduled sending. If unticked, the booking shows on the "not sent" list with a Send button.
6. **Follow-up.** It sits in Receivables against the aggregator, and reminders go to the aggregator, never the attendee.
7. **Payment.** Accounts record it from Receivables, as for other booking invoices.

## Two payers on one booking

- **Aggregator:** the booked room amount. Its proforma, reminders, statement of account and tax invoice carry only this.
- **Attendee:** extended time and add-ons. Collected on site, with a separate GST invoice to the attendee. Unpaid extras stay due from the attendee.
- Each payment records who paid. Today every verified booking payment is copied onto the booking's proforma, so an attendee's payment would wrongly reduce the aggregator's balance unless this is built.
- The proforma note "Over usage and additional facilities will be charged as applicable" is dropped for aggregators.

## Receivables, follow-ups and statement of account

Confirmed 10 Dec 2026: the statement of account is always attached to reminders.

- A proforma appears in Receivables once it is sent. Unsent ones are on the managers' "not sent" list.
- Today a booking proforma is chased only on the due date, +3 and +7 days, then stops, with no PDF attached. Aggregator proformas use the full ladder instead: 0, 3, 7, 14, 21, 30 days, then every 3 days until paid. Accounts are copied from 7 days, manager and admin from 14.
- One reminder email per booking aggregator, listing all unpaid proformas, with their PDFs and the statement of account attached.
- The statement of account (by financial year, with attendee and booking ID on each line) can be downloaded or emailed on demand from the aggregator's page. The ledger and PDF code used for customers can be reused.

Contract holders and ordinary walk-ins do not change.

## Preventing mistakes and misuse

This replaces the "Bill to aggregator" tickbox in step 2 above.

**So the wrong one is not picked**

- A third button beside Contract Holder and Walk-in: **Booking aggregator (pay later)**. Stored as a walk-in with `booking_aggregator_id`.
- It picks from active booking aggregators only. No typed names.
- Fields are labelled "Attendee (person coming)".
- A banner reads "Room billed to <aggregator>. Collect only extras from the attendee." The booking list and page carry the same badge.
- Before creating: "₹<amount> will be billed to <aggregator>, not to the attendee."
- Booking as Walk-in with an aggregator's contact number shows a warning.

**So it is not misused**

- Only an admin can add, edit or deactivate a booking aggregator.
- Their booking ID is required and cannot repeat for that aggregator.
- The aggregator is emailed a confirmation when the booking is made, so a booking they did not make shows up the same day.
- A walk-in cannot be changed to an aggregator booking, or back, except by an admin or manager with a reason.
- On these bookings only an admin or manager can lower the price, mark it complimentary, or cancel after check-in.
- Managers see a list of aggregator bookings whose invoice has not been sent.
- Every one of these actions is audit-logged.

## What exists and what changes

| Area | Today | Change |
|---|---|---|
| Booking | Free-text "Aggregator Booking ID" only | New `bookings.booking_aggregator_id` |
| Booking aggregator list | None. The `aggregators` table is virtual office only | New `booking_aggregators` table and admin screen |
| Customer record | A walk-in creates or matches a lead by booker phone | No lead per attendee for aggregator bookings |
| Check-in | Walk-ins must pay, or admin/manager override | Skipped when `booking_aggregator_id` is set |
| Booking invoice (PI) | Refused after checkout; billed to the lead or guest | Allowed after checkout; billed to the aggregator, with attendee name and phone |
| Email and reminders | "Pay at the counter when you arrive"; to lead or guest | Postpaid wording; to the aggregator |
| Payment link | Required to send | Optional, with bank details on the invoice |
| TDS | Refused on a booking invoice | Allowed for aggregator invoices, or they never close |
| Tax invoice (Tally Inbox) | Task created after checkout **and** payment | Buyer must be the aggregator; timing unchanged |

`payment_status` stays `pending`. `posted_to_bill` must not be used: it means "contract monthly invoice" and voids a booking PI.

## Decided

**Proforma first** (10 Dec 2026). The aggregator gets a proforma after each event and the tax invoice after they pay, as bookings work today. When the Tally task is created does not change.

## Assumed unless you say otherwise

- Price is the normal room rate; staff can edit it as they can now.
- Cancelled and no-show bookings are not billed.
- Credit limit is not enforced in the first version.
- Every add-on on an aggregator booking is paid by the attendee, including ones added when booking.
- A lump-sum payment covering several events is recorded invoice by invoice.
- Government ID is not required at booking for aggregator attendees (confirm with the centre team).

## Build order

1. Migration: new `booking_aggregators` table (RLS on; signed-in users read, admins write) and `bookings.booking_aggregator_id` (next free number at build time). Admin screen to manage the list.
2. Booking form and API: pick booking aggregator, require attendee, skip the check-in gate. Server must verify it is active.
3. Checkout popup, split between the two payers, invoice, email, Receivables, clubbed follow-ups, statement of account, TDS.
4. Tally Inbox: one task for the aggregator's share, a separate one for attendee extras.

Steps 2 and 3 should ship together: step 2 alone lets guests in with nothing billing the aggregator.

## Checks before it is done

- Unit tests for the check-in rule, invoice recipient and attendee lines.
- PDF check: quantity × rate = amount; an extra added to the booking does not appear on the aggregator's proforma or statement.
- An attendee's payment does not change the aggregator's balance.
- A booking without an aggregator behaves exactly as before.
- Close-out of a past-dated aggregator booking still produces an invoice.
- Front desk roles can read the booking aggregator list.
- Virtual office screens, cases and invoices are unchanged.
