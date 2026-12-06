# Plan: VO reminders, statements, invoice views, pending-items next steps

Planned against `twv-crm-main` at `7877586f` (latest migration on disk: 00760). PR #1381 read from `origin/pr1381`.
Nothing was built, run or written to any database.

## 0. Verified in code vs assumed

Verified:
- `cron/payment-reminder` finds the customer only through contract, proposal or proforma. Case-only and aggregator statements are skipped ("no contract, proposal, or invoice"). `POST /api/billing-statements/[id]/send-reminder` fails for them too ("no email or phone").
- Ladder (`src/lib/payment-reminder.ts` `STAGES`): day 0, 3, 7, 14, 21, 30, then every 3 days. Sales/coordinator CC from stage 4, management from stage 3.
- Delivery gate `hasReachedCustomer()` = `proforma_sent_at | emailed_at | tally_delivered_at`. `resend-gst-invoice` re-stamps these, so delivery stamps cannot define "backlog".
- Due date: proforma send sets today+7 (`send-proforma.ts` ~530); GST upload sets today and resets the ladder (`upload-gst-invoice` ~728).
- Ad-hoc PIs raised on a case are already dunned one by one by the cron's second pass (`receivable-fetch.ts`, `invoiceParty`).
- `send-proforma.leadFromVoSource()` and `voBillParty()` use `case.bill_to` only; `renewalRecipients()` also treats postpaid as aggregator-billed (`bill_to` null there). A postpaid case renewal statement would resolve to the client in the first two.
- `statement-of-account-server.ts` is lead-only. `buildLedger()` never reads `payment_status`, so a written-off statement still shows as outstanding (existing lead statement too). `isCustomerFacing()` counts an uploaded but unsent GST invoice.
- `cron/vo-renewal` chases renewal bills itself (mode setting `vo_renewal_cron_mode`, default dry_run).
- `vercel.json` on main still schedules `/api/cron/aggregator-invoicing` (1st of month, 04:00 UTC). It bills `cases.rate` as a monthly amount in one combined invoice. #997 (removes it) is open. Next run: **1 Jan 2027**.
- `credit_limit` exists and is advisory (00383). `notifications` table + `createNotificationsForUsers()` + `sendPushToUsers()` exist.
- Payment recording roles: `admin`, `accounts` (`PAYMENT_RECORDING_ROLES`).
- `isProductionDatabase()` exists (`src/lib/environment.ts`).

Assumed (check before building):
- Preview env has dummy `RESEND_API_KEY`/`SMTP_*`/`MSG91_*` (CLAUDE.md lists this as one-time setup; not confirmed).
- Aggregator reminder goes to `aggregators.primary_email`. Aggregator contacts as extra recipients not checked.
- Combined-reminder rule applies to case and aggregator invoices only; contract reminders stay as they are (due items only).
- Prod counts of unpaid VO statements, and of legacy `aggregator_invoices` rows with no `billing_statement_id` (invisible to the new views), are unknown. Owner or accounts should get both before go-live.
- RLS lets `coordinator` and other viewers read what the activation route reads. If not, the pending view would misreport.

## 1. Dependencies outside this area

- #1380, #1381 merged first.
- #997 (or equivalent) merged **before 1 Jan 2027** and before VO reminders go live. Otherwise a new combined, monthly-rate invoice would be chased automatically.
- Per-case invoicing slice (one invoice per case, postpaid invoiced at once, case reference on lines) for V3 "Awaiting invoice".
- Billing-profile slice: if it records the billed party on each statement, S1 reads that snapshot first.
- Payments slice (lump sum oldest first, TDS) for V3 "Record payment".
- Signing slice (stamp+send and signed-copy states, activation automatic) for P1 steps 6 and 7.

Migrations: take the next free number at merge (00761 on main today). Other VO branches hold 00677-00690 and other planners will also claim numbers; coordinate.

## 2. Reminders

### Design decisions

- **Separate cron** `/api/cron/vo-payment-reminder` (`vercel.json`, `20 4 * * *`). The live contract path is not touched.
- **Billed party key**: `agg:<aggregator_id>` when the aggregator is billed; otherwise `client:<lower email>|<GSTIN or lower company/client name>`; no email: `case:<case_id>`. Never merge two parties on email alone.
- **Eligible rows**: finalized/exported, unpaid or partly paid, not voided, no `cancellation_requested_at`, not on hold (`held_at`), delivered, balance > 0.
- **Email content**: all eligible rows for the party, including not yet due. Trigger: at least one row passes today's stage gate. Tone/CC follow the most overdue row. Never trigger on pre-due rows alone.
- **Party throttle**: at most one email per party per 48h (otherwise an aggregator with many cases gets mail daily).
- **Stamping**: advance `reminder_count`/`last_reminder_sent_at` only on rows due today or earlier. Pre-due rows get a history row but keep their counters.
- **Case reference**: every table row shows case number and customer; legacy consolidated rows list cases from `billing_statement_cases`; the WhatsApp reference parameter includes the case number.
- **Attachments**: statement of account PDF always (if it cannot be built, do not send; report it), plus up to 5 invoice PDFs.
- **Renewal bills** (`vo_renewal`): listed and in the totals, but do not trigger the combined email; `vo-renewal` keeps chasing them (owner question 6).

### Backlog guard (fail closed, three locks)

1. `app_settings.vo_reminders_mode` = `off | dry_run | live`; missing or unknown = off. Pattern: `parseCronMode()`.
2. `app_settings.vo_reminders_go_live_at`. Null = nothing is eligible. A statement with `created_at` before it is **backlog**. `created_at` is used because resends restamp delivery dates.
3. Backlog needs `billing_statements.reminder_enrolled_at`. If a party has **any** un-enrolled backlog row, the **whole party is held** (cron and manual), so no email or attached statement ever carries unapproved backlog and the totals never disagree. Held parties are listed in the digest and preview.

Sign-off: admin only, per party, from the preview screen, listing every invoice and amount, with a required note; audited. No "approve all". Approval sends nothing itself.
First email after sign-off: wording capped at stage 1 ("Gentle reminder"), no management CC, even if 30+ days old; then the normal ladder resumes (owner question 7).
Note: void-and-reissue creates a new row with a new `created_at`, so it counts as new.

### Slices

**S1. Billed party resolver and VO receivable loader** (~300 lines)
- New `src/lib/vo-billed-party.ts` (pure; wraps `renewalRecipients`; covers `vo_case`, `vo_renewal`, legacy `vo_aggregator_consolidated`), `src/lib/vo-receivables-server.ts` (rows + payments + case refs, paged past 1000), tests.
- No migration. Depends: none.
- Risk: `bill_to` changed after invoicing moves an old invoice to another party. Use the profile slice's snapshot when it exists; until then compare with `buyer_gstin` and report mismatches as held.
- Tests: postpaid renewal resolves to aggregator; prepaid bill_to each way; prepaid without bill_to is held; two direct cases same email+GSTIN group; same email different company do not; missing email.
- Do not change `send-proforma`/`voBillParty` here; raise the postpaid renewal mismatch as its own fix.

**S2. Statement of account for a billed party, and download** (~380)
- Edit `statement-of-account.ts`: written-off amount as a credit row (needs `payment_status`, `written_off_amount`, `written_off_at`); optional delivery date `tally_delivered_at`; reference column label configurable.
- Edit `statement-of-account-server.ts`: `loadVoStatementOfAccount(partyKey, fy)`; reference = case number + customer. Filter to delivered rows (or rows with payments) before `buildLedger`.
- New `GET /api/aggregators/[id]/statement-of-account`, `GET /api/cases/[id]/statement-of-account` (resolves that case's party; a direct customer's other cases are included). Reuse `StatementOfAccountButton` (make URL a prop). Audit each download.
- Roles: admin, manager, accounts, sales_rep (as lead statement).
- No migration. Depends: S1.
- Risk: changes the existing lead statement for written-off rows (a correction; say so in the PR, or split into its own `fix/` PR first). Check PDF columns with long case references.
- Tests: written off nets to zero; TDS credit; unsent GST upload excluded; cancelled omitted; opening balance across FY; closing equals sum of party balances. Manual: open the PDF and check totals.

**S3. Combined reminder: decision and email (no sending)** (~380)
- New `src/lib/vo-reminder-plan.ts` (pure: grouping, stage gate reused from `STAGES`/`pickStageIndex`, party throttle, backlog hold, reasons) and `src/lib/vo-reminder-email.ts` (subject, table with Invoice, Case, Customer, Due, Status, Balance, Pay; total and overdue total).
- Depends: S1.
- Tests: pre-due only sends nothing; pre-due listed beside a due one; day 0/3/7/14/21/30 and 3-day repeat; 48h party gap; backlog holds party; null go-live holds all; enrolled backlog capped tone; written off, cancelled, held, unsent excluded; partial + TDS balance; renewal listed but not triggering; HTML escaping of names.

**S4. Send pipeline, safety sink, cron in off mode, seed** (~400)
- Migration `NNNNN_vo_reminder_enrolment.sql`: `billing_statements.reminder_enrolled_at timestamptz`, `reminder_enrolled_by uuid references users(id)`; insert settings `vo_reminders_mode='off'`. Rollback: drop both columns, delete the two settings rows. No new table, so no new RLS.
- New `src/lib/vo-reminder-send.ts` (`ensureStatementLink`, `fetchInvoiceAttachment`, `insertReminderHistory`, stamps), `src/app/api/cron/vo-payment-reminder/route.ts` (CRON_SECRET, `withCronHealth`, `?dry=1`, cap 15 parties, stop starting at 240s), `vercel.json`, `scripts/seed-staging-vo-reminders.mjs`.
- Dry run must not call Razorpay, write rows or send. dry_run mode sends only an internal digest.
- **Non-production sink**: when `!isProductionDatabase()`, replace `to` with env `VO_REMINDER_TEST_SINK`, drop cc and bcc, put intended recipients in the body, skip WhatsApp. No sink set = send nothing, record "blocked on non-production". Add to `.env.example`. A misdetected production sends nothing, which is the safe failure.
- Check mode before selecting new columns, so deploying ahead of the prod migration is harmless (guard 42703 / PGRST204).
- Depends: S2, S3.
- Risks: first send creates Razorpay links for VO statements that lack one (confirm the webhook settles them by `notes.statement_id`; test with test keys only if owner wants); partial-payment link still carries the full amount (existing behaviour); `vercel.json` conflicts with #1224, #1229, #997; overlapping cron and manual send (party throttle only, no lock).
- Tests: off/unknown mode no-op; non-production with and without sink; failed email leaves counters; statement build failure blocks send.

**S5. Manual send, preview and sign-off** (~400; split API/UI if larger)
- `send-reminder/route.ts`: for case/aggregator statements delegate to the party send; same roles; backlog-held returns 409 with reason.
- New `GET /api/vo-reminders/preview` (party list, rows, held reasons, rendered HTML), `POST /api/vo-reminders/send`, `POST /api/vo-reminders/approve-backlog` (admin, Zod, `logAudit`).
- New page `/aggregators/reminders` (preview, "Check what would send today", sign-off dialog). Manual send always confirms: "This sends one email to X covering N invoices, total Y".
- Receivables page and `view-statement-dialog.tsx`: same confirm text for VO rows; History drawer works unchanged.
- `case-activation.ts`: replace `not_covered` and the postpaid "do not cover" note with real states (on hold: unsent / reminders off / backlog awaiting sign-off / scheduled date). Update `case-activation.test.ts`.
- Manual send ignores the day ladder and mode `off` only if the owner agrees; proposed: manual works in any mode in production, never on held backlog.
- Mode and go-live switch: admin control on that page; turning live sets `go_live_at` only if empty.
- Depends: S4, #1381.
- Tests: role matrix; held party 409 for every role until approved; approval audited; manual send then cron next day does not duplicate.

**S6. Fold case ad-hoc PIs into the combined email** (~250)
- Loader includes unpaid case `proforma_invoices` (`followup_enabled`, sent); second pass of old cron skips case-billed PIs only when VO mode is live. Statement of account includes them if not already mirrored as statements (check `adhoc-invoice-mirror.ts` first, to avoid double counting).
- No backlog sign-off for PIs already being chased today; PIs with `followup_enabled=false` stay excluded.
- Depends: S4. Risk: double or zero reminders at the switch. Tests for both modes.

Go-live order (owner): merge dark (off) -> apply prod migration -> dry_run for some days, read digest -> sign off or leave held each backlog party -> live.

## 3. Views

**V1. All VO invoices** (two PRs, ~350 each)
- V1a `GET /api/vo-invoices` (S1 loader; filters: billed party, month, invoice type via `invoice_type`, status unsent/unpaid/partial/overdue/paid/written off/cancelled, search by invoice, case, customer; server paging; totals Billed, Received, TDS, Outstanding excluding cancelled). Pure status derivation + tests.
- V1b page `/aggregators/invoices` (or `/cases/invoices`), tiles, payment history per row (`billing_payments` with TDS, mode, reference, recorder), link to existing statement dialog; sidebar entry under Virtual Offices (conflicts: #1270, #189, #166).
- Cancelled = voided or cancellation completed; shown, not counted. Written off shown, not outstanding.
- Roles: admin, manager, accounts, sales_rep; coordinator/office_admin view is owner question 8. Use admin client after the role check.
- Depends: S1. No migration.
- Tests: each status; TDS settles; written off and voided excluded from outstanding; >1000 rows; floor_manager 403.

**V2. Aggregator billing summary API** (~300)
- `GET /api/aggregators/[id]/billing-summary`: tiles, ageing (not yet due, 1-30, 31-60, over 60, by due date, sent invoices only), outstanding vs `credit_limit` (warn only), invoices, reminder history grouped, hold reason. Pure functions + tests. Depends S1.
- Note: the PDF statement ages from invoice date with other buckets; label both, or ask owner to pick one.

**V3. Aggregator billing view UI** (two PRs, ~400 each)
- V3a: rebuild `aggregator-billing-tab.tsx` into `components/aggregators/billing/`: profile summary (from profile slice; until then existing billing method/mode), tiles, ageing, credit bar, Invoices (reuse V1 table), Statement (on-screen ledger + S2 download), Reminder (S5 preview/send).
- V3b: Record payment (payments slice component) and Awaiting invoice (billable cases with no live invoice via `case_id` or `billing_statement_cases`; select and generate one invoice per case through the invoicing slice; PI numbers by system, GST Direct becomes a request to accounts).
- Do not remove the existing Referrals/consolidated generation until owner answers question 4. No aggregator share view.
- Prefer moving, then changing, the 556-line tab to keep diffs readable.
- Tests: prepaid and postpaid; no profile; over limit; coordinator cannot see money actions but sees who can.

## 4. Pending items: next steps on #1381

Proposed single role table `CASE_STEP_ROLES` in `constants.ts`, used by both UI and the routes:

| Step | Button | Roles |
|---|---|---|
| 1 Documents | Approve documents | admin, manager, sales_rep, office_admin |
| 2 Compliance | Pass checks | above + coordinator |
| 3 Invoice generate + send | PI: Generate and send. GST Direct: Request, then Upload and send | PI/request: admin, manager, sales_rep, office_admin; upload: accounts, admin |
| 4 Payment (not postpaid) | Record payment; Razorpay automatic | accounts, admin |
| 5 Agreement ready | Format and date checks | admin, manager, sales_rep, office_admin, coordinator |
| 6 Stamp + send | Stamp and send | admin only |
| 7 Signed copy | Upload signed copy | admin, manager, sales_rep, office_admin |
| Activation | none | automatic |

Postpaid shows six steps (payment removed, invoice kept; today #1381 hides invoice, delivery and payment for postpaid, so this changes).

**P1. Role table and seven-step model** (~380)
- `case-activation.ts`: merge invoice+delivery into one step; split signature into stamp_send and signed_copy; each step returns `action {key,label,roles}` or automatic; "then X by Y" for waiting steps; GST Direct sub-state. Align `/compliance`, invoice, manual-sign, stamp routes to the constant only where the brief changes access; anything widening access goes in its own reviewed PR.
- Step 6/7 states need the signing slice (stamped-and-sent, customer copy). Until then, do not show them as done from `executed`: on main, stamp-sign-seal marks executed before the customer signs.
- Depends: #1381, #1380; signing and invoicing slices.
- Tests: 7 steps direct/prepaid, 6 postpaid; PI vs GST Direct; renewal term paid; closed case; role table snapshot against each route's allowed list.

**P2. Who must click** (~300)
- `case-pending-items.tsx`: role from `/api/me`; own steps get a button, others get "<roles> must click <label>"; headline "Your turn" / "Waiting on others"; collapsible role table. Names of people come from the API (active users of the primary role).
- Check every role that can open a case, including coordinator, accounts, floor_manager.
- Depends: P1.

**P3. Notify** (~250)
- `POST /api/cases/[id]/notify {step}`: server re-derives the pending step and recipients (client sends no user ids or text); in-app notification + push, deep link to the tab; once per case+step per 4 hours, read back from `notifications` (`type = case_step_notify:<step>`) to show "notified". `logAudit`. No customer data beyond case number in push text.
- Proposed recipients: all active users of the step's primary role, falling back to admin. Channel is open (question 9). No migration.
- Tests: step not pending 409; unauthenticated 401; throttle; nobody in role falls back; admin-only stamp notifies admins.
- Push is best effort; the in-app row is the record.

## 5. Testing reminders on staging without reaching real people

Layers: staging data uses `@example.com` and 90000 numbers; Razorpay is off on staging (`seed-staging.mjs` sets it); crons do not run on previews; S4 sink; Preview mail keys dummy (confirm).

Preview (banner visible): everything except delivery is checked through the UI: preview page renders the exact email, download the statement, backlog hold, sign-off. "Send" without a sink reports blocked.

Real delivery, only if needed: local dev pointed at staging with a local mail catcher (e.g. Mailpit, if the owner installs it): `SMTP_HOST=localhost`, `SMTP_PORT=1025`, dummy `SMTP_USER/PASS`, `RESEND_API_KEY` and `MSG91_*` unset, `VO_REMINDER_TEST_SINK=sink@example.com`. Check `.env.local` first; never run with production or real mail credentials.

Never curl a send route on a shared or production environment. Cron behaviour is exercised from the preview page's "Check what would send today"; `?dry=1` on a local server only.

### Seed (`seed-staging-vo-reminders.mjs`, with `--clear`, refuses production ref)
Aggregator A (postpaid, credit limit): invoices due in +5d, 0d, -3d, -35d; one partly paid with TDS; one written off; one voided; one unsent; one cancellation requested. Aggregator B: one old backlog invoice. One direct customer with two cases. One prepaid bill_to=client. One renewal bill. Go-live date between old and new rows.

### Staging script
1. Apply migration to staging; open preview; confirm STAGING banner.
2. Mode off: preview page shows nothing will send.
3. Set dry run / go-live: A lists due and not-yet-due rows, correct total; excluded rows absent with reasons; B held as backlog; direct customer is one party.
4. Download A's statement: closing equals preview total; written off nets out; open the PDF, check each case reference.
5. Send for B: refused. Sign off as admin with note; audit entry present; preview shows capped tone.
6. Non-admin: no sign-off button.
7. (Local + catcher) send A: one message to the sink only, no cc/bcc, statement + invoices attached; history on each invoice; pre-due counters unchanged; second send within 48h not offered by the daily check.
8. All VO invoices: each filter and total; payment history shows TDS.
9. Aggregator view: tiles, ageing and credit bar match step 8.
10. Pending view: view one direct, one prepaid, one postpaid case as admin, office admin, coordinator, accounts, floor manager; Notify, then log in as recipient and open the notification.
11. `--clear`.
Every UI PR also needs `npm run build`/CI and the live production check after merge; production verification of reminders is dry run only until the owner flips it.

## 6. Open questions: impact

| Question | Impact here |
|---|---|
| Overpayment (advance?) | Statement needs a credit/advance row and negative balance; reminder total net of advance; V3b leftover handling; V1/V2 tiles. Build none of it until decided |
| Renewal price | No change to reminders; amounts come from statements |
| Postpaid invoice automatic vs button | V3b "Awaiting invoice" button, P1 step 3 automatic or clickable |
| Retire combined monthly run | Urgent (1 Jan). Legacy consolidated rows still need display, statement and reminder support |
| May accounts generate case invoices | Role table step 3, V3b |
| Coordinator beyond compliance | Brief gives stamp format/date checks; statement download, VO invoices, send reminder depend on answer |
| Notify channel | P3; email or WhatsApp would add templates and DLT approval |
| Backup for admin stamping | Role table step 6, P3 fallback |

## 7. Questions for the owner

1. Backlog: sign-off per billed party, whole party held until signed. OK?
2. Merge #997 before 1 Jan 2027?
3. Combined "include not yet due" email: VO only, or contracts too?
4. Keep or remove the combined monthly generation on the aggregator tab?
5. Aggregator reminder recipients: primary email only, or billing contacts too? WhatsApp to aggregators?
6. Should the combined ladder replace the renewal job's chasing of renewal bills?
7. First email on signed-off backlog: gentle wording, no management copy?
8. Who may see all VO invoices and download statements (coordinator, office admin)?
9. Notify: in-app + push, to everyone in the role?
10. May manual send be used while automatic VO reminders are off?
