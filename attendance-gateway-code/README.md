# Attendance Gateway

Employee attendance for The WorkVilla: biometric-device punches, self-service
punch in/out, leave / permission / correction / overtime / field-trip workflows,
and admin reporting.

It is a **satellite** of the TWV CRM, not part of it. It lives in this repo as a
subdirectory for convenience, but at runtime it shares nothing with the CRM:

| | CRM | Attendance Gateway |
|---|---|---|
| Runtime | Next.js 16 / React | Plain Node `http`, no framework, no build step |
| Database | Supabase (PostgreSQL) | Turso / libSQL (SQLite) |
| Auth | Supabase Auth | Own `users` table, scrypt hashes, DB-backed sessions |
| Vercel project | `twv-crm` | `twv-attendance` |
| Domain | twv-crm.vercel.app | attendance.theworkvilla.com |

There is deliberately **no shared user base, session, or database** between the
two. The CRM's only reference to this app is an outbound link in the sidebar.

## Architecture

- **[server.js](server.js)** — the whole app: router, HTML rendering (template
  strings), auth, and every route. Exports a handler; the standalone HTTP
  listener only starts under `require.main === module`.
- **[attendance-logic.js](attendance-logic.js)** — pure attendance computation
  (shift matching, half-day/late rules, breaks, holidays, leave). The only part
  with unit tests, in [test/](test/).
- **[employment.js](employment.js)** — who counts as an employee and when: last
  working day, coming back, and what may be deleted. See "Removing an employee".
- **[i18n.js](i18n.js)** — English and Tamil strings, chosen per employee.
- **[request-notes.js](request-notes.js)** — rules shared by every
  apply/approve flow: the employee's reason and the manager's note are required,
  and a rejected request can be filed again (`previous_request_id` links the
  attempts into one thread).
- **[certificate-check.js](certificate-check.js)** — optional Claude check of a
  Sick Leave medical certificate (name, dates, signature against the request).
  Advice for the manager only; off unless the `CERTIFICATE_CHECK` setting is on,
  and it needs `ANTHROPIC_API_KEY`. Turning it on sends the certificate image to
  Anthropic's API. The check runs after the employee's form is saved
  (`waitUntil`), so they never wait for it.
- **[certificate-retention.js](certificate-retention.js)** — certificate images are
  deleted 30 days after the leave is approved or rejected (run with the daily
  `/internal/auto-checkout` cron). The check result and the manager's note stay.
- **[file-viewer.js](file-viewer.js)** — opens certificates, trip photos and
  employee documents on top of the page, with a close button. PDFs are drawn by
  PDF.js, served from `public/pdfjs-<version>/` (legacy build of `pdfjs-dist`,
  `.mjs` renamed to `.js`). To upgrade, add the new folder and change `PDFJS_PATH`.
- **[api/index.js](api/index.js)** — Vercel entry point. `vercel.json` rewrites
  every path here, so the router in `server.js` runs unchanged.
- **[relay/](relay/)** — office-LAN proxy for the biometric device. See below.

The schema is created and migrated in code at boot (`init()` in `server.js`),
not through migration files — `CREATE TABLE IF NOT EXISTS` plus idempotent
`ALTER TABLE`s, memoized so each serverless cold start runs it at most once.

## Removing an employee

Employee Registration → **Remove** (rules in `employment.js`):

- **They left the company** (admin or manager, never yourself): sets a last working
  day, past, today or later. It still counts as a working day. Afterwards their login
  is refused, they are off the dashboard, daily reports and alerts, and every later day
  is "Not employed" whatever the device records. Their records stay, and they stay in
  the reports of the months they worked. Whoever reports to them moves to the person
  chosen, and leave, permission and overtime still waiting for a later day are
  cancelled; corrections and field trips are left for a manager. That part is done by
  `settleLeavers()`, on the 5-minute auto punch-out schedule.
- **Bring back** (the Left tab) keeps the ID and records. The days between are stored in
  `employees.away_periods` and never count as absent.
- **They were added by mistake** (main admin only): deletes the profile and login for
  good. Refused if they have any punch, request or document, if someone reports to
  them, or if they acted as a manager. The Activity Log is kept, under
  `EMP-0xx (deleted)`, so it can't be read as the history of whoever gets that ID next.
- Fingerprints are not removed from the device: delete them there, then clear the PIN
  on Device PINs.

## The biometric device

A ZKTeco K40 Pro pushes attendance logs over the ADMS protocol to `/iclock/*`.
Its firmware only speaks plain HTTP to a bare IP, so it cannot reach an HTTPS
domain directly. [relay/relay.js](relay/relay.js) runs as an always-on service on
an office Windows machine, accepts the device's local pushes and forwards them to
the cloud over HTTPS.

The relay is stateless. It passes the cloud's response straight back, so the
device only clears a log once the cloud has accepted it — if the internet is
down, nothing is lost and the device retries. Setup: [relay/README.md](relay/README.md).

The device checks in every 15 minutes (the handshake's `Delay`); punches are
uploaded on their own schedule, not on that check-in. If the office PC or internet
is down, the app notices after 35 minutes without hearing from the device
(`device_status`): admins get a dashboard warning, the
19:00 auto-checkout is held, and once the device is back the app queues a
`DATA QUERY ATTLOG` command (`device_commands`) asking it to resend the outage
period, as a safety net on top of the device's own retries. Admins can also
re-sync today from the dashboard's device card, or any date range from
**Settings → Biometric Device**. The thresholds live
in [device-sync.js](device-sync.js).

## Running locally

```bash
cp .env.example .env   # fill in TURSO_*; SEED_DEMO_DATA=true gives you login accounts
npm install
npm start              # http://localhost:3001
npm test               # attendance-logic unit tests
```

`SEED_DEMO_DATA=true` creates `admin` / `admin123` and `EMP-001..5`, who log in with a
code from the admin. The admin password is publicly known, so never enable it on a
deployment reachable from the internet — production uses
`ADMIN_BOOTSTRAP_PASSWORD` instead, which creates one admin account with a
password only you know. Full list of variables: [.env.example](.env.example).

## For contributors

You do not need any cloud credentials to work on this app. Develop against a
local SQLite file instead of Turso — the libSQL client reads it the same way.

```bash
git checkout main && git pull
git checkout -b fix/<short-description>
cd attendance-gateway-code
cp .env.example .env
```

Then edit `.env`:

```bash
TURSO_DATABASE_URL=file:attendance.db   # local file, already git-ignored
TURSO_AUTH_TOKEN=                       # leave empty for a local file
SEED_DEMO_DATA=true                     # demo logins, local only
```

```bash
npm install
npm start    # http://localhost:3001 — admin / admin123 (forces a password change);
             # for EMP-001..5, "Give login code" on Employee Registration
npm test     # must pass before opening a PR
```

Delete `attendance.db` to start over from a clean schema.

Ground rules:

- **Never ask for or use the production Turso credentials.** Everything can be
  reproduced locally; production holds real employee data.
- **Never set `SEED_DEMO_DATA` on a deployed environment** — its passwords are
  published right here.
- **Keep this app isolated from the CRM.** No imports from `../src`, no Supabase
  client, no links to the CRM's `/attendance` routes.
- Every change goes through a PR into `main`; the repo owner reviews and merges.
  A failing `Vercel – twv-attendance` check on your PR is expected if you are
  not on the Vercel team — only `lint-and-build` is required.
- Put pure computation in `attendance-logic.js` with a test in `test/`; that is
  the only unit-tested part of the app, so click through anything in `server.js`
  in the browser before opening the PR.

## Migrating from the old office database

The app previously ran on the office Windows machine against a local
`attendance.db`. Moving that history into Turso — and, critically, rotating the
seed credentials it carries with it — is documented step by step in
[docs/data-migration.md](docs/data-migration.md).

Two helper scripts support it:

```bash
npm run snapshot -- --file ./attendance.db   # fingerprint every table
npm run snapshot -- --turso                  # ...and again after import, to diff
npm run set-password -- admin '<password>'   # rotate a credential, revoking its sessions
```

## Deployment

Its own Vercel project, with **Root Directory** set to `attendance-gateway-code`
so this repo's CRM code is not part of its build. Both projects use an ignored
build step so a commit touching only one of them does not redeploy the other.

The crons are declared in this directory's own [vercel.json](vercel.json) and are
protected by `CRON_SECRET`:

- `/internal/auto-checkout`, 19:00, 21:00 and 23:45 IST: safety runs for the auto
  punch-out (see below). Hobby cron can't run often enough to give it its timing.
- `/internal/daily-report/morning`, 10:00 IST: emails who has punched in,
  who is late, who isn't in yet and who is on leave.
- `/internal/daily-report/evening`, 19:00 IST: emails who punched out, who
  left before their shift ended, who is still in and who was absent.

The reports go to the recipients set at `/admin/settings` (Daily report recipients),
through Resend; nothing is sent while the Resend API key there is empty. Each is a
snapshot as of 10:00 / 19:00 (later punches and the auto-checkout are ignored), so
the hour-wide timing of Vercel's Hobby cron doesn't change what it says. No email on
holidays or Sundays, and at most one of each per day (`daily_report_runs`).
`/admin/daily-report?kind=morning&date=YYYY-MM-DD` shows any day's email without
sending it.

**Request alerts** (`request-alerts.js`): when someone applies for leave, permission, a
correction, overtime or a field trip, every admin and manager account except the
applicant is emailed right away, at their confirmed email or, until they have one, the
email on their profile. The main admin login has no profile, so its address goes in
"Extra request alert emails" at `/admin/settings`, which also lists who is and isn't
reached. Same Resend key and sender as the reports. A failed email never blocks the
request; it is recorded in the Activity Log. Waiting requests also show on the
manager's Today screen and as a count on the Approve tab.

**`/internal/punchin-reminder`** (same `CRON_SECRET`) once emailed punch-in
reminders, driven by an every-5-minute cron in the CRM. The reminders were removed,
and so was that cron: the endpoint now only runs the auto punch-out, and nothing
calls it on a schedule. It is kept as a manual trigger and should be folded into
`/internal/auto-checkout`, which does the same job under an accurate name.

**Shift timings** are set per branch at `/admin/settings` → Branches: a weekday
shift, and whether the branch has half Saturdays (2nd and 4th Saturday, with their
own timings; only LGF does, so other branches work every Saturday in full). Each day uses the shift of the
branch the employee first punched in at (GPS or the biometric device; their own branch
if that punch was remote), so someone at LGF and Perungudi works whichever branch's
hours they turned up at. An employee can instead have **custom timings** (Edit
Employee → Custom timings), which apply on weekdays and full Saturdays at any branch;
half Saturdays always follow the branch. See `resolveShift` in `attendance-logic.js`.

Those rules only apply **from the date in Settings → Branch shift rules apply from**
(`SHIFT_RULES_EFFECTIVE_FROM`, 2026-11-12 by default: the first whole day worked under
them). An earlier day is read the way it was worked at the time — one company-wide half
shift on the 2nd and 4th Saturday, and everyone on their own saved timings, with the
branch not coming into it. The cut-off exists because a day's status is worked out each
time a report is opened and nothing records what that day's shift was: without it,
turning half Saturdays off for a branch would turn a Present Saturday into a Half Day in
months that have already been reported on. Moving the date backwards re-measures those
days, so only do it for a period whose branch timings are what was actually worked.

One gap remains, the same one the gateway has always had: editing a branch's weekday
shift also rewrites the saved timings of the employees who follow it, and the old rule
reads those saved timings — so a weekday before the cut-off is measured against the new
hours. Only a per-employee shift history would close that, which nothing stores. Half
Saturdays, custom timings and which branch a day counts as worked at are unaffected.

**Auto punch-out.** Anyone still punched in is auto punched-out 15 minutes after that
day's shift end, stamped at exactly that time however late the run is. It gets its
timing from the daily Vercel crons above (19:00, 21:00 and 23:45 IST, which between
them cover every shift end) and from an employee opening their dashboard; the due time
is fixed in advance, so a late run still stamps the right one, and each run also sweeps
the previous `AUTO_CHECKOUT_CATCHUP_DAYS` days. It never waits for the
biometric device: a real punch-out the device uploads later replaces the auto one.
Until midnight the dashboard offers **Punch Out** again; a real punch-out made then
replaces the auto one, so the day isn't a Missed Checkout and any time past the shift
counts as overtime.

A day closed only by that auto-checkout is a **Missed Checkout** (MC): it counts as
a Half Day, with hours counted up to the shift end, until the employee files a
correction at `/corrections` and an admin or manager approves it. Each employee
gets 2 check-in/check-out corrections a month (pending and approved count); past
that, an approved correction fixes the times but the day stays a Half Day. They
also get 1 full-day correction a month for a day with no punches at all; any
other such day stays Absent. The limits live in `attendance-logic.js`.

## Field trips

An employee adds every place they went, in order, and can tick "Return to first
stop" for a round trip. Their own branch is filled in as the starting point. The
server sends all the stops to LocationIQ's driving directions in one call and stores
the road distance of each leg and the total. Whatever distance the browser showed
is ignored: the route is worked out again when the trip is submitted. The coordinates
behind each stop are only taken from the browser where they fall inside the
`PLACES_VIEWBOX` area that address search itself is bounded to — otherwise the stop's
address is geocoded on the server instead, so the places an approver reads are always
the places that were measured. Up to 6 photos
(receipts, parking slips) can be attached; the phone shrinks them to a 1000px JPEG
first and they are stored in `field_trip_photos`.

The amount is the distance times `FIELD_TRIP_RATE_PER_KM`. The rate and amount are
saved on the trip when it is submitted, so changing the rate never changes a trip
already submitted, and a rejected trip submitted again keeps its original rate.
Managers see each leg's km and a "Check in Google Maps" link through the same
points. Rules and limits live in `field-trip.js`.

## Configuration

Operational settings live in the database, editable by an admin at
**/admin/settings** — office public IPs, the biometric device serial, the device
clock correction, the punch API key, the LocationIQ key, address-search
biasing, the field trip rate per km (`FIELD_TRIP_RATE_PER_KM`, 0 by default, which
shows distance only), whether a trip needs a photo (`FIELD_TRIP_PHOTO_REQUIRED`) and
the most stops a trip can have (`FIELD_TRIP_MAX_STOPS`), and the medical certificate
check (`CERTIFICATE_CHECK`, off by default, with its `ANTHROPIC_API_KEY`). Each
resolves in this order:

1. the `app_settings` table (the admin UI)
2. the environment variable of the same name (a deploy-time default)
3. a built-in fallback

Changes take effect within about 30 seconds, without a redeploy. The page shows
which of the three each value is actually coming from, because the most confusing
failure mode is a setting that looks right in the UI while an environment
variable of the same name is what the app is really using.

Three things stay environment-only by necessity: `TURSO_DATABASE_URL` and
`TURSO_AUTH_TOKEN` (needed to read the settings table at all), `CRON_SECRET` (it
guards a route with no logged-in admin to fix a mistake), and
`ADMIN_BOOTSTRAP_PASSWORD` (used before any admin account exists).

Secrets are never rendered back into the page. Saving with a secret field left
blank keeps the stored value, so editing an unrelated setting cannot wipe a key;
clearing one is an explicit checkbox.

Saving a setting records its old and new value in the Activity Log, which is
readable in-app and exported to CSV, so each setting is classified. Two separate
flags, because they answer different questions:

- `secret: true` — not shown *and* not recorded. For a value nobody needs to read
  back: the API keys.
- `logValue: false` — shown, but only ever recorded as "changed". For
  `ZK_DEVICE_SN`, where a wrong serial silently drops real punches, so an admin has
  to be able to check the stored one against the device, yet the serial is also the
  sole credential on `/iclock/*` and must not end up in a downloaded CSV.

`hidesValue(def)` in `server.js` is the one place that decides, and
`test/setting-value-logging.test.js` lists every setting on one side or the other —
a new setting fails that test until it is classified.

## Security notes

- `/iclock/*` is authenticated **only** by the device serial number in the query
  string, so it **fails closed**: while no serial is configured those routes reject
  every push, rather than accepting any device on the internet. That makes the
  serial a credential — anyone holding it can write punches for any employee — so
  it is treated as one: `logValue: false` keeps it out of the Activity Log and the
  CSV export even though the settings page still shows it.
- A device record whose PIN maps to no employee is logged as `adms_unmapped_pin`
  with its timestamp and **not** the PIN. "Unmapped" means no employee has it
  *yet*, so it is routinely a real enrollee's live credential waiting to be mapped;
  `/admin/device-pins` is where the mapping is read.
- `PUNCH_API_KEY` falls back to a random per-process key when unset, which changes
  on every cold start — unusable by a device, but not guessable by anyone else.
- `POST` bodies are capped at 64KB (`MAX_BODY_BYTES`), returning 413.
- Employees and managers have **no password**: they log in with a 6-digit code
  (`login-codes.js`), used once. Only logins with no employee profile (the main
  admin) have one, so someone can still get in while email is down. That login is
  rate-limited on username **and** IP together, so nobody can lock a real user out
  from an arbitrary network.
- `employees.email` is the address on file; `employees.confirmed_email` is the one its
  owner proved they can read, and **the only one a login code is sent to**. A manager can
  set the first, never the second. An emailed code lasts 30 minutes, takes 5 tries, and
  only works in the browser that asked for it.
- An address is verified with a **link** (`email_verifications`), emailed when someone is
  registered (an email is required), when a manager changes it or presses "Send verification
  email", and on request from the login page; or with a code while signed in
  (`email_codes`). The link lasts 7 days and asks for the employee ID, so a stranger who
  got it by a typo can't use it, and a mail scanner opening it changes nothing. The email
  must therefore never mention the ID. The token sits after a `#`, so it never reaches the
  server's logs.
- **A link only verifies an address a manager vouched for.** `employees.email_unvouched`
  is 1 when the employee typed it, since that could be whoever holds their phone. An
  address typed on the login page (`own = 1`) stays out of `employees` until a manager
  other than the employee approves it, on the dashboard or Employee Registration.
- The login page says what is holding someone up: unknown ID, email not verified (with the
  address partly hidden), no email, waiting for approval, or closed because they left. That deliberately tells
  anyone who tries an ID whether it exists; it opens nothing by itself, and lookups are
  limited per network. The main admin's login is checked before that limit. Links to an
  address typed there have their own, much lower limits, one of them for the whole app,
  because anyone can ask for them. Limits are in `login-codes.js`; the daily one per account is what
  makes guessing a 6-digit code hopeless, so don't raise it lightly.
- A manager's "Give login code" lasts 24 hours and logs the employee out everywhere
  (so it also covers a lost phone).
- `GET /api/employees` and `GET /api/attendance` need either the `X-API-Key` punch
  key or a logged-in session. An employee session sees only its own record and its
  own attendance; admins and managers see everyone. Neither route ever returns
  `device_pin` — that is the credential the biometric device identifies a person by,
  and it belongs only to `/admin/device-pins`. **Both were open to the public
  internet until 2026-11-12**, `/api/employees` answering `SELECT *` (name, mobile,
  email, device PIN, branch, shift, join date) for every employee.
