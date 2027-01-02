# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

TWV CRM is the internal operations platform for **The WorkVilla**, a coworking space business. It manages the full lifecycle: leads → proposals → contracts → billing → facility management → procurement → accounting.

**Production**: https://twv-crm.vercel.app (auto-deploys from `origin/main` via Vercel)

## Critical Rules — Read Before Every Task

### ALWAYS

- Ask clarifying questions before writing code if the request touches auth, payments, customer data, migrations, or third-party integrations.
- Sync with main and create a feature branch before starting: `git checkout main && git pull && git checkout -b feat/<short-description>`.
- If more than one Claude Code session may be working in this repo at the same time, each session must use its own `git worktree` (e.g. `git worktree add ../twv-crm-<slug> feat/<short-description>`) instead of checking out branches in the shared working directory. Two sessions sharing one working directory can interleave checkouts/commits on the same HEAD — this has already caused an in-progress uncommitted change to jump branches and land a commit directly on `main` by accident (see PR #355's investigation for the incident). Worktrees give each session an isolated working directory and index, so this can't happen.
- Match existing patterns in the codebase before introducing new ones. Check how similar features are built first.
- Test locally end-to-end before committing. Run the full flow, not just the changed function.
- Update documentation in the same PR if you change an API contract, env var, schema, or public function signature.
- Verify before assuming — if you're unsure a function exists, a file is at a path, or a pattern is used elsewhere, grep the codebase.

### NEVER

- **Never let a real customer be touched by testing, debugging, or verification — no exceptions.** No live customer may receive an email, SMS, invoice, payment link, or any other notification, and no real payment/charge may be triggered, as a side effect of you checking whether something works. This applies even when you are confident the call is "just a preview" or "just a dry run" — if you are not clicking the actual UI control, you do not have that guarantee. Concretely:
  - To verify a fix or investigate a bug, drive it through the real UI (click the actual button), or read the source code / query the database read-only. Do **not** hand-call a mutating or dispatching API route yourself (via script, curl, browser console, or a one-off fetch) to "check" its behavior, even one that looks like a preview endpoint.
  - If you must call an API directly for some reason, treat any endpoint that can generate, finalize, or dispatch a customer-facing statement, invoice, message, or payment as radioactive — read its full implementation first, and if there is any ambiguity about whether a given request body is safe, don't send it.
  - This is not hypothetical: on 2026-09-01, a hand-typed verification call to `/api/billing/auto-generate` used the wrong parameter name (`dryRun` instead of the actual `dry_run`), which silently defaulted to a live run and emailed 20 real customers unsolicited October rent proformas with live payment links, a month early. The fix was to invert the endpoint's default to fail-safe (see that route's code comments) — but the rule that should have prevented it in the first place is this one: never take the shortcut of scripting a call to a live-capable endpoint when a safe, already-tested UI control exists for the same check.
- Never commit secrets — no `.env` files, no API keys, no Supabase service role keys, no credentials in code or comments. Use `.env.example` for documenting required vars.
- Never push directly to `main` — all changes go through a PR.
- Never run destructive operations on production — no `DROP`, `TRUNCATE`, mass `DELETE`, or `supabase db reset` against prod.
- Never disable RLS on a table that contains user data. If RLS is blocking you, fix the policy — don't disable it.
- Never refactor unrelated code in a feature PR. Open a separate PR for refactors.
- Never use the Supabase service role key in client code — service role is server-only.
- Never log PII, passwords, tokens, or API keys even at debug level.
- Never re-enable `tally_sync_enabled` or build on `src/lib/tally/enqueue.ts` (the automated Tally bridge-sync) without an explicit request — see "Shelved features" below.

---

## Co-Developer Working Agreement

Established 2026-08-23; ruleset updated 2026-09-17. `main` is protected by the **Mainprotect** GitHub ruleset:

- **Co-developers (Write access):** no direct pushes, force-pushes, or deletion of `main`. Every change needs a PR that passes `lint-and-build` and `attendance-scope`, is up to date with `main`, and is approved by the code owner (`@vinit2776`, via `.github/CODEOWNERS`). New commits dismiss an existing approval, and the most recent push must itself be approved — so what merges is exactly what Vinit reviewed.
- **Vinit (repo admin):** bypasses every rule. GitHub won't let an account approve its own PR, so Vinit's and Claude's PRs merge with `gh pr merge <N> --merge --delete-branch --admin`. For these PRs **the merge click is the only approval gate that exists** — nothing else stops them from shipping.

Only invite new developers with **Write** access; Maintain or Admin would let them bypass or change these rules.

**Attendance-only contributors** (since 2026-09-18: `anmolnahar`). GitHub has no per-folder permissions, so they can still *read* the whole repo, but they can only get changes merged inside `attendance-gateway-code/`. `.github/workflows/attendance-scope.yml` fails any PR whose author is listed in the Actions repository variable `ATTENDANCE_ONLY_USERS` (comma-separated usernames) and that changes, or renames from, a file outside that folder. Everyone else — Vinit, `charidevops` (who works on CRM facility code), the version-bump bot — passes immediately. It runs on `pull_request_target`, so it always uses `main`'s copy and a restricted user can't weaken it from inside their own PR; it never checks out PR code, which is what makes that trigger safe here. To restrict or release someone, edit the variable (Settings → Secrets and variables → Actions → Variables) — no PR needed.

**Vinit's role:**
- Describe bugs/features in plain English — no technical detail required.
- Review each PR before merging: read the diff/description, and click through the Vercel preview link for anything UI-facing.
- Either click **Merge** on GitHub directly, or explicitly tell Claude to merge it in that moment. Nothing reaches production until one of these happens.
- Flag anything that looks wrong immediately after a merge.

**Claude's role — in addition to the rules above:**
- Open every change as a PR describing what changed, why, and how it was tested.
- Merge only when explicitly asked to in that moment (e.g. "merge it") — never on Claude's own initiative, and never before CI and the Vercel preview have both been checked. Being asked once does not carry forward to later PRs; each merge needs its own explicit ask.
- Test every change before opening the PR: build, lint, and an actual browser click-through for UI-facing changes (see "Mandatory: Build → Deploy → Browser Verify" below).
- Stop and ask before continuing if a task's scope grows beyond what was originally asked.

---

## Shelved Features — Do Not Resume Without Explicit Request

**Automated Tally bridge-sync** (`app_settings.tally_sync_enabled`, `src/lib/tally/enqueue.ts`,
`routeGstGenerationToTally`, `dispatchGstDirect`'s Tally routing, the Admin → Tally Sync page).
Shelved 2026-07-07 — superseded by the separate **Tally Inbox** manual-handoff workflow
(`tally_handoff_v2_enabled`, `/accounting/inbox`), which is unrelated, fully active, and has no
restriction or connection to the sync flag. `tally_sync_enabled` is currently `false` in
production; do not flip it back on or extend the bridge-sync code path unless the user
specifically asks for it. Full history: `docs/tally-integration-status.md`. The "Tally Sync"
sidebar entry is intentionally hidden (commented out in `sidebar.tsx`), not deleted.

---

## Mandatory: Build → Deploy → Browser Verify

**Every feature or bug fix must follow this sequence before declaring it done:**

1. `npm run build` — must compile with 0 TypeScript errors
2. Push the feature branch and open a PR — triggers CI (lint + build) and a Vercel preview deploy for that branch
3. Wait for CI to pass: `gh run watch <run-id> --exit-status --repo vinit2776/TWVCRM`
4. Open the Vercel preview URL in the browser and click through the actual UI change.
   **Confirm the amber STAGING banner is on screen first** — without it that
   deployment is on production and nothing you click there is safe (see "Staging").
5. Report the PR to the user for review/merge. Only confirm the feature is *live* after they've merged it and you've re-verified against production — see "Co-Developer Working Agreement" above.

**Never claim a feature is done based on local code alone.** The user expects proof it works in a real browser — on the PR's preview deploy pre-merge, and on production post-merge. If it doesn't look right, investigate and fix before confirming.

### Billing / PDF smoke test (mandatory when touching these files)

Any change to `src/lib/billing.ts`, `src/lib/send-proforma.ts`, `src/lib/pdf-generator.ts`, `src/lib/gst-invoice-generator.ts`, or any route under `src/app/api/billing-statements/` **must** include a manual PDF smoke test before declaring done:

1. Open a contract that has at least one print/service usage entry for the current month.
2. Trigger "Verify & Send" (or use the manual send button) to generate a proforma.
3. Open the generated PDF and verify: **Qty × Rate = Amount** for every line item.
4. Check that Qty is not `1` when the actual usage is more than 1 unit.

The browser UI cannot catch PDF rendering bugs — only the PDF itself can.

## Local Development Environment

Do not run `npm run dev` from the iCloud Drive path (`~/Library/Mobile Documents/com~apple~CloudDocs/...`) — Turbopack HMR never fires under `com~apple~CloudDocs` (stale code served) and cold compiles hang for minutes on iCloud-evicted files. `npm run build` and `git` are unaffected.

**Fix (run once):** `bash scripts/setup-local-dev.sh` copies the project to `~/Projects/twv-crm` (with `.env.local`) and installs deps. Do all local dev there. GitHub remains the backup.

Editing in iCloud can also create conflict copies (`foo 2.ts`, `00302_… 2.sql`) that duplicate migration numbers and break `supabase db push`; working from `~/Projects/twv-crm` avoids them.

## Commands

```bash
npm run dev          # Start dev server (Next.js 16, Turbopack)
npm run build        # Type check, then production build — CI and Vercel both run this
npm run typecheck    # Type check only, in slices to stay within Vercel's 8 GB (scripts/typecheck.mjs)
npm run lint         # ESLint — must pass clean (0 errors) before merging
npm test             # Vitest — CI runs this on every push to main

npx supabase db push # Apply pending migrations to the live Supabase project
```

Test coverage is limited to pure-function/business-logic units (see `src/lib/__tests__/`) — there is no integration or UI test suite. Verify end-to-end behavior by running the dev server and testing in the browser.

When the Next.js dev server serves stale code after edits, clear the cache: `rm -rf .next` then restart.

## Tech Stack

- **Framework**: Next.js 16 (App Router) with React 19, TypeScript 5
- **Database**: Supabase (PostgreSQL) — migrations in `supabase/migrations/`
- **Auth**: Supabase Auth with cookie-based sessions (`@supabase/ssr`)
- **UI**: Tailwind CSS 4 + shadcn/ui (Radix primitives in `src/components/ui/`)
- **Payments**: Razorpay — keys stored in `app_settings` table, not env vars
- **Email**: Resend (transactional), Nodemailer (SMTP), MSG91 (SMS/WhatsApp)
- **Storage**: Backblaze B2 (S3-compatible) for file uploads
- **PDF**: jsPDF + pdf-lib for invoice/agreement generation
- **E-sign**: Leegality (agreement signing)
- **Deployment**: Vercel with GitHub Actions CI (lint + build)

## Architecture

### Routing

- `src/app/(dashboard)/` — All authenticated pages (sidebar layout)
- `src/app/(auth)/` — Login/signup pages
- `src/app/api/` — API route handlers (server-side only)
- Public routes: `/enquire`, `/pay`, `/verify`, `/feedback`, `/walkin`, `/facility-feedback`

### Data Access Patterns

- **User-scoped**: `createClient()` from `src/lib/supabase/server.ts` — respects RLS, uses cookie session. Use for reads in dashboard pages.
- **Admin/service**: `createAdminClient()` from same file — bypasses RLS, uses service role key. Use in API routes for elevated operations.
- **Webhooks**: Create their own service client inline (no cookies available). See `src/app/api/payments/webhook/route.ts` for the pattern.
- **Current user**: `GET /api/me` returns `{ role, full_name, email, phone }` — client components fetch this for role checks.

### Key Patterns

- **Audit trail**: All mutations must call `logAudit()` from `src/lib/audit.ts` (fire-and-forget, never blocks the main operation).
- **Constants**: Enums, labels, and color maps live in `src/lib/constants.ts` — always use these instead of inline strings. Each entity has a `_STATUSES`, `_STATUS_LABELS`, and `_STATUS_COLORS` triple.
- **Types**: Central type definitions in `src/types/index.ts`. Organised by domain (Location, User, Lead, Proposal, Contract, Voucher, Booking, Procurement, Prepaid, Facility, etc.).
- **Toast notifications**: Use `sonner` (`toast.success()`, `toast.error()`).
- **Zod validation**: API routes validate request bodies with Zod schemas. See `src/app/api/procurement/bills/[id]/route.ts` for the pattern.
- **Currency/dates**: Use `formatCurrency()` and `formatDate()` from `src/lib/utils.ts`.
- **Atomic operations**: Use Supabase RPCs (defined in migrations) for operations that require `FOR UPDATE` row locking — e.g., `redeem_prepaid_credits`, `insert_booking_payment_atomic`. Never do read-then-write for financial state.

### Large Page Architecture (new-booking)

The new-booking page (`src/app/(dashboard)/bookings/new/page.tsx`) is split into memo'd section components under `src/components/bookings/new-booking/`:
- **Controller pattern**: All state and effects live in the page. Computed values are `useMemo`, handlers are `useCallback`.
- **Context**: `BookingFormProvider` / `useBookingForm` (from `booking-form-context.tsx`) shares state across section components without prop-drilling.
- **Sections**: `RoomSelectionSection`, `TimeSelectionSection`, `CustomerDetailsSection`, `FacilitiesSection`, `PaymentSection`, `OutstandingChargesSection`, `BookingSummarySection` — each is `React.memo`'d.

### Razorpay Configuration

Keys are stored in the `app_settings` table (not env vars), fetched at runtime:
- `razorpay_key_id`, `razorpay_key_secret`, `razorpay_enabled`, `razorpay_webhook_secret`

Webhook handler: `src/app/api/payments/webhook/route.ts` — verifies HMAC signature, handles `payment_link.paid` (proposal deposit/pro-rata) and `payment.captured` (booking payments).

### Migrations

Naming: `NNNNN_description.sql` (sequential 5-digit prefix). Every new table must:
1. `ALTER TABLE <name> ENABLE ROW LEVEL SECURITY;`
2. Define at least a `SELECT` policy for `authenticated` role.

Apply locally with `npx supabase db push`.

### Cron Jobs

Defined in `vercel.json`. All cron endpoints are under `src/app/api/cron/`. Times are UTC (add 5:30 for IST). Protected by `CRON_SECRET` header.

| Schedule | Endpoint | Purpose |
|----------|----------|---------|
| 28–31st 21:00 IST | `/api/billing/auto-generate` | Monthly invoice generation |
| Daily 18:30 IST | `/api/cron/contract-expiry` | Contract expiry alerts |
| Daily 06:00 IST | `/api/cron/auto-renew` | Auto-renewal (see `docs/auto-renewal.md`). For contracts with `contracts.auto_renew` on, emails admin and accounts a digest of who needs a person, what is due now and what is coming up; sends nothing when no contract is opted in. Two further stages each have their own switch and act only when `live`: `app_settings.auto_renew_notice_mode` (prepares customer notice drafts and emails the ones a person approved, on their day) and `auto_renew_roll_mode` (creates the next term once the rate notice has gone out). Both default `dry_run`, so by default it contacts no customer and creates nothing. Activating the next term is a person's click (part 4b-2 will automate it). `auto_renew_cron_mode` is `off` / `dry_run` (`live` reads as `dry_run`) |
| Daily 20:30 IST | `/api/digest` | Email digest to admins. Needs the `CRON_SECRET` header (401 otherwise); a signed-in admin may open `?preview=1` in a browser, which never sends |
| Mon 09:30 IST | `/api/cron/consumption-reminder` | Emails each person assigned to a centre (`user_locations`) that has logged no consumption for 14 days, listing those centres with a link to `/procurement/consumption`; sends nothing when every centre has logged. Item history on vendor bills reads these logs. Staff only, never messages a customer. Mode `app_settings.consumption_reminder_mode`: `off` / `dry_run` (default, also when the row is missing: reports who would be emailed, sends nothing) / `live`; `?dry=1` forces a preview. Rules: `src/lib/consumption-reminder.ts` |
| Mon 09:30 IST | `/api/cron/vendor-email-digest` | Vendor email nag digest |
| Daily 09:00 IST | `/api/cron/query-digest` | The only place queries send email — one digest per person (new/replies/overdue/silent); in-app alerts stay real-time |
| Daily 09:30 IST | `/api/cron/vo-renewal` | Chases Virtual Office renewals a person has already started (Start renewal) on the same payment link: reminders at 21/14/7 days, final notice at the end date, grace, lapse + discontinuation drafts; rolls confirmed postpaid-partner cases into their next term; emails an internal digest. Never opens a renewal, never contacts a customer who wasn't sent the first notice, and only looks at cases switched on one by one (`cases.renewal_notices_enabled`). Mode is `app_settings.vo_renewal_cron_mode` (`off` / `dry_run` default / `live`); the URL can only make a run more cautious, never live |
| Daily 10:30 IST | `/api/cron/enquiry-reconcile` | Auto-resolve enquiries: contract active → Converted, lead lost → Not interested, 21 quiet days → No response (only enquiries received after `app_settings.enquiry_auto_resolve_effective_from`) |
| Daily 06:30 IST | `/api/cron/gmail-watch-renew` | Renew Gmail watch (no-ops until Gmail is configured) |
| Daily 10:45 IST | `/api/cron/task-spend-reminders` | Nudges the people a task spend is waiting on, past its quiet period: approval 1 day (admins at 2), past payment to confirm 1, rejected 1, PO to issue 1, bill to add 3 days after the task is resolved, bill to approve 1, bill to pay 1 after its batch date, staff claim to repay 2. Once per stage (dedupe = the notifications row, type `task_spend_reminder`); nothing older than 30 days or before `app_settings.task_spend_reminder_effective_from`. Staff only, in-app + push, never messages a customer or vendor. Mode `task_spend_reminder_mode`: `off` / `dry_run` (default, also when missing: reports, sends nothing) / `live`; `?dry=1` forces a preview. Rules: `src/lib/task-spend-reminders.ts`; the same rules fill the "Stuck right now" list on Facility → Task Spend |
| Daily 10:00 IST | `/api/cron/rent-gap-alert` | In-app + push alert to admin/manager/accounts/sales_rep for each new rent gap that can be raised from Billing → Unbilled → Rent gap (staff only, once per contract-month) |
| Every 10 min | `/api/cron/enquiry-escalation` | An enquiry nobody has called, replied to or noted climbs a ladder on working time (Mon–Sat 9am–7pm IST): at 45 min the person who took it (every sales person when unclaimed), at 90 the other sales people, at 3 h the managers (who also get an email). Only the highest rung reached is sent, once (dedupe = the notifications row, type `enquiry_escalation`). Only enquiries received after `app_settings.enquiry_escalation_effective_from` are chased. Staff only, never messages a customer. Mode `enquiry_escalation_mode` is `off` / `dry_run` (default: reports, sends nothing) / `live`; `?dry=1` forces a preview |
| Daily 08:00 IST | `/api/cron/space-match` | Flags enquiries waiting for space (`parked_enquiries`) that now fit free seats: same centre, a type that fits, enough seats free from their start date for at least a month (`src/lib/space-match.ts`); tells the person who parked it and the lead's owner (in-app + push) once per match; a flagged one that no longer fits goes back to waiting. Also runs at the end of `contract-expiry`. A person still takes it out of Waiting. Staff only, never messages a customer. Mode `space_match_mode`: `off` / `dry_run` (default) / `live`; `?dry=1` forces a preview |
| Daily 09:15 IST | `/api/cron/space-review` | Upkeep of Waiting for space (staff only, never messages a customer): the day a person's look-again date comes, a task "Look again: <name>" goes to the lead's owner (or whoever parked it), once; an enquiry that has waited `app_settings.space_review_days` (60) with no look since gets one in-app + push reminder per owner ("still waiting, or close as no response?"), answered on the Waiting for space list. Mode `space_review_mode`: `off` / `dry_run` (default) / `live`; `?dry=1` forces a preview |
| Every 15 min | `/api/cron/wa-reply-alert` | A customer has waited past the amber (1h) / red (3h) threshold (`src/lib/whatsapp-replies.ts`) on a WhatsApp enquiry someone took on: in-app + push to whoever took it, and red also to admin/manager; once per wait per level (dedupe = the notifications row). Staff only, never messages a customer; `?dry=1` writes nothing |
| Daily 10:15 IST | `/api/cron/voucher-expiry-alert` | A UniFi voucher is capped at one year (`src/lib/voucher-validity.ts`), so on a longer contract it stops before the contract does. In-app + push alert to admin/manager/sales_rep 30 days ahead and again in the last week, per contract; staff then click **Replace** on the contract's Vouchers card (re-issues on the controller). Staff only — revokes, issues and emails nothing |
| Hourly at :07 | `/api/cron/energy-ledger-capture` | Extend each OneGrid-enabled location's energy ledger (`location_energy_readings`) from its last stored row; feeds the Usage baseline |
| Hourly at :14 | `/api/cron/energy-alerts` | Judges each enabled energy alert rule's new 15-minute slots against the usual for that slot (median of the last 30 same-kind days, from `location_energy_readings`) and records/emails staff when a deviation lasts. Episodes, not slots, are notified: one email on open, then only on a worsening step or a 2h/6h/24h reminder, with a daily cap per rule. Runs just after the :07 ledger capture. Emails only when `app_settings.energy_alerts_cron_mode` is `live` AND the rule is Live; default `dry_run` records decisions as `test` and contacts nobody. Staff only; `?dry=1` writes nothing. See `docs/energy-alerts.md` |
| Hourly at :17 | `/api/cron/wifi-ledger-capture` | Copy each UniFi center's Wi-Fi usage (per device and site total) into `wifi_client_hourly` / `wifi_site_hourly` (console keeps ~7 days) and `wifi_client_daily` / `wifi_site_daily` (~90 days) before it ages out; read-only against UniFi, sends nothing |
| Hourly at :32 | `/api/cron/wifi-investigation-capture` | Copy each UniFi center's Wi-Fi sessions (MAC, private IP, start, end), device-to-person assignments and public IP into `wifi_session_log`, `wifi_device_assignments`, `center_public_ip_history` (migration 00744) before the console ages them out. Does nothing until `app_settings.wifi_investigation_enabled` is `true`. Read-only against UniFi; sends nothing. Has a shared time budget, so a first-run back-fill is caught up over several runs |
| Daily 03:30 IST | `/api/cron/wifi-investigation-purge` | Delete Wi-Fi session, closed device-assignment and public-IP records older than 12 months (`wifi_session_log`, `wifi_device_assignments`, `center_public_ip_history`; migration 00744). Never touches `wifi_investigation_log`. Runs whether or not capture is on; sends nothing. See `docs/plans/wifi-device-history-and-lookup.md` |
| Daily 03:00 IST | `/api/cron/customer-value` | Recompute every customer's monthly Value figures and today's score into `customer_value_monthly` / `customer_value_scores` (writes only those two tables; sends nothing) |
| Daily 03:15 IST | `/api/cron/customer-value-margin` | Shadow margin after variable costs per customer-month into `customer_value_margin`, from the stored monthly figures and the cost rates in force; shown beside the score, never changes it (writes only that table; sends nothing) |

Billing generation logic is centralised in `src/lib/billing.ts` — used by both the cron and the manual trigger, and called on contract activation to generate the first statement immediately.

## Business Rules

### Roles and Permissions

`UserRole`: `admin`, `manager`, `sales_rep`, `floor_manager`, `accounts`, `fms`, `office_admin`, `it_manager`, `it_technician`, `coordinator`

| Action | Allowed Roles |
|--------|--------------|
| Approve vendor bills | `admin` only — a `manager` gets a 403 |
| Record payments (vendor bills) | `accounts`, `admin`; `office_admin` **cash/petty cash only** — **only from Finance > Acc Payables**, and only on an approved bill |
| Record payments (customer: invoices, deposits, top-ups, ad-hoc) | `admin`, `accounts` only — `PAYMENT_RECORDING_ROLES` in `src/lib/constants.ts`. Everyone else uses **Report paid**, which routes to accounts to verify against the bank. `office_admin` keeps its existing carve-out for settling a pending deposit top-up. Front-desk **booking** payments are separate and unaffected. |
| Petty cash: give, check and post | `accounts`, `admin` (nobody gives to or checks themselves); past the monthly limit, `admin` approves. Anyone can add their own spends and claims |
| Manage contracts | `admin`, `manager`, `sales_rep` |
| Contract add-ons (add, change) and billing moratorium **requests** | `admin`, `manager`, `sales_rep` (approving a moratorium stays `admin`/`manager`) |
| Contract contacts, KYC document upload, assigning a space | `admin`, `manager`, `sales_rep`, `accounts` |
| People, members, seat occupants and WiFi vouchers on a contract (issue, replace, link, email) | `admin`, `manager`, `sales_rep`, `floor_manager`, `office_admin`, `coordinator`, `it_manager`, `it_technician`. Lists: `src/lib/contract-proposal-roles.ts` |
| Terminate an **active** contract | `admin`, `manager` |
| **Withdraw** a never-activated contract (draft/sent/viewed/accepted → stored as `terminated`) | `admin`, `manager`, `sales_rep` — not renewal drafts (use Cancel Renewal) |
| Facility tickets | `fms`, `admin` |
| Record a vendor service report (unlocks that cycle's invoice) | `admin`, `manager`, `office_admin`, `floor_manager` |
| See AMC contract amounts | everyone except `floor_manager`, who uploads from the AMC list |
| Spend on a task / work order | **Raise:** anyone working on or who reported the ticket (any role). It is a material request (`purchase_requests.facility_issue_id`). **Approve:** `manager`/`admin` under the usual MR limit and budget rules, choosing PO or no PO; **nobody approves their own** (403). A no-PO spend is paid by one of: a vendor bill, company cash on the person's open slip (total capped at the approved amount), or a staff claim repaid by accounts. Closing the ticket never waits for it. See `docs/plans/task-spend.md` |
| `coordinator` scope | Sales + Operations + Procurement (create/edit **own** MRs, view everything, **no approvals**) + day-to-day Facility. **No** Finance, Payroll, Attendance or Admin — sidebar hides them, `isCoordinatorBlockedPath` (`src/lib/restricted-roles.ts`) redirects typed URLs, API role lists refuse writes |
| Raise an AMC breakdown, upload the vendor's breakdown report | `admin`, `manager`, `office_admin`, `floor_manager` |
| Confirm whether the AMC covers a breakdown | `admin`, `manager`, `office_admin` (office_admin only while "not sure"; admin/manager may change an earlier answer) |
| Raise the vendor's repair bill for an AMC breakdown the contract does not cover | `admin`, `manager`, `office_admin`. A standalone bill linked by `vendor_bills.amc_event_id`: no service report, outside the cycle cap and per-cycle ceiling |
| Void billing statements | `admin` only |
| Withdraw an unverified payment report (Report paid) | the reporter, `admin`, `accounts` — only while it is still unverified; `POST /api/queries/payment-reports/[id]/withdraw`; never for booking reports |
| Reverse a customer payment recorded in error | `admin` only — `POST /api/billing-statements/[id]/payment/[paymentId]/reverse` (reason ≥10 chars; refused for gateway/Tally-receipted/TDS-filed/deposit-adjustment payments, accounted or period-locked statements, and proposal/invoice/VO-case statements) |

### Petty cash (cash slips)

`/petty-cash` has **My spends** (tab key `my-cash`; hidden for `accounts` unless they hold company money), **Cash desk** and **Analytics**. There is no other petty cash system and no on/off switch. Plan: `docs/plans/petty-cash-advance-revamp.md`. `accounts`/`admin` give a **slip** (cash, UPI or bank transfer; nobody gives to themselves); past `petty_cash_monthly_budget` it waits for an `admin` (who may be the one that raised it, never the one receiving it) and shows in the top-bar approvals list (`petty_slip` in `src/lib/waiting-for-me.ts`). Money moves only through `pc_create_slip` / `pc_decide_slip` / `pc_hand_slip` (service role, one lock). Lines (`bill` / `payment_proof` / `no_bill` / `return`) live in `petty_cash_slip_lines`, not `petty_cash_entries`. Rules: `src/lib/petty-cash-slips.ts`. Each slip card shows its steps and the next action (`slipLifecycle` in `src/lib/petty-cash-lifecycle.ts`; add any new status there). **Checking:** `accounts`/`admin` accept each line under an accounting head (`petty_cash_heads`; they add heads as needed, hidden never deleted) or reject it with a reason (`pc_review_line`; nobody checks their own). A slip clears once what was given is explained; spending more, or a claim for own money (`kind = claim`, nothing given), becomes `to_repay`. Pay-backs (`pc_pay_back`) count against the monthly limit when paid, and one past it needs `admin` approval (also in the top approvals list, `petty_payback`; never the person owed). Accepted lines are marked posted with a Tally voucher number; nothing is sent to Tally. Bill photos are stored at 1600px / quality 72 (`PC_IMAGE_*`); PDFs are unchanged. **Cash box** (`docs/plans/petty-cash-box-topup.md`, migration `00843`): `petty_cash_box_ledger` holds the running balance (opening ₹1,089), written only by `pc_box_add` — triggers record cash handed out, cash returns once accepted and cash pay-backs (refused with `BOX_SHORT` when the box is short). Only `accounts` request a top-up, only `admin` decides (approvals list, `petty_box`), and `accounts`/`admin` pay it in **Acc Payables → Vendor Payments**, which is also where money owed to staff is now paid; the Cash desk shows it as a negative amount. **Cash paid to vendors** also comes out of the box (migration `00844` triggers: bill payments and their reversal, cash PO advances and their undoing; only the cash handed over, so TDS held back is put back by `00852`), and the box may go negative (warned on the payment screen by `BoxShortWarning` and on the Cash desk, never blocked). Money given but not yet confirmed by the person ("Yes, I received") is marked **Not acknowledged** on the Cash desk (`notAcknowledged`), with **Ask to confirm** (a WhatsApp message staff send themselves); the holder cannot add a line without confirming (`needsReceiptConfirm`; the button reads "Yes, I received ₹X · add line", also on a ticket's "I used company cash"). Submit asks too, only for lines someone else added. Accounts acting on their behalf is not asked. **Spend from box** (migration `00847`): Accounts records money paid straight out of the box as a slip of `kind = box` with one already-accepted line (head required, bill optional, no admin check of the bill). It counts against the monthly limit and past it waits for `admin`, then **I have paid it**. A wrong entry is cancelled with a reason (`pc_cancel_box_spend`), which puts the cash back; refused once posted to Tally. **Closed old books:** `petty_cash_books` / `_entries` / `_requests` / `_approvals` / `_ledger` / `_categories` are legacy data only — never add code that writes them. Read only for past periods (`petty-cash-spend-server.ts`), old ticket spends (`task-spend-server.ts`) and the reversal of an old cash vendor payment (`00597`). A ticket spend paid with company cash is a slip line with `task_spend_pr_id` (migration `00848`), own money uses the ticket claim, and a ticket repayment made in cash comes out of the box. Plan: `docs/plans/petty-cash-cleanup-and-corrections.md`. **Corrections (`00849`, never delete, reason required):** `pc_cancel_slip` cancels a wrongly recorded handover while nothing on it is accepted (cash goes back into the box figure; a UPI/bank transfer is not reversed); `pc_reopen_line` returns an accepted line to "To check" (not once posted to Tally or paid back; reopening a cash return takes it out of the box again); **Count the box** (`pc_box_count`) — a difference found by accounts waits for an admin (`petty_cash_box_counts`), an admin's own applies at once. Nobody corrects their own slip. **History and search (`00850`):** the slips list returns only unfinished work (plus spends not yet in Tally); finished history is read one IST month and 50 rows at a time, and the search box (view `petty_cash_line_search`) covers every month — accounts/admin see all, everyone else only their own. **Reports:** Analytics, the 6:30 pm day book and the weekly digest read accepted slip lines (`petty-cash-spend-server.ts`); the closed old books are added only so past periods still show. Analytics dates a spend by the day the money was given; the emails by the day it was accepted. Only `accounts` gives cash out of the box (Give petty cash, Spend from box, hand over: `canGiveCash`); `admin` approves and checks. The Tally voucher number is entered while approving (and on Spend from box); an approved entry can still be reopened or cancelled, which clears the number (`00857`, audit keeps it). **Large spends (`00854`):** one spend above `petty_cash_line_approval_above` (₹5,000) needs an `admin`/`manager` (never the person) before Accounts can accept it (trigger `pc_line_approval_gate`, RPC `pc_approve_line`); returns and ticket spends are exempt; a direct box spend above it waits for `admin`. **Booking cash (`00855`)** is never part of anyone's spending balance: the collector hands it over on My spends, `accounts`/`admin` confirm it (the box goes up only for cash collected since the box was opened; changing or deleting the payment takes it out again), and **Deposit to bank** lowers the box. Not built yet: reversing a pay-back or top-up, write-offs, automatic reminders. **Cash book (`00853`):** My spends and the Cash desk's **Cash books** show each person's debit (money given, paid back) and credit (spends, returns) with a running balance (`src/lib/petty-cash-ledger.ts`); slips stay underneath. Screen words: Not sent / Not approved yet / Approved / Rejected. A rejected line (`sent_back` in the database) is never edited, removed or resent; **Use again** (`pc_reuse_line`) copies it with its files into a new line, once, so an attachment file is deleted only when no line references it.

### Procurement → Payment Flow (strict separation)

1. **Procurement** (`/procurement/bills/[id]`): Create bills, attach invoices. `admin` approves/rejects — `manager` cannot (`canApproveOrReject` in `src/app/api/procurement/bills/[id]/route.ts` is `role === "admin"`). **No payment recording here.**
2. **Finance > Acc Payables** (`/accounting/vendor-payments/[id]`): `accounts`/`admin`/`office_admin` record payments on approved bills only. Uses `VendorEmailBanner` (`src/components/finance-intelligence/vendor-email-banner.tsx`) to prompt for missing vendor emails.

### Vendor bill deductions (credit notes, discounts, damage recovery)

A **deduction** permanently lowers what we owe a vendor on a bill (defective material, damage to our property, an agreed discount). It is **not** `approved_amount`, which is a payment *hold* (pending delivery, QC hold) and leaves the debt unchanged. Tables `vendor_bill_deductions` + `vendor_bill_deduction_files` (migration `00757`, writes via service role only). Rules and helpers: `src/lib/procurement/bill-deductions.ts` (pure, tested), `bill-deductions-server.ts` (add + approval reset).

- **Who:** the uploader or an approver can **claim** one, with a reason and proof (credit note, photos, estimate), from the new-bill form or the bill page. Only an **admin** decides each claim (accept / accept for less with a note / reject with a note), and only while the bill is `pending`.
- **Approval:** a bill can't be approved while any claim is undecided (`DEDUCTIONS_UNDECIDED`). Approving snapshots the accepted totals into `vendor_bills.deduction_amount` / `deduction_gst` (`00759`); decisions are then locked. A new claim on an approved bill (allowed until the first payment) resets it to `pending` after a confirmation; accepted claims stay accepted.
- **Net payable** = approved base (or `total_amount`) + `gst_amount` − `deduction_amount` − `deduction_gst`. `total_amount` is the amount **before GST**. Use `billPayableCeiling()` (TS) / `vendor_bill_payable_ceiling()` (SQL) — never the inline `approved_amount + gst_amount`. It is applied in record payment, batch payment, payment reversal and PO-advance apply, and shown on the bill page, Acc Payables, Payables and the batch-pay dialog.
- **Credit note awaited:** an accepted deduction without the vendor's credit note file shows a flag; it never blocks approval or payment. The file can be attached in any state.
- **Not netted (still pre-deduction approximations):** the daily digest, procurement dashboard, vendor insights, cash-aging, bills export and the procurement home page. A credit note that arrives *after* payment is recorded only; settling it is a manual refund/advance.
- TDS: the payment dialog pre-fills the base net of accepted deductions when any exist; Accounts can change it.

`vendor_bills`, `vendor_bill_payments` and `vendor_bill_tds` are **server-write only** (migration `00789`): signed-in users can read them, not write them. A new write goes through an API route that checks the role and then uses `createAdminClient()`. `src/lib/__tests__/vendor-bill-server-writes.test.ts` enforces this.

### Price tolerance (goods POs)

Lets the final vendor invoice drift from the PO value without a hard block (migration `00610`). Not offered for AMC/service POs (fixed cycle amounts).

- **Request**: requester picks Firm / ±5% / ±10% (`purchase_requests.tolerance_requested_percent`, max `PRICE_TOLERANCE_MAX_PERCENT` = 10) with a reason.
- **Approval**: whoever approves the request (`admin`/`manager`, same threshold rules as today) accepts or changes it; the final figure is `tolerance_percent` (+ `tolerance_decided_by/at`). Approval stays the only place it is decided.
- **PO**: `purchase_orders.tolerance_percent` is copied from the request at goods-PO creation; never edited at PO time.
- **Bill** (`POST /api/procurement/bills`, logic in `src/lib/procurement/price-tolerance.ts`): firm PO = old hard block. Flexible PO: cumulative invoiced total vs PO value (or received value on a short delivery) — inside the band records `variance_*` and follows the normal path; outside it sets `out_of_tolerance`, requires `tolerance_exception_reason`, is never auto-approved, and the admin must tick `acknowledge_out_of_tolerance` to approve. The low side is only judged for a single invoice on a fully received PO.

### Billing Statement Lifecycle

`draft` → `finalized` → `exported` (→ `voided`)

- Void action (admin only): `POST /api/billing-statements/[id]/void` — blocked if any payments recorded. Marks original as voided, un-links usage charges back to `pending`, creates a fresh draft with `voided_statement_id` back-reference.
- GST tax rates are locked to each contract's `tax_percentage` — never recalculate dynamically.
- `BillingLifecycleStatus` component (`src/components/billing/billing-lifecycle-status.tsx`) renders the 6-step progress indicator on list views.

### Post-checkout extras (walk-in / guest bookings)

An extra found after checkout (overtime, damage, missed F&B) is added as a booking add-on (`added_after_checkout`; contract holders keep the monthly-invoice route). It reopens a **paid** booking with money collected to `pending` for the difference (compare-and-set; waived/complimentary/prepaid bookings keep their status), the old spent payment link is cleared, and the PI statement follows. A booking can have several `booking_gst_tasks` (`kind` main/supplement, `sequence`, own `amount_with_gst`): an unissued task is refreshed to include the extra and **held** (shown as in-flight) until the booking is paid; once accounts issued the invoice, a supplement task is created for the difference. Add-ons are claimed (`gst_task_id`) when an invoice is uploaded; a claimed extra can't be removed. Rules: `src/lib/booking-extras.ts`, `booking-gst-task.ts`. Removing a paid extra leaves the money in place and returns an `overpaid` warning (refund is manual).

### Extras on booking aggregator bookings

The aggregator is billed the room only; the attendee pays extras. Checking out with extras unpaid needs a reason (`unpaid_extras: { reason, note }`, else 409) on single checkout; bulk checkout and Close out refuse. What was left unpaid, and any waive off, is in `booking_extra_dues` (`00816`, server-write only). **Admin and manager waive off**; others only ask. An unpaid booking stays under **Payment pending** on the bookings list until paid or waived off. Money waived off is never invoiced. Rules: `src/lib/aggregator-booking.ts`.

### Usage Invoices (contract/month grouped)

Usage is never auto-generated — only rent is. Engine: `src/lib/usage-billing.ts`; API under `/api/usage-billing/` (`unbilled`, `prepare`, `send`, `cancel`; admin/manager/accounts).

- Sources: `usage_charges` (includes every booking charge), `service_usage_records` (print), `facility_usage_records`. **Bookings are never billed directly** — their charge is already a `usage_charges` row (posted at booking, or at checkout for quota rooms); billing the booking too would double-bill.
- One invoice per contract per month; never spans months. Current month can't be sent. A month locked in accounting can't be sent. A late charge for an already-invoiced month gets its own invoice (`00565` relaxes the one-per-month unique index for `usage` only).
- Held and within-quota charges never bill; charges older than `USAGE_CHARGE_REVIEW_REQUIRED_AFTER_DAYS` need "Bill anyway" (`reviewed_at`) first. Ended contracts still bill.
- `prepare` → `create_usage_invoice` RPC (`00564`) locks and links charges to a draft in one transaction and refuses if anything changed (`USAGE_INVOICE_STALE`). Preview with the existing `preview-send` / `proforma-pdf?preview=1` routes. `send` finalizes and dispatches by `contracts.billing_mode`; if it fails before anything irreversible (payment link, GST number, sent), the draft is discarded and charges return to the list. `cancel` discards and releases.
- Discard and void must release all three charge tables, including `facility_usage_records.billing_statement_id`.

### Ad-hoc invoices on a live contract

A live contract (`active`, or `renewal_in_progress` before its end date — `isContractOperational`) captures all of the customer's financial activity, so `POST /api/invoices` ties a lead's ad-hoc invoice to it at creation (`src/lib/adhoc-contract-attach.ts`): one live contract attaches by itself, several make the form require a pick (`contract_id`, server returns 400 otherwise), none leaves it on the ad-hoc page only. Case-raised invoices have no lead and are untouched. The automatic purpose is always `other` (visibility only) — only a hand-set `prorata_first_invoice` can open the activation gate. The contract card's dropdown can re-tag an invoice as **Security deposit** (for deposits that slipped through before the creation gate): it asks first, only a paid invoice with no GST can be credited to the customer's deposit pool (taxed/unpaid ones show a warning and are refused), and switching away takes the credit back out. Invoices raised before this rule: `node scripts/backfill-adhoc-contract-attach.mjs` (lists by default, `--apply` writes; skips customers with several live contracts).

### Proposal → Contract Flow (strictly enforced)

**Responsibility split:**
- **Proposal**: security deposit + pro-rata (first partial month) collection
- **Contract**: all monthly recurring billing once active

**Key rules:**
- Deposit link and pro-rata invoice link are **always separate Razorpay links**
- `POST /api/proposals/[id]/send-invoice` always creates a **fresh** link — never reuses `proposal.razorpay_payment_link_url`
- Deposit paid → webhook auto-accepts proposal (`status → accepted`)
- Pro-rata paid → `payment_status → paid`
- The pro-rata invoice goes out **in parallel** with the deposit: it needs the deposit to have been *requested* (single request sent, or at least one live part), not received. Receipt is still required for contract activation.

**Contract activation gate (hard — do not bypass):**
1. `proposal_id` is set
2. Linked proposal `payment_status = 'paid'`
3. If `security_deposit_months > 0`: `deposit_payment_status = 'paid'`
- **Renewal exception**: contracts with `deposit_carried_from` bypass the gate
- Admin bypass: include `payment_override_reason` in PATCH body (logged to audit)
- **Part-paid deposit (>50%)**: when the deposit is being collected in parts and **more than 50% of the adjusted required amount has actually been received** (`src/lib/deposit-activation.ts`), the deposit leg of the gate is satisfied with a warning: the PATCH must carry `acknowledge_partial_deposit: true` (else 409 `PARTIAL_DEPOSIT_ACK_REQUIRED`), the contract claims the proposal's deposit and snapshots it as `pending` with a note, and when the last part is paid `syncContractDepositFromParts` flips the contract's deposit to paid. The pro-rata / first invoice is still required, and the monthly GST invoice (`send-invoice`) follows the same >50% rule. Any role that can activate may do this. Exactly 50% is not enough. Both the proposal and the contract show a "deposit pending" warning until the balance is in.

### Booking PI (optional proforma invoice for a walk-in/guest booking)

Staff can send a PI with the booking's Razorpay link (Collect Payment → **Send PI + link**; `GET /api/bookings/[id]/pi` previews the PDF and sends nothing, `POST` emails it). It is optional: paying at the counter is unchanged.

- Sending creates a billing statement owned by the booking (`created_via = booking_pi`, due **PI date + 7 days**) so it lists in Receivables as **Booking PI**. It shares the booking's link and is kept in step by `syncBookingPiStatement` (`src/lib/booking-pi-statement-server.ts`): payments (link, counter, accounts' verification), add-ons and rate edits, waive/complimentary all re-sync it; cancel or no-show voids it and cancels the link (a part-paid one is left, with a note, for an offline refund).
- **One Tally handoff: the booking's own task** (after checkout, once paid). The statement never reaches the Tally Inbox (`handleStatementPaid` skips it). Recording a payment on it, sending it, or raising its GST invoice from Receivables is refused with a pointer to the booking.
- Only **admin and accounts** can mark a reported manual payment paid (`PATCH /api/booking-payments/[id]`). Payments by link are marked paid by the Razorpay webhook with no action.
- **Follow-ups:** the daily payment-reminder cron chases these in its second pass (`booking_pi` in `src/lib/receivable-fetch.ts`), on the **soft ladder** (friendly → gentle → firm, accounts CC'd, never management), from the due date. It sends only if the customer received the PI, a balance remains and the booking still owes it. The reminder reuses the booking's link and never makes a replacement (that would take a payment the booking never sees); a dead link goes without a Pay button. **Remind** on the Receivables row uses `/api/accounting/receivables/booking_pi/[id]/reminder`.

### Staged security deposit (parts)

Sales can take a proposal's deposit in parts (e.g. ₹20k of ₹60k now). **Activation is unchanged — the deposit must still be paid in full.** Ships dark: `app_settings.deposit_instalments_enabled` (`false` by default); `deposit_min_first_part_percent` (default 25) is the smallest first part without a manager.

- Each ask is a row in `proposal_deposit_instalments` (`00649`) with its **own fresh Razorpay link** for exactly that amount, **several asks can be open at once** (`00665` dropped the one-open index; what may still be asked is the part neither paid nor already requested). Each open part is its own Receivables line for that part's amount (the whole deposit shows in the line's label), has its own **Report paid** (on the proposal and in Receivables), and accounts record a reported part against the matching open part when verifying. Admin / manager / sales rep may ask (`POST /api/proposals/[id]/deposit-instalments`); a first part below the minimum needs an admin/manager override with a reason; recording a bank payment against a part stays admin/accounts only.
- The proposal's completed-deposit fields (`deposit_payment_status = paid`, amount, reference, medium, received-at) are written **only when parts paid ≥ required** (`_rollup_proposal_deposit`). Anything that needs *cash received* must read the instalments; anything that means "complete" keeps reading the proposal. The first paid part accepts the proposal and locks its terms.
- All money changes go through RPCs (service role only): `request_deposit_instalment`, `record_deposit_instalment_paid`, `record_deposit_payment_for_link` (webhook; also records a late payment on the original full-deposit link once parts exist), `cancel_deposit_instalment`.
- Once any part is asked for or paid, the single-deposit paths stand down (`hasLiveInstalments`): `deposit-link`, `deposit-payment`, `deposit-payment-link`, `accept` and `revise` refuse or skip.
- Rules and figures: `src/lib/deposit-instalments.ts` (Required / Requested / Paid / Awaiting / Not yet asked / Balance).
- **Customer messages** (`src/lib/deposit-instalment-email*.ts`): creating a part messages nobody; staff send it with **Email customer** (`POST …/[instalmentId]/send`, `{preview:true}` sends nothing; `{mode:"download"}` returns the details for a **Download PDF** to share by hand and logs it as a manual send). Every email shows total required, paid so far, this part, balance after. A "payment received" email goes out automatically when a part is paid (manual record and webhook), once per part. **Email only** — WhatsApp/SMS keep the single-amount wording until an MSG91 template with breakup fields is approved.
- **Accounts**: the Tally Inbox lists one row and takes one Tally receipt **per part received** (`kind: "part"` on `/api/accounting/inbox/deposits`, "Part N of M · received now · received to date · balance · Final"); a proposal with paid parts is excluded from the single-deposit rows so nothing is booked twice. Settlement recon stamps each part by its own payment id. The daily collections digest reports each part on the day it arrives. Receivables show received vs. total with the open part's link; the automatic reminder ladder skips these proposals (it would chase the whole amount). Not yet done: payment-report tie to a specific part.
- **Walk-away refund** (`00650`, `src/lib/deposit-refund.ts`): a customer who paid some parts and walks away is refunded **in full** (no retain). Manager / sales rep / admin request it from the proposal; **admin approves every refund** whatever the amount; accounts/admin pay it from Acc Payables (`/api/deposit-refunds/[id]/{approve,reject,pay}`); paying closes the proposal as `rejected` with "Customer withdrew — deposit refunded (UTR …)". Only while the deposit is still partly paid with no open ask and no contract — a complete deposit or a contract uses the contract exit flow. A live refund blocks new part requests.

### Contract Lifecycle

Lead → Proposal (deposit + pro-rata) → Contract activation → Monthly billing → Renewal / Extension / Cancellation.

Cancellation has side effects (WiFi voucher revocation, usage charge settlement) that must be handled atomically.

### Contract Extension (short validity gaps — do not confuse with Renewal)

`POST /api/contracts/[id]/extend` — pushes an **active** contract's `end_date` forward by 1–60 days without changing rate, tenure, or terms. For short gaps only (e.g. a few days before renewal paperwork is signed); a new contract term still goes through Renewal.

**Hard rules (do not bypass):**
- 60-day cap is a **lifetime total per contract**, tracked in `contracts.days_extended` — not per single extension call.
- Blocked if contract status is `renewal_in_progress` (the parent's `end_date` is load-bearing for the renewal's split-billing logic in `computeRenewalSplitRentSegments`, `src/lib/billing.ts`).
- Blocked once `end_date` has already lapsed (`today > end_date`), even if the daily `contract-expiry` cron hasn't flipped status to `expired` yet — Extension is proactive only. A lapsed contract needs a fresh term via Renewal, not retroactive billing.
- No approval workflow — direct action by `admin`/`manager`/`sales_rep`, same roles as Renewal. A reason is required and logged to `audit_trail` (`action: "contract_extended"`).
- No new billing logic — billing already prorates by day and pools contracts by `end_date`, so extension just needs the date pushed forward.

### Procurement Admin Rollback & Closed-Chain Lock

Every procurement step can be undone — **admin only, one step back at a time, reason required (≥10 chars), audit action `rollback`**. The menu is **Correct** on the bill, PO and visit/challan/consumption screens. Each rollback is refused while a *later* step still stands (e.g. reverse payments → un-approve → withdraw bill → un-order PO → cancel the MR's POs → revoke the MR's approval), and the error says which to undo first. Rules and helpers: `src/lib/procurement/admin-rollback.ts` (role + reason), `admin-rollback-server.ts` (route guard). Financial reversals are atomic RPCs (service role only); voids are **soft** (row kept, flagged) so history survives. Readers of payments / TDS / bills must ignore reversed/withdrawn rows — use `DEAD_BILL_STATUSES_FILTER` (`src/lib/constants.ts`) for bills.

**Closed-chain lock** (`src/lib/procurement/chain-lock.ts`). A *chain* is an MR with its POs and bills (else a PO + bills, else a standalone bill). It is **complete** when the MR is fully ordered, goods are received (AMC: contract ended), every PO has a live bill, all live bills are approved and paid in full, and all TDS is on a challan. **Closed is computed, never stored.** Corrections lock **7 days after the last step** (`CHAIN_LOCK_DELAY_DAYS`); routes that correct or edit money return **423 `chain_locked`** (`chainLockedResponse`). **Cut-off:** only chains that completed on/after `app_settings.procurement_chain_lock_effective_from` (set to the migration's apply time) ever lock; older chains stay correctable, and if the setting is missing nothing locks. Only an admin can **reopen** (`POST /api/procurement/chain-reopen`: type the MR/PO/bill number + reason); that is stored in `procurement_chain_reopens`, restarts the 7-day window, and the cycle re-closes by itself once complete again. Viewing, queries and attachments are never locked. Adding a new route that corrects a bill/PO/MR? Call `chainLockedResponse` first.

## Environment Variables

Required in `.env.local` (and Vercel project settings):

```
NEXT_PUBLIC_SUPABASE_URL
NEXT_PUBLIC_SUPABASE_ANON_KEY
SUPABASE_SERVICE_ROLE_KEY
NEXT_PUBLIC_APP_URL / APP_URL
CRON_SECRET
RESEND_API_KEY
SMTP_HOST / SMTP_PORT / SMTP_USER / SMTP_PASS
MSG91_AUTH_KEY / MSG91_WHATSAPP_SENDER / MSG91_SMS_*
B2_KEY_ID / B2_APPLICATION_KEY / B2_BUCKET / B2_ENDPOINT
LEEGALITY_API_KEY / LEEGALITY_API_URL / LEEGALITY_PROFILE_ID / LEEGALITY_PRIVATE_SALT
BACKUP_DB_HOST / BACKUP_DB_NAME / BACKUP_DB_USER / BACKUP_DB_PASSWORD / BACKUP_DB_PORT
ASSET_CREDENTIALS_ENCRYPTION_KEY   # encrypts facility_asset_credentials.password_encrypted; generate with `openssl rand -hex 32`
```

Razorpay keys are stored in the `app_settings` DB table, not env vars.

**Not currently set anywhere** (the Gmail inbound pipeline has never run in any
environment — see `docs/gmail-intake.md` before setting them):

```
GMAIL_CLIENT_ID / GMAIL_CLIENT_SECRET / GMAIL_REFRESH_TOKEN
GMAIL_WATCH_EMAIL / GMAIL_PUBSUB_TOPIC
GMAIL_PUBSUB_AUDIENCE / GMAIL_PUBSUB_SA_EMAIL
```

---

## Staging — Develop Against This, Not Production

There are **two** Supabase projects. Local dev and every Vercel Preview should
point at staging; production credentials belong only to the production Vercel
deployment.

| | Project ref | What's in it |
|---|---|---|
| **Staging** | `vmxugqfglajqpskazpdc` | Fake seed data — safe to click anything |
| **Production** | `zlbvadtajetylacxevsm` | Real customers. Never a development target. |

**How to tell which one you're on, at a glance:** every non-production
environment renders an amber `🧪 STAGING — this is test data` banner across the
top of every page (`src/components/shared/environment-banner.tsx`). It keys on
the production project ref and fails *visible* — an unrecognised or misconfigured
Supabase URL still shows the banner, so a bad env var reads as a warning rather
than passing for production.

**If you do not see that banner, stop.** You are pointed at real customer data,
and nothing you are about to click is safe.

### Setting it up

1. Ask Vinit for the staging credentials — Supabase URL, anon key, service role
   key. They are never committed; `.env.example` documents shape only.
2. Point your `.env.local` at the **staging** project for day-to-day work.
3. Seed it (idempotent, safe to re-run):

   ```bash
   node scripts/seed-staging.mjs
   ```

   It reads `.env.staging.local` — deliberately a **different file** from
   `.env.local`, so the seeder can never be pointed at production by picking up
   the wrong env. It also refuses to run if the target project ref matches
   production's. `scripts/seed-facility-demo.mjs` and
   `scripts/seed-staging-queries.mjs` add module-specific fixtures. `scripts/seed-staging-enquiry-flow.mjs`
   seeds the WhatsApp enquiry, complaint and request screens; everything it creates is marked as test
   data and removed with `--clear`.

Seed data uses reserved-fake addresses (`@example.com`) and obviously fake phone
numbers, so even a bug that triggers a live send against it reaches nobody real.

### Preview deployments — test the branch before the PR reaches review

`main` deploys to production. **Every other branch deploys to a Vercel Preview**,
and Preview is scoped to the staging database — so pushing a branch gives you a
real, deployed copy of your change running against safe data, before anyone is
asked to review it.

**Staging is a database, not a copy of the app.** There is no staging branch and
no shared staging site to deploy over or keep in sync:

- Each branch gets **its own** preview URL. Pushing yours affects nobody else's,
  and previews are disposable — after a merge they are just stale history, with
  nothing to clean up or sync back.
- The **staging database is the one shared piece**. Anyone can seed it, edit it
  or apply a migration to it, and everyone else's previews see that. It holds
  test data by design; when it gets messy, re-seed it.
- **Production is reached only by merging to `main`**, which only Vinit does.
  Nothing a branch or a preview does can touch it.

So pushing branches and previews needs no approval — the approval gate is the
merge, and it hasn't moved.

The one way staging and production genuinely drift is **migrations**: a
migration applied to one and not the other leaves previews testing a schema
production doesn't have, or the reverse. Whenever you apply one, apply it to
both. Staging is yours to apply; production is Vinit's.

The intended loop:

1. Push the branch. Vercel builds a preview automatically.
2. If the change has a migration, apply it to **staging** first (`npx supabase
   db push` against the staging project) or the preview will run against a
   schema that doesn't have it yet — a feature can look "shipped" while being
   impossible to exercise anywhere.
3. Open the preview URL and click through the actual change.
4. Open the PR with the preview link and a screenshot showing the change.

**Check the banner every single time you open a preview.** The amber `🧪 STAGING`
strip is the only thing that tells you which database that deployment is talking
to. It is not decoration — it is the check:

- **Banner present** → the preview is on staging. Click freely.
- **Banner absent** → that deployment is on **production**. Stop, don't click
  anything that writes, and say so — either the Preview environment variables
  are wrong or they were never set.

Production migrations are Vinit's; staging migrations are not, so don't wait on
him to be able to test your own schema change.

#### One-time setup (Vinit) — the above assumes this is done

If a preview shows no banner, this is why. In Vercel → project `twv-crm` →
Settings → Environment Variables, the **Preview** scope of
`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY` and
`SUPABASE_SERVICE_ROLE_KEY` must hold the **staging** values, with Production
scope left on production.

Two related settings matter as much:

- **Outbound keys must be dead in Preview.** Razorpay follows the database
  (`app_settings`), so it is safe automatically — but `RESEND_API_KEY`,
  `MSG91_*` and `SMTP_*` are project env vars. Give them dummy Preview-scoped
  values, or a preview can send real email and SMS. Crons are production-only
  (`vercel.json`), so previews never fire them.
- **Preview URLs are SSO-protected.** Anyone expected to test a preview needs
  Vercel team membership, or the link just redirects to `vercel.com/login`.
  Member/Developer is enough; Owner is not required and shouldn't be given.

Staging Supabase access is per-person and separate from production. Grant the
staging project only — production stays with Vinit.

### What this means for verification

"Tested locally" means **tested against staging, through the browser** — either
a local dev server pointed at staging, or the branch's own preview deployment.
Driving the real UI is the verification the checklists below ask for. A
hand-rolled `fetch()` or `curl` against an API route is not a substitute — see
"Critical Rules → NEVER" for why that shortcut once emailed 20 real customers.

State which one you used in the PR, and say plainly when something could not be
exercised. "The migration isn't on staging yet, so the add/reveal flow is
unverified" is worth more to a reviewer than a confident sentence that turns out
to describe what the code was meant to do rather than what was observed.

Staging is exactly what makes clicking through freely safe. Use it.

## Module Map

| Menu | Route prefix | Purpose |
|------|-------------|---------|
| Dashboard | `/dashboard` | KPIs, charts, alerts |
| Sales | `/leads`, `/proposals`, `/pipeline` | Lead-to-contract |
| Finance > Billing | `/billing` | Client invoices, receivables |
| Finance > Acc Payables | `/accounting?tab=vendor-payments` | Vendor bill payments |
| Finance > Contracts | `/contracts` | Active contract management |
| Finance > TDS | `/accounting/tds` | TDS deductions, challans, Form 26Q |
| Procurement | `/procurement/*` | Material requests → POs → vendor bills → delivery |
| Facility | `/facility` | Maintenance tickets, cleaning |
| Operations | `/bookings`, `/vouchers`, `/headcount` | Day-to-day space ops |
| Spaces | `/spaces` | Seat occupancy, floor canvas |
| Admin | `/admin/*` | Users, settings, locations |

---

## Workflow Checklists

### Before starting

- Read the relevant ticket / spec. If unclear, ask.
- If another Claude Code session might be active in this repo right now, use a worktree instead of the shared working directory — see "Critical Rules → ALWAYS".
- `git checkout main && git pull`
- `git checkout -b <type>/<short-description>` (types: `feat`, `fix`, `chore`, `refactor`, `docs`)
- Run `npm install` if `package.json` or lockfile changed.
- Skim existing code in the area you're about to touch — understand patterns before adding to them.

### During the task

- Make small, focused commits with conventional commit messages (see Git & PR Workflow below).
- If the scope grows beyond the original ticket, stop and ask before continuing.
- Write tests alongside the code, not after.

### Before committing

- [ ] `npm run lint` passes
- [ ] `npm run build` succeeds
- [ ] Manually tested the full user flow **against staging, in a browser** — with the amber STAGING banner visible on screen (see "Staging" above)
- [ ] No `console.log` debug statements left behind
- [ ] No commented-out code
- [ ] No secrets in the diff (`git diff` and look)
- [ ] `git status` — no `??` untracked files that belong to this feature. Untracked files are served by the local dev server but **never deployed by Vercel** — they will 404 in production.

### Before merging

- [ ] PR description explains why, not just what
- [ ] Migration rollback noted (if applicable)
- [ ] Tested on staging (for anything touching auth, payments, or data) — see "Staging" above for how
- [ ] Reviewed by at least one other person (once team is in place)

---

## Warnings Are Never Dead Ends

Added 2026-11-12. Any warning, flag, chip or blocked-action message shown to a user must also give the **path to fix it**, so the user never has to work out what to do next and the warning clears once they have done it.

- **Link or button right at the warning** to the exact place the fix is made (the page, dialog or action), named in plain words: "Record the delivery challan", not just "Delivery challan missing".
- **Say what is wrong and what clears it** (which field, which document, which step first). If a prerequisite comes first ("mark the PO as ordered, then record the delivery"), say so in the same line.
- **The warning disappears by itself once fixed** — it is derived from the data, never a dismissable note someone has to remember to clear. A flag stays visible until the underlying thing is done (e.g. an asset invoice missing stays flagged until it is uploaded).
- **Do not show a warning that cannot be acted on.** If the user has no way to fix it on that screen or anywhere else, either build the path or do not show it; if a gap remains, say so in the PR so it is picked up, rather than shipping a dead end.
- **Warn, don't block, unless told otherwise.** Prefer a visible warning with a way forward over a hard stop; blocks are only for the strictly enforced rules written elsewhere in this file.
- A list row or chip that only summarises (e.g. a register chip) may leave the fix to the detail page, but that page must carry the full link/button.

Applied first to the AMC warnings (item not received, delivery challan, asset details, line not an asset) in `src/lib/procurement/amc-received.ts` and the AMC contract page.

---

## Code Conventions

- **TypeScript strict mode.** No `any` without a comment explaining why.
- **Server Components by default.** Add `"use client"` only when you need interactivity, hooks, or browser APIs.
- **Server Actions for mutations from the client.** Validate inputs with Zod.
- **No prop drilling beyond 2 levels** — use composition or context.
- **File naming**: `kebab-case.ts` for files, `PascalCase` for components.
- **Imports**: absolute imports via `@/` alias. No relative imports beyond `./` and `../`.
- **Error handling**: never swallow errors silently. Either handle, log (without PII), or rethrow.
- **Comments**: explain *why*, not *what*. Code should be self-documenting for the what.

---

## Database & Migrations (Supabase)

- All schema changes go through migrations. Never edit schema via the Supabase dashboard in production.
- Migration files live in `/supabase/migrations/`. Naming: `NNNNN_description.sql` (sequential 5-digit prefix, matching existing convention).
- **Pick the number against every branch, not just `main`.** `schema_migrations` keys on the prefix alone, so if two files share a number `db push` records the first and silently skips the rest — no error, the columns just never exist. `main` is not the source of truth here: people run `db push` from feature branches, so production is routinely ahead of `main`. CI runs `.github/scripts/check-migration-numbers.mjs`, which compares what your branch introduces against `main` and every remote branch; run it locally with `node .github/scripts/check-migration-numbers.mjs` before pushing. Re-check right before merging — the number can be taken while your PR is open.
- Test migrations locally first: `npx supabase db push` against your local instance.
- RLS is mandatory on every table containing user data. Default policy: deny all, then allow specific.
- A new `SECURITY DEFINER` function skips RLS, and Supabase lets `anon` and `authenticated` execute every new function. In the same migration, `REVOKE ALL ON FUNCTION <name>(<args>) FROM PUBLIC, anon, authenticated;` and call it with `createAdminClient()` after checking the caller in the route. If signed-in users must call it directly, revoke `PUBLIC, anon` and check `auth.uid()` inside; never trust a user id passed as an argument. A changed argument list creates a new function with the open defaults, so revoke again.
- Reversible migrations where possible — include a rollback path in the PR description for destructive changes.
- Never query Supabase from client components with the anon key without RLS — RLS is your only protection on the wire.

---

## Security & Secrets

- All secrets live in environment variables, documented in `.env.example` (with placeholder values, no real keys).
- Service role key: server-side only. Never expose to the browser.
- Webhook endpoints: verify signatures before processing.
- User input: validate server-side with Zod, even if the client also validates.
- External APIs: rate-limit and timeout. Never trust third-party response shapes — validate them.
- Auth checks: verify session in every API Route Handler that touches user data. Do not rely on middleware alone.

---

## Git & PR Workflow

### Commit format (conventional commits)

```
feat: add credential vault export endpoint
fix: handle expired session in dashboard loader
chore: bump next to 14.2.5
refactor: extract billing helpers to lib/billing
docs: update env var list in README
```

### Branches

- `main` — always deployable, protected
- `feat/*`, `fix/*`, `chore/*` — short-lived feature branches
- Delete branches after merge

### PR description template

```
## What
Brief summary of the change.

## Why
The reason for the change — link to issue / customer report / context.

## How to test
Steps to verify the change works.

## Migration / rollback notes
(If schema changes or destructive operations)

## Screenshots / screen recordings
(For UI changes. Capture them against staging with the amber STAGING banner
visible in frame — that is the reviewer's proof of which database the change
was exercised against.)
```

Keep PRs small. If it's bigger than ~400 lines of diff, consider splitting.

### Deployment

- Production deploys happen via merge to `main` after PR approval.
- Feature flags for risky launches — ship dark, enable for a small cohort, then expand.
- Rollback: Vercel "Promote previous deployment" is one click. Supabase migrations need explicit rollback SQL.

### Staging workflow (contributors)

1. Branch from `main`: `feat/<short-description>`.
2. Open a PR **into `staging`**. It needs only passing CI, no approval; merge it yourself.
3. Test on the staging site (amber STAGING banner visible, staging Supabase only).
4. Once it works, open a PR from the **same feature branch into `main`**. That PR needs the owner's review and approval.

Never merge `staging` into `main` wholesale: it can carry other people's untested changes past review. `staging` is reset to `main` periodically by the owner.

---

## When in Doubt

- **Ask.** A 30-second clarifying question is cheaper than a 3-hour rebuild.
- **Read the code.** The pattern probably already exists.
- **Smaller PR.** When in doubt about scope, ship less.
- **Don't guess on security.** If you're unsure whether something is safe to expose, assume it isn't and ask.

## Skill routing

When the user's request matches an available skill, invoke it via the Skill tool. When in doubt, invoke the skill.

Key routing rules:
- Product ideas/brainstorming → invoke /office-hours
- Strategy/scope → invoke /plan-ceo-review
- Architecture → invoke /plan-eng-review
- Design system/plan review → invoke /design-consultation or /plan-design-review
- Full review pipeline → invoke /autoplan
- Bugs/errors → invoke /investigate
- QA/testing site behavior → invoke /qa or /qa-only
- Code review/diff check → invoke /review
- Visual polish → invoke /design-review
- Ship/deploy/PR → invoke /ship or /land-and-deploy
- Save progress → invoke /context-save
- Resume context → invoke /context-restore
