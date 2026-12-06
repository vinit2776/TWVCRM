# VO open pull request triage

Snapshot: `origin/main` 7877586f, `gh pr list` (101 open PRs, 33 VO or VO-adjacent). Read-only; nothing built, tested, pushed or commented.

## 1. Headline findings

1. **The monthly partner cron is still scheduled on main** (`vercel.json`, `0 4 1 * *`) and `src/lib/aggregator-invoicing.ts` bills `cases.rate` as a monthly amount. #997 removes the schedule and is unmerged. The 1 Nov and 1 Dec runs may have billed (not checked, no DB access). Next run: 1 Jan.
2. **Unpaid e-sign can still be started on main** through `cases/[id]/agreement/sign` (no call to `checkVoExecutionPaymentGate`). #1261 and #1267 fix this.
3. **#1262 and #252 add nothing.** Merging either onto main yields main's exact tree.
4. **Do not merge `origin/integration/vo-lifecycle`.** 119 commits ahead, 240 behind, textual conflicts in 6 files (`api/cases/route.ts`, `api/proposals/route.ts`, `api/proposals/[id]/route.ts`, `api/proposals/[id]/email/route.ts`, `lead-proposals-tab.tsx`, `lib/validations.ts`). It carries the annual-rate rule, rate x years pricing, aggregator rate cards and 12/24/36/48-only terms. Keep it as a parts store. #1271 (signer details, proposal email link, withdraw dialog, migration 00731) exists only there. No open PR has it as head.
5. **No open PR covers** terms in days (11m29d), the aggregator billing profile, one invoice per postpaid case, statement reminders, lump-sum allocation, agreement changes, print formats, or the two-signature defect (stamp-sign-seal marking executed). Main's tenure is integer months; 00677 and 00683 on the VO branches restrict terms to 11/12/24/36/48.

## 2. Migrations

Main's latest is **00760**. No open PR uses 00761 or higher, so **next free is 00761** (other planners must not claim the same numbers; assign at merge time).

| PR | Number now | Note |
|---|---|---|
| #1221 / #1222 | 00677 / 00678 | also duplicated inside #1225, #1226, #1227 |
| #1223 | 00679 | duplicated in #1226, #1227 |
| #1228 | 00680 | drops and recreates `billing_statements_statement_type_check`; 00400 is still the latest definition on main |
| #1219 | 00681 | |
| #1224 | 00682, 00683 | 00682 enum values, irreversible; 00683 term CHECK 11/12/24/36/48 |
| #1220 | 00684 | enum, irreversible |
| #1230 | 00685 | |
| #1231, #1233, #1234 | 00686 | |
| #1235 | 00687 | |
| #1225 | 00688 | |
| #1229 | 00689 | |
| #1226 | 00690 | |
| integration only (#1271) | 00731 | below main's latest |
| #1005 | 00635 | below main's latest |
| #252 | 00370 | already on main |
| non-VO #1179 | 00692 | also stale |

No number collides with a different file on main. Stacked duplicates are the same files carried by children. All numbers below 00760 would be rejected by `supabase db push` without `--include-all`, so renumber at merge (existing owner rule). Staging had 00677-00690 applied by hand: renumbered files will run again there, so check each is re-runnable (00635 uses plain `CREATE TABLE` and is not).

## 3. Triage table

"Main" = `git merge-tree` of the head against 7877586f. "Int" = contained in the integration branch (by content; a few heads have newer commits not in it: #1261, #1262, #1267, #1270, #1272, #1281).

| PR | What it does | Base | Main | Mig | Against approved rules | Call |
|---|---|---|---|---|---|---|
| #997 | Removes monthly partner invoicing schedule | main | clean | - | Supports (never billed monthly; never combined). Manual consolidated route remains | **Merge early** (confirm, see Q1) |
| #1261 | Blocks e-sign start until case invoice paid | main | clean | - | Supports; postpaid exempt | **Merge early** |
| #1267 | Same gate on L&L re-upload; amber flag on executed-but-unpaid | #1261 | clean | - | Supports. Leaves stamp-existing ungated because it assumes "executed"; revisit with the two-signature fix | **Merge early** after #1261 (retarget to main) |
| #1378 | Signed-URL case document upload (413 fix) | main | clean | - | Neutral, bug fix | **Merge early** |
| #1380 | Emailed end date; invoice and entity type required | main | clean | - | Supports (never preselected). Emailed unreadable entity still saved "Other" | **Merge early** |
| #1381 | Pending-items view, payment check on manual Paid/Active, coordinator compliance | main | clean | - | Supports flow and roles; no Notify, no seven-step model yet | **Merge early** |
| #1218 | Pure KYC validators | main | clean | - | Neutral. Check its Aadhaar mask against main's `lib/case-pii.ts` and reuse one | **Merge early** (unwired) |
| #1005 | Renewal guidance G3, includes G1 + G2 | main | clean | 00635 | Mostly supports ("who acts"). Copy describes postpaid-partner renewal with no bill, which the per-case invoice rule will change | **Merge, second batch**; renumber |
| #1002 | G1 renewal journey | main | clean | - | as above | **Close** once #1005 merges |
| #1004 | G2 hints | main | clean alone; conflicts after #1002 in `renewals/page.tsx` | - | as above | **Close** once #1005 merges |
| #1235 | Non-renewal checklist, release status (admin/manager) | main | clean | 00687 | Not covered by rules; additive; sends nothing | **Merge, second batch** (optional) |
| #1223 | Versioned terms library, unwired, clauses unapproved | main | clean (int has same head) | 00679 | Mostly neutral. **T04 lets any aggregator-billed case execute without payment: wrong for prepaid.** T03 should follow the billing profile | **Rework** (seed text), then merge |
| #1220 | `gst_new` / `gst_existing` purposes | #1219 | conflicts `api/cases/route.ts`, `validations.ts`; also email inbound and constants after #1380 | 00684 | Supports if the profile keys on these purposes. Form still preselects a purpose | **Rework**: rebase on main alone (its own diff touches no KYC review file), keep #1380 behaviour |
| #1230 | Watermarked draft before payment; stored admin payment override | main | clean today; conflicts after #1381 (`vo-execution-gate.ts` and its test) | 00685 | Partly. Second override mechanism beside #1381's; draft send roles omit coordinator; "invoice number before signing" and XXXXX drafts absent | **Rework** on top of #1381: one override |
| #1219 | KYC storage, two-step review | #1218 | clean; trivial `constants.ts` conflict after early batch | 00681 | Partly conflicts: prepare = admin/manager/sales_rep (no coordinator), sign-off = manager/admin only; adds a second gate beside `case_compliance_checks` that the seven-step flow does not have | **Rework / hold** (Q6) |
| #1232 | Renewals desk v2: tabs, drawer, reminder copies | main | clean; conflicts with #1005 | - | **Contradicts** terms: durations forced to 12/24/36/48, dropping 6/11 and not allowing 11m29d/22/33 | **Rework** after #1005: keep desk and copies, drop duration commits |
| #1039 | Trade name on agreements | main | conflicts `pdf-generator.ts`, `agreement-pdf.test.ts` | - | Not covered; touches the same generators as the agreement work; also affects member contracts | **Hold**; rebase before or after agreement slices, not during; PDF smoke |
| #1221 | Direct customer rate card (guide, floor, versions) | main | clean | 00677 | Not in rules. Terms fixed to 11/12/24/36/48; multi-year assumed years x yearly guide | **Hold** (Q5) |
| #1224 | VO direct proposal kind, accept page, 7-day expiry | main | conflicts `proposals/[id]/email/route.ts` | 00682, 00683 | Partly: no proposal step in the seven; term CHECK contradicts term list | **Hold** (Q5) |
| #1228 | Address watch model and rules | main | clean | 00680 | Outside rules; holdover is a monthly charge derived from annual-rate meaning (`annualEquivalentRate`) | **Hold**; rework rate math |
| #1229 | Address watch cron and holdover PI drafts | #1228 | clean | 00689 | as above | **Hold** |
| #1272 | Holdover needs approved T13, fail closed | int | int conflicts only | - | Good safeguard; depends on #1223 and #1229 | **Hold**; fold into #1229 rework |
| #1222 | Per-aggregator rate cards (share / fixed) | #1221 | clean | 00678 | **Contradicts** (billing profile replaces; no share view) | **Close** |
| #1225 | Wire rate cards into proposals and cases | #1224 | conflicts 2 proposal routes | 00677, 00678, 00688 | **Contradicts** (aggregator card; rate x years) | **Close**, salvage |
| #1226 | Wire terms into proposals and agreements | #1225 | conflicts 3 proposal routes | 00690 | Concept compatible, but stacked on #1225 and #1224 | **Close**, re-cut later |
| #1227 | VO proposal form, below-floor notice | #1226 | conflicts 4 files | none of its own | Built on rate cards and 12+ month minimum | **Close**, salvage |
| #1270 | Sidebar entries; re-price proposal/case | int | int conflicts only | - | Re-price depends on both cards | **Close**; re-add sidebar line with whatever merges |
| #1231 | Aggregator billing once per term behind flag | main | clean | 00686 | **Contradicts**: still one consolidated invoice; term fee = rate x tenure/12 above 12 months | **Close** |
| #1233 | Annual rate above 12 months | #1232 | clean | (00686) | **Contradicts** (multiplies; changes `case-invoicing.ts`) | **Close** |
| #1234 | Partner renewal on same rule | #1233 | clean | (00686) | **Contradicts** | **Close** |
| #1281 | Label "Annual Rate" | int | int conflicts only | - | **Contradicts** (label should be term fee) | **Close**; relabel "Fee for the term" in the pricing slice |
| #1262 | Aadhaar masking | main | no-op | - | Already on main via #1274 | **Close** |
| #252 | `aggregator` lead source enum | main | no-op | 00370 | Already on main | **Close** |

Excluded as not VO (contract renewals, procurement, dashboard): #323, #427, #462, #763, #867, #1296. #861 and #277 touch standard proposals and would need a conflict check if #1224 is revived.

## 4. What saves building again

| Source | Reuse for |
|---|---|
| #1381 `lib/case-activation.ts`, pending card | The seven/six-step lifecycle. Extend, do not write a new one |
| #1002/#1005 `computeRenewalJourney`, step owner, "Needs me" | Pattern for "who must click" plus Notify |
| #1230 `lib/draft-watermark.ts`, `lib/vo-draft-gate.ts` | Draft agreement with XXXXX; payment override columns |
| #1261/#1267 | Signing gate; extend with "invoice number present" |
| #1218 | Entity-wise KYC checks |
| #1231 `aggregator_case_terms_billed UNIQUE(case_id, term_start)` and the "billed more than once" SQL in `docs/aggregator-billing-once-per-tenure.md` (integration) | Duplicate guard for immediate per-case postpaid invoice; audit of past over-billing |
| #1225 `cases.price_snapshot` (00688) and `vo-pricing-server` lookup order | Snapshot of the billing profile line on the case |
| #1222 versioning RPC and exact-then-Any location lookup | Billing profile price and ratio lines (add term for fixed; no share view) |
| #1227 `vo-floor-notify.ts` (in-app plus internal email) | Notify action (channel still open) |
| #1223 + #1226 `vo-terms-assemble` snapshot freeze | Agreement wording versioning, if wanted |
| #1232 desk tabs, drawer, `vo-renewal-copies` | Renewals desk |

## 5. Merge order (PR-sized slices)

Simulated sequentially with `git merge-tree` (textual only; no tests or build): #997, #1261, #1267, #1378, #1380, #1381, #1218, #1235, #1223, #1002 all clean; #1005 clean; #1004 conflicts (redundant); #1232, #1220, #1230, #1219, #1224 conflict afterwards as listed above. All early PRs show REVIEW_REQUIRED; several are BEHIND and need a branch update and green CI.

Common staging script preamble: use a preview deploy on the staging database, test data only, STAGING banner visible.

### S1. #997 stop the cron
- Files: `vercel.json`, `api/cron/aggregator-invoicing/route.ts`. Mig none. Rollback: revert. Depends: Q1.
- Risk: main refuses per-case invoices for postpaid (`cases/[id]/invoice`), so until the per-case postpaid slice exists, staff must raise partner invoices by hand, and the manual consolidated generator still treats rate as monthly. Tell accounts not to use it.
- Test: `vercel.json` parses; only that cron removed.
- Staging: crons do not run on previews; after production deploy check Vercel cron list. Owner runs the read-only repeat-billing SQL for 1 Nov / 1 Dec.

### S2. #1261 then #1267 signing gate
- Files: agreement/sign, leave-license/sign, reupload-agreement, leave-license route, L&L tab, 2 tests. Mig none. Rollback: revert.
- Risk: blocks cases paid outside the CRM.
- Tests: unpaid direct 403 on both sign routes; paid passes; postpaid passes; unpaid prepaid 403; executed-unpaid shows banner, re-upload still allowed.
- Staging: those five on four seeded cases.

### S3. #1378, then S4. #1380, then S5. #1381
- Files: as in PRs (documents route/tab; case-form, inbound email, validations, case-workflow; activation, status, compliance routes, pending card, `vo-execution-gate.ts`). Mig none. Rollback: revert.
- Risks: #1381 depends operationally on payments being recorded before Paid/Active; #1380 edit-form behaviour.
- Tests: upload over 5 MB; new case blocked without invoice type and entity type; edit keeps GST Direct and renewal flag; unpaid Active refused, admin override with 10+ character reason audited; coordinator can pass compliance.
- Staging: one direct case end to end: create, upload, comply as coordinator, try Paid unpaid, record payment, activate.

### S6. #1218
- Files: `lib/vo-kyc-validators.ts` and test. No wiring, no staging step. Rollback: revert. Risk: dead code until used.

### S7. #1005 (close #1002, #1004)
- Mig: 00635 to **00761**; rollback `DROP FUNCTION record_guidance_event; DROP TABLE user_guidance_progress`. Depends S5.
- Risk: 2,000-line diff; postpaid copy goes stale; confirm the panel hides cleanly before the migration.
- Tests/staging: renewal tab for direct, postpaid, grace, lapsed; Needs me as admin, sales, accounts; walkthrough once per person; before and after migration.

### S8. #1235 (optional)
- Mig: 00687 to **00762**; rollback in file header. Tests/staging: lapsed discontinue case through checklist; second request only drafted; non admin/manager refused.

### S9. #1223 reworked
- Rework: T03/T04 wording by billed party and prepaid/postpaid. Cherry-pick from the PR head (already includes the integration revision of T03/T04/T12). Mig: 00679 to next (**00763** if S8 taken). Depends: legal text. Tests: unapproved clauses never render; page roles. Staging: edit and approve one clause.

### S10. #1220 reworked
- Rebase on main without #1219; no preselected purpose if owner agrees. Mig: 00684 to next, **irreversible**. Depends S4 and the billing profile planner agreeing purpose keys. Tests: create with each purpose; legacy values map; checklists, templates, authority letters; 409 before migration. Risk: if over 400 lines after conflicts it is still about 215, fine.

### S11. #1230 reworked
- Rebase on S5; single override (columns from 00685, set from both places, honoured by activation view); add coordinator only if Q6 says so. Mig: 00685 to next; rollback in header; setting `vo_draft_gate_mode` stays `off`. About 590 lines: split gate/override from watermark text. Tests: off = unchanged; enforce needs acceptance and KYC; unpaid never gets clean copy; override audited. Staging: PDF check of watermarked copy.

### S12. #1232 reworked
- Rebase on S7; remove duration restriction (await terms slice). No mig. Tests: desk tabs, filter, drawer, copy recipients; cron in dry_run only.

### Housekeeping (owner approval needed, nothing done)
Close #252, #1262, #1222, #1225, #1226, #1227, #1231, #1233, #1234, #1270, #1281, and #1002/#1004 after S7. Keep branches until salvage is complete. Label held PRs #1039, #1219, #1221, #1224, #1228, #1229, #1272. `docs/vo-bridge-plan.md` (rate meaning, D3, D6) is superseded and should not guide new builds.

## 6. Open questions: impact on PRs
- Renewal price: #1232, #1005 copy, #1223 T10/T12.
- Postpaid invoice automatic or button: shape of the replacement for #997/#1231.
- Overpayment: no open PR affected.
- Retiring the combined monthly run: #997 removes only the schedule; the manual generator, `vo_aggregator_consolidated` statements and #1231 depend on the answer.
- Accounts generating case invoices: #1381 "who acts" labels.
- Coordinator rights: #1219, #1230.
- Notify channel: #1227 salvage, #1005.
- Backup for stamping: #1267, #1230.

## 7. Verified versus assumed
Verified: PR metadata, file lists and bodies; merge-tree results; migration filenames; cron entry and monthly rate math on main; missing gate on agreement/sign; #252 and #1262 no-ops; term lists and `termFee` on integration; T03/T04 seed text; KYC roles; override overlap.
Assumed or not checked: PR test claims; runtime behaviour; any database state (including whether Nov/Dec cron runs billed); #1219 interaction with compliance beyond roles and files; semantic conflicts in textually clean merges; full diffs of #1224, #1227, #1229, #1235, #1005 (judged from description and targeted greps). The mock was only keyword-searched.

## 8. Questions for the owner
1. Merge #997 now, accepting that partner invoices are raised by hand until per-case postpaid invoicing ships? Was anything billed on 1 Nov or 1 Dec?
2. OK to close the contradicted PRs and retire the integration branch as a merge target?
3. Merge renewal guidance (#1005) now, or after the renewal price and postpaid decisions?
4. Is the non-renewal checklist (#1235), address watch and holdover still wanted? Holdover is a monthly charge: is that acceptable beside "never billed monthly"?
5. Are direct rate cards, the VO proposal step and the terms library still wanted now the flow has seven steps with no proposal?
6. Is the two-step KYC sign-off still wanted, and may sales or coordinator sign off?
