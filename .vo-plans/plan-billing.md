# VO build plan: billing profile, per-case invoicing, attachments, terms, lump-sum payments

Planned against `origin/main` 7877586f. Nothing was run, built, or written to any database. Reminders, statements and list screens are excluded.

## 0. Findings that change the plan

Verified in code:

1. **The monthly postpaid cron is still scheduled.** `vercel.json:110` runs `/api/cron/aggregator-invoicing` on the 1st. `src/lib/aggregator-invoicing.ts` bills `cases.rate` (the whole term fee) as a monthly amount for `active, renewal_due, invoiced, executed` cases, and emails proformas for `proforma_first` aggregators. PR #997, which unschedules it, is still open. Next run: 1 Jan 2027. Not checked: what the 1 Nov and 1 Dec runs actually created.
2. **A Razorpay payment on a case invoice does not advance the case.** The `billing_statement` branch of `src/app/api/payments/webhook/route.ts` (about lines 376-520) sets `payment_status` itself and never calls `finalizeBillingPayment` or `advanceCaseStage`. Only `billing-payment-settlement.ts` advances to `paid`. This breaks "payment is automatic for Razorpay".
3. **A link payment on an already-paid statement is not recorded** (the branch is guarded by `payment_status !== "paid"`). This matters once a lump sum can settle an invoice whose link is still live.
4. **One `vo_case` invoice per case is only a read-then-insert check** (`case-invoicing.ts:203`). No unique index found.
5. `mergeSupportingDocuments` skips a bad file silently and runs only for `statement_type === "reimbursement"` (4 call sites: `send-proforma.ts` x2, `proforma-pdf.ts`, `upload-gst-invoice`, plus `generate-gst-invoice`).
6. `reimbursement_supporting_documents` (00408) lets any signed-in user insert, update and delete.
7. Due dates are hard-coded: proforma = send + 7 days (`send-proforma.ts`), GST upload = today (`upload-gst-invoice` about line 728).
8. `tenure_months` is `INTEGER DEFAULT 12`; `computeCaseInvoice` also falls back to 12. JS `setMonth` (`calculateEndDate`) overflows month ends while the SQL backfill (00525) clamps.
9. Case invoice text never carries the case number on the line item; emails and PDF label it "Proposal Ref" / "Contract".
10. Only `record_billing_payment_guarded` (00603, locked down in 00645) records money safely, one statement at a time.

Assumptions (not verified): `tally_handoff_v2_enabled` is on in production; no duplicate live `vo_case` rows exist; `payment-reminder.hasReachedCustomer` is the right definition of "sent".

## Migrations

Main ends at 00760. Numbers below are 00761-00765 as placeholders. Other planners and open VO branches (00677-00692) also claim numbers, so renumber at merge. Migrations are applied by hand after deploy: new code must tolerate missing table/column (42P01, 42703, PGRST205, PGRST204) and be tried pre-migration on a preview. Every new table: RLS on, SELECT for authenticated, writes via service role only.

## Slices (in order)

Size target is 400 diff lines or fewer. Every slice touching billing/PDF/billing-statement routes needs the CLAUDE.md PDF smoke test (Qty x Rate = Amount).

### B0. Stop the monthly cron (urgent, needs owner yes)
- Rebase #997: `vercel.json`, header comment in the cron route; also drop the entry in `src/app/api/health/route.ts:67` so health does not flag it.
- Manual "Generate Invoice" on the aggregator Billing tab stays until B6.
- Migration: none. Rollback: revert. Depends: none.
- Risk: if the owner keeps the combined run, this leaves postpaid unbilled until B6.
- Tests: `vercel.json` parses; health route has no missing-ping entry.
- Separately, owner/accounts should review `aggregator_invoices` already created by the cron.

### B1. Razorpay settlement advances VO cases (bug fix)
- `api/payments/webhook/route.ts`: statement branch calls `finalizeBillingPayment` (keep the renewal and pro-rata handling, and avoid running VO renewal completion twice, since `finalizeBillingPayment` also does it). Keep the legacy v1 behaviour unchanged; do not extend `tally/enqueue`.
- Depends: none. Coordinate with open payment-idempotency work (#765).
- Risk: touches every statement payment. Keep the diff to the VO path if the full swap is not clean.
- Tests: webhook paid on `vo_case` gives case `paid`; contract statement unchanged; `vo_renewal` completes exactly once; redelivery adds no row.

### B2. Terms with days
- New `src/lib/vo-term.ts` (pure): `VO_TERMS` (11m, 11m29d, 22, 24, 33, 36, other), `termEndDate(start, months, days)` using clamped UTC month maths then days then minus 1, `termLabel()`.
- Migration 00761: `cases.tenure_extra_days SMALLINT NOT NULL DEFAULT 0 CHECK (0..30)`. Rollback: drop column.
- `case-workflow.ts` (`calculateEndDate`, `caseEndDate`, `intakeEndDate`), `validations.ts`, `case-form.tsx` (term select), `api/cases/route.ts`, `api/cases/[id]/route.ts` (recompute when extra days change), `[id]/status` (`renewal_due_at` from end date), `case-invoicing.ts` (use helper, remove fallback to 12, refuse if no term), `send-proforma.ts` period label.
- No fee multiplication anywhere: `subtotal = cases.rate`.
- Depends: rebase on #1380.
- Impacts to hand over: agreement/leave-license variables and generators (`tenureMonths || 12` in `leave-license`, `agreement`, `start-renewal`), `vo-renewal-offer/completion/successor` (successor must copy extra days; pro-rata by months ignores days), `case-expiry` comment, case page "Term (months)".
- Rule needed: with months-then-days, 11m29d starting 1 Mar 2026 ends 1 Mar 2027, longer than 12 months (short February). See question Q1. Do not ship the select's 11m29d option until answered.
- Tests: 1 Jan 2027 11m29d gives 29 Dec 2027; 11m gives 30 Nov; 24 and 36 months; starts on 29, 30, 31; 1 Mar cases per owner answer; existing 0-extra-days cases unchanged except month-end clamping (list any that would move; existing stored end dates are not rewritten).

### B3. Billing profile: schema and resolver
- Migration 00762:
  - `aggregator_billing_profiles`(id, aggregator_id, version, pricing_mode `fixed|variable|ratio`, bill_to `aggregator|client|per_case`, payment_timing `prepaid|postpaid`, invoice_type `proforma_first|gst_direct`, payment_due_days, invoice_email, effective_from, reason, created_by, created_at). All choices NOT NULL with no default. Versions are insert-only. Unique (aggregator_id, version).
  - `aggregator_billing_profile_lines`(profile_id, purpose, location_id NULL = any, term_months, term_extra_days, fee, keep_percentage). CHECKs per mode; unique over (profile, purpose, location, term) with NULLS NOT DISTINCT.
  - `cases`: `billing_profile_id`, `payment_timing`, `customer_price` (ratio), `price_basis jsonb` snapshot. Aggregator cases also get `billing_mode` and `bill_to` stamped.
  - Rollback: drop the two tables and four columns.
- `src/lib/vo-billing-profile.ts` (pure): `activeProfile(profiles, date)`; `priceCase()` (fixed: exact location then Any, by term; ratio: purpose x location, aggregator-billed = price x keep%, client-billed = price; variable: typed); `resolveCaseBilling(case, aggregator)` returning {timing, invoiceType, billTo}, case snapshot first, then legacy `aggregators.billing_method/billing_mode` and `cases.billing_mode`.
- Not built: aggregator share/owed view; invoice day (postpaid is invoiced immediately); minimum price approval and warn/block credit limit (v4 mock only, Q8). Credit limit stays on `aggregators.credit_limit`.
- Depends: B2.
- Tests: line matching order; no line is an error; ratio maths and rounding; fixed line is never multiplied by term; version by date; legacy fallback for a case with no snapshot; per_case with no choice is unresolved.

### B4. Billing profile: API and tab
- `api/aggregators/[id]/billing-profile/route.ts` (GET history, POST new version, Zod, `logAudit`; roles admin/manager unless owner says otherwise), `components/aggregators/billing-profile-tab.tsx`, `aggregators/[id]/page.tsx` (replaces Rate Cards tab; old rows shown read-only while no profile exists).
- Nothing preselected; reason and effective date required; saved profile never edited in place.
- Aggregator form: hide billing method/type once a profile exists.
- Split UI lines editor into its own PR if over budget.
- Depends: B3. The per-aggregator billing view (other planner) reads the profile through the same GET.
- Tests: API rejects missing choice, duplicate line, ratio outside 1-99; non-permitted role 403.

### B5. Apply the profile to cases and all readers
- `api/cases/route.ts` (server computes price, stamps snapshot; ignores client-sent fee for fixed; keeps rate-card lookup only for aggregators with no profile), `case-form.tsx` (fee preview, customer price for ratio, bill-to when per_case, no preselection), `api/email/inbound/route.ts` (apply profile; if unresolved leave fee empty).
- Replace direct reads of aggregator method/mode with `resolveCaseBilling`: `case-invoicing.ts`, `api/cases/[id]/invoice/route.ts`, `vo-execution-gate.ts`, `case-status-events.ts`, `case-activation.ts` (from #1381), `case-billing-tab.tsx` (remove per-case mode toggle for snapshotted cases once invoiced).
- Existing cases are not backfilled. Editing purpose, location or term before invoicing re-prices from the case's own profile version; after invoicing it is locked.
- Depends: B3, B4, #1380, #1381. Conflicts with #1230 and #1261 in the gate.
- Likely two PRs: B5a creation/pricing, B5b readers.
- Tests: profile change does not alter existing cases; postpaid snapshot is exempt from the payment gate even if aggregator column says prepaid, and the reverse; `cases/route` with no matching line returns 400.

### B6. One invoice per case, including postpaid
- Migration 00763: partial unique index on `billing_statements(case_id) WHERE statement_type='vo_case' AND voided_at IS NULL`. Pre-check query for duplicates first. Rollback: drop index.
- `api/cases/[id]/invoice/route.ts`: remove the postpaid refusal; `case-invoicing.ts`: set due date from profile days, map 23505 to 409.
- Double-billing guard: refuse if the case is on a non-voided `vo_aggregator_consolidated` statement (`billing_statement_cases`) or a non-cancelled `aggregator_invoices.items`; and `aggregator-invoicing.ts` excludes cases with a live `vo_case` statement.
- Due date: `send-proforma.ts` and `upload-gst-invoice`/`inbox-send` use profile `payment_due_days` for `vo_case`; fallback is today's behaviour.
- Postpaid shows in receivables: `api/accounting/receivables` already includes case-owned finalized/exported rows (verified select); confirm an unsent GST Direct request is not shown as overdue (it has no due date and status `finalized`).
- Trigger: button only in this slice. If the owner wants automatic (Q3), add one call at the agreed event in a follow-up.
- Roles unchanged (accounts cannot generate today) until Q5.
- Depends: B0, B5.
- Tests: postpaid case gets exactly one statement for the full term fee; concurrent double POST gives one row; consolidated-billed case refused; void then regenerate works; execution gate still exempts postpaid; due date follows profile.

### B7. Case reference and one recipient rule on generate/send
- New `src/lib/vo-bill-recipient.ts` replacing the four copies of `leadFromVoSource` (`send-proforma`, `proforma-pdf`, `upload-gst-invoice`, `inbox-send`); honours profile `invoice_email`.
- `case-invoicing.ts`: line description "<case number> - Virtual Office License Fee - <client> - <term>". Also consolidated items already carry it.
- PDF and email say "Case", not "Contract"/"Proposal Ref" (`gst-invoice-generator.ts` ref label, `gst-invoice-email.ts`, proforma email, Razorpay description).
- GST Direct: Tally makes the PDF, so the CRM cannot write its lines. Show the case number to copy on the Tally Inbox row (`tally-inbox-upload-form.tsx`) and warn (acknowledge, not block) when the uploaded PDF text lacks it. Flow stays: request, then accounts "Upload and send".
- `invoice-reason`/intimation mails already identify cases; no change.
- For other planners: reminders and statements must use the same helper and case number.
- Depends: B6. Tests: recipient matrix (aggregator/client/override/no email); description contains case number once; contract invoices byte-for-byte unchanged in label logic.

### B8. Reference documents: storage and attach
- Migration 00764: on `reimbursement_supporting_documents` add `case_id` (nullable), make `billing_statement_id` nullable, CHECK one of the two, add `sort_order`, `file_size`; drop the authenticated insert/update/delete policies (only service-role writes found; re-grep before applying). Rollback: restore policies, delete rows with null statement, restore NOT NULL, drop columns. Name stays to avoid a rename.
- `api/cases/[id]/invoice/references/route.ts` (list, add, remove), upload by signed URL (pattern from #1378, avoids 413), `components/cases/invoice-reference-docs.tsx`.
- Limits (assumption): PDF/image only, 10 files, 10 MB total. Server validates that each PDF opens and is not encrypted at attach time.
- On generate, pending case rows are linked to the new statement. After send they are read-only; changing them means sending again. On void they are copied back as pending.
- Depends: B6. Roles = invoice roles; accounts can also add on the Tally Inbox row.
- Tests: bad mime, oversize, corrupt PDF rejected; remove after send refused; reimbursement flow unchanged.

### B9. Merge references into the invoice PDF
- Shared `shouldMergeDocs(statementType)` = reimbursement, vo_case; use at the five call sites; `mergeSupportingDocuments(..., { strict: true })` for VO so a failed file blocks the send with its name (reimbursement stays fail-soft). Move the helper to a neutral filename only if cheap.
- GST upload: merge after validation, signature stamp and before storage (current order already does this for reimbursement); replace upload starts from the new file, so no double append.
- Proforma-paid then GST upload also gets the references.
- Tally Inbox shows count and viewer for `vo_case` (`api/accounting/inbox`, upload form).
- Depends: B8.
- Tests: page count = invoice + refs on PI preview, sent PI, GST upload, resend, replace; strict failure sends nothing and leaves `proforma_sent_at` null; PDF smoke test.

### B10. Lump-sum receipt: allocation and database
- `src/lib/vo-receipt-allocation.ts` (pure, paise integers): open sent invoices oldest by due date (tie: number); cash = min(remaining, balance - TDS); validate: cash+TDS <= balance, TDS needs cash on that invoice, sum of cash = amount received. Balances from `settlement.ts` only.
- `billedParty(statement)` in B7's helper: aggregator id when billed to aggregator; otherwise that case (Q9 for direct customers with several cases). Share with the reminder/statement planner.
- Migration 00765: `billing_receipts`(id, aggregator_id or case_id, amount, payment_date, payment_mode, reference, proof_path, notes, recorded_by, idempotency_key UNIQUE, created_at); `billing_payments.receipt_id`; RPC `record_billing_receipt_atomic(receipt, allocations)` that locks statements FOR UPDATE in id order, rechecks balance (1 rupee tolerance, as 00603), party, not voided/written off/draft, all or nothing, returns existing receipt on repeated key. `REVOKE ... FROM PUBLIC, anon, authenticated; GRANT service_role`. Rollback: drop function, column, table (payments rows remain valid).
- Overpayment is refused (current behaviour). The table allows an advance later without reshaping.
- Depends: none technically (can start after B1).
- Tests: oldest first with ties; partial last invoice; TDS closing an invoice; paise totals vs whole-rupee settlement; manual override; each refusal; RPC concurrency and retry on staging.

### B11. Lump-sum receipt: API and panel
- `api/billing-receipts/route.ts` (GET open invoices for party, POST; `canRecordPayments`; Zod; no future date; block `deposit_adjustment`), then per affected statement `finalizeBillingPayment` and `closeReportForRecordedPayment`, `logAudit`. No Tally bridge enqueue.
- `components/billing/party-receipt-panel.tsx` ("Reset to oldest first", per-invoice TDS and section). The aggregator view planner mounts it; mount temporarily on the aggregator Billing tab if that view is later.
- Razorpay links: cancel the link of a statement settled by receipt; for part-paid ones reissue for the balance (`reissue-payment-link` logic) or cancel. Webhook: log and alert, not silently drop, money on a paid statement.
- Tally Inbox: show the shared reference and "part of receipt of Rs X" so accounts books one bank receipt. One intimation per statement will be sent (consider batching later).
- Existing single-invoice payment route and `billing_payments` history stay as is.
- Depends: B1, B10.
- Tests: three invoices one receipt; prepaid case advances to `paid`; sales role 403; double submit records once; downstream failure on one statement does not lose the receipt.

## Dependency order
B0, B1 (independent, first). B2, B3, B4, B5, B6, B7, B8, B9. B10, B11 after B1 (B11 needs B7's `billedParty`).

## Open questions: impacts
- **Renewal price** (list price vs fee +5%): `vo-renewal-offer`, `vo-renewal-completion`, `vo-renewal-successor` (must carry profile id, customer price, extra days, or re-resolve the current profile). No slice here changes renewal pricing.
- **Postpaid automatic vs button**: B6 ships the button; automatic needs a chosen trigger event, failure retry, and a rule for GST Direct requests.
- **Overpayment/advance**: B10/B11 refuse it. Advance needs unapplied balance, application to later invoices, statement lines, Razorpay overpayment handling, GST on advances (accounts to confirm).
- **Retire combined run**: B0 and B6 guards. Retiring also removes the manual generate on the aggregator Billing tab, `aggregator_invoices` routes and reconciliation; old consolidated statements stay payable and are included in B11.
- **Accounts generating case invoices**: `ALLOWED_ROLES` in two invoice routes and B8.
- **Coordinator beyond compliance**: B8 and invoice routes exclude coordinator until decided.
- **Notify channel / admin stamp backup**: no impact on these slices.

## Open PRs to resolve
Close or supersede: #1233, #1281 (annual rate, multiplies fee), #1231 (once-per-term consolidated billing), #1222, #1225 rate-card parts, #1234. Dependents #1226, #1227 and the integration branch need re-basing off those; #1221 (direct rate card) needs a term-based review. #1230/#1261/#1267 touch the execution gate. #997 becomes B0. #1296 touches batch dispatch; not VO.

## New owner questions
- Q1. 11m29d from late February/early March: cap so the term stays under 12 months? Suggested: end = earlier of months-then-days and (start + 12 months - 2 days).
- Q2. Merge B0 now (stops 1 Jan run)? Who checks what earlier cron runs billed?
- Q3. Postpaid invoice: automatic or button; if automatic, on which event?
- Q4. Payment due days per profile (mock 7 / 15)? Value for direct customers? GST Direct is "due today" now.
- Q5. May accounts generate case invoices?
- Q6. GST Direct: is a case-number warning at upload enough?
- Q7. Reference documents for direct customers too? The current mock hides them for direct.
- Q8. Keep minimum price approval and credit-limit block from the older profile mock?
- Q9. Can one direct customer pay one lump sum across several cases, and what identifies them (GSTIN, email)?
- Q10. Must postpaid cases already billed by the combined run ever get a per-case invoice? B6 refuses.
- Q11. Should the term be unselected by default on the case form (today 12)?

## Staging test script
Staging only; Razorpay test mode; test aggregators with team-owned email addresses. Apply migrations via the staging link and wait 5 minutes if a settings flag changes. Check each migration's slice once before applying it (pages must not 500).
1. B0: confirm Vercel cron list no longer shows aggregator invoicing after production merge.
2. Create "Test Fixed" aggregator: profile fixed, bill aggregator, prepaid, Proforma First, due 7; lines for 11m29d (any location) and 24m (one location).
3. Create "Test Ratio": ratio 70, postpaid, GST Direct, due 15.
4. New case under Fixed, 11m29d from 1 Jan 2027: fee auto-filled, end 29 Dec 2027. 24m case: fee equals the line, not doubled. Missing line: creation refused.
5. Edit the profile (new version): old cases unchanged.
6. Attach a 2-page PDF and one photo, generate and send PI. Open PDF: Qty 1 x Rate = Amount, case number on the line, 3 extra pages, due +7. Remove-attachment is blocked.
7. Pay by Razorpay test link: case moves to Paid unaided.
8. Ratio case: customer price 10,000, invoice 7,000 + GST. Request GST invoice while unpaid and postpaid; as accounts upload a PDF without the case number (warning), then send. Receivables shows it due +15; agreement not payment-blocked. Second generate refused.
9. Four open invoices for one aggregator: enter a lump sum, check oldest-first, change a split, add TDS on one; save. Check statuses, history, case stages, Tally Inbox note. Try overpay, TDS without cash, double click.
10. Part-paid invoice: old link no longer takes the full amount.
11. Void an unpaid case invoice and regenerate: references return, one live row.
12. Regression: one reimbursement invoice with receipt, one contract proforma, one single-invoice payment with TDS.
