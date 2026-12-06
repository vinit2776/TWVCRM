# VO build plan: agreement and signing

Read on origin/main 7877586f (/Users/vinitchordia/Projects/twv-crm-main). Planning only; nothing built, run or queried.

## 1. Verified in code

Signature defect
- `leave-license/stamp-sign-seal` writes status `executed`, `signed_at`, `ll_agreement_status=executed` and calls `advanceCaseOnAgreementExecuted` (postpaid, or paid prepaid/direct, goes Active) before the customer signs. `manual-sign` then refuses the customer copy (`executed` is not in its allowed statuses).
- Second half of the defect: `manual-sign` stores the customer copy in `generated_document_id`, but `pdf` and `send` serve `signed_document_id ?? generated`. If the status check were simply relaxed, the stamped copy would hide the customer copy.
- `stamp-sign-seal` sets `pre_stamp_status`; `stamp-existing-document` does not. This identifies affected rows.

Other paths to `executed` with no customer-signed file
- PATCH `mark_executed` in both `leave-license/route.ts` and `agreement/route.ts` (payment gate only).
- `leave-license/sign` check_status marks executed but never downloads the signed document.
- Leegality webhook stores the signed PDF in `generated_document_id` (shadowed by any `signed_document_id`); not idempotent; the "held, unpaid" case is never re-evaluated after payment (`finalizeBillingPayment` only advances to `paid`). The webhook also sets `ll_agreement_status` for any agreement type (latent: only L&L gets a Leegality id today).
- `advanceCaseOnAgreementExecuted` checks payment only, not documents or compliance; it does not set `renewal_due_at` (the manual status route does).

Related bugs found
- `resetAgreementsForNewAddress` clears `signed_document_id` but not `stamp_reference`, so a reset draft is treated as not-draft (no watermark) and cannot be re-stamped through stamp-existing.
- Leave-license POST (regenerate) and PUT (edit) have no role check; POST has no guard against superseding a stamped/executed agreement.
- `case-leave-agreement-tab` resets `agreement_date` to today on every Save; computes end date in the browser; PUT merges any client variables unvalidated.
- `manual-sign` takes multipart through the function (claims 20 MB; same 413 limit PR #1378 fixes for documents) and ignores a failed `documents` insert while still marking executed.
- RLS on `case_agreements` allows any authenticated user all operations (00015, accepted in 00021). Role rules are API-only.

Numbers and wording
- A case invoice is a `billing_statements` row (`vo_case`; renewals `vo_renewal`). The only number at creation is `statement_number` (TWV-BS-nnnn, trigger). The mock's `PI-2701-0042` format does not exist.
- GST Direct number and date live in `gst_invoice_uploads` (live row = `superseded_by` null). The upload route mirrors the number, not the date, to the statement.
- Postpaid cases cannot raise a per-case invoice (`cases/[id]/invoice` allows direct and prepaid only).
- Generator: amount printed in Schedule "License Fee" and clause 2. Escalation sentence prints only when > 0; DB default 0 (00527), form default 0, generate passes `?? 0`. KYC table already prints only the chosen type, but falls back to `other`. Annexure 1 has the name (third row) and the address labelled "Client's Address". Only A4, branded; `createPdfContext`/`addFooter` are hard-wired.
- `agreement_date` = generation day; no issue date stored. `agreement_date` is dropped by carry-over (SYSTEM_KEYS); other variable keys survive regeneration.
- Leegality flow is plain e-sign, no e-stamp purchase (`lib/leegality.ts` header); `eStamp` is parsed only. Lessor signs there as a VIRTUAL invitee, parallel with the client.
- Agreement email tells every client to print on stamp paper and says the copy is a watermarked draft.

## 2. Design decisions (proposed)

- No new enum value. Signature state is two facts: `company_stamped_at` and `customer_signed_at`. `executed` only when both exist (or Leegality COMPLETED).
- Stamping leaves `status` unchanged; sending sets `sent_to_client`. `signed_document_id` = current document of record (stamped copy, later the customer copy, chained by `parent_document_id`).
- One completion function and one signing-readiness gate, used by every route.
- Print format on the case (`cases.agreement_print_format`, null, never preselected). Dates in agreement `variables` (`stamp_issue_date`, `execution_date`, `estamp_certificate_no`), so they survive regeneration.
- Legacy rows are never rewritten to a different status; they are labelled "Signed by us only" and can receive the customer copy.

## 3. Slices (in merge order)

Migrations: main's highest is 00760; among open PRs numbered 1090+ the only 007xx file seen was 00759 (#1370), already on main. Numbers below are provisional (other planners will claim numbers; renumber at merge).

### S1. Stamping no longer executes (urgent, no dependencies)
Files: `stamp-sign-seal`, `manual-sign`, `cancel-stamp`, `stamp-existing-document`, `lib/agreement-reset.ts`, `lib/special-clause/case-regenerate.ts` (skip rows with `stamp_reference`), `leave-license/route.ts` (409 on PUT/POST when stamped), `lib/agreement-watermark-policy.ts` (reason text), `case-leave-agreement-tab.tsx`, `types/index.ts`, new pure `lib/agreement-signature-state.ts`.
Migration 00761: `case_agreements` add `company_stamped_at timestamptz`, `company_stamped_by uuid references users`, `customer_signed_at timestamptz`, `customer_signed_by_upload uuid references users`, `customer_signed_document_id uuid references documents`. Backfill (additive only): company_stamped_at for rows with `stamp_reference`; customer_signed_at/doc for executed rows whose generated document path contains `/manual-signed-`, or `leegality_status='COMPLETED'` (both). Rows whose uploaded copy was later re-uploaded may be missed and show as customer copy missing. Rollback: drop the five columns.
Behaviour: stamp does not touch status or case. manual-sign requires nothing new yet, writes customer copy to `signed_document_id` + `customer_signed_*`, then executed + activation call. Legacy executed rows with stamp and no customer copy accept the upload without status change. cancel-stamp refused once `customer_signed_at` is set. Address reset includes stamped rows and clears stamp and signature columns.
Risks: `signed_document_id` meaning is read by `isDraftAgreement`, special-clause service, version history; check each. Hidden pre-migration deploy: apply migration before merge.
Tests: stamp leaves status; case not advanced (prepaid paid, postpaid); upload after stamp executes and `pdf` serves customer copy; legacy upload; cancel before/after customer copy; address reset on stamped draft re-watermarks; PUT/regenerate 409 when stamped; stamp-existing on legacy row.

Existing data (owner runs read-only on prod, decides): 
```sql
select c.case_number, c.status, a.id, a.stamp_reference, a.signed_at
from case_agreements a join cases c on c.id=a.case_id
where a.type='leave_license' and a.status='executed'
  and a.stamp_reference is not null and a.pre_stamp_status is not null
  and coalesce(a.leegality_status,'') <> 'COMPLETED';
```
Recommendation: leave these cases Active, show "Customer copy missing", chase uploads. Reverting is an owner decision.

### S2. One way to become executed
Files: new `lib/agreement-completion.ts`; both PATCH routes (reject `mark_executed` for `leave_license`); `leave-license/sign` check_status and `webhooks/leegality` (shared function: download signed PDF into `signed_document_id`, set both timestamps, idempotent on replay, L&L only touches case; if download fails do not execute); `reupload-agreement` (must not replace the file of a stamped, not-yet-executed agreement); UI buttons.
No migration. Depends: S1. Overlaps #1261, #1267 (merge those first or fold in; #1267's base is #1261's branch).
Also: `agreement/sign` Digio callback sets case `executed` with no gate for proposal rows; refuse L&L rows there.
Tests: mark_executed 400; webhook replay creates one document; unpaid e-sign held; check_status stores the file; invalid webhook signature unchanged.

### S3. Signed-copy upload and signature status
Files: `manual-sign` (signed upload URL pattern from #1378: init + confirm; verify object is a PDF; fail if document insert fails; require `both_signatures_confirmed`; require `company_stamped_at`), new `cases/signature-status-card.tsx`, tab, `cases/[id]/page.tsx`. Admin "Our copy was stamped by hand" action records `company_stamped_at` without drawing (needed for physical stamp paper; owner question 4). Roles: admin, manager, sales_rep, office_admin (unchanged).
No migration. Depends: S1, #1378.
Tests: 8 MB PDF uploads; non-PDF renamed rejected; upload before stamp 409; card states Not signed / Signed by us only / Awaiting customer / Signed by both.

### W1. Wording: escalation, KYC list, Annexure 1
Files: `leave-license-generator.ts`, `leave-license/route.ts`, edit dialog (escalation switch + %), `case-form.tsx`, `validations.ts`.
Migration 00762: `ALTER TABLE cases ALTER renewal_escalation_percentage SET DEFAULT 5`. No backfill (an existing 0 may be intentional; question 8). Rollback: default 0.
Off = stored 0 (generator already drops the sentence). KYC: block generation when entity type is missing or unknown instead of printing the `other` list. Annexure 1: "Customer name" first, "Virtual office address provided" = location address.
Depends: #1380 (same form/validation lines). Conflicts: #1039, #1220 (generator).
Risk: renewal billing reads the same escalation column, so default 5 changes renewal amounts for new cases; tie to the renewal-price question. Email-intake cases get 5 via the DB default.
Tests: 5 default; switch off removes sentence; each entity type prints only its list; PDF text check of Annexure 1.

### W2. Licence fee: amount or invoice number and date
Files: new `lib/case-invoice-ref.ts` (resolve live invoice: PI = `statement_number` + finalized date; GST Direct = live upload number + `invoice_date`; renewal case uses its `vo_renewal` bill), generator, `leave-license/route.ts`, `upload-gst-invoice` and `lib/case-invoicing.ts` (refresh unstamped drafts, reuse `writeAgreementPdf`), tab, case form.
Migration 00763: `cases.agreement_fee_display text null check (in ('amount','invoice'))`. Rollback: drop.
Rules: never both. Schedule and clause 2 switch together. Draft GST Direct with no upload prints `XXXXX` / date `XXXX`. Generator takes `final:true` (stamp, send-final, e-sign) and throws if any placeholder or missing ref. Invoice fields are server-computed; PUT strips them from client input.
Depends: W1. Depends on the invoice planner for per-case postpaid invoices, required invoice type, and any new PI number format.
Tests: both modes, PI and GST; reissued invoice refreshes draft; final with placeholder throws; client-sent invoice_number ignored; replaced GST upload picked up.

### W3. Invoice number required before signing
Files: new `lib/agreement-signing-gate.ts`; stamp-sign-seal, preview-stamp, leegality initiate, manual-sign.
Gate: live invoice ref exists and the agreement's embedded ref equals it. Stale or voided: 409 "regenerate". Executed agreements: warning only. Enforced for direct and prepaid now; postpaid switched on in the same PR that lets postpaid raise a per-case invoice (otherwise every postpaid signing stops). Frozen at stamping: a later post-payment GST number on a proforma case does not make it stale.
No migration. Depends: W2, S2.
Tests: no invoice; GST requested not uploaded; voided; replaced number; renewal case; postpaid exempt until switched.

### P1. Print format and date checks
Files: case form, validations, case POST/PATCH, `leave-license/route.ts` (role check: admin, manager, sales_rep, office_admin, coordinator for format/dates; schema-validate PUT), new pure `lib/agreement-dates.ts`, tab (stop resetting date on save), signing gate.
Migration 00764: `cases.agreement_print_format text null check (in ('a4','stamp','estamp'))`. Rollback: drop.
Rules: required on new cases, nothing preselected; legacy/email cases must choose before stamping. Stamp and e-stamp need issue date + execution date. execution < issue blocks; start < issue warns only; compare date-only strings. A4: execution date defaults to today, editable. `agreement_date` := execution date.
Depends: #1380; W3 (gate file). Confirm coordinator passes existing UI/route checks (#1381 adds it for compliance only).
Tests: equal dates pass; exec one day before blocks (API too); start before issue warns and proceeds; regeneration keeps dates; role matrix.

### P2. Stamp paper layout and test sheet
Files: `pdf-utils.ts` (context options: page size, margins, first-page start, no footer), `leave-license-generator.ts` (plain theme: black text, white table heads, no logo/header/footer, autoTable margins), `company-stamp.ts`, new routes `leave-license/stamp-layout` (GET/PUT) and `stamp-test-sheet`, tab dialog.
Settings: `app_settings.vo_stamp_paper_layouts` JSON per paper size (A4, legal, custom): start mm (default 130), left/right/bottom, pages 2+ plain (default) or stamp. No migration; snapshot used values into variables. Settings cache is 5 minutes: read this key uncached.
Draw nothing above the start line on page 1. Plain pages for pages 2+ use a normal top margin. Applies to preview, stamp, regenerate (all call the one generator). DRAFT watermark crosses the stamp zone: drafts only.
Risk: autoTable page breaks at a 130 mm start (about 147 mm on A4); signature-block reservation; keep the A4 output byte-layout unchanged (refactor by options only). Printer scaling: test sheet carries a 100 mm ruler.
Tests: via pdf-lib/jsPDF text positions: no page-1 text above start; page size per option; no footer/colour; custom start; signature table never split from its stamp; A4 regression. Manual: print test sheet and one real page on stamp paper.

### P3a. E-stamp bought outside the CRM
Files: tab, new `leave-license/estamp-certificate` (signed-URL upload), merge certificate as leading page(s) with pdf-lib at stamp/send, gate requires certificate number, issue date, file.
Layout stays branded A4 (assumption from the options mock). No migration (document id in variables). Depends: P1, S3.
Tests: merge order, image and PDF certificate, date block, replace certificate before stamping.

### P3b. Leegality e-stamp (BLOCKED)
Needs: stamp series/profile and fees from the owner, vendor API confirmation, and a decision on admin stamping (Leegality already collects the lessor signature). Pre-purchase check: execution date >= today; on completion compare returned `stampedAt` and flag a violation (cannot block after both signed). Gate initiate on `format='estamp'`, payment, invoice ref. Not sizable yet.

### F1. Admin "Stamp and send"
Files: `stamp-sign-seal` (full gate: required documents approved, compliance passed, payment for direct/prepaid, invoice ref, format, dates; then send), extract send logic from `leave-license/send` into `lib/`, `case-agreement-email.ts` (text per format; no "draft/watermarked" wording on stamped copy), tab, pending items.
Stamp saved then email fails: stays "stamped, not sent" with Retry send. Stamp admin only. Others see "Admin must click Stamp and send" + Notify (channel = open question; ship the label first, Notify from the flow planner's component).
No migration. Depends: S3, W3, P1, #1381. Size likely ~500 lines: split gate/server then UI.
Tests: each missing requirement gives its own message; non-admin 403; postpaid skips payment; send failure retry; aggregator-billed recipient unchanged.

### A1. Automatic activation
Files: new `lib/case-auto-activation.ts` built on #1381's `buildActivationView`; replace `advanceCaseOnAgreementExecuted`; call from completion function, `finalizeBillingPayment` (also completes a held Leegality signature), documents approval, compliance route, invoice send/GST send; set `activated_at`, `renewal_due_at`; audit "system". Update #1381's "Use Change Status" text.
Conditions: documents, compliance, invoice raised and sent, payment (direct/prepaid; postpaid skips = six steps), agreement executed with customer copy. Forward-only; never revive lapsed; no bulk backfill. Honour an audited payment override if #1230 or #1381's override is the chosen one (question 7).
No migration. Depends: S2, S3, #1381; best after F1.
Risk: activation starts renewal cron eligibility; renewal successor cases must be checked against `vo-renewal-completion`.
Tests: each trigger as the last event; postpaid unpaid activates; prepaid unpaid does not; held e-sign + later payment; idempotent double trigger; lapsed untouched.

## 4. Dependencies and conflicts
- Merge first: #1380 (entity type, case form), #1381 (activation view, `caseAwaitingPayment`), #1378 (upload pattern), #1261 then #1267.
- #1230: same send/pdf/tab files, adds `cases.payment_override_*` (00685, renumber) and a draft-send gate; second override mechanism next to #1381's. Pick one.
- #1226/#1223 (terms library into agreements), #1272: will conflict with W1/W2 generator work; decide order.
- #1233/#1281 (annual rate) contradict the one-price-per-term rule; terms in days (11m29d) is not planned here. Whoever owns it must add `term_days` to generator end date, "Term"/WHEREAS wording, the edit dialog's end-date code and `computeCaseInvoice`. Formula: start + months + days - 1 (1 Jan, 11m29d = 29 Dec).

## 5. Staging test script
Apply migrations to staging first; admin, sales, coordinator logins; use test customer emails only.
1. Prepaid case, paid: preview and stamp. Expect: agreement not Executed, case not Active, "Signed by us only".
2. Send. Expect "Awaiting customer"; PDF is the stamped copy without watermark.
3. Upload an 8 MB signed scan, tick both signatures. Expect Executed, "Signed by both", View PDF shows the scan, history keeps the stamped copy, case Active once documents and compliance done.
4. Cancel stamp now: refused. Repeat on a second case before upload: succeeds.
5. Change the address on a stamped case: reset, watermarked, re-stampable.
6. GST Direct case, no upload: draft shows XXXXX/XXXX; stamp refused. Upload GST invoice: draft shows number and date; stamp allowed. Amount mode: no invoice number in fee clauses.
7. Escalation 5 then off; two entity types; Annexure 1.
8. Stamp format: issue 10th, execution 9th blocks; execution 11th with start 1st warns only. Test sheet printed at 100%, then one page on real paper; legal and custom sizes; pages 2+.
9. E-stamp: upload certificate, check merged order.
10. Sales and coordinator can set format/dates, cannot stamp.
11. Pay last on an otherwise complete case: becomes Active by itself. Postpaid: Active without payment.
12. Leegality (sandbox, if enabled): e-sign unpaid then pay: executes and stores the signed file.
Billing PDF smoke test applies if any slice touches billing-statement routes or `case-invoicing` (W2 does): generate a proforma and check Qty x Rate = Amount.
Per CLAUDE.md each slice also needs build, CI and live browser check at ship time.

## 6. Assumptions (not verified)
- Stamp paper copies are signed by hand and scanned; e-stamp keeps branded A4; e-stamp issue date = purchase date; execution before issue blocks (from the options mock, "please correct").
- PI number = existing `statement_number`; PI date = finalized date.
- Staging and production data were not queried; count of affected stamped rows unknown.

## 7. Questions for the owner (impact)
1. Fee shown as amount: must the invoice number still appear elsewhere (header "Ref")? Default proposal: yes in the header, never in the fee clauses. (W2/W3)
2. Is `TWV-BS-nnnn` acceptable as the PI number in an agreement, or is a new PI series wanted? (W2, invoice planner)
3. Postpaid: confirm per-case invoice must exist before signing; W3 for postpaid waits on it. Automatic vs button decides whether the draft ever shows a placeholder.
4. Stamp paper: does admin apply the digital colour signature/seal onto stamp paper, or stamp physically? (S3, P2)
5. Does Leegality stay? Should it be able to collect the lessor signature instead of the admin stamp, and is Leegality e-stamp wanted now? (S2, P3b)
6. Existing cases executed by stamp only: keep Active and chase copies (recommended), or revert?
7. May an admin override payment for stamping, and which override (#1230 stored on case, or #1381 reason at status change)?
8. Existing cases with escalation 0: leave, or move unsigned ones to 5? Renewal price (list price vs +5%) interacts.
9. Backup when admin is away: today only admin can stamp, so the case stalls. Notify channel?
10. Coordinator: may they also edit agreement wording, send, or upload the signed copy? Plan gives format/dates only.
