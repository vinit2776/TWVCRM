# AMC step 3: vendor QR uploads and reminders

Stacked on step 2 (PR 1515, `docs/plans/amc-todo-single-upload.md`).

- **Vendor uploads to check**: files a vendor sends through an asset's QR page were saved and shown nowhere. They now appear at the top of the To do tab. Staff **Accept as report** (pick the contract covering the asset and the visit date, default the upload day), which records a visit with that file through the same code as the upload form (`recordVisitReport`), or **Reject** (file kept, nobody notified). Roles: those who may file a service report. Accept claims the upload first so two people cannot both record it.
- **Reminders**: `GET /api/cron/amc-reminders`, daily 11:00 IST. Report due in 7 days, report overdue (again at 14 days), a filed report with no invoice after 3 days, a vendor upload waiting a day. Office admin (else manager and admin), in-app notification and push, never a vendor or customer. Each rung once per cycle (dedupe on the notifications row).
- **Off until switched on**: `app_settings.amc_reminder_mode` off / dry_run (default) / live; live also needs `amc_reminder_effective_from`. `?dry=1` previews.
- **Migration 00823** adds review columns to `amc_event_attachments`. Existing vendor uploads become pending; staff clear old ones with Reject.

Not built: a push when a vendor uploads (the QR route is public, so a push per upload could be spammed).
