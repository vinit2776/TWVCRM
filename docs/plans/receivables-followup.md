# Receivables follow-up: contacts and call log

Status: concept and mock only (29 Dec 2026). Nothing built.
Mock: `mock-receivables-followup.html` (sample data).

## Status

Step 1 (contacts, billing emails, customer panel, ageing grouped by customer) is built on `feat/receivables-contacts`. Step 2 (follow-up email from the customer panel, `POST /api/accounting/receivables/follow-up`) is built on `feat/receivables-followup-email`. It offers templates, recipients, editable text, invoice PDFs, an optional statement of account and a logged send; it does not yet have the call log, the per-invoice button or the draft-from-call-outcome tick box. The call log (`collection_calls`, migration 00842) is built on `feat/receivables-call-log`: Log call and History tabs, follow-up chips, last contact and the longest-uncontacted sort on Ageing, and calls on the lead's Activity tab. It stays hidden until the migration is applied. Raising a query or task from a call, and the Issues tab, are built on `feat/receivables-call-issues` (see "Issues raised from a call"). Holding reminders after a promise is not built. Later steps are not built. The clickable mock is not in the repository.

## Problem

Accounts chase money by phone but the page does not support the call.

- Ageing view shows no contact details at all.
- Detail view has "Email" and "Call" links with the number hidden in a tooltip, and only the lead's primary contact. Finance contacts on `contract_contacts` / `lead_contacts` are not shown.
- There is nowhere to record what the customer said, or when to call again.

## Concept

1. **Contacts next to the money.** Every customer shows who to call (finance contact first), with the full list one click away: lead, lead contacts, contract contacts, VO case client, aggregator, booking guest. Add or correct a number from there; it saves to the contact record, not a copy.
2. **Call log.** One form: spoke to, what happened, notes, which invoices. Outcomes: promised to pay, call back later, no answer, disputes the bill, says already paid, wrong number, other.
3. **One history per customer.** Calls, reminders sent, queries and payment reports in one list.
4. **A call list.** Chips: to call today, promise missed, never called, promised, no phone.

5. **Follow-up email.** A button on the customer and on each invoice, and a tick box on the call form ("Also draft a follow-up email"). The draft is chosen by the call outcome and opens for editing: recipients, CC, subject and message. The invoice list, amounts and pay links are added from the books and cannot be typed over. Nothing goes out until Send is pressed; the send is added to the history.

6. **Full history, including automatic reminders.** Every customer history shows calls, follow-up emails, automatic reminders (date, stage, channel, recipient, delivered / opened / failed), invoices sent, queries and payment reports, with a filter for each kind. A follow-up email is logged by the send itself; nobody logs it by hand.
7. **View the invoice PDF.** From the invoice list, the detail card and each history line, accounts open the invoice on screen without leaving the page, with when it was sent, to whom and whether it was opened.

8. **Last contact on the main screen.** Each row and detail card shows the last attempt by a person (call, including no answer, or follow-up email): how long ago, the date, who and the outcome. The last automatic reminder is shown separately, so it is never mistaken for someone following up. A sort puts the longest-uncontacted first. Arrives with the call log (step 2).

9. **One history, on the customer's Activities tab.** The lead page's Activities tab already lists proforma and GST sends, reminders and payments. Calls, follow-up emails, GST overrides and service problems are added to it, so it stays after invoices are paid and leave this page, with a count of the effort taken. VO case and aggregator customers have no lead; their own pages show the same list.
10. **Action required.** The customer panel carries every action needed during a call, and "needs a GST invoice" and "service problem" are also call outcomes.

Outcomes reuse what exists: a dispute raises a query (`queries`), a service problem opens a task, "already paid" opens Report paid, a wrong number marks the contact.

## Decisions for the owner

| # | Question | Recommendation |
|---|----------|----------------|
| 1 | Side panel (A) or row opening below (B) | A. It works the same from Detail and Ageing, and on a phone. |
| 2 | Ageing grouped by customer instead of by contract / case | Yes. One customer gets one call. |
| 3 | Show deposits, top-ups and unmirrored ad-hoc invoices in Ageing (today they are left out) | Yes, so the call covers everything owed. |
| 4 | A promise holds automatic reminders until the day after the promised date | Yes, ticked by default, logged with who held it. Manual Remind still works. A missed promise restarts reminders. |
| 5 | Who can log calls | Everyone who can open the page: admin, manager, accounts, sales_rep. |
| 6 | Longest promise that may hold reminders | 14 days; later dates are noted but do not hold. |

## Build steps

| Step | Scope | Migration |
|------|-------|-----------|
| 1 | Contacts in Ageing and Detail, group by customer, side panel (read, call, copy, WhatsApp link) | No |
| 2 | Call log, history, call list chips, last call on rows | Yes: `collection_calls` |
| 3 | Editable follow-up email, built on the existing send-preview panel | No new table beyond step 2 (needs its history) |
| 4 | Promise holds reminders, missed-promise flag | Yes: hold date; touches `/api/cron/payment-reminder` (both passes) |

## Data (step 2)

`collection_calls`: exactly one customer key (`lead_id`, `case_id`, `aggregator_id` or `booking_aggregator_id`), `contact_name`, `contact_phone` (as dialled), `outcome`, `notes`, `statement_ids`, `promised_date`, `promised_amount`, `next_call_date`, `created_by`, `created_at`.

- A separate table, not `activities`: that one requires a lead and feeds sales follow-ups.
- RLS on; select for authenticated; writes through an API route with role check, Zod and `logAudit`.
- Entries are not edited or deleted; a correction is a new entry.

## Follow-up email (step 3)

- A manual send, separate from the reminder ladder: it does not move the reminder stage. Whether it should reset the 48-hour gap so the customer does not get both on one day is for the owner (recommended: yes).
- Follows the preview-before-send rule; test only on ZZ-TEST records.
- Templates: payment reminder, confirm promised date, tried calling, after our call, bill under check.

## History and PDF view (what exists already)

- Per-invoice history is already served by `/api/billing-statements/[id]/timeline` (`billing_send_log`, `billing_reminder_sends`, payments, reports). Deposits and other receivables log to `receivable_reminder_sends`. The work is merging these per customer.
- GST invoice PDF: `gst-invoice-pdf` streams the stored file, so it is the file that was uploaded for the customer.
- Proforma PDF: `proforma-pdf` builds it again from current data. If details changed after it was sent, it can differ from the customer's copy.
- Owner decision: keep a copy of each proforma as sent (recommended, applies to sends from then on), or show the rebuilt one labelled "rebuilt from current data".
- Both can go in step 1 (PDF view) and step 2 (merged history). Neither needs a new role: accounts can already open these PDFs.

## Action required

| Need | Flow | State today |
|------|------|-------------|
| Customer needs a GST invoice, not a proforma | Override (reason required), proforma cancelled, goes to Tally Inbox | Exists as "Convert to GST" (admin, manager, accounts, sales_rep); contract rows with a sent proforma only |
| Resend, fresh payment link | Resend dialog | Exists |
| Already paid | Report paid / Record payment (with TDS) | Exists; recording is admin and accounts only |
| Question on the bill | Query on the invoice | Exists |
| Wrong invoice | Cancel request | Exists |
| Service problem | Below | New |
| Part payment, new due date | Not designed | Not checked |

Open: whether VO case, booking and deposit rows also need the GST override.

## GST override guard

Issuing a GST invoice makes the tax payable whether or not the customer pays, so overrides must not pile up on a customer who already owes.

- No earlier dues: the override works as today (reason required).
- Earlier dues: a warning lists them, marks which already have GST invoices, shows the GST on those not yet collected and what this override adds. Accounts must tick that they have seen it. The history records that it was issued despite earlier dues.
- "Earlier dues": the same customer's other overdue invoices that already have GST issued, or are older than this one, across all their contracts.
- Checked on the server too, and applied wherever the override button appears, not only on this page.
- Owner decision: warn only (recommended first), or require admin approval when unpaid GST invoices exist.

## Service problem

Every service problem opens one task, filled in from the call: customer, what was said, invoices, who logged it and when.

| Kind | Task goes to | Due |
|------|--------------|-----|
| Facility, internet / IT | Department in charge, as a reported problem | Usual turnaround time |
| Staff, service, deal terms | Sales account owner | Date set when saving the call |

1. Accounts choose "Service problem": kind, details, invoices (and a due date for Sales tasks).
2. The task is created and the assignee notified.
3. Optional editable email tells the customer it is being looked into.
4. The row shows who has it. Automatic reminders wait up to 7 days; if still open, admin is told.
5. Closing the task notifies accounts and moves the customer to "To call today", with a draft asking for payment. Nothing has to be marked fixed separately.

Build notes:

- Use the existing tasks (`/api/facility/issues`): `reported_problem` for facility / IT, `delegated_task` for Sales.
- Gap: the customer link (`contract_id`) is accepted only on reported problems, needs a live contract at the ticket's centre, and needs `location_id`. Delegated tasks need a change to carry it.
- Customers without a contract (virtual office, aggregator, deposit-only) need another way to be linked.
- Not checked: how the sales account owner is determined.

Built as its own step after the call log (it needs the hold in the reminder job). Owner decisions: the 7-day limit, and whether sales_rep sees billing follow-up on the Activities tab (today billing messages there are admin, manager and accounts only).

## Issues shown in the contact panel

Every issue the customer has reported is listed on the Issues tab of their panel, open ones first, with a count on the tab and a warning on the Log call tab, whatever the source: payment calls (service problem or bill dispute), tickets raised by staff or from feedback, and queries on invoices. Each shows what it is, where it came from, the date, who has it and whether it is open. The row on the main screen shows the open count, and there is an "Open issues" filter.

- Accounts see this before they call.
- Only issues raised on a payment call hold reminders.
- Sources to join: facility tickets linked to the customer's contract, queries on their invoices. Not checked: whether feedback-form entries can be tied to a customer. Tickets raised without a customer link cannot be shown.

## Contact panel layout

- Fixed header: customer, amount, status, the person to call with Call, WhatsApp and Email.
- Five tabs, one thing at a time: Log call (opens first, with a one-line warning when issues are open), Issues, Invoices (with Action required), Contacts, History.
- Phone: the panel is full screen, buttons are at least 40px high, all five tabs fit across the screen, form text is 16px so the screen does not zoom, email and PDF open full screen.

## Spoke to, billing emails and new contacts

- "Spoke to" is a row of names plus "+ Someone else": name (required), number reached, email, role. Saved to contacts unless unticked.
- Billing emails are shown in the panel header and listed first on the Contacts tab, with add and remove. They are pre-selected in the follow-up email. Each change is written to the history.
- Adding a contact or a number is an inline form, no pop-ups.

Build notes:

- Billing emails are `leads.billing_emails`; the resend dialog already offers them with the primary email. Before building, check which other sends and reminders read this list, and that accounts may edit it.
- Editing it changes where future invoices go, so it needs an audit entry.
- VO case and aggregator customers have no billing email list today.

## Assigning issues

- When logging a service problem, "Assign to" defaults to the department in charge or the sales account owner; any user can be chosen instead.
- Any open issue can be handed to another user later, with a note on what was agreed. The new owner is notified and the change is written to the history.
- Tasks already take a chosen assignee. Queries can be addressed to named users. Ticket-type issues and queries use their own assignment underneath.
- Owner decision: who may reassign (recommended: accounts, manager, admin and the current owner).

## Issues raised from a call (built, 30 Dec 2026)

Migration 00844 adds `collection_calls.issue_id` and `query_ids`. Until it is applied the panel behaves as before.

- **Disputes the bill:** one query per ticked invoice, marked action needed, to the sales owner (`leads.assigned_to`) and accounts users.
- **Service problem:** one task. Facility and IT kinds are reported problems routed to the department in charge, with the sales owner added. "Staff, service or deal terms" is a task for the sales owner with a due date; with no owner, accounts pick a person.
- Both are ticked by default and need notes. If raising fails, the call is kept and the user is told.
- Customers with no contract: accounts pick the centre; the call row links the task to the customer.
- **Issues tab:** tasks under the customer's contracts or raised from their calls, and queries on any of their invoices, paid ones included.

Not built: holding reminders while an issue is open, the open count and filter on the main screen, reassigning from the panel, telling accounts when a task closes, and the customer email.

## Attachments

What happens today (read from the code):

- Automatic reminders attach the invoice PDF being chased: the stored GST invoice if one was issued, otherwise the proforma rebuilt from stored data. A combined reminder attaches at most 5. If a PDF cannot be fetched, the email still goes without it.
- Proforma and GST invoice sends attach that invoice.
- No email attaches the statement of account; it is download only (lead, VO case, aggregator, booking aggregator).

Follow-up email:

- Each listed invoice's PDF is ticked by default, with View; any can be unticked.
- Statement of account is an optional tick with a financial year, also with View, and "Email it" on the Invoices tab.
- The history records what was attached.
- Not offered where no statement exists (walk-in booking guests). Check total attachment size before sending.
- Owner decision: whether automatic reminders should also attach the statement, for example from the second overdue stage. Recommended: not at first.

## Not in scope

Call recording, dialler integration, auto-logging calls, WhatsApp message sync.

## Not yet checked

How many open receivables have a usable phone number. Worth a read-only count before step 1.
