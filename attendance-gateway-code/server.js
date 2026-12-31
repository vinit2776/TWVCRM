// Attendance/shift math uses local-time Date methods, so the process timezone must
// be IST. The hosting platform (Vercel) runs in UTC *and* sets TZ=UTC itself (and
// reserves the TZ env var), so this must be an UNCONDITIONAL assignment — a
// `|| fallback` would keep Vercel's UTC. Override via APP_TZ if ever needed, since
// TZ can't be set on Vercel. Node honors process.env.TZ set before any Date use.
process.env.TZ = process.env.APP_TZ || 'Asia/Kolkata';

const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { AsyncLocalStorage } = require('async_hooks');
const { createClient } = require('@libsql/client');
const {
  createAttendanceLogic,
  LAUNCH_DATE,
  pad, todayStr, parseTimeToMinutes, timeOfDayMinutes, isSunday, isSaturday, saturdayOccurrenceInMonth,
  effectivePunches, autoCheckoutDue, dayEndTimestamp, mostCommonShift, DEFAULT_SHIFT, SATURDAY_HALF_SHIFT, BRANCH_SHIFT_RULES_FROM, CORRECTION_MONTHLY_LIMIT, FULL_DAY_CORRECTION_MONTHLY_LIMIT, correctionOverLimit,
  countLeaveDaysInRange, leaveUsage,
} = require('./attendance-logic');
const { t } = require('./i18n');
const { FIX_KIND, dayTone, monthSummary, teamGroups, todayState } = require('./staff-view');
const { HEADER_CSS, MANAGER_CSS, MENU_SCRIPT, STAFF_CSS, STACK_SCRIPT, managerHeader, staffHeader } = require('./staff-shell');
const { isOwnRequest, OWN_REQUEST_MESSAGE, cleanNote, ordinal, earlierAttempts, reapplyError, decisionNoteSuffix, refilingWaiverApplies, refileWaiverEnds, refileClosedNoteDate, isDuplicateFollowUp, NOTE_MAX_LENGTH } = require('./request-notes');
const { CERTIFICATE_RETENTION_DAYS, certificatePurgeCutoff, purgeExpiredCertificates } = require('./certificate-retention');
const { waitUntil } = require('@vercel/functions');
const { checkCertificate } = require('./certificate-check');
const { fileLinkAttrs, fileViewerHtml, PDFJS_PATH, PDFJS_FILES } = require('./file-viewer');
const REQUEST_ALERTS = require('./request-alerts');
const {
  MAX_STOPS_LIMIT: FIELD_TRIP_MAX_STOPS_LIMIT, DEFAULT_MAX_STOPS: FIELD_TRIP_DEFAULT_MAX_STOPS, MAX_PHOTOS: FIELD_TRIP_MAX_PHOTOS, BACKDATE_DAYS: FIELD_TRIP_BACKDATE_DAYS,
  cleanStops, routePoints, directionsCoords, parseRouteLegs, parseRate, validateRate, parseMaxStops, validateMaxStops,
  parseViewbox, stopNeedsGeocode,
  reimbursement, formatInr, cleanTripDate, cleanPhotos, tripStops, googleMapsUrl,
} = require('./field-trip');
const {
  DEVICE_POLL_SECONDS, DEVICE_OFFLINE_MINUTES, DEVICE_COMMAND_TIMEOUT_MINUTES, RESYNC_OVERLAP_MINUTES,
  shiftTs, minutesSince, formatDuration, isDeviceOffline, shouldShowOfflineAlert,
  parseAttlogLine, parseDeviceCmdAcks, buildAttlogQuery,
} = require('./device-sync');
const ONBOARDING = require('./onboarding-content');
const { createDailyReport, renderReportEmail, parseRecipients, sendEmail, reportKindFromPath, REPORTS: DAILY_REPORTS } = require('./daily-report');
const { DEFAULT_OFFICE_RADIUS_METERS, MULTI_BRANCH, parseLatLng, branchAt, employeeBranches, employeeBranchValue, renameEmployeeBranches, employeeBranchLabel, isBranchDeviation } = require('./geofence');
const {
  ACTIVITY_CATEGORIES, categoryOf, describeDevice, activityFilterSql, ACTIVITY_CSV_HEADERS, activityCsvRow,
  fieldChanges, activitySentence, changesAndDetails,
} = require('./activity-log');
const {
  formatEmployeeId, parseEmployeeNumber, nextEmployeeNumber, renameEmployeeStatements,
} = require('./employee-ids');
const LOGIN_CODES = require('./login-codes');
const {
  LEAVING_REASONS, isDate, addDays, dayText, hasLeft, employedOn, employedBetween,
  markAsLeftStatement, returnStatement, settleStatements, leaversToSettle, pendingRequestsOf, daysPunchedAfter,
  recordCounts, deleteBlocker, deleteStatements,
} = require('./employment');

// Two roles have full run of the app — 'admin' and 'manager' are equivalent almost
// everywhere, including settings and password resets. The main distinction is
// "management" vs. "employee", which is what isManagementRole below is for.
//
// Deleting an employee for good is admin-only, because it can't be undone. The other
// exception (isAdminRole) is the Activity Log. It records what every person
// in the app does, managers included, so a manager who could read it could check
// who had been looking at their own record. The main CRM draws the same line — its
// audit trail is admin-only (src/app/api/audit-logs/route.ts) — and this matches it.
// Anything else added later is management-wide unless there's a reason like that one.
function isManagementRole(user) {
  return !!user && (user.role === 'admin' || user.role === 'manager');
}
function isAdminRole(user) {
  return !!user && user.role === 'admin';
}

// Only employee accounts can be in Tamil — management pages always render in
// English, regardless of what's stored in users.language (the toggle never shows
// for admin/manager, so that column stays 'en' for them in practice anyway).
function langOf(user) {
  return (user && !isManagementRole(user) && user.language === 'ta') ? 'ta' : 'en';
}

const PORT = process.env.PORT || 3001;
const DB_FILE = path.join(__dirname, 'attendance.db');

// PWA icons are static files generated once (public/icons/); read into memory at
// startup so requests don't hit disk, same as everything else in this app.
const ICONS_DIR = path.join(__dirname, 'public', 'icons');
const ICON_FILES = {
  'icon-192.png': 'image/png',
  'icon-512.png': 'image/png',
  'icon-512-maskable.png': 'image/png',
  'apple-touch-icon.png': 'image/png',
};
const iconBuffers = {};
for (const file of Object.keys(ICON_FILES)) {
  // On Vercel these are served statically from public/ and may not be bundled into
  // the function, so a missing file here is fine — don't crash module load over it.
  try { iconBuffers[file] = fs.readFileSync(path.join(ICONS_DIR, file)); } catch { /* served statically */ }
}

const MANIFEST = {
  name: 'Attendance Gateway',
  short_name: 'Attendance',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  background_color: '#F5F6F8',
  theme_color: '#1565C0',
  icons: [
    { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
    { src: '/icons/icon-512-maskable.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
  ],
};

// Shared <head> tags for installability — every independently-rendered page
// (pageShell, login, change-password) needs these, since any of them can be the
// entry point a browser fetches first.
// viewport-fit=cover is what makes env(safe-area-inset-*) resolve to non-zero
// values at all — without it every safe-area-inset-* below is silently 0, even
// on a notched/cutout phone.
const PWA_HEAD_TAGS = `<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
    <meta name="theme-color" content="#1565C0">
    <link rel="manifest" href="/manifest.json">
    <link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">
    <meta name="apple-mobile-web-app-capable" content="yes">
    <meta name="apple-mobile-web-app-status-bar-style" content="default">
    <meta name="apple-mobile-web-app-title" content="Attendance">
    <script>if ('serviceWorker' in navigator) { window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js')); }</script>`;

// iOS Safari has no native "install this PWA" prompt (Android/Chrome supplies
// one automatically), so the app shows its own one-time nudge instead. Gated to
// iOS Safari specifically — Chrome/Firefox-on-iOS also match the UA's "Safari"
// substring, hence the CriOS/FxiOS/EdgiOS/OPiOS exclusions — and skipped once the
// app is already running standalone (installed) or the employee has dismissed it.
const IOS_INSTALL_SHEET_HTML = `<div id="iosInstallSheet" style="display:none;position:fixed;left:0;right:0;bottom:0;max-width:480px;margin:0 auto;background:#fff;border-radius:20px 20px 0 0;box-shadow:0 -10px 28px rgba(15,20,25,0.16);padding:18px 20px calc(24px + env(safe-area-inset-bottom));box-sizing:border-box;z-index:1000;">
      <button onclick="dismissIosInstallSheet()" aria-label="Dismiss" style="position:absolute;top:12px;right:14px;width:22px;height:22px;border-radius:50%;background:#F0F2F4;border:none;display:flex;align-items:center;justify-content:center;font-size:13px;color:#7C8896;cursor:pointer;">&times;</button>
      <div style="display:flex;align-items:center;gap:12px;margin-bottom:16px;">
        <img src="/icons/icon-192.png" width="44" height="44" style="border-radius:11px;flex-shrink:0;">
        <div>
          <div style="font-weight:700;font-size:15px;color:#1B2430;">Install Attendance Gateway</div>
          <div style="font-size:12px;color:#7C8896;margin-top:1px;">Full-screen access, right from your Home Screen.</div>
        </div>
      </div>
      <div style="display:flex;flex-direction:column;gap:12px;">
        <div style="display:flex;align-items:center;gap:10px;font-size:12.5px;color:#1B2430;">
          <div style="width:26px;height:26px;border-radius:8px;background:#E3F2FD;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1565C0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12"></path><path d="M8 7l4-4 4 4"></path><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"></path></svg>
          </div>
          <span>Tap <strong>Share</strong> in Safari's toolbar</span>
        </div>
        <div style="display:flex;align-items:center;gap:10px;font-size:12.5px;color:#1B2430;">
          <div style="width:26px;height:26px;border-radius:8px;background:#E3F2FD;display:flex;align-items:center;justify-content:center;flex-shrink:0;">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#1565C0" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="4"></rect><path d="M12 8v8"></path><path d="M8 12h8"></path></svg>
          </div>
          <span>Choose <strong>Add to Home Screen</strong></span>
        </div>
      </div>
    </div>
    <script>
      function dismissIosInstallSheet() {
        const el = document.getElementById('iosInstallSheet');
        if (el) el.style.display = 'none';
        try { localStorage.setItem('iosInstallSheetDismissed', '1'); } catch (e) {}
      }
      (function() {
        try {
          const ua = navigator.userAgent || '';
          const isIOS = /iPad|iPhone|iPod/.test(ua) && !window.MSStream;
          const isSafari = /^((?!chrome|android|crios|fxios|edgios|opios).)*safari/i.test(ua);
          const isStandalone = window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
          if (!isIOS || !isSafari || isStandalone || localStorage.getItem('iosInstallSheetDismissed')) return;
          const el = document.getElementById('iosInstallSheet');
          if (el) el.style.display = 'block';
        } catch (e) {}
      })();
    </script>`;

// Android/Chrome's own installability signal (`beforeinstallprompt`) drives a mini
// infobar that's easy to miss and, per Chrome's own engagement heuristics, may not
// fire on a first visit at all — captured here instead and re-shown as an
// app-styled sheet with an explicit Install button. Present everywhere PWA_HEAD_TAGS
// is, including the login page, since that's the first thing an employee sees when
// they follow the link — same reasoning as IOS_INSTALL_SHEET_HTML above, just for
// the other platform (iOS never fires this event, so the two sheets never overlap).
const ANDROID_INSTALL_SHEET_HTML = `<div id="androidInstallSheet" style="display:none;position:fixed;left:0;right:0;bottom:0;max-width:480px;margin:0 auto;background:#fff;border-radius:20px 20px 0 0;box-shadow:0 -10px 28px rgba(15,20,25,0.16);padding:18px 20px calc(24px + env(safe-area-inset-bottom));box-sizing:border-box;z-index:1000;">
      <div style="display:flex;align-items:center;gap:12px;">
        <img src="/icons/icon-192.png" width="44" height="44" style="border-radius:11px;flex-shrink:0;">
        <div>
          <div style="font-weight:700;font-size:15px;color:#1B2430;">Install Attendance Gateway</div>
          <div style="font-size:12px;color:#7C8896;margin-top:1px;">Add it to your Home Screen for quick, full-screen access.</div>
        </div>
      </div>
      <div style="display:flex;gap:10px;margin-top:16px;">
        <button type="button" onclick="dismissAndroidInstallSheet()" style="flex:1;padding:10px 0;border-radius:8px;border:none;background:transparent;color:#7C8896;font-weight:600;font-size:13px;cursor:pointer;">Not now</button>
        <button type="button" onclick="installAndroidApp()" style="flex:2;padding:10px 0;border-radius:8px;border:none;background:#1565C0;color:#fff;font-weight:700;font-size:13px;cursor:pointer;">Install</button>
      </div>
    </div>
    <script>
      let deferredInstallPrompt = null;
      function dismissAndroidInstallSheet() {
        const el = document.getElementById('androidInstallSheet');
        if (el) el.style.display = 'none';
        try { localStorage.setItem('androidInstallSheetDismissed', '1'); } catch (e) {}
      }
      function installAndroidApp() {
        const el = document.getElementById('androidInstallSheet');
        if (el) el.style.display = 'none';
        if (!deferredInstallPrompt) return;
        const promptEvent = deferredInstallPrompt;
        deferredInstallPrompt = null;
        promptEvent.prompt();
      }
      // First login lands on the language picker, then the welcome sheet and
      // tour — all of which are the same bottom-sheet shape as this one. Two
      // sheets stacked on an employee's very first screen reads as clutter and
      // competes for the tap, so wait the install offer out: poll (fixed-position
      // overlays are removed or display:none'd, never unmounted on a timer we can
      // hook) and show it once nothing else is on screen.
      const ONBOARDING_OVERLAY_IDS = ['onbLangPick', 'onbWelcome', 'onbWhatsNew', 'onbSpot', 'onbCard'];
      function onboardingVisible() {
        return ONBOARDING_OVERLAY_IDS.some((id) => {
          const el = document.getElementById(id);
          return el && getComputedStyle(el).display !== 'none';
        });
      }
      function showAndroidInstallSheet() {
        const el = document.getElementById('androidInstallSheet');
        if (el) el.style.display = 'block';
      }
      window.addEventListener('beforeinstallprompt', (e) => {
        e.preventDefault();
        deferredInstallPrompt = e;
        try {
          if (localStorage.getItem('androidInstallSheetDismissed')) return;
        } catch (e2) {}
        if (!onboardingVisible()) { showAndroidInstallSheet(); return; }
        const waitForOnboarding = setInterval(() => {
          if (onboardingVisible()) return;
          clearInterval(waitForOnboarding);
          try {
            if (localStorage.getItem('androidInstallSheetDismissed')) return;
          } catch (e3) {}
          showAndroidInstallSheet();
        }, 800);
      });
      // Covers the manual-install path too (Chrome's own menu > "Install app"),
      // not just our button — either way, don't ask again once it's installed.
      window.addEventListener('appinstalled', () => {
        deferredInstallPrompt = null;
        try { localStorage.setItem('androidInstallSheetDismissed', '1'); } catch (e) {}
      });
    </script>`;

const OFFLINE_HTML = `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Offline</title>
  <style>body{font-family:-apple-system,"Segoe UI",sans-serif;background:#F5F6F8;color:#1B2430;margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;text-align:center;padding:24px;box-sizing:border-box;}
  .box{max-width:320px;}h2{margin-bottom:8px;}p{color:#7C8896;font-size:0.92em;}</style></head>
  <body><div class="box"><h2>You're offline</h2><p>Punches and attendance data need a connection. Reconnect and try again.</p></div></body></html>`;

// Cache-first for the static shell (icons/manifest), network-first with an offline
// fallback for everything else — attendance data is per-request and must stay fresh,
// so there's no app-shell page caching beyond this.
const SERVICE_WORKER_JS = `
const CACHE = 'attendance-shell-v1';
const SHELL_ASSETS = ['/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png', '/offline.html'];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL_ASSETS)));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(caches.match(event.request).then((cached) => cached || fetch(event.request)));
    return;
  }
  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/offline.html')));
  }
});
`;

// --- Runtime settings -------------------------------------------------------
//
// Operational configuration that has to be changeable after the app is live, without
// a redeploy: the office's public IP moves when the ISP reassigns it, the biometric
// device's serial is not known until the device is installed, and API keys get
// rotated. Each setting resolves in this order:
//
//   1. the app_settings table, edited by an admin at /admin/settings
//   2. the matching environment variable, as a deploy-time default
//   3. the built-in fallback below
//
// Env vars therefore still work exactly as before for anything never set in the UI,
// which is what keeps a fresh deploy bootable before anyone has logged in.
//
// Deliberately NOT here: TURSO_DATABASE_URL / TURSO_AUTH_TOKEN (needed to read this
// table at all), CRON_SECRET (must be verifiable before any DB access, on a route
// that has no admin to fix it), and ADMIN_BOOTSTRAP_PASSWORD (used before an admin
// account exists). Those stay environment-only by necessity.
const SETTING_DEFS = [
  {
    key: 'OFFICE_RADIUS_METERS',
    label: 'Branch radius (metres)',
    help: "How far from a branch's location a Punch-button punch can be and still count as made at that branch. Applies to every branch. Indoor GPS is often 20-50 m off, so don't go much below 100.",
    fallback: String(DEFAULT_OFFICE_RADIUS_METERS),
    parse: (raw) => { const n = Number(raw); return Number.isFinite(n) && n > 0 ? n : DEFAULT_OFFICE_RADIUS_METERS; },
    validate: (value) => { const n = Number(value); return Number.isFinite(n) && n >= 10 && n <= 5000 ? null : 'Office radius must be a number of metres between 10 and 5000.'; },
  },
  {
    key: 'ZK_DEVICE_SN',
    label: 'Biometric device serial number',
    help: "The ZKTeco ADMS push protocol has no header authentication — the device is identified only by this serial, which makes it the sole credential on /iclock/*. While it is empty those endpoints reject every push, so leave it blank until the device is installed. Setting it to the wrong value silently drops real punches.",
    fallback: '',
    // Not `secret`: a wrong serial drops real punches silently, so an admin has to be
    // able to read the current one back and check it against the device. It is still a
    // credential, so its value never reaches the activity log or the CSV export.
    logValue: false,
  },
  {
    key: 'DEVICE_CLOCK_OFFSET_MINUTES',
    label: 'Device clock correction (minutes)',
    help: 'Subtracted from every timestamp the biometric device reports. The current K40 Pro auto-syncs its clock over the network with no way to disable it, and lands exactly 150 minutes ahead of IST (it applies GMT+8 instead of GMT+5:30). Set to 0 once the device keeps correct time.',
    fallback: '150',
    parse: (raw) => { const n = Number(raw); return Number.isFinite(n) ? n : 150; },
  },
  {
    key: 'PUNCH_API_KEY',
    label: 'Punch API key',
    help: 'Shared secret the biometric device or its middleware sends as the X-API-Key header on /api/punch. While empty a random key is generated per server process, which changes on every restart — no device can authenticate against that, so it must be set before the device is connected.',
    secret: true,
    fallback: '',
  },
  {
    key: 'LOCATIONIQ_API_KEY',
    label: 'LocationIQ API key',
    help: 'Powers the field-trip address type-ahead, road distance, and turning remote punch coordinates into addresses. While empty the Field Trips tab is hidden entirely. Nothing else depends on it.',
    secret: true,
    fallback: '',
  },
  {
    key: 'LOCATIONIQ_BASE_URL',
    label: 'LocationIQ base URL',
    help: 'Only change this to point at a different LocationIQ region, or at a stub during testing.',
    fallback: 'https://us1.locationiq.com/v1',
  },
  {
    key: 'PLACES_COUNTRY',
    label: 'Address search country code',
    help: 'Two-letter code restricting address suggestions to one country. Empty searches worldwide.',
    fallback: 'in',
  },
  {
    key: 'PLACES_VIEWBOX',
    label: 'Address search bounding box',
    help: 'lon1,lat1,lon2,lat2 — biases address suggestions to one city so other cities do not clutter results. Default covers Chennai. Empty disables the restriction.',
    fallback: '79.95,12.75,80.35,13.35',
  },
  {
    key: 'FIELD_TRIP_RATE_PER_KM',
    label: 'Field trip rate per km (₹)',
    help: "Multiplied by each field trip's road distance to show the amount to reimburse. Each trip keeps the rate in force on the day it was submitted, so changing this only affects trips submitted afterwards. 0 hides amounts and shows distance only.",
    fallback: '0',
    parse: parseRate,
    validate: validateRate,
  },
  {
    key: 'FIELD_TRIP_PHOTO_REQUIRED',
    label: 'Field trip photo',
    help: 'Whether employees must attach at least one photo (a receipt, parking slip or site photo) to submit a field trip. Up to 6 photos can always be attached.',
    fallback: 'off',
    options: [{ value: 'off', label: 'Optional' }, { value: 'on', label: 'Required' }],
  },
  {
    key: 'FIELD_TRIP_MAX_STOPS',
    label: 'Field trip maximum stops',
    help: `How many stops one field trip can have, including the starting point. Between 2 and ${FIELD_TRIP_MAX_STOPS_LIMIT}.`,
    fallback: String(FIELD_TRIP_DEFAULT_MAX_STOPS),
    parse: parseMaxStops,
    validate: validateMaxStops,
  },
  {
    key: 'REPORT_EMAILS',
    label: 'Daily report recipients',
    help: 'Who gets the 10 AM punch-in and 7 PM punch-out emails, separated by commas. Empty stops both emails.',
    fallback: 'vinit@chordia.asia, naval@chordia.asia, anmol@alertinsurancebrokers.com',
    validate: (value) => parseRecipients(value) ? null : 'Daily report recipients must be email addresses separated by commas.',
  },
  {
    key: 'RESEND_API_KEY',
    label: 'Resend API key',
    help: 'Sends the daily report emails (resend.com). The CRM already has one. While empty no report email is sent.',
    secret: true,
    fallback: '',
  },
  {
    key: 'REPORT_EMAIL_FROM',
    label: 'Daily report sender',
    help: "The From line on the daily report emails. Its domain must be verified in the Resend account the key above belongs to.",
    fallback: 'TWV Attendance <contact@theworkvilla.com>',
  },
  {
    key: 'REQUEST_ALERT_EXTRA_EMAILS',
    label: 'Extra request alert emails',
    help: 'Every admin and manager is emailed at the address on their employee profile when someone applies for leave, permission, a correction, overtime or a field trip. Add addresses here, separated by commas, for anyone else, including the main admin login, which has no profile to hold an email.',
    fallback: '',
    validate: (value) => parseRecipients(value) ? null : 'Extra request alert emails must be email addresses separated by commas.',
  },
  {
    key: 'SHIFT_RULES_EFFECTIVE_FROM',
    label: 'Branch shift rules apply from',
    help: "YYYY-MM-DD. Attendance on and after this date is measured against the branch timings and per-branch half Saturdays below; earlier days keep the rule that was in force when they were worked (one company-wide half shift on the 2nd and 4th Saturday, everyone on their own saved timings). Statuses are worked out each time a report is opened and nothing records what a day's shift was, so moving this date backwards re-measures days that have already been reported on — a Saturday that read Present can become a Half Day. Only move it back for a period whose branch timings are genuinely what was worked.",
    fallback: BRANCH_SHIFT_RULES_FROM,
    parse: (raw) => /^\d{4}-\d{2}-\d{2}$/.test(String(raw || '')) ? String(raw) : BRANCH_SHIFT_RULES_FROM,
    validate: (value) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return 'Branch shift rules apply from must be a date as YYYY-MM-DD.';
      if (Number.isNaN(new Date(`${value}T00:00:00`).getTime())) return 'Branch shift rules apply from must be a real date.';
      if (value < LAUNCH_DATE) return `Branch shift rules apply from cannot be before the launch date (${LAUNCH_DATE}).`;
      return null;
    },
  },
  {
    key: 'CERTIFICATE_CHECK',
    label: 'Check medical certificates with Claude',
    help: "When on, each medical certificate attached to a Sick Leave request is sent to Anthropic's API (Claude) together with the employee's name and the leave dates. Claude reads the name, dates and signature, and managers see whether they match the leave next to the certificate. It's advice only: nothing is approved, rejected or blocked automatically. Needs the Anthropic API key below. While off, certificates still upload and show as not checked.",
    fallback: 'off',
    options: [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }],
  },
  {
    key: 'ANTHROPIC_API_KEY',
    label: 'Anthropic API key',
    help: 'Used only by the medical certificate check above (console.anthropic.com). While empty no certificate is checked.',
    secret: true,
    fallback: '',
  },
];
// A setting with fixed choices only accepts one of them.
for (const def of SETTING_DEFS) {
  if (def.options && !def.validate) {
    const allowed = def.options.map(o => o.value);
    def.validate = (value) => allowed.includes(value) ? null : `${def.label} must be one of: ${allowed.join(', ')}.`;
  }
}
const SETTING_DEFS_BY_KEY = Object.fromEntries(SETTING_DEFS.map(d => [d.key, d]));

// Last-resort punch key. Regenerated per process when neither the database nor the
// environment supplies one, so an unconfigured deployment is unusable by a device
// rather than open to one — an attacker cannot guess it, and it changes every restart.
const EPHEMERAL_PUNCH_API_KEY = crypto.randomBytes(24).toString('hex');

// Whether a setting's value may be written into the activity log and its CSV export.
// Two different properties, deliberately separate: `secret` also hides the value in
// the form (never pre-filled, cleared by a checkbox), which suits an API key but not
// a serial an admin has to verify against the device. `logValue: false` keeps a
// setting readable on the page while still only ever recording that it changed.
function hidesValue(def) {
  return !!def.secret || def.logValue === false;
}

// Resolved settings, refreshed once per request (see loadSettings). Seeded from env
// and fallbacks so that any code path reached before the first refresh — a crash
// during init, a log line at startup — still sees sane values rather than undefined.
const CONFIG = {};
function applySettings(overrides = {}) {
  for (const def of SETTING_DEFS) {
    const raw = overrides[def.key] !== undefined && overrides[def.key] !== null && overrides[def.key] !== ''
      ? overrides[def.key]
      : (process.env[def.key] || def.fallback);
    CONFIG[def.key] = def.parse ? def.parse(raw) : raw;
  }
  if (!CONFIG.PUNCH_API_KEY) CONFIG.PUNCH_API_KEY = EPHEMERAL_PUNCH_API_KEY;
}
applySettings();

// Branches live in their own table (name, location, whether the biometric device is
// there) and are cached alongside the settings, refreshed on the same schedule.
// CONFIG.BRANCHES keeps the plain list of names the employee forms use.
function applyBranches(rows) {
  CONFIG.BRANCH_LIST = rows.map(r => ({
    id: r.id, name: r.name, locationText: r.location || '', location: parseLatLng(r.location), has_device: !!r.has_device,
    // Weekday shift and 2nd/4th-Saturday half shift ('' = not set; see resolveShift).
    shift_start: r.shift_start || '', shift_end: r.shift_end || '', half_saturdays: Number(r.half_saturdays) ? 1 : 0, sat_start: r.sat_start || '', sat_end: r.sat_end || '',
  }));
  CONFIG.BRANCHES = CONFIG.BRANCH_LIST.map(b => b.name);
}
applyBranches([]);

// Re-read from the database at most this often. A serverless instance would otherwise
// issue an extra query on every request; the cost of the cache is that a settings
// change takes up to this long to reach instances other than the one that saved it.
const SETTINGS_CACHE_TTL_MS = 30 * 1000;
let _settingsLoadedAt = 0;
async function loadSettings({ force = false } = {}) {
  if (!force && Date.now() - _settingsLoadedAt < SETTINGS_CACHE_TTL_MS) return;
  try {
    const rows = await db.prepare('SELECT key, value FROM app_settings').all();
    applySettings(Object.fromEntries(rows.map(r => [r.key, r.value])));
    applyBranches(await db.prepare('SELECT * FROM branches ORDER BY sort_order, id').all());
    _settingsLoadedAt = Date.now();
  } catch (err) {
    // Never let a settings read take the whole app down: env values and fallbacks are
    // already in CONFIG, so serving with those beats returning 500 to everyone. The
    // timestamp is left alone so the next request retries rather than caching failure.
    console.error('settings load failed, continuing with environment defaults:', err.message);
  }
}

// Startup warnings, emitted once per process after settings first resolve rather than
// at import time — at import time only the environment is known, so an operator who had
// correctly configured everything in the admin UI would still be warned that nothing
// was set.
let _warnedAboutSettings = false;
function warnAboutUnsetSettings() {
  if (_warnedAboutSettings) return;
  _warnedAboutSettings = true;
  if (!process.env.PUNCH_API_KEY && CONFIG.PUNCH_API_KEY === EPHEMERAL_PUNCH_API_KEY) {
    // The temporary key itself is never printed: logs are kept and read by more people
    // than should hold a key, and nobody needs this one, which dies with the process.
    console.warn('PUNCH_API_KEY is not configured, so a temporary key is in use. It changes on every restart, so no device can authenticate. Set it at /admin/settings.');
  }
  if (!CONFIG.ZK_DEVICE_SN) {
    console.warn('ZK_DEVICE_SN is not configured: the /iclock ADMS endpoints are disabled and reject every push. Set the device serial at /admin/settings once the K40 Pro is installed.');
  }
  if (!CONFIG.BRANCH_LIST.some(b => b.location)) {
    console.warn('No branch has a location: every Punch-button punch is recorded as remote. Set branch locations at /admin/settings.');
  }
}

// Vercel proxies every request — req.socket.remoteAddress there is Vercel's own edge
// address, not the caller's. x-forwarded-for (client, proxy1, proxy2, ...) carries the
// real IP first when present; falls back to the socket for local/non-proxied runs.
function getClientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  const ip = xff ? String(xff).split(',')[0].trim() : (req.socket.remoteAddress || '');
  return ip.replace(/^::ffff:/, '');
}
// The branch a phone at `point` ({ lat, lng }) is at, or null (see geofence.js). An
// employee's own branch wins whenever they're within its radius.
function branchAtPoint(point, employeeBranch) {
  return branchAt(point, CONFIG.BRANCH_LIST, CONFIG.OFFICE_RADIUS_METERS, employeeBranch);
}
// The branch the biometric device is in, or null if none is marked.
function deviceBranch() {
  return CONFIG.BRANCH_LIST.find(b => b.has_device) || null;
}
// How many employees count each branch as theirs, by branch name. Someone at a few
// branches counts towards each; someone at all of them counts towards none.
async function employeeCountsByBranch() {
  const counts = {};
  // People who have left don't hold a branch open: nobody can move them to another one.
  for (const e of await currentEmployees()) {
    for (const name of employeeBranches(e.branch).names) counts[name] = (counts[name] || 0) + 1;
  }
  return counts;
}
// The Branch field on the registration and edit forms: one branch, a few, or all of
// them. Posts branch_mode plus either branch (one) or branches (several); read back
// with branchFromForm. Names already on file stay listed even if they've since left
// the configured list.
function branchFieldHtml(current = null, { allowNone = false } = {}) {
  const { all, names } = employeeBranches(current);
  const mode = all ? 'all' : names.length > 1 ? 'some' : 'one';
  const choices = [...CONFIG.BRANCHES, ...names.filter(n => !CONFIG.BRANCHES.includes(n))];
  const one = mode === 'one' ? names[0] || '' : '';
  const radio = (value, label) => `<label style="display:flex;align-items:center;gap:6px;font-size:0.92em;margin:4px 0;"><input type="radio" name="branch_mode" value="${value}" ${mode === value ? 'checked' : ''} onchange="branchModeChanged(this.form)" style="width:auto;margin:0;"> ${label}</label>`;
  return `
        <div style="flex-basis:100%;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Branch</label>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${radio('one', 'One branch')}
            <select name="branch" ${mode === 'one' ? '' : 'disabled'} style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
              ${allowNone ? '<option value="">&mdash; None &mdash;</option>' : ''}
              ${choices.map(b => `<option value="${escapeHtml(b)}" ${b === one ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('')}
            </select>
          </div>
          ${radio('some', 'Selected branches')}
          <div data-branch-list style="display:flex;flex-wrap:wrap;gap:4px 16px;margin:2px 0 4px 24px;${mode === 'some' ? '' : 'opacity:0.5;'}">
            ${choices.map(b => `<label style="display:flex;align-items:center;gap:5px;font-size:0.88em;"><input type="checkbox" name="branches" value="${escapeHtml(b)}" ${mode === 'some' && names.includes(b) ? 'checked' : ''} ${mode === 'some' ? '' : 'disabled'} style="width:auto;margin:0;"> ${escapeHtml(b)}</label>`).join('')}
          </div>
          ${radio('all', 'All branches')}
          <div style="font-size:0.8em;color:#7C8896;margin-left:24px;">Any branch counts as their office, including branches added later.</div>
          <script>
            function branchModeChanged(form) {
              const mode = form.querySelector('input[name="branch_mode"]:checked').value;
              form.querySelector('select[name="branch"]').disabled = mode !== 'one';
              const list = form.querySelector('[data-branch-list]');
              list.style.opacity = mode === 'some' ? '' : '0.5';
              list.querySelectorAll('input').forEach(c => { c.disabled = mode !== 'some'; });
            }
          </script>
        </div>`;
}
// The employees.branch value a Branch field posted (see branchFieldHtml), or an error.
// Names already on file in `current` are accepted even if they've since left the
// configured list, so re-saving an untouched form still works. An old cached form
// posts only `branch`, which may be MULTI_BRANCH.
function branchFromForm(form, current = null) {
  const list = v => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
  const mode = form.branch_mode || (form.branch === MULTI_BRANCH ? 'all' : 'one');
  if (mode === 'all') return { value: MULTI_BRANCH };
  const names = [...new Set((mode === 'some' ? list(form.branches) : list(form.branch).slice(-1)).map(n => String(n).trim()).filter(Boolean))];
  if (mode === 'some' && names.length < 2) return { error: 'Pick at least two branches, or choose One branch.' };
  const known = new Set([...CONFIG.BRANCHES, ...employeeBranches(current).names]);
  if (names.some(n => !known.has(n))) return { error: 'Unknown branch.' };
  return { value: employeeBranchValue(names) };
}

// A branch's weekday shift, or the default when it has none / isn't a branch.
function branchWeekdayShift(name) {
  const b = CONFIG.BRANCH_LIST.find(x => x.name === name);
  return b && b.shift_start && b.shift_end ? { start: b.shift_start, end: b.shift_end } : { ...DEFAULT_SHIFT };
}
// The Shift field on the registration and edit forms. Follows the Branch field: picking
// a branch shows its timings; "Custom timings" unlocks start/end for this employee.
// Must come after branchFieldHtml in the same <form> (it listens to its changes).
// shift_form=2 tells the server this is the branch-aware form, not an old cached one.
function shiftFieldHtml(employee = null) {
  const custom = !!(employee && Number(employee.shift_custom));
  const start = employee ? employee.shift_start : DEFAULT_SHIFT.start;
  const end = employee ? employee.shift_end : DEFAULT_SHIFT.end;
  const shifts = Object.fromEntries(CONFIG.BRANCH_LIST.map(b => [b.name, branchWeekdayShift(b.name)]));
  const input = 'padding:6px;border-radius:6px;border:1px solid #D0D5DA;';
  return `
        <div style="flex-basis:100%;">
          <input type="hidden" name="shift_form" value="2">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Shift</label>
          <div data-shift-summary style="font-size:0.92em;margin:4px 0;"></div>
          <label style="display:flex;align-items:center;gap:6px;font-size:0.92em;margin:6px 0 4px;"><input type="checkbox" name="shift_custom" value="1" ${custom ? 'checked' : ''} style="width:auto;margin:0;"> Custom timings for this employee</label>
          <div style="display:flex;gap:12px;margin-left:24px;flex-wrap:wrap;">
            <div><label style="display:block;font-size:0.8em;color:#7C8896;">Start</label><input type="time" name="shift_start" value="${escapeHtml(start)}" style="${input}"></div>
            <div><label style="display:block;font-size:0.8em;color:#7C8896;">End</label><input type="time" name="shift_end" value="${escapeHtml(end)}" style="${input}"></div>
          </div>
          <div style="font-size:0.8em;color:#7C8896;margin:4px 0 0 24px;">Custom timings apply on weekdays and full Saturdays at any branch. Half Saturdays (LGF-style) always follow the branch.</div>
          <script>
            (function () {
              const shifts = ${JSON.stringify(shifts).replace(/</g, '\\u003c')};
              const fallback = ${JSON.stringify(DEFAULT_SHIFT)};
              const form = document.currentScript.closest('form');
              const fmt = s => s.start + ' – ' + s.end;
              function picked() {
                const mode = (form.querySelector('input[name="branch_mode"]:checked') || {}).value || 'one';
                if (mode === 'all') return Object.keys(shifts);
                if (mode === 'some') return [...form.querySelectorAll('input[name="branches"]:checked')].map(c => c.value);
                const sel = form.querySelector('select[name="branch"]');
                return sel && sel.value ? [sel.value] : [];
              }
              function refresh() {
                const custom = form.querySelector('input[name="shift_custom"]').checked;
                const names = picked();
                const startEl = form.querySelector('input[name="shift_start"]');
                const endEl = form.querySelector('input[name="shift_end"]');
                startEl.disabled = endEl.disabled = !custom;
                startEl.required = endEl.required = custom;
                const summary = form.querySelector('[data-shift-summary]');
                if (custom) { summary.textContent = 'Their own timings, at any branch.'; return; }
                const first = shifts[names[0]] || fallback;
                startEl.value = first.start; endEl.value = first.end;
                if (names.length > 1) {
                  summary.textContent = names.map(n => n + ' ' + fmt(shifts[n] || fallback)).join(' · ') + ' — whichever branch they punch in at.';
                } else {
                  summary.textContent = fmt(first) + (names[0] ? ' (from ' + names[0] + ')' : ' (default)');
                }
              }
              form.addEventListener('change', e => { if (/^(branch|branches|branch_mode|shift_custom)$/.test(e.target.name)) refresh(); });
              refresh();
            })();
          </script>
        </div>`;
}
// The timings a Shift field posted (see shiftFieldHtml) for an employee at branch value
// `branch`: { start, end, custom } or { error }. Not custom = the (first) branch's
// weekday shift, saved on the employee too so lists and fallbacks match. An old cached
// form without shift_form posts plain start/end and keeps the current custom flag.
function shiftFromForm(form, branch, current = null) {
  const start = String(form.shift_start || '').trim();
  const end = String(form.shift_end || '').trim();
  const custom = form.shift_form === '2' ? form.shift_custom === '1' : !!(current && Number(current.shift_custom));
  if (custom || form.shift_form !== '2') {
    if (!/^\d{2}:\d{2}$/.test(start) || !/^\d{2}:\d{2}$/.test(end)) return { error: 'Enter a shift start and end time.' };
    if (parseTimeToMinutes(end) <= parseTimeToMinutes(start)) return { error: 'The shift must end after it starts.' };
    return { start, end, custom };
  }
  const { all, names } = employeeBranches(branch);
  const shift = branchWeekdayShift(all ? (CONFIG.BRANCHES[0] || '') : names[0]);
  return { start: shift.start, end: shift.end, custom: false };
}

function logSecurityEvent(type, details = {}) {
  console.warn(JSON.stringify({ ts: new Date().toISOString(), type, ...details }));
}

const _dbClient = createClient({
  url: process.env.TURSO_DATABASE_URL,
  authToken: process.env.TURSO_AUTH_TOKEN,
});
// Thin async adapter over the libSQL/Turso client, presenting node:sqlite's
// prepare().get/all/run shape so call sites only needed an `await` added. undefined
// args are coerced to null (libSQL rejects undefined); .get returns undefined for no row.
function _bindArgs(a) { return a.map(v => (v === undefined ? null : v)); }
const db = {
  prepare(sql) {
    return {
      async get(...a) { const r = await _dbClient.execute({ sql, args: _bindArgs(a) }); return r.rows[0]; },
      async all(...a) { const r = await _dbClient.execute({ sql, args: _bindArgs(a) }); return r.rows; },
      async run(...a) {
        const r = await _dbClient.execute({ sql, args: _bindArgs(a) });
        return { changes: Number(r.rowsAffected), lastInsertRowid: r.lastInsertRowid == null ? undefined : Number(r.lastInsertRowid) };
      },
    };
  },
  exec(sql) { return _dbClient.executeMultiple(sql); },
  // All-or-nothing: libSQL runs a 'write' batch as a single transaction.
  batch(statements) {
    return _dbClient.batch(statements.map(({ sql, args }) => ({ sql, args: _bindArgs(args) })), 'write');
  },
};

const SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS employees (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    shift_start TEXT NOT NULL,
    shift_end TEXT NOT NULL,
    onsite_enabled INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS punches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    timestamp TEXT NOT NULL,
    direction TEXT NOT NULL,
    source TEXT NOT NULL,
    note TEXT DEFAULT '',
    location TEXT DEFAULT '',
    marked_by TEXT DEFAULT '',
    location_address TEXT DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    message TEXT NOT NULL,
    created_at TEXT NOT NULL,
    read INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS holidays (
    date TEXT PRIMARY KEY,
    name TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS leave_balances (
    employee_id TEXT NOT NULL,
    leave_type TEXT NOT NULL,
    balance REAL NOT NULL,
    PRIMARY KEY (employee_id, leave_type)
  );
  CREATE TABLE IF NOT EXISTS leave_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    leave_type TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    reason TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    requested_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL,
    employee_id TEXT,
    onboarding_seen_version INTEGER NOT NULL DEFAULT 0,
    language_set INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS permission_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    date TEXT NOT NULL,
    leave_time TEXT NOT NULL,
    reason TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    requested_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE TABLE IF NOT EXISTS correction_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    date TEXT NOT NULL,
    kind TEXT NOT NULL,
    check_in_time TEXT,
    check_out_time TEXT,
    reason TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    requested_at TEXT NOT NULL,
    decided_at TEXT,
    decided_by TEXT
  );
  CREATE TABLE IF NOT EXISTS overtime_requests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    date TEXT NOT NULL,
    planned_hours REAL,
    reason TEXT DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    requested_at TEXT NOT NULL,
    decided_at TEXT
  );
  CREATE TABLE IF NOT EXISTS login_attempts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    ip TEXT NOT NULL,
    attempted_at TEXT NOT NULL,
    success INTEGER NOT NULL DEFAULT 0
  );
  -- 6-digit codes that log someone in. kind is 'email' (sent to their confirmed address,
  -- and only usable in the browser that asked: request_hash) or 'manager' (read out by a
  -- manager), or 'lookup' for an ID typed on the login page: no code, only there to limit how
  -- many IDs one network can look up. id_key is a hash of the ID typed, never the text:
  -- people put passwords in that box by mistake. Times here and in the next two tables are
  -- epoch ms.
  CREATE TABLE IF NOT EXISTS login_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    user_id INTEGER NOT NULL,
    id_key TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    request_hash TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    tries INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_login_codes_id_key ON login_codes(id_key, created_at);
  CREATE INDEX IF NOT EXISTS idx_login_codes_ip ON login_codes(ip, created_at);
  -- 6-digit codes that prove someone can read the email they gave.
  CREATE TABLE IF NOT EXISTS email_codes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS idx_email_codes_user ON email_codes(user_id, created_at);
  -- Links that prove the same thing without being signed in. own = 1 is an address typed on
  -- the login page, where anyone could be typing: verifying it is not enough, a manager has
  -- to approve it (decision), and request_hash ties it to the browser that asked. ip is ''
  -- when a manager caused the email. closed_at is set once a row can do nothing more.
  CREATE TABLE IF NOT EXISTS email_verifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL,
    email TEXT NOT NULL,
    own INTEGER NOT NULL DEFAULT 0,
    token_hash TEXT NOT NULL,
    request_hash TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    tries INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    verified_at INTEGER,
    closed_at INTEGER,
    decision TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_email_verifications_user ON email_verifications(user_id, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_email_verifications_token ON email_verifications(token_hash);
  CREATE TABLE IF NOT EXISTS admin_audit_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    actor_username TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    details TEXT DEFAULT '',
    created_at TEXT NOT NULL
  );
  -- Everything people do in the app, newest last: sign-ins, punches, breaks, requests
  -- and every admin/manager action (see activity-log.js). employee_id is whose record
  -- it concerns; actor_username is who did it ('' for the device and the system).
  -- Kept forever, by request. Supersedes admin_audit_log, which is copied in once.
  CREATE TABLE IF NOT EXISTS activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    created_at TEXT NOT NULL,
    category TEXT NOT NULL,
    action TEXT NOT NULL,
    employee_id TEXT,
    actor_username TEXT NOT NULL DEFAULT '',
    actor_role TEXT NOT NULL DEFAULT '',
    target_type TEXT NOT NULL DEFAULT '',
    target_id TEXT NOT NULL DEFAULT '',
    details TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    changes TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_activity_log_created ON activity_log(created_at);
  CREATE INDEX IF NOT EXISTS idx_activity_log_emp_created ON activity_log(employee_id, created_at);
  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL,
    username TEXT NOT NULL,
    role TEXT NOT NULL,
    employee_id TEXT,
    created_at INTEGER NOT NULL,
    last_activity_at INTEGER NOT NULL
  );
  -- Recorded field trips for fuel reimbursement — just the distance and where/when, for
  -- the accounts team to review. No fuel-cost calculation, by design.
  CREATE TABLE IF NOT EXISTS field_trips (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id  TEXT NOT NULL,
    date         TEXT NOT NULL,
    recorded_at  TEXT NOT NULL,
    from_address TEXT NOT NULL,
    to_address   TEXT NOT NULL,
    distance_km  REAL NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_field_trips_emp ON field_trips(employee_id, id);
  -- Admin-editable runtime configuration; see SETTING_DEFS. Only keys defined there
  -- are ever read, so a stale row from a removed setting is inert rather than harmful.
  CREATE TABLE IF NOT EXISTS device_status (
    sn TEXT PRIMARY KEY,
    last_seen TEXT NOT NULL,
    last_outage_start TEXT,
    last_outage_end TEXT,
    auto_checkout_held INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS device_commands (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sn TEXT NOT NULL,
    command TEXT NOT NULL,
    range_start TEXT NOT NULL,
    range_end TEXT NOT NULL,
    reason TEXT NOT NULL,
    requested_by TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    return_code TEXT,
    punches_received INTEGER NOT NULL DEFAULT 0,
    punches_new INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    sent_at TEXT,
    done_at TEXT
  );
  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS breaks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    start_ts TEXT NOT NULL,
    end_ts TEXT
  );
  -- location is "lat, lng" ('' until set). has_device marks the branch the biometric
  -- device is in, so its punches count as made there.
  -- One row per daily report email actually sent, so a cron that fires twice (or a
  -- retry) never emails the same report again.
  CREATE TABLE IF NOT EXISTS daily_report_runs (
    kind TEXT NOT NULL,
    date TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (kind, date)
  );
  -- Punch-in reminder emails were removed; this table is no longer written or read.
  -- Kept so existing databases aren't altered.
  CREATE TABLE IF NOT EXISTS punchin_reminder_runs (
    employee_id TEXT NOT NULL,
    date TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (employee_id, date)
  );
  CREATE TABLE IF NOT EXISTS branches (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL UNIQUE,
    location TEXT NOT NULL DEFAULT '',
    has_device INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0
  );
  -- A manager's decision on a day an employee punched at a branch that isn't theirs:
  -- 'accepted', or rejected as 'absent' / 'half_day'. No row means still pending.
  CREATE TABLE IF NOT EXISTS deviation_reviews (
    employee_id TEXT NOT NULL,
    date TEXT NOT NULL,
    decision TEXT NOT NULL,
    reviewed_by TEXT NOT NULL,
    reviewed_at TEXT NOT NULL,
    PRIMARY KEY (employee_id, date)
  );
  -- Every one of these tables is filtered by employee_id (almost always together with
  -- a date/timestamp range or a status) on hot paths: the dashboard, reports, and every
  -- approval list. Without these, each such query is a full table scan against a
  -- remote DB (Turso) — a network round trip is expensive enough on its own; doing it
  -- against an unindexed scan multiplies the cost as the tables grow.
  CREATE INDEX IF NOT EXISTS idx_punches_emp_ts ON punches(employee_id, timestamp);
  CREATE INDEX IF NOT EXISTS idx_breaks_emp_ts ON breaks(employee_id, start_ts);
  CREATE INDEX IF NOT EXISTS idx_notifications_emp_read ON notifications(employee_id, read);
  CREATE INDEX IF NOT EXISTS idx_leave_requests_emp_status ON leave_requests(employee_id, status);
  CREATE INDEX IF NOT EXISTS idx_permission_requests_emp_status ON permission_requests(employee_id, status);
  CREATE INDEX IF NOT EXISTS idx_overtime_requests_emp_status ON overtime_requests(employee_id, status);
  CREATE INDEX IF NOT EXISTS idx_login_attempts_lookup ON login_attempts(username, ip, attempted_at);
  -- Optional employee paperwork (photo, ID proofs, resume, certificates). Multiple
  -- rows per (employee_id, doc_type) are allowed on purpose — education_certificate
  -- and other are naturally many-per-employee, and re-uploading a photo/ID keeps the
  -- old row rather than overwriting it, so nothing already stored is silently lost.
  -- The UI decides per type whether to show "latest only" (photo, aadhaar, pan,
  -- resume) or "all of them" (education_certificate, other).
  CREATE TABLE IF NOT EXISTS employee_documents (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    employee_id TEXT NOT NULL,
    doc_type TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    data BLOB NOT NULL,
    uploaded_by TEXT NOT NULL,
    uploaded_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_employee_documents_emp ON employee_documents(employee_id, doc_type);
  -- Medical certificates attached to Sick Leave requests. An employee can replace one
  -- while the request is pending, so the newest row per request is the one that counts.
  -- check_* hold the optional Claude check (see certificate-check.js): 'not_checked',
  -- 'ok', 'flagged' or 'error', with a one-line summary and the findings as JSON.
  CREATE TABLE IF NOT EXISTS leave_certificates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    leave_request_id INTEGER NOT NULL,
    employee_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    data BLOB NOT NULL,
    uploaded_at TEXT NOT NULL,
    check_status TEXT NOT NULL DEFAULT 'not_checked',
    check_summary TEXT NOT NULL DEFAULT '',
    check_findings TEXT NOT NULL DEFAULT '[]',
    checked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_leave_certificates_req ON leave_certificates(leave_request_id, id);
`;

const {
  getEmployee, getPunchesForDay, getBreaksForDay, getShiftForDate, getHoliday,
  getApprovedLeaveForDate, getApprovedPermissionForDate, getActiveCorrectionsForMonth, computeDayStatus,
  getDeviationReview,
} = createAttendanceLogic(db, { getBranches: () => CONFIG.BRANCH_LIST, getShiftRulesEffectiveFrom: () => CONFIG.SHIFT_RULES_EFFECTIVE_FROM });
const dailyReport = createDailyReport(db, {
  getPunchesForDay, getBreaksForDay, getShiftForDate, getHoliday, getApprovedLeaveForDate, getApprovedPermissionForDate,
});

const LEAVE_TYPES = ['Casual Leave', 'Sick Leave', 'Comp Off'];
// Casual/Sick are no longer a depleting annual pool — each resets every calendar
// month, capped at MONTHLY_PAID_LEAVE_CAP paid days; anything beyond that in the
// same month is unpaid (always allowed, just not paid). Comp Off is unaffected —
// still a running balance, since it's already-earned time rather than a benefit.
const MONTHLY_PAID_LEAVE_TYPES = ['Casual Leave', 'Sick Leave'];
const MONTHLY_PAID_LEAVE_CAP = 1;
// Only leave types still on the old balance-pool model get a leave_balances row.
const BALANCE_POOL_LEAVE_TYPES = LEAVE_TYPES.filter(t => !MONTHLY_PAID_LEAVE_TYPES.includes(t));
const DEFAULT_LEAVE_BALANCE = { 'Comp Off': 0 };
// Employment type, not job title — see `designation` for the free-text position name.
const EMPLOYMENT_TYPES = ['Full-time', 'Part-time', 'Hourly basis', 'Contract'];

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const attempt = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return attempt.length === expected.length && crypto.timingSafeEqual(attempt, expected);
}

// Keyed on username+IP together, not username alone — a username-only lockout would let
// anyone lock a real user out of their account with 5 bad requests from any network.
const LOGIN_RATE_LIMIT_MAX_ATTEMPTS = 5;
const LOGIN_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
async function isLoginRateLimited(username, ip) {
  const windowStart = formatTimestamp(new Date(Date.now() - LOGIN_RATE_LIMIT_WINDOW_MS));
  const row = await db.prepare(
    'SELECT COUNT(*) AS c FROM login_attempts WHERE username = ? AND ip = ? AND success = 0 AND attempted_at >= ?'
  ).get(username, ip, windowStart);
  return row.c >= LOGIN_RATE_LIMIT_MAX_ATTEMPTS;
}
async function recordLoginAttempt(username, ip, success) {
  await db.prepare('INSERT INTO login_attempts (username, ip, attempted_at, success) VALUES (?, ?, ?, ?)')
    .run(username, ip, formatTimestamp(new Date()), success ? 1 : 0);
}

// --- Logging in with a code (rules and emails in login-codes.js) ---
// No email service configured means no codes can be sent, so nobody is asked for an email
// and everyone logs in with a code from their manager.
function accountEmailOn() {
  return !!CONFIG.RESEND_API_KEY;
}
// Returns whether it went out. A failure is recorded for the admin, never thrown.
async function sendAccountEmail(to, email, employeeId) {
  if (!to) return false;
  try {
    if (!accountEmailOn()) throw new Error('RESEND_API_KEY is not set');
    await sendEmail({ apiKey: CONFIG.RESEND_API_KEY, from: CONFIG.REPORT_EMAIL_FROM, to: [to], ...email });
    return true;
  } catch (err) {
    // The provider's message can quote the address back, so only its status is logged.
    console.error('[login-codes] email failed:', (String(err && err.message).match(/^Resend \d+/) || ['could not send'])[0]);
    await logActivity('account_email_failed', employeeId, '', { actorUsername: '', actorRole: 'system' });
    return false;
  }
}
async function accountByUsername(username) {
  return (await db.prepare('SELECT * FROM users WHERE upper(username) = upper(?)').get(username)) || null;
}
// The login for whatever was typed: "EMP-015", "emp15" or "15".
async function accountForLogin(typed) {
  return (await accountByUsername(typed)) || (await accountByUsername(LOGIN_CODES.loginIdFrom(typed)));
}
// Only logins with no employee profile (the main admin) have a password. Everyone else has
// nowhere to type one, so a hash left over from before codes opens nothing.
function usesPassword(account) {
  return !!account && !account.employee_id;
}
// Where links in account emails point: the live address in production, and whichever host is
// being used on a preview or a developer's machine.
function siteUrl(req) {
  if (process.env.VERCEL_ENV === 'production') return APP_URL;
  return `${req.headers['x-forwarded-proto'] || (process.env.VERCEL ? 'https' : 'http')}://${req.headers.host}`;
}
const loginIdKey = (username) => LOGIN_CODES.hashRequestToken(username.trim().toUpperCase());
// Finds the ID someone typed and what stands between them and a login code (loginStep).
// Every answer reveals something about an ID, so each one counts towards a network limit.
async function lookUpLogin(typed, ip, requestToken) {
  const now = Date.now();
  await db.prepare('DELETE FROM login_codes WHERE created_at < ?').run(now - 2 * LOGIN_CODES.MANAGER_CODE_TTL_MS);
  const seen = await db.prepare("SELECT COUNT(*) AS c FROM login_codes WHERE kind = 'lookup' AND ip = ? AND created_at > ?").get(ip, now - LOGIN_CODES.HOUR_MS);
  if (seen.c >= LOGIN_CODES.LOOKUPS_PER_NETWORK_HOUR) {
    logSecurityEvent('login_lookup_rate_limited', { ip });
    return { step: 'limited', username: typed };
  }
  await db.prepare("INSERT INTO login_codes (kind, user_id, id_key, code_hash, ip, created_at, expires_at) VALUES ('lookup', 0, ?, '', ?, ?, ?)")
    .run(loginIdKey(typed), ip, now, now);
  const account = await accountForLogin(typed);
  const employee = account && account.employee_id ? await getEmployee(account.employee_id) : null;
  const own = employee && requestToken ? await ownVerification(account.id, requestToken) : null;
  // Someone who has left is told so, and gets no further.
  const step = hasLeft(employee, todayStr()) ? 'closed' : LOGIN_CODES.loginStep(employee, own);
  return { step, username: account ? account.username : typed, account, employee, own };
}
// Emails a login code to the verified address. Returns an i18n error key, or null once sent.
async function requestLoginCode(account, employee, ip, requestToken) {
  const now = Date.now();
  const idKey = loginIdKey(account.username);
  const recent = await db.prepare("SELECT ip, created_at FROM login_codes WHERE kind = 'email' AND id_key = ? AND created_at > ?").all(idKey, now - 24 * LOGIN_CODES.HOUR_MS);
  const network = await db.prepare("SELECT COUNT(*) AS c FROM login_codes WHERE kind = 'email' AND ip = ? AND created_at > ?").get(ip, now - LOGIN_CODES.HOUR_MS);
  if (!LOGIN_CODES.canRequestLoginCode(recent, ip, network.c, now)) {
    logSecurityEvent('login_code_rate_limited', { ip });
    return 'auth.error_login_limit';
  }
  const code = LOGIN_CODES.generateCode();
  const row = await db.prepare("INSERT INTO login_codes (kind, user_id, id_key, code_hash, request_hash, ip, created_at, expires_at) VALUES ('email', ?, ?, ?, ?, ?, ?, ?)")
    .run(account.id, idKey, hashPassword(code), LOGIN_CODES.hashRequestToken(requestToken), ip, now, now + LOGIN_CODES.CODE_TTL_MS);
  if (await sendAccountEmail(employee.confirmed_email, LOGIN_CODES.loginCodeEmail(langOf(account), { username: account.username, code }), employee.id)) return null;
  // Still counted by the limits above, but the page mustn't say this one is on its way.
  await db.prepare('UPDATE login_codes SET used_at = ? WHERE id = ?').run(now, row.lastInsertRowid);
  return 'auth.failed_heading';
}
// Whether this browser has a live emailed code for this ID, so the page can say where it went.
async function hasLiveEmailCode(username, requestToken) {
  if (!requestToken) return false;
  return !!(await db.prepare("SELECT 1 FROM login_codes WHERE kind = 'email' AND request_hash = ? AND id_key = ? AND used_at IS NULL AND expires_at > ?")
    .get(LOGIN_CODES.hashRequestToken(requestToken), loginIdKey(username), Date.now()));
}

// --- Verifying an email with a link, without being signed in ---
// This browser's latest request to use an address typed on the login page. A declined one
// comes back too, so the page can say so.
async function ownVerification(userId, requestToken) {
  const row = await db.prepare(
    `SELECT * FROM email_verifications WHERE user_id = ? AND own = 1 AND request_hash = ?
       AND (closed_at IS NULL OR decision = 'declined') AND (verified_at IS NOT NULL OR expires_at > ?)
     ORDER BY id DESC LIMIT 1`
  ).get(userId, LOGIN_CODES.hashRequestToken(requestToken), Date.now());
  return row || null;
}
const closeVerifications = (userId) => ({ sql: 'UPDATE email_verifications SET closed_at = ? WHERE user_id = ? AND closed_at IS NULL', args: [Date.now(), userId] });
// Emails a link that verifies `email`. `request` ({ ip, token }) is given when it was asked
// for on the login page, where it is rate-limited. Returns an i18n error key or null.
// The token goes after a #, which browsers never send, so it stays out of request logs.
async function sendVerifyLink(req, { account, employee, email, own = false, request = null, lang = langOf(account) }) {
  const now = Date.now();
  const ip = request ? request.ip : '';
  const limited = () => { logSecurityEvent('verify_link_rate_limited', { ip }); return 'auth.error_verify_limit'; };
  const hourAgo = now - LOGIN_CODES.HOUR_MS, dayAgo = now - 24 * LOGIN_CODES.HOUR_MS;
  if (request) {
    const recent = await db.prepare("SELECT ip, created_at FROM email_verifications WHERE user_id = ? AND own = ? AND ip <> '' AND created_at > ?").all(account.id, own ? 1 : 0, dayAgo);
    const network = await db.prepare('SELECT COUNT(*) AS c FROM email_verifications WHERE ip = ? AND created_at > ?').get(ip, hourAgo);
    if (!(own ? LOGIN_CODES.canRequestTypedLink(recent, ip, now) : LOGIN_CODES.canRequestLoginCode(recent, ip, network.c, now))) return limited();
  }
  const token = LOGIN_CODES.generateRequestToken();
  // The limits that protect other people are checked in the statement that adds the row, so
  // requests sent at the same moment can't all slip under them.
  const row = await db.prepare(`INSERT INTO email_verifications (user_id, email, own, token_hash, request_hash, ip, created_at, expires_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ? = 0 OR (
      (SELECT COUNT(*) FROM email_verifications WHERE lower(email) = lower(?) AND created_at > ?) < ?
      AND (? = 0 OR ((SELECT COUNT(*) FROM email_verifications WHERE own = 1 AND ip = ? AND created_at > ?) < ?
        AND (SELECT COUNT(*) FROM email_verifications WHERE own = 1 AND created_at > ?) < ?)))`)
    .run(account.id, email, own ? 1 : 0, LOGIN_CODES.hashRequestToken(token), own ? LOGIN_CODES.hashRequestToken(request.token) : '', ip, now, now + LOGIN_CODES.VERIFY_LINK_TTL_MS,
      request ? 1 : 0, email, hourAgo, LOGIN_CODES.VERIFY_LINKS_PER_ADDRESS_HOUR,
      own ? 1 : 0, ip, hourAgo, LOGIN_CODES.TYPED_LINKS_PER_NETWORK_HOUR, dayAgo, LOGIN_CODES.TYPED_LINKS_PER_DAY);
  if (!row.changes) return limited();
  if (await sendAccountEmail(email, LOGIN_CODES.verifyLinkEmail(lang, { url: `${siteUrl(req)}/verify-email#token=${token}` }), employee.id)) return null;
  await db.prepare('UPDATE email_verifications SET closed_at = ? WHERE id = ?').run(now, row.lastInsertRowid);
  return 'auth.error_send';
}
// When the last link still open for the address on file was emailed (epoch ms), or null.
async function verifyLinkSentAt(userId, email) {
  const row = await db.prepare('SELECT MAX(created_at) AS at FROM email_verifications WHERE user_id = ? AND own = 0 AND closed_at IS NULL AND lower(email) = lower(?)').get(userId, email);
  return row.at || null;
}
// 'live', 'done' (used already: people tap a link twice) or 'dead', with its row.
async function verifyLinkState(token) {
  const row = token ? await db.prepare('SELECT * FROM email_verifications WHERE token_hash = ?').get(LOGIN_CODES.hashRequestToken(token)) : null;
  if (!row) return { state: 'dead' };
  if (row.verified_at && row.decision !== 'declined') return { state: 'done', row };
  const live = !row.closed_at && row.expires_at > Date.now() && row.tries < LOGIN_CODES.VERIFY_LINK_MAX_TRIES;
  return { state: live ? 'live' : 'dead', row };
}
// Returns { state } as above, or { error } when the ID typed isn't the one the link is for.
async function useVerifyLink(token, typedId) {
  const { state, row } = await verifyLinkState(token);
  if (state !== 'live') return { state, row };
  // Counted before comparing, in one statement, so parallel guesses can't share a try.
  const claim = await db.prepare('UPDATE email_verifications SET tries = tries + 1 WHERE id = ? AND closed_at IS NULL AND verified_at IS NULL AND tries < ?').run(row.id, LOGIN_CODES.VERIFY_LINK_MAX_TRIES);
  if (!claim.changes) return { state: 'dead' };
  const account = await accountForLogin(typedId);
  if (!account || account.id !== row.user_id) {
    return row.tries + 1 >= LOGIN_CODES.VERIFY_LINK_MAX_TRIES ? { state: 'dead' } : { error: 'auth.link_wrong_id' };
  }
  const employee = await getEmployee(account.employee_id);
  if (!employee || hasLeft(employee, todayStr())) return { state: 'dead' };
  const now = Date.now();
  if (row.own) {
    await db.batch([
      { sql: 'UPDATE email_verifications SET verified_at = ? WHERE id = ?', args: [now, row.id] },
      // Other links this browser asked for: one request is enough for the manager to see.
      { sql: 'UPDATE email_verifications SET closed_at = ? WHERE user_id = ? AND own = 1 AND request_hash = ? AND id <> ? AND closed_at IS NULL', args: [now, row.user_id, row.request_hash, row.id] },
    ]);
    await logActivity('email_approval_asked', employee.id, '', { actorUsername: '', actorRole: 'system' });
    waitUntil(sendApprovalAlert(employee, row.email));
    return { state: 'done', row, account };
  }
  // A manager may have corrected the address after this link went out.
  if (LOGIN_CODES.vouchedEmail(employee).toLowerCase() !== row.email.toLowerCase()) return { state: 'dead' };
  await setVerifiedEmail(account, employee, row.email, [{ sql: 'UPDATE email_verifications SET verified_at = ? WHERE id = ?', args: [now, row.id] }]);
  await logActivity('email_confirmed', employee.id, '', { actorUsername: account.username, actorRole: account.role });
  return { state: 'done', row, account };
}
// Makes `email` the one login codes go to. Codes already sent went to the previous address,
// links still open are for addresses that no longer matter, and the previous address is told.
async function setVerifiedEmail(account, employee, email, statements = []) {
  await db.batch([
    ...statements,
    { sql: 'UPDATE employees SET email = ?, confirmed_email = ? WHERE id = ?', args: [email, email, employee.id] },
    { sql: 'UPDATE login_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', args: [Date.now(), account.id] },
    closeVerifications(account.id),
  ]);
  if (employee.confirmed_email && employee.confirmed_email.toLowerCase() !== email.toLowerCase()) {
    await sendAccountEmail(employee.confirmed_email, LOGIN_CODES.emailChangedEmail(langOf(account), { username: account.username }), employee.id);
  }
}

// --- Approving an email typed on the login page ---
// Nobody approves their own: a manager's request is for someone else to decide.
async function pendingEmailApprovals(viewerEmployeeId) {
  const rows = await db.prepare(
    `SELECT v.id, v.email, v.verified_at, u.id AS user_id, u.username, u.language, u.role, e.id AS employee_id, e.name, e.last_day, e.login_stopped
     FROM email_verifications v JOIN users u ON u.id = v.user_id JOIN employees e ON e.id = u.employee_id
     WHERE v.own = 1 AND v.verified_at IS NOT NULL AND v.closed_at IS NULL AND e.id <> ? ORDER BY v.verified_at`
  ).all(viewerEmployeeId || '');
  return rows.filter(r => !hasLeft(r, todayStr()));
}
async function sendApprovalAlert(employee, email) {
  await emailApprovers({
    employeeId: employee.id, employeeName: employee.name, name: 'Login email', appliedFor: 'a login email',
    field: 'Email', when: email, reason: '', path: '/admin/employee-registration#emailApprovals',
  });
}
async function decideEmailApproval(req, user, id, approve) {
  const request = (await pendingEmailApprovals(user.employeeId)).find(r => r.id === id);
  if (!request) return;
  // Claimed in one statement, so two managers can't decide it both ways.
  const claim = await db.prepare('UPDATE email_verifications SET closed_at = ?, decision = ? WHERE id = ? AND closed_at IS NULL')
    .run(Date.now(), approve ? 'approved' : 'declined', id);
  if (!claim.changes) return;
  await logAdminAction(user.username, approve ? 'approve_email' : 'decline_email', 'employee', request.employee_id, request.name);
  if (!approve) return;
  const account = { id: request.user_id, username: request.username, language: request.language, role: request.role };
  await setVerifiedEmail(account, await getEmployee(request.employee_id), request.email, [
    { sql: 'UPDATE employees SET email_unvouched = 0 WHERE id = ?', args: [request.employee_id] },
  ]);
  await sendAccountEmail(request.email, LOGIN_CODES.emailApprovedEmail(langOf(account), { url: `${siteUrl(req)}/login` }), request.employee_id);
}
function emailApprovalsCard(requests, extra = {}) {
  if (!requests.length) return '';
  const rows = requests.map(r => `
      <div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap;padding:12px 0;border-top:1px solid #EEF1F3;">
        <div style="flex:1;min-width:200px;overflow-wrap:anywhere;"><strong>${escapeHtml(r.name)}</strong> (${escapeHtml(r.employee_id)})<div>${escapeHtml(r.email)}</div></div>
        ${actionButton('/admin/employee/email-approval', { id: r.id, decision: 'approve', ...extra }, 'Approve', '#2E7D32')}
        ${actionButton('/admin/employee/email-approval', { id: r.id, decision: 'decline', ...extra }, 'Decline', '#C62828')}
      </div>`).join('');
  return `
    <div class="card" id="emailApprovals" style="border-color:#E3B15A;padding-bottom:8px;">
      <div style="font-weight:700;margin-bottom:4px;">Emails waiting for approval (${requests.length})</div>
      <p style="color:#5F6B78;font-size:0.9em;margin:0 0 10px;">Someone used these employee IDs at login and asked for codes to go to these emails. Check with the employee first: whoever reads the inbox can log in as them.</p>${rows}
    </div>`;
}
// Returns { account } or { error: i18n key }. Accepts any live code emailed to this browser
// (an earlier one may arrive last) and any live one from a manager.
async function checkLoginCode(username, typed, requestToken) {
  const now = Date.now();
  const found = await accountForLogin(username);
  const account = found && found.employee_id ? found : null;
  const requestHash = requestToken ? LOGIN_CODES.hashRequestToken(requestToken) : '-';
  const mine = "((kind = 'email' AND request_hash = ? AND id_key = ?) OR (kind = 'manager' AND user_id = ?)) AND used_at IS NULL AND expires_at > ?";
  const args = [requestHash, loginIdKey(found ? found.username : username), account ? account.id : -1, now];
  // Counted before comparing, in one statement, so parallel guesses can't share a try.
  const tried = await db.prepare(`UPDATE login_codes SET tries = tries + 1 WHERE ${mine} AND tries < ? RETURNING id, user_id, code_hash`).all(...args, LOGIN_CODES.CODE_MAX_TRIES);
  const code = LOGIN_CODES.cleanCode(typed);
  const match = tried.filter(row => verifyPassword(code, row.code_hash)).find(row => account && row.user_id === account.id);
  if (match) {
    const claim = await db.prepare('UPDATE login_codes SET used_at = ? WHERE id = ? AND used_at IS NULL').run(now, match.id);
    if (claim.changes) {
      await voidLoginCodes(account.id);
      if (hasLeft(await getEmployee(account.employee_id), todayStr())) return { error: 'auth.error_closed' };
      return { account };
    }
  }
  if (tried.length) await logLoginEvent('login_failed', account ? account.username : username, account);
  const left = await db.prepare(`SELECT COUNT(*) AS c, SUM(tries < ?) AS usable FROM login_codes WHERE ${mine} AND kind = 'email'`).get(LOGIN_CODES.CODE_MAX_TRIES, ...args);
  return { error: left.c && !left.usable ? 'auth.error_tries' : 'auth.error_code' };
}
async function voidLoginCodes(userId) {
  await db.prepare('UPDATE login_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL').run(Date.now(), userId);
}
// A one-time code for a manager to read out. Replaces any code still live.
async function issueManagerCode(account) {
  const now = Date.now();
  const code = LOGIN_CODES.generateCode();
  await voidLoginCodes(account.id);
  await db.prepare("INSERT INTO login_codes (kind, user_id, id_key, code_hash, created_at, expires_at) VALUES ('manager', ?, ?, ?, ?, ?)")
    .run(account.id, loginIdKey(account.username), hashPassword(code), now, now + LOGIN_CODES.MANAGER_CODE_TTL_MS);
  return code;
}
async function latestEmailCode(userId) {
  return await db.prepare('SELECT * FROM email_codes WHERE user_id = ? AND used_at IS NULL ORDER BY id DESC LIMIT 1').get(userId);
}
// Sends a code to `email` and puts that address on the employee's profile, unconfirmed.
// Returns an i18n error key, or null when the code is on its way.
async function sendEmailCode(user, employee, email) {
  const now = Date.now();
  const sent = await db.prepare('SELECT COUNT(*) AS c FROM email_codes WHERE user_id = ? AND created_at > ?').get(user.userId, now - LOGIN_CODES.HOUR_MS);
  if (sent.c >= LOGIN_CODES.EMAIL_CODES_PER_HOUR) return 'auth.error_send_limit';
  const code = LOGIN_CODES.generateCode();
  await db.batch([
    { sql: 'UPDATE email_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', args: [now, user.userId] },
    { sql: 'INSERT INTO email_codes (user_id, email, code_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)', args: [user.userId, email, hashPassword(code), now, now + LOGIN_CODES.CODE_TTL_MS] },
    // Typed by whoever is signed in, so not one a manager has vouched for.
    { sql: 'UPDATE employees SET email = ?, email_unvouched = CASE WHEN lower(email) = ? THEN email_unvouched ELSE 1 END WHERE id = ?', args: [email, email, employee.id] },
  ]);
  if (email !== employee.email) await logActivity('email_entered', employee.id);
  return (await sendAccountEmail(email, LOGIN_CODES.confirmEmailEmail(langOf(user), { code }), employee.id)) ? null : 'auth.error_send';
}
// Returns an i18n error key, or null once the address is confirmed.
async function confirmEmailCode(user, employee, typed) {
  const row = await latestEmailCode(user.userId);
  if (!row || row.expires_at <= Date.now()) return 'auth.error_code';
  // Counted before it is compared, in one statement, so parallel guesses can't share a try.
  const claim = await db.prepare('UPDATE email_codes SET tries = tries + 1 WHERE id = ? AND used_at IS NULL AND tries < ?').run(row.id, LOGIN_CODES.CODE_MAX_TRIES);
  if (!claim.changes) return 'auth.error_tries';
  if (!verifyPassword(LOGIN_CODES.cleanCode(typed), row.code_hash)) {
    return row.tries + 1 >= LOGIN_CODES.CODE_MAX_TRIES ? 'auth.error_tries' : 'auth.error_code';
  }
  const account = await db.prepare('SELECT * FROM users WHERE id = ?').get(user.userId);
  await setVerifiedEmail(account, employee, row.email, [{ sql: 'UPDATE email_codes SET used_at = ? WHERE id = ?', args: [Date.now(), row.id] }]);
  await logActivity('email_confirmed', employee.id);
  return null;
}
// Pages before sign-in have no account to read a language from, so it lives in a cookie.
// Returns null when neither the link nor the cookie says.
function chosenLang(req, parsed) {
  const picked = parsed.searchParams.get('lang') || parseCookies(req).lang;
  return picked === 'ta' || picked === 'en' ? picked : null;
}
const langCookieHeader = (lang) => `lang=${lang}; HttpOnly; Path=/; SameSite=Lax; Max-Age=31536000`;
function rememberLang(res, parsed) {
  const picked = parsed.searchParams.get('lang');
  if (picked === 'ta' || picked === 'en') res.setHeader('Set-Cookie', langCookieHeader(picked));
}

async function requiresPasswordChange(userId) {
  const row = await db.prepare('SELECT must_change_password, employee_id FROM users WHERE id = ?').get(userId);
  return usesPassword(row) && !!row.must_change_password;
}

// Demo seed: five placeholder employees (EMP-001..5 / "password123") plus an
// "admin" / "admin123" account. These are fixed, publicly-known credentials, so they
// must never exist on an internet-reachable deployment — must_change_password=1 only
// forces a rotation *after* someone logs in, which is a race the attacker can win.
// Opt-in via SEED_DEMO_DATA=true for local development only; leave it unset everywhere else.
const SEED_DEMO_DATA = process.env.SEED_DEMO_DATA === 'true';

// Production bootstrap: with the demo seed off, a fresh database has no accounts at
// all and nobody can log in. Setting ADMIN_BOOTSTRAP_PASSWORD creates exactly one
// "admin" account with that password (and must_change_password=1) the first time the
// users table is found empty — so the first credential in production is one only you
// know. Unset it again once you have logged in and rotated the password.
const ADMIN_BOOTSTRAP_PASSWORD = process.env.ADMIN_BOOTSTRAP_PASSWORD || '';

// One-time async setup: create schema, run column migrations, sweep long-dead
// sessions, and seed first-run data. Runs once before the server accepts requests
// (CommonJS can't top-level await, and the libSQL client is async).
async function init() {
  await db.exec(SCHEMA_SQL);

  // Column migrations for databases created before these columns existed.
  // branch: the branch a punch was made at ('' for none). deviation: 1 when that isn't
  // the employee's own branch.
  for (const col of ["location TEXT DEFAULT ''", "marked_by TEXT DEFAULT ''", "location_address TEXT DEFAULT ''", "branch TEXT DEFAULT ''", 'deviation INTEGER NOT NULL DEFAULT 0']) {
    try { await db.exec(`ALTER TABLE punches ADD COLUMN ${col}`); } catch { /* already exists */ }
  }
  // No longer read: anyone can punch from outside the office now (as 'remote'). Kept
  // so older databases still match the schema.
  try { await db.exec('ALTER TABLE employees ADD COLUMN onsite_enabled INTEGER NOT NULL DEFAULT 0'); } catch { /* already exists */ }
  // Before → after for an edit, as JSON (see activity-log.js). '' on older entries.
  try { await db.exec("ALTER TABLE activity_log ADD COLUMN changes TEXT NOT NULL DEFAULT ''"); } catch { /* already exists */ }
  try { await db.exec('ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0'); } catch { /* already exists */ }
  // Whether this login has already been shown the "Verify your email" screen.
  try { await db.exec('ALTER TABLE sessions ADD COLUMN email_setup_shown INTEGER NOT NULL DEFAULT 0'); } catch { /* already exists */ }
  // The biometric device's own enrolled user ID (small integer, e.g. "1"), distinct
  // from this app's EMP-00N id, so ADMS pushes can be matched to an employee.
  try { await db.exec('ALTER TABLE employees ADD COLUMN device_pin TEXT'); } catch { /* already exists */ }
  // Existing employees (seeded before this column existed) will have date_joined = NULL —
  // the dashboard/admin views treat that as "unknown", not an error.
  try { await db.exec('ALTER TABLE employees ADD COLUMN date_joined TEXT'); } catch { /* already exists */ }
  try { await db.exec('ALTER TABLE employees ADD COLUMN role TEXT'); } catch { /* already exists */ }
  // References employees.id (the manager), nullable for anyone with no manager
  // (e.g. the most senior person). No FK constraint — SQLite/libSQL enforcement
  // of it would complicate deletes; the registration form only offers real IDs.
  try { await db.exec('ALTER TABLE employees ADD COLUMN reports_to TEXT'); } catch { /* already exists */ }
  try {
    await db.exec('ALTER TABLE employees ADD COLUMN designation TEXT');
    // One-time backfill, only reachable the moment this column is first created: `role`
    // used to be a free-text job title before it was repurposed into a fixed
    // employment-type dropdown (see EMPLOYMENT_TYPES) — preserve any existing value as
    // `designation` instead of silently losing it, then clear the now-stale `role`.
    await db.exec("UPDATE employees SET designation = role, role = NULL WHERE role IS NOT NULL");
  } catch { /* already exists */ }
  try { await db.exec('ALTER TABLE employees ADD COLUMN branch TEXT'); } catch { /* already exists */ }
  // Branches used to be a comma-separated BRANCHES setting (names only). Carry those
  // names over the first time the table is empty, so employees' branches still match.
  if ((await db.prepare('SELECT COUNT(*) AS c FROM branches').get()).c === 0) {
    const legacy = await db.prepare("SELECT value FROM app_settings WHERE key = 'BRANCHES'").get();
    const names = String((legacy && legacy.value) || process.env.BRANCHES || 'Branch 1,Branch 2,Branch 3').split(',').map(x => x.trim()).filter(Boolean);
    for (const [i, name] of [...new Set(names)].entries()) {
      await db.prepare('INSERT OR IGNORE INTO branches (name, sort_order) VALUES (?, ?)').run(name, i);
    }
  }
  // Shift timings per branch: weekday shift_start/shift_end, the 2nd/4th-Saturday half
  // shift sat_start/sat_end, and whether the branch has half Saturdays at all (only LGF
  // does; every other branch works every Saturday in full). Each ALTER is independently
  // safe to re-run on every cold start; the seeding below is deliberately *not* tied to
  // which of them this particular start happened to add.
  for (const col of [
    "shift_start TEXT NOT NULL DEFAULT ''", "shift_end TEXT NOT NULL DEFAULT ''",
    "sat_start TEXT NOT NULL DEFAULT ''", "sat_end TEXT NOT NULL DEFAULT ''",
    'half_saturdays INTEGER NOT NULL DEFAULT 0',
  ]) {
    try { await db.exec(`ALTER TABLE branches ADD COLUMN ${col}`); } catch { /* already exists */ }
  }
  const allEmployeeShifts = await db.prepare('SELECT id, branch, shift_start, shift_end FROM employees').all();
  // Seed any branch that still has no weekday timings: the shift most of its employees
  // already work (09:30-18:30 if none), the old fixed 09:30-13:30 for half Saturdays, and
  // half Saturdays on for LGF only. Keyed on the data rather than on "this start added the
  // column", so a seeding run that fails partway (this is a network-backed db) is retried
  // on the next start instead of leaving branches blank and half Saturdays undecided
  // forever. A branch created on the Branches card always posts timings, so an empty
  // shift_start can only mean "never seeded" — never an admin's choice being overwritten.
  const unseededBranches = await db.prepare("SELECT id, name FROM branches WHERE shift_start = '' OR shift_end = ''").all();
  if (unseededBranches.length) {
    // One transaction: half-seeded branches would hand people hours nobody chose.
    await db.batch(unseededBranches.map(b => {
      const theirs = allEmployeeShifts.filter(e => { const eb = employeeBranches(e.branch); return !eb.all && eb.names.length === 1 && eb.names[0] === b.name; });
      const shift = mostCommonShift(theirs) || DEFAULT_SHIFT;
      return {
        sql: 'UPDATE branches SET shift_start = ?, shift_end = ?, sat_start = ?, sat_end = ?, half_saturdays = ? WHERE id = ?',
        args: [shift.start, shift.end, SATURDAY_HALF_SHIFT.start, SATURDAY_HALF_SHIFT.end, /lgf/.test(String(b.name).toLowerCase()) ? 1 : 0, b.id],
      };
    }));
  }
  // 1 = the employee keeps their own weekday timings at any branch; 0 = they follow the
  // branch they punch in at. Backfilled so nobody's hours change on the day this ships:
  // only someone whose current shift already matches every branch that could apply to
  // them starts out following the branch; everyone else is marked custom.
  try { await db.exec('ALTER TABLE employees ADD COLUMN shift_custom INTEGER NOT NULL DEFAULT 0'); } catch { /* already exists */ }
  // Guarded by the data, not by the ALTER above: a backfill that died partway through
  // would otherwise never run again, and the employees it hadn't reached would silently
  // start following their branch's hours — the one thing this backfill exists to prevent.
  // Re-running marks nobody new, because changing a branch's shift also updates the saved
  // shift of every employee following it (see the Branches card handler), so a follower
  // keeps matching. It settles after the first start that marks anyone.
  const customBackfilled = await db.prepare('SELECT 1 FROM employees WHERE shift_custom = 1 LIMIT 1').get();
  if (!customBackfilled && allEmployeeShifts.length) {
    const branchShift = new Map((await db.prepare('SELECT name, shift_start, shift_end FROM branches').all()).map(b => [b.name, `${b.shift_start}-${b.shift_end}`]));
    const custom = [];
    for (const e of allEmployeeShifts) {
      const eb = employeeBranches(e.branch);
      const names = eb.all || !eb.names.length ? [...branchShift.keys()] : eb.names;
      const own = `${e.shift_start}-${e.shift_end}`;
      const matches = names.length > 0 && names.every(n => branchShift.get(n) === own);
      if (!matches) custom.push({ sql: 'UPDATE employees SET shift_custom = 1 WHERE id = ?', args: [e.id] });
    }
    // One transaction, so there is no state where some people were marked and others
    // weren't — un-batched, a lambda timing out midway would leave exactly that.
    if (custom.length) await db.batch(custom);
  }
  // Existing employees (registered before this column existed) will have mobile = NULL —
  // required going forward on the registration/edit forms, but not backfilled.
  try { await db.exec('ALTER TABLE employees ADD COLUMN mobile TEXT'); } catch { /* already exists */ }
  // Optional, unlike mobile — left NULL for anyone who doesn't have one on file.
  try { await db.exec('ALTER TABLE employees ADD COLUMN email TEXT'); } catch { /* already exists */ }
  // The address its owner has proved they can read, and the only one a login code is sent
  // to. Differs from `email` while a new address is waiting to be verified.
  try { await db.exec('ALTER TABLE employees ADD COLUMN confirmed_email TEXT'); } catch { /* already exists */ }
  // 1 when `email` was typed by the employee rather than a manager (see vouchedEmail). The
  // Activity Log has recorded every one of those since employees could enter an address.
  try {
    await db.exec('ALTER TABLE employees ADD COLUMN email_unvouched INTEGER NOT NULL DEFAULT 0');
    await db.exec("UPDATE employees SET email_unvouched = 1 WHERE id IN (SELECT employee_id FROM activity_log WHERE action = 'email_entered')");
  } catch { /* already exists */ }
  // Leaving and coming back; see employment.js.
  for (const col of ['last_day TEXT', 'login_stopped INTEGER NOT NULL DEFAULT 0', 'left_reason TEXT', 'handover_to TEXT', 'left_settled INTEGER NOT NULL DEFAULT 0', 'away_periods TEXT']) {
    try { await db.exec(`ALTER TABLE employees ADD COLUMN ${col}`); } catch { /* already exists */ }
  }
  // Employee-chosen UI language (English/Tamil) — admin accounts never set this away
  // from the default, since the toggle only renders for role 'employee'.
  try { await db.exec("ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'en'"); } catch { /* already exists */ }
  // Onboarding tour version this employee has already seen (0 = never onboarded).
  // Every account that existed before this column shipped has, by definition,
  // already learned the app some other way — backfill them straight to
  // CURRENT_VERSION so the welcome tour only fires for accounts created after this.
  try {
    await db.exec('ALTER TABLE users ADD COLUMN onboarding_seen_version INTEGER NOT NULL DEFAULT 0');
    await db.exec(`UPDATE users SET onboarding_seen_version = ${ONBOARDING.CURRENT_VERSION}`);
  } catch { /* already exists */ }
  // Whether this account has ever explicitly chosen a language (via the onboarding
  // language screen or the sidebar toggle), as opposed to just sitting on the
  // column's 'en' default. Gates the onboarding language-choice screen — an
  // account that's never onboarded but also never picked a language sees it;
  // everyone else (including every pre-existing account, backfilled here) doesn't.
  try {
    await db.exec('ALTER TABLE users ADD COLUMN language_set INTEGER NOT NULL DEFAULT 0');
    await db.exec('UPDATE users SET language_set = 1');
  } catch { /* already exists */ }
  // Field trips used to be reimbursed on the honor system — any trip an employee logged
  // was final. Existing rows backfill to 'approved' so past reimbursements aren't
  // silently un-approved by this migration; only new trips start 'pending'. Each ALTER
  // gets its own try/catch (not one shared block) so they stay independently safe to
  // re-run on every cold start, regardless of which one landed in an earlier deploy.
  try {
    await db.exec("ALTER TABLE field_trips ADD COLUMN status TEXT NOT NULL DEFAULT 'pending'");
    await db.exec("UPDATE field_trips SET status = 'approved'");
  } catch { /* already exists */ }
  try { await db.exec('ALTER TABLE field_trips ADD COLUMN decided_at TEXT'); } catch { /* already exists */ }

  // Every apply/approve flow keeps the manager's note and who decided, and a request
  // filed again after a rejection points back at the one it replaces (see
  // request-notes.js). Older decisions simply have no note. Field trips get the
  // employee's reason too, which they never had. One try per column, as above.
  for (const table of ['leave_requests', 'permission_requests', 'correction_requests', 'overtime_requests', 'field_trips']) {
    for (const col of ['decision_note TEXT', 'decided_by TEXT', 'previous_request_id INTEGER']) {
      try { await db.exec(`ALTER TABLE ${table} ADD COLUMN ${col}`); } catch { /* already exists */ }
    }
    try { await db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_prev ON ${table}(previous_request_id)`); } catch { /* column missing on a very old db */ }
    // One follow-up per rejection, enforced by the database rather than only checked
    // before the insert, so a double-submitted "Apply again" can't fork the thread.
    try {
      await db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_${table}_prev_once ON ${table}(previous_request_id) WHERE previous_request_id IS NOT NULL`);
    } catch (err) {
      console.warn(`Could not add the one-follow-up index on ${table} (existing duplicate follow-ups?): ${err.message}`);
    }
  }
  try { await db.exec("ALTER TABLE field_trips ADD COLUMN reason TEXT DEFAULT ''"); } catch { /* already exists */ }
  // How many Claude certificate checks a leave request has used (CERTIFICATE_CHECK_LIMIT).
  try { await db.exec('ALTER TABLE leave_requests ADD COLUMN certificate_checks INTEGER NOT NULL DEFAULT 0'); } catch { /* already exists */ }
  // When the certificate image was deleted under the retention rule (certificate-retention.js).
  try { await db.exec('ALTER TABLE leave_certificates ADD COLUMN purged_at TEXT'); } catch { /* already exists */ }

  // Multi-stop trips (field-trip.js). stops is a JSON array of { address, lat, lon, km }
  // where km is the road distance from the stop before; from/to_address keep the first
  // and last place so notifications and older views still read. rate_per_km and amount
  // are frozen when the trip is submitted, so a later rate change never alters a trip
  // already in the books; both stay NULL while no rate is set and on older trips.
  for (const col of ['stops TEXT', 'round_trip INTEGER NOT NULL DEFAULT 0', 'rate_per_km REAL', 'amount REAL']) {
    try { await db.exec(`ALTER TABLE field_trips ADD COLUMN ${col}`); } catch { /* already exists */ }
  }
  // Photos attached to a field trip (receipts, parking slips, site photos), shrunk on
  // the phone before upload. Same storage as Sick Leave certificates.
  await db.exec(`CREATE TABLE IF NOT EXISTS field_trip_photos (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL,
    employee_id TEXT NOT NULL,
    filename TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    data BLOB NOT NULL,
    uploaded_at TEXT NOT NULL
  )`);
  await db.exec('CREATE INDEX IF NOT EXISTS idx_field_trip_photos_trip ON field_trip_photos(trip_id, id)');

  // India's three compulsory national holidays (Republic Day, Independence Day, Gandhi
  // Jayanti) — fixed Gregorian dates, mandated nationwide regardless of state, unlike
  // festival/gazetted holidays which vary by region and aren't seeded here. Idempotent
  // (INSERT OR IGNORE on the date primary key) so this is safe to run every startup;
  // covers a fixed multi-year range rather than just the current year. One multi-row
  // insert instead of 21 separate round trips — this runs on every cold start.
  const nationalHolidayRows = [];
  const nationalHolidayArgs = [];
  for (let year = 2024; year <= 2030; year++) {
    nationalHolidayRows.push('(?, ?)', '(?, ?)', '(?, ?)');
    nationalHolidayArgs.push(
      `${year}-01-26`, 'Republic Day',
      `${year}-08-15`, 'Independence Day',
      `${year}-10-02`, 'Gandhi Jayanti',
    );
  }
  await db.prepare(`INSERT OR IGNORE INTO holidays (date, name) VALUES ${nationalHolidayRows.join(', ')}`).run(...nationalHolidayArgs);

  // Admin actions were logged to admin_audit_log before activity_log existed. Copy them
  // across once so the Activity Log reaches back to the start. admin_audit_log itself is
  // no longer written.
  //
  // The claim has to be atomic, not "is the table empty yet?": on Vercel this file is
  // imported per lambda, so ensureInit only dedupes inside one process and two cold
  // starts can both read an empty table and both copy. Inserting the marker first lets
  // exactly one instance win on the primary key — every other startup step here is
  // idempotent (ADD COLUMN, INSERT OR IGNORE) and this one now is too. It matters
  // because the result is unprunable: the log is append-only by design.
  const backfillClaim = await db.prepare(
    "INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES ('activity_log_backfilled', '1', ?, 'system') ON CONFLICT(key) DO NOTHING"
  ).run(formatTimestamp(new Date()));
  if (backfillClaim.changes > 0) {
    await db.exec(`
      INSERT INTO activity_log (created_at, category, action, employee_id, actor_username, actor_role, target_type, target_id, details)
      SELECT a.created_at, 'admin', a.action,
             CASE WHEN a.target_type = 'employee' THEN a.target_id END,
             a.actor_username, COALESCE(u.role, ''), a.target_type, a.target_id, COALESCE(a.details, '')
      FROM admin_audit_log a LEFT JOIN users u ON u.username = a.actor_username
      ORDER BY a.id
    `);
  }

  // Sweep sessions already past the absolute TTL so restarts don't leave dead rows.
  await db.prepare('DELETE FROM sessions WHERE created_at < ?').run(Date.now() - SESSION_ABSOLUTE_TTL_MS);

  // First-run account setup. Two mutually exclusive paths, both keyed on the database
  // being empty so neither can ever overwrite real data on a later cold start:
  //   - SEED_DEMO_DATA=true         -> the full demo fixture (local development only)
  //   - ADMIN_BOOTSTRAP_PASSWORD    -> a single admin account with a password only you know
  // With neither set, a fresh database stays empty and logs a warning rather than
  // silently creating a well-known credential on a public URL.
  const employeeCount = (await db.prepare('SELECT COUNT(*) AS c FROM employees').get()).c;
  const userCount = (await db.prepare('SELECT COUNT(*) AS c FROM users').get()).c;

  if (SEED_DEMO_DATA && employeeCount === 0) {
    console.warn('SEED_DEMO_DATA=true: seeding demo employees and the admin/admin123 account. Never enable this on a deployment reachable from the internet.');
    for (let i = 1; i <= 5; i++) {
      const id = `EMP-00${i}`;
      await db.prepare('INSERT INTO employees (id, name, shift_start, shift_end) VALUES (?, ?, ?, ?)').run(id, `Employee ${i}`, '09:30', '18:30');
      for (const type of BALANCE_POOL_LEAVE_TYPES) {
        await db.prepare('INSERT INTO leave_balances (employee_id, leave_type, balance) VALUES (?, ?, ?)').run(id, type, DEFAULT_LEAVE_BALANCE[type]);
      }
      await db.prepare('INSERT INTO users (username, password_hash, role, employee_id, must_change_password) VALUES (?, ?, ?, ?, 1)').run(id, hashPassword('password123'), 'employee', id);
    }
    await db.prepare('INSERT INTO users (username, password_hash, role, employee_id, must_change_password) VALUES (?, ?, ?, ?, 1)').run('admin', hashPassword('admin123'), 'admin', null);
  } else if (ADMIN_BOOTSTRAP_PASSWORD && userCount === 0) {
    // Gated on there being no users at all, not just no admin, so this cannot mint a
    // second admin on a database that is already in use.
    await db.prepare('INSERT INTO users (username, password_hash, role, employee_id, must_change_password) VALUES (?, ?, ?, ?, 1)')
      .run('admin', hashPassword(ADMIN_BOOTSTRAP_PASSWORD), 'admin', null);
    console.warn('Bootstrapped the initial "admin" account from ADMIN_BOOTSTRAP_PASSWORD. Log in, change the password, then remove that environment variable.');
  } else if (userCount === 0) {
    console.warn('No user accounts exist and no bootstrap is configured. Set ADMIN_BOOTSTRAP_PASSWORD to create the first admin, or SEED_DEMO_DATA=true for local development.');
  }
}

function formatTimestamp(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}
function parseTimestamp(raw) {
  const [datePart, timePart] = raw.split(' ');
  const [y, mo, d] = datePart.split('-').map(Number);
  const [h, mi, s] = timePart.split(':').map(Number);
  return new Date(y, mo - 1, d, h, mi, s);
}
// See the DEVICE_CLOCK_OFFSET_MINUTES setting — shifts a device-reported "YYYY-MM-DD HH:MM:SS"
// timestamp back by that offset, correctly rolling over date/month/year boundaries.
function correctDeviceTimestamp(raw) {
  const asDate = parseTimestamp(raw);
  asDate.setMinutes(asDate.getMinutes() - CONFIG.DEVICE_CLOCK_OFFSET_MINUTES);
  return formatTimestamp(asDate);
}
// In/out for a punch whose caller didn't say which. Counts only that day's real punches
// before this one, so every day starts with 'in' — the old "flip the last punch ever"
// rule let a stray evening punch turn the next morning's check-in into an 'out'. Auto-
// checkouts are skipped for the same reason computeDayStatus skips them (see
// effectivePunches): a late-arriving real check-out shouldn't be labelled 'in' just
// because the 19:00 auto-checkout got recorded first.
async function inferPunchDirection(employeeId, timestamp) {
  const earlierReal = (await getPunchesForDay(employeeId, timestamp.slice(0, 10)))
    .filter(p => p.source !== 'auto' && p.timestamp < timestamp);
  return earlierReal.length % 2 === 0 ? 'in' : 'out';
}
// A retried device push or a double-tapped Punch button can submit the same
// punch twice; treat two punches for the same employee within a few seconds of
// each other as one event rather than two. Deliberately ignores direction: when
// the caller doesn't specify one (the ADMS device path), it's inferred from
// that day's earlier punches — so a retry landing after the first
// attempt's insert would infer the opposite direction and slip past a
// direction-scoped check entirely, which defeats the point of deduping retries.
const PUNCH_DEDUP_WINDOW_SECONDS = 5;
async function isDuplicatePunch(employeeId, timestamp) {
  const target = parseTimestamp(timestamp).getTime();
  const windowStart = formatTimestamp(new Date(target - PUNCH_DEDUP_WINDOW_SECONDS * 1000));
  const windowEnd = formatTimestamp(new Date(target + PUNCH_DEDUP_WINDOW_SECONDS * 1000));
  const existing = await db.prepare(
    'SELECT 1 FROM punches WHERE employee_id = ? AND timestamp BETWEEN ? AND ? LIMIT 1'
  ).get(employeeId, windowStart, windowEnd);
  return !!existing;
}
// Returns whether a new row was actually inserted — false means an existing
// punch within the dedup window already covers this one, so it was skipped.
// `branch` is the branch the punch was made at ('' for none); `deviation` is whether
// that isn't the employee's own branch.
async function recordPunch(employeeId, timestamp, direction, source, note = '', location = '', markedBy = '', locationAddress = '', branch = '', deviation = false) {
  if (await isDuplicatePunch(employeeId, timestamp)) return false;
  await db.prepare('INSERT INTO punches (employee_id, timestamp, direction, source, note, location, marked_by, location_address, branch, deviation) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(employeeId, timestamp, direction, source, note, location, markedBy, locationAddress, branch, deviation ? 1 : 0);
  await logActivity(direction === 'out' ? 'punch_out' : 'punch_in', employeeId, punchActivityDetails(timestamp, source, note, branch, deviation, locationAddress, location),
    // The device and the 7 PM timer act on their own; a correction is credited to the
    // manager who approved it. Otherwise it's whoever is signed in (the employee).
    source === 'biometric' ? { actorUsername: '', actorRole: 'device' }
      : source === 'auto' ? { actorUsername: '', actorRole: 'system' }
      : {});
  return true;
}
const PUNCH_SOURCE_DESCRIPTIONS = {
  biometric: 'Biometric device', office: 'Punch button', remote: 'Punch button', wifi: 'Punch button',
  correction: 'Approved correction', auto: 'Auto punch-out',
};
// "Punch time 09:31 · Punch button · at Branch 1 (office)". The punch time is spelled
// out because it can differ from when the log line was written — the device catches up
// after an outage, and a correction fills in a past day.
function punchActivityDetails(timestamp, source, note, branch, deviation, locationAddress, location) {
  const parts = [`Punch time ${timestamp}`, PUNCH_SOURCE_DESCRIPTIONS[source] || source];
  if (branch) parts.push(`at ${branch}${deviation ? ' (not their branch)' : source === 'office' ? ' (office)' : ''}`);
  else if (source === 'remote') parts.push(`remote${locationAddress ? `: ${locationAddress}` : location ? `: ${location}` : ''}`);
  if (note && source === 'correction') parts.push(note);
  return parts.join(' · ');
}
async function getEmployeeByDevicePin(pin) {
  return await db.prepare('SELECT * FROM employees WHERE device_pin = ?').get(String(pin));
}
// --- Biometric device outages (office PC or internet down) ---
// The device keeps every punch in its own memory while it can't reach the app. These
// track when it was last heard from, so an outage is visible, and the device is asked to resend that period once it's back.
async function getDeviceStatus(sn) {
  return await db.prepare('SELECT * FROM device_status WHERE sn = ?').get(sn);
}
// Queues a "send me your punches for this period again" command, picked up on the
// device's next /iclock/getrequest poll. Times are app time; the command carries the
// device's own clock (see DEVICE_CLOCK_OFFSET_MINUTES).
async function queueDeviceResync(sn, startTs, endTs, reason, requestedBy = null) {
  const offset = CONFIG.DEVICE_CLOCK_OFFSET_MINUTES;
  const command = buildAttlogQuery(shiftTs(startTs, offset), shiftTs(endTs, offset));
  await db.prepare(
    'INSERT INTO device_commands (sn, command, range_start, range_end, reason, requested_by, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).run(sn, command, startTs, endTs, reason, requestedBy, 'queued', formatTimestamp(new Date()));
}
// Called on every authenticated /iclock request. Writes at most once a minute.
async function recordDeviceContact(sn) {
  const now = new Date();
  const nowTs = formatTimestamp(now);
  const row = await getDeviceStatus(sn);
  if (!row) {
    await db.prepare('INSERT OR IGNORE INTO device_status (sn, last_seen) VALUES (?, ?)').run(sn, nowTs);
    return;
  }
  const gapMinutes = minutesSince(row.last_seen, now);
  if (gapMinutes < 1) return;
  // Conditional on the old value: the device's first few requests after an outage
  // arrive together, and only one of them should record the outage and queue a re-sync.
  const updated = await db.prepare('UPDATE device_status SET last_seen = ? WHERE sn = ? AND last_seen = ?').run(nowTs, sn, row.last_seen);
  if (!updated.changes || gapMinutes < DEVICE_OFFLINE_MINUTES) return;
  await db.prepare('UPDATE device_status SET last_outage_start = ?, last_outage_end = ? WHERE sn = ?').run(row.last_seen, nowTs, sn);
  await queueDeviceResync(sn, shiftTs(row.last_seen, -RESYNC_OVERLAP_MINUTES), nowTs, `Automatic: device back after ${formatDuration(gapMinutes)} offline`);
  console.log(`[adms] device ${sn} back after ${formatDuration(gapMinutes)} offline (since ${row.last_seen}); re-sync queued`);
}
// A re-sync still being worked on: queued, sent and not yet answered (or given up on),
// or answered under a minute ago — its punches may still be on their way in.
async function hasResyncInFlight(sn) {
  const now = new Date();
  const sentCutoff = formatTimestamp(new Date(now.getTime() - DEVICE_COMMAND_TIMEOUT_MINUTES * 60000));
  const doneCutoff = formatTimestamp(new Date(now.getTime() - 60000));
  const row = await db.prepare(
    "SELECT COUNT(*) AS c FROM device_commands WHERE sn = ? AND (status = 'queued' OR (status = 'sent' AND sent_at > ?) OR (status IN ('done', 'failed') AND done_at > ?))"
  ).get(sn, sentCutoff, doneCutoff);
  return Number(row.c) > 0;
}
// Attendance records from either the device's regular push or its reply to a re-sync.
// Counts are added to the re-sync they belong to (cmdId), or else to one sent within
// the timeout, so the Settings card can show what each re-sync brought in.
async function ingestAttlogText(sn, text, cmdId = null) {
  let received = 0, ingested = 0;
  for (const line of String(text).split('\n')) {
    const record = parseAttlogLine(line);
    if (!record) continue;
    received++;
    const employee = await getEmployeeByDevicePin(record.pin);
    if (!employee) {
      // Not the PIN itself: "unmapped" only means no employee has it *yet*, so this
      // is routinely a real enrollee's live credential waiting to be mapped. The
      // timestamp is what diagnoses the gap; /admin/device-pins has the mapping.
      logSecurityEvent('adms_unmapped_pin', { timestamp: record.timestamp });
      continue;
    }
    const { inserted } = await ingestBiometricPunch(employee.id, correctDeviceTimestamp(record.timestamp));
    if (inserted) ingested++;
  }
  if (received > 0) {
    const sentCutoff = formatTimestamp(new Date(Date.now() - DEVICE_COMMAND_TIMEOUT_MINUTES * 60000));
    const target = cmdId
      ? await db.prepare('SELECT id FROM device_commands WHERE id = ? AND sn = ?').get(cmdId, sn)
      : await db.prepare("SELECT id FROM device_commands WHERE sn = ? AND status IN ('sent', 'done') AND sent_at > ? ORDER BY id DESC LIMIT 1").get(sn, sentCutoff);
    if (target) {
      await db.prepare('UPDATE device_commands SET punches_received = punches_received + ?, punches_new = punches_new + ? WHERE id = ?')
        .run(received, ingested, target.id);
    }
  }
  return { received, ingested };
}

// A device punch is made at the branch the device is in (see deviceBranch).
async function ingestBiometricPunch(employeeId, timestamp) {
  const direction = await inferPunchDirection(employeeId, timestamp);
  const employee = await getEmployee(employeeId);
  const branch = deviceBranch();
  const inserted = await recordPunch(employeeId, timestamp, direction, 'biometric', '', '', '', '',
    branch ? branch.name : '', !!branch && isBranchDeviation(employee && employee.branch, branch.name));
  return { direction, inserted };
}
async function createNotification(employeeId, message) {
  await db.prepare('INSERT INTO notifications (employee_id, message, created_at, read) VALUES (?, ?, ?, 0)')
    .run(employeeId, message, formatTimestamp(new Date()));
}
// The request being handled, if any, so a log entry can say who did it and from what
// device without every call site passing req and user along. Empty for work that isn't
// a request, like the 7 PM auto-checkout timer.
const requestContext = new AsyncLocalStorage();

// Never lets a logging failure break the action being logged — the punch or approval
// already happened; a missing log line is the lesser problem.
async function writeActivity({ category, action, employeeId = null, actorUsername, actorRole, targetType = '', targetId = '', details = '', changes = null }) {
  const ctx = requestContext.getStore() || {};
  const user = ctx.user;
  try {
    await db.prepare(
      'INSERT INTO activity_log (created_at, category, action, employee_id, actor_username, actor_role, target_type, target_id, details, ip, user_agent, changes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(
      formatTimestamp(new Date()), category, action, employeeId || null,
      actorUsername !== undefined ? actorUsername : (user ? user.username : ''),
      actorRole !== undefined ? actorRole : (user ? user.role : ''),
      targetType, String(targetId), details,
      ctx.req ? getClientIp(ctx.req) : '',
      ctx.req ? String(ctx.req.headers['user-agent'] || '').slice(0, 300) : '',
      Array.isArray(changes) ? JSON.stringify(changes) : '',
    );
  } catch (err) {
    console.error('[activity-log] could not record', action, err && err.message);
  }
}
// An employee-side event from activity-log.js's ACTIONS (login, punch_in, leave_applied…).
async function logActivity(action, employeeId, details = '', actor = {}) {
  await writeActivity({ category: categoryOf(action), action, employeeId, details, ...actor });
}
// employeeId is whose record the action concerns, when it concerns one. `changes` is
// the before → after list from fieldChanges() for an edit; values of secrets must be
// marked hidden there, since the log is readable in-app and exported to CSV.
async function logAdminAction(actorUsername, action, targetType, targetId, details = '', employeeId = targetType === 'employee' ? targetId : null, changes = null) {
  await writeActivity({ category: 'admin', action, employeeId, actorUsername, targetType, targetId, details, changes });
}
async function getNotifications(employeeId) {
  return await db.prepare('SELECT * FROM notifications WHERE employee_id = ? ORDER BY created_at DESC').all(employeeId);
}
async function getAllNotifications() {
  return await db.prepare('SELECT * FROM notifications ORDER BY created_at DESC').all();
}
async function unreadNotificationCount(employeeId) {
  // `.c` must read off the resolved row, not the pending promise — `await x.get().c`
  // binds the member access before the await, so it silently evaluated to undefined
  // and the nav badge below never showed a count.
  return (await db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE employee_id = ? AND read = 0').get(employeeId)).c;
}
async function unreadNotificationCountAll() {
  return (await db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE read = 0').get()).c;
}
// Casual/Sick are computed
// fresh each call from this calendar month's approved requests (no stored balance to
// read); Comp Off still reads its running balance from leave_balances, unchanged.
async function getLeaveBalanceDisplay(employeeId) {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  const monthStr = String(month).padStart(2, '0');
  const monthStart = `${year}-${monthStr}-01`;
  const monthEnd = `${year}-${monthStr}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;

  const result = [];
  for (const type of MONTHLY_PAID_LEAVE_TYPES) {
    const requests = await db.prepare(
      "SELECT start_date, end_date FROM leave_requests WHERE employee_id = ? AND leave_type = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?"
    ).all(employeeId, type, monthEnd, monthStart);
    let takenThisMonth = 0;
    for (const r of requests) {
      const clippedStart = r.start_date < monthStart ? monthStart : r.start_date;
      const clippedEnd = r.end_date > monthEnd ? monthEnd : r.end_date;
      takenThisMonth += await countLeaveDays(clippedStart, clippedEnd);
    }
    const unpaidThisMonth = Math.max(0, takenThisMonth - MONTHLY_PAID_LEAVE_CAP);
    result.push({
      leave_type: type,
      balance: Math.max(0, MONTHLY_PAID_LEAVE_CAP - takenThisMonth),
      unpaidDays: unpaidThisMonth,
      caption: unpaidThisMonth > 0
        ? `Paid left this month — ${unpaidThisMonth} unpaid day${unpaidThisMonth === 1 ? '' : 's'} taken`
        : 'Paid left this month',
    });
  }
  for (const type of BALANCE_POOL_LEAVE_TYPES) {
    const row = await db.prepare('SELECT balance FROM leave_balances WHERE employee_id = ? AND leave_type = ?').get(employeeId, type);
    result.push({ leave_type: type, balance: row ? row.balance : 0, caption: null });
  }
  return result;
}
async function getLeaveRequests(employeeId) {
  return await db.prepare('SELECT * FROM leave_requests WHERE employee_id = ? ORDER BY requested_at DESC').all(employeeId);
}
async function getAllLeaveRequests() {
  return await db.prepare('SELECT * FROM leave_requests ORDER BY requested_at DESC').all();
}
// Days of leave actually taken across a span: Sundays and declared holidays inside it
// are not leave days, because nobody was due to work them. The rule and the reasoning
// live in countLeaveDaysInRange; this only fetches the holidays it needs.
//
// Until 2026-11-12 this counted raw calendar days, so a Mon-Sun Casual Leave was
// reported as 7 days (6 of them unpaid past the monthly cap) while the Calendar and
// every status-derived figure saw 6 On Leave days and one Week Off. The status is the
// one the employee is shown, so the count moved to match it, not the other way round.
async function countLeaveDays(startDate, endDate) {
  const holidays = await db.prepare('SELECT date FROM holidays WHERE date BETWEEN ? AND ?').all(startDate, endDate);
  return countLeaveDaysInRange(startDate, endDate, new Set(holidays.map(h => h.date)));
}
async function getPermissionRequests(employeeId) {
  return await db.prepare('SELECT * FROM permission_requests WHERE employee_id = ? ORDER BY requested_at DESC').all(employeeId);
}
async function getAllPermissionRequests() {
  return await db.prepare('SELECT * FROM permission_requests ORDER BY requested_at DESC').all();
}
async function getCorrectionRequests(employeeId) {
  return await db.prepare('SELECT * FROM correction_requests WHERE employee_id = ? ORDER BY requested_at DESC').all(employeeId);
}
async function getAllCorrectionRequests() {
  return await db.prepare('SELECT * FROM correction_requests ORDER BY requested_at DESC').all();
}
// From a month's pending + approved corrections (getActiveCorrectionsForMonth).
function summarizeCorrectionUsage(monthCorrections) {
  return {
    used: monthCorrections.filter(c => c.kind !== 'both').length,
    fullDayUsed: monthCorrections.filter(c => c.kind === 'both').length,
  };
}

const CORRECTION_KINDS = ['check_in', 'check_out', 'both'];
// Checks a correction against the day's punches as they are right now. Runs on submit,
// and again on approval (forApproval), since the device can upload the real punch in
// between. forApproval skips the "current month, not in the future" window, which only
// limits what an employee can file — a request filed on the 31st can be approved on the 1st.
// Returns null if valid, else { key, vars } for an i18n 'corrections.err_*' message.
// refiling: an "Apply again" for the same date as a rejected request, within the
// 14-day window (refilingWaiverApplies). The manager's rejection may come after the
// month closed, so the current-month filing rule is lifted — and only that rule: the
// day must still have happened, be after joining, and not have a future time.
async function validateCorrection(employee, c, { excludeId = null, forApproval = false, refiling = false } = {}) {
  const err = (key, vars) => ({ key: `corrections.err_${key}`, vars });
  if (!CORRECTION_KINDS.includes(c.kind)) return err('kind');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date || '')) return err('date');
  const needIn = c.kind !== 'check_out';
  const needOut = c.kind !== 'check_in';
  const isTime = v => /^([01]\d|2[0-3]):[0-5]\d$/.test(v || '');
  if (needIn && !isTime(c.check_in_time)) return err('in_time');
  if (needOut && !isTime(c.check_out_time)) return err('out_time');
  if (c.kind === 'both' && c.check_out_time <= c.check_in_time) return err('out_before_in');
  const today = todayStr();
  if (!forApproval) {
    if (c.date > today) return err('future_date');
    if (!refiling && c.date.slice(0, 7) !== today.slice(0, 7)) return err('other_month');
    if (employee.date_joined && c.date < employee.date_joined) return err('before_joining');
    const nowHHMM = formatTimestamp(new Date()).slice(11, 16);
    if (c.date === today && ((needIn && c.check_in_time > nowHHMM) || (needOut && c.check_out_time > nowHHMM))) return err('future_time');
  }

  const real = (await getPunchesForDay(employee.id, c.date)).filter(p => p.source !== 'auto');
  const first = real.length ? real[0].timestamp.slice(11, 16) : null;
  const last = real.length ? real[real.length - 1].timestamp.slice(11, 16) : null;
  if (c.kind === 'both' && real.length > 0) return err('has_punches');
  if (c.kind === 'check_out') {
    if (real.length % 2 === 0) return err('no_open_checkin');
    if (c.check_out_time <= last) return err('out_before_last', { time: last });
  }
  if (c.kind === 'check_in') {
    // No punches at all is only a missed check-in while the day is still going —
    // on a past day that's "forgot both".
    if (real.length === 0 && c.date !== today) return err('no_punches_use_both');
    if (real.length > 0 && real.length % 2 === 0) return err('day_complete');
    if (real.length > 0 && c.check_in_time >= first) return err('in_after_first', { time: first });
  }

  const duplicate = await db.prepare(
    "SELECT id FROM correction_requests WHERE employee_id = ? AND date = ? AND status IN ('pending', 'approved') AND id != ?"
  ).get(employee.id, c.date, excludeId ?? -1);
  if (duplicate) return err('duplicate');
  if (c.kind === 'both') {
    const month = await getActiveCorrectionsForMonth(employee.id, c.date.slice(0, 7));
    if (month.filter(m => m.kind === 'both' && m.id !== excludeId).length >= FULL_DAY_CORRECTION_MONTHLY_LIMIT) return err('full_day_used');
  }
  return null;
}

// Days this month the employee forgot to check out and hasn't filed a correction for —
// the dashboard nudges them to fix each one.
async function getUncorrectedMissedCheckouts(employeeId) {
  const monthPrefix = todayStr().slice(0, 7);
  const autoDays = await db.prepare(
    "SELECT DISTINCT substr(timestamp, 1, 10) AS d FROM punches WHERE employee_id = ? AND source = 'auto' AND timestamp LIKE ? ORDER BY d ASC"
  ).all(employeeId, `${monthPrefix}%`);
  const filed = new Set((await getActiveCorrectionsForMonth(employeeId, monthPrefix)).map(c => c.date));
  const days = [];
  for (const { d } of autoDays) {
    if (filed.has(d)) continue;
    const status = await computeDayStatus(employeeId, d);
    if (status && status.status === 'Missed Checkout') days.push(d);
  }
  return days;
}
async function getPermissionForDate(employeeId, dateStr) {
  return await db.prepare(
    'SELECT * FROM permission_requests WHERE employee_id = ? AND date = ? ORDER BY requested_at DESC LIMIT 1'
  ).get(employeeId, dateStr);
}
async function getOvertimeRequests(employeeId) {
  return await db.prepare('SELECT * FROM overtime_requests WHERE employee_id = ? ORDER BY requested_at DESC').all(employeeId);
}
async function getAllOvertimeRequests() {
  return await db.prepare('SELECT * FROM overtime_requests ORDER BY requested_at DESC').all();
}

// --- Reasons, manager notes and filing again (shared by leave, permission, corrections,
// overtime and field trips; rules in request-notes.js) ---
// Only these table names are ever interpolated into the SQL below.
const REQUEST_TABLE_NAMES = new Set(['leave_requests', 'permission_requests', 'correction_requests', 'overtime_requests', 'field_trips']);
function requestTable(table) {
  if (!REQUEST_TABLE_NAMES.has(table)) throw new Error(`Unknown request table ${table}`);
  return table;
}
async function getRequestById(table, id) {
  return await db.prepare(`SELECT * FROM ${requestTable(table)} WHERE id = ?`).get(id);
}
// Ids of requests that have already been filed again, so their "Apply again" is gone.
async function reappliedIds(table, employeeId) {
  const rows = await db.prepare(`SELECT previous_request_id AS id FROM ${requestTable(table)} WHERE employee_id = ? AND previous_request_id IS NOT NULL`).all(employeeId);
  return new Set(rows.map(r => r.id));
}
// The rejected request an "Apply again" form points at, checked: { previous } or { errorKey }.
// No previous_request_id at all is a fresh application: { previous: null }.
async function resolveReapply(table, rawPreviousId, employeeId) {
  if (!rawPreviousId) return { previous: null };
  const previous = await getRequestById(table, rawPreviousId);
  const reapplied = previous
    ? !!(await db.prepare(`SELECT id FROM ${requestTable(table)} WHERE previous_request_id = ? LIMIT 1`).get(previous.id))
    : false;
  const errorKey = reapplyError(previous, employeeId, reapplied);
  return errorKey ? { errorKey } : { previous };
}
// Runs an INSERT that may carry previous_request_id. Returns { result }, or
// { duplicate: true } when another submit already filed the follow-up to that rejection.
async function insertFollowUp(run) {
  try { return { result: await run() }; } catch (err) {
    if (isDuplicateFollowUp(err)) return { duplicate: true };
    throw err;
  }
}
// Records the decision only while the request is still pending, so a double-click or two
// managers deciding at once can't decide it twice. Returns true if this call decided it.
async function claimDecision(table, id, status, note, user) {
  const result = await db.prepare(
    `UPDATE ${requestTable(table)} SET status = ?, decided_at = ?, decided_by = ?, decision_note = ? WHERE id = ? AND status = 'pending'`
  ).run(status, formatTimestamp(new Date()), user.username, note, id);
  return !!result.changes;
}
// The note a manager typed on a decide form: { action, note } or { error } (i18n key).
function readDecision(form) {
  const action = form.action === 'approve' || form.action === 'reject' ? form.action : null;
  if (!action) return { error: 'notes.err_action' };
  const note = cleanNote(form.note);
  return note.error ? { error: note.error } : { action, note: note.value };
}
async function sendDecisionError(res, user, errorKey, backPath, activeNav) {
  return sendHtml(res, await pageShell('Note needed', '', activeNav, `
    <div class="card" style="color:#C62828;">${escapeHtml(t(langOf(user), errorKey, { max: NOTE_MAX_LENGTH }))}</div>
    <div class="card"><a href="${escapeHtml(backPath)}">&larr; Back</a></div>`, user));
}
async function sendOwnRequest(res, user, backPath, activeNav) {
  const html = await pageShell('Not allowed', '', activeNav, `
    <div class="card" style="color:#C62828;">${escapeHtml(OWN_REQUEST_MESSAGE)}</div>
    <div class="card"><a href="${escapeHtml(backPath)}">&larr; Back</a></div>`, user);
  res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}
// When claimDecision loses (someone else decided first), say who and how, and hand the
// manager their note back so it isn't silently lost.
async function sendAlreadyDecided(res, user, table, id, note, backPath, activeNav) {
  const r = await getRequestById(table, id);
  const who = r && r.decided_by ? r.decided_by : 'someone else';
  const when = r && r.decided_at ? ` on ${r.decided_at.slice(0, 16)}` : '';
  return sendHtml(res, await pageShell('Already decided', '', activeNav, `
    <div class="card" style="color:#C62828;">This request was already ${escapeHtml(r ? r.status : 'decided')} by ${escapeHtml(who)}${escapeHtml(when)}, so your decision wasn't saved.</div>
    ${r && r.decision_note ? `<div class="card"><strong>Their note:</strong> ${escapeHtml(r.decision_note)}</div>` : ''}
    <div class="card"><strong>Your note (not saved):</strong> ${escapeHtml(note)}</div>
    <div class="card"><a href="${escapeHtml(backPath)}">&larr; Back to the list</a></div>`, user));
}
// Tags the tables holding a decideFormHtml and copies each column heading onto its
// cells, for the stacked phone layout in pageShell's styles.
const DECISION_TABLE_SCRIPT = `<script>
      document.querySelectorAll('.decide-form').forEach(function (form) {
        form.closest('td').classList.add('decision-cell');
        var table = form.closest('table');
        if (table.classList.contains('decision-table')) return;
        table.classList.add('decision-table');
        var heads = table.rows[0].cells;
        for (var i = 1; i < table.rows.length; i++) {
          Array.prototype.forEach.call(table.rows[i].cells, function (cell, n) { cell.dataset.label = heads[n] ? heads[n].textContent : ''; });
        }
      });
    </script>`;
// Approve/Reject with the required note, replacing the old one-click buttons.
function decideFormHtml(actionPath, fields) {
  const ctx = requestContext.getStore();
  if (isOwnRequest(ctx && ctx.user, fields.employee_id)) {
    return '<span style="color:#7C8896;font-size:0.9em;">Waiting for another manager or the admin</span>';
  }
  const inputs = Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(String(v))}">`).join('');
  return `<form method="POST" action="${actionPath}" class="decide-form" style="min-width:140px;">${inputs}
    <textarea name="note" required minlength="3" maxlength="${NOTE_MAX_LENGTH}" rows="2" placeholder="Note for the employee (required)" style="width:100%;box-sizing:border-box;padding:6px;border-radius:6px;border:1px solid #D0D5DA;font:inherit;font-size:0.9em;"></textarea>
    <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px;">
      <button type="submit" name="action" value="approve" style="padding:5px 12px;border-radius:6px;border:1px solid #2E7D32;background:#fff;color:#2E7D32;font-weight:600;cursor:pointer;">Approve</button>
      <button type="submit" name="action" value="reject" style="padding:5px 12px;border-radius:6px;border:1px solid #C62828;background:#fff;color:#C62828;font-weight:600;cursor:pointer;">Reject</button>
    </div>
  </form>`;
}
// Earlier attempts behind a request, each with what the employee said and why it was
// turned down. byId is a Map of already-loaded rows; anything older is fetched.
async function earlierAttemptsHtml(table, request, byId, lang = 'en', describe = null) {
  const chain = await earlierAttempts(request, async id => byId.get(id) || await getRequestById(table, id));
  if (!chain.length) return '';
  const items = chain.map((r, i) => `
    <div style="margin-top:4px;">
      <span style="font-weight:600;">${escapeHtml(t(lang, 'notes.attempt', { n: ordinal(i + 1) }))}${describe ? ` · ${escapeHtml(describe(r))}` : ''}</span><br>
      ${escapeHtml(t(lang, 'notes.their_reason'))} ${escapeHtml(r.reason || '—')}<br>
      ${escapeHtml(t(lang, 'notes.rejected_by', { who: r.decided_by || '—', date: (r.decided_at || '').slice(0, 10) }))} ${escapeHtml(r.decision_note || '—')}
    </div>`).join('');
  return `<div style="border-left:3px solid #D0D5DA;padding:2px 0 2px 8px;margin-top:6px;font-size:0.85em;color:#5F6B7A;">${items}</div>`;
}
function attemptBadge(request, attemptsBefore, lang = 'en') {
  if (!request.previous_request_id) return '';
  return ` <span style="display:inline-block;padding:1px 8px;border-radius:999px;font-size:0.78em;font-weight:600;background:#FFF4E5;color:#8A5300;">${escapeHtml(t(lang, 'notes.attempt', { n: ordinal(attemptsBefore + 1) }))}</span>`;
}
// The manager's note on a decided request, for history tables.
function decisionNoteHtml(r) {
  if (!r.decision_note) return '<span style="color:#9AA5B1;">—</span>';
  return `${escapeHtml(r.decision_note)}${r.decided_by ? `<br><span style="color:#9AA5B1;font-size:0.85em;">${escapeHtml(r.decided_by)}</span>` : ''}`;
}
// What sits under a rejected request on the employee's own page.
function reapplyLinkHtml(href, r, reapplied, lang) {
  if (r.status !== 'rejected') return '';
  if (reapplied.has(r.id)) return `<div style="font-size:0.82em;color:#7C8896;margin-top:4px;">${escapeHtml(t(lang, 'notes.reapplied'))}</div>`;
  return `<div style="margin-top:6px;"><a href="${escapeHtml(href)}" style="font-weight:600;color:#1565C0;">${escapeHtml(t(lang, 'notes.apply_again'))} &rarr;</a></div>`;
}
// Banner above a form opened from "Apply again".
function reapplyBannerHtml(previous, lang, describe) {
  return `<div style="background:#FFF4E5;border-radius:8px;padding:10px 12px;margin-bottom:12px;font-size:0.9em;">
    <div style="font-weight:700;margin-bottom:4px;">${escapeHtml(t(lang, 'notes.reapply_title', { what: describe(previous) }))}</div>
    <div>${escapeHtml(t(lang, 'notes.your_reason'))} ${escapeHtml(previous.reason || '—')}</div>
    <div>${escapeHtml(t(lang, 'notes.manager_note', { who: previous.decided_by || '—' }))} ${escapeHtml(previous.decision_note || '—')}</div>
    <div style="color:#7C8896;margin-top:4px;">${escapeHtml(t(lang, 'notes.reapply_hint'))}</div>
  </div>`;
}

// --- Medical certificates on Sick Leave ---
const CERTIFICATE_LEAVE_TYPE = 'Sick Leave';
const MAX_CERTIFICATE_FORM_BYTES = 3.5 * 1024 * 1024; // a 2MB file, base64, url-encoded
// Newest certificate per leave request, without the file itself.
async function latestCertificatesByRequest(requestIds) {
  if (!requestIds.length) return new Map();
  const rows = await db.prepare(
    `SELECT id, leave_request_id, filename, content_type, size_bytes, uploaded_at, check_status, check_summary, check_findings, checked_at, purged_at
     FROM leave_certificates WHERE leave_request_id IN (${requestIds.map(() => '?').join(',')}) ORDER BY id ASC`
  ).all(...requestIds);
  return new Map(rows.map(r => [r.leave_request_id, r]));
}
// From the hidden certificate_* fields a leave form fills in before submitting:
// { file } (or { file: null } when none was chosen) or { errorKey }.
function readCertificateFields(form) {
  if (!form.certificate_data) return { file: null };
  const contentType = String(form.certificate_type || '');
  if (!ALLOWED_DOCUMENT_CONTENT_TYPES.includes(contentType)) return { errorKey: 'leave.cert_err_type' };
  // Buffer.from(…, 'base64') never throws (it skips bad characters), so check the text.
  const encoded = String(form.certificate_data);
  if (!/^[A-Za-z0-9+/=\s]+$/.test(encoded)) return { errorKey: 'leave.cert_err_type' };
  const data = Buffer.from(encoded, 'base64');
  if (data.length === 0 || data.length > MAX_DOCUMENT_BYTES) return { errorKey: 'leave.cert_err_size' };
  return { file: { filename: String(form.certificate_name || 'certificate').slice(0, 255), contentType, data } };
}
// Saves the certificate and deletes the one it replaces, so a request only ever holds
// its newest file (a replaced 2 MB photo isn't kept around).
async function saveCertificate(leaveRequest, file) {
  const result = await db.prepare(
    'INSERT INTO leave_certificates (leave_request_id, employee_id, filename, content_type, size_bytes, data, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(leaveRequest.id, leaveRequest.employee_id, file.filename, file.contentType, file.data.length, file.data, formatTimestamp(new Date()));
  const id = Number(result.lastInsertRowid);
  await db.prepare('DELETE FROM leave_certificates WHERE leave_request_id = ? AND id != ?').run(leaveRequest.id, id);
  return id;
}
// Claude checks per leave request, automatic and "Check again" together, so retries
// (a blurry photo replaced ten times, a manager re-clicking) can't run up the bill.
const CERTIFICATE_CHECK_LIMIT = 3;
// Runs the Claude check on one stored certificate if the setting is on, and stores the
// result. A failure is stored as 'error' (the manager can press Check again); a function
// timeout leaves it 'not_checked', which offers the same button.
async function runCertificateCheck(certificateId) {
  if (CONFIG.CERTIFICATE_CHECK !== 'on') return null;
  const cert = await db.prepare('SELECT * FROM leave_certificates WHERE id = ?').get(certificateId);
  // A deleted image has nothing to read, and checking it would overwrite the result
  // that was deliberately kept when the image went.
  if (!cert || cert.purged_at) return null;
  const request = await getRequestById('leave_requests', cert.leave_request_id);
  const employee = request && await getEmployee(request.employee_id);
  if (!employee) return null;
  // Take a slot first, atomically, so two uploads at once can't both slip under the limit.
  // Only when there is a key to call: without one checkCertificate returns straight away
  // having called nothing, and switching the check on before pasting the key is the
  // obvious order (the settings page lists them that way). Spending slots on those
  // no-ops would leave a request with none left by the time the key arrived. The result
  // is still recorded either way, so the manager reads why it didn't run.
  if (CONFIG.ANTHROPIC_API_KEY) {
    const slot = await db.prepare('UPDATE leave_requests SET certificate_checks = certificate_checks + 1 WHERE id = ? AND certificate_checks < ?')
      .run(request.id, CERTIFICATE_CHECK_LIMIT);
    if (!slot.changes) return null;
  }
  const data = Buffer.isBuffer(cert.data) ? cert.data : Buffer.from(cert.data);
  const result = await checkCertificate({
    apiKey: CONFIG.ANTHROPIC_API_KEY,
    employeeName: employee.name,
    leaveStart: request.start_date,
    leaveEnd: request.end_date,
    today: todayStr(),
    contentType: cert.content_type,
    dataBase64: data.toString('base64'),
  });
  // purged_at IS NULL: if the nightly deletion ran while this check was in flight, the
  // result kept at deletion stays as it was.
  await db.prepare('UPDATE leave_certificates SET check_status = ?, check_summary = ?, check_findings = ?, checked_at = ? WHERE id = ? AND purged_at IS NULL')
    .run(result.status, result.summary, JSON.stringify(result.findings || []), formatTimestamp(new Date()), certificateId);
  return result;
}
// The check produces advice for the manager, so the employee shouldn't wait for it:
// their form is saved and redirected first, and the check finishes in the background
// (waitUntil keeps the Vercel function alive for it; standalone it simply runs on).
// If it's cut short the certificate stays 'not_checked' and the manager gets Check now.
function checkCertificateLater(certificateId) {
  waitUntil(runCertificateCheck(certificateId).catch(err => console.error('certificate check failed:', err.message)));
}
// Deletes certificate images past the retention period; run from the daily cron.
async function runCertificateRetention() {
  const now = new Date();
  const deleted = await purgeExpiredCertificates(db, formatTimestamp(now), certificatePurgeCutoff(now, formatTimestamp));
  // Each deletion is permanent and concerns health data, so it goes on the record.
  for (const row of deleted) {
    await logActivity('certificate_deleted', row.employee_id,
      `Medical certificate for leave request #${row.leave_request_id} deleted, ${CERTIFICATE_RETENTION_DAYS} days after the decision`,
      { actorUsername: '', actorRole: 'system' });
  }
  return deleted.length;
}
// The manager's view of a Sick Leave request's certificate: link, check result, and a
// Check button when the check is on.
function certificateCellHtml(request, cert, employeeName) {
  if (request.leave_type !== CERTIFICATE_LEAVE_TYPE) return '';
  if (!cert) return `<div style="margin-top:6px;font-size:0.85em;color:#9AA5B1;">No medical certificate attached</div>`;
  if (cert.purged_at) {
    const summary = cert.check_summary ? `<div style="margin-top:2px;">Check said: ${escapeHtml(cert.check_summary)}</div>` : '';
    return `<div style="margin-top:6px;font-size:0.85em;color:#7C8896;">Medical certificate deleted on ${escapeHtml(cert.purged_at.slice(0, 10))}, ${CERTIFICATE_RETENTION_DAYS} days after the decision.${summary}</div>`;
  }
  const link = `<a ${fileLinkAttrs(`/leave/certificate?id=${cert.id}`, 'Medical certificate', `${employeeName} · ${cert.filename}`)} style="font-weight:600;">View medical certificate</a>`;
  const styles = { ok: ['#E8F5E9', '#2E7D32', 'Check: looks right'], flagged: ['#FDECEA', '#C62828', 'Check: needs a look'], error: ['#FFF4E5', '#8A5300', "Check: couldn't run"] };
  let check = '';
  if (styles[cert.check_status]) {
    const [bg, fg, label] = styles[cert.check_status];
    let findings = [];
    try { findings = JSON.parse(cert.check_findings || '[]'); } catch { /* shown as summary only */ }
    const list = findings.length
      ? `<ul style="margin:4px 0 0 16px;padding:0;">${findings.map(f => `<li style="color:${f.ok ? '#2E7D32' : '#C62828'};">${escapeHtml(f.text)}</li>`).join('')}</ul>`
      : `<div>${escapeHtml(cert.check_summary)}</div>`;
    check = `<div style="margin-top:4px;background:${bg};color:${fg};border-radius:6px;padding:6px 8px;font-size:0.85em;"><strong>${label}</strong>${list}<div style="color:#7C8896;margin-top:3px;">Advice only. You decide.</div></div>`;
  } else if (CONFIG.CERTIFICATE_CHECK !== 'on') {
    check = `<div style="font-size:0.82em;color:#9AA5B1;margin-top:2px;">Not checked (automatic check is off)</div>`;
  } else {
    check = `<div style="font-size:0.82em;color:#9AA5B1;margin-top:2px;">Not checked yet</div>`;
  }
  const limitReached = (request.certificate_checks || 0) >= CERTIFICATE_CHECK_LIMIT;
  if (limitReached && CONFIG.CERTIFICATE_CHECK === 'on' && request.status === 'pending') {
    check += `<div style="font-size:0.82em;color:#8A5300;margin-top:2px;">All ${CERTIFICATE_CHECK_LIMIT} automatic checks for this request are used. Open the certificate above and review it yourself.</div>`;
  }
  const recheck = CONFIG.CERTIFICATE_CHECK === 'on' && request.status === 'pending' && !limitReached
    ? actionButton('/leave/certificate/check', { id: cert.id }, cert.check_status === 'not_checked' ? 'Check now' : 'Check again', '#1565C0')
    : '';
  return `<div style="margin-top:6px;font-size:0.9em;">${link}${check}${recheck ? `<div style="margin-top:4px;font-size:0.85em;">${recheck}</div>` : ''}</div>`;
}
// Client side of the certificate picker: shrinks photos (a phone camera shot can be
// several MB) and puts the file into hidden fields, since these forms are plain posts.
// A function, not a constant: MAX_DOCUMENT_BYTES is declared further down the file.
function certificateFormScript() {
  return `
<script>
function certResize(file) {
  return new Promise(function (resolve, reject) {
    var img = new Image(), url = URL.createObjectURL(file);
    img.onload = function () {
      var w = img.naturalWidth, h = img.naturalHeight, max = 1600;
      if (w > max || h > max) { if (w > h) { h = Math.round(h * max / w); w = max; } else { w = Math.round(w * max / h); h = max; } }
      var c = document.createElement('canvas'); c.width = w; c.height = h;
      c.getContext('2d').drawImage(img, 0, 0, w, h); URL.revokeObjectURL(url);
      resolve(c.toDataURL('image/jpeg', 0.85).split(',')[1]);
    };
    img.onerror = function () { reject(new Error('read')); };
    img.src = url;
  });
}
function certFileToBase64(file) {
  return new Promise(function (resolve, reject) {
    var r = new FileReader();
    r.onload = function () { resolve(String(r.result).split(',')[1]); };
    r.onerror = reject; r.readAsDataURL(file);
  });
}
document.querySelectorAll('form[data-cert-form]').forEach(function (form) {
  var busy = false;
  form.addEventListener('submit', function (e) {
    var input = form.querySelector('input[type=file]');
    var file = input && input.files[0];
    if (busy || !file || form.dataset.ready) return;
    e.preventDefault();
    var err = form.querySelector('.cert-error'), btn = form.querySelector('button[type=submit]');
    var isPdf = file.type === 'application/pdf';
    if (!isPdf && !/^image\\//.test(file.type)) { err.textContent = form.dataset.errType; return; }
    busy = true; if (btn) { btn.disabled = true; btn.textContent = form.dataset.busy; }
    (isPdf ? certFileToBase64(file) : certResize(file)).then(function (b64) {
      if (b64.length * 0.75 > ${MAX_DOCUMENT_BYTES}) throw new Error('size');
      form.querySelector('[name=certificate_data]').value = b64;
      form.querySelector('[name=certificate_type]').value = isPdf ? 'application/pdf' : 'image/jpeg';
      form.querySelector('[name=certificate_name]').value = file.name;
      input.value = ''; form.dataset.ready = '1'; form.submit();
    }).catch(function (x) {
      busy = false; if (btn) { btn.disabled = false; btn.textContent = form.dataset.label; }
      err.textContent = x && x.message === 'size' ? form.dataset.errSize : form.dataset.errType;
    });
  });
});
</script>`;
}
function certificateFieldsHtml() {
  return `<input type="file" accept="image/*,application/pdf" style="font-size:0.85em;max-width:230px;">
    <input type="hidden" name="certificate_data"><input type="hidden" name="certificate_type"><input type="hidden" name="certificate_name">
    <div class="cert-error" style="color:#C62828;font-size:0.82em;"></div>`;
}
function certificateFormData(lang, label) {
  return `data-cert-form data-busy="${escapeHtml(t(lang, 'leave.cert_uploading'))}" data-label="${escapeHtml(label)}" data-err-type="${escapeHtml(t(lang, 'leave.cert_err_type'))}" data-err-size="${escapeHtml(t(lang, 'leave.cert_err_size'))}"`;
}
async function getApprovedOvertimeForDate(employeeId, dateStr) {
  return await db.prepare(
    "SELECT * FROM overtime_requests WHERE employee_id = ? AND date = ? AND status = 'approved'"
  ).get(employeeId, dateStr);
}


const OVERTIME_ROUND_MINUTES = 15; // ignore anything under a quarter-hour past shift end

// Overtime is computed independently of await computeDayStatus() — it's a separate signal
// (authorized/unauthorized hours worked beyond the shift), not an attendance status,
// so it never overrides or interacts with Late/Half Day/Present.
async function computeOvertimeMinutes(employee, dateStr, fetchPunches = getPunchesForDay) {
  if (!employedOn(employee, dateStr)) return 0;
  const dayPunches = await fetchPunches(employee.id, dateStr);
  const punches = effectivePunches(dayPunches);
  // Unresolved day (no punches, or an odd count — still "in progress" or a punch error):
  // no verified overtime until the day actually resolves to a real checkout.
  if (punches.length === 0 || punches.length % 2 !== 0) return 0;
  const checkIn = punches[0];
  const checkOut = punches[punches.length - 1];
  // A synthetic auto-checkout is not a real punch — never count it as verified overtime,
  // or "forgot to punch out" quietly becomes free overtime hours. Same for a corrected
  // check-out: it's a time the employee typed in, not one the device recorded.
  if (checkOut.source === 'auto' || checkOut.source === 'correction') return 0;

  const shift = getShiftForDate(employee, dateStr, dayPunches);
  const scheduledMinutes = parseTimeToMinutes(shift.end) - parseTimeToMinutes(shift.start);
  const inMs = new Date(checkIn.timestamp.replace(' ', 'T')).getTime();
  const outMs = new Date(checkOut.timestamp.replace(' ', 'T')).getTime();
  const workedMinutes = (outMs - inMs) / 60000;
  const rawOvertime = Math.max(0, workedMinutes - scheduledMinutes);
  return Math.floor(rawOvertime / OVERTIME_ROUND_MINUTES) * OVERTIME_ROUND_MINUTES;
}

async function isOvertimeAuthorized(employeeId, dateStr) {
  return !!(await getApprovedOvertimeForDate(employeeId, dateStr));
}

function formatMinutesAsHM(minutes) {
  if (!minutes) return '0h';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h}h ${m}m` : `${h}h`;
}

// hoursWorked is stored as decimal hours (e.g. 0.16) — hard to read at a glance, so
// the dashboard/daily-table clock displays convert it to HH:MM instead, matching the
// live in-progress timer's own H:MM:SS style rather than showing raw decimals.
function formatHoursAsClock(hours) {
  const totalMinutes = Math.round((hours || 0) * 60);
  const h = Math.floor(totalMinutes / 60);
  const m = totalMinutes % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

// Cumulative overtime for one employee across a month, split authorized vs unauthorized.
// Mirrors the day-by-day iteration await renderCalendar() already does for await computeDayStatus().
async function computeMonthlyOvertimeSummary(employee, year, month) {
  const monthStr = String(month).padStart(2, '0');
  const daysInMonth = new Date(year, month, 0).getDate();
  const today = todayStr();
  const dateStrs = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
    if (dateStr <= today) dateStrs.push(dateStr); // don't project overtime for future days
  }
  // Same fix as Calendar/Reports: each day's own pair of calls (minutes, then
  // authorized-if-positive) stays sequential, but different days now run
  // concurrently instead of one after another across the whole month.
  const perDay = await Promise.all(dateStrs.map(async dateStr => {
    const minutes = await computeOvertimeMinutes(employee, dateStr);
    if (minutes <= 0) return { minutes: 0, authorized: false };
    return { minutes, authorized: await isOvertimeAuthorized(employee.id, dateStr) };
  }));
  let authorizedMinutes = 0;
  let unauthorizedMinutes = 0;
  for (const { minutes, authorized } of perDay) {
    if (minutes <= 0) continue;
    if (authorized) authorizedMinutes += minutes;
    else unauthorizedMinutes += minutes;
  }
  return { authorizedMinutes, unauthorizedMinutes };
}

// Permission hours are tracked/shown, not enforced — same philosophy as leave balances
// in this app: nothing blocks a request, admin sees the numbers and decides.
const PERMISSION_MONTHLY_CAP_HOURS = 4;
const PERMISSION_DAILY_CAP_HOURS = 2;

// A permission request models "leaving early, not returning for the rest of the shift" —
// hours are derived from the gap between the leave time and shift end, not a separate
// field, so they can never drift out of sync with what was actually requested.
function computePermissionHours(employee, dateStr, leaveTime) {
  const shift = getShiftForDate(employee, dateStr);
  const minutes = parseTimeToMinutes(shift.end) - parseTimeToMinutes(leaveTime);
  return Math.max(0, Math.round((minutes / 60) * 100) / 100);
}

async function computeMonthlyPermissionSummary(employeeId, year, month) {
  const employee = await getEmployee(employeeId);
  const monthStr = String(month).padStart(2, '0');
  const approved = await db.prepare(
    "SELECT date, leave_time FROM permission_requests WHERE employee_id = ? AND status = 'approved' AND date LIKE ?"
  ).all(employeeId, `${year}-${monthStr}-%`);
  const usedHours = Math.round(
    approved.reduce((sum, r) => sum + computePermissionHours(employee, r.date, r.leave_time), 0) * 100
  ) / 100;
  return { usedHours, remainingHours: Math.round((PERMISSION_MONTHLY_CAP_HOURS - usedHours) * 100) / 100 };
}

// --- Admin monthly reports: per-employee punch-in and leave summaries, for the
// admin to review on-screen and export as CSV to send to accounts. ---
function parseMonthParam(parsed) {
  const raw = parsed.searchParams.get('month');
  if (raw && /^\d{4}-\d{2}$/.test(raw)) {
    const [y, m] = raw.split('-').map(Number);
    return { year: y, month: m, monthStr: raw };
  }
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + 1;
  return { year, month, monthStr: `${year}-${String(month).padStart(2, '0')}` };
}

// Batches everything computeDayStatus/computeOvertimeMinutes need for a date range
// into a fixed handful of queries, instead of each employee x day independently
// hitting the live (network-backed Turso) db for punches/breaks/holiday/leave/
// permission. Reports and the admin dashboard used to do N employees x M days x
// (2-4 queries) as live round trips — this fetches everything once and serves
// computeDayStatus/computeOvertimeMinutes from an in-memory index instead.
//
// This intentionally does NOT touch attendance-logic.js: it hands createAttendanceLogic
// a `db`-shaped object that resolves its exact known query shapes from pre-fetched maps,
// so computeDayStatus's logic itself is byte-for-byte the same tested code, just backed
// by memory instead of the network for this call. If attendance-logic.js's internal SQL
// text ever changes shape, the `sql.includes(...)` routing below needs to change with it.
async function createAttendanceSnapshot(rangeStart, rangeEnd, likePrefix) {
  const [employees, punches, breaks, holidays, leaves, permissions, corrections, deviationReviews] = await Promise.all([
    allEmployees(),
    db.prepare('SELECT * FROM punches WHERE timestamp LIKE ? ORDER BY timestamp ASC').all(`${likePrefix}%`),
    db.prepare('SELECT * FROM breaks WHERE start_ts LIKE ? ORDER BY start_ts ASC').all(`${likePrefix}%`),
    db.prepare('SELECT * FROM holidays WHERE date LIKE ?').all(`${likePrefix}%`),
    db.prepare("SELECT * FROM leave_requests WHERE status = 'approved' AND start_date <= ? AND end_date >= ?").all(rangeEnd, rangeStart),
    db.prepare("SELECT * FROM permission_requests WHERE status = 'approved' AND date LIKE ?").all(`${likePrefix}%`),
    // Whole months, even for a one-day range: whether a day's correction is past the
    // monthly limit depends on every other correction filed that month.
    db.prepare("SELECT * FROM correction_requests WHERE status IN ('pending', 'approved') AND date >= ? AND date <= ? ORDER BY id ASC")
      .all(`${rangeStart.slice(0, 7)}-01`, `${rangeEnd.slice(0, 7)}-31`),
    db.prepare('SELECT * FROM deviation_reviews WHERE date LIKE ?').all(`${likePrefix}%`),
  ]);

  const employeeById = new Map(employees.map(e => [e.id, e]));
  function groupByEmpDate(rows, dateOf) {
    const m = new Map();
    for (const r of rows) {
      const key = `${r.employee_id}|${dateOf(r)}`;
      if (!m.has(key)) m.set(key, []);
      m.get(key).push(r);
    }
    return m;
  }
  const punchesByKey = groupByEmpDate(punches, p => p.timestamp.slice(0, 10));
  const breaksByKey = groupByEmpDate(breaks, b => b.start_ts.slice(0, 10));
  const holidayByDate = new Map(holidays.map(h => [h.date, h]));
  const permissionByKey = new Map(permissions.map(p => [`${p.employee_id}|${p.date}`, p]));
  const correctionsByKey = groupByEmpDate(corrections, c => c.date.slice(0, 7));
  const deviationReviewByKey = new Map(deviationReviews.map(r => [`${r.employee_id}|${r.date}`, r]));
  const leavesByEmployee = new Map();
  for (const l of leaves) {
    if (!leavesByEmployee.has(l.employee_id)) leavesByEmployee.set(l.employee_id, []);
    leavesByEmployee.get(l.employee_id).push(l);
  }

  const snapshotDb = {
    prepare(sql) {
      if (sql.includes('FROM employees WHERE id')) {
        return { get: (id) => employeeById.get(id) };
      }
      if (sql.includes('FROM punches WHERE employee_id')) {
        return { all: (employeeId, likeArg) => punchesByKey.get(`${employeeId}|${likeArg.slice(0, 10)}`) || [] };
      }
      if (sql.includes('FROM breaks WHERE employee_id')) {
        return { all: (employeeId, likeArg) => breaksByKey.get(`${employeeId}|${likeArg.slice(0, 10)}`) || [] };
      }
      if (sql.includes('FROM holidays WHERE date')) {
        return { get: (dateStr) => holidayByDate.get(dateStr) };
      }
      if (sql.includes('FROM leave_requests')) {
        return {
          get: (employeeId, dateStr) => (leavesByEmployee.get(employeeId) || [])
            .find(l => dateStr >= l.start_date && dateStr <= l.end_date),
        };
      }
      if (sql.includes('FROM permission_requests')) {
        return { get: (employeeId, dateStr) => permissionByKey.get(`${employeeId}|${dateStr}`) };
      }
      if (sql.includes('FROM correction_requests')) {
        return { all: (employeeId, likeArg) => correctionsByKey.get(`${employeeId}|${likeArg.slice(0, 7)}`) || [] };
      }
      if (sql.includes('FROM deviation_reviews')) {
        return { get: (employeeId, dateStr) => deviationReviewByKey.get(`${employeeId}|${dateStr}`) };
      }
      throw new Error(`createAttendanceSnapshot: unhandled query shape: ${sql}`);
    },
  };

  const snapshotLogic = createAttendanceLogic(snapshotDb, { getBranches: () => CONFIG.BRANCH_LIST, getShiftRulesEffectiveFrom: () => CONFIG.SHIFT_RULES_EFFECTIVE_FROM });
  return {
    employees,
    correctionsFor: (employeeId, monthPrefix) => correctionsByKey.get(`${employeeId}|${monthPrefix}`) || [],
    computeDayStatus: snapshotLogic.computeDayStatus,
    computeOvertimeMinutes: (employee, dateStr) => computeOvertimeMinutes(employee, dateStr, snapshotLogic.getPunchesForDay),
  };
}

// Mirrors the day-by-day iteration computeMonthlyOvertimeSummary() already does —
// same "skip future days" rule, so a report run mid-month doesn't count Upcoming
// days as Absent.
// Shared by all three day-level reports below (summary/grid/muster) — this computes
// each employee x day status ONCE (not 3x independently), backed by a single
// createAttendanceSnapshot() instead of live per-employee-per-day queries, which is
// what made the Reports page slow (see createAttendanceSnapshot's comment above).
async function computeMonthlyStatusGrid(year, month) {
  const monthStr = String(month).padStart(2, '0');
  const daysInMonth = new Date(year, month, 0).getDate();
  const today = todayStr();
  const dateStrs = [];
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
    if (dateStr <= today) dateStrs.push(dateStr);
  }
  const snapshot = await createAttendanceSnapshot(
    `${year}-${monthStr}-01`,
    `${year}-${monthStr}-${String(daysInMonth).padStart(2, '0')}`,
    `${year}-${monthStr}`,
  );
  const perEmployee = await Promise.all(employedInMonth(snapshot.employees, year, month).map(async employee => {
    const statuses = await Promise.all(dateStrs.map(dateStr => snapshot.computeDayStatus(employee.id, dateStr)));
    const overtimeMinutesByDay = await Promise.all(dateStrs.map(dateStr => snapshot.computeOvertimeMinutes(employee, dateStr)));
    const corrections = snapshot.correctionsFor(employee.id, `${year}-${monthStr}`);
    return { employee, statuses, overtimeMinutesByDay, corrections };
  }));
  return { daysInMonth, perEmployee };
}

function computePunchInReport(grid) {
  return grid.perEmployee.map(({ employee, statuses, overtimeMinutesByDay, corrections }) => {
    let present = 0, late = 0, halfDay = 0, absent = 0, totalHours = 0, missedCheckouts = 0;
    for (const status of statuses) {
      if (status.status === 'Present') present++;
      else if (status.status === 'Late') late++;
      else if (status.status === 'Half Day' || status.status === 'Missed Checkout') halfDay++;
      else if (status.status === 'Absent') absent++;
      if (status.missedCheckout) missedCheckouts++;
      totalHours += status.hoursWorked || 0;
    }
    const usage = summarizeCorrectionUsage(corrections);
    const overtimeMinutes = overtimeMinutesByDay.reduce((sum, m) => sum + m, 0);
    return {
      id: employee.id, name: employee.name, lastDay: employee.last_day, present, late, halfDay, absent, missedCheckouts,
      correctionsUsed: `${usage.used} / ${CORRECTION_MONTHLY_LIMIT}${usage.fullDayUsed ? ' + full day' : ''}`,
      correctionsOverLimit: usage.used > CORRECTION_MONTHLY_LIMIT,
      totalHours: Math.round(totalHours * 100) / 100,
      overtimeHours: Math.round((overtimeMinutes / 60) * 100) / 100,
    };
  });
}

async function computeLeaveReport(year, month) {
  const monthStr = String(month).padStart(2, '0');
  const monthStart = `${year}-${monthStr}-01`;
  const monthEnd = `${year}-${monthStr}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`;
  const employees = employedInMonth(await allEmployees(), year, month);
  const rows = await Promise.all(employees.map(async employee => {
    // Leave approved for after their last day was never taken.
    const lastCounted = employee.last_day && employee.last_day < monthEnd ? employee.last_day : monthEnd;
    const requests = await db.prepare(
      "SELECT leave_type, start_date, end_date FROM leave_requests WHERE employee_id = ? AND status = 'approved' AND start_date <= ? AND end_date >= ?"
    ).all(employee.id, lastCounted, monthStart);
    const perType = {};
    for (const type of LEAVE_TYPES) perType[type] = 0;
    for (const r of requests) {
      // Clip the request to the report month — a leave spanning month-end shouldn't
      // count days that fall outside the month being reported.
      const clippedStart = r.start_date < monthStart ? monthStart : r.start_date;
      const clippedEnd = r.end_date > lastCounted ? lastCounted : r.end_date;
      perType[r.leave_type] = (perType[r.leave_type] || 0) + await countLeaveDays(clippedStart, clippedEnd);
    }
    const totalDays = Object.values(perType).reduce((sum, v) => sum + v, 0);
    // Casual/Sick beyond the monthly paid cap is unpaid — see MONTHLY_PAID_LEAVE_TYPES.
    const unpaidDays = MONTHLY_PAID_LEAVE_TYPES.reduce((sum, t) => sum + Math.max(0, (perType[t] || 0) - MONTHLY_PAID_LEAVE_CAP), 0);
    return { id: employee.id, name: employee.name, lastDay: employee.last_day, perType, totalDays, unpaidDays };
  }));
  return rows;
}

function formatHHMM(timestamp) {
  return timestamp ? timestamp.split(' ')[1].slice(0, 5) : null;
}

// Shared between the Punch-In and Muster grids: compact status codes and a
// background tint per status, so both reports read the same way at a glance.
// Late is pink, matching the Calendar (where yellow now means a remote punch-in) —
// the one admins scan for first.
const MUSTER_STATUS_CODE = {
  'Present': 'P', 'Late': 'L', 'Half Day': 'HD', 'Absent': 'A',
  'Week Off': 'WO', 'Holiday': 'H', 'Punch Error': 'PE', 'Active': 'AC', 'On Leave': 'OL',
  'Missed Checkout': 'MC', 'Not Employed': '–',
};
const GRID_CELL_COLOR = {
  'Present': '#E8F5E9',
  'Late': '#FCE4EC',
  'Half Day': '#FBE7DE',
  'Missed Checkout': '#FBE7DE',
  'Absent': '#FDECEA',
  'Week Off': '#F0F0F0',
  'Holiday': '#E0F2F1',
  'Punch Error': '#FDE4E1',
  'Active': '#E3F2FD',
  'On Leave': '#F3E5F5',
  'Upcoming': 'transparent',
  'Not Employed': 'transparent',
};
// Legend printed under each report's CSV, since the page's own explanations don't
// travel with the file. Each lists only what that report can actually show — a day
// with any punch appears in Punch-In Detail as times, never as a bare HD/MC/AC/PE.
const LEGEND_STATUS_TEXT = {
  'Missed Checkout': 'Missed Check-out (counts as Half Day)',
  'Active': 'Active (in progress)',
  'Not Employed': 'Not employed that day',
};
function statusLegend(...statuses) {
  return statuses.map(status => [MUSTER_STATUS_CODE[status], LEGEND_STATUS_TEXT[status] || status]);
}
const REPORT_CSV_LEGENDS = {
  muster: [
    ...statusLegend('Present', 'Late', 'Half Day', 'Missed Checkout', 'Absent', 'Week Off', 'Holiday', 'On Leave', 'Active', 'Punch Error', 'Not Employed'),
    ['Present Count', 'How many employees showed up that day'],
  ],
  punchInDetail: [
    ['09:21-18:35', 'Check-in and check-out time'],
    ['L 09:55-18:35', 'Late'],
    ['09:21-?', 'No check-out: still working today, or a Punch Error on a past day'],
    ['MC 09:21-?', 'Missed Check-out (counts as Half Day)'],
    ...statusLegend('Present', 'Absent', 'Week Off', 'Holiday', 'On Leave', 'Not Employed'),
  ],
  hoursWorked: [
    ['09:05', 'Hours worked that day (HH:MM), check-in to check-out minus breaks'],
    ['MC 09:05', 'Missed Check-out: hours counted only up to the shift end, and the day counts as Half Day until a correction is approved'],
    ...statusLegend('Present', 'Absent', 'Week Off', 'Holiday', 'On Leave', 'Active', 'Punch Error', 'Not Employed'),
  ],
  punchInSummary: [
    ['Half Day', 'Includes uncorrected missed check-outs'],
    ['Missed Check-outs', 'Every day the employee forgot to check out, including ones later corrected'],
    ['Corrections Used', `Pending and approved requests against the monthly limit of ${CORRECTION_MONTHLY_LIMIT}`],
    // Written as the cell reads: a leading "+" would pick up csvField's apostrophe.
    [`1 / ${CORRECTION_MONTHLY_LIMIT} + full day`, 'The one full-day correction is used too'],
  ],
  leave: [
    ['Unpaid Days', `Casual or Sick Leave beyond ${MONTHLY_PAID_LEAVE_CAP} paid day each per month`],
  ],
};
// Present/Late/Half Day/Active all mean "showed up in some form" for headcount purposes.
const MUSTER_PRESENT_STATUSES = new Set(['Present', 'Late', 'Half Day', 'Missed Checkout', 'Active']);

// Grid, not a log: one row per employee, one column per day of the month — each cell
// is that day's check-in/check-out ("L " prefix = late), or the day's status code
// (WO/H/OL/A/...) on days with no punches. Mirrors the Muster report's shape.
function computePunchInGrid(grid) {
  const rows = grid.perEmployee.map(({ employee, statuses }) => {
    const cells = statuses.map(status => {
      let text;
      if (status.checkIn) {
        const inStr = formatHHMM(status.checkIn);
        const outStr = status.checkOut ? formatHHMM(status.checkOut) : '?';
        text = status.status === 'Missed Checkout'
          ? `MC ${inStr}-?`
          : `${status.late ? 'L ' : ''}${inStr}-${outStr}`;
      } else {
        text = MUSTER_STATUS_CODE[status.status] ?? status.status;
      }
      return { text, status: status.status };
    });
    // Days after today (rest of the month) have no status yet — pad so every row
    // still has one cell per calendar day, matching the header.
    while (cells.length < grid.daysInMonth) cells.push({ text: '', status: 'Upcoming' });
    return { id: employee.id, name: employee.name, lastDay: employee.last_day, cells };
  });
  return { daysInMonth: grid.daysInMonth, rows };
}

// Same grid shape as Punch-In Detail, but each cell is that day's net hours worked
// (HH:MM, breaks already subtracted by computeDayStatus) instead of in/out times.
// "MC" marks a missed check-out, counted only up to the shift end. Days without a
// completed in/out pair fall back to a status code.
function computeWorkingHoursGrid(grid) {
  const rows = grid.perEmployee.map(({ employee, statuses }) => {
    let totalMinutes = 0;
    const cells = statuses.map(status => {
      if (status.checkIn && status.checkOut) {
        const minutes = Math.round((status.hoursWorked || 0) * 60);
        totalMinutes += minutes;
        return { text: `${status.status === 'Missed Checkout' ? 'MC ' : ''}${formatHoursAsClock(status.hoursWorked)}`, status: status.status };
      }
      return { text: MUSTER_STATUS_CODE[status.status] ?? status.status, status: status.status };
    });
    while (cells.length < grid.daysInMonth) cells.push({ text: '', status: 'Upcoming' });
    return { id: employee.id, name: employee.name, lastDay: employee.last_day, cells, total: formatHoursAsClock(totalMinutes / 60) };
  });
  return { daysInMonth: grid.daysInMonth, rows };
}

// Muster roll: every employee x every day of the month as a compact status grid,
// with a per-day "how many were in" headcount row — the classic attendance-register
// format, distinct from the Punch-In reports' per-employee totals/times.
function computeMusterReport(grid) {
  const dailyPresentCounts = new Array(grid.daysInMonth).fill(0);
  const rows = grid.perEmployee.map(({ employee, statuses }) => {
    const cells = statuses.map((status, i) => {
      if (MUSTER_PRESENT_STATUSES.has(status.status)) dailyPresentCounts[i]++;
      return { code: MUSTER_STATUS_CODE[status.status] ?? status.status, status: status.status };
    });
    const presentDays = cells.filter(c => MUSTER_PRESENT_STATUSES.has(c.status)).length;
    while (cells.length < grid.daysInMonth) cells.push({ code: '', status: 'Upcoming' });
    return { id: employee.id, name: employee.name, lastDay: employee.last_day, cells, presentDays };
  });
  return { daysInMonth: grid.daysInMonth, rows, dailyPresentCounts };
}

// --- Auto punch-out: an open day gets a synthetic punch-out 15 minutes after that day's shift end ---
// The shift is the one that applied that day (branch they punched in at, or their custom
// timings — see resolveShift), so each person's is due at a different time. The time is
// fixed in advance, so it doesn't matter which caller gets there first or how late:
// the punch is always stamped at the due time. Callers: the outside every-5-minute
// schedule (/internal/punchin-reminder), the daily Vercel crons, the in-process timer
// when running as a long-lived server, and an employee opening their dashboard.
// It never waits for the biometric device: a real punch-out the device uploads later
// replaces the auto one (effectivePunches), and the day updates by itself.
// Also sweeps the previous AUTO_CHECKOUT_CATCHUP_DAYS days: a run that didn't fire or
// failed (2026-09-29: no auto-checkouts for anyone, open days left as Punch Error), or
// a check-in the device only uploaded later, would otherwise stay open forever.
const AUTO_CHECKOUT_CATCHUP_DAYS = 7;
function autoCheckoutClock(ts) { return ts.slice(11, 16); }
// What resolveShift needs to decide a day's shift: the branch timings, and the date from
// which they apply at all (before it, a day is read the way it was when it was worked).
function shiftRules() {
  return { branches: CONFIG.BRANCH_LIST, effectiveFrom: CONFIG.SHIFT_RULES_EFFECTIVE_FROM };
}
// A break the employee never resumed, closed when the day it belongs to is over —
// whether or not that day also needed an auto punch-out. Nothing else ever closes one:
// /api/break only ends a break while the day is still Active, so once the day has
// resolved the employee can't either, and computeDayStatus skips rows with no end_ts, so
// the break quietly counts as time worked. Before this swept every day, anyone who forgot
// to resume and then punched out normally was paid for the break.
async function closeOpenBreak(employee, dateStr, dayPunches, nowTs) {
  const endTs = dayEndTimestamp(employee, dateStr, dayPunches, shiftRules(), nowTs);
  if (!endTs) return; // the day hasn't reached its shift end — this break may still be real
  // max(..., start_ts) because a break can start after the day ended (a late sweep, or a
  // device punch-out that landed earlier than the break): ending one before it began would
  // subtract negative minutes from the day's break total and inflate the hours worked.
  await db.prepare('UPDATE breaks SET end_ts = max(?, start_ts) WHERE employee_id = ? AND end_ts IS NULL AND start_ts LIKE ?')
    .run(endTs, employee.id, `${dateStr}%`);
}
async function performAutoCheckout({ employeeId = null, now = new Date() } = {}) {
  // The branch timings live in CONFIG.BRANCH_LIST; the in-process timer runs outside any
  // request, so make sure they're loaded (cached, so this is usually free).
  await loadSettings();
  const nowTs = formatTimestamp(now);
  const today = todayStr(now);
  const dateStrs = [];
  for (let i = AUTO_CHECKOUT_CATCHUP_DAYS; i >= 0; i--) {
    const d = new Date(now);
    d.setDate(d.getDate() - i);
    dateStrs.push(todayStr(d));
  }
  const since = `${dateStrs[0]} 00:00:00`;
  const employees = employeeId
    ? [await getEmployee(employeeId)].filter(Boolean)
    : await db.prepare('SELECT * FROM employees').all();
  // One query for everyone's recent punches rather than one per employee.
  const recent = employeeId
    ? await db.prepare('SELECT * FROM punches WHERE employee_id = ? AND timestamp >= ? ORDER BY timestamp ASC').all(employeeId, since)
    : await db.prepare('SELECT * FROM punches WHERE timestamp >= ? ORDER BY timestamp ASC').all(since);
  const byEmployee = new Map();
  for (const p of recent) {
    if (!byEmployee.has(p.employee_id)) byEmployee.set(p.employee_id, []);
    byEmployee.get(p.employee_id).push(p);
  }
  // Breaks still running from one of these days, read in one query like the punches so the
  // sweep stays a fixed number of round-trips whatever the headcount. Only the days that
  // actually have one get a closing update.
  const openBreaks = employeeId
    ? await db.prepare('SELECT employee_id, start_ts FROM breaks WHERE employee_id = ? AND end_ts IS NULL AND start_ts >= ?').all(employeeId, since)
    : await db.prepare('SELECT employee_id, start_ts FROM breaks WHERE end_ts IS NULL AND start_ts >= ?').all(since);
  const openBreakDays = new Set(openBreaks.map(b => `${b.employee_id}|${b.start_ts.slice(0, 10)}`));
  let closed = 0;
  for (const emp of employees) {
    const mine = byEmployee.get(emp.id) || [];
    for (const dateStr of dateStrs) {
      if (!employedOn(emp, dateStr)) continue;
      const dayPunches = mine.filter(p => p.timestamp.startsWith(dateStr));
      const dueTs = autoCheckoutDue(emp, dateStr, dayPunches, shiftRules(), nowTs);
      if (dueTs && await recordPunch(emp.id, dueTs, 'out', 'auto', 'auto-checkout')) {
        closed++;
        const when = dateStr === today ? autoCheckoutClock(dueTs) : `${autoCheckoutClock(dueTs)} on ${dateStr}`;
        await createNotification(emp.id, dateStr === today
          ? `You didn't punch out, so you were auto punched-out at ${when}. Still working? Punch out from the dashboard before midnight and it replaces the auto punch-out. Otherwise the day counts as a Half Day until you submit a correction. If you punched out on the biometric device, this updates once the device syncs.`
          : `You didn't punch out, so you were auto punched-out at ${when}. The day counts as a Half Day until you submit a correction from the Corrections page. If you punched out on the biometric device, this updates once the device syncs.`);
        console.log(`Auto punched-out ${emp.id} for ${dateStr} at ${autoCheckoutClock(dueTs)}`);
      }
      if (openBreakDays.has(`${emp.id}|${dateStr}`)) await closeOpenBreak(emp, dateStr, dayPunches, nowTs);
    }
  }
  return closed;
}
async function runScheduledAutoCheckout() {
  try { await settleLeavers(); } catch (err) { console.error('settling leavers failed:', err.message); }
  const closed = await performAutoCheckout();
  return { outcome: 'ran', closed };
}
// --- Request alerts: emails every admin and manager about a new request ---
const APP_URL = 'https://twv-attendance.vercel.app';
// Runs after the response (waitUntil keeps the Vercel function alive for it), so a slow or
// failed email never holds up or loses the request, which is already saved.
function startRequestAlert(table, id) {
  waitUntil(sendRequestAlert(table, Number(id)));
}
async function sendRequestAlert(table, id) {
  if (!CONFIG.RESEND_API_KEY) return;
  let request = null;
  try {
    request = await REQUEST_ALERTS.requestForAlert(db, table, id, todayStr());
  } catch (err) {
    console.error('[request-alerts] could not read the request:', err && err.message);
  }
  if (request) await emailApprovers(request);
}
async function emailApprovers(request) {
  try {
    if (!CONFIG.RESEND_API_KEY) return;
    const to = REQUEST_ALERTS.alertRecipients(await REQUEST_ALERTS.approverAccounts(db, todayStr()), parseRecipients(CONFIG.REQUEST_ALERT_EXTRA_EMAILS) || [], request.employeeId);
    if (to.length === 0) return;
    await sendEmail({ apiKey: CONFIG.RESEND_API_KEY, from: CONFIG.REPORT_EMAIL_FROM, to, ...REQUEST_ALERTS.alertEmail(request, APP_URL) });
  } catch (err) {
    // The provider's message can quote addresses back, so only its status is logged.
    console.error('[request-alerts] email failed:', (String(err && err.message).match(/^Resend \d+/) || ['could not send'])[0]);
    try {
      await logActivity('request_alert_failed', request.employeeId, request.name, { actorUsername: '', actorRole: 'system' });
    } catch { /* the failure is already on the console */ }
  }
}
// Who the alerts reach, so an account with no email doesn't go unnoticed.
async function renderRequestAlertsCard() {
  const accounts = await REQUEST_ALERTS.approverAccounts(db, todayStr());
  const missing = accounts.filter(a => !a.email);
  const rows = accounts.filter(a => a.email).map(a => `<li>${escapeHtml(a.name)}, ${escapeHtml(a.email)}</li>`).join('');
  return `
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;">Who gets request alert emails</div>
      ${CONFIG.RESEND_API_KEY ? '' : '<div style="color:#C62828;font-size:0.9em;margin-bottom:8px;">No emails are being sent: the Resend API key below is empty.</div>'}
      ${rows ? `<ul style="margin:0 0 8px;padding-left:20px;font-size:0.92em;line-height:1.7;">${rows}</ul>` : ''}
      ${missing.length ? `<div style="color:#B26A00;font-size:0.9em;">No email on file, so not emailed: ${missing.map(a => escapeHtml(a.name)).join(', ')}. Add one on the person's employee profile. For a login without a profile, use "Extra request alert emails" below.</div>` : ''}
    </div>`;
}
// --- Daily report emails (10 AM punch-in, 7 PM punch-out), called by Vercel Cron ---
async function renderDailyReport(kind, dateStr) {
  const report = await dailyReport.buildReport(kind, dateStr);
  if (report.skipped) return { report };
  const sn = CONFIG.ZK_DEVICE_SN;
  const device = sn ? await getDeviceStatus(sn) : null;
  const deviceOfflineSince = device && isDeviceOffline(device.last_seen) ? device.last_seen.slice(0, 16) : null;
  return { report, email: renderReportEmail(report, { deviceOfflineSince, appUrl: APP_URL }) };
}
async function runDailyReport(kind) {
  const date = todayStr();
  const to = parseRecipients(CONFIG.REPORT_EMAILS) || [];
  if (to.length === 0 || !CONFIG.RESEND_API_KEY) return 'not_configured';
  const { report, email } = await renderDailyReport(kind, date);
  if (report.skipped) return 'skipped';
  // Claim the day first: if two invocations race, only one sends. A failed send
  // releases the claim so the next run (or a manual retry) can still go out.
  const claim = await db.prepare('INSERT OR IGNORE INTO daily_report_runs (kind, date, sent_at) VALUES (?, ?, ?)')
    .run(kind, date, formatTimestamp(new Date()));
  if (!claim.changes) return 'already_sent';
  try {
    await sendEmail({ apiKey: CONFIG.RESEND_API_KEY, from: CONFIG.REPORT_EMAIL_FROM, to, ...email });
  } catch (err) {
    await db.prepare('DELETE FROM daily_report_runs WHERE kind = ? AND date = ?').run(kind, date);
    throw err;
  }
  console.log(`Daily ${kind} report sent to ${to.length} recipients`);
  return 'sent';
}

// The in-process timer (long-lived server only; on Vercel the callers above do this).
async function checkAndRunAutoCheckout() {
  try { await performAutoCheckout(); } catch (err) { console.error('auto punch-out failed:', err.message); }
}
// The catch-up call and interval are started after init() (see startup at the bottom),
// since the DB schema isn't ready at module load anymore.

// A date taken from the address bar. Anything but a real YYYY-MM-DD gives the
// fallback, so link text never reaches the page or the queries behind it.
function dateParam(raw, fallback) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw || '')) return fallback;
  const parsedDate = new Date(`${raw}T00:00:00Z`);
  return !Number.isNaN(parsedDate.getTime()) && parsedDate.toISOString().slice(0, 10) === raw ? raw : fallback;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// Accepts a bare 10-digit Indian mobile number, optionally prefixed with '+91', '91',
// or a domestic trunk '0'. Returns the bare 10-digit form, or null if invalid — the
// caller is responsible for treating null as a validation error.
function normalizeMobile(raw) {
  const digits = String(raw || '').replace(/[\s-]/g, '');
  const match = digits.match(/^(?:\+?91|0)?([6-9]\d{9})$/);
  return match ? match[1] : null;
}

// Deliberately permissive (no full RFC 5322 check) — this only guards against
// obviously-malformed input, since the field is optional and unverified anyway.
function isValidEmail(str) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(str);
}

// Short tags shown after each punch time on the calendar: [desktop, phone].
// 'on-site' was the old name for what is now a remote punch — same location capture,
// just no longer switched on per employee. Old rows keep the value they were written
// with and are translated on read, rather than rewritten at startup: a rewrite can't be
// undone once new remote punches exist (nothing distinguishes a converted row from a
// genuine one), which would make rolling this release back lossy.
const LEGACY_SOURCE_ALIASES = { 'on-site': 'remote' };
function normalizeSource(source) {
  return LEGACY_SOURCE_ALIASES[source] || source;
}
// Every stored value that reads as a remote punch — for queries, which can't call
// normalizeSource.
const REMOTE_SOURCE_VALUES = ['remote', 'on-site'];
// What the Punch button may send. The server decides between office and remote from
// the location; 'wifi' is only what dashboards from before that still send.
const LOCATED_PUNCH_SOURCES = ['office', 'remote', 'wifi'];

const PUNCH_SOURCE_TAGS = {
  'biometric': ['BIO', 'B'],
  // Punch button within the office radius. 'wifi' is the old IP-matched office punch.
  'office': ['OFFICE', 'O'],
  'wifi': ['WIFI', 'W'],
  'remote': ['REMOTE', 'R'],
  'auto': ['AUTO', 'A'],
  'correction': ['CORR', 'C'],
};
function punchSourceTag(source) {
  const key = normalizeSource(source);
  const [long, short] = PUNCH_SOURCE_TAGS[key] || [String(key).slice(0, 4).toUpperCase(), String(key).slice(0, 1).toUpperCase()];
  return `<span class="cal-src"><span class="cal-long">${escapeHtml(long)}</span><span class="cal-short">${escapeHtml(short)}</span></span>`;
}
function punchSourceName(source, lang) {
  const key = normalizeSource(source);
  return PUNCH_SOURCE_TAGS[key] ? t(lang, `calendar.source.${key}`) : key;
}
// Biometric, office (GPS), WiFi and the 19:00 auto-checkout all happen at the office; a correction
// says nothing about where, so only a remote punch counts as away.
function isRemotePunch(p) {
  return !!p && normalizeSource(p.source) === 'remote';
}
// Which STATUS_STYLE a calendar day uses: Present is split by where they checked in;
// Late stays pink wherever it was.
function calendarStyleKey(status, checkIn) {
  if (status === 'Present' && isRemotePunch(checkIn)) return 'Present (Remote)';
  return status;
}

const STATUS_STYLE = {
  'Present':     { fg: '#2E7D32', bg: '#E8F5E9' },
  // Calendar-only: a Present day whose check-in was remote (see calendarStyleKey).
  'Present (Remote)': { fg: '#7A5C00', bg: '#FFF4C2', dot: '#E0A800' },
  'Late':        { fg: '#AD1457', bg: '#FCE4EC' },
  'Half Day':    { fg: '#C24914', bg: '#FBE7DE' },
  'Missed Checkout': { fg: '#C24914', bg: '#FBE7DE' },
  'Absent':      { fg: '#C62828', bg: '#FDECEA' },
  'Week Off':    { fg: '#616161', bg: '#F0F0F0' },
  'Holiday':     { fg: '#00695C', bg: '#E0F2F1' },
  'Punch Error': { fg: '#B71C1C', bg: '#FDE4E1' },
  'Active':      { fg: '#1565C0', bg: '#E3F2FD' },
  'Upcoming':    { fg: '#9E9E9E', bg: '#FAFAFA' },
  'On Leave':    { fg: '#6A1B9A', bg: '#F3E5F5' },
  'Not Employed': { fg: '#616161', bg: '#F0F0F0' },
};
// `label`, when given, is already caller-composed display text (e.g. a holiday name or
// "Pending (14:00)") and is used verbatim — only the bare status word (the fallback when
// label is omitted) gets translated, since that's the one guaranteed to be one of the
// fixed STATUS_STYLE keys rather than freeform text.
// The Dashboard's balance-card row — leave_type/caption
// come back from getLeaveBalanceDisplay() as canonical English, translated only here
// at render time so the DB/logic side never has to know about language.
function leaveBalanceCardsHtml(balances, lang) {
  return balances.map(b => {
    const label = t(lang, `leave_type.${b.leave_type}`);
    const caption = b.caption == null ? null
      : (b.unpaidDays > 0 ? t(lang, 'leave.caption_paid_left_unpaid', { n: b.unpaidDays }) : t(lang, 'leave.caption_paid_left'));
    return `
    <div style="background:#F5F6F8;border-radius:10px;padding:14px 18px;min-width:130px;">
      <div style="font-size:1.6em;font-weight:700;">${b.balance}</div>
      <div style="color:#7C8896;font-size:0.85em;">${escapeHtml(label)}</div>
      ${caption ? `<div style="color:#9AA5B1;font-size:0.7em;margin-top:2px;">${escapeHtml(caption)}</div>` : ''}
    </div>`;
  }).join('');
}
// The Leave page's fuller cards: what is left, plus what has been used, what is waiting
// for a manager and the year so far. The Dashboard keeps the small cards above.
async function leaveUsageCardsHtml(balances, requests, lang) {
  const today = todayStr();
  const year = today.slice(0, 4);
  const pending = requests.filter(r => r.status === 'pending');
  const from = pending.reduce((min, r) => (r.start_date < min ? r.start_date : min), `${year}-01-01`);
  const to = pending.reduce((max, r) => (r.end_date > max ? r.end_date : max), `${year}-12-31`);
  const holidays = await db.prepare('SELECT date FROM holidays WHERE date BETWEEN ? AND ?').all(from, to);
  const holidayDates = new Set(holidays.map(h => h.date));
  const days = n => t(lang, n === 1 ? 'leave.day_one' : 'leave.day_many', { n });
  const row = (key, n, color) => `
        <div style="display:flex;justify-content:space-between;gap:10px;padding:4px 0;${color ? `color:${color};` : ''}">
          <dt style="${color ? '' : 'color:#5F6B78;'}">${escapeHtml(t(lang, key))}</dt><dd style="margin:0;font-weight:600;white-space:nowrap;">${escapeHtml(days(n))}</dd>
        </div>`;
  return balances.map(b => {
    const usage = leaveUsage(requests, b.leave_type, today, holidayDates);
    const monthly = MONTHLY_PAID_LEAVE_TYPES.includes(b.leave_type);
    return `
    <div style="background:#F5F6F8;border-radius:10px;padding:14px 16px;">
      <div style="font-weight:700;font-size:0.92em;">${escapeHtml(t(lang, `leave_type.${b.leave_type}`))}</div>
      <div style="line-height:1.3;"><span style="font-size:1.7em;font-weight:700;">${b.balance}</span> <span style="font-size:0.85em;color:#5F6B78;">${escapeHtml(t(lang, monthly ? 'leave.card_paid_left' : 'leave.card_left'))}</span></div>
      <dl style="margin:8px 0 0;font-size:0.86em;">${row('leave.card_used_month', usage.usedThisMonth)}${b.unpaidDays > 0 ? row('leave.card_unpaid', b.unpaidDays, '#C62828') : ''}${row('leave.card_awaiting', usage.pendingDays)}${row('leave.card_taken_year', usage.takenThisYear)}
      </dl>
    </div>`;
  }).join('');
}
function statusBadge(status, label, lang = 'en') {
  const s = STATUS_STYLE[status] || STATUS_STYLE['Upcoming'];
  return `<span style="display:inline-block;padding:3px 10px;border-radius:999px;font-size:0.82em;font-weight:600;color:${s.fg};background:${s.bg};">${escapeHtml(label || t(lang, `status.${status}`))}</span>`;
}

// A punch's location cell: shows the reverse-geocoded address when available (falling
// back to raw coords), always linking to the exact coordinates on a map for precision.
// `short` keeps just the address's first part (the area), with the full one on hover,
// for narrow table columns.
function locationCell(p, short = false) {
  const label = p.location_address || p.location;
  if (!label) return '—';
  const mapQuery = p.location || p.location_address;
  const shown = short && p.location_address ? p.location_address.split(',')[0].trim() : label;
  return `<a href="https://www.google.com/maps?q=${encodeURIComponent(mapQuery)}" target="_blank" rel="noopener" title="${escapeHtml(label)}">${escapeHtml(shown)}</a>`;
}

// Colours for where a punch was made: green for the employee's own branch, red for a
// branch that isn't theirs (a deviation), amber for anywhere else.
const PLACE_STYLE = {
  own: 'background:#E8F5E9;color:#2E7D32;',
  deviation: 'background:#FDECEA;color:#C62828;',
};
function placePill(kind, text) {
  return `<span style="display:inline-block;padding:1px 7px;border-radius:6px;font-weight:600;white-space:nowrap;${PLACE_STYLE[kind]}">${escapeHtml(text)}</span>`;
}
// Where a punch was made, for admin tables: the branch name when it was at one,
// otherwise a remote punch shows its location.
function punchPlaceHtml(p, employee = null) {
  if (p.deviation) {
    const own = employee && !employeeBranches(employee.branch).all ? employeeBranchLabel(employee.branch) : '';
    return `${placePill('deviation', `⚠ ${p.branch}`)}${own ? `<br><span style="color:#C62828;white-space:nowrap;">Theirs: ${escapeHtml(own)}</span>` : ''}`;
  }
  if (p.branch) return placePill('own', p.branch);
  if (isRemotePunch(p)) return `<span style="color:#7A5C00;font-weight:600;">Remote</span><br><span style="display:inline-block;max-width:70px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:bottom;">${locationCell(p, true)}</span>`;
  if (p.source === 'correction') return 'Correction';
  if (p.source === 'auto') return 'Auto check-out';
  return 'Office';
}
// Where a deviation day stands with the managers, for the dashboard.
const DEVIATION_DECISION_LABELS = { accepted: 'Accepted', absent: 'Rejected: Absent', half_day: 'Rejected: Half Day' };
function deviationStateHtml(deviation, dateStr) {
  if (deviation === 'pending') return `<a href="/admin/deviations" style="color:#C62828;font-weight:600;white-space:nowrap;">Needs review →</a>`;
  if (deviation === 'accepted') return '<span style="color:#7C8896;">Deviation accepted</span>';
  return `<span style="color:#C62828;font-weight:600;">Deviation ${escapeHtml(DEVIATION_DECISION_LABELS[deviation].toLowerCase())}</span>`;
}
// The admin dashboard's "Where" cell: where the day's check-in and check-out were.
function punchedFromCell(status, employee = null) {
  if (!status.checkInPunch) return '<span style="color:#9AA5B1;">—</span>';
  const lines = [`In: ${punchPlaceHtml(status.checkInPunch, employee)}`];
  if (status.checkOutPunch) lines.push(`Out: ${punchPlaceHtml(status.checkOutPunch, employee)}`);
  if (status.deviation) lines.push(deviationStateHtml(status.deviation, status.date));
  return lines.join('<br>');
}

// A same-origin POST wrapped to look and sit like the plain text links it replaces —
// state-changing actions must be POST (see docs/designs/security-hardening.md, item 2),
// so a bare <a href> can no longer trigger them.
function actionButton(actionPath, fields, label, color, marginRight = false) {
  const inputs = Object.entries(fields).map(([k, v]) => `<input type="hidden" name="${escapeHtml(k)}" value="${escapeHtml(String(v))}">`).join('');
  return `<form method="POST" action="${actionPath}" style="display:inline-block;${marginRight ? 'margin-right:12px;' : ''}">${inputs}<button type="submit" style="background:none;border:none;padding:0;font:inherit;cursor:pointer;color:${color};font-weight:600;text-decoration:none;">${escapeHtml(label)}</button></form>`;
}

async function allEmployees() {
  return await db.prepare('SELECT * FROM employees ORDER BY id').all();
}

// Everyone still working here. allEmployees() also has the people who have left, for
// records, reports and names in history.
async function currentEmployees() {
  const today = todayStr();
  return (await allEmployees()).filter(e => !hasLeft(e, today));
}
// Everyone who worked here at some point in the month, so someone who left partway
// through stays in that month's figures.
function employedInMonth(employees, year, month) {
  const prefix = `${year}-${String(month).padStart(2, '0')}`;
  return employees.filter(e => employedBetween(e, `${prefix}-01`, `${prefix}-${String(new Date(year, month, 0).getDate()).padStart(2, '0')}`));
}
// Finishes off anyone whose last working day is over (see settleStatements). Runs with
// the 5-minute auto punch-out schedule, and when the employee list is opened.
async function settleLeavers() {
  for (const employee of await leaversToSettle(db, todayStr())) {
    await db.batch(settleStatements(employee, formatTimestamp(new Date()), Date.now()));
  }
}

const ACCOUNT_ROLES = ['employee', 'manager'];

// Employee-linked accounts only ('admin' has employee_id = null and is never reached
// through this map) - batched for the registration page's employee list so it is one
// query rather than one per row.
async function accountRolesByEmployeeId() {
  const rows = await db.prepare("SELECT employee_id, role FROM users WHERE employee_id IS NOT NULL").all();
  return Object.fromEntries(rows.map(r => [r.employee_id, r.role]));
}

async function accountRoleForEmployee(employeeId) {
  const row = await db.prepare('SELECT role FROM users WHERE employee_id = ?').get(employeeId);
  return (row && row.role) || 'employee';
}

async function employeeSwitcher(currentId, basePath) {
  const today = todayStr();
  // Someone who has left is listed only while their own page is open.
  const options = (await allEmployees()).filter(e => e.id === currentId || !hasLeft(e, today)).map(e =>
    `<option value="${escapeHtml(e.id)}" ${e.id === currentId ? 'selected' : ''}>${escapeHtml(e.name)} (${escapeHtml(e.id)})${hasLeft(e, today) ? ', left' : ''}</option>`
  ).join('');
  return `<select onchange="location.href='${basePath}?employee_id=' + this.value" style="font-size:0.95em;padding:6px 10px;border-radius:6px;border:1px solid #D0D5DA;">${options}</select>`;
}

const ADMIN_TABLE_VIEWS = ['dashboard', 'leave', 'remote-punches', 'activity-log', 'permission', 'corrections', 'overtime', 'notifications', 'device-pins', 'field-trip', 'employee-registration', 'reports', 'calendar-company', 'settings', 'approve', 'people', 'more']; // table pages — no single-employee switcher here

async function pageShell(title, employeeId, activeNav, bodyHtml, user, opts = {}) {
  const isAdmin = isManagementRole(user);
  const lang = langOf(user);
  const showSwitcher = isAdmin && !ADMIN_TABLE_VIEWS.includes(activeNav);
  // Onboarding only ever shows on an employee's own dashboard — it anchors to
  // elements (#onbHoursCard, #navCalendar, ...) that only that page guarantees.
  // opts.forceOnboardingTour replays the tour on demand without touching the
  // stored seen-version, so replaying never marks a real "what's new" as read.
  let onboardingKind = null;
  if (!isAdmin && user && activeNav === 'dashboard') {
    if (opts.forceOnboardingTour) onboardingKind = 'tour';
    else if (user.onboardingSeenVersion === 0) onboardingKind = 'tour';
    else if (user.onboardingSeenVersion < ONBOARDING.CURRENT_VERSION) onboardingKind = 'whats-new';
  }
  // The very first onboarding screen an employee who's never chosen a language
  // sees is a language picker, not the welcome sheet — picking persists via the
  // same /settings/language route the sidebar toggle uses, then the page reloads
  // and the welcome sheet renders directly in that language. Gated on
  // languageSet rather than the tour/replay distinction, so it shows exactly
  // once ever, and a mid-tour reload or a later replay never asks again.
  const showLanguagePicker = onboardingKind === 'tour' && !!user && !user.languageSet;
  const unreadCount = !isAdmin && user ? await unreadNotificationCount(employeeId) : 0;
  const waitingTotal = isAdmin ? await decisionsWaiting(user) : 0;
  const pendingDocs = (!isAdmin && employeeId) ? await pendingDocumentCount(employeeId) : 0;
  // A same-page-return POST toggle, same pattern as calendarViewToggle — no separate
  // settings page, just flips the account's language and redirects right back.
  const currentPath = `/${activeNav === 'calendar-company' ? 'calendar' : activeNav}?employee_id=${encodeURIComponent(employeeId)}`;
  const langToggle = (!isAdmin && user) ? `
    <form method="POST" action="/settings/language?return=${encodeURIComponent(currentPath)}" style="display:flex;gap:6px;">
      <button type="submit" name="lang" value="en" style="flex:1;padding:5px 0;border-radius:6px;border:1px solid ${lang === 'en' ? '#1565C0' : '#D0D5DA'};background:${lang === 'en' ? '#E3F2FD' : '#fff'};color:${lang === 'en' ? '#1565C0' : '#4C5A68'};font-weight:700;font-size:0.82em;cursor:pointer;">EN</button>
      <button type="submit" name="lang" value="ta" style="flex:1;padding:5px 0;border-radius:6px;border:1px solid ${lang === 'ta' ? '#1565C0' : '#D0D5DA'};background:${lang === 'ta' ? '#E3F2FD' : '#fff'};color:${lang === 'ta' ? '#1565C0' : '#4C5A68'};font-weight:700;font-size:0.82em;cursor:pointer;">தமிழ்</button>
    </form>` : '';
  const emailBanner = user && activeNav === 'dashboard' ? await emailBannerHtml(user) : '';
  const isStaff = !!user && !isAdmin;
  const staffEmployee = isStaff ? await getEmployee(user.employeeId) : null;
  const logout = user ? { href: '/logout', label: `${t(lang, 'nav.logout')} (${escapeHtml(user.username)})` } : null;
  // The account link. The main admin login has no employee record and keeps a password;
  // everyone else signs in by email, so their link is to change it.
  const emailLink = user && user.confirmedEmail && accountEmailOn() ? [{ href: '/email-setup', label: t(lang, 'nav.change_email') }] : [];
  const staffMenu = isStaff ? [
    { href: '/notifications', label: `${t(lang, 'nav.notifications')}${unreadCount ? ` (${unreadCount})` : ''}` },
    { href: '/documents', label: `${t(lang, 'nav.documents')}${pendingDocs ? ` (${pendingDocs})` : ''}` },
    { href: '/dashboard?tour=1', label: t(lang, 'onboarding.replay_tour') },
    ...emailLink, logout,
  ] : [];
  const managerEmployee = isAdmin && user.employeeId ? await getEmployee(user.employeeId) : null;
  const managerName = isAdmin ? ((managerEmployee && managerEmployee.name) || user.username) : '';
  const managerMenu = isAdmin ? [
    ...(user.employeeId ? emailLink : [{ href: '/change-password', label: t(lang, 'nav.change_password') }]),
    logout,
  ] : [];
  const switcher = showSwitcher ? await employeeSwitcher(employeeId, '/' + activeNav) : '';
  return `<html lang="${lang}"><head><title>${escapeHtml(title)}</title>
    ${PWA_HEAD_TAGS}
    <style>
      body { font-family: -apple-system, "Segoe UI", sans-serif; background: #F5F6F8; color: #1B2430; margin: 0; }
      .main { display: flex; justify-content: center; }
      .wrap { max-width: 720px; width: 100%; padding: 24px; box-sizing: border-box; }
      .card { background: #fff; border: 1px solid #E1E5E9; border-radius: 12px; padding: 20px; margin-bottom: 16px; overflow-x: auto; }
      /* 16px stops iOS Safari's auto-zoom-on-focus; max-width keeps this app's
         several fixed-px-width inputs from overflowing on narrow phones. */
      input, select, button { font-size: 16px; max-width: 100%; box-sizing: border-box; }
      table { border-collapse: collapse; width: 100%; }
      th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid #EEF1F3; font-size: 0.92em; }
      th { color: #7C8896; font-size: 0.78em; text-transform: uppercase; letter-spacing: 0.04em; }
      /* Day-by-day report grids (Punch-In Detail, Muster): thin boxed cells, all the
         same size within a table (table-layout:fixed + widths on the header row),
         rather than the plain row-list styling above. */
      /* The request a Review link points at. */
      tr:target > td { background: #E3F2FD; }
      tr[id^="request-"] { scroll-margin-top: 90px; }
      .grid-table { table-layout: fixed; width: auto; font-size: 0.85em; }
      .grid-table th, .grid-table td { border: 1px solid #E1E5E9; padding: 5px 4px; text-align: center; white-space: nowrap; }
      .grid-table th:first-child, .grid-table td:first-child { text-align: left; width: 170px; }
      /* Calendar punch times: a source tag after each time, short letter on phones. */
      .cal-src { display: inline-block; font-size: 0.85em; font-weight: 700; padding: 0 4px; border-radius: 4px; background: rgba(255,255,255,0.75); margin-left: 3px; color: #1B2430; }
      .cal-short { display: none; }
      .cal-legend .cal-src { background: #EEF1F3; margin: 0 3px 0 0; }
      .cal-day.has-times { cursor: pointer; }
      .cal-day.cal-selected { box-shadow: inset 0 0 0 2px #1B2430; }
      @media (max-width: 640px) {
        .activity-changes { grid-template-columns: 1fr !important; }
        .wrap { padding: 12px 16px calc(24px + env(safe-area-inset-bottom)); }
        /* 7 equal columns leave ~45px each on a phone — too tight for the
           dashboard's default padding/font to hold a word like "Upcoming". */
        .cal-grid { gap: 4px; }
        .cal-grid > div { padding: 5px 3px !important; min-height: 42px !important; font-size: 0.9em; }
        .cal-grid .cal-status { font-size: 0.62em !important; line-height: 1.15; }
        /* No room for the status word and two times: the colour carries the status
           (see the legend), and source tags shrink to one letter. */
        .cal-grid .has-times .cal-status { display: none; }
        .cal-grid .cal-times { font-size: 0.6em !important; }
        .cal-grid .cal-long, .cal-legend .cal-long { display: none; }
        .cal-grid .cal-short, .cal-legend .cal-short { display: inline; }
        /* Approval tables (tagged by DECISION_TABLE_SCRIPT): one stacked block per
           request, so the manager's note and buttons get the full width instead of
           sitting in a last column off the right edge. */
        .decision-table, .decision-table tbody, .decision-table tr { display: block; }
        .decision-table tr:first-child { display: none; }
        .decision-table tr { padding: 14px 0; border-bottom: 1px solid #D0D5DA; }
        .decision-table tr:last-child { border-bottom: 0; padding-bottom: 0; }
        .decision-table td { display: flow-root; border: 0; padding: 4px 0 4px 112px; overflow-wrap: anywhere; min-width: 0 !important; }
        .decision-table td::before { content: attr(data-label); float: left; width: 104px; margin-left: -112px; color: #7C8896; font-weight: 400; white-space: normal; }
        .decision-table td:first-child, .decision-table td.decision-cell { padding-left: 0; }
        .decision-table td:first-child::before, .decision-table td.decision-cell::before { content: none; }
        /* Under 16px, iOS zooms the page in when the box is tapped. */
        .decide-form textarea { font-size: 16px !important; min-height: 76px; }
        .decide-form button { flex: 1; min-height: 44px; }
      }
      ${user ? HEADER_CSS : ''}${isStaff ? STAFF_CSS : ''}${isAdmin ? MANAGER_CSS : ''}
    </style></head>
    <body class="${isStaff ? 'staff' : isAdmin ? 'mgr' : ''}">
    ${isStaff
      ? staffHeader({ activeNav, title, name: staffEmployee && staffEmployee.name, menu: staffMenu, extra: langToggle, hasAlert: unreadCount > 0, t: key => t(lang, key), escapeHtml })
      : isAdmin ? managerHeader({ activeNav, title, name: managerName, menu: managerMenu, waiting: waitingTotal, escapeHtml }) : ''}
    <div class="main">
      <div class="wrap">
        ${switcher ? `<div style="margin-bottom:12px;">${switcher}</div>` : ''}
        ${emailBanner}${bodyHtml}
      </div>
    </div>
    ${isStaff ? STACK_SCRIPT : ''}${isAdmin ? MENU_SCRIPT : ''}
    ${bodyHtml.includes('class="decide-form"') ? DECISION_TABLE_SCRIPT : ''}
    ${bodyHtml.includes('data-file-viewer=') ? fileViewerHtml(lang) : ''}
    ${IOS_INSTALL_SHEET_HTML}
    ${ANDROID_INSTALL_SHEET_HTML}
    ${onboardingKind ? renderOnboardingOverlay(onboardingKind, lang, user, employeeId, showLanguagePicker) : ''}
    </body></html>`;
}

// The first-login guided tour and the "what's new" delta modal, both driven by
// onboarding-content.js. Rendered as an overlay on top of the real dashboard
// markup pageShell already produced — coachmarks anchor to elements already on
// that page (nav links, dashboard cards), so a step is skipped client-side
// (ALL_STEPS.filter) if this employee's config doesn't render that element
// (e.g. no punch button configured yet), instead of pointing at nothing.
function renderOnboardingOverlay(kind, lang, user, employeeId, showLanguagePicker) {
  if (kind === 'tour' && showLanguagePicker) {
    // Bilingual by necessity — we don't yet know which language to render in.
    // Submits through the same /settings/language route the sidebar toggle
    // uses, so picking here is indistinguishable from picking there: it
    // persists language_set = 1 and the page reloads straight into the
    // welcome sheet, already in the chosen language.
    const returnPath = `/dashboard?employee_id=${encodeURIComponent(employeeId)}`;
    const langBtn = (value, label) => `
      <form method="POST" action="/settings/language?return=${encodeURIComponent(returnPath)}" style="flex:1;">
        <button type="submit" name="lang" value="${value}" style="width:100%;padding:16px 0;border-radius:10px;border:1px solid #D0D5DA;background:#fff;color:#1B2430;font-weight:700;font-size:15px;cursor:pointer;">${label}</button>
      </form>`;
    return `
    <div id="onbLangPick" style="position:fixed;inset:0;z-index:200;background:rgba(15,20,25,0.45);display:flex;align-items:flex-end;">
      <div style="width:100%;max-width:480px;margin:0 auto;background:#fff;border-radius:20px 20px 0 0;padding:26px 22px 24px;box-sizing:border-box;box-shadow:0 -10px 28px rgba(15,20,25,0.18);">
        <div style="width:42px;height:42px;border-radius:11px;background:#E3F2FD;color:#1565C0;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:16px;margin-bottom:16px;">WV</div>
        <h3 style="margin:0 0 4px;font-size:18px;">Choose your language</h3>
        <h3 style="margin:0 0 8px;font-size:18px;">மொழியைத் தேர்ந்தெடுக்கவும்</h3>
        <p style="margin:0 0 20px;font-size:13.5px;line-height:1.55;color:#4C5A68;">You can change this anytime from the menu. / இதை மெனுவிலிருந்து எப்போது வேண்டுமானாலும் மாற்றலாம்.</p>
        <div style="display:flex;gap:10px;">${langBtn('en', 'English')}${langBtn('ta', 'தமிழ்')}</div>
      </div>
    </div>`;
  }
  if (kind === 'tour') {
    const steps = ONBOARDING.ENTRIES
      .filter(e => e.tourStep)
      .map(e => ({ anchor: e.tourStep.anchor, text: t(lang, e.tourStep.key) }));
    return `
    <div id="onbWelcome" style="position:fixed;inset:0;z-index:200;background:rgba(15,20,25,0.45);display:flex;align-items:flex-end;">
      <div style="width:100%;max-width:480px;margin:0 auto;background:#fff;border-radius:20px 20px 0 0;padding:26px 22px 24px;box-sizing:border-box;box-shadow:0 -10px 28px rgba(15,20,25,0.18);">
        <div style="width:42px;height:42px;border-radius:11px;background:#E3F2FD;color:#1565C0;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:16px;margin-bottom:16px;">WV</div>
        <h3 style="margin:0 0 8px;font-size:18px;">${escapeHtml(t(lang, 'onboarding.welcome_title', { name: (user && user.username) || '' }))}</h3>
        <p style="margin:0 0 20px;font-size:13.5px;line-height:1.55;color:#4C5A68;">${escapeHtml(t(lang, 'onboarding.welcome_body'))}</p>
        <button onclick="onbStart()" style="width:100%;background:#1565C0;color:#fff;border:none;border-radius:9px;padding:13px 0;font-weight:700;font-size:14px;margin-bottom:10px;cursor:pointer;">${escapeHtml(t(lang, 'onboarding.welcome_cta'))}</button>
        <div onclick="onbFinish()" style="text-align:center;font-size:12.5px;color:#7C8896;font-weight:600;cursor:pointer;">${escapeHtml(t(lang, 'onboarding.welcome_skip'))}</div>
      </div>
    </div>
    <div id="onbSpot" style="display:none;position:fixed;border:2px solid #E2711D;border-radius:14px;box-shadow:0 0 0 4000px rgba(15,20,25,0.55);z-index:201;pointer-events:none;"></div>
    <div id="onbCard" style="display:none;position:fixed;background:#1B2430;color:#fff;border-radius:12px;padding:14px 16px;width:250px;max-width:calc(100vw - 32px);box-shadow:0 10px 26px rgba(0,0,0,0.3);z-index:202;box-sizing:border-box;">
      <div id="onbStepTag" style="font-size:10.5px;color:#E2711D;letter-spacing:0.05em;margin-bottom:6px;"></div>
      <div id="onbStepText" style="font-size:12.5px;line-height:1.5;color:#DCE3EA;margin-bottom:12px;"></div>
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <button onclick="onbFinish()" style="background:none;border:none;color:#8A97A5;font-weight:700;font-size:11.5px;cursor:pointer;padding:0;">${escapeHtml(t(lang, 'onboarding.skip_tour'))}</button>
        <button id="onbNextBtn" onclick="onbNext()" style="background:none;border:none;color:#E2711D;font-weight:700;font-size:11.5px;cursor:pointer;padding:0;"></button>
      </div>
    </div>
    <script>
      (function() {
        var ALL_STEPS = ${JSON.stringify(steps)};
        var NEXT_LABEL = ${JSON.stringify(t(lang, 'onboarding.next'))};
        var FINISH_LABEL = ${JSON.stringify(t(lang, 'onboarding.finish_cta'))};
        var STEP_LABEL = ${JSON.stringify(t(lang, 'onboarding.step_of'))};
        var steps = [];
        var idx = -1;
        function place() {
          var step = steps[idx];
          var el = document.querySelector(step.anchor);
          if (!el) { onbNext(); return; }
          var r = el.getBoundingClientRect();
          var pad = 6;
          var spot = document.getElementById('onbSpot');
          spot.style.display = 'block';
          spot.style.top = (r.top - pad) + 'px';
          spot.style.left = (r.left - pad) + 'px';
          spot.style.width = (r.width + pad * 2) + 'px';
          spot.style.height = (r.height + pad * 2) + 'px';
          var card = document.getElementById('onbCard');
          card.style.display = 'block';
          document.getElementById('onbStepTag').textContent = STEP_LABEL.replace('{{n}}', idx + 1).replace('{{total}}', steps.length);
          document.getElementById('onbStepText').textContent = step.text;
          document.getElementById('onbNextBtn').textContent = (idx === steps.length - 1) ? FINISH_LABEL : NEXT_LABEL;
          var spaceBelow = window.innerHeight - r.bottom;
          var top = spaceBelow > 170 ? r.bottom + 14 : Math.max(14, r.top - 140);
          var left = Math.min(Math.max(16, r.left), window.innerWidth - 266);
          card.style.top = top + 'px';
          card.style.left = left + 'px';
        }
        window.onbStart = function() {
          document.getElementById('onbWelcome').style.display = 'none';
          steps = ALL_STEPS.filter(function(s) { return document.querySelector(s.anchor); });
          idx = -1;
          window.onbNext();
        };
        window.onbNext = function() {
          idx++;
          if (idx >= steps.length) { window.onbFinish(); return; }
          var el = document.querySelector(steps[idx].anchor);
          el.scrollIntoView({ block: 'center', behavior: 'smooth' });
          setTimeout(place, 220);
        };
        window.onbFinish = function() {
          var w = document.getElementById('onbWelcome'); if (w) w.style.display = 'none';
          var s = document.getElementById('onbSpot'); if (s) s.style.display = 'none';
          var c = document.getElementById('onbCard'); if (c) c.style.display = 'none';
          fetch('/onboarding/ack', { method: 'POST' });
        };
      })();
    </script>`;
  }

  // 'whats-new': only entries newer than what this employee has already seen —
  // never the full history, and never the tour again.
  const items = ONBOARDING.ENTRIES.filter(e => e.whatsNew && e.version > user.onboardingSeenVersion);
  const rows = items.map(e => `
      <div style="display:flex;gap:10px;padding:10px 0;border-top:1px solid #EEF0F2;">
        <span style="flex-shrink:0;font-family:monospace;font-size:9.5px;font-weight:700;color:#B26A00;background:#FFF3E0;padding:2px 6px;border-radius:5px;height:fit-content;margin-top:2px;">${escapeHtml(t(lang, 'onboarding.whatsnew_tag'))}</span>
        <div style="font-size:12.5px;color:#333e48;line-height:1.5;">${escapeHtml(t(lang, e.whatsNew.key))}</div>
      </div>`).join('');
  return `
    <div id="onbWhatsNew" style="position:fixed;inset:0;z-index:200;background:rgba(15,20,25,0.45);display:flex;align-items:center;justify-content:center;padding:22px;">
      <div style="background:#fff;border-radius:16px;padding:22px;width:100%;max-width:380px;box-shadow:0 16px 40px rgba(0,0,0,0.25);box-sizing:border-box;">
        <h3 style="margin:0 0 4px;font-size:16.5px;">${escapeHtml(t(lang, 'onboarding.whatsnew_title'))}</h3>
        <div style="font-size:12px;color:#7C8896;margin-bottom:6px;">${escapeHtml(t(lang, 'onboarding.whatsnew_subtitle'))}</div>
        <div>${rows}</div>
        <button onclick="fetch('/onboarding/ack',{method:'POST'}).then(function(){document.getElementById('onbWhatsNew').remove();})" style="width:100%;background:#1565C0;color:#fff;border:none;border-radius:9px;padding:13px 0;font-weight:700;font-size:14px;cursor:pointer;margin-top:16px;">${escapeHtml(t(lang, 'onboarding.whatsnew_dismiss'))}</button>
      </div>
    </div>`;
}

// The small centred page used before sign-in and by the code, email and password screens.
// `langLinks` is { en, ta } hrefs for pages before sign-in; `returnPath` is for signed-in
// employees, whose choice is saved on their account instead.
function authPage({ title, lang, langLinks = null, returnPath = null, error = null, success = null, body }) {
  const pill = (l) => `padding:4px 10px;border-radius:6px;border:1px solid ${lang === l ? '#1565C0' : '#D0D5DA'};background:${lang === l ? '#E3F2FD' : '#fff'};color:${lang === l ? '#1565C0' : '#4C5A68'};font-weight:700;font-size:0.8em;text-decoration:none;cursor:pointer;`;
  const names = { en: 'English', ta: 'தமிழ்' };
  const toggle = langLinks
    ? ['en', 'ta'].map(l => `<a href="${escapeHtml(langLinks[l])}" lang="${l}" style="${pill(l)}">${names[l]}</a>`).join('')
    : returnPath
      ? `<form method="POST" action="/settings/language?return=${encodeURIComponent(returnPath)}" style="display:flex;gap:6px;">${['en', 'ta'].map(l => `<button type="submit" name="lang" value="${l}" lang="${l}" class="plain" style="${pill(l)}">${names[l]}</button>`).join('')}</form>`
      : '';
  return `<html lang="${lang}"><head><title>${escapeHtml(title)}</title>
    ${PWA_HEAD_TAGS}
    <style>
      body { font-family: -apple-system, "Segoe UI", sans-serif; background: #F5F6F8; color: #1B2430; margin: 0; display: flex; align-items: center; justify-content: center; min-height: 100vh; padding: 16px; box-sizing: border-box; }
      .box { background: #fff; border: 1px solid #E1E5E9; border-radius: 12px; padding: 28px; width: 340px; max-width: 100%; box-sizing: border-box; }
      form { margin: 0; }
      .box h2 { margin: 0 0 10px; overflow-wrap: anywhere; }
      .box p { color: #5F6B78; font-size: 0.9em; line-height: 1.5; margin: 0 0 10px; overflow-wrap: anywhere; }
      .box p.error { color: #C62828; } .box p.success { color: #1B5E20; background: #E8F5E9; padding: 9px 11px; border-radius: 8px; }
      input { width: 100%; padding: 9px; border-radius: 6px; border: 1px solid #D0D5DA; margin-top: 4px; box-sizing: border-box; font-size: 16px; }
      label { display: block; margin-top: 10px; font-size: 0.85em; color: #5F6B78; }
      button:not(.plain) { width: 100%; margin-top: 18px; padding: 12px; border-radius: 8px; border: none; background: #1565C0; color: #fff; font: inherit; font-weight: 600; cursor: pointer; }
      .steps { list-style: none; margin: 0 0 14px; padding: 0; }
      .steps li { display: flex; gap: 10px; align-items: center; padding: 5px 0; font-size: 0.9em; color: #5F6B78; }
      .steps i { font-style: normal; flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 12px; font-weight: 700; background: #E9EDF1; }
      .steps .done i { background: #E8F5E9; color: #1B5E20; }
      .steps .now { color: #1B2430; font-weight: 600; } .steps .now i { background: #1565C0; color: #fff; }
      .steps .stuck { color: #8A4B00; font-weight: 600; } .steps .stuck i { background: #FFE0B2; }
      .link, button.link.plain { display: block; width: 100%; text-align: center; margin: 14px 0 0; padding: 4px 0; border: none; background: none; color: #1565C0; font: inherit; font-size: 0.92em; text-decoration: none; cursor: pointer; }
    </style></head>
    <body><div class="box">
      ${toggle ? `<div style="display:flex;gap:6px;justify-content:flex-end;margin-bottom:12px;">${toggle}</div>` : ''}
      <h2>${escapeHtml(title)}</h2>
      ${success ? `<p class="success" role="status">${escapeHtml(success)}</p>` : ''}
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ''}
      ${body}
    </div>
    ${ANDROID_INSTALL_SHEET_HTML}
    </body></html>`;
}
function authField(name, label, type, attrs = '') {
  return `<label for="${name}">${escapeHtml(label)}</label><input id="${name}" type="${type}" name="${name}" required ${attrs}>`;
}
const langLinksFor = (pathname, extra = '') => ({ en: `${pathname}?lang=en${extra}`, ta: `${pathname}?lang=ta${extra}` });
function codeField(lang) {
  return authField('code', t(lang, 'auth.code'), 'text', 'inputmode="numeric" autocomplete="one-time-code" maxlength="7" autofocus style="letter-spacing:6px;font-size:20px;"');
}

function renderLogin(error, { lang = 'en', username = '' } = {}) {
  return authPage({
    title: 'Attendance Gateway', lang, langLinks: langLinksFor('/login'), error,
    body: `<form method="POST" action="/login">
        ${authField('username', t(lang, 'auth.employee_id'), 'text', `value="${escapeHtml(username)}" placeholder="EMP-015" autocomplete="username" autocapitalize="characters" maxlength="60" autofocus`)}
        <button type="submit">${t(lang, 'auth.send_login')}</button>
      </form>`,
  });
}
// Shows how far along someone is: `at` is the step they're on, `stuck` when it can't go on
// until they do something else.
function loginSteps(lang, keys, at, stuck = false) {
  return `<ol class="steps">${keys.map((key, i) => {
    const state = i < at ? 'done' : i > at ? '' : stuck ? 'stuck' : 'now';
    return `<li class="${state}"${i === at ? ' aria-current="step"' : ''}><i aria-hidden="true">${state === 'done' ? '✓' : state === 'stuck' ? '!' : i + 1}</i>${t(lang, `auth.${key}`)}</li>`;
  }).join('')}</ol>`;
}
const LOGIN_STEPS = ['step_id', 'step_verified', 'step_code'];
const ADD_EMAIL_STEPS = ['step_add', 'step_verify', 'step_manager', 'step_code'];
// A form that carries the ID along and shows only its button.
const idForm = (action, username, label, { cls = '', fields = {} } = {}) => `<form method="POST" action="${action}">${Object.entries({ username, ...fields }).map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`).join('')}<button type="submit"${cls ? ` class="${cls}"` : ''}>${escapeHtml(label)}</button></form>`;
const otherIdLink = (lang) => `<a class="link" href="/login">${t(lang, 'auth.other_id')}</a>`;
const haveCodeLink = (lang) => `<a class="link" href="/login/code?from=manager">${t(lang, 'auth.have_code')}</a>`;

// Where a code is typed. `sentTo` is the address one was just emailed to (shown masked);
// without it, this is for a code read out by a manager. `failedTo`: it couldn't be emailed.
function renderLoginCode(lang, username, { sentTo = '', failedTo = '', error = null } = {}) {
  const intro = sentTo ? t(lang, 'auth.login_sent', { email: LOGIN_CODES.maskEmail(sentTo) })
    : failedTo ? t(lang, 'auth.failed_intro', { email: LOGIN_CODES.maskEmail(failedTo) })
      : t(lang, 'auth.manager_code_intro');
  return authPage({
    title: t(lang, sentTo ? 'auth.code_heading' : failedTo ? 'auth.failed_heading' : 'auth.manager_code_heading'),
    lang, langLinks: langLinksFor('/login/code', sentTo ? '' : '&from=manager'), error,
    body: `${sentTo || failedTo ? loginSteps(lang, LOGIN_STEPS, 2, !!failedTo) : ''}<p>${escapeHtml(intro)}</p>
      <form method="POST" action="/login/code">
        <input type="hidden" name="username" value="${escapeHtml(username)}">
        ${codeField(lang)}
        <button type="submit">${t(lang, 'auth.login')}</button>
      </form>
      ${sentTo ? `<p style="margin-top:14px;">${t(lang, 'auth.login_help')}</p>` : ''}
      ${sentTo || failedTo ? idForm('/login', username, t(lang, 'auth.new_code'), { cls: 'link plain' }) : ''}
      ${otherIdLink(lang)}`,
  });
}
// Why no login code can be sent yet, and what to do about it. `notice` is 'sent' right after
// a link went out, or 'not_yet' when they said they had verified and hadn't.
function renderLoginStatus(lang, { step, username, employee, own }, { notice = '', error = null, sentAt = null, change = false, typed = '' } = {}) {
  const page = (title, body, extra = {}) => authPage({ title: t(lang, title), lang, langLinks: langLinksFor('/login/status'), error, ...extra, body: `${body}${haveCodeLink(lang)}${otherIdLink(lang)}` });
  if (step === 'waiting') {
    return page('auth.wait_heading', `${loginSteps(lang, ADD_EMAIL_STEPS, 2)}<p>${t(lang, 'auth.wait_intro')}</p><p>${t(lang, 'auth.wait_hurry')}</p>
      ${idForm('/login', username, t(lang, 'auth.wait_check'))}`);
  }
  if (step === 'add' || (step === 'verify_own' && change)) {
    return page('auth.step_add', `${loginSteps(lang, ADD_EMAIL_STEPS, 0)}<p>${t(lang, 'auth.add_intro')}</p>
      <form method="POST" action="/login/add-email"><input type="hidden" name="username" value="${escapeHtml(username)}">
        ${authField('email', t(lang, 'auth.email'), 'email', `value="${escapeHtml(typed)}" autocomplete="email" maxlength="200" placeholder="name@gmail.com" autofocus`)}
        <button type="submit">${t(lang, 'auth.verify_send')}</button></form>`,
    { error: error || (own && own.decision === 'declined' ? t(lang, 'auth.add_declined') : null) });
  }
  // 'verify' or 'verify_own': a link has to be tapped.
  const mine = step === 'verify_own';
  // Their own typing is shown in full, so a typo stands out; only this browser gets here.
  const email = mine ? own.email : LOGIN_CODES.maskEmail(employee.email);
  const at = mine ? own.created_at : sentAt;
  const date = at ? new Date(at).toLocaleDateString(lang === 'ta' ? 'ta-IN' : 'en-GB', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' }) : '';
  const why = notice === 'not_yet' && at ? t(lang, 'auth.verify_not_yet', { email })
    : date ? t(lang, 'auth.verify_sent_on', { email, date }) : t(lang, 'auth.verify_never', { email });
  const send = (cls) => idForm('/login/verify-email', username, t(lang, date ? 'auth.verify_again' : 'auth.verify_send'), { cls });
  const done = (cls) => idForm('/login', username, t(lang, 'auth.verify_done'), { cls, fields: { check: '1' } });
  return page('auth.verify_heading', `${mine ? loginSteps(lang, ADD_EMAIL_STEPS, 1, true) : loginSteps(lang, ['step_id', 'step_unverified', 'step_code'], 1, true)}
      ${notice === 'sent' && !error ? '' : `<p>${escapeHtml(why)}</p>`}
      ${notice === 'sent' && !error ? done('') + send('link plain') : send('') + (date ? done('link plain') : '')}
      <p style="margin-top:14px;">${date ? t(lang, 'auth.verify_spam') : ''} ${mine ? '' : t(lang, 'auth.verify_wrong')}</p>
      ${mine ? `<a class="link" href="/login/status?change=1">${t(lang, 'auth.setup_other')}</a>` : ''}`,
  { success: notice === 'sent' && !error ? t(lang, 'auth.verify_sent', { email }) : null });
}
// Where that link lands. Only the browser can read the token (it's after the #), so this
// posts it straight on, and the page below is the answer.
function renderVerifyLanding(lang) {
  return authPage({
    title: t(lang, 'auth.setup_heading'), lang,
    body: `<form method="POST" action="/verify-email" id="open"><input type="hidden" name="token"></form>
      <div id="dead" hidden><p>${t(lang, 'auth.link_dead')}</p><a class="link" href="/login">${t(lang, 'auth.to_login')}</a></div>
      <noscript><p>${t(lang, 'auth.link_dead')}</p></noscript>
      <script>
        (function () {
          const form = document.getElementById('open'), token = new URLSearchParams(location.hash.slice(1)).get('token');
          if (!token) { document.getElementById('dead').hidden = false; return; }
          form.elements.token.value = token;
          form.submit();
        })();
      </script>`,
  });
}
// What it opens. It asks for the ID so that a stranger who got
// the email by a typo can't verify it, and so that a mail scanner opening links does nothing.
function renderVerifyLink(lang, token, { state, row, account, error = null }) {
  const links = langLinksFor('/verify-email', `#token=${encodeURIComponent(token)}`);
  const page = (title, body, success = null) => authPage({ title: t(lang, title), lang, langLinks: links, error, success, body });
  if (state === 'dead') {
    return page('auth.link_dead_heading', `<p>${t(lang, 'auth.link_dead')}</p><a class="link" href="/login">${t(lang, 'auth.to_login')}</a>`);
  }
  if (state === 'done') {
    if (row.own && !row.closed_at) return page('auth.wait_heading', `${loginSteps(lang, ADD_EMAIL_STEPS, 2)}<p>${t(lang, 'auth.wait_intro')}</p><p>${t(lang, 'auth.wait_hurry')}</p>`);
    return page('auth.step_verified', `${account ? loginSteps(lang, LOGIN_STEPS, 2) + idForm('/login', account.username, t(lang, 'auth.send_login')) : `<a class="link" href="/login">${t(lang, 'auth.to_login')}</a>`}`, t(lang, 'auth.link_done'));
  }
  return page('auth.setup_heading', `<p>${t(lang, 'auth.link_intro')}</p>
    <form method="POST" action="/verify-email"><input type="hidden" name="token" value="${escapeHtml(token)}">
      ${authField('username', t(lang, 'auth.employee_id'), 'text', 'placeholder="EMP-015" autocomplete="username" autocapitalize="characters" maxlength="60" autofocus')}
      <button type="submit">${t(lang, 'auth.link_button')}</button></form>`);
}
// Only for logins with no employee profile (see usesPassword).
function renderPasswordLogin(lang, username, error) {
  return authPage({
    title: 'Attendance Gateway', lang, error,
    body: `<p>${escapeHtml(username)}</p>
      <form method="POST" action="/login">
        <input type="text" name="username" value="${escapeHtml(username)}" autocomplete="username" readonly hidden>
        ${authField('password', t(lang, 'auth.password'), 'password', 'autocomplete="current-password" autofocus')}
        <button type="submit">${t(lang, 'auth.login')}</button>
      </form>
      <a class="link" href="/login">${t(lang, 'auth.cancel')}</a>`,
  });
}

// `forced`: signed in with a handover password, which they typed moments ago, so it isn't
// asked for again and there is no way past this page.
function renderChangePassword(error, user, forced) {
  const lang = langOf(user);
  return authPage({
    title: t(lang, forced ? 'auth.force_heading' : 'nav.change_password'), lang, error,
    body: `${forced ? `<p>${t(lang, 'auth.force_intro')}</p>` : ''}
      <form method="POST" action="/change-password">
        <input type="text" name="username" value="${escapeHtml(user.username)}" autocomplete="username" readonly hidden>
        ${forced ? '' : authField('current_password', t(lang, 'auth.current_password'), 'password', 'autocomplete="current-password" autofocus')}
        ${authField('new_password', t(lang, 'auth.new_password'), 'password', 'minlength="8" autocomplete="new-password"')}
        ${authField('confirm_password', t(lang, 'auth.confirm_password'), 'password', 'minlength="8" autocomplete="new-password"')}
        <button type="submit">${t(lang, 'auth.save_password')}</button>
      </form>
      <a class="link" href="${forced ? '/logout' : '/dashboard'}">${t(lang, forced ? 'nav.logout' : 'auth.cancel')}</a>`,
  });
}

// The email login codes go to: an address already on file only needs a tap, otherwise they type one.
function renderEmailSetup(user, employee, { error = null, other = false, typed = '' } = {}) {
  const lang = langOf(user);
  const state = LOGIN_CODES.emailState(employee);
  const onFile = (state === 'unconfirmed' || state === 'changing') && !other;
  const confirmedBefore = state === 'confirmed' || state === 'changing';
  const send = (inner) => `<form method="POST" action="/email-setup/send">${inner}<button type="submit">${t(lang, 'auth.send_code')}</button></form>`;
  return authPage({
    title: t(lang, confirmedBefore ? 'auth.email_heading' : 'auth.setup_heading'), lang, returnPath: isManagementRole(user) ? null : '/email-setup', error,
    body: `${onFile
      ? `<p>${t(lang, 'auth.setup_confirm')}</p><p style="color:#1B2430;font-weight:600;font-size:1.05em;">${escapeHtml(employee.email)}</p>
        ${send(`<input type="hidden" name="email" value="${escapeHtml(employee.email)}">`)}
        <a class="link" href="/email-setup?other=1">${t(lang, 'auth.setup_other')}</a>`
      : `<p>${t(lang, 'auth.setup_add')}</p>
        ${send(authField('email', t(lang, 'auth.email'), 'email', `value="${escapeHtml(typed || (confirmedBefore && !other ? employee.email : ''))}" autocomplete="email" maxlength="200" placeholder="name@gmail.com"`))}`}
      <a class="link" href="/dashboard">${t(lang, confirmedBefore ? 'auth.cancel' : 'auth.not_now')}</a>`,
  });
}
function renderEmailCode(user, email, error) {
  const lang = langOf(user);
  return authPage({
    title: t(lang, 'auth.code_heading'), lang, returnPath: isManagementRole(user) ? null : '/email-setup/code', error,
    body: `<p>${escapeHtml(t(lang, 'auth.code_intro', { email }))}</p>
      <form method="POST" action="/email-setup/confirm">
        ${codeField(lang)}
        <button type="submit">${t(lang, 'auth.confirm_email')}</button>
      </form>
      <form method="POST" action="/email-setup/send"><input type="hidden" name="email" value="${escapeHtml(email)}"><button type="submit" class="link plain">${t(lang, 'auth.new_code')}</button></form>
      <a class="link" href="/email-setup?other=1">${t(lang, 'auth.setup_other')}</a>
      <a class="link" href="/dashboard">${t(lang, 'auth.not_now')}</a>`,
  });
}
// Top of the dashboard: what just happened, then the reminder that stays until this
// person has a confirmed email.
const DASHBOARD_NOTICES = new Set(['password_changed', 'email_confirmed']);
async function emailBannerHtml(user) {
  const lang = langOf(user);
  const ctx = requestContext.getStore();
  const notice = ctx && ctx.req ? new URL(ctx.req.url, 'http://localhost').searchParams.get('notice') : '';
  const done = DASHBOARD_NOTICES.has(notice)
    ? `<div class="card" role="status" style="background:#E8F5E9;border-color:#A5D6A7;color:#1B5E20;">${t(lang, `auth.${notice}`)}</div>` : '';
  const employee = user.employeeId && accountEmailOn() ? await getEmployee(user.employeeId) : null;
  const state = employee ? LOGIN_CODES.emailState(employee) : 'confirmed';
  if (state === 'confirmed') return done;
  return `${done}<div class="card" style="background:#FFF8E1;border-color:#FFE082;display:flex;gap:12px;align-items:center;justify-content:space-between;flex-wrap:wrap;">
      <span style="flex:1;min-width:180px;overflow-wrap:anywhere;">${t(lang, 'auth.banner')}</span>
      <a href="/email-setup" style="color:#1565C0;font-weight:700;text-decoration:none;">${t(lang, 'auth.confirm_email')}</a>
    </div>`;
}

// The Punch In/Out button, shared by the employee dashboard and the "My attendance
// today" card managers get on the admin dashboard. Anyone can punch from anywhere: every
// punch sends the phone's location, and the server works out which branch, if any, it
// was made at. The hint under the button is only a preview — selfPunchScript fills it
// in once it has a location.
// Whether today was closed only by the auto punch-out, so the button offers a real
// punch-out that replaces it (until midnight, when the day is over).
function autoPunchedOutToday(dayStatus) {
  return !!dayStatus && dayStatus.status === 'Missed Checkout' && dayStatus.date === todayStr();
}
function selfPunchBlock(dayStatus, lang) {
  const hint = CONFIG.BRANCH_LIST.some(b => b.location)
    ? t(lang, 'dashboard.location_hint', { radius: CONFIG.OFFICE_RADIUS_METERS })
    : t(lang, 'dashboard.remote_hint');
  return `
      <div id="selfPunchStatus" style="font-size:0.85em;opacity:0.9;margin-bottom:8px;min-height:1.2em;"></div>
      <button id="selfPunchBtn" onclick="selfPunch()" style="padding:10px 22px;border-radius:8px;border:none;background:#fff;color:#1565C0;font-weight:700;cursor:pointer;">${dayStatus.status === 'Active' || autoPunchedOutToday(dayStatus) ? t(lang, 'dashboard.punch_out') : t(lang, 'dashboard.punch_in')}</button>
      <div id="selfPunchHint" style="font-size:0.75em;opacity:0.8;margin-top:6px;">📍 ${escapeHtml(hint)}</div>`;
}

// selfPunchBlock's click handler: gets a fresh position and sends it with the punch.
// If location is already allowed it also checks on load, so the hint can say which
// branch this punch will count at before the button is pressed. Mirrors branchAt and
// isBranchDeviation in geofence.js; the server decides again on every punch.
function selfPunchScript(employee, lang) {
  const branches = CONFIG.BRANCH_LIST.filter(b => b.location).map(b => ({ name: b.name, lat: b.location.lat, lng: b.location.lng }));
  const own = employeeBranches(employee.branch);
  const ownBranches = own.all ? [] : own.names;
  return `
      const selfPunchBranches = ${JSON.stringify(branches)};
      const selfPunchRadius = ${JSON.stringify(CONFIG.OFFICE_RADIUS_METERS)};
      const selfPunchOwnBranches = ${JSON.stringify(ownBranches)};
      function selfPunchDistance(b, lat, lng) {
        const rad = d => d * Math.PI / 180;
        const dLat = rad(lat - b.lat), dLng = rad(lng - b.lng);
        const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(b.lat)) * Math.cos(rad(lat)) * Math.sin(dLng / 2) ** 2;
        return 2 * 6371000 * Math.asin(Math.sqrt(h));
      }
      function selfPunchShowWhere(pos) {
        const hint = document.getElementById('selfPunchHint');
        if (!hint || !selfPunchBranches.length) return;
        const nearestOf = list => {
          let best = null, bestMeters = Infinity;
          for (const b of list) {
            const d = selfPunchDistance(b, pos.coords.latitude, pos.coords.longitude);
            if (d < bestMeters) { best = b; bestMeters = d; }
          }
          return [best, bestMeters];
        };
        // One of their own branches within the radius wins over a nearer other one.
        let [nearest, meters] = nearestOf(selfPunchBranches.filter(b => selfPunchOwnBranches.includes(b.name)));
        if (meters > selfPunchRadius) [nearest, meters] = nearestOf(selfPunchBranches);
        if (meters <= selfPunchRadius && selfPunchOwnBranches.length && !selfPunchOwnBranches.includes(nearest.name)) {
          hint.textContent = '⚠️ ' + ${JSON.stringify(t(lang, 'dashboard.other_branch_hint'))}.replace('{{branch}}', nearest.name).replace('{{own}}', selfPunchOwnBranches.join(', '));
        } else if (meters <= selfPunchRadius) {
          hint.textContent = '🏢 ' + ${JSON.stringify(t(lang, 'dashboard.at_branch_hint'))}.replace('{{branch}}', nearest.name);
        } else {
          const away = meters < 1000 ? Math.round(meters) + ' m' : (meters / 1000).toFixed(1) + ' km';
          hint.textContent = '📍 ' + ${JSON.stringify(t(lang, 'dashboard.away_hint'))}.replace('{{distance}}', away);
        }
      }
      if (selfPunchBranches.length && navigator.geolocation && navigator.permissions) {
        navigator.permissions.query({ name: 'geolocation' }).then(p => {
          if (p.state === 'granted') navigator.geolocation.getCurrentPosition(selfPunchShowWhere, () => {}, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
        }).catch(() => {});
      }
      function selfPunchPost(fields) {
        return fetch('/api/punch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(Object.assign({ employee_id: ${JSON.stringify(employee.id)} }, fields))
        }).then(async r => ({ ok: r.ok, data: await r.json() }));
      }
      function selfPunchFail(message, isHtml) {
        const status = document.getElementById('selfPunchStatus');
        status.style.color = '#FFCDD2';
        if (isHtml) status.innerHTML = message; else status.textContent = message;
        document.getElementById('selfPunchBtn').disabled = false;
      }
      function selfPunchDone(res) {
        if (!res.ok) return selfPunchFail(res.data.error || ${JSON.stringify(t(lang, 'dashboard.punch_failed'))});
        const status = document.getElementById('selfPunchStatus');
        status.style.color = '';
        status.textContent = res.data.direction === 'in' ? ${JSON.stringify(t(lang, 'dashboard.punched_in'))} : ${JSON.stringify(t(lang, 'dashboard.punched_out'))};
        setTimeout(() => window.location.reload(), 700);
      }
      function selfPunchWrong() {
        selfPunchFail(${JSON.stringify(t(lang, 'dashboard.something_wrong'))});
      }
      function selfPunch() {
        const status = document.getElementById('selfPunchStatus');
        const btn = document.getElementById('selfPunchBtn');
        if (!status || !btn) return;
        if (!navigator.geolocation) return selfPunchFail(${JSON.stringify(t(lang, 'dashboard.geolocation_unsupported'))});
        btn.disabled = true;
        status.style.color = '';
        status.textContent = ${JSON.stringify(t(lang, 'dashboard.getting_location'))};
        navigator.geolocation.getCurrentPosition(
          pos => {
            selfPunchShowWhere(pos);
            selfPunchPost({ location: pos.coords.latitude.toFixed(5) + ', ' + pos.coords.longitude.toFixed(5) })
              .then(selfPunchDone).catch(selfPunchWrong);
          },
          err => err.code === 1
            ? selfPunchFail(${JSON.stringify(escapeHtml(t(lang, 'dashboard.location_denied')) + '<br><span style="font-size:0.88em;opacity:0.85;">' + escapeHtml(t(lang, 'dashboard.location_denied_help')) + '</span>')}, true)
            : selfPunchFail(${JSON.stringify(t(lang, 'dashboard.location_failed'))}),
          // Fresh, GPS-level position: no cached fix from somewhere else.
          { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
        );
      }`;
}

// " (Perungudi)" / " (custom)" after a shift, so it's clear where the timings come from.
function shiftSourceSuffix(shift, lang) {
  if (shift.source === 'custom') return ` (${escapeHtml(t(lang, 'dashboard.shift_custom'))})`;
  return shift.branch ? ` (${escapeHtml(shift.branch)})` : '';
}

async function renderDashboard(employee, dayStatus, punches, user, overtimeMinutes = 0, overtimeAuthorized = false, leaveBalances = [], breaks = [], forceOnboardingTour = false, missedCheckoutDays = []) {
  const lang = langOf(user);
  const todayShift = getShiftForDate(employee, todayStr(), punches);
  const onBreak = !!dayStatus.onBreak;
  const timerBlock = dayStatus.status === 'Active'
    ? `<div id="liveTimer" style="font-size:2.4em;font-weight:700;font-variant-numeric:tabular-nums;">00:00:00</div>
       ${onBreak ? `<div style="margin-top:4px;font-size:0.95em;opacity:0.9;">${t(lang, 'dashboard.on_break')} <span id="breakTimer" style="font-variant-numeric:tabular-nums;">00:00:00</span></div>` : ''}
       <script>
         const checkInAt = new Date(${JSON.stringify(dayStatus.checkIn.replace(' ', 'T'))}).getTime();
         const completedBreakMs = ${dayStatus.breakMinutes || 0} * 60000;
         const onBreak = ${onBreak};
         const breakStartAt = ${onBreak ? `new Date(${JSON.stringify(dayStatus.breakStart.replace(' ', 'T'))}).getTime()` : 'null'};
         function fmt(ms) {
           const h = String(Math.floor(ms / 3600000)).padStart(2, '0');
           const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, '0');
           const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
           return h + ':' + m + ':' + s;
         }
         function tick() {
           const now = Date.now();
           const currentBreakMs = onBreak ? Math.max(0, now - breakStartAt) : 0;
           const workedMs = Math.max(0, (now - checkInAt) - completedBreakMs - currentBreakMs);
           document.getElementById('liveTimer').textContent = fmt(workedMs);
           const bt = document.getElementById('breakTimer');
           if (bt) bt.textContent = fmt(currentBreakMs);
         }
         tick(); setInterval(tick, 1000);
       </script>`
    : `<div style="font-size:2.4em;font-weight:700;font-variant-numeric:tabular-nums;">${formatHoursAsClock(dayStatus.hoursWorked)}</div>
       ${dayStatus.breakMinutes > 0 ? `<div style="margin-top:4px;font-size:0.95em;opacity:0.9;">${t(lang, 'dashboard.break_label')} ${formatMinutesAsHM(dayStatus.breakMinutes)}</div>` : ''}`;

  // Break button lives right next to the punch button — a break only makes sense
  // while a work session is open, so it's hidden the rest of the time.
  const breakBlock = dayStatus.status === 'Active' ? `
      <div class="staff-second" style="margin-bottom:12px;text-align:center;">
        <div id="breakStatus" style="font-size:0.85em;opacity:0.9;margin-bottom:6px;"></div>
        <button id="breakBtn" onclick="toggleBreak()" style="cursor:pointer;">${onBreak ? t(lang, 'dashboard.resume_work') : t(lang, 'dashboard.take_break')}</button>
      </div>` : '';

  const activityEvents = [
    ...punches.map(p => ({ time: p.timestamp, label: p.direction === 'in' ? t(lang, 'dashboard.punch_in_event') : t(lang, 'dashboard.punch_out_event'), source: p.source })),
    ...breaks.map(b => [
      { time: b.start_ts, label: t(lang, 'dashboard.break_start'), source: '—' },
      ...(b.end_ts ? [{ time: b.end_ts, label: t(lang, 'dashboard.break_end'), source: '—' }] : []),
    ]).flat(),
  ].sort((a, b) => a.time.localeCompare(b.time));

  // An auto punch-out that a real punch-out later replaced stays on the timeline, crossed out.
  const usedPunches = new Set(effectivePunches(punches).map(p => p.timestamp));
  const punchRows = activityEvents.map(e => {
    const isAuto = e.source === 'auto';
    if (isAuto && !usedPunches.has(e.time)) {
      return `<tr style="color:#9AA5B1;"><td><s>${escapeHtml(e.label)}</s> <span style="font-size:0.78em;">${t(lang, 'dashboard.auto_replaced')}</span></td><td><s>${escapeHtml(e.time.split(' ')[1])}</s></td><td>${escapeHtml(e.source)}</td></tr>`;
    }
    const rowStyle = isAuto ? ' style="color:#B26A00;font-weight:600;"' : '';
    const label = isAuto ? `${escapeHtml(e.label)} <span style="background:#FFF3E0;border-radius:6px;padding:1px 6px;font-size:0.72em;font-weight:700;">${t(lang, 'dashboard.auto_tag')}</span>` : escapeHtml(e.label);
    return `<tr${rowStyle}><td>${label}</td><td>${escapeHtml(e.time.split(' ')[1])}</td><td>${escapeHtml(e.source)}</td></tr>`;
  }).join('') || `<tr><td colspan="3" style="color:#9AA5B1;">${t(lang, 'dashboard.no_activity')}</td></tr>`;

  // One card for the days this month that still need a check-out.
  const autoOutToday = autoPunchedOutToday(dayStatus);
  const autoOutBanner = autoOutToday ? `
      <div style="margin-top:12px;background:rgba(255,255,255,0.14);border-radius:8px;padding:10px 12px;font-size:0.9em;">
        ⚠ ${t(lang, 'dashboard.auto_out_today', { time: escapeHtml(String(dayStatus.checkOut || '').slice(11, 16)) })}
      </div>` : '';
  const dayLabel = d => new Date(`${d}T00:00:00`).toLocaleDateString(lang === 'ta' ? 'ta-IN' : 'en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
  const toFix = missedCheckoutDays.filter(d => !(autoOutToday && d === todayStr()));
  const attentionCard = toFix.length ? `
    <div class="card" style="background:#FFF8E8;border-color:#EACB8A;">
      <div style="font-weight:700;margin-bottom:8px;">⚠ ${t(lang, 'staff.today.attention', { n: toFix.length })}</div>
      ${toFix.map(d => `
      <div class="staff-row" style="margin-top:8px;">
        <span>${escapeHtml(t(lang, 'dashboard.missed_checkout_banner', { date: dayLabel(d) }))}</span>
        <a class="staff-btn primary" style="padding:8px 14px;white-space:nowrap;" href="/corrections?date=${escapeHtml(d)}&kind=check_out">${t(lang, 'dashboard.fix_it')}</a>
      </div>`).join('')}
    </div>` : '';
  const state = todayState(dayStatus);
  const stateText = t(lang, state.key, { time: escapeHtml(String(state.time || '').slice(11, 16)) });

  const body = `
    <div id="onbHoursCard" style="text-align:center;padding:10px 0 14px;">
      <div style="font-size:1.35em;font-weight:700;">${stateText}</div>
      ${dayStatus.status === 'Holiday' && dayStatus.label ? `<div>${escapeHtml(dayStatus.label)}</div>` : ''}
      ${dayStatus.checkIn ? `<div style="margin-top:8px;color:#4C5A68;">${timerBlock}<div style="font-size:0.8em;color:#7C8896;">${t(lang, 'calendar.hours_worked')}</div></div>` : ''}
      <div style="margin-top:6px;color:#7C8896;font-size:0.9em;">${t(lang, 'dashboard.shift', { start: escapeHtml(todayShift.start), end: escapeHtml(todayShift.end) })}${shiftSourceSuffix(todayShift, lang)}</div>
      ${overtimeMinutes > 0 ? `<div style="margin-top:4px;color:#7C8896;font-size:0.9em;">${t(lang, 'dashboard.overtime', { time: formatMinutesAsHM(overtimeMinutes) })} · ${overtimeAuthorized ? t(lang, 'dashboard.authorized') : t(lang, 'dashboard.unauthorized')}</div>` : ''}
    </div>
    ${autoOutToday ? `<div class="card" style="background:#FFF8E8;border-color:#EACB8A;">⚠ ${t(lang, 'dashboard.auto_out_today', { time: escapeHtml(String(dayStatus.checkOut || '').slice(11, 16)) })}</div>` : ''}
    <div class="staff-big" style="margin-bottom:12px;text-align:center;">${selfPunchBlock(dayStatus, lang)}</div>
    ${breakBlock}
    ${attentionCard}
    <a id="onbLeaveCard" class="staff-btn" href="/ask" style="margin-bottom:12px;">＋ ${t(lang, 'staff.today.ask')}</a>
    <details class="card">
      <summary style="font-weight:700;cursor:pointer;">${t(lang, 'dashboard.todays_activity')}</summary>
      <table><tr><th>${t(lang, 'dashboard.event')}</th><th>${t(lang, 'dashboard.time')}</th><th>${t(lang, 'dashboard.source')}</th></tr>${punchRows}</table>
    </details>
    <script>
      ${selfPunchScript(employee, lang)}
      function toggleBreak() {
        const status = document.getElementById('breakStatus');
        const btn = document.getElementById('breakBtn');
        if (!status || !btn) return;
        btn.disabled = true;
        status.textContent = ${JSON.stringify(t(lang, 'dashboard.updating'))};
        fetch('/api/break', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ employee_id: ${JSON.stringify(employee.id)} })
        }).then(async r => {
          const data = await r.json();
          if (!r.ok) {
            status.textContent = data.error || ${JSON.stringify(t(lang, 'dashboard.break_update_failed'))};
            btn.disabled = false;
            return;
          }
          window.location.reload();
        }).catch(() => {
          status.textContent = ${JSON.stringify(t(lang, 'dashboard.something_wrong'))};
          btn.disabled = false;
        });
      }
    </script>`;
  return pageShell(t(lang, 'staff.tab.today'), employee.id, 'dashboard', body, user, { forceOnboardingTour });
}

// "What do you need?": one place for every kind of request, with what's left beside it.
async function renderStaffAsk(employee, user) {
  const lang = langOf(user);
  const now = new Date();
  const balances = await getLeaveBalanceDisplay(employee.id);
  const permission = await computeMonthlyPermissionSummary(employee.id, now.getFullYear(), now.getMonth() + 1);
  const monthPrefix = todayStr().slice(0, 7);
  const corrections = summarizeCorrectionUsage((await getCorrectionRequests(employee.id))
    .filter(r => r.date.slice(0, 7) === monthPrefix && (r.status === 'pending' || r.status === 'approved')));
  const choices = [
    ['/leave', '🌴', 'leave', balances.filter(b => b.leave_type !== 'Comp Off' || b.balance > 0).map(b => `${t(lang, `leave_type.${b.leave_type}`)} ${b.balance}`).join(' · ')],
    ['/permission', '🕓', 'early', t(lang, 'staff.ask.hours_left', { n: Math.max(0, permission.remainingHours) })],
    ['/corrections', '✏️', 'forgot', t(lang, 'staff.ask.fixes_left', { n: Math.max(0, CORRECTION_MONTHLY_LIMIT - corrections.used) })],
    ...(CONFIG.LOCATIONIQ_API_KEY ? [['/field-trip', '🛵', 'travel', t(lang, 'staff.ask.travel_hint')]] : []),
    ['/overtime', '⏱', 'extra', t(lang, 'staff.ask.extra_hint')],
  ];
  const body = choices.map(([href, icon, key, hint]) => `
    <a class="staff-choice" href="${href}"><span class="ico">${icon}</span><span><strong>${t(lang, `staff.ask.${key}`)}</strong><small>${escapeHtml(hint)}</small></span></a>`).join('');
  return pageShell(t(lang, 'staff.ask.title'), employee.id, 'ask', body, user);
}

// Every request the employee has made, newest first, whatever its kind.
async function renderStaffRequests(employee, user) {
  const lang = langOf(user);
  const day = d => new Date(`${d}T00:00:00`).toLocaleDateString(lang === 'ta' ? 'ta-IN' : 'en-GB', { day: 'numeric', month: 'short' });
  const kinds = [
    { page: '/leave', table: 'leave_requests', rows: await getLeaveRequests(employee.id), at: r => r.requested_at,
      title: r => `${t(lang, `leave_type.${r.leave_type}`)}, ${day(r.start_date)}${r.end_date !== r.start_date ? ` – ${day(r.end_date)}` : ''}` },
    { page: '/permission', table: 'permission_requests', rows: await getPermissionRequests(employee.id), at: r => r.requested_at,
      title: r => `${t(lang, 'staff.ask.early')}, ${day(r.date)} · ${r.leave_time}` },
    { page: '/corrections', table: 'correction_requests', rows: await getCorrectionRequests(employee.id), at: r => r.requested_at,
      title: r => `${t(lang, 'staff.ask.forgot')}, ${day(r.date)}` },
    { page: '/overtime', table: 'overtime_requests', rows: await getOvertimeRequests(employee.id), at: r => r.requested_at,
      title: r => `${t(lang, 'staff.ask.extra')}, ${day(r.date)}` },
    { page: '/field-trip', table: 'field_trips', rows: await db.prepare('SELECT * FROM field_trips WHERE employee_id = ? ORDER BY id DESC LIMIT 20').all(employee.id), at: r => r.recorded_at,
      title: r => `${t(lang, 'staff.ask.travel')}, ${day(r.date)}${r.amount != null ? ` · ${formatInr(r.amount)}` : ''}` },
  ];
  const all = [];
  for (const kind of kinds) {
    const reapplied = await reappliedIds(kind.table, employee.id);
    for (const r of kind.rows) all.push({ kind, r, reapplied, at: String(kind.at(r) || '') });
  }
  all.sort((a, b) => b.at.localeCompare(a.at));
  const tagColor = { pending: '#8A5300', approved: '#1E7F4F', rejected: '#C62828' };
  const rows = all.slice(0, 30).map(({ kind, r, reapplied }) => `
    <div style="padding:12px 0;border-bottom:1px solid #EEF1F3;">
      <a class="staff-row" href="${kind.page}" style="color:inherit;text-decoration:none;">
        <strong>${escapeHtml(kind.title(r))}</strong>
        <span class="staff-tag" style="text-transform:capitalize;color:${tagColor[r.status] || '#7C8896'};">${escapeHtml(t(lang, r.status === 'pending' ? 'staff.requests.waiting' : `status.${r.status}`))}</span>
      </a>
      <div style="color:#7C8896;font-size:0.9em;">${escapeHtml(r.reason || '')}</div>
      ${r.decision_note ? `<div style="font-size:0.88em;margin-top:4px;">${decisionNoteHtml(r)}</div>` : ''}
      ${kind.page === '/field-trip' ? '' : reapplyLinkHtml(`${kind.page}?reapply=${r.id}`, r, reapplied, lang)}
    </div>`).join('');
  const body = `
    <a class="staff-btn primary" href="/ask" style="margin-bottom:12px;">＋ ${t(lang, 'staff.today.ask')}</a>
    <div class="card">${rows || `<div style="color:#7C8896;">${t(lang, 'staff.requests.none')}</div>`}</div>`;
  return pageShell(t(lang, 'staff.tab.requests'), employee.id, 'requests', body, user);
}

// A decision taken on the Approve screen returns there. Only that one fixed address.
function backTo(form, otherwise) {
  return form.back === 'approve' ? '/approve' : otherwise;
}

// Everything this manager could decide right now. Their own requests are for someone else.
async function pendingDecisions(user) {
  const today = todayStr();
  const [requests, emails, deviations] = await Promise.all([
    REQUEST_ALERTS.pendingRequests(db, user.employeeId, today),
    pendingEmailApprovals(user.employeeId),
    getDeviationDays({ pending: true }),
  ]);
  return { requests, emails, deviations: deviations.filter(d => !isOwnRequest(user, d.employee_id)) };
}
async function decisionsWaiting(user) {
  const { requests, emails, deviations } = await pendingDecisions(user);
  return requests.length + emails.length + deviations.length;
}

async function renderTeamToday(rows, user, { myAttendance, deviceCard }) {
  const waiting = await decisionsWaiting(user);
  const groups = teamGroups(rows);
  const time = ts => escapeHtml(String(ts || '').slice(11, 16));
  const person = (r, side) => `
    <a class="mgr-row" href="/calendar?employee_id=${encodeURIComponent(r.employee.id)}">
      <span><strong>${escapeHtml(r.employee.name)}</strong></span><span class="side">${side}</span>
    </a>`;
  const group = (label, list, side, { open = false, alert = false } = {}) => list.length ? `
    <details class="card mgr-group${alert ? ' alert' : ''}"${open ? ' open' : ''}>
      <summary>${label} (${list.length})</summary>${list.map(r => person(r, side(r))).join('')}
    </details>` : '';
  const inSide = r => `${time(r.status.checkIn)}${r.status.status === 'Active' ? (r.status.onBreak ? ' · on break' : '') : r.status.checkOut ? ` – ${time(r.status.checkOut)}` : ''}${r.status.deviation === 'pending' ? ' · other branch' : ''}`;
  const body = `
    <div class="mgr-narrow">
      ${waiting ? `
      <div class="card staff-row" id="waitingForApproval" style="border-color:#E3B15A;">
        <strong>${waiting} waiting for your decision</strong><a class="staff-btn primary" style="padding:10px 18px;" href="/approve">Review</a>
      </div>` : ''}
      ${emailApprovalsCard(await pendingEmailApprovals(user.employeeId))}
      ${deviceCard || ''}
      ${myAttendance ? myAttendanceCard(myAttendance.employee, myAttendance.dayStatus, langOf(user)) : ''}
      ${group('Not in', groups.notIn, r => `Due ${escapeHtml(getShiftForDate(r.employee, todayStr(), []).start)}`, { open: true, alert: true })}
      ${group('Late', groups.late, inSide, { open: true, alert: true })}
      ${group('In', groups.in, inSide)}
      ${group('On leave', groups.leave, () => '')}
      ${group('Day off', groups.off, r => escapeHtml(r.status.status))}
      ${rows.length ? '' : '<div class="card" style="color:#7C8896;">No staff yet. Add them under People.</div>'}
      <div class="mgr-links"><a href="/dashboard?date=${todayStr()}">Full day sheet &rarr;</a></div>
    </div>
    <script>
      function tickAll() {
        document.querySelectorAll('.liveHours').forEach(function (el) {
          var diff = Math.max(0, Date.now() - new Date(el.dataset.checkin).getTime());
          var pad = function (n) { return String(Math.floor(n)).padStart(2, '0'); };
          el.textContent = pad(diff / 3600000) + ':' + pad((diff % 3600000) / 60000) + ':' + pad((diff % 60000) / 1000);
        });
      }
      tickAll(); setInterval(tickAll, 1000);
    </script>`;
  return pageShell('Team today', user.employeeId || '', 'dashboard', body, user);
}

// What a manager should see before deciding, for each kind of request. Shown under the reason.
async function approvalContext(table, r, name) {
  if (table === 'leave_requests' && r.leave_type === CERTIFICATE_LEAVE_TYPE) {
    return certificateCellHtml(r, (await latestCertificatesByRequest([r.id])).get(r.id), name);
  }
  if (table === 'permission_requests') {
    const employee = await getEmployee(r.employee_id);
    const hours = employee ? computePermissionHours(employee, r.date, r.leave_time) : 0;
    return `<div style="margin-top:4px;${hours > PERMISSION_DAILY_CAP_HOURS ? 'color:#C62828;font-weight:600;' : 'color:#7C8896;'}">${hours}h before the shift ends${hours > PERMISSION_DAILY_CAP_HOURS ? ` (over the ${PERMISSION_DAILY_CAP_HOURS}h daily limit)` : ''}</div>`;
  }
  if (table === 'correction_requests') {
    const recorded = (await getPunchesForDay(r.employee_id, r.date)).map(p => `${p.timestamp.slice(11, 16)}${p.source === 'auto' ? ' (auto)' : ''}`).join(', ') || 'No punches';
    const month = await getActiveCorrectionsForMonth(r.employee_id, r.date.slice(0, 7));
    const limit = r.kind === 'both' ? 'Full-day correction'
      : correctionOverLimit(month, r) ? '<span style="color:#C62828;font-weight:600;">Over the monthly limit: the day stays Half Day</span>'
      : `${month.filter(c => c.kind !== 'both').findIndex(c => c.id === r.id) + 1} of ${CORRECTION_MONTHLY_LIMIT} this month`;
    return `<div style="margin-top:4px;color:#7C8896;">The app recorded: ${escapeHtml(recorded)}<br>${limit}</div>`;
  }
  if (table === 'field_trips') {
    const photos = (await tripPhotoIds([r])).get(r.id) || [];
    return `<div style="margin-top:6px;">${tripRouteHtml(r, { mapsLink: true })}${photos.length ? `<div style="margin-top:6px;">${tripPhotosHtml(photos, `${name} · ${r.date}`)}</div>` : ''}</div>`;
  }
  return '';
}

async function renderApprove(user) {
  const { requests, emails, deviations } = await pendingDecisions(user);
  const tables = new Map(Object.entries(REQUEST_ALERTS.TYPES).map(([table, type]) => [type.nav, table]));
  const yesterday = new Date(); yesterday.setDate(yesterday.getDate() - 1);
  const cards = [];
  for (const item of requests) {
    const table = tables.get(item.nav);
    const r = await getRequestById(table, item.id);
    const earlier = await earlierAttemptsHtml(table, r, new Map(), 'en');
    cards.push(`
    <div class="card">
      <strong>${escapeHtml(item.employeeName)}</strong> · ${escapeHtml(item.name)}${item.again ? ' <span class="staff-tag" style="color:#8A5300;">applied again</span>' : ''}
      <div>${escapeHtml(item.when)}</div>
      <div style="margin-top:4px;overflow-wrap:anywhere;">"${escapeHtml(item.reason || '—')}"</div>
      ${await approvalContext(table, r, item.employeeName)}
      ${earlier}
      <div style="margin:8px 0;">${decideFormHtml(`${REQUEST_ALERTS.TYPES[table].page}/decide`, { id: r.id, employee_id: r.employee_id, back: 'approve' })}</div>
      <div style="font-size:0.85em;color:#7C8896;">Applied ${escapeHtml(REQUEST_ALERTS.appliedText(item.appliedAt, todayStr(), todayStr(yesterday)))} · <a href="${escapeHtml(item.path)}">Open</a></div>
    </div>`);
  }
  for (const d of deviations) {
    const employee = await getEmployee(d.employee_id);
    const name = employee ? employee.name : d.employee_id;
    const where = (await getPunchesForDay(d.employee_id, d.date)).filter(p => p.deviation)
      .map(p => `${p.timestamp.slice(11, 16)} at ${p.branch || 'another place'}`).join(', ');
    const button = (decision, label, color) => `<button type="submit" name="decision" value="${decision}" style="flex:1;min-height:44px;border-radius:8px;border:1px solid ${color};background:#fff;color:${color};font-weight:600;cursor:pointer;"${decision === 'absent' ? ` onclick="return confirm('Mark this day absent?')"` : ''}>${label}</button>`;
    cards.push(`
    <div class="card">
      <strong>${escapeHtml(name)}</strong> · Punched at another branch
      <div>${escapeHtml(d.date)} · ${escapeHtml(where)}</div>
      <form method="POST" action="/admin/deviations/decide" style="display:flex;gap:6px;margin-top:8px;flex-wrap:wrap;">
        <input type="hidden" name="employee_id" value="${escapeHtml(d.employee_id)}"><input type="hidden" name="date" value="${escapeHtml(d.date)}"><input type="hidden" name="back" value="approve">
        ${button('accepted', 'Accept', '#2E7D32')}${button('half_day', 'Half day', '#8A5300')}${button('absent', 'Absent', '#C62828')}
      </form>
    </div>`);
  }
  const body = `
    <div class="mgr-narrow">
      ${emailApprovalsCard(emails, { back: 'approve' })}
      ${cards.join('')}
      ${cards.length || emails.length ? '' : '<div class="card" style="text-align:center;color:#7C8896;">Nothing is waiting for you.</div>'}
      <div class="mgr-links"><a href="/leave">Past leave</a><a href="/permission">Permission</a><a href="/corrections">Corrections</a><a href="/overtime">Overtime</a>${CONFIG.LOCATIONIQ_API_KEY ? '<a href="/field-trip">Field trips</a>' : ''}</div>
    </div>`;
  return pageShell('Approve', '', 'approve', body, user);
}

async function renderPeople(user) {
  const emails = (await pendingEmailApprovals(user.employeeId)).length;
  const employees = (await currentEmployees()).slice().sort((a, b) => a.name.localeCompare(b.name));
  const rows = employees.map(e => {
    const id = encodeURIComponent(e.id);
    return `
      <div class="mgr-row person" data-find="${escapeHtml(`${e.name} ${e.id}`.toLowerCase())}">
        <a href="/calendar?employee_id=${id}" style="color:inherit;text-decoration:none;flex:1;min-width:0;"><strong>${escapeHtml(e.name)}</strong><small>${escapeHtml(e.id)}</small></a>
        <span class="mgr-links" style="white-space:nowrap;"><a href="/documents?employee_id=${id}">Documents</a><a href="/admin/employee/edit?employee_id=${id}" style="margin-right:0;">Edit</a></span>
      </div>`;
  }).join('');
  const body = `
    <div class="mgr-narrow">
      <a class="staff-btn primary" href="/admin/employee-registration" style="margin-bottom:12px;">Add staff, login codes, leavers${emails ? ` (${emails})` : ''}</a>
      <input type="search" id="find" placeholder="Search by name or ID" style="width:100%;box-sizing:border-box;padding:12px;border-radius:10px;border:1px solid #D0D5DA;font-size:16px;margin-bottom:12px;">
      <div class="card">${rows || '<div style="color:#7C8896;">No staff yet.</div>'}</div>
    </div>
    <script>
      document.getElementById('find').addEventListener('input', function () {
        var q = this.value.trim().toLowerCase();
        document.querySelectorAll('.person').forEach(function (row) { row.style.display = row.dataset.find.indexOf(q) === -1 ? 'none' : ''; });
      });
    </script>`;
  return pageShell('People', '', 'people', body, user);
}

async function renderMore(user) {
  const unread = await unreadNotificationCountAll();
  const sn = CONFIG.ZK_DEVICE_SN;
  const device = sn ? await getDeviceStatus(sn) : null;
  const choice = (href, icon, title, hint = '') => `
    <a class="staff-choice" href="${href}"><span class="ico">${icon}</span><span><strong>${title}</strong>${hint ? `<small>${hint}</small>` : ''}</span></a>`;
  const body = `
    <div class="mgr-narrow">
      ${choice(`/dashboard?date=${todayStr()}`, '📋', 'Day sheet', 'Everyone on any date')}
      ${choice('/calendar?view=company', '📅', 'Calendar and holidays')}
      ${choice('/admin/reports', '📊', 'Reports', 'Monthly attendance and leave')}
      ${choice('/admin/deviations', '⚠️', 'Other-branch punches', 'Past decisions')}
      ${choice('/admin/remote-punches', '📍', 'Remote punches')}
      ${choice('/notifications', '🔔', `Notifications${unread ? ` (${unread})` : ''}`, 'Sent to staff')}
      ${choice('/admin/settings', '⚙️', 'Settings', sn ? `Biometric device: ${!device ? 'never connected' : isDeviceOffline(device.last_seen) ? 'offline' : 'online'}` : '')}
      ${choice('/admin/device-pins', '🔢', 'Biometric PIN mappings')}
      ${isAdminRole(user) ? choice('/admin/activity-log', '🗂️', 'Activity log') : ''}
    </div>`;
  return pageShell('More', '', 'more', body, user);
}

// The "Hours worked" box above a tapped day's punches. The figure is computeDayStatus's own
// hoursWorked, so it always agrees with the reports; a day without a plain total says why.
function dayHoursHtml(employee, status, dayPunches, lang) {
  const duration = minutes => {
    const h = Math.floor(minutes / 60), m = minutes % 60;
    if (!h) return t(lang, 'calendar.duration_m', { m });
    return m ? t(lang, 'calendar.duration_hm', { h, m }) : t(lang, 'calendar.duration_h', { h });
  };
  let worked = duration(Math.round((status.hoursWorked || 0) * 60));
  let note = '';
  if (status.deviation === 'absent') {
    note = t(lang, 'calendar.hours_marked_absent');
  } else if (status.status === 'Active') {
    worked = '—';
    note = t(lang, 'calendar.hours_active');
  } else if (!status.checkOut) {
    worked = '—';
    note = t(lang, 'calendar.hours_punch_missing');
  } else if (status.checkOutAuto) {
    // Same cut-off computeDayStatus uses: shift end, or the auto punch-out if earlier.
    const shiftEnd = getShiftForDate(employee, status.date, dayPunches).end;
    const autoAt = status.checkOut.slice(11, 16);
    note = t(lang, 'calendar.hours_auto', { time: autoAt < shiftEnd ? autoAt : shiftEnd });
  }
  const figure = (label, value) => `<div><div style="color:#5F6B78;font-size:0.86em;">${escapeHtml(label)}</div><div style="font-size:1.4em;font-weight:700;">${escapeHtml(value)}</div></div>`;
  return `
        <div class="cal-hours" style="display:flex;gap:10px 28px;flex-wrap:wrap;background:#F5F6F8;border-radius:10px;padding:12px 16px;margin-bottom:12px;">
          ${figure(t(lang, 'calendar.hours_worked'), worked)}
          ${status.breakMinutes > 0 ? figure(t(lang, 'calendar.hours_break'), duration(status.breakMinutes)) : ''}
          ${note ? `<div style="flex-basis:100%;font-size:0.88em;color:#4C5A68;">${escapeHtml(note)}</div>` : ''}
        </div>`;
}

async function renderCalendar(employee, year, month, user) {
  const lang = langOf(user);
  const monthStr = String(month).padStart(2, '0');
  const firstOfMonth = new Date(`${year}-${monthStr}-01T00:00:00`);
  const daysInMonth = new Date(year, month, 0).getDate();
  const startWeekday = firstOfMonth.getDay();

  // Weekday header cells and day cells share one grid (rather than two separate
  // grids stacked on top of each other) so their columns are guaranteed to line
  // up — two independent grids each auto-size their own 1fr columns from their
  // own content, and "Upcoming"/"Week Off" need more width than "Sun"/"Mon", so
  // they drift out of alignment on narrow screens where that content overflows.
  const headerCells = ['calendar.sun', 'calendar.mon', 'calendar.tue', 'calendar.wed', 'calendar.thu', 'calendar.fri', 'calendar.sat']
    .map(k => `<div style="color:#7C8896;font-size:0.75em;text-align:center;padding-bottom:6px;">${t(lang, k)}</div>`);

  // Same fix as the Reports page (see computeMonthlyStatusGrid): fire every day's
  // computeDayStatus concurrently instead of one after another. A month view was doing
  // up to ~31 sequential round-trips to Turso (2-4 queries each inside computeDayStatus),
  // which is what made Calendar slow — especially over a phone's higher-latency network.
  const dateStrs = [];
  for (let d = 1; d <= daysInMonth; d++) dateStrs.push(`${year}-${monthStr}-${String(d).padStart(2, '0')}`);
  const monthPrefix = `${year}-${monthStr}`;
  const [dayStatuses, monthPunches, monthBreaks] = await Promise.all([
    Promise.all(dateStrs.map(dateStr => computeDayStatus(employee.id, dateStr))),
    // The month's punches and breaks in one query each, for the times, sources and
    // tap-a-day details, rather than per day on top of computeDayStatus's own queries.
    db.prepare('SELECT * FROM punches WHERE employee_id = ? AND timestamp LIKE ? ORDER BY timestamp ASC').all(employee.id, `${monthPrefix}%`),
    db.prepare('SELECT * FROM breaks WHERE employee_id = ? AND start_ts LIKE ? ORDER BY start_ts ASC').all(employee.id, `${monthPrefix}%`),
  ]);
  // Remote punch locations are for admins only, not the employee's own view.
  const showLocation = isManagementRole(user);
  const hhmm = ts => ts.slice(11, 16);

  const isStaff = !isManagementRole(user);
  const days = [];
  const cells = [];
  const details = [];
  for (let i = 0; i < startWeekday; i++) cells.push('<div></div>');
  dayStatuses.forEach((status, i) => {
    const d = i + 1;
    const dateStr = dateStrs[i];
    const isToday = dateStr === todayStr();
    // Same punches computeDayStatus counts: first is the check-in, last the check-out
    // (only once they pair up).
    const dayPunches = status.status === 'Not Employed' ? [] : monthPunches.filter(p => p.timestamp.startsWith(dateStr));
    const punches = effectivePunches(dayPunches);
    const breaks = monthBreaks.filter(b => b.start_ts.startsWith(dateStr));
    const checkIn = punches[0];
    const styleKey = calendarStyleKey(status.status, checkIn);
    const s = STATUS_STYLE[styleKey] || STATUS_STYLE['Upcoming'];
    const checkOut = punches.length % 2 === 0 ? punches[punches.length - 1] : null;
    const timesHtml = checkIn ? `
      <div class="cal-times" style="font-size:0.7em;margin-top:3px;line-height:1.4;font-variant-numeric:tabular-nums;">
        <span title="${t(lang, 'calendar.check_in')}" style="white-space:nowrap;">${hhmm(checkIn.timestamp)}${punchSourceTag(checkIn.source)}</span><br>
        <span title="${t(lang, 'calendar.check_out')}" style="white-space:nowrap;">${checkOut ? `${hhmm(checkOut.timestamp)}${punchSourceTag(checkOut.source)}` : '—'}</span>
      </div>` : '';
    // A day punched at a branch that isn't theirs, still waiting on a manager.
    const deviationPending = status.deviation === 'pending';
    const tone = dayTone(status.status, { isToday, checkedIn: !!checkIn, deviationPending });
    days.push({ status: status.status, tone });
    const word = !isStaff || tone === 'none' || ['fine', 'Week Off', 'Upcoming', 'Not Employed'].some(x => x === tone || x === status.status)
      ? '' : t(lang, `status.${styleKey}`);
    const tappable = !!checkIn || (isStaff && tone === 'check');
    if (isStaff) cells.push(`<div class="cal-day tone-${tone}${tappable ? ' has-times' : ''}" data-day="${dateStr}" style="border-radius:8px;padding:8px 2px;min-height:44px;text-align:center;overflow-wrap:anywhere;${isToday ? 'outline:2px solid #1565C0;' : ''}">
      <div style="font-weight:700;">${d}</div><div style="font-size:0.62em;line-height:1.15;">${escapeHtml(word)}</div>
    </div>`);
    else cells.push(`<div class="cal-day${checkIn ? ' has-times' : ''}" data-day="${dateStr}"${deviationPending ? ` title="${escapeHtml(t(lang, 'calendar.deviation'))}"` : ''} style="background:${s.bg};color:${s.fg};border-radius:8px;padding:8px 6px;min-height:52px;overflow-wrap:break-word;${deviationPending ? 'outline:2px solid #C62828;outline-offset:-2px;' : (isToday ? 'outline:2px solid #1565C0;' : '')}">
      <div style="font-weight:700;">${d}</div>
      <div class="cal-status" style="font-size:0.72em;font-weight:600;overflow-wrap:break-word;hyphens:auto;">${escapeHtml(t(lang, `status.${styleKey}`))}</div>${timesHtml}
    </div>`);
    if (!tappable) return;
    // A correction can only be asked for in the current month, on a day that is over.
    const fixKind = isStaff && !isToday && dateStr.slice(0, 7) === todayStr().slice(0, 7) ? FIX_KIND[status.status] : null;

    const events = [
      ...punches.map((p, idx) => {
        let detail = '';
        if (p.source === 'correction') detail = t(lang, 'calendar.correction_by', { name: p.marked_by || '—' });
        else if (p.branch) detail = p.deviation ? `${p.branch} ⚠ ${t(lang, 'calendar.deviation')}` : p.branch;
        else if (isRemotePunch(p) && showLocation) detail = { html: locationCell(p) };
        return { time: p.timestamp, cells: [t(lang, idx % 2 === 0 ? 'calendar.check_in' : 'calendar.check_out'), hhmm(p.timestamp), punchSourceName(p.source, lang), detail] };
      }),
      ...breaks.map(b => {
        const minutes = b.end_ts ? Math.round((parseTimestamp(b.end_ts) - parseTimestamp(b.start_ts)) / 60000) : null;
        return {
          time: b.start_ts,
          cells: [t(lang, 'calendar.break'), `${hhmm(b.start_ts)} – ${b.end_ts ? hhmm(b.end_ts) : ''}`, '—',
            minutes == null ? t(lang, 'calendar.break_open') : t(lang, 'calendar.break_minutes', { n: minutes })],
        };
      }),
    ].sort((a, b) => a.time.localeCompare(b.time));
    const dateLabel = new Date(`${dateStr}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
    details.push(`
      <div class="cal-detail" data-day="${dateStr}" hidden>
        <div style="font-weight:700;margin-bottom:8px;">${escapeHtml(dateLabel)} · ${escapeHtml(t(lang, `status.${styleKey}`))}</div>${dayHoursHtml(employee, status, dayPunches, lang)}
        <table>
          <tr><th>${t(lang, 'calendar.col_event')}</th><th>${t(lang, 'calendar.col_time')}</th><th>${t(lang, 'calendar.col_source')}</th><th>${t(lang, 'calendar.col_details')}</th></tr>
          ${events.map(e => `<tr>${e.cells.map(c => `<td>${c && c.html ? c.html : escapeHtml(c || '—')}</td>`).join('')}</tr>`).join('')}
        </table>
        ${fixKind ? `<a class="staff-btn primary" style="margin-top:12px;" href="/corrections?date=${dateStr}&kind=${fixKind}">${t(lang, 'staff.month.fix_day')}</a>` : ''}
      </div>`);
  });

  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const monthName = t(lang, `calendar.month.${month}`);

  const legend = Object.keys(STATUS_STYLE).filter(s => s !== 'Not Employed' || dayStatuses.some(d => d.status === s)).map(status => `
    <span style="display:inline-flex;align-items:center;gap:5px;font-size:0.8em;margin-right:14px;margin-bottom:6px;">
      <span style="width:10px;height:10px;border-radius:50%;background:${STATUS_STYLE[status].dot || STATUS_STYLE[status].fg};display:inline-block;"></span>${t(lang, `status.${status}`)}
    </span>`).join('') + `
    <span style="display:inline-flex;align-items:center;gap:5px;font-size:0.8em;margin-right:14px;margin-bottom:6px;">
      <span style="width:10px;height:10px;border-radius:3px;outline:2px solid #C62828;outline-offset:-2px;display:inline-block;"></span>${t(lang, 'calendar.deviation_pending')}
    </span>`;
  const sourceLegend = Object.keys(PUNCH_SOURCE_TAGS).map(source => `
    <span style="display:inline-flex;align-items:center;gap:3px;font-size:0.8em;margin-right:14px;margin-bottom:6px;color:#4C5A68;">
      ${punchSourceTag(source)}${escapeHtml(punchSourceName(source, lang))}
    </span>`).join('');

  const summary = monthSummary(days);
  const summaryCard = `
    <div class="card">${[
      ['present', summary.present], ['late', summary.late], ['half_day', summary.halfDay],
      ['leave', summary.leave], ['absent', summary.absent], ['to_fix', summary.toFix],
    ].filter(([key, n]) => n > 0 || key === 'present').map(([key, n]) => `
      <div class="staff-row" style="padding:5px 0;"><span>${t(lang, `staff.month.${key}`)}</span><strong>${n}</strong></div>`).join('')}
    </div>`;
  const toneLegend = `<div style="display:flex;gap:8px;margin-top:12px;font-size:0.8em;">${['fine', 'check', 'off']
    .map(tone => `<span class="tone-${tone}" style="padding:3px 10px;border-radius:999px;">${t(lang, `staff.month.tone_${tone}`)}</span>`).join('')}</div>`;
  const body = `
    ${isManagementRole(user) ? calendarViewToggle(employee.id, 'mine') : ''}
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
        <a href="/calendar?employee_id=${escapeHtml(employee.id)}&year=${prevYear}&month=${prevMonth}" style="text-decoration:none;font-size:1.2em;">&#8249;</a>
        <div style="font-weight:700;font-size:1.1em;">${monthName} ${year}</div>
        <a href="/calendar?employee_id=${escapeHtml(employee.id)}&year=${nextYear}&month=${nextMonth}" style="text-decoration:none;font-size:1.2em;">&#8250;</a>
      </div>
      <div class="cal-grid" style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;">${headerCells.join('')}${cells.join('')}</div>
      ${isStaff ? toneLegend : ''}
    </div>
    <div class="card" id="calDetails">
      <div class="cal-detail-hint" style="color:#7C8896;font-size:0.9em;">${t(lang, 'calendar.tap_hint')}</div>
      ${details.join('')}
    </div>
    ${isStaff ? summaryCard : `<div class="card">${legend}<div class="cal-legend" style="margin-top:8px;">${sourceLegend}</div></div>`}
    <script>
      (function () {
        document.querySelectorAll('.cal-day.has-times').forEach(function (cell) {
          cell.addEventListener('click', function () {
            var day = cell.dataset.day;
            document.querySelectorAll('.cal-day').forEach(function (c) { c.classList.toggle('cal-selected', c === cell); });
            document.querySelectorAll('.cal-detail').forEach(function (d) { d.hidden = d.dataset.day !== day; });
            document.querySelector('.cal-detail-hint').hidden = true;
            var panel = document.getElementById('calDetails');
            if (panel.getBoundingClientRect().top > window.innerHeight) panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          });
        });
      })();
    </script>`;
  return pageShell(t(lang, isStaff ? 'staff.tab.month' : 'calendar.title'), employee.id, 'calendar', body, user);
}

async function renderLeave(employee, balances, requests, user, error, prefill = {}) {
  const isAdmin = isManagementRole(user);
  const lang = langOf(user);
  const balanceCards = await leaveUsageCardsHtml(balances, requests, lang);
  const previous = prefill.previous || null;
  const selectedType = prefill.leave_type || (previous && previous.leave_type) || '';

  const typeOptions = LEAVE_TYPES.map(lt => `<option value="${escapeHtml(lt)}" ${lt === selectedType ? 'selected' : ''}>${escapeHtml(t(lang, `leave_type.${lt}`))}</option>`).join('');

  const pending = requests.filter(r => r.status === 'pending');
  const history = requests.filter(r => r.status !== 'pending');
  const byId = new Map(requests.map(r => [r.id, r]));
  const reapplied = await reappliedIds('leave_requests', employee.id);
  const certs = await latestCertificatesByRequest(requests.filter(r => r.leave_type === CERTIFICATE_LEAVE_TYPE).map(r => r.id));
  const describe = r => `${t(lang, `leave_type.${r.leave_type}`)}, ${r.start_date} – ${r.end_date}`;
  const attemptsBefore = async r => (await earlierAttempts(r, async id => byId.get(id) || await getRequestById('leave_requests', id))).length;

  // An employee's own Sick Leave: whether a certificate is on file, and a picker to add
  // or replace one while the request is pending. The check result is for managers only.
  const certificateStateHtml = r => {
    if (r.leave_type !== CERTIFICATE_LEAVE_TYPE) return '';
    const cert = certs.get(r.id);
    const state = cert && cert.purged_at
      ? `<div style="font-size:0.85em;color:#7C8896;margin-top:4px;">${escapeHtml(t(lang, 'leave.cert_deleted', { days: CERTIFICATE_RETENTION_DAYS }))}</div>`
      : cert
        ? `<div style="font-size:0.85em;color:#2E7D32;margin-top:4px;">✓ ${escapeHtml(t(lang, 'leave.cert_attached'))}</div>`
        : `<div style="font-size:0.85em;color:#7C8896;margin-top:4px;">${escapeHtml(t(lang, 'leave.cert_none'))}</div>`;
    if (r.status !== 'pending' || isAdmin) return state;
    const label = t(lang, cert ? 'leave.cert_replace' : 'leave.cert_add');
    return `${state}<form method="POST" action="/leave/certificate" ${certificateFormData(lang, label)} style="margin-top:4px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
      <input type="hidden" name="leave_request_id" value="${r.id}">${certificateFieldsHtml()}
      ${CONFIG.CERTIFICATE_CHECK === 'on' ? `<div style="flex-basis:100%;font-size:0.78em;color:#5F6B7A;">${escapeHtml(t(lang, 'leave.cert_hint_ai'))}</div>` : ''}
      <button type="submit" style="padding:4px 10px;border-radius:6px;border:1px solid #1565C0;background:#fff;color:#1565C0;font-weight:600;font-size:0.85em;">${escapeHtml(label)}</button>
    </form>`;
  };

  const pendingRows = (await Promise.all(pending.map(async r => `
    <tr>
      <td>${escapeHtml(t(lang, `leave_type.${r.leave_type}`))}${attemptBadge(r, await attemptsBefore(r), lang)}</td>
      <td>${escapeHtml(r.start_date)} &ndash; ${escapeHtml(r.end_date)}</td>
      <td>${escapeHtml(r.reason || '—')}${await earlierAttemptsHtml('leave_requests', r, byId, lang)}</td>
      <td>
        ${isAdmin
          ? decideFormHtml('/leave/decide', { id: r.id, employee_id: employee.id })
          : statusBadge('Upcoming', t(lang, 'status.awaiting_approval'), lang)}
        ${certificateStateHtml(r)}
      </td>
    </tr>`))).join('') || `<tr><td colspan="4" style="color:#9AA5B1;">${t(lang, 'leave.no_pending')}</td></tr>`;

  const historyRows = history.map(r => `
    <tr>
      <td>${escapeHtml(t(lang, `leave_type.${r.leave_type}`))}</td>
      <td>${escapeHtml(r.start_date)} &ndash; ${escapeHtml(r.end_date)}</td>
      <td>${escapeHtml(r.reason || '—')}</td>
      <td>${statusBadge(r.status === 'approved' ? 'Present' : 'Absent', t(lang, `status.${r.status}`), lang)}${certificateStateHtml(r)}${isAdmin ? '' : reapplyLinkHtml(`/leave?reapply=${r.id}`, r, reapplied, lang)}</td>
      <td>${decisionNoteHtml(r)}</td>
    </tr>`).join('') || `<tr><td colspan="5" style="color:#9AA5B1;">${t(lang, 'leave.no_history')}</td></tr>`;

  const applyLabel = t(lang, previous ? 'notes.submit_again' : 'leave.apply_btn');
  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card card-summary">
      <div style="font-weight:700;margin-bottom:12px;">${t(lang, 'leave.balance')}</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(min(200px,100%),1fr));gap:12px;">${balanceCards}</div>
    </div>
    ${isAdmin ? `<div class="card" style="color:#7C8896;font-size:0.9em;">Employees apply for their own leave — admin can only review and approve/reject below.</div>` : `
    <div class="card" id="apply">
      <div style="font-weight:700;margin-bottom:12px;">${t(lang, 'leave.apply_title')}</div>
      ${previous ? reapplyBannerHtml(previous, lang, describe) : ''}
      <form method="POST" action="/leave/apply" ${certificateFormData(lang, applyLabel)} style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
        <input type="hidden" name="employee_id" value="${escapeHtml(employee.id)}">
        ${previous ? `<input type="hidden" name="previous_request_id" value="${previous.id}">` : ''}
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'leave.type')}</label>
          <select name="leave_type" id="leaveType" style="padding:7px;border-radius:6px;border:1px solid #D0D5DA;">${typeOptions}</select>
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'leave.from')}</label>
          <input type="date" name="start_date" required value="${escapeHtml(prefill.start_date || (previous && previous.start_date) || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'leave.to')}</label>
          <input type="date" name="end_date" required value="${escapeHtml(prefill.end_date || (previous && previous.end_date) || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div style="flex:1;min-width:140px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'leave.reason')} *</label>
          <input type="text" name="reason" required minlength="3" maxlength="${NOTE_MAX_LENGTH}" value="${escapeHtml(prefill.reason || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <div id="certField" style="flex-basis:100%;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'leave.cert_label')}</label>
          ${certificateFieldsHtml()}
          <div style="font-size:0.78em;color:#9AA5B1;">${t(lang, previous && certs.get(previous.id) && !certs.get(previous.id).purged_at ? 'leave.cert_hint_reapply' : 'leave.cert_hint')}</div>
          <div style="font-size:0.78em;color:#5F6B7A;margin-top:2px;">${escapeHtml(t(lang, 'leave.privacy_note', { days: CERTIFICATE_RETENTION_DAYS }))}</div>
          ${CONFIG.CERTIFICATE_CHECK === 'on' ? `<div style="font-size:0.78em;color:#5F6B7A;margin-top:2px;">${escapeHtml(t(lang, 'leave.cert_hint_ai'))}</div>` : ''}
          <noscript><div style="font-size:0.78em;color:#C62828;">${escapeHtml(t(lang, 'leave.cert_needs_js'))}</div></noscript>
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">${escapeHtml(applyLabel)}</button>
      </form>
      <script>
        (function () {
          var type = document.getElementById('leaveType'), field = document.getElementById('certField');
          function update() {
            var sick = type.value === ${JSON.stringify(CERTIFICATE_LEAVE_TYPE)};
            field.style.display = sick ? '' : 'none';
            if (!sick) field.querySelector('input[type=file]').value = '';
          }
          type.addEventListener('change', update); update();
        })();
      </script>
    </div>`}
    <div class="card card-history">
      <div style="font-weight:700;margin-bottom:10px;">${t(lang, 'leave.pending')}</div>
      <table><tr><th>${t(lang, 'leave.type')}</th><th>${t(lang, 'leave.dates')}</th><th>${t(lang, 'leave.reason')}</th><th>${isAdmin ? 'Action' : t(lang, 'leave.status')}</th></tr>${pendingRows}</table>
    </div>
    <div class="card card-history">
      <div style="font-weight:700;margin-bottom:10px;">${t(lang, 'leave.history')}</div>
      <table><tr><th>${t(lang, 'leave.type')}</th><th>${t(lang, 'leave.dates')}</th><th>${t(lang, 'leave.reason')}</th><th>${t(lang, 'leave.status')}</th><th>${t(lang, 'notes.col_manager_note')}</th></tr>${historyRows}</table>
    </div>
    ${certificateFormScript()}`;
  return pageShell(t(lang, 'leave.title'), employee.id, 'leave', body, user);
}

async function renderPermission(employee, requests, monthlySummary, user, error, prefill = {}) {
  const lang = langOf(user);
  const pending = requests.filter(r => r.status === 'pending');
  const history = requests.filter(r => r.status !== 'pending');
  const previous = prefill.previous || null;
  const byId = new Map(requests.map(r => [r.id, r]));
  const reapplied = await reappliedIds('permission_requests', employee.id);
  const describe = r => t(lang, 'notes.describe_permission', { time: r.leave_time, date: r.date });
  const attemptsBefore = async r => (await earlierAttempts(r, async id => byId.get(id) || await getRequestById('permission_requests', id))).length;

  const hoursCell = r => {
    const h = computePermissionHours(employee, r.date, r.leave_time);
    return h > PERMISSION_DAILY_CAP_HOURS
      ? `<span style="color:#C62828;font-weight:600;">${h}h</span>`
      : `${h}h`;
  };

  const pendingRows = (await Promise.all(pending.map(async r => `
    <tr>
      <td>${escapeHtml(r.date)}${attemptBadge(r, await attemptsBefore(r), lang)}</td>
      <td>${escapeHtml(r.leave_time)}</td>
      <td>${hoursCell(r)}</td>
      <td>${escapeHtml(r.reason || '—')}${await earlierAttemptsHtml('permission_requests', r, byId, lang)}</td>
      <td>${statusBadge('Upcoming', t(lang, 'status.awaiting_approval'), lang)}</td>
    </tr>`))).join('') || `<tr><td colspan="5" style="color:#9AA5B1;">${t(lang, 'permission.no_pending')}</td></tr>`;

  const historyRows = history.map(r => `
    <tr>
      <td>${escapeHtml(r.date)}</td>
      <td>${escapeHtml(r.leave_time)}</td>
      <td>${hoursCell(r)}</td>
      <td>${escapeHtml(r.reason || '—')}</td>
      <td>${statusBadge(r.status === 'approved' ? 'Present' : 'Absent', t(lang, `status.${r.status}`), lang)}${reapplyLinkHtml(`/permission?reapply=${r.id}`, r, reapplied, lang)}</td>
      <td>${decisionNoteHtml(r)}</td>
    </tr>`).join('') || `<tr><td colspan="6" style="color:#9AA5B1;">${t(lang, 'permission.no_history')}</td></tr>`;

  const summaryCard = `
    <div class="card card-summary">
      <div style="font-weight:700;margin-bottom:6px;">${t(lang, 'permission.summary_title')}</div>
      <div style="display:flex;gap:24px;">
        <div>
          <div style="font-size:1.6em;font-weight:700;">${monthlySummary.usedHours}h</div>
          <div style="color:#7C8896;font-size:0.85em;">${t(lang, 'permission.used')}</div>
        </div>
        <div>
          <div style="font-size:1.6em;font-weight:700;${monthlySummary.remainingHours < 0 ? 'color:#C62828;' : ''}">${monthlySummary.remainingHours}h</div>
          <div style="color:#7C8896;font-size:0.85em;">${monthlySummary.remainingHours < 0 ? t(lang, 'permission.over_budget') : t(lang, 'permission.remaining')}</div>
        </div>
      </div>
    </div>`;

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    ${summaryCard}
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;">${t(lang, 'permission.apply_title')}</div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">${t(lang, 'permission.apply_hint')}</p>
      ${previous ? reapplyBannerHtml(previous, lang, describe) : ''}
      <form method="POST" action="/permission/apply" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
        <input type="hidden" name="employee_id" value="${escapeHtml(employee.id)}">
        ${previous ? `<input type="hidden" name="previous_request_id" value="${previous.id}">` : ''}
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'permission.date')}</label>
          <input type="date" name="date" required value="${escapeHtml(prefill.date || (previous && previous.date) || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'permission.leaving_at')}</label>
          <input type="time" name="leave_time" required value="${escapeHtml(prefill.leave_time || (previous && previous.leave_time) || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div style="flex:1;min-width:140px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'permission.reason')} *</label>
          <input type="text" name="reason" required minlength="3" maxlength="${NOTE_MAX_LENGTH}" value="${escapeHtml(prefill.reason || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">${t(lang, previous ? 'notes.submit_again' : 'permission.apply_btn')}</button>
      </form>
    </div>
    <div class="card card-history">
      <div style="font-weight:700;margin-bottom:10px;">${t(lang, 'permission.pending')}</div>
      <table><tr><th>${t(lang, 'permission.col_date')}</th><th>${t(lang, 'permission.col_leaving_at')}</th><th>${t(lang, 'permission.col_hours')}</th><th>${t(lang, 'permission.col_reason')}</th><th>${t(lang, 'permission.col_status')}</th></tr>${pendingRows}</table>
    </div>
    <div class="card card-history">
      <div style="font-weight:700;margin-bottom:10px;">${t(lang, 'permission.history')}</div>
      <table><tr><th>${t(lang, 'permission.col_date')}</th><th>${t(lang, 'permission.col_leaving_at')}</th><th>${t(lang, 'permission.col_hours')}</th><th>${t(lang, 'permission.col_reason')}</th><th>${t(lang, 'permission.col_status')}</th><th>${t(lang, 'notes.col_manager_note')}</th></tr>${historyRows}</table>
    </div>`;
  return pageShell(t(lang, 'permission.title'), employee.id, 'permission', body, user);
}

async function renderOvertime(employee, requests, todayOvertimeMinutes, todayAuthorized, user, error, prefill = {}) {
  const lang = langOf(user);
  const pending = requests.filter(r => r.status === 'pending');
  const history = requests.filter(r => r.status !== 'pending');
  const previous = prefill.previous || null;
  const byId = new Map(requests.map(r => [r.id, r]));
  const reapplied = await reappliedIds('overtime_requests', employee.id);
  const describe = r => t(lang, 'notes.describe_overtime', { hours: r.planned_hours, date: r.date });
  const attemptsBefore = async r => (await earlierAttempts(r, async id => byId.get(id) || await getRequestById('overtime_requests', id))).length;

  const pendingRows = (await Promise.all(pending.map(async r => `
    <tr>
      <td>${escapeHtml(r.date)}${attemptBadge(r, await attemptsBefore(r), lang)}</td>
      <td>${r.planned_hours != null ? escapeHtml(String(r.planned_hours)) + 'h' : '—'}</td>
      <td>${escapeHtml(r.reason || '—')}${await earlierAttemptsHtml('overtime_requests', r, byId, lang)}</td>
      <td>${statusBadge('Upcoming', t(lang, 'status.awaiting_approval'), lang)}</td>
    </tr>`))).join('') || `<tr><td colspan="4" style="color:#9AA5B1;">${t(lang, 'overtime.no_pending')}</td></tr>`;

  const historyRows = history.map(r => `
    <tr>
      <td>${escapeHtml(r.date)}</td>
      <td>${r.planned_hours != null ? escapeHtml(String(r.planned_hours)) + 'h' : '—'}</td>
      <td>${escapeHtml(r.reason || '—')}</td>
      <td>${statusBadge(r.status === 'approved' ? 'Present' : 'Absent', t(lang, `status.${r.status}`), lang)}${reapplyLinkHtml(`/overtime?reapply=${r.id}`, r, reapplied, lang)}</td>
      <td>${decisionNoteHtml(r)}</td>
    </tr>`).join('') || `<tr><td colspan="5" style="color:#9AA5B1;">${t(lang, 'overtime.no_history')}</td></tr>`;

  const todayCard = todayOvertimeMinutes > 0 ? `
    <div class="card card-summary">
      <div style="font-weight:700;margin-bottom:6px;">${t(lang, 'overtime.today_title')}</div>
      <div style="display:flex;align-items:center;gap:10px;">
        <div style="font-size:1.6em;font-weight:700;">${formatMinutesAsHM(todayOvertimeMinutes)}</div>
        ${todayAuthorized
          ? statusBadge('Present', t(lang, 'status.authorized'), lang)
          : statusBadge('Absent', t(lang, 'status.unauthorized'), lang)}
      </div>
    </div>` : '';

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    ${todayCard}
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;">${t(lang, 'overtime.request_title')}</div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">${t(lang, 'overtime.request_hint')}</p>
      ${previous ? reapplyBannerHtml(previous, lang, describe) : ''}
      <form method="POST" action="/overtime/apply" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
        <input type="hidden" name="employee_id" value="${escapeHtml(employee.id)}">
        ${previous ? `<input type="hidden" name="previous_request_id" value="${previous.id}">` : ''}
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'overtime.date')}</label>
          <input type="date" name="date" required value="${escapeHtml(prefill.date || (previous && previous.date) || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'overtime.planned_hours')}</label>
          <input type="number" name="planned_hours" step="0.5" min="0.5" required value="${escapeHtml(String(prefill.planned_hours || (previous && previous.planned_hours) || ''))}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:90px;">
        </div>
        <div style="flex:1;min-width:140px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'overtime.reason')} *</label>
          <input type="text" name="reason" required minlength="3" maxlength="${NOTE_MAX_LENGTH}" value="${escapeHtml(prefill.reason || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">${t(lang, previous ? 'notes.submit_again' : 'overtime.request_btn')}</button>
      </form>
    </div>
    <div class="card card-history">
      <div style="font-weight:700;margin-bottom:10px;">${t(lang, 'overtime.pending')}</div>
      <table><tr><th>${t(lang, 'overtime.col_date')}</th><th>${t(lang, 'overtime.col_planned_hours')}</th><th>${t(lang, 'overtime.col_reason')}</th><th>${t(lang, 'overtime.col_status')}</th></tr>${pendingRows}</table>
    </div>
    <div class="card card-history">
      <div style="font-weight:700;margin-bottom:10px;">${t(lang, 'overtime.history')}</div>
      <table><tr><th>${t(lang, 'overtime.col_date')}</th><th>${t(lang, 'overtime.col_planned_hours')}</th><th>${t(lang, 'overtime.col_reason')}</th><th>${t(lang, 'overtime.col_status')}</th><th>${t(lang, 'notes.col_manager_note')}</th></tr>${historyRows}</table>
    </div>`;
  return pageShell(t(lang, 'overtime.title'), employee.id, 'overtime', body, user);
}

// JSON for an inline <script>: < > & and the line separators escaped, so a value can
// never close the script tag or break the line.
function safeJson(value) {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
}
// "LGF branch → Greenfield Tower → back, 27.8 km, ₹222.40" for notifications and logs.
function tripSummaryText(trip) {
  const names = tripStops(trip).map(st => String(st.address || '').split(',')[0].trim()).filter(Boolean);
  const amount = trip.amount != null ? `, ${formatInr(trip.amount)}` : '';
  return `${names.join(' → ')}${trip.round_trip ? ' → back' : ''}, ${trip.distance_km} km${amount}`;
}
// Photo ids per trip id, for the thumbnails in both trip tables.
async function tripPhotoIds(trips) {
  const ids = (trips || []).map(tr => tr.id);
  const out = new Map(ids.map(id => [id, []]));
  if (!ids.length) return out;
  const rows = await db.prepare(`SELECT id, trip_id FROM field_trip_photos WHERE trip_id IN (${ids.map(() => '?').join(',')}) ORDER BY id`).all(...ids);
  for (const r of rows) out.get(r.trip_id) && out.get(r.trip_id).push(r.id);
  return out;
}
function tripPhotosHtml(photoIds, subtitle, lang = 'en') {
  if (!photoIds || !photoIds.length) return '<span style="color:#9AA5B1;">—</span>';
  return `<div style="display:flex;gap:4px;flex-wrap:wrap;">${photoIds.map((id, i) =>
    `<a ${fileLinkAttrs(`/field-trip/photo?id=${id}`, t(lang, 'viewer.trip_photo', { n: i + 1, total: photoIds.length }), subtitle)}><img src="/field-trip/photo?id=${id}" alt="${escapeHtml(t(lang, 'viewer.trip_photo', { n: i + 1, total: photoIds.length }))}" loading="lazy" style="width:38px;height:38px;object-fit:cover;border-radius:6px;border:1px solid #D0D5DA;display:block;"></a>`).join('')}</div>`;
}
// The stops of a trip as a compact route with each leg's km, plus a Google Maps link
// through the same points so the distance can be checked in one tap.
function tripRouteHtml(trip, { mapsLink = false, lang = 'en' } = {}) {
  const stops = tripStops(trip);
  const parts = stops.map((st, i) => {
    const name = String(st.address || '').split(',')[0].trim() || st.address || '—';
    const km = i > 0 && st.km != null ? ` <span style="color:#9AA5B1;font-size:0.85em;white-space:nowrap;">(${escapeHtml(String(st.km))} km)</span>` : '';
    return `<span title="${escapeHtml(st.address || '')}">${escapeHtml(name)}</span>${km}`;
  });
  if (trip.round_trip) {
    // The return leg isn't a stop of its own: it's whatever the total has beyond the legs.
    const legs = stops.reduce((sum, st) => sum + (Number(st.km) || 0), 0);
    const backKm = Math.round((Number(trip.distance_km) - legs) * 100) / 100;
    const km = backKm > 0 ? ` <span style="color:#9AA5B1;font-size:0.85em;white-space:nowrap;">(${backKm} km)</span>` : '';
    parts.push(`<span style="color:#7C8896;">${escapeHtml(t(lang, 'fieldtrip.back_to_start'))}</span>${km}`);
  }
  const link = mapsLink ? `<div style="margin-top:3px;"><a href="${escapeHtml(googleMapsUrl(stops, !!trip.round_trip))}" target="_blank" rel="noopener" style="font-size:0.82em;">Check in Google Maps ↗</a></div>` : '';
  return `<div style="line-height:1.5;">${parts.join(' <span style="color:#9AA5B1;">→</span> ')}</div>${link}`;
}
async function renderFieldTrip(employeeId, trips, user, error) {
  const lang = langOf(user);
  const reapplied = await reappliedIds('field_trips', employeeId);
  // A rejected trip is submitted again right in its row: same trip, new reason.
  const resubmitHtml = trip => {
    if (trip.status !== 'rejected') return '';
    if (reapplied.has(trip.id)) return `<div style="font-size:0.82em;color:#7C8896;margin-top:4px;">${escapeHtml(t(lang, 'notes.reapplied'))}</div>`;
    return `<form method="POST" action="/field-trip/reapply" style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">
      <input type="hidden" name="previous_request_id" value="${trip.id}">
      <input type="text" name="reason" required minlength="3" maxlength="${NOTE_MAX_LENGTH}" placeholder="${escapeHtml(t(lang, 'fieldtrip.reason_again_placeholder'))}" style="flex:1;min-width:150px;padding:5px;border-radius:6px;border:1px solid #D0D5DA;font-size:0.88em;">
      <button type="submit" style="padding:4px 10px;border-radius:6px;border:1px solid #1565C0;background:#fff;color:#1565C0;font-weight:600;font-size:0.85em;">${escapeHtml(t(lang, 'notes.submit_again'))}</button>
    </form>`;
  };
  const tripsById = new Map((trips || []).map(trip => [trip.id, trip]));
  const attempts = new Map(await Promise.all((trips || []).map(async trip =>
    [trip.id, (await earlierAttempts(trip, async id => tripsById.get(id) || await getRequestById('field_trips', id))).length])));
  const photoIds = await tripPhotoIds(trips);
  const recentRows = (trips || []).map(trip => {
    const statusCell = trip.status === 'pending'
      ? statusBadge('Upcoming', t(lang, 'status.awaiting_approval'), lang)
      : statusBadge(trip.status === 'approved' ? 'Present' : 'Absent', t(lang, `status.${trip.status}`), lang);
    const amount = trip.amount != null
      ? `${escapeHtml(formatInr(trip.amount))}<div style="color:#9AA5B1;font-size:0.82em;font-weight:400;">${escapeHtml(formatInr(trip.rate_per_km))}/km</div>`
      : '<span style="color:#9AA5B1;">—</span>';
    const photosCell = (photoIds.get(trip.id) || []).length ? `<div style="margin-top:6px;">${tripPhotosHtml(photoIds.get(trip.id), trip.date, lang)}</div>` : '';
    const note = trip.decision_note ? `<div style="margin-top:6px;font-size:0.85em;">${decisionNoteHtml(trip)}</div>` : '';
    return `
    <tr>
      <td style="white-space:nowrap;">${escapeHtml(trip.date)}${attemptBadge(trip, attempts.get(trip.id) || 0, lang)}</td>
      <td style="min-width:180px;">${tripRouteHtml(trip, { lang })}<div style="color:#7C8896;font-size:0.85em;margin-top:2px;">${escapeHtml(trip.reason || '—')}</div>${photosCell}</td>
      <td style="white-space:nowrap;font-weight:600;">${escapeHtml(String(trip.distance_km))} km<div style="margin-top:4px;">${amount}</div></td>
      <td>${statusCell}${note}${resubmitHtml(trip)}</td>
    </tr>`;
  }).join('') || `<tr><td colspan="4" style="color:#9AA5B1;">${t(lang, 'fieldtrip.no_trips')}</td></tr>`;

  // Offices as ready-made stops (the branch's saved location), with the employee's own
  // branch filled in as the starting point when they have exactly one.
  const offices = CONFIG.BRANCH_LIST.filter(b => b.location).map(b => ({ address: `The Work Villa — ${b.name}`, lat: b.location.lat, lon: b.location.lng }));
  const employee = employeeId ? await getEmployee(employeeId) : null;
  const ownBranches = employee ? employeeBranches(employee.branch) : { all: false, names: [] };
  const homeOffice = !ownBranches.all && ownBranches.names.length === 1 ? offices.find(o => o.address === `The Work Villa — ${ownBranches.names[0]}`) : null;
  const today = formatTimestamp(new Date()).split(' ')[0];
  const earliest = (() => { const d = new Date(`${today}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - FIELD_TRIP_BACKDATE_DAYS); return d.toISOString().slice(0, 10); })();
  const photoRequired = CONFIG.FIELD_TRIP_PHOTO_REQUIRED === 'on';
  const L = key => t(lang, key);
  const clientText = {
    stopStart: L('fieldtrip.stop_start_placeholder'), stopNext: L('fieldtrip.address_placeholder'),
    moveUp: L('fieldtrip.move_up'), moveDown: L('fieldtrip.move_down'), remove: L('fieldtrip.remove_stop'),
    kmFrom: L('fieldtrip.km_from'), backTo: L('fieldtrip.back_to'), office: L('fieldtrip.office'),
    calculating: L('fieldtrip.calculating'), couldNotCalculate: L('fieldtrip.could_not_calculate'),
    somethingWrong: L('fieldtrip.something_wrong'), fillEvery: L('fieldtrip.fill_every_stop'),
    addPhotoToSubmit: L('fieldtrip.add_photo_to_submit'), submit: L('fieldtrip.submit_btn'),
    recording: L('fieldtrip.recording'), recorded: L('fieldtrip.recorded'), couldNotRecord: L('fieldtrip.could_not_record'),
    reasonRequired: t(lang, 'notes.err_reason_required'), maxStops: L('fieldtrip.max_stops'), addStop: L('fieldtrip.add_stop'),
    matched: L('fieldtrip.matched'), drivingAbout: L('fieldtrip.driving_about'), addPhoto: L('fieldtrip.add_photo'),
    photoFailed: L('fieldtrip.photo_failed'), removePhoto: L('fieldtrip.remove_photo'), plusReturn: L('fieldtrip.plus_return'),
  };
  const body = `
    <style>
      .ft-grid { display:grid; grid-template-columns:minmax(0,1.1fr) minmax(0,1fr); gap:16px; align-items:start; }
      @media (max-width: 860px) { .ft-grid { grid-template-columns:1fr; } }
      .ft-label { display:block; font-size:0.8em; color:#7C8896; margin-bottom:4px; }
      .ft-input { padding:8px; border-radius:6px; border:1px solid #D0D5DA; width:100%; box-sizing:border-box; font:inherit; }
      .ft-stop { display:grid; grid-template-columns:26px minmax(0,1fr) auto; gap:8px; align-items:center; position:relative; padding:4px 0; }
      .ft-stop:not(:last-child)::after { content:""; position:absolute; left:12px; top:28px; bottom:-6px; border-left:2px dotted #D0D5DA; }
      .ft-pin { width:24px; height:24px; border-radius:50%; background:#1565C0; color:#fff; font-weight:700; font-size:0.72em; display:grid; place-items:center; z-index:1; }
      .ft-stop.first .ft-pin { background:#2E7D32; } .ft-stop.last .ft-pin { background:#C62828; }
      .ft-leg { grid-column:2 / 4; font-size:0.78em; color:#7C8896; margin-top:-2px; }
      .ft-leg .warn { color:#B26A00; }
      .ft-ib { border:0; background:transparent; color:#7C8896; cursor:pointer; width:28px; height:28px; border-radius:6px; font-size:1em; }
      .ft-ib:hover:not(:disabled) { background:#EEF1F4; color:#1F2933; } .ft-ib:disabled { opacity:.3; cursor:default; }
      .ac-wrap { position:relative; }
      .ac-drop { display:none; position:absolute; left:0; right:0; top:100%; z-index:20; background:#fff; border:1px solid #D0D5DA; border-radius:6px; margin-top:2px; max-height:240px; overflow-y:auto; box-shadow:0 4px 14px rgba(0,0,0,0.12); }
      .ac-item { padding:8px 10px; font-size:0.9em; cursor:pointer; } .ac-item small { display:block; color:#7C8896; }
      .ac-item:hover, .ac-item.active { background:#E3F2FD; }
      .ft-photos { display:grid; grid-template-columns:repeat(auto-fill, minmax(80px, 1fr)); gap:8px; }
      .ft-ph { position:relative; aspect-ratio:1; border-radius:8px; overflow:hidden; background:#EEF1F4; }
      .ft-ph img { width:100%; height:100%; object-fit:cover; display:block; }
      .ft-ph button { position:absolute; top:4px; right:4px; width:22px; height:22px; border-radius:50%; border:0; background:rgba(0,0,0,.6); color:#fff; cursor:pointer; font-size:0.8em; }
      .ft-addph { aspect-ratio:1; border:1.5px dashed #D0D5DA; border-radius:8px; background:#fff; color:#7C8896; font:inherit; font-size:0.8em; cursor:pointer; }
      .ft-addph:hover { border-color:#1565C0; color:#1565C0; }
      .ft-map { border:1px solid #D0D5DA; border-radius:8px; background:#F4F7F3; aspect-ratio:4/3; overflow:hidden; }
      .ft-map svg { width:100%; height:100%; display:block; }
      .ft-sum { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:1px; background:#D0D5DA; border:1px solid #D0D5DA; border-radius:8px; overflow:hidden; margin-top:12px; }
      .ft-sum div { background:#fff; padding:10px 12px; } .ft-sum b { display:block; font-size:1.2em; font-variant-numeric:tabular-nums; }
      .ft-sum span { font-size:0.75em; color:#7C8896; }
      @media (max-width: 480px) { .ft-sum { grid-template-columns:1fr; } }
      #ftSubmit:disabled { opacity:.55; cursor:not-allowed; }
    </style>
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="ft-grid">
      <div class="card" style="min-width:0;">
        <div style="font-weight:700;margin-bottom:6px;">${L('fieldtrip.title')}</div>
        <p style="color:#7C8896;font-size:0.9em;margin-top:0;">${L('fieldtrip.hint')}</p>
        <div style="margin-bottom:12px;max-width:200px;">
          <label class="ft-label" for="tripDate">${L('fieldtrip.col_date')}</label>
          <input id="tripDate" class="ft-input" type="date" value="${today}" min="${earliest}" max="${today}">
        </div>
        <label class="ft-label">${L('fieldtrip.stops_label')}</label>
        <div id="ftStops"></div>
        <div style="display:flex;flex-wrap:wrap;gap:10px;justify-content:space-between;align-items:center;margin:8px 0 14px;">
          <button type="button" id="ftAddStop" style="padding:7px 14px;border-radius:6px;border:1px dashed #1565C0;background:#fff;color:#1565C0;font-weight:600;cursor:pointer;"></button>
          <label style="display:inline-flex;gap:8px;align-items:center;font-size:0.9em;cursor:pointer;"><input type="checkbox" id="ftRound" style="width:16px;height:16px;"> ${L('fieldtrip.round_trip')}</label>
        </div>
        <div style="margin-bottom:14px;">
          <label class="ft-label" for="tripReason">${L('fieldtrip.reason')} *</label>
          <input id="tripReason" class="ft-input" type="text" maxlength="${NOTE_MAX_LENGTH}" placeholder="${escapeHtml(L('fieldtrip.reason_placeholder'))}">
        </div>
        <label class="ft-label">${L('fieldtrip.photos_label')} <span>${escapeHtml(t(lang, photoRequired ? 'fieldtrip.photos_required' : 'fieldtrip.photos_optional', { max: FIELD_TRIP_MAX_PHOTOS }))}</span></label>
        <div class="ft-photos" id="ftPhotos"></div>
        <input type="file" id="ftFile" accept="image/*" multiple hidden>
        <p style="color:#7C8896;font-size:0.8em;margin:6px 0 0;">${L('fieldtrip.photos_hint')}</p>
      </div>
      <div class="card" style="min-width:0;">
        <div class="ft-map" id="ftMap"></div>
        <div class="ft-sum">
          <div><b id="ftKm">—</b><span>${L('fieldtrip.total_distance')}</span></div>
          <div><b id="ftStopCount">0</b><span>${L('fieldtrip.stops_label')}</span></div>
          <div><b id="ftAmount" style="color:#2E7D32;">—</b><span id="ftRate"></span></div>
        </div>
        <div id="ftStatus" style="font-size:0.85em;color:#7C8896;margin:8px 0 12px;min-height:1.2em;"></div>
        ${CONFIG.FIELD_TRIP_RATE_PER_KM > 0 ? `<p style="color:#7C8896;font-size:0.8em;margin:0 0 12px;">${L('fieldtrip.amount_note')}</p>` : ''}
        <button type="button" id="ftSubmit" disabled style="width:100%;padding:10px 18px;border-radius:8px;border:none;background:#2E7D32;color:#fff;font-weight:600;cursor:pointer;"></button>
      </div>
    </div>
    <div class="card" style="overflow-x:auto;">
      <div style="font-weight:700;margin-bottom:10px;">${L('fieldtrip.recent_title')}</div>
      <table><tr><th>${L('fieldtrip.col_date')}</th><th>${L('fieldtrip.col_route')}</th><th>${L('fieldtrip.col_distance')}</th><th>${L('fieldtrip.col_status')}</th></tr>${recentRows}</table>
    </div>
    <script>
    (function () {
      var T = ${safeJson(clientText)};
      var OFFICES = ${safeJson(offices)};
      var RATE = ${safeJson(CONFIG.FIELD_TRIP_RATE_PER_KM || 0)};
      var MAX_STOPS = ${safeJson(CONFIG.FIELD_TRIP_MAX_STOPS)};
      var MAX_PHOTOS = ${safeJson(FIELD_TRIP_MAX_PHOTOS)};
      var PHOTO_REQUIRED = ${safeJson(photoRequired)};
      var stops = [${homeOffice ? safeJson(homeOffice) : 'null'}, null];
      var roundTrip = false, photos = [], route = null, calcSeq = 0, calcTimer = null, submitting = false;
      var $ = function (id) { return document.getElementById(id); };
      function esc(s) { var d = document.createElement('div'); d.textContent = s == null ? '' : s; return d.innerHTML; }
      function inr(n) { var whole = Math.round(n * 100) % 100 === 0; return '₹' + Number(n).toLocaleString('en-IN', { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }); }
      function letter(i) { return String.fromCharCode(65 + i); }
      function short(a) { return String(a || '').split(',')[0]; }
      function filled() { return stops.length >= 2 && stops.every(function (s) { return s && s.address; }); }

      function renderStops() {
        var el = $('ftStops'); el.innerHTML = '';
        var n = stops.length;
        stops.forEach(function (s, i) {
          var row = document.createElement('div');
          row.className = 'ft-stop' + (i === 0 ? ' first' : '') + (i === n - 1 && !roundTrip ? ' last' : '');
          row.innerHTML = '<div class="ft-pin">' + letter(i) + '</div>'
            + '<div class="ac-wrap"><input type="text" class="ft-input" autocomplete="off" id="ftStop' + i + '" placeholder="' + esc(i === 0 ? T.stopStart : T.stopNext) + '"><div class="ac-drop"></div></div>'
            + '<div style="display:flex;"><button type="button" class="ft-ib" title="' + esc(T.moveUp) + '" aria-label="' + esc(T.moveUp) + '"' + (i === 0 ? ' disabled' : '') + ' data-up="' + i + '">↑</button>'
            + '<button type="button" class="ft-ib" title="' + esc(T.moveDown) + '" aria-label="' + esc(T.moveDown) + '"' + (i === n - 1 ? ' disabled' : '') + ' data-down="' + i + '">↓</button>'
            + '<button type="button" class="ft-ib" title="' + esc(T.remove) + '" aria-label="' + esc(T.remove) + '"' + (n <= 2 ? ' disabled' : '') + ' data-rm="' + i + '">✕</button></div>';
          var leg = route && route.stops[i];
          if (i > 0 && leg && s && s.address) {
            var d = document.createElement('div'); d.className = 'ft-leg';
            d.innerHTML = '↳ ' + esc(T.kmFrom.split('{{km}}').join(leg.km).split('{{from}}').join(letter(i - 1)));
            if (leg.geocoded) d.innerHTML += ' · <span class="warn">' + esc(T.matched) + ' ' + esc(leg.address) + '</span>';
            row.appendChild(d);
          } else if (i === 0 && leg && leg.geocoded) {
            var d0 = document.createElement('div'); d0.className = 'ft-leg';
            d0.innerHTML = '<span class="warn">' + esc(T.matched) + ' ' + esc(leg.address) + '</span>';
            row.appendChild(d0);
          }
          el.appendChild(row);
          var input = row.querySelector('input');
          input.value = s ? s.address : '';
          attachAutocomplete(input, row.querySelector('.ac-drop'), i);
        });
        if (roundTrip && n >= 2) {
          var back = document.createElement('div'); back.className = 'ft-stop last';
          var backName = stops[0] && stops[0].address ? short(stops[0].address) : letter(0);
          back.innerHTML = '<div class="ft-pin">A</div><div style="color:#7C8896;padding:8px 0;">' + esc(T.backTo.split('{{place}}').join(backName)) + '</div><div></div>';
          if (route && route.returnKm != null) back.innerHTML += '<div class="ft-leg">↳ ' + esc(T.kmFrom.split('{{km}}').join(route.returnKm).split('{{from}}').join(letter(n - 1))) + '</div>';
          el.appendChild(back);
        }
        el.querySelectorAll('[data-up]').forEach(function (b) { b.onclick = function () { var i = +b.dataset.up; var x = stops[i - 1]; stops[i - 1] = stops[i]; stops[i] = x; changed(); }; });
        el.querySelectorAll('[data-down]').forEach(function (b) { b.onclick = function () { var i = +b.dataset.down; var x = stops[i + 1]; stops[i + 1] = stops[i]; stops[i] = x; changed(); }; });
        el.querySelectorAll('[data-rm]').forEach(function (b) { b.onclick = function () { stops.splice(+b.dataset.rm, 1); changed(); }; });
        var add = $('ftAddStop');
        add.disabled = n >= MAX_STOPS;
        add.textContent = n >= MAX_STOPS ? T.maxStops.split('{{max}}').join(MAX_STOPS) : T.addStop;
      }

      // LocationIQ type-ahead on one stop: debounced fetch, keyboard and mouse selection.
      // An empty box offers the offices. A pick carries exact coordinates; typing after a
      // pick drops them, and the server geocodes whatever was typed instead.
      function attachAutocomplete(input, drop, idx) {
        var items = [], active = -1, timer = null;
        function close() { drop.style.display = 'none'; drop.innerHTML = ''; items = []; active = -1; }
        function render() {
          if (!items.length) { close(); return; }
          drop.innerHTML = items.map(function (s, i) {
            return '<div class="ac-item' + (i === active ? ' active' : '') + '" data-i="' + i + '">' + esc(s.address) + (s.office ? '<small>' + esc(T.office) + '</small>' : '') + '</div>';
          }).join('');
          drop.style.display = 'block';
          Array.prototype.forEach.call(drop.children, function (el) {
            el.addEventListener('mousedown', function (e) { e.preventDefault(); select(+el.getAttribute('data-i')); });
          });
        }
        function select(i) {
          var s = items[i]; if (!s) return;
          stops[idx] = { address: s.address, lat: s.lat, lon: s.lon };
          close(); changed();
          var next = $('ftStop' + (idx + 1));
          if (next && !next.value) next.focus();
        }
        function offices(q) {
          return OFFICES.filter(function (o) { return !q || o.address.toLowerCase().indexOf(q.toLowerCase()) >= 0; })
            .map(function (o) { return { address: o.address, lat: o.lat, lon: o.lon, office: true }; });
        }
        input.addEventListener('focus', function () { if (!input.value.trim()) { items = offices(''); active = -1; render(); } });
        input.addEventListener('input', function () {
          var q = input.value.trim();
          stops[idx] = q ? { address: q } : null; // typing drops any picked coordinates
          route = null; refreshSummary();
          clearTimeout(timer);
          if (q.length < 3) { items = offices(q); active = -1; render(); return; }
          timer = setTimeout(function () {
            fetch('/api/places/autocomplete?q=' + encodeURIComponent(q))
              .then(function (r) { return r.json(); })
              .then(function (d) {
                if (input.value.trim() !== q) return;
                items = offices(q).concat((d.suggestions || []).map(function (s) { return { address: s.description, lat: s.lat, lon: s.lon }; }));
                active = -1; render();
              })
              .catch(close);
          }, 250);
        });
        input.addEventListener('keydown', function (e) {
          if (drop.style.display !== 'block') return;
          if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(active + 1, items.length - 1); render(); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(active - 1, 0); render(); }
          else if (e.key === 'Enter') { if (active >= 0) { e.preventDefault(); select(active); } }
          else if (e.key === 'Escape') { close(); }
        });
        input.addEventListener('blur', function () {
          setTimeout(close, 150);
          // A typed address that wasn't picked still needs a distance: work it out now.
          if (stops[idx] && stops[idx].lat === undefined) scheduleCalc(0);
        });
      }

      function changed() { route = null; renderStops(); refreshSummary(); scheduleCalc(150); }
      function scheduleCalc(delay) {
        clearTimeout(calcTimer);
        if (!filled()) { renderMap(); return; }
        calcTimer = setTimeout(calc, delay);
      }
      function calc() {
        if (!filled()) return;
        var seq = ++calcSeq;
        $('ftStatus').style.color = '#7C8896'; $('ftStatus').textContent = T.calculating;
        fetch('/api/field-trip/distance', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ stops: stops, round_trip: roundTrip })
        }).then(function (r) { return r.json().then(function (d) { return { ok: r.ok, d: d }; }); }).then(function (res) {
          if (seq !== calcSeq) return; // a newer edit is already being calculated
          if (!res.ok) { route = null; $('ftStatus').style.color = '#C62828'; $('ftStatus').textContent = res.d.error || T.couldNotCalculate; refreshSummary(); renderMap(); return; }
          route = res.d;
          // Keep the exact points the server routed, so submitting routes the same ones.
          route.stops.forEach(function (s, i) { stops[i] = { address: s.address, lat: s.lat, lon: s.lon }; });
          $('ftStatus').textContent = route.durationText ? T.drivingAbout.split('{{duration}}').join(route.durationText) : '';
          renderStops(); refreshSummary(); renderMap();
        }).catch(function () { if (seq === calcSeq) { $('ftStatus').style.color = '#C62828'; $('ftStatus').textContent = T.somethingWrong; } });
      }

      function refreshSummary() {
        var count = stops.filter(function (s) { return s && s.address; }).length;
        $('ftStopCount').textContent = count + (roundTrip && count >= 2 ? ' ' + T.plusReturn : '');
        $('ftKm').textContent = route ? route.distanceKm + ' km' : '—';
        $('ftAmount').textContent = route && route.amount != null ? inr(route.amount) : '—';
        $('ftRate').textContent = RATE > 0 ? inr(RATE) + '/km' : '';
        var btn = $('ftSubmit');
        var needPhoto = PHOTO_REQUIRED && !photos.length;
        btn.disabled = submitting || !route || needPhoto;
        if (!submitting) btn.textContent = !filled() ? T.fillEvery : (needPhoto ? T.addPhotoToSubmit : T.submit);
      }

      // Route sketch from the stops' coordinates: pins in order, joined by the path.
      // Straight lines between stops for orientation; the distance is the road distance.
      function renderMap() {
        var pts = route ? route.stops : stops.filter(function (s) { return s && s.lat !== undefined; });
        var el = $('ftMap');
        if (!pts.length) { el.innerHTML = ''; return; }
        var lats = pts.map(function (p) { return +p.lat; }), lons = pts.map(function (p) { return +p.lon; });
        var minLat = Math.min.apply(null, lats), maxLat = Math.max.apply(null, lats), minLon = Math.min.apply(null, lons), maxLon = Math.max.apply(null, lons);
        var cosLat = Math.cos((minLat + maxLat) / 2 * Math.PI / 180);
        var spanX = Math.max((maxLon - minLon) * cosLat, 0.002), spanY = Math.max(maxLat - minLat, 0.002);
        var W = 400, H = 300, pad = 40, scale = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
        var cx = (minLon + maxLon) / 2, cy = (minLat + maxLat) / 2;
        function xy(p) { return [W / 2 + (p.lon - cx) * cosLat * scale, H / 2 - (p.lat - cy) * scale]; }
        var path = pts.map(function (p, i) { var c = xy(p); return (i ? 'L' : 'M') + c[0].toFixed(1) + ' ' + c[1].toFixed(1); }).join(' ');
        if (route && route.roundTrip && pts.length > 1) { var c0 = xy(pts[0]); path += ' L' + c0[0].toFixed(1) + ' ' + c0[1].toFixed(1); }
        var pins = pts.map(function (p, i) {
          var c = xy(p), col = i === 0 ? '#2E7D32' : (i === pts.length - 1 && !(route && route.roundTrip) ? '#C62828' : '#1565C0');
          return '<g transform="translate(' + c[0].toFixed(1) + ' ' + c[1].toFixed(1) + ')"><path d="M0 0 C-9 -12 -11 -16 -11 -21 A11 11 0 1 1 11 -21 C11 -16 9 -12 0 0Z" fill="' + col + '" stroke="#fff" stroke-width="2"/><text y="-17" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">' + letter(i) + '</text></g>';
        }).join('');
        el.innerHTML = '<svg viewBox="0 0 400 300" role="img" aria-label="Route sketch"><rect width="400" height="300" fill="#F4F7F3"/>'
          + (pts.length > 1 ? '<path d="' + path + '" fill="none" stroke="#1565C0" stroke-width="3" stroke-dasharray="7 5" stroke-linejoin="round" opacity=".8"/>' : '') + pins + '</svg>';
      }

      // Photos are shrunk on the phone (max 1000px JPEG) before upload, like profile photos.
      function shrink(file) {
        return new Promise(function (resolve, reject) {
          var img = new Image(), url = URL.createObjectURL(file);
          img.onload = function () {
            var w = img.naturalWidth, h = img.naturalHeight, max = 1000;
            if (w > max || h > max) { if (w > h) { h = Math.round(h * max / w); w = max; } else { w = Math.round(w * max / h); h = max; } }
            var c = document.createElement('canvas'); c.width = w; c.height = h;
            c.getContext('2d').drawImage(img, 0, 0, w, h);
            URL.revokeObjectURL(url);
            var data = c.toDataURL('image/jpeg', 0.8);
            if (data.length > 640000) data = c.toDataURL('image/jpeg', 0.6);
            resolve({ filename: baseName(file.name) + '.jpg', content_type: 'image/jpeg', data_base64: data.split(',')[1], preview: data });
          };
          img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('unreadable')); };
          img.src = url;
        });
      }
      function baseName(name) { name = name || 'photo'; var dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(0, dot) : name; }
      function renderPhotos() {
        var el = $('ftPhotos'); el.innerHTML = '';
        photos.forEach(function (p, i) {
          var d = document.createElement('div'); d.className = 'ft-ph';
          d.innerHTML = '<img alt=""><button type="button" aria-label="' + esc(T.removePhoto) + '" title="' + esc(T.removePhoto) + '">✕</button>';
          d.querySelector('img').src = p.preview;
          d.querySelector('button').onclick = function () { photos.splice(i, 1); renderPhotos(); refreshSummary(); };
          el.appendChild(d);
        });
        if (photos.length < MAX_PHOTOS) {
          var b = document.createElement('button'); b.type = 'button'; b.className = 'ft-addph'; b.textContent = '📷 ' + T.addPhoto;
          b.onclick = function () { $('ftFile').click(); };
          el.appendChild(b);
        }
      }
      $('ftFile').addEventListener('change', function (e) {
        var files = Array.prototype.slice.call(e.target.files, 0, MAX_PHOTOS - photos.length);
        e.target.value = '';
        Promise.all(files.map(function (f) { return shrink(f).catch(function () { return null; }); })).then(function (list) {
          if (list.some(function (x) { return !x; })) { $('ftStatus').style.color = '#C62828'; $('ftStatus').textContent = T.photoFailed; }
          photos = photos.concat(list.filter(Boolean)).slice(0, MAX_PHOTOS);
          renderPhotos(); refreshSummary();
        });
      });

      $('ftAddStop').onclick = function () {
        if (stops.length >= MAX_STOPS) return;
        stops.push(null); route = null; renderStops(); refreshSummary();
        var el = $('ftStop' + (stops.length - 1)); if (el) el.focus();
      };
      $('ftRound').onchange = function (e) { roundTrip = e.target.checked; changed(); };
      $('ftSubmit').onclick = function () {
        var reason = $('tripReason').value.trim();
        if (reason.length < 3) { $('ftStatus').style.color = '#C62828'; $('ftStatus').textContent = T.reasonRequired; $('tripReason').focus(); return; }
        if (!route) return;
        submitting = true; var btn = $('ftSubmit'); btn.disabled = true; btn.textContent = T.recording;
        fetch('/api/field-trip/record', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            date: $('tripDate').value, stops: stops, round_trip: roundTrip, reason: reason,
            photos: photos.map(function (p) { return { filename: p.filename, content_type: p.content_type, data_base64: p.data_base64 }; })
          })
        }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); }).then(function (res) {
          if (!res.ok) { submitting = false; $('ftStatus').style.color = '#C62828'; $('ftStatus').textContent = res.d.error || T.couldNotRecord; refreshSummary(); return; }
          btn.textContent = T.recorded;
          setTimeout(function () { window.location.reload(); }, 900);
        }).catch(function () { submitting = false; $('ftStatus').style.color = '#C62828'; $('ftStatus').textContent = T.somethingWrong; refreshSummary(); });
      };

      renderStops(); renderPhotos(); refreshSummary(); renderMap();
    })();
    </script>`;
  return pageShell(t(lang, 'nav.field_trips'), employeeId || '', 'field-trip', body, user);
}

// Accounts-team view: every recorded field trip, for fuel reimbursement.
async function renderAdminFieldTrips(trips, user) {
  const byId = new Map(trips.map(trip => [trip.id, trip]));
  const describe = trip => `${trip.date}, ${trip.distance_km} km${trip.amount != null ? `, ${formatInr(trip.amount)}` : ''}`;
  const photoIds = await tripPhotoIds(trips);
  const rows = (await Promise.all(trips.map(async trip => {
    const emp = await getEmployee(trip.employee_id);
    const before = await earlierAttempts(trip, async id => byId.get(id) || await getRequestById('field_trips', id));
    const statusCell = trip.status === 'pending'
      ? decideFormHtml('/field-trip/decide', { id: trip.id, employee_id: trip.employee_id })
      : `${statusBadge(trip.status === 'approved' ? 'Present' : 'Absent', trip.status)}<div style="margin-top:4px;font-size:0.9em;">${decisionNoteHtml(trip)}</div>`;
    const amount = trip.amount != null
      ? `${escapeHtml(formatInr(trip.amount))}<div style="color:#9AA5B1;font-size:0.82em;font-weight:400;">${escapeHtml(formatInr(trip.rate_per_km))}/km</div>`
      : '<span style="color:#9AA5B1;">—</span>';
    return `
    <tr id="request-${trip.id}">
      <td><strong>${escapeHtml(emp ? emp.name : trip.employee_id)}</strong><div style="color:#9AA5B1;font-size:0.85em;">${escapeHtml(trip.employee_id)}</div><div style="white-space:nowrap;margin-top:4px;">${escapeHtml(trip.date)}</div>${attemptBadge(trip, before.length)}</td>
      <td style="min-width:200px;">
        ${tripRouteHtml(trip, { mapsLink: true })}
        <div style="color:#5F6B7A;font-size:0.88em;margin-top:6px;">${escapeHtml(trip.reason || '—')}</div>
        ${trip.status === 'pending' ? await earlierAttemptsHtml('field_trips', trip, byId, 'en', describe) : ''}
        ${(photoIds.get(trip.id) || []).length ? `<div style="margin-top:6px;">${tripPhotosHtml(photoIds.get(trip.id), `${emp ? emp.name : trip.employee_id} · ${trip.date}`)}</div>` : ''}
      </td>
      <td style="white-space:nowrap;font-weight:600;">${escapeHtml(String(trip.distance_km))} km<div style="margin-top:4px;">${amount}</div></td>
      <td>${statusCell}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="4" style="color:#9AA5B1;">No field trips recorded yet</td></tr>`;
  // Only approved trips count toward reimbursement — pending/rejected ones shouldn't
  // inflate what accounts actually pays out. The month is the trip's own date.
  const month = formatTimestamp(new Date()).slice(0, 7);
  const sum = (list, f) => Math.round(list.reduce((s, trip) => s + (Number(trip[f]) || 0), 0) * 100) / 100;
  const approved = trips.filter(trip => trip.status === 'approved');
  const approvedThisMonth = approved.filter(trip => String(trip.date).startsWith(month));
  const pending = trips.filter(trip => trip.status === 'pending');
  const stat = (value, label) => `<div><div style="font-size:1.4em;font-weight:700;font-variant-numeric:tabular-nums;">${escapeHtml(value)}</div><div style="color:#7C8896;font-size:0.85em;">${escapeHtml(label)}</div></div>`;
  const rateOn = CONFIG.FIELD_TRIP_RATE_PER_KM > 0;
  const body = `
    <div class="card" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:14px;">
      ${stat(rateOn || pending.some(trip => trip.amount != null) ? formatInr(sum(pending, 'amount')) : `${sum(pending, 'distance_km')} km`, `Waiting for approval (${pending.length})`)}
      ${stat(formatInr(sum(approvedThisMonth, 'amount')), 'Approved this month')}
      ${stat(`${sum(approvedThisMonth, 'distance_km')} km`, 'Approved distance this month')}
    </div>
    <div class="card" style="color:#7C8896;font-size:0.9em;">
      Trips employees made away from the office, for fuel reimbursement. The distance is the road route through every stop, worked out by the server when the trip was submitted; use "Check in Google Maps" to compare.
      Each trip keeps the rate in force when it was submitted${rateOn ? ` (currently ${escapeHtml(formatInr(CONFIG.FIELD_TRIP_RATE_PER_KM))}/km, set in Settings)` : ' (no rate is set in Settings, so new trips show distance only)'}.
      A trip only counts toward reimbursement once approved. Showing the ${trips.length} most recent — ${sum(approved, 'distance_km')} km approved in all.
    </div>
    <div class="card" style="overflow-x:auto;">
      <div style="font-weight:700;margin-bottom:10px;">Recorded Field Trips</div>
      <table><tr><th>Employee</th><th>Trip</th><th>Distance &amp; amount</th><th>Status</th></tr>${rows}</table>
    </div>`;
  return pageShell('Field Trips', '', 'field-trip', body, user);
}

// A manager's own attendance on the admin dashboard, with the same Punch button
// employees get.
function myAttendanceCard(employee, dayStatus, lang) {
  const time = ts => escapeHtml(ts.split(' ')[1].slice(0, 5));
  const facts = [
    dayStatus.checkIn ? `In ${time(dayStatus.checkIn)}` : 'Not punched in yet',
    dayStatus.checkOut ? `Out ${time(dayStatus.checkOut)}` : null,
    dayStatus.status === 'Active'
      ? `Working <span class="liveHours" data-checkin="${escapeHtml(dayStatus.checkIn.replace(' ', 'T'))}">00:00:00</span>`
      : null,
  ].filter(Boolean).join(' &nbsp;·&nbsp; ');
  return `
    <div class="card" style="background:linear-gradient(135deg,#1565C0,#1E88E5);color:#fff;display:flex;justify-content:space-between;align-items:center;gap:16px;flex-wrap:wrap;">
      <div>
        <div style="font-size:0.85em;opacity:0.85;">My attendance today</div>
        <div style="font-size:1.25em;font-weight:700;margin:2px 0 6px;">${escapeHtml(employee.name)}</div>
        <div style="font-size:0.9em;">${statusBadge(dayStatus.status, dayStatus.label, lang)} &nbsp;${facts}</div>
      </div>
      <div>${selfPunchBlock(dayStatus, lang)}</div>
    </div>
    <script>${selfPunchScript(employee, lang)}</script>`;
}

// "18:02" for today, "5 Oct 18:02" otherwise; withDate always includes the date
// (for ranges, where a bare time next to a dated one is ambiguous).
function deviceTimeLabel(ts, withDate = false) {
  if (!withDate && ts.slice(0, 10) === todayStr()) return ts.slice(11, 16);
  return `${new Date(`${ts.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })} ${ts.slice(11, 16)}`;
}
function lastHeardLabel(ts) {
  return `${escapeHtml(deviceTimeLabel(ts))} (${minutesSince(ts) < 1 ? 'just now' : `${escapeHtml(formatDuration(minutesSince(ts)))} ago`})`;
}
// Manager dashboard: device status, last sync, and a one-click re-sync of today. The
// red alert styling only applies during office hours (shouldShowOfflineAlert), when
// the PC being off is a problem rather than expected.
function deviceStatusCard({ device, lastCommand, resyncNotice }) {
  const offline = device && isDeviceOffline(device.last_seen);
  const alert = offline && shouldShowOfflineAlert(device.last_seen);
  const statusValue = !device
    ? '<span style="color:#7C8896;">● Never connected</span>'
    : (offline ? '<span style="color:#C62828;">● Offline</span>' : '<span style="color:#2E7D32;">● Online</span>');
  const lastResync = lastCommand
    ? `${escapeHtml(deviceTimeLabel(lastCommand.created_at))} · ${deviceCommandStatusBadge(lastCommand)}`
    : '<span style="color:#7C8896;">None yet</span>';
  const notice = resyncNotice === 'queued'
    ? `Re-sync for today requested. The device picks it up at its next check-in (within ${DEVICE_POLL_SECONDS / 60} minutes while it's online).`
    : resyncNotice === 'pending'
      ? "A re-sync for today is already waiting for the device's next check-in, so another one wasn't added."
      : '';
  const today = todayStr();
  return `
    <div class="card" style="${alert ? 'background:#FDECEA;border:1px solid #F5B7B1;' : ''}">
      <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:16px;flex-wrap:wrap;">
        <div style="display:flex;gap:28px;flex-wrap:wrap;">
          <div><div style="color:#7C8896;font-size:0.85em;">Biometric device</div><div style="font-weight:700;">${statusValue}</div></div>
          <div><div style="color:#7C8896;font-size:0.85em;">Last synced</div><div style="font-weight:700;">${device ? lastHeardLabel(device.last_seen) : '—'}</div></div>
          <div><div style="color:#7C8896;font-size:0.85em;">Last re-sync</div><div style="font-weight:700;">${lastResync}</div></div>
        </div>
        <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap;">
          <form method="POST" action="/admin/device/resync" style="margin:0;">
            <input type="hidden" name="from" value="${today}"><input type="hidden" name="to" value="${today}"><input type="hidden" name="return" value="dashboard">
            <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;cursor:pointer;">Re-sync today</button>
          </form>
          <a href="/admin/settings#device" style="font-size:0.82em;color:#1565C0;font-weight:600;text-decoration:none;">Other dates →</a>
        </div>
      </div>
      ${alert ? `<div style="color:#B71C1C;font-size:0.88em;margin-top:10px;"><strong>⚠ The device hasn't reached the app for ${escapeHtml(formatDuration(minutesSince(device.last_seen)))}.</strong> The office PC may be off or asleep, or the internet may be down. Punches are kept on the device and will come in once it reconnects.</div>` : ''}
      ${notice ? `<div style="background:#E3F2FD;border-radius:8px;padding:8px 12px;font-size:0.88em;margin-top:10px;">${notice}</div>` : ''}
    </div>`;
}

async function renderAdminAttendance(dateStr, rows, user, opts = {}) {
  const basePath = opts.basePath || '/dashboard';
  const title = opts.title || 'Dashboard';
  const activeNav = opts.activeNav || 'dashboard';
  const d = new Date(`${dateStr}T00:00:00`);
  const prevDate = new Date(d); prevDate.setDate(d.getDate() - 1);
  const nextDate = new Date(d); nextDate.setDate(d.getDate() + 1);
  const prevStr = todayStr(prevDate);
  const nextStr = todayStr(nextDate);
  const label = d.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });

  const tableRows = (await Promise.all(rows.map(async r => {
    const inProgress = r.status.status === 'Active';
    const hoursCell = inProgress
      ? `<span class="liveHours" data-checkin="${escapeHtml(r.status.checkIn.replace(' ', 'T'))}">00:00:00</span>`
      : (r.status.hoursWorked ? formatHoursAsClock(r.status.hoursWorked) : '—');
    const checkOutCell = r.status.checkOut
      ? (r.status.checkOutAuto
          ? statusBadge('Missed Checkout', `Auto ${r.status.checkOut.split(' ')[1]}`)
          : escapeHtml(r.status.checkOut.split(' ')[1]))
      : '—';
    const permission = await getPermissionForDate(r.employee.id, dateStr);
    let permissionCell = '<span style="color:#9AA5B1;">—</span>';
    if (permission) {
      if (permission.status === 'pending') {
        permissionCell = statusBadge('Upcoming', `Pending (${permission.leave_time})`);
      } else if (permission.status === 'approved') {
        permissionCell = statusBadge('Present', `Leave at ${permission.leave_time}`);
      } else {
        permissionCell = statusBadge('Absent', 'Rejected');
      }
    }
    const breakCell = r.status.breakMinutes > 0 || r.status.onBreak
      ? `${formatMinutesAsHM(r.status.breakMinutes || 0)}${r.status.onBreak ? ' <span style="color:#B26A00;font-weight:600;">(on break)</span>' : ''}`
      : '—';
    // A deviation still waiting on a manager tints the whole row.
    return `
    <tr${r.status.deviation === 'pending' ? ' style="background:#FFF5F5;"' : ''}>
      <td><a href="/calendar?employee_id=${escapeHtml(r.employee.id)}" style="color:#1B2430;text-decoration:none;font-weight:600;">${escapeHtml(r.employee.name)}</a> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.employee.id)})</span></td>
      <td>${statusBadge(r.status.status, r.status.label)}</td>
      <td>${r.status.checkIn ? escapeHtml(r.status.checkIn.split(' ')[1]) : '—'}</td>
      <td>${checkOutCell}</td>
      <td style="font-variant-numeric:tabular-nums;">${hoursCell}</td>
      <td>${breakCell}</td>
      <td>${permissionCell}</td>
      <td style="font-size:0.82em;">${punchedFromCell(r.status, r.employee)}</td>
    </tr>`;
  }))).join('');

  const totalEmployees = rows.length;
  const workingNow = rows.filter(r => r.status.status === 'Active').length;
  const statsWidgets = opts.showStats ? `
    <div style="display:flex;gap:16px;margin-bottom:16px;flex-wrap:wrap;">
      <div class="card" style="flex:1;min-width:160px;margin-bottom:0;">
        <div style="font-size:2em;font-weight:700;">${totalEmployees}</div>
        <div style="color:#7C8896;font-size:0.85em;">Total Employees</div>
      </div>
      <div class="card" style="flex:1;min-width:160px;margin-bottom:0;">
        <div style="font-size:2em;font-weight:700;color:#1565C0;">${workingNow}</div>
        <div style="color:#7C8896;font-size:0.85em;">Working Right Now</div>
      </div>
    </div>` : '';
  const devicePinsLink = opts.showStats
    ? `<div style="margin:-8px 0 16px;display:flex;gap:16px;flex-wrap:wrap;">
        <a href="/admin/device-pins" style="font-size:0.85em;color:#1565C0;text-decoration:none;font-weight:600;">Manage biometric device PIN mappings &rarr;</a>
      </div>`
    : '';

  const body = `
    ${opts.waitingCard || ''}
    ${opts.deviceCard ? deviceStatusCard(opts.deviceCard) : ''}
    ${opts.myAttendance ? myAttendanceCard(opts.myAttendance.employee, opts.myAttendance.dayStatus, langOf(user)) : ''}
    ${statsWidgets}
    ${devicePinsLink}
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;flex-wrap:wrap;gap:10px;">
        <a href="${basePath}?date=${prevStr}" style="text-decoration:none;font-size:1.2em;">&#8249;</a>
        <div style="font-weight:700;">${label}</div>
        <a href="${basePath}?date=${nextStr}" style="text-decoration:none;font-size:1.2em;">&#8250;</a>
        <input type="date" value="${escapeHtml(dateStr)}" onchange="location.href='${basePath}?date=' + this.value" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
      </div>
      <table><tr><th>Employee</th><th>Status</th><th>Check In</th><th>Check Out</th><th>Hours</th><th>Break</th><th>Permission</th><th>Where</th></tr>${tableRows}</table>
    </div>
    <script>
      function tickAll() {
        document.querySelectorAll('.liveHours').forEach(el => {
          const diff = Math.max(0, Date.now() - new Date(el.dataset.checkin).getTime());
          const h = String(Math.floor(diff / 3600000)).padStart(2, '0');
          const m = String(Math.floor((diff % 3600000) / 60000)).padStart(2, '0');
          const s = String(Math.floor((diff % 60000) / 1000)).padStart(2, '0');
          el.textContent = h + ':' + m + ':' + s;
        });
      }
      tickAll(); setInterval(tickAll, 1000);
    </script>`;
  return pageShell(title, (rows[0] && rows[0].employee.id) || '', activeNav, body, user);
}

async function renderAdminLeave(requests, balanceRows, user, error) {
  const pending = requests.filter(r => r.status === 'pending');
  const history = requests.filter(r => r.status !== 'pending');
  const byId = new Map(requests.map(r => [r.id, r]));
  const certs = await latestCertificatesByRequest(requests.filter(r => r.leave_type === CERTIFICATE_LEAVE_TYPE).map(r => r.id));
  const describe = r => `${r.leave_type}, ${r.start_date} – ${r.end_date}`;

  const pendingRows = (await Promise.all(pending.map(async r => {
    const emp = await getEmployee(r.employee_id);
    const before = await earlierAttempts(r, async id => byId.get(id) || await getRequestById('leave_requests', id));
    return `
    <tr id="request-${r.id}">
      <td><strong>${escapeHtml(emp ? emp.name : r.employee_id)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.employee_id)})</span>${attemptBadge(r, before.length)}</td>
      <td>${escapeHtml(r.leave_type)}</td>
      <td>${escapeHtml(r.start_date)} &ndash; ${escapeHtml(r.end_date)}</td>
      <td>${escapeHtml(r.reason || '—')}${await earlierAttemptsHtml('leave_requests', r, byId, 'en', describe)}${certificateCellHtml(r, certs.get(r.id), emp ? emp.name : r.employee_id)}</td>
      <td>${decideFormHtml('/leave/decide', { id: r.id, employee_id: r.employee_id })}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="5" style="color:#9AA5B1;">No pending requests</td></tr>`;

  const historyRows = (await Promise.all(history.map(async r => {
    const emp = await getEmployee(r.employee_id);
    return `
    <tr id="request-${r.id}">
      <td>${escapeHtml(emp ? emp.name : r.employee_id)} <span style="color:#9AA5B1;">(${escapeHtml(r.employee_id)})</span></td>
      <td>${escapeHtml(r.leave_type)}</td>
      <td>${escapeHtml(r.start_date)} &ndash; ${escapeHtml(r.end_date)}</td>
      <td>${escapeHtml(r.reason || '—')}${certificateCellHtml(r, certs.get(r.id), emp ? emp.name : r.employee_id)}</td>
      <td>${statusBadge(r.status === 'approved' ? 'Present' : 'Absent', r.status)}</td>
      <td>${decisionNoteHtml(r)}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="6" style="color:#9AA5B1;">No history yet</td></tr>`;

  const typeHeaders = LEAVE_TYPES.map(t => `<th>${escapeHtml(t)}</th>`).join('');
  const balanceTableRows = balanceRows.map(r => {
    const cells = LEAVE_TYPES.map(t => {
      const b = r.balances.find(x => x.leave_type === t);
      return `<td>${b ? b.balance : '—'}</td>`;
    }).join('');
    return `
    <tr>
      <td><strong>${escapeHtml(r.employee.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.employee.id)})</span></td>
      ${cells}
    </tr>`;
  }).join('');

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Pending — All Employees</div>
      <table><tr><th>Employee</th><th>Type</th><th>Dates</th><th>Reason</th><th>Decision</th></tr>${pendingRows}</table>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">History — All Employees</div>
      <table><tr><th>Employee</th><th>Type</th><th>Dates</th><th>Reason</th><th>Status</th><th>Note</th></tr>${historyRows}</table>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;">Leave Balances — All Employees</div>
      <p style="color:#7C8896;font-size:0.85em;margin-top:0;">
        Casual Leave / Sick Leave show paid days left this month (resets monthly, ${MONTHLY_PAID_LEAVE_CAP} paid day each —
        anything beyond that is still allowed, just unpaid). Comp Off is a running balance, unchanged.
      </p>
      <table><tr><th>Employee</th>${typeHeaders}</tr>${balanceTableRows}</table>
    </div>`;
  return pageShell('Leave', '', 'leave', body, user);
}

async function renderAdminPermission(requests, hoursReportRows, user) {
  const pending = requests.filter(r => r.status === 'pending');
  const history = requests.filter(r => r.status !== 'pending');

  const hoursCell = async r => {
    const emp = await getEmployee(r.employee_id);
    const h = emp ? computePermissionHours(emp, r.date, r.leave_time) : 0;
    return h > PERMISSION_DAILY_CAP_HOURS
      ? `<span style="color:#C62828;font-weight:600;">${h}h</span>`
      : `${h}h`;
  };

  const byId = new Map(requests.map(r => [r.id, r]));
  const describe = r => `leave at ${r.leave_time} on ${r.date}`;
  const pendingRows = (await Promise.all(pending.map(async r => {
    const emp = await getEmployee(r.employee_id);
    const before = await earlierAttempts(r, async id => byId.get(id) || await getRequestById('permission_requests', id));
    return `
    <tr id="request-${r.id}">
      <td><strong>${escapeHtml(emp ? emp.name : r.employee_id)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.employee_id)})</span>${attemptBadge(r, before.length)}</td>
      <td>${escapeHtml(r.date)}</td>
      <td>${escapeHtml(r.leave_time)}</td>
      <td>${await hoursCell(r)}</td>
      <td>${escapeHtml(r.reason || '—')}${await earlierAttemptsHtml('permission_requests', r, byId, 'en', describe)}</td>
      <td>${decideFormHtml('/permission/decide', { id: r.id, employee_id: r.employee_id })}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="6" style="color:#9AA5B1;">No pending requests</td></tr>`;

  const historyRows = (await Promise.all(history.map(async r => {
    const emp = await getEmployee(r.employee_id);
    return `
    <tr id="request-${r.id}">
      <td>${escapeHtml(emp ? emp.name : r.employee_id)} <span style="color:#9AA5B1;">(${escapeHtml(r.employee_id)})</span></td>
      <td>${escapeHtml(r.date)}</td>
      <td>${escapeHtml(r.leave_time)}</td>
      <td>${await hoursCell(r)}</td>
      <td>${escapeHtml(r.reason || '—')}</td>
      <td>${statusBadge(r.status === 'approved' ? 'Present' : 'Absent', r.status)}</td>
      <td>${decisionNoteHtml(r)}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="7" style="color:#9AA5B1;">No history yet</td></tr>`;

  const reportRows = hoursReportRows.map(r => `
    <tr>
      <td><strong>${escapeHtml(r.employee.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.employee.id)})</span></td>
      <td>${r.usedHours}h</td>
      <td>${r.remainingHours < 0
        ? `<span style="color:#C62828;font-weight:600;">${r.remainingHours}h over</span>`
        : `${r.remainingHours}h`}</td>
    </tr>`).join('');

  const body = `
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Pending — All Employees</div>
      <table><tr><th>Employee</th><th>Date</th><th>Leaving At</th><th>Hours</th><th>Reason</th><th>Decision</th></tr>${pendingRows}</table>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">History — All Employees</div>
      <table><tr><th>Employee</th><th>Date</th><th>Leaving At</th><th>Hours</th><th>Reason</th><th>Status</th><th>Note</th></tr>${historyRows}</table>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Permission Hours — This Month</div>
      <table><tr><th>Employee</th><th>Used</th><th>Remaining</th></tr>${reportRows}</table>
    </div>`;
  return pageShell('Permission', '', 'permission', body, user);
}

function correctionTimesText(r, lang) {
  return [
    r.check_in_time ? `${t(lang, 'corrections.in')} ${r.check_in_time}` : null,
    r.check_out_time ? `${t(lang, 'corrections.out')} ${r.check_out_time}` : null,
  ].filter(Boolean).join(' · ');
}
// Whether each request is past the monthly limit, worked out per month from the
// employee's own pending + approved requests (same rule as computeDayStatus).
function correctionsOverLimitById(requests) {
  const active = requests.filter(r => r.status === 'pending' || r.status === 'approved').sort((a, b) => a.id - b.id);
  const overLimit = new Set();
  for (const r of active) {
    if (r.kind === 'both') continue;
    const sameMonth = active.filter(c => c.date.slice(0, 7) === r.date.slice(0, 7));
    if (correctionOverLimit(sameMonth, r)) overLimit.add(r.id);
  }
  return overLimit;
}

async function renderCorrections(employee, requests, user, error, prefill = {}) {
  const lang = langOf(user);
  const monthPrefix = todayStr().slice(0, 7);
  const usage = summarizeCorrectionUsage(requests.filter(r => r.date.slice(0, 7) === monthPrefix && (r.status === 'pending' || r.status === 'approved')));
  const overLimit = correctionsOverLimitById(requests);
  const previous = prefill.previous || null;
  const kind = CORRECTION_KINDS.includes(prefill.kind) ? prefill.kind : (previous ? previous.kind : 'check_out');
  const byId = new Map(requests.map(r => [r.id, r]));
  const reapplied = await reappliedIds('correction_requests', employee.id);
  const describe = r => `${r.date}, ${t(lang, `corrections.kind.${r.kind}`)}`;
  // Applying again for an earlier month only works inside the 14-day window; once it
  // has closed, the link would lead to a refusal, so say that instead of offering it.
  const refileClosed = r => r.status === 'rejected' && !reapplied.has(r.id)
    && r.date.slice(0, 7) !== monthPrefix && !refilingWaiverApplies(r, r.date, todayStr());
  // The note is only news for a while after the window shuts; on older rejections (or
  // ones with no decision date to count from) it would repeat on every row, so they
  // show nothing — and never the Apply again link, which would only be refused.
  const reapplyCell = r => {
    if (!refileClosed(r)) return reapplyLinkHtml(`/corrections?reapply=${r.id}`, r, reapplied, lang);
    const closedOn = refileClosedNoteDate(r, todayStr());
    if (!closedOn) return '';
    return `<div style="font-size:0.82em;color:#8A5300;margin-top:4px;">${escapeHtml(t(lang, 'corrections.refile_closed', { date: closedOn }))}</div>`;
  };

  const rows = (await Promise.all(requests.map(async r => {
    let statusHtml = r.status === 'pending'
      ? statusBadge('Upcoming', t(lang, 'status.awaiting_approval'), lang)
      : statusBadge(r.status === 'approved' ? 'Present' : 'Absent', t(lang, `status.${r.status}`), lang);
    if (overLimit.has(r.id)) statusHtml += ` ${statusBadge('Half Day', t(lang, 'corrections.half_day_note'), lang)}`;
    const before = await earlierAttempts(r, async id => byId.get(id) || await getRequestById('correction_requests', id));
    return `
    <tr>
      <td>${escapeHtml(r.date)}${attemptBadge(r, before.length, lang)}</td>
      <td>${t(lang, `corrections.kind.${r.kind}`)}</td>
      <td>${escapeHtml(correctionTimesText(r, lang))}</td>
      <td>${escapeHtml(r.reason || '—')}${r.status === 'pending' ? await earlierAttemptsHtml('correction_requests', r, byId, lang) : ''}</td>
      <td>${statusHtml}${reapplyCell(r)}</td>
      <td>${decisionNoteHtml(r)}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="6" style="color:#9AA5B1;">${t(lang, 'corrections.no_requests')}</td></tr>`;

  const remaining = Math.max(0, CORRECTION_MONTHLY_LIMIT - usage.used);
  const fullDayLeft = Math.max(0, FULL_DAY_CORRECTION_MONTHLY_LIMIT - usage.fullDayUsed);
  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(t(lang, error.key, error.vars))}</div>` : ''}
    <div class="card card-summary">
      <div style="font-weight:700;margin-bottom:6px;">${t(lang, 'corrections.summary_title')}</div>
      <div style="display:flex;gap:28px;flex-wrap:wrap;">
        <div>
          <div style="font-size:1.6em;font-weight:700;${usage.used > CORRECTION_MONTHLY_LIMIT ? 'color:#C62828;' : ''}">${usage.used}</div>
          <div style="color:#7C8896;font-size:0.85em;">${t(lang, 'corrections.used')}</div>
        </div>
        <div>
          <div style="font-size:1.6em;font-weight:700;">${remaining}</div>
          <div style="color:#7C8896;font-size:0.85em;">${t(lang, 'corrections.remaining', { limit: CORRECTION_MONTHLY_LIMIT })}</div>
        </div>
        <div>
          <div style="font-size:1.6em;font-weight:700;">${fullDayLeft}</div>
          <div style="color:#7C8896;font-size:0.85em;">${t(lang, 'corrections.full_day_left', { limit: FULL_DAY_CORRECTION_MONTHLY_LIMIT })}</div>
        </div>
      </div>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;">${t(lang, 'corrections.apply_title')}</div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">${t(lang, 'staff.correction_hint')}</p>
      ${previous ? reapplyBannerHtml(previous, lang, describe) : ''}
      <form method="POST" action="/corrections/apply" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
        ${previous ? `<input type="hidden" name="previous_request_id" value="${previous.id}">` : ''}
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'corrections.date')}</label>
          <input type="date" name="date" required value="${escapeHtml(prefill.date || (previous && previous.date) || '')}" ${previous ? `min="${escapeHtml(previous.date < `${monthPrefix}-01` ? previous.date : `${monthPrefix}-01`)}"` : `min="${monthPrefix}-01"`} max="${todayStr()}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'corrections.missed')}</label>
          <select name="kind" id="corrKind" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
            ${CORRECTION_KINDS.map(k => `<option value="${k}" ${k === kind ? 'selected' : ''}>${t(lang, `corrections.kind.${k}`)}</option>`).join('')}
          </select>
        </div>
        <div id="corrIn">
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'corrections.check_in_time')}</label>
          <input type="time" name="check_in_time" value="${escapeHtml(prefill.check_in_time || (previous && previous.check_in_time) || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div id="corrOut">
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'corrections.check_out_time')}</label>
          <input type="time" name="check_out_time" value="${escapeHtml(prefill.check_out_time || (previous && previous.check_out_time) || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div style="flex:1;min-width:160px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">${t(lang, 'corrections.reason')} *</label>
          <input type="text" name="reason" required minlength="3" maxlength="${NOTE_MAX_LENGTH}" value="${escapeHtml(prefill.reason || '')}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">${t(lang, previous ? 'notes.submit_again' : 'corrections.submit')}</button>
      </form>
      ${usage.used >= CORRECTION_MONTHLY_LIMIT ? `<div style="background:#FBE7DE;border-radius:8px;padding:9px 12px;font-size:0.88em;margin-top:12px;">${t(lang, 'corrections.over_limit_warning', { limit: CORRECTION_MONTHLY_LIMIT })}</div>` : ''}
    </div>
    <div class="card card-history">
      <div style="font-weight:700;margin-bottom:10px;">${t(lang, 'corrections.my_requests')}</div>
      <table><tr><th>${t(lang, 'corrections.col_date')}</th><th>${t(lang, 'corrections.col_missed')}</th><th>${t(lang, 'corrections.col_corrected_to')}</th><th>${t(lang, 'corrections.col_reason')}</th><th>${t(lang, 'corrections.col_status')}</th><th>${t(lang, 'notes.col_manager_note')}</th></tr>${rows}</table>
    </div>
    <script>
      (function () {
        var kind = document.getElementById('corrKind');
        function update() {
          document.getElementById('corrIn').style.display = kind.value === 'check_out' ? 'none' : '';
          document.getElementById('corrOut').style.display = kind.value === 'check_in' ? 'none' : '';
        }
        kind.addEventListener('change', update);
        update();
      })();
    </script>`;
  return pageShell(t(lang, 'corrections.title'), employee.id, 'corrections', body, user);
}

async function renderAdminCorrections(requests, user, error) {
  const employeesById = new Map((await allEmployees()).map(e => [e.id, e]));
  const nameCell = id => {
    const emp = employeesById.get(id);
    return `<strong>${escapeHtml(emp ? emp.name : id)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(id)})</span>`;
  };
  const pending = requests.filter(r => r.status === 'pending');
  const history = requests.filter(r => r.status !== 'pending');
  const byId = new Map(requests.map(r => [r.id, r]));
  const describe = r => `${r.date}, ${t('en', `corrections.kind.${r.kind}`)} (${correctionTimesText(r, 'en')})`;

  const pendingRows = (await Promise.all(pending.map(async r => {
    const before = await earlierAttempts(r, async id => byId.get(id) || await getRequestById('correction_requests', id));
    const dayPunches = await getPunchesForDay(r.employee_id, r.date);
    const recorded = dayPunches.map(p => `${p.timestamp.slice(11, 16)}${p.source === 'auto' ? ' (auto)' : ''}`).join(', ') || 'No punches';
    // What the day will look like once approved, so a mis-filed request (e.g. a
    // "missed check-in" before what was really a late check-in) is easy to spot.
    const simulated = [
      ...dayPunches,
      ...(r.check_in_time ? [{ timestamp: `${r.date} ${r.check_in_time}:00`, source: 'correction' }] : []),
      ...(r.check_out_time ? [{ timestamp: `${r.date} ${r.check_out_time}:00`, source: 'correction' }] : []),
    ].sort((a, b) => a.timestamp.localeCompare(b.timestamp));
    const after = effectivePunches(simulated);
    const afterText = after.length
      ? `In ${after[0].timestamp.slice(11, 16)} · Out ${after.length % 2 === 0 ? after[after.length - 1].timestamp.slice(11, 16) : '?'}`
      : '—';
    const monthCorrections = await getActiveCorrectionsForMonth(r.employee_id, r.date.slice(0, 7));
    const position = monthCorrections.filter(c => c.kind !== 'both').findIndex(c => c.id === r.id) + 1;
    const usageCell = r.kind === 'both'
      ? 'Full-day correction'
      : (correctionOverLimit(monthCorrections, r)
          ? statusBadge('Half Day', 'Over limit: stays Half Day')
          : `${position} of ${CORRECTION_MONTHLY_LIMIT}`);
    return `
    <tr id="request-${r.id}">
      <td>${nameCell(r.employee_id)}${attemptBadge(r, before.length)}</td>
      <td>${escapeHtml(r.date)}</td>
      <td>${t('en', `corrections.kind.${r.kind}`)}</td>
      <td>${escapeHtml(recorded)}</td>
      <td>${escapeHtml(afterText)}</td>
      <td>${escapeHtml(r.reason || '—')}${await earlierAttemptsHtml('correction_requests', r, byId, 'en', describe)}</td>
      <td>${usageCell}</td>
      <td>${decideFormHtml('/corrections/decide', { id: r.id, employee_id: r.employee_id })}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="8" style="color:#9AA5B1;">No pending requests</td></tr>`;

  const historyRows = history.map(r => `
    <tr id="request-${r.id}">
      <td>${nameCell(r.employee_id)}</td>
      <td>${escapeHtml(r.date)}</td>
      <td>${t('en', `corrections.kind.${r.kind}`)}</td>
      <td>${escapeHtml(correctionTimesText(r, 'en'))}</td>
      <td>${escapeHtml(r.reason || '—')}</td>
      <td>${statusBadge(r.status === 'approved' ? 'Present' : 'Absent', r.status)}</td>
      <td>${r.decision_note ? decisionNoteHtml(r) : escapeHtml(r.decided_by || '—')}</td>
    </tr>`).join('') || `<tr><td colspan="7" style="color:#9AA5B1;">No history yet</td></tr>`;

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card" style="color:#7C8896;font-size:0.9em;">
      Employees file these when they forget to check in or check out. Each employee gets ${CORRECTION_MONTHLY_LIMIT} a month
      (pending and approved both count); past that, an approved correction fixes the times but the day still counts as a Half Day.
      They also get ${FULL_DAY_CORRECTION_MONTHLY_LIMIT} full-day correction a month for a day they forgot both.
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Pending — All Employees</div>
      <table><tr><th>Employee</th><th>Date</th><th>Missed</th><th>Recorded by App</th><th>After Approval</th><th>Reason</th><th>Used This Month</th><th>Decision</th></tr>${pendingRows}</table>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">History — All Employees</div>
      <table><tr><th>Employee</th><th>Date</th><th>Missed</th><th>Corrected To</th><th>Reason</th><th>Status</th><th>Note</th></tr>${historyRows}</table>
    </div>`;
  return pageShell('Corrections', '', 'corrections', body, user);
}

async function renderAdminOvertime(requests, hoursReportRows, user, error) {
  const pending = requests.filter(r => r.status === 'pending');
  const history = requests.filter(r => r.status !== 'pending');
  const now = new Date();
  const employeeOptions = employedInMonth(await allEmployees(), now.getFullYear(), now.getMonth() + 1).map(e =>
    `<option value="${escapeHtml(e.id)}">${escapeHtml(e.name)} (${escapeHtml(e.id)})</option>`
  ).join('');

  const byId = new Map(requests.map(r => [r.id, r]));
  const describe = r => `${r.planned_hours}h on ${r.date}`;
  const pendingRows = (await Promise.all(pending.map(async r => {
    const emp = await getEmployee(r.employee_id);
    const before = await earlierAttempts(r, async id => byId.get(id) || await getRequestById('overtime_requests', id));
    return `
    <tr id="request-${r.id}">
      <td><strong>${escapeHtml(emp ? emp.name : r.employee_id)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.employee_id)})</span>${attemptBadge(r, before.length)}</td>
      <td>${escapeHtml(r.date)}</td>
      <td>${r.planned_hours != null ? escapeHtml(String(r.planned_hours)) + 'h' : '—'}</td>
      <td>${escapeHtml(r.reason || '—')}${await earlierAttemptsHtml('overtime_requests', r, byId, 'en', describe)}</td>
      <td>${decideFormHtml('/overtime/decide', { id: r.id, employee_id: r.employee_id })}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="5" style="color:#9AA5B1;">No pending requests</td></tr>`;

  const historyRows = (await Promise.all(history.map(async r => {
    const emp = await getEmployee(r.employee_id);
    return `
    <tr id="request-${r.id}">
      <td>${escapeHtml(emp ? emp.name : r.employee_id)} <span style="color:#9AA5B1;">(${escapeHtml(r.employee_id)})</span></td>
      <td>${escapeHtml(r.date)}</td>
      <td>${r.planned_hours != null ? escapeHtml(String(r.planned_hours)) + 'h' : '—'}</td>
      <td>${escapeHtml(r.reason || '—')}</td>
      <td>${statusBadge(r.status === 'approved' ? 'Present' : 'Absent', r.status)}</td>
      <td>${decisionNoteHtml(r)}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="6" style="color:#9AA5B1;">No history yet</td></tr>`;

  const reportRows = hoursReportRows.map(r => `
    <tr>
      <td><strong>${escapeHtml(r.employee.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.employee.id)})</span></td>
      <td>${formatMinutesAsHM(r.authorizedMinutes)}</td>
      <td>${r.unauthorizedMinutes > 0
        ? `<span style="color:#C62828;font-weight:600;">${formatMinutesAsHM(r.unauthorizedMinutes)}</span>`
        : formatMinutesAsHM(r.unauthorizedMinutes)}</td>
    </tr>`).join('');

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card">
      <div style="font-weight:700;margin-bottom:6px;">Apply for Employee</div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">For staff who can't file their own request (no phone, etc). This is recorded as already authorized — no separate approval step.</p>
      <form method="POST" action="/overtime/apply" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Employee</label>
          <select name="employee_id" required style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">${employeeOptions}</select>
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Date</label>
          <input type="date" name="date" required style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Planned hours</label>
          <input type="number" name="planned_hours" step="0.5" min="0.5" required style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:90px;">
        </div>
        <div style="flex:1;min-width:140px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Reason *</label>
          <input type="text" name="reason" required minlength="3" maxlength="${NOTE_MAX_LENGTH}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">Record</button>
      </form>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Pending — All Employees</div>
      <table><tr><th>Employee</th><th>Date</th><th>Planned Hours</th><th>Reason</th><th>Decision</th></tr>${pendingRows}</table>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">History — All Employees</div>
      <table><tr><th>Employee</th><th>Date</th><th>Planned Hours</th><th>Reason</th><th>Status</th><th>Note</th></tr>${historyRows}</table>
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:4px;">Overtime Hours Worked — This Month</div>
      <p style="color:#7C8896;font-size:0.85em;margin-top:0;">Actual hours worked beyond shift end, from real punches only (auto-checkouts excluded). Unauthorized means hours were worked without an approved request covering that date.</p>
      <table><tr><th>Employee</th><th>Authorized</th><th>Unauthorized</th></tr>${reportRows}</table>
    </div>`;
  return pageShell('Overtime', '', 'overtime', body, user);
}

// --- Deviations: days an employee punched at a branch that isn't their own ---
// Days with at least one deviation punch, newest first, with any manager decision.
// pending: only undecided days (any date); otherwise only decided days in [from, to].
async function getDeviationDays({ pending, from = null, to = null }) {
  const rows = await db.prepare(
    `SELECT DISTINCT p.employee_id, substr(p.timestamp, 1, 10) AS date, r.decision, r.reviewed_by, r.reviewed_at
     FROM punches p LEFT JOIN deviation_reviews r ON r.employee_id = p.employee_id AND r.date = substr(p.timestamp, 1, 10)
     WHERE p.deviation = 1 AND ${pending ? 'r.decision IS NULL' : 'r.decision IS NOT NULL AND substr(p.timestamp, 1, 10) BETWEEN ? AND ?'}
     ORDER BY date DESC, p.employee_id`
  ).all(...(pending ? [] : [from, to]));
  // A punch after someone's last day doesn't count, so there is nothing to decide about it.
  const employees = new Map((await allEmployees()).map(e => [e.id, e]));
  return rows.filter(r => employedOn(employees.get(r.employee_id), r.date));
}

async function renderAdminDeviations(user, { from, to }) {
  const day = async (d) => {
    const employee = await getEmployee(d.employee_id);
    const punches = (await getPunchesForDay(d.employee_id, d.date)).filter(p => p.source !== 'auto');
    const status = await computeDayStatus(d.employee_id, d.date);
    const punchLines = punches.map(p => {
      const where = p.branch || (isRemotePunch(p) ? 'Remote' : punchSourceName(p.source, 'en'));
      return `<span style="${p.deviation ? 'color:#C62828;font-weight:600;' : 'color:#7C8896;'}">${p.direction === 'in' ? 'In' : 'Out'} ${escapeHtml(p.timestamp.slice(11, 16))} ${escapeHtml(where)}</span>`;
    }).join('<br>');
    const decide = (decision, label, danger) => `
      <form method="POST" action="/admin/deviations/decide" style="display:inline;margin:0;">
        <input type="hidden" name="employee_id" value="${escapeHtml(d.employee_id)}"><input type="hidden" name="date" value="${escapeHtml(d.date)}">
        <input type="hidden" name="decision" value="${decision}"><input type="hidden" name="from" value="${escapeHtml(from)}"><input type="hidden" name="to" value="${escapeHtml(to)}">
        <button type="submit" style="padding:5px 10px;border-radius:6px;border:1px solid ${danger ? '#F5C2C0' : '#D0D5DA'};background:#fff;color:${danger ? '#C62828' : '#1B2430'};font-weight:600;cursor:pointer;font-size:0.85em;white-space:nowrap;"${decision === 'absent' ? ` onclick="return confirm('Mark ${escapeHtml(employee ? employee.name : d.employee_id)} absent on ${escapeHtml(d.date)}?')"` : ''}>${label}</button>
      </form>`;
    const action = isOwnRequest(user, d.employee_id)
      ? '<span style="color:#7C8896;font-size:0.85em;">Another manager or the admin decides this one</span>'
      : d.decision
      ? `<span style="color:#7C8896;font-size:0.85em;">${escapeHtml(DEVIATION_DECISION_LABELS[d.decision])} by ${escapeHtml(d.reviewed_by)}, ${escapeHtml(d.reviewed_at.slice(0, 16))}</span> ${decide('undo', 'Undo', false)}`
      : `<div style="display:flex;gap:6px;flex-wrap:wrap;">${decide('accepted', 'Accept', false)}${decide('half_day', 'Reject: Half Day', true)}${decide('absent', 'Reject: Absent', true)}</div>`;
    return `
    <tr>
      <td style="white-space:nowrap;">${escapeHtml(new Date(`${d.date}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }))}</td>
      <td><a href="/calendar?employee_id=${escapeHtml(d.employee_id)}" style="color:#1B2430;text-decoration:none;font-weight:600;">${escapeHtml(employee ? employee.name : d.employee_id)}</a></td>
      <td>${escapeHtml(employee ? employeeBranchLabel(employee.branch) || '—' : '—')}</td>
      <td style="font-size:0.88em;">${punchLines}</td>
      <td>${status ? statusBadge(status.status, status.label) : '—'}</td>
      <td>${action}</td>
    </tr>`;
  };
  const header = '<tr><th>Date</th><th>Employee</th><th>Their branch</th><th>Punches</th><th>Status</th><th>Decision</th></tr>';
  const pending = await Promise.all((await getDeviationDays({ pending: true })).map(day));
  const reviewed = await Promise.all((await getDeviationDays({ pending: false, from, to })).map(day));
  const body = `
    <div class="card">
      <div style="font-weight:700;margin-bottom:4px;">Deviations — pending (${pending.length})</div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">Days an employee punched at a branch that isn't their own, even if they were on time. Until you decide, the day keeps its normal status. Accept leaves it as it is; rejecting marks the day Half Day or Absent everywhere (calendar, reports, muster) and notifies the employee. Every decision can be undone.</p>
      <div style="overflow-x:auto;"><table>${header}${pending.join('') || '<tr><td colspan="6" style="color:#9AA5B1;">Nothing waiting for review</td></tr>'}</table></div>
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:flex-end;gap:12px;flex-wrap:wrap;margin-bottom:10px;">
        <div style="font-weight:700;">Reviewed</div>
        <form method="GET" action="/admin/deviations" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin:0;">
          <div><label style="display:block;font-size:0.8em;color:#7C8896;">From</label><input type="date" name="from" value="${escapeHtml(from)}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;"></div>
          <div><label style="display:block;font-size:0.8em;color:#7C8896;">To</label><input type="date" name="to" value="${escapeHtml(to)}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;"></div>
          <button type="submit" style="padding:7px 14px;border-radius:6px;border:1px solid #D0D5DA;background:#fff;color:#1565C0;font-weight:600;cursor:pointer;">Show</button>
        </form>
      </div>
      <div style="overflow-x:auto;"><table>${header}${reviewed.join('') || '<tr><td colspan="6" style="color:#9AA5B1;">No reviewed deviations in these dates</td></tr>'}</table></div>
    </div>`;
  return pageShell('Deviations', '', 'deviations', body, user);
}

const ACTIVITY_PAGE_LIMIT = 500;
const ACTIVITY_PILL_STYLE = {
  sign_in: 'background:#EDE7F6;color:#4527A0;',
  attendance: 'background:#E0F2F1;color:#00695C;',
  request: 'background:#E3F2FD;color:#1565C0;',
  admin: 'background:#FFF3E0;color:#B26A00;',
  other: 'background:#F0F2F4;color:#4C5A68;',
  failed: 'background:#FFEBEE;color:#C62828;',
};
// The page's filters as given, with today as the default range — the log only grows,
// so opening it on "everything" would get slower every month.
function activityFiltersFrom(searchParams) {
  const today = todayStr();
  return {
    employeeId: searchParams.get('employee_id') || '',
    category: searchParams.get('category') || '',
    from: searchParams.get('from') || today,
    to: searchParams.get('to') || today,
  };
}
async function queryActivity(filters, limit) {
  const { where, args } = activityFilterSql(filters);
  return await db.prepare(`SELECT * FROM activity_log ${where} ORDER BY created_at DESC, id DESC${limit ? ' LIMIT ?' : ''}`)
    .all(...args, ...(limit ? [limit] : []));
}
// Names for the sentences: employees by id, and which employee each login belongs to
// (an admin's username isn't their employee id).
async function activityLookups(employees) {
  const names = Object.fromEntries(employees.map(e => [e.id, e.name]));
  const accounts = Object.fromEntries((await db.prepare('SELECT username, employee_id FROM users').all())
    .map(u => [u.username, u.employee_id || '']));
  return { employeeName: (id) => names[id] || '', accountEmployee: (username) => accounts[username] || '' };
}
function renderActivityChanges(list) {
  if (!list || !list.length) return '';
  const cell = (c) => {
    if (c.hidden) return '<span style="color:#7C8896;font-style:italic;">changed (value hidden)</span>';
    if (c.note) return `<span style="color:#4C5A68;">${escapeHtml(c.note)}</span>`;
    return `<span style="color:#9AA5B1;text-decoration:line-through;">${escapeHtml(c.from || '(none)')}</span><span style="color:#B0B8C1;margin:0 6px;">→</span><span style="font-weight:600;">${escapeHtml(c.to || '(none)')}</span>`;
  };
  return `<div class="activity-changes" style="margin-top:6px;border-left:3px solid #FFE0B2;padding:2px 0 2px 10px;display:grid;grid-template-columns:max-content 1fr;gap:3px 14px;font-size:0.9em;">
    ${list.map(c => `<span style="color:#7C8896;">${escapeHtml(c.field)}</span><span>${cell(c)}</span>`).join('')}
  </div>`;
}
async function renderActivityLog(user, filters) {
  const employees = await allEmployees();
  const lookups = await activityLookups(employees);
  const rows = await queryActivity(filters, ACTIVITY_PAGE_LIMIT + 1);
  const truncated = rows.length > ACTIVITY_PAGE_LIMIT;
  const select = 'padding:6px;border-radius:6px;border:1px solid #D0D5DA;';
  const tableRows = rows.slice(0, ACTIVITY_PAGE_LIMIT).map(r => {
    const failed = r.action === 'login_failed' || r.action === 'login_blocked';
    const meta = [describeDevice(r.user_agent), r.ip].filter(Boolean).join(' · ');
    const category = ACTIVITY_CATEGORIES.find(c => c.key === r.category);
    const tag = failed ? 'Failed' : (category ? category.short : 'Other');
    const sentence = activitySentence(r, lookups).map(p => (
      p.kind === 'name' ? `<strong>${escapeHtml(p.text)}</strong>`
        : p.kind === 'role' ? `<span style="color:#7C8896;">${escapeHtml(p.text)}</span>`
          : escapeHtml(p.text)
    )).join('');
    const { changes, details } = changesAndDetails(r);
    return `
    <tr>
      <td style="white-space:nowrap;color:#4C5A68;vertical-align:top;">${escapeHtml(String(r.created_at).slice(0, 10))}<br><span style="color:#7C8896;">${escapeHtml(String(r.created_at).slice(11, 16))}</span></td>
      <td style="vertical-align:top;">
        <div style="line-height:1.5;">${sentence} <span style="display:inline-block;margin-left:4px;padding:1px 8px;border-radius:999px;font-size:0.75em;font-weight:600;vertical-align:1px;${ACTIVITY_PILL_STYLE[failed ? 'failed' : r.category] || ACTIVITY_PILL_STYLE.other}">${escapeHtml(tag)}</span></div>
        ${renderActivityChanges(changes)}
        ${details ? `<div style="margin-top:3px;color:#4C5A68;font-size:0.92em;">${escapeHtml(details)}</div>` : ''}
        ${meta ? `<div style="color:#9AA5B1;font-size:0.82em;margin-top:2px;">${escapeHtml(meta)}</div>` : ''}
      </td>
    </tr>`;
  }).join('') || '<tr><td colspan="2" style="color:#9AA5B1;">No activity for these filters</td></tr>';
  const query = new URLSearchParams(Object.entries({ employee_id: filters.employeeId, category: filters.category, from: filters.from, to: filters.to }).filter(([, v]) => v)).toString();

  const body = `
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px;">
        <div style="font-weight:700;">Activity Log</div>
        <a href="/admin/activity-log.csv?${escapeHtml(query)}" style="padding:7px 14px;border-radius:6px;border:1px solid #D0D5DA;background:#fff;color:#1565C0;font-weight:600;text-decoration:none;font-size:0.9em;">⬇ Download CSV</a>
      </div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">Everything people do in the app: logins and logouts, punches and breaks, requests, and every admin and manager action. Newest first. Nothing is ever deleted.</p>
      <form method="GET" action="/admin/activity-log" style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:14px;">
        <div><label style="display:block;font-size:0.8em;color:#7C8896;">Employee</label>
          <select name="employee_id" style="${select}"><option value="">All employees</option>
            ${employees.map(e => `<option value="${escapeHtml(e.id)}" ${e.id === filters.employeeId ? 'selected' : ''}>${escapeHtml(e.name)} (${escapeHtml(e.id)})</option>`).join('')}
          </select></div>
        <div><label style="display:block;font-size:0.8em;color:#7C8896;">Activity</label>
          <select name="category" style="${select}"><option value="">All activity</option>
            ${ACTIVITY_CATEGORIES.map(c => `<option value="${c.key}" ${c.key === filters.category ? 'selected' : ''}>${escapeHtml(c.label)}</option>`).join('')}
          </select></div>
        <div><label style="display:block;font-size:0.8em;color:#7C8896;">From</label><input type="date" name="from" value="${escapeHtml(filters.from)}" style="${select}"></div>
        <div><label style="display:block;font-size:0.8em;color:#7C8896;">To</label><input type="date" name="to" value="${escapeHtml(filters.to)}" style="${select}"></div>
        <button type="submit" style="padding:7px 14px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;cursor:pointer;">Show</button>
      </form>
      ${truncated ? `<p style="color:#B26A00;font-size:0.88em;">Showing the latest ${ACTIVITY_PAGE_LIMIT}. Narrow the dates or pick an employee to see the rest, or download the CSV, which has everything.</p>` : ''}
      <div style="overflow-x:auto;"><table><tr><th>Time</th><th>What happened</th></tr>${tableRows}</table></div>
    </div>`;
  return pageShell('Activity Log', '', 'activity-log', body, user);
}

const REMOTE_PUNCH_LOG_LIMIT = 100;
// Every remote punch made away from every branch, newest first, with where it was.
async function renderAdminRemotePunches(punches, user) {
  const rows = (await Promise.all(punches.map(async p => {
    const emp = await getEmployee(p.employee_id);
    return `
    <tr>
      <td><a href="/calendar?employee_id=${escapeHtml(p.employee_id)}" style="color:#1B2430;text-decoration:none;font-weight:600;">${escapeHtml(emp ? emp.name : p.employee_id)}</a> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(p.employee_id)})</span></td>
      <td>${p.direction === 'in' ? 'Punch In' : 'Punch Out'}</td>
      <td>${escapeHtml(p.timestamp)}</td>
      <td>${locationCell(p)}</td>
    </tr>`;
  }))).join('') || `<tr><td colspan="4" style="color:#9AA5B1;">No remote punches yet</td></tr>`;

  const body = `
    <div class="card">
      <div style="font-weight:700;margin-bottom:4px;">Remote Punches — All Employees</div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">Punches made away from every branch, with the location captured from the phone. Punches at a branch that isn't the employee's own are on Deviations. The latest ${REMOTE_PUNCH_LOG_LIMIT} are shown.</p>
      <table><tr><th>Employee</th><th>Event</th><th>Time</th><th>Location</th></tr>${rows}</table>
    </div>`;
  return pageShell('Remote Punches', '', 'remote-punches', body, user);
}

// Who already holds this id, as an employee or as a login username — either would
// collide. Returns a human description for the error message, or null if it's free.
async function employeeIdHolder(id) {
  const employee = await getEmployee(id);
  if (employee) return `${employee.name} (${employee.id})`;
  const account = await db.prepare('SELECT username FROM users WHERE username = ?').get(id);
  return account ? `the login "${account.username}"` : null;
}

// The "EMP-[ 15 ]" input shared by the registration and edit forms.
function employeeIdField(number) {
  return `
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Emp ID # <span style="color:#9AA5B1;">(from HR records)</span></label>
          <div style="display:flex;align-items:center;border:1px solid #D0D5DA;border-radius:6px;overflow:hidden;background:#fff;">
            <span style="padding:6px 4px 6px 8px;color:#7C8896;background:#F5F6F8;">EMP-</span>
            <input type="number" name="employee_number" required min="1" max="99999" step="1" value="${escapeHtml(String(number))}" style="padding:6px;border:none;width:80px;">
          </div>
        </div>`;
}

// --- Removing an employee: marking them as left, bringing them back, or deleting one
// added by mistake. The rules are in employment.js. ---
const removeUrl = (e) => `/admin/employee/remove?employee_id=${encodeURIComponent(e.id)}`;
const nameAndId = (e) => `${escapeHtml(e.name)} (${escapeHtml(e.id)})`;
const EMPLOYEE_FORM_CSS = `
    <style>
      .emp-form p { line-height: 1.5; }
      .emp-form .choice { display: flex; gap: 12px; border: 1px solid #D0D5DA; border-radius: 10px; padding: 14px; margin-bottom: 10px; cursor: pointer; }
      .emp-form .choice:has(input:checked) { border-color: #1565C0; background: #F3F9FE; }
      .emp-form .choice.off { background: #F5F6F8; cursor: not-allowed; }
      .emp-form .choice strong { display: block; margin-bottom: 3px; }
      .emp-form .choice span span, .emp-form .muted { color: #5F6B78; font-size: 0.9em; line-height: 1.5; }
      .emp-form input[type=radio], .emp-form input[type=checkbox] { flex: none; width: 18px; height: 18px; margin: 2px 0 0; }
      .emp-form .field { margin: 16px 0; border: 0; padding: 0; }
      .emp-form .field > label, .emp-form .field > legend { display: block; padding: 0; margin-bottom: 5px; font-size: 0.9em; font-weight: 600; }
      .emp-form .field > input, .emp-form .field > select { width: 100%; max-width: 320px; padding: 9px; border: 1px solid #AEB7C1; border-radius: 6px; background: #fff; color: #1B2430; }
      .emp-form .field > label.option { display: flex; gap: 8px; margin: 0; padding: 6px 0; font-weight: 400; }
      .emp-form .note { background: #FFF8E1; border-radius: 8px; padding: 11px 13px; margin: 14px 0; font-size: 0.92em; line-height: 1.6; }
      .emp-form .note a, .emp-form .what a { color: #1565C0; font-weight: 600; }
      .emp-form .what { background: #F5F6F8; border-radius: 8px; padding: 12px 14px 12px 32px; margin: 14px 0; font-size: 0.92em; line-height: 1.65; }
      .emp-form .buttons { display: flex; gap: 10px 18px; flex-wrap: wrap; align-items: center; margin-top: 18px; }
      .emp-form .buttons button { padding: 11px 18px; border: 0; border-radius: 8px; background: #1565C0; color: #fff; font-weight: 600; cursor: pointer; }
      .emp-form .buttons button.red { background: #C62828; }
      .emp-form .buttons button:disabled { background: #D5DAE0; color: #5F6B78; cursor: not-allowed; }
      .emp-form .buttons a { padding: 11px 0; color: #4C5A68; font-weight: 600; text-decoration: none; }
      .emp-form [hidden] { display: none !important; }
      @media (max-width: 640px) { .emp-form .buttons button { width: 100%; } }
    </style>`;

// `form` is what was posted, when the page comes back with an error.
async function renderRemoveEmployee(employee, user, { error = '', form = {}, laterDays = 0 } = {}) {
  const today = todayStr();
  const counts = await recordCounts(db, employee.id);
  const blocker = deleteBlocker(counts);
  const canDelete = !blocker && isAdminRole(user);
  const deleting = canDelete && form.mode === 'delete';
  const lastDay = isDate(form.last_day) ? form.last_day : today;
  const others = (await currentEmployees()).filter(e => e.id !== employee.id && !e.last_day);
  const team = (await currentEmployees()).filter(e => e.reports_to === employee.id);
  const teamNames = team.map(e => escapeHtml(e.name));
  const teamText = teamNames.length > 1 ? `${teamNames.slice(0, -1).join(', ')} and ${teamNames[teamNames.length - 1]}` : teamNames[0];
  const pending = (await pendingRequestsOf(db, employee.id)).map(r => {
    const type = REQUEST_ALERTS.TYPES[r.kind];
    // Corrections and field trips are for days already worked, so they are never cancelled.
    const cancellable = ['leave_requests', 'permission_requests', 'overtime_requests'].includes(r.kind);
    const kind = { leave_requests: 'Leave', permission_requests: 'Permission', overtime_requests: 'Overtime', correction_requests: 'Punch correction', field_trips: 'Field trip' }[r.kind];
    return `<div data-date="${escapeHtml(r.date)}"${cancellable ? ' data-cancellable' : ''}>${kind}, ${dayText(r.date)}: <span class="decide">please still decide it. <a href="${escapeHtml(`${type.page}?request=${r.id}#request-${r.id}`)}">Review</a></span><span class="cancelled" hidden>cancelled automatically, as it is after their last day.</span></div>`;
  });
  const option = (value, label, selected) => `<option value="${escapeHtml(value)}" ${selected ? 'selected' : ''}>${label}</option>`;

  const body = `${EMPLOYEE_FORM_CSS}
    ${error ? `<div class="card" role="alert" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card emp-form">
      <div style="font-weight:700;margin-bottom:12px;">Remove ${nameAndId(employee)}</div>
      <form method="POST" action="/admin/employee/remove" id="removeForm">
        <input type="hidden" name="employee_id" value="${escapeHtml(employee.id)}">
        <label class="choice"><input type="radio" name="mode" value="leave" ${deleting ? '' : 'checked'}><span><strong>They left the company</strong><span>Deactivates them. Their login stops and their past records are kept. You can undo this.</span></span></label>
        <label class="choice${canDelete ? '' : ' off'}"><input type="radio" name="mode" value="delete" ${deleting ? 'checked' : ''} ${canDelete ? '' : 'disabled'}><span><strong>They were added by mistake</strong><span>${canDelete ? "Deletes them permanently. They have no punches, requests or documents. This can't be undone." : blocker ? `Not possible: ${escapeHtml(blocker)}.` : 'Only the main admin can delete. Ask them to do it.'}</span></span></label>

        <div id="leavePart" ${deleting ? 'hidden' : ''}>
          <div class="field"><label for="lastDay">Last working day</label><input type="date" id="lastDay" name="last_day" required value="${escapeHtml(lastDay)}" ${employee.date_joined ? `min="${escapeHtml(employee.date_joined)}"` : ''}></div>
          <fieldset class="field" id="stopPart"><legend>When should their login stop?</legend>
            <label class="option"><input type="radio" name="stop_now" value="" ${form.stop_now ? '' : 'checked'}> End of today, so they can still punch out</label>
            <label class="option"><input type="radio" name="stop_now" value="1" ${form.stop_now ? 'checked' : ''}> Right now</label>
          </fieldset>
          <div class="field"><label for="reason">Reason (optional)</label><select id="reason" name="reason">${option('', 'Not given', !form.reason)}${LEAVING_REASONS.map(r => option(r, r, r === form.reason)).join('')}</select></div>
          ${team.length ? `<div class="field"><label for="handover">${teamText} report${team.length === 1 ? 's' : ''} to them. Who takes over?</label><select id="handover" name="handover_to" required>${option('', 'Choose someone', !form.handover_to)}${others.map(e => option(e.id, nameAndId(e), e.id === form.handover_to)).join('')}${option('none', 'Nobody for now', form.handover_to === 'none')}</select></div>` : ''}
          ${pending.length ? `<div class="note"><strong>Requests are still waiting</strong>${pending.join('')}</div>` : ''}
          ${laterDays ? `<div class="note"><strong>They punched on ${laterDays} day${laterDays === 1 ? '' : 's'} after ${dayText(lastDay)}.</strong> ${laterDays === 1 ? 'That day' : 'Those days'} won't count if this is their last day. Change the date above, or tick this to go ahead.
            <label class="option" style="display:flex;gap:8px;padding-top:6px;"><input type="checkbox" name="confirm_later" value="${escapeHtml(lastDay)}"> Yes, ${dayText(lastDay)} was their last day</label></div>` : ''}
          <ul class="what">
            <li>Their login stops <span id="stopsWhen">after their last working day</span>, on every phone.</li>
            <li>From the next day they're off the dashboard, daily reports and absence counts.</li>
            <li>Their past punches, leave, salary records and documents are kept.</li>
            <li>Office device punches after the last day won't count. Delete their fingerprint from the device too.</li>
          </ul>
          <div class="buttons"><button type="submit">Mark as left</button><a href="/admin/employee-registration">Cancel</a></div>
        </div>
      </form>
      ${canDelete ? `
      <form method="POST" action="/admin/employee/delete" id="deletePart" ${deleting ? '' : 'hidden'}>
        <input type="hidden" name="employee_id" value="${escapeHtml(employee.id)}">
        <ul class="what">
          <li>Their profile and login are deleted for good.</li>
          <li>${escapeHtml(employee.id)} can be given to someone else.</li>
          <li>The Activity Log keeps a line saying who deleted them.</li>
        </ul>
        <div class="field"><label for="typedId">Type ${escapeHtml(employee.id)} to confirm</label><input type="text" id="typedId" name="typed_id" required autocomplete="off" autocapitalize="characters"></div>
        <div class="buttons"><button type="submit" class="red" id="deleteButton">Delete permanently</button><a href="/admin/employee-registration">Cancel</a></div>
      </form>` : ''}
    </div>
    <script>
      (function () {
        const TODAY = ${JSON.stringify(today)}, ID = ${JSON.stringify(employee.id).replace(/</g, '\\u003c')};
        const byId = id => document.getElementById(id), form = byId('removeForm'), del = byId('deletePart');
        function update() {
          const deleting = form.elements.mode.value === 'delete', last = byId('lastDay').value;
          byId('leavePart').hidden = deleting;
          if (del) del.hidden = !deleting;
          byId('stopPart').hidden = last !== TODAY;
          const now = last && (last < TODAY || (last === TODAY && form.elements.stop_now.value));
          const shown = last && new Date(last + 'T00:00:00').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
          byId('stopsWhen').textContent = !last ? 'after their last working day' : now ? 'right away' : last === TODAY ? 'at the end of today' : 'at the end of ' + shown;
          document.querySelectorAll('[data-cancellable]').forEach(el => {
            const cancelled = !!last && el.dataset.date > last;
            el.querySelector('.decide').hidden = cancelled;
            el.querySelector('.cancelled').hidden = !cancelled;
          });
        }
        form.addEventListener('change', update);
        update();
        if (del) {
          const check = () => { byId('deleteButton').disabled = byId('typedId').value.trim().toUpperCase() !== ID.toUpperCase(); };
          byId('typedId').addEventListener('input', check);
          check();
        }
      })();
    </script>`;
  return pageShell('Remove Employee', '', 'employee-registration', body, user);
}

// `from` is the first day back; `workedDays` is how many days before it they punched on,
// which stop counting unless an earlier day is chosen. No page can undo that later.
async function renderBringBack(employee, user, { error = '', from = '', workedDays = 0 } = {}) {
  const earliest = addDays(employee.last_day, 1);
  const today = todayStr();
  const firstDay = isDate(from) ? from : today > earliest ? today : earliest;
  const body = `${EMPLOYEE_FORM_CSS}
    ${error ? `<div class="card" role="alert" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card emp-form">
      <div style="font-weight:700;margin-bottom:12px;">Bring back ${nameAndId(employee)}</div>
      <p style="margin:0;">Their last working day was ${dayText(employee.last_day)}. They keep the same employee ID and all their past records.</p>
      <form method="POST" action="/admin/employee/bring-back">
        <input type="hidden" name="employee_id" value="${escapeHtml(employee.id)}">
        <div class="field"><label for="from">First day back</label><input type="date" id="from" name="from" required min="${earliest}" value="${firstDay}"></div>
        ${workedDays ? `<div class="note"><strong>They punched on ${workedDays} day${workedDays === 1 ? '' : 's'} between ${dayText(employee.last_day)} and ${dayText(firstDay)}.</strong> ${workedDays === 1 ? "That day won't" : "Those days won't"} count in attendance or salary reports, and this can't be changed later. If they never really left, choose ${dayText(earliest)} above. Otherwise tick this to go ahead.
          <label class="option" style="display:flex;gap:8px;padding-top:6px;"><input type="checkbox" name="confirm_away" value="${escapeHtml(firstDay)}"> Yes, they were away until ${dayText(firstDay)}</label></div>` : ''}
        <ul class="what">
          <li>They can log in again with their ID and an emailed code.</li>
          <li>The days they were away are not counted as absent.</li>
          <li>Check their branch, shift and who they report to afterwards.</li>
        </ul>
        <div class="buttons"><button type="submit">Bring back</button><a href="/admin/employee-registration?show=left">Cancel</a></div>
      </form>
    </div>`;
  return pageShell('Bring Back Employee', '', 'employee-registration', body, user);
}

// What just happened, read back from the employee's row rather than trusted from the URL.
async function removalNotice(params) {
  const card = (title, text) => `
    <div class="card" role="status" style="border-color:#2E7D32;">
      <div style="font-weight:700;margin-bottom:6px;">${title}</div>
      <div style="color:#4C5A68;font-size:0.92em;line-height:1.5;">${text}</div>
    </div>`;
  const deletedId = params.get('deleted');
  if (deletedId && parseEmployeeNumber(deletedId) && !(await getEmployee(deletedId))) {
    return card(`${escapeHtml(deletedId)} was deleted`, `${escapeHtml(deletedId)} is free to use again.`);
  }
  const employee = await getEmployee(params.get('left') || params.get('back') || params.get('staying'));
  if (!employee) return '';
  if (params.get('left') && employee.last_day) {
    if (!hasLeft(employee, todayStr())) return card(`${nameAndId(employee)} is leaving on ${dayText(employee.last_day)}`, 'They can use the app until the end of that day, then move to the Left list on their own.');
    return card(`${nameAndId(employee)} is marked as left`, `They have been logged out and can't log in again. You can bring them back from the Left list.${employee.device_pin ? ' Next, delete their fingerprint on the office device, then clear their PIN on <a href="/admin/device-pins" style="color:#1565C0;font-weight:600;">Device PINs</a>.' : ''}`);
  }
  if (params.get('back') && !employee.last_day) return card(`${nameAndId(employee)} is back`, `They can log in now. <a href="/admin/employee/edit?employee_id=${encodeURIComponent(employee.id)}" style="color:#1565C0;font-weight:600;">Check their branch, shift and who they report to</a>.`);
  if (params.get('staying') && !employee.last_day) return card(`${nameAndId(employee)} is staying`, 'Their last working day was removed. Nothing else changed.');
  return '';
}

// opts.show 'left' lists the people who have left; opts.notice is removalNotice()'s card.
async function renderEmployeeRegistration(user, error, justCreated, renamed, opts = {}) {
  const today = todayStr();
  const everyone = await allEmployees();
  const leavers = everyone.filter(e => hasLeft(e, today));
  const existingEmployees = everyone.filter(e => !hasLeft(e, today));
  const showLeft = opts.show === 'left';
  const accountRoles = await accountRolesByEmployeeId();
  const signInTags = (e) => {
    const tag = (text, bg, color) => `<span style="display:inline-block;background:${bg};color:${color};border-radius:6px;padding:1px 7px;font-size:0.76em;font-weight:600;margin:3px 4px 0 0;">${text}</span>`;
    const state = LOGIN_CODES.emailState(e);
    if (state === 'confirmed') return tag('Email verified', '#E8F5E9', '#1B5E20');
    if (state === 'none') return tag('No email', '#FFF3E0', '#8A4B00');
    // The address is shown so that a typo can be spotted before a link is sent to it.
    return `${tag(state === 'changing' ? 'New email not verified' : 'Email not verified', '#FFF3E0', '#8A4B00')}
      <div style="font-size:0.82em;color:#5F6B78;overflow-wrap:anywhere;margin-top:3px;">${escapeHtml(e.email)}</div>`;
  };
  const reportsToOptions = existingEmployees
    .map(e => `<option value="${escapeHtml(e.id)}">${escapeHtml(e.name)} (${escapeHtml(e.id)})</option>`)
    .join('');
  const nextId = formatEmployeeId(nextEmployeeNumber(everyone));
  const leavingTag = e => e.last_day ? `<span style="display:inline-block;background:#FFF3E0;color:#8A4B00;border-radius:6px;padding:1px 7px;font-size:0.76em;font-weight:600;margin:3px 4px 0 0;">${e.last_day === today ? 'Last day today' : `Leaving ${dayText(e.last_day)}`}</span>` : '';
  const rowLink = (href, label, color) => `<a href="${href}" style="color:${color};text-decoration:none;font-weight:600;">${label}</a>`;
  const employeeRows = existingEmployees.map(e => `
    <tr>
      <td><strong>${escapeHtml(e.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(e.id)})</span><div>${leavingTag(e)}${signInTags(e)}</div></td>
      <td data-label="Designation">${escapeHtml(e.designation || '—')}</td>
      <td data-label="Branch">${escapeHtml(employeeBranchLabel(e.branch) || '—')}</td>
      <td data-label="Account">${accountRoles[e.id] === 'manager' ? '<strong style="color:#1565C0;">Manager</strong>' : 'Employee'}</td>
      <td data-label="Shift">${escapeHtml(e.shift_start)}&ndash;${escapeHtml(e.shift_end)}<div style="font-size:0.78em;color:#7C8896;">${Number(e.shift_custom) ? 'custom' : employeeBranches(e.branch).all || employeeBranches(e.branch).names.length > 1 ? 'follows branch punched in at' : 'from branch'}</div></td>
      <td class="actions">
        ${rowLink(`/admin/employee/edit?employee_id=${encodeURIComponent(e.id)}`, 'Edit', '#1565C0')}
        ${actionButton('/admin/employee/login-code', { employee_id: e.id }, 'Give login code', '#B26A00')}
        ${accountEmailOn() && ['unconfirmed', 'changing'].includes(LOGIN_CODES.emailState(e)) ? actionButton('/admin/employee/send-verification', { employee_id: e.id, email: e.email }, 'Send verification email', '#1565C0') : ''}
        ${e.last_day ? actionButton('/admin/employee/cancel-leaving', { employee_id: e.id }, 'Cancel leaving', '#1565C0')
          : e.id === user.employeeId ? '' : rowLink(removeUrl(e), 'Remove', '#C62828')}
      </td>
    </tr>`).join('') || `<tr><td colspan="6" style="color:#9AA5B1;">No employees yet</td></tr>`;
  const leaverRows = leavers.slice().sort((a, b) => b.last_day.localeCompare(a.last_day)).map(e => `
    <tr>
      <td><strong>${escapeHtml(e.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(e.id)})</span></td>
      <td data-label="Designation">${escapeHtml(e.designation || '—')}</td>
      <td data-label="Branch">${escapeHtml(employeeBranchLabel(e.branch) || '—')}</td>
      <td data-label="Last day">${dayText(e.last_day)}</td>
      <td data-label="Reason">${escapeHtml(e.left_reason || '—')}</td>
      <td class="actions">
        ${rowLink(`/admin/employee/bring-back?employee_id=${encodeURIComponent(e.id)}`, 'Bring back', '#1565C0')}
        ${rowLink(`/calendar?employee_id=${encodeURIComponent(e.id)}`, 'Calendar', '#1565C0')}
        ${rowLink(`/admin/employee/documents?employee_id=${encodeURIComponent(e.id)}`, 'Documents', '#1565C0')}
      </td>
    </tr>`).join('') || '<tr><td colspan="6" style="color:#9AA5B1;">Nobody has left</td></tr>';
  const listTab = (href, label, on) => `<a href="${href}" ${on ? 'aria-current="page"' : ''} style="padding:7px 13px;border-radius:8px;border:1px solid ${on ? '#1565C0' : '#D0D5DA'};background:${on ? '#E3F2FD' : '#fff'};color:${on ? '#1565C0' : '#4C5A68'};font-weight:600;font-size:0.9em;text-decoration:none;">${label}</a>`;

  // Shown once, in the response to the POST that made it: the code is
  // stored only as a hash and is never put in a URL, so it can't be brought up again.
  const verifySentCard = justCreated && justCreated.verifySent ? `
    <div class="card" role="status" style="border-color:#2E7D32;">
      <div style="font-weight:700;margin-bottom:6px;">${justCreated.registered ? `${escapeHtml(justCreated.name)} is registered as ${escapeHtml(justCreated.id)}` : `Verification email sent to ${escapeHtml(justCreated.name)} (${escapeHtml(justCreated.id)})`}</div>
      <div style="color:#5F6B78;font-size:0.9em;line-height:1.5;overflow-wrap:anywhere;">We emailed <strong>${escapeHtml(justCreated.email)}</strong> a link to verify it, which works for 7 days. Tell them their employee ID: the link asks for it. Login codes go to that email once it&rsquo;s verified. If the email doesn&rsquo;t arrive, they can ask for it again on the login page.</div>
    </div>` : '';
  const credentialsCard = justCreated && justCreated.code ? `
    <div class="card" style="border-color:#2E7D32;">
      <div style="font-weight:700;margin-bottom:6px;">Login details for ${escapeHtml(justCreated.name)} (${escapeHtml(justCreated.id)})</div>
      <div style="color:#7C8896;font-size:0.85em;margin-bottom:10px;">Share these with the employee. The login code is shown only once, works once, and lasts 24 hours. At login they enter their ID, choose &ldquo;I have a login code from my manager&rdquo;, then verify their email so later codes go straight to them.${justCreated.signedOut ? ' They have been logged out on their other devices and will be asked to verify their email again.' : ''}</div>
      <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
        <code id="newEmpCreds" style="flex:1;min-width:220px;display:block;background:#F5F6F8;padding:10px;border-radius:6px;white-space:pre-line;">URL: ${escapeHtml(justCreated.loginUrl || '')}
Employee ID: ${escapeHtml(justCreated.id)}
Login code: ${escapeHtml(justCreated.code)}</code>
        <button type="button" id="copyNewEmpCreds" onclick="copyNewEmployeeCredentials()" style="padding:8px 14px;border-radius:6px;border:1px solid #D0D5DA;background:#fff;color:#1565C0;font-weight:600;cursor:pointer;white-space:nowrap;">Copy login details</button>
      </div>
    </div>
    <script>
      function copyNewEmployeeCredentials() {
        const text = document.getElementById('newEmpCreds').innerText;
        const btn = document.getElementById('copyNewEmpCreds');
        const done = (ok) => { btn.textContent = ok ? 'Copied' : 'Copy failed - select manually'; setTimeout(() => { btn.textContent = 'Copy login details'; }, 2000); };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(() => done(true)).catch(() => done(false));
        } else {
          // Fallback for browsers without the async Clipboard API (older mobile WebViews).
          const ta = document.createElement('textarea');
          ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
          document.body.appendChild(ta); ta.select();
          let ok = false; try { ok = document.execCommand('copy'); } catch (e) {}
          document.body.removeChild(ta);
          done(ok);
        }
      }
    </script>` : '';

  // Shown once after an Emp ID change — the login username moved with it, and the
  // employee has to be told, since nothing else in the app will tell them.
  const renamedCard = renamed ? `
    <div class="card" style="border-color:#2E7D32;">
      <div style="font-weight:700;margin-bottom:6px;">${escapeHtml(renamed.name)} is now ${escapeHtml(renamed.id)}</div>
      <div style="color:#7C8896;font-size:0.9em;">Their login username changed from <strong>${escapeHtml(renamed.from)}</strong> to <strong>${escapeHtml(renamed.id)}</strong>. Their password has not changed &mdash; let them know the new username.</div>
    </div>` : '';

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    ${opts.notice || ''}
    ${verifySentCard}
    ${credentialsCard}
    ${emailApprovalsCard(await pendingEmailApprovals(user.employeeId))}
    ${renamedCard}
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Employee Registration</div>
      <p style="color:#7C8896;font-size:0.9em;margin-top:0;">Enter the employee's Emp ID # from HR records &mdash; #2 is saved as EMP-002. It is also their login username.</p>
      <form method="POST" action="/admin/employee-registration" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
${employeeIdField(parseEmployeeNumber(nextId))}
        <div style="flex:1;min-width:180px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Name</label>
          <input type="text" name="name" required style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Mobile Number</label>
          <input type="tel" name="mobile" required placeholder="9876543210" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div style="flex:1;min-width:180px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Email <span style="color:#5F6B78;">(for login codes)</span></label>
          <input type="email" name="email" required maxlength="200" placeholder="name@company.com" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Employment Type</label>
          <select name="role" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
            ${EMPLOYMENT_TYPES.map(t => `<option value="${escapeHtml(t)}">${escapeHtml(t)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Account Role</label>
          <select name="account_role" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
            <option value="employee">Employee</option>
            <option value="manager">Manager</option>
          </select>
        </div>
        <div style="flex:1;min-width:160px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Designation</label>
          <input type="text" name="designation" placeholder="e.g. Sales Associate" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
${branchFieldHtml()}
        <div style="flex:1;min-width:180px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Reports To</label>
          <select name="reports_to" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
            <option value="">&mdash; None &mdash;</option>
            ${reportsToOptions}
          </select>
        </div>
${shiftFieldHtml()}
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Date Joined</label>
          <input type="date" name="date_joined" required value="${escapeHtml(todayStr())}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">Register Employee</button>
      </form>
    </div>
    <style>
      .people-table td { vertical-align: top; }
      .people-table .actions { white-space: nowrap; }
      .people-table .actions > * { display: block !important; width: max-content; margin: 0 !important; padding: 3px 0; }
      @media (max-width: 640px) {
        .people-table, .people-table tbody, .people-table tr, .people-table td { display: block; }
        .people-table tr:first-child { display: none; }
        .people-table tr { padding: 12px 0; border-bottom: 1px solid #D0D5DA; }
        .people-table tr:last-child { border-bottom: 0; }
        .people-table td { border: 0; padding: 3px 0; }
        .people-table td[data-label]::before { content: attr(data-label) ": "; color: #5F6B78; }
        .people-table td[data-label] div { display: inline; margin-left: 4px; }
        .people-table .actions { display: flex; flex-wrap: wrap; gap: 0 20px; }
        .people-table .actions > * { padding: 10px 0; }
      }
    </style>
    <div class="card" id="employees">
      <div style="font-weight:700;margin-bottom:10px;">Existing Employees</div>
      <div style="display:flex;gap:6px;margin-bottom:12px;">${listTab('/admin/employee-registration#employees', `Working (${existingEmployees.length})`, !showLeft)}${listTab('/admin/employee-registration?show=left#employees', `Left (${leavers.length})`, showLeft)}</div>
      ${showLeft
        ? `<table class="people-table"><tr><th>Employee</th><th>Designation</th><th>Branch</th><th>Last day</th><th>Reason</th><th></th></tr>${leaverRows}</table>`
        : `<table class="people-table"><tr><th>Employee</th><th>Designation</th><th>Branch</th><th>Account</th><th>Shift</th><th></th></tr>${employeeRows}</table>`}
    </div>
    <div class="card" style="color:#7C8896;font-size:0.9em;">
      A login is created automatically (the employee ID). There are no passwords: each login sends a code to the
      employee&rsquo;s email, once they have verified it with the link we send them. If that email can&rsquo;t be sent, you get a one-time
      login code to give them instead. Use &ldquo;Give login code&rdquo; for anyone who can&rsquo;t get into their email. It also logs them out everywhere else, so use it for a lost phone too. The biometric device PIN is set
      separately from <a href="/admin/device-pins" style="color:#1565C0;">Device PINs</a>. Company holidays
      are managed from the <a href="/calendar?view=company" style="color:#1565C0;">Calendar</a> tab.
    </div>`;
  return pageShell('Employee Registration', '', 'employee-registration', body, user);
}

async function renderEditEmployee(employee, user, error) {
  const reportsToOptions = (await currentEmployees())
    .filter(e => e.id !== employee.id)
    .map(e => `<option value="${escapeHtml(e.id)}" ${e.id === employee.reports_to ? 'selected' : ''}>${escapeHtml(e.name)} (${escapeHtml(e.id)})</option>`)
    .join('');
  const currentAccountRole = await accountRoleForEmployee(employee.id);

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Edit Employee &mdash; ${escapeHtml(employee.id)}</div>
      <form method="POST" action="/admin/employee/edit" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
        <input type="hidden" name="employee_id" value="${escapeHtml(employee.id)}">
${employeeIdField(parseEmployeeNumber(employee.id) || '')}
        <div style="flex:1;min-width:180px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Name</label>
          <input type="text" name="name" required value="${escapeHtml(employee.name)}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Mobile Number</label>
          <input type="tel" name="mobile" required value="${escapeHtml(employee.mobile || '')}" placeholder="9876543210" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div style="flex:1;min-width:180px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Email <span style="color:#9AA5B1;">(optional, for login codes)</span></label>
          <input type="email" name="email" value="${escapeHtml(employee.email || '')}" placeholder="name@company.com" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Employment Type</label>
          <select name="role" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
            <option value="">&mdash; None &mdash;</option>
            ${EMPLOYMENT_TYPES.map(t => `<option value="${escapeHtml(t)}" ${t === employee.role ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
          </select>
        </div>
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Account Role</label>
          <select name="account_role" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
            <option value="employee" ${currentAccountRole === 'employee' ? 'selected' : ''}>Employee</option>
            <option value="manager" ${currentAccountRole === 'manager' ? 'selected' : ''}>Manager</option>
          </select>
        </div>
        <div style="flex:1;min-width:160px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Designation</label>
          <input type="text" name="designation" value="${escapeHtml(employee.designation || '')}" placeholder="e.g. Sales Associate" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
${branchFieldHtml(employee.branch, { allowNone: true })}
        <div style="flex:1;min-width:180px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Reports To</label>
          <select name="reports_to" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
            <option value="">&mdash; None &mdash;</option>
            ${reportsToOptions}
          </select>
        </div>
${shiftFieldHtml(employee)}
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Date Joined</label>
          <input type="date" name="date_joined" required value="${escapeHtml(employee.date_joined || todayStr())}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">Save Changes</button>
        <a href="/admin/employee-registration" style="padding:8px 16px;color:#7C8896;text-decoration:none;font-weight:600;">Cancel</a>
      </form>
      <div style="margin-top:14px;padding-top:14px;border-top:1px solid #EEF1F3;">
        <a href="/admin/employee/documents?employee_id=${escapeHtml(employee.id)}" style="color:#1565C0;text-decoration:none;font-weight:600;font-size:0.9em;">📁 View Documents &rarr;</a>
      </div>
    </div>`;
  return pageShell('Edit Employee', '', 'employee-registration', body, user);
}

function formatFileSize(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Shared by both the employee self-service page and the management view — same
// upload mechanism (base64 JSON POST, no multipart parser in this app) and same
// per-type layout, just a different set of "who can see what's already uploaded"
// rules layered on top by the two callers.
const DOCUMENT_UPLOAD_SCRIPT = `
<script>
function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
// Photos only: downscale to a max edge of 1000px and re-encode as JPEG before
// upload, since a phone camera photo can be several MB straight out of the
// camera roll — well past the 2MB per-file cap the server enforces.
function resizePhoto(file, maxDim, quality) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      let width = img.naturalWidth, height = img.naturalHeight;
      if (width > maxDim || height > maxDim) {
        if (width > height) { height = Math.round(height * maxDim / width); width = maxDim; }
        else { width = Math.round(width * maxDim / height); height = maxDim; }
      }
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (!blob) { reject(new Error('Could not process image')); return; }
        const reader = new FileReader();
        reader.onload = () => resolve({ base64: reader.result.split(',')[1], contentType: 'image/jpeg' });
        reader.onerror = reject;
        reader.readAsDataURL(blob);
      }, 'image/jpeg', quality);
    };
    img.onerror = () => reject(new Error('Could not read image'));
    img.src = url;
  });
}
async function uploadDoc(employeeId, docType) {
  const input = document.getElementById('file-' + docType);
  const statusEl = document.getElementById('status-' + docType);
  const file = input.files[0];
  if (!file) { statusEl.textContent = 'Choose a file first.'; statusEl.style.color = '#C62828'; return; }
  statusEl.textContent = 'Uploading…'; statusEl.style.color = '#7C8896';
  try {
    let base64, contentType;
    if (docType === 'photo' && file.type.startsWith('image/')) {
      const resized = await resizePhoto(file, 1000, 0.82);
      base64 = resized.base64; contentType = resized.contentType;
    } else {
      base64 = await fileToBase64(file); contentType = file.type;
    }
    const res = await fetch('/api/employee-documents/upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employee_id: employeeId, doc_type: docType, filename: file.name, content_type: contentType, data_base64: base64 }),
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || 'Upload failed.');
    statusEl.textContent = 'Uploaded.'; statusEl.style.color = '#2E7D32';
    input.value = '';
    setTimeout(() => location.reload(), 700);
  } catch (err) {
    statusEl.textContent = err.message || 'Upload failed.'; statusEl.style.color = '#C62828';
  }
}
</script>`;

function documentUploadCard(type, employeeId, existingListHtml) {
  const accept = type.key === 'photo' ? 'image/*' : 'image/jpeg,image/png,image/webp,application/pdf';
  return `
    <div class="card">
      <div style="font-weight:700;margin-bottom:8px;">${escapeHtml(type.label)}</div>
      ${existingListHtml}
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:${existingListHtml ? '10px' : '0'};">
        <input type="file" id="file-${type.key}" accept="${accept}" style="flex:1;min-width:180px;">
        <button type="button" onclick="uploadDoc('${escapeHtml(employeeId)}', '${type.key}')" style="padding:7px 14px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">Upload</button>
      </div>
      <div id="status-${type.key}" style="font-size:0.82em;margin-top:6px;"></div>
    </div>`;
}

async function renderEmployeeDocuments(employee, existing, user) {
  const lang = langOf(user);
  const byType = {};
  for (const row of existing) {
    (byType[row.doc_type] = byType[row.doc_type] || []).push(row);
  }
  const cards = DOCUMENT_TYPES.map(type => {
    const rows = byType[type.key] || [];
    const listHtml = rows.length
      ? `<div style="display:flex;flex-direction:column;gap:4px;">
          ${rows.map(r => `<div style="font-size:0.85em;color:#2E7D32;">✓ ${escapeHtml(r.filename)} <span style="color:#9AA5B1;">— uploaded ${escapeHtml(r.uploaded_at)}, visible to management</span></div>`).join('')}
        </div>`
      : `<div style="font-size:0.85em;color:#9AA5B1;">Not uploaded yet.</div>`;
    return documentUploadCard(type, employee.id, listHtml);
  }).join('');

  const body = `
    <div class="card">
      <div style="font-weight:700;">My Documents</div>
      <p style="color:#7C8896;font-size:0.85em;margin-bottom:0;">
        Upload your photo and ID/education documents below (each up to 2MB). Once uploaded, these are visible to Admin/Manager only — you won't see a preview or download link here, just confirmation that a file is on file.
      </p>
    </div>
    ${cards}
    ${DOCUMENT_UPLOAD_SCRIPT}`;
  return pageShell(t(lang, 'nav.documents'), employee.id, 'documents', body, user);
}

async function renderAdminEmployeeDocuments(employee, docs, user) {
  const byType = {};
  for (const doc of docs) {
    (byType[doc.doc_type] = byType[doc.doc_type] || []).push(doc);
  }
  const cards = DOCUMENT_TYPES.map(type => {
    const rows = byType[type.key] || [];
    const listHtml = rows.length
      ? `<div style="display:flex;flex-direction:column;gap:4px;">
          ${rows.map(r => `
            <div style="font-size:0.85em;display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
              <a ${fileLinkAttrs(`/admin/employee/documents/download?id=${r.id}`, type.label, `${employee.name} · ${r.filename}`)} style="color:#1565C0;text-decoration:none;font-weight:600;">${escapeHtml(r.filename)}</a>
              <span style="color:#9AA5B1;">${formatFileSize(r.size_bytes)} &middot; uploaded by ${escapeHtml(r.uploaded_by)} on ${escapeHtml(r.uploaded_at)}</span>
            </div>`).join('')}
        </div>`
      : `<div style="font-size:0.85em;color:#9AA5B1;">Not uploaded yet.</div>`;
    return documentUploadCard(type, employee.id, listHtml);
  }).join('');

  const body = `
    <div class="card">
      <div style="font-weight:700;">Documents &mdash; ${escapeHtml(employee.name)} (${escapeHtml(employee.id)})</div>
      ${hasLeft(employee, todayStr())
        ? '<a href="/admin/employee-registration?show=left" style="color:#7C8896;font-size:0.85em;text-decoration:none;">&larr; Back to the Left list</a>'
        : `<a href="/admin/employee/edit?employee_id=${escapeHtml(employee.id)}" style="color:#7C8896;font-size:0.85em;text-decoration:none;">&larr; Back to Edit Employee</a>`}
    </div>
    ${cards}
    ${DOCUMENT_UPLOAD_SCRIPT}`;
  return pageShell('Employee Documents', '', 'employee-registration', body, user);
}

// "Left 29 Dec 2026" under a name in a month's report, from the month they left.
function lastDayTag(lastDay, monthStr) {
  if (!lastDay || lastDay.slice(0, 7) > monthStr) return '';
  return `<div style="color:#5F6B78;font-size:0.9em;">${lastDay < todayStr() ? 'Left' : 'Last day'} ${dayText(lastDay)}</div>`;
}
async function renderReports(monthStr, punchInRows, punchInGrid, workingHours, leaveRows, muster, user) {
  const punchInTableRows = punchInRows.map(r => `
    <tr>
      <td><strong>${escapeHtml(r.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.id)})</span>${lastDayTag(r.lastDay, monthStr)}</td>
      <td>${r.present}</td>
      <td>${r.late}</td>
      <td>${r.halfDay}</td>
      <td>${r.absent}</td>
      <td>${r.totalHours}h</td>
      <td>${r.overtimeHours}h</td>
      <td>${r.missedCheckouts}</td>
      <td>${r.correctionsOverLimit ? `<span style="color:#C62828;font-weight:600;">${escapeHtml(r.correctionsUsed)}</span>` : escapeHtml(r.correctionsUsed)}</td>
    </tr>`).join('') || `<tr><td colspan="9" style="color:#9AA5B1;">No employees</td></tr>`;

  const punchInDayHeaders = Array.from({ length: punchInGrid.daysInMonth }, (_, i) => `<th style="width:78px;">${i + 1}</th>`).join('');
  const punchInGridRows = punchInGrid.rows.map(r => `
    <tr>
      <td><strong>${escapeHtml(r.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.id)})</span>${lastDayTag(r.lastDay, monthStr)}</td>
      ${r.cells.map(c => `<td style="background:${GRID_CELL_COLOR[c.status] || 'transparent'};">${escapeHtml(c.text)}</td>`).join('')}
    </tr>`).join('') || `<tr><td colspan="${punchInGrid.daysInMonth + 1}" style="color:#9AA5B1;">No employees</td></tr>`;

  const workingHoursDayHeaders = Array.from({ length: workingHours.daysInMonth }, (_, i) => `<th style="width:66px;">${i + 1}</th>`).join('');
  const workingHoursRows = workingHours.rows.map(r => `
    <tr>
      <td><strong>${escapeHtml(r.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.id)})</span>${lastDayTag(r.lastDay, monthStr)}</td>
      ${r.cells.map(c => `<td style="background:${GRID_CELL_COLOR[c.status] || 'transparent'};">${escapeHtml(c.text)}</td>`).join('')}
      <td><strong>${r.total}</strong></td>
    </tr>`).join('') || `<tr><td colspan="${workingHours.daysInMonth + 2}" style="color:#9AA5B1;">No employees</td></tr>`;

  const leaveTypeHeaders = LEAVE_TYPES.map(t => `<th>${escapeHtml(t)}</th>`).join('');
  const leaveTableRows = leaveRows.map(r => `
    <tr>
      <td><strong>${escapeHtml(r.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.id)})</span>${lastDayTag(r.lastDay, monthStr)}</td>
      ${LEAVE_TYPES.map(t => `<td>${r.perType[t] || 0}</td>`).join('')}
      <td><strong>${r.totalDays}</strong></td>
      <td>${r.unpaidDays > 0 ? `<span style="color:#C62828;font-weight:600;">${r.unpaidDays}</span>` : '0'}</td>
    </tr>`).join('') || `<tr><td colspan="${LEAVE_TYPES.length + 3}" style="color:#9AA5B1;">No employees</td></tr>`;

  const musterDayHeaders = Array.from({ length: muster.daysInMonth }, (_, i) => `<th style="width:34px;">${i + 1}</th>`).join('');
  const musterTableRows = muster.rows.map(r => `
    <tr>
      <td><strong>${escapeHtml(r.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(r.id)})</span>${lastDayTag(r.lastDay, monthStr)}</td>
      ${r.cells.map(c => `<td style="background:${GRID_CELL_COLOR[c.status] || 'transparent'};">${escapeHtml(c.code)}</td>`).join('')}
      <td><strong>${r.presentDays}</strong></td>
    </tr>`).join('') || `<tr><td colspan="${muster.daysInMonth + 2}" style="color:#9AA5B1;">No employees</td></tr>`;
  const musterCountRow = `
    <tr>
      <td><strong>Present Count</strong></td>
      ${muster.dailyPresentCounts.map(c => `<td><strong>${c}</strong></td>`).join('')}
      <td></td>
    </tr>`;

  const body = `
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Reports</div>
      <label style="display:block;font-size:0.8em;color:#7C8896;">Month</label>
      <input type="month" value="${escapeHtml(monthStr)}" onchange="location.href='/admin/reports?month=' + this.value" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="font-weight:700;">Muster Report</div>
        <a href="/admin/reports/muster.csv?month=${escapeHtml(monthStr)}" style="font-size:0.85em;color:#1565C0;text-decoration:none;font-weight:600;">Download CSV &darr;</a>
      </div>
      <p style="color:#7C8896;font-size:0.85em;margin-top:0;">
        P=Present, <span style="background:${GRID_CELL_COLOR['Late']};padding:1px 6px;border-radius:4px;">L=Late</span>, HD=Half Day, MC=Missed Check-out (counts as Half Day), A=Absent, WO=Week Off, H=Holiday, OL=On Leave, AC=Active (in progress), PE=Punch Error, –=Not employed that day.
        "Present Count" is the row at the bottom — how many employees showed up that day.
      </p>
      <table class="grid-table"><tr><th>Employee</th>${musterDayHeaders}<th style="width:90px;">Present Days</th></tr>${musterTableRows}${musterCountRow}</table>
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="font-weight:700;">Punch-In Detail</div>
        <a href="/admin/reports/punch-in-detail.csv?month=${escapeHtml(monthStr)}" style="font-size:0.85em;color:#1565C0;text-decoration:none;font-weight:600;">Download CSV &darr;</a>
      </div>
      <p style="color:#7C8896;font-size:0.85em;margin-top:0;">
        Each cell is that day's check-in&ndash;check-out (highlighted <span style="background:${GRID_CELL_COLOR['Late']};padding:1px 6px;border-radius:4px;">pink</span> with an "L" prefix if late), or a status code
        on days with no punches: ${Object.entries(MUSTER_STATUS_CODE).map(([k, v]) => `${escapeHtml(v)}=${escapeHtml(k)}`).join(', ')}.
      </p>
      <table class="grid-table"><tr><th>Employee</th>${punchInDayHeaders}</tr>${punchInGridRows}</table>
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="font-weight:700;">Hours Worked</div>
        <a href="/admin/reports/hours-worked.csv?month=${escapeHtml(monthStr)}" style="font-size:0.85em;color:#1565C0;text-decoration:none;font-weight:600;">Download CSV &darr;</a>
      </div>
      <p style="color:#7C8896;font-size:0.85em;margin-top:0;">
        Each cell is that day's hours worked (HH:MM, check-in to check-out minus breaks), coloured the same as Punch-In Detail
        (<span style="background:${GRID_CELL_COLOR['Late']};padding:1px 6px;border-radius:4px;">late</span>,
        <span style="background:${GRID_CELL_COLOR['Half Day']};padding:1px 6px;border-radius:4px;">half day</span>).
        <strong>MC</strong> = missed check-out: hours are counted only up to the shift end, and the day counts as a Half Day until a correction is approved.
        Days without a completed check-in/check-out show a status code: WO=Week Off, H=Holiday, OL=On Leave, A=Absent, PE=Punch Error, AC=Active (in progress), –=Not employed that day.
      </p>
      <table class="grid-table"><tr><th>Employee</th>${workingHoursDayHeaders}<th style="width:74px;">Total</th></tr>${workingHoursRows}</table>
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="font-weight:700;">Punch-In Summary</div>
        <a href="/admin/reports/punch-in.csv?month=${escapeHtml(monthStr)}" style="font-size:0.85em;color:#1565C0;text-decoration:none;font-weight:600;">Download CSV &darr;</a>
      </div>
      <table><tr><th>Employee</th><th>Present</th><th>Late</th><th>Half Day</th><th>Absent</th><th>Total Hours</th><th>Overtime</th><th>Missed Check-outs</th><th>Corrections Used</th></tr>${punchInTableRows}</table>
      <p style="color:#7C8896;font-size:0.85em;margin-bottom:0;">
        Half Day includes uncorrected missed check-outs. Missed Check-outs counts every day the employee forgot to check out, including ones later corrected.
        Corrections Used counts pending and approved requests against the monthly limit of ${CORRECTION_MONTHLY_LIMIT}; "+ full day" means the one full-day correction is used too.
      </p>
    </div>
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
        <div style="font-weight:700;">Leave Taken Report</div>
        <a href="/admin/reports/leave.csv?month=${escapeHtml(monthStr)}" style="font-size:0.85em;color:#1565C0;text-decoration:none;font-weight:600;">Download CSV &darr;</a>
      </div>
      <p style="color:#7C8896;font-size:0.85em;margin-top:0;">
        Casual/Sick beyond ${MONTHLY_PAID_LEAVE_CAP} paid day each per month counts as Unpaid Days.
      </p>
      <table><tr><th>Employee</th>${leaveTypeHeaders}<th>Total Days</th><th>Unpaid Days</th></tr>${leaveTableRows}</table>
    </div>`;
  return pageShell('Reports', '', 'reports', body, user);
}

async function renderDevicePins(user, error) {
  const today = todayStr();
  // Someone who has left is listed only until their PIN is cleared.
  const rows = (await allEmployees()).filter(e => e.device_pin || !hasLeft(e, today)).map(e => `
    <tr>
      <td><strong>${escapeHtml(e.name)}</strong> <span style="color:#9AA5B1;font-weight:400;">(${escapeHtml(e.id)})</span>${hasLeft(e, today) ? `<div style="color:#8A4B00;font-size:0.88em;">Left ${dayText(e.last_day)}. Delete their fingerprint on the device, then clear this PIN.</div>` : ''}</td>
      <td>
        <form method="POST" action="/admin/set-device-pin" style="display:flex;gap:8px;align-items:center;">
          <input type="hidden" name="employee_id" value="${escapeHtml(e.id)}">
          <input type="text" name="device_pin" value="${escapeHtml(e.device_pin || '')}" placeholder="e.g. 1" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100px;">
          <button type="submit" style="padding:6px 14px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;cursor:pointer;">Save</button>
        </form>
      </td>
    </tr>`).join('');

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card" style="color:#7C8896;font-size:0.9em;">
      Each row's PIN is the numeric ID that employee was enrolled under on the biometric device
      (check the device's user list, not this app). Leave blank for anyone who doesn't punch in on
      the device.
    </div>
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Biometric Device PIN Mappings</div>
      <table><tr><th>Employee</th><th>Device PIN</th></tr>${rows}</table>
    </div>`;
  return pageShell('Device PINs', '', 'device-pins', body, user);
}

// Admin-only runtime configuration (see SETTING_DEFS). Shows where each value is
// actually coming from — database, environment, or built-in default — because the
// most confusing failure here is a setting that looks right in the UI while an
// environment variable of the same name is what the app is really using.
function deviceCommandStatusBadge(c) {
  if (c.status === 'done') return statusBadge('Present', `Done · ${c.punches_received} punch${c.punches_received === 1 ? '' : 'es'} received (${c.punches_new} new)`);
  if (c.status === 'failed') return statusBadge('Absent', `Device returned an error (code ${c.return_code})`);
  if (c.status === 'sent') {
    return minutesSince(c.sent_at) >= DEVICE_COMMAND_TIMEOUT_MINUTES
      ? statusBadge('Absent', 'No reply from device')
      : statusBadge('Active', 'Sent to device, waiting');
  }
  return statusBadge('Upcoming', "Queued for the device's next check-in");
}

async function renderDeviceCard() {
  const sn = CONFIG.ZK_DEVICE_SN;
  if (!sn) {
    return `<div class="card" id="device"><div style="font-weight:700;margin-bottom:6px;">Biometric Device</div>
      <div style="color:#7C8896;font-size:0.9em;">No device serial is set yet (Device serial number, below), so the app isn't accepting anything from the device.</div></div>`;
  }
  const device = await getDeviceStatus(sn);
  const commands = await db.prepare('SELECT * FROM device_commands WHERE sn = ? ORDER BY id DESC LIMIT 10').all(sn);
  const offline = device && isDeviceOffline(device.last_seen);
  const stat = (label, value) => `<div><div style="color:#7C8896;font-size:0.85em;">${label}</div><div style="font-weight:700;">${value}</div></div>`;
  const statusValue = !device
    ? '<span style="color:#7C8896;">Never connected</span>'
    : (offline ? '<span style="color:#C62828;">● Offline</span>' : '<span style="color:#2E7D32;">● Online</span>');
  const lastOutage = device && device.last_outage_start
    ? `${escapeHtml(deviceTimeLabel(device.last_outage_start, true))} → ${escapeHtml(deviceTimeLabel(device.last_outage_end, true))} · ${escapeHtml(formatDuration(minutesSince(device.last_outage_start, new Date(device.last_outage_end.replace(' ', 'T')))))}`
    : 'None recorded';
  const rangeLabel = c => `${escapeHtml(deviceTimeLabel(c.range_start, true))} → ${escapeHtml(deviceTimeLabel(c.range_end, true))}`;
  const commandRows = commands.map(c => `
    <tr>
      <td>${escapeHtml(deviceTimeLabel(c.created_at))}</td>
      <td>${rangeLabel(c)}</td>
      <td>${escapeHtml(c.reason)}</td>
      <td>${deviceCommandStatusBadge(c)}</td>
    </tr>`).join('') || '<tr><td colspan="4" style="color:#9AA5B1;">None yet</td></tr>';
  const today = todayStr();
  return `
    <div class="card" id="device">
      <div style="font-weight:700;margin-bottom:10px;">Biometric Device</div>
      <div style="display:flex;gap:32px;flex-wrap:wrap;margin-bottom:14px;">
        ${stat('Status', statusValue)}
        ${stat('Last heard from', device ? lastHeardLabel(device.last_seen) : '—')}
        ${stat('Last outage', lastOutage)}
      </div>
      <div style="font-weight:700;margin:6px 0;">Re-sync punches from the device</div>
      <p style="color:#7C8896;font-size:0.88em;margin-top:0;">Asks the device to send every punch it has for these dates again. Punches the app already has are skipped, so nothing is counted twice. This also happens automatically whenever the device comes back after being offline for ${DEVICE_OFFLINE_MINUTES}+ minutes.</p>
      <form method="POST" action="/admin/device/resync" style="display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;">
        <div><label style="display:block;font-size:0.8em;color:#7C8896;">From</label><input type="date" name="from" required max="${today}" value="${today}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;"></div>
        <div><label style="display:block;font-size:0.8em;color:#7C8896;">To</label><input type="date" name="to" required max="${today}" value="${today}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;"></div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;cursor:pointer;">Re-sync</button>
      </form>
      <div style="font-weight:700;margin:18px 0 6px;">Recent re-syncs</div>
      <table><tr><th>Requested</th><th>Dates</th><th>Why</th><th>Status</th></tr>${commandRows}</table>
    </div>`;
}

// Punch-button punches whose branch, office/remote or deviation would come out
// differently under today's branches and radius — made before branches had locations,
// or before one was added or moved. Each comes back with what it should now be.
async function punchesToRecheck() {
  if (!CONFIG.BRANCH_LIST.some(b => b.location)) return [];
  const sources = [...REMOTE_SOURCE_VALUES, 'office'];
  const rows = await db.prepare(
    `SELECT p.id, p.source, p.location, p.branch, p.deviation, e.branch AS employee_branch
     FROM punches p JOIN employees e ON e.id = p.employee_id
     WHERE p.source IN (${sources.map(() => '?').join(', ')}) AND p.location != ''`
  ).all(...sources);
  const changes = [];
  for (const r of rows) {
    const point = parseLatLng(r.location);
    if (!point) continue;
    const branch = branchAtPoint(point, r.employee_branch);
    const name = branch ? branch.name : '';
    const deviation = isBranchDeviation(r.employee_branch, name);
    const source = branch && !deviation ? 'office' : 'remote';
    if (normalizeSource(r.source) !== source || (r.branch || '') !== name || !!r.deviation !== deviation) {
      changes.push({ id: r.id, source, branch: name, deviation });
    }
  }
  return changes;
}

// Branch names, locations and which one has the biometric device. Rows are posted as
// parallel arrays (id[], name[], location[]); a blank id is a new branch.
async function renderBranchesCard() {
  const counts = await employeeCountsByBranch();
  const input = 'padding:7px;border-radius:6px;border:1px solid #D0D5DA;';
  const row = (b) => `
      <tr>
        <td><input type="hidden" name="id" value="${b ? b.id : ''}"><input type="text" name="name" value="${b ? escapeHtml(b.name) : ''}" placeholder="${b ? '' : 'New branch name'}" style="${input}width:100%;min-width:120px;"></td>
        <td><div style="display:flex;gap:6px;"><input type="text" name="location" value="${b ? escapeHtml(b.locationText) : ''}" placeholder="latitude, longitude" style="${input}width:100%;min-width:150px;">
          <button type="button" onclick="branchUseMyLocation(this)" title="Use my current location" style="padding:6px 10px;border-radius:6px;border:1px solid #D0D5DA;background:#fff;cursor:pointer;">📍</button></div></td>
        <td><div style="display:flex;align-items:center;gap:4px;white-space:nowrap;"><input type="time" name="shift_start" value="${escapeHtml(b ? b.shift_start || DEFAULT_SHIFT.start : DEFAULT_SHIFT.start)}" style="${input}">–<input type="time" name="shift_end" value="${escapeHtml(b ? b.shift_end || DEFAULT_SHIFT.end : DEFAULT_SHIFT.end)}" style="${input}"></div></td>
        <td><div style="display:flex;align-items:center;gap:4px;white-space:nowrap;"><select name="half_saturdays" style="${input}"><option value="0" ${b && b.half_saturdays ? '' : 'selected'}>No, full day</option><option value="1" ${b && b.half_saturdays ? 'selected' : ''}>Yes</option></select><input type="time" name="sat_start" value="${escapeHtml(b ? b.sat_start || SATURDAY_HALF_SHIFT.start : SATURDAY_HALF_SHIFT.start)}" style="${input}">–<input type="time" name="sat_end" value="${escapeHtml(b ? b.sat_end || SATURDAY_HALF_SHIFT.end : SATURDAY_HALF_SHIFT.end)}" style="${input}"></div></td>
        <td style="text-align:center;"><input type="radio" name="device_branch" value="${b ? b.id : 'new'}" ${b && b.has_device ? 'checked' : ''} style="width:auto;"></td>
        <td style="color:#7C8896;font-size:0.85em;">${b ? `${counts[b.name] || 0}` : ''}</td>
        <td>${b ? `<label style="font-size:0.82em;color:#7C8896;white-space:nowrap;"><input type="checkbox" name="delete" value="${b.id}" style="width:auto;" ${counts[b.name] ? 'disabled title="Move its employees to another branch first"' : ''}> Delete</label>` : ''}</td>
      </tr>`;
  return `
    <form method="POST" action="/admin/branches" class="card" id="branches">
      <div style="font-weight:700;margin-bottom:6px;">Branches</div>
      <p style="color:#7C8896;font-size:0.88em;margin-top:0;">A Punch-button punch within the branch radius (below, under Settings) of a branch's location is made at that branch: office if it's the employee's own branch, otherwise remote and flagged on Deviations. A branch with no location is never matched. Tap 📍 while standing in a branch to fill in its location. Renaming a branch updates the employees in it.</p>
      <p style="color:#7C8896;font-size:0.88em;margin-top:0;"><strong>Shift timings.</strong> Each day uses the shift of the branch the employee first punched in at (their own branch if that punch was remote), so someone at two branches works whichever one's hours they turned up at. Employees with custom timings keep their own on weekdays. A branch with half Saturdays works the half-Saturday timings on the 2nd and 4th Saturday of the month; any other branch works every Saturday as a normal day. Anyone still punched in is auto punched-out 15 minutes after that day's shift ends, and a real punch-out afterwards replaces it.</p>
      <div style="overflow-x:auto;"><table>
        <tr><th>Name</th><th>Location (latitude, longitude)</th><th>Weekday shift</th><th>Half Saturdays (2nd &amp; 4th)</th><th>Biometric device here</th><th>Employees</th><th></th></tr>
        ${CONFIG.BRANCH_LIST.map(row).join('')}
        ${row(null)}
      </table></div>
      <label style="display:flex;align-items:center;gap:6px;margin-top:8px;font-size:0.85em;color:#7C8896;"><input type="radio" name="device_branch" value="" ${deviceBranch() ? '' : 'checked'} style="width:auto;"> The biometric device isn't in any branch</label>
      <div id="branchLocStatus" style="font-size:0.85em;color:#C62828;min-height:1.2em;margin-top:6px;"></div>
      <button type="submit" style="margin-top:6px;padding:9px 20px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;cursor:pointer;">Save branches</button>
      <script>
        function branchUseMyLocation(btn) {
          const status = document.getElementById('branchLocStatus');
          const field = btn.parentElement.querySelector('input[name=location]');
          if (!navigator.geolocation) { status.textContent = "This browser can't share your location."; return; }
          status.style.color = '#7C8896';
          status.textContent = 'Getting your location...';
          navigator.geolocation.getCurrentPosition(
            pos => { field.value = pos.coords.latitude.toFixed(5) + ', ' + pos.coords.longitude.toFixed(5); status.textContent = 'Location filled in. Save branches to keep it.'; },
            () => { status.style.color = '#C62828'; status.textContent = "Couldn't get your location. Allow location for this site and try again."; },
            { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
          );
        }
      </script>
    </form>`;
}

async function renderOfficeRelabelCard() {
  if (!CONFIG.BRANCH_LIST.some(b => b.location)) return '';
  const changes = await punchesToRecheck();
  const toOffice = changes.filter(c => c.source === 'office').length;
  const flagged = changes.filter(c => c.deviation).length;
  const summary = [
    toOffice ? `${toOffice} would be marked as office` : '',
    flagged ? `${flagged} would be flagged as made at another branch (they'll appear on Deviations)` : '',
    changes.length - toOffice - flagged ? `${changes.length - toOffice - flagged} would change branch or become remote` : '',
  ].filter(Boolean).join('; ');
  return `
    <div class="card" id="relabel">
      <div style="font-weight:700;margin-bottom:6px;">Re-check past punches</div>
      <p style="color:#7C8896;font-size:0.88em;margin-top:0;">Checks every Punch-button punch's location against today's branches and radius, and updates which branch it was made at, whether it counts as office or remote, and whether it was at a branch that isn't the employee's own. Run it after adding or moving a branch. Locations stay recorded, and days a manager has already reviewed keep their decision.</p>
      ${changes.length
        ? `<form method="POST" action="/admin/punches/relabel-office" style="margin:0;">
            <div style="font-size:0.9em;margin-bottom:10px;">${changes.length} punch${changes.length === 1 ? '' : 'es'} would change: ${escapeHtml(summary)}.</div>
            <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;cursor:pointer;">Update them</button>
          </form>`
        : '<div style="font-size:0.9em;color:#7C8896;">Every punch already matches today\'s branches.</div>'}
    </div>`;
}

async function renderAdminSettings(user, opts = {}) {
  const { error, notice, revealedKey, revealedValue } = opts;
  const rows = await db.prepare('SELECT key, value, updated_at, updated_by FROM app_settings').all();
  const stored = Object.fromEntries(rows.map(r => [r.key, r]));

  const fields = SETTING_DEFS.map(def => {
    const row = stored[def.key];
    const inDb = !!(row && row.value !== '');
    const inEnv = !!process.env[def.key];
    const source = inDb ? 'Database' : (inEnv ? 'Environment variable' : 'Built-in default');
    const sourceColor = inDb ? '#1565C0' : (inEnv ? '#B26A00' : '#7C8896');
    const updated = row ? ` &middot; changed ${escapeHtml(row.updated_at)}${row.updated_by ? ` by ${escapeHtml(row.updated_by)}` : ''}` : '';

    // Secrets are never rendered back into the page. A blank submission leaves the
    // stored value alone, so an admin editing an unrelated field cannot wipe a key
    // by simply not retyping it; clearing one is an explicit checkbox.
    const current = String(inDb ? row.value : (process.env[def.key] || def.fallback || ''));
    const input = def.options
      ? `<div style="display:flex;flex-direction:column;gap:8px;">${def.options.map(opt => `
          <label style="display:flex;gap:10px;align-items:flex-start;padding:10px 12px;border-radius:8px;border:1px solid ${opt.value === current ? '#1565C0;background:#F0F6FD' : '#D0D5DA;background:#fff'};cursor:pointer;">
            <input type="radio" name="${def.key}" value="${escapeHtml(opt.value)}"${opt.value === current ? ' checked' : ''} style="width:auto;margin-top:3px;">
            <span><span style="font-weight:600;">${escapeHtml(opt.label)}</span>${opt.help ? `<br><span style="font-size:0.85em;color:#7C8896;">${escapeHtml(opt.help)}</span>` : ''}</span>
          </label>`).join('')}
        </div>`
      : def.secret
      ? `<input type="password" name="${def.key}" value="" autocomplete="new-password" placeholder="${inDb ? 'Set — leave blank to keep unchanged' : 'Not set'}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #D0D5DA;">
         <label style="display:flex;align-items:center;gap:6px;margin-top:6px;font-size:0.82em;color:#7C8896;">
           <input type="checkbox" name="__clear__${def.key}" value="1" style="width:auto;"> Clear this value
         </label>`
      : `<input type="text" name="${def.key}" value="${escapeHtml(inDb ? row.value : '')}" placeholder="${escapeHtml(String(process.env[def.key] || def.fallback || ''))}" style="width:100%;padding:8px;border-radius:6px;border:1px solid #D0D5DA;">`;

    const generate = def.key === 'PUNCH_API_KEY'
      ? `<div style="margin-top:8px;"><button type="submit" form="generateKeyForm" style="padding:6px 12px;border-radius:6px;border:1px solid #D0D5DA;background:#fff;color:#1565C0;font-weight:600;cursor:pointer;font-size:0.85em;">Generate a new key</button></div>`
      : '';

    return `
      <div style="padding:16px 0;border-bottom:1px solid #EEF1F3;">
        <div style="display:flex;justify-content:space-between;align-items:baseline;gap:12px;flex-wrap:wrap;">
          <label style="font-weight:700;">${escapeHtml(def.label)}</label>
          <span style="font-size:0.75em;color:${sourceColor};font-weight:600;">${source}${updated}</span>
        </div>
        <div style="color:#7C8896;font-size:0.85em;margin:6px 0 10px;">${escapeHtml(def.help)}</div>
        ${input}
        ${generate}
      </div>`;
  }).join('');

  const body = `
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    ${notice ? `<div class="card" style="color:#1B5E20;background:#E8F5E9;border-color:#C8E6C9;">${escapeHtml(notice)}</div>` : ''}
    ${revealedKey ? `<div class="card" style="border-color:#B26A00;">
      <div style="font-weight:700;margin-bottom:6px;">New ${escapeHtml(revealedKey)}</div>
      <div style="color:#7C8896;font-size:0.85em;margin-bottom:10px;">Copy it now and configure the device with it — it is shown once and cannot be retrieved again. It is already saved and in effect.</div>
      <code style="display:block;word-break:break-all;background:#F5F6F8;padding:10px;border-radius:6px;">${escapeHtml(revealedValue)}</code>
    </div>` : ''}
    <div class="card" style="color:#7C8896;font-size:0.9em;">
      These take effect within ${Math.round(SETTINGS_CACHE_TTL_MS / 1000)} seconds without a redeploy. A value saved here
      overrides the environment variable of the same name; clear it to fall back to the
      environment. The database connection, cron secret and bootstrap password are not
      listed because they are needed before this page can be read.
    </div>
    ${await renderDeviceCard()}
    ${await renderRequestAlertsCard()}
    <form method="POST" action="/admin/settings" class="card">
      <div style="font-weight:700;margin-bottom:4px;">Settings</div>
      ${fields}
      <button type="submit" style="margin-top:18px;padding:9px 20px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;cursor:pointer;">Save settings</button>
    </form>
    ${await renderBranchesCard()}
    ${await renderOfficeRelabelCard()}
    <form method="POST" action="/admin/settings/generate-punch-key" id="generateKeyForm"></form>`;
  return pageShell('Settings', '', 'settings', body, user);
}

// Shared by both Calendar sub-views (Company Calendar / Employees' Calendars) — a simple
// two-link toggle at the top, carrying the current employee_id so the switcher/nav
// keeps working underneath either view.
function calendarViewToggle(employeeId, activeView) {
  const tabStyle = (active) => `padding:6px 14px;border-radius:8px;text-decoration:none;font-weight:600;font-size:0.9em;${active ? 'background:#1565C0;color:#fff;' : 'background:#F0F2F4;color:#4C5A68;'}`;
  return `
    <div style="display:flex;gap:8px;margin-bottom:16px;">
      <a href="/calendar?employee_id=${escapeHtml(employeeId)}&view=company" style="${tabStyle(activeView === 'company')}">Company Calendar</a>
      <a href="/calendar?employee_id=${escapeHtml(employeeId)}" style="${tabStyle(activeView === 'mine')}">Employees' Calendars</a>
    </div>`;
}

async function renderCompanyCalendar(year, month, employeeId, user, error) {
  const isAdmin = isManagementRole(user);
  const monthStr = String(month).padStart(2, '0');
  const firstOfMonth = new Date(`${year}-${monthStr}-01T00:00:00`);
  const daysInMonth = new Date(year, month, 0).getDate();
  const startWeekday = firstOfMonth.getDay();
  const monthName = firstOfMonth.toLocaleString('en-US', { month: 'long' });

  const monthHolidays = await db.prepare('SELECT * FROM holidays WHERE date LIKE ? ORDER BY date').all(`${year}-${monthStr}-%`);
  const holidayByDate = Object.fromEntries(monthHolidays.map(h => [h.date, h.name]));

  const headerCells = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    .map(d => `<div style="color:#7C8896;font-size:0.75em;text-align:center;padding-bottom:6px;">${d}</div>`);
  const cells = [];
  for (let i = 0; i < startWeekday; i++) cells.push('<div></div>');
  for (let d = 1; d <= daysInMonth; d++) {
    const dateStr = `${year}-${monthStr}-${String(d).padStart(2, '0')}`;
    const holidayName = holidayByDate[dateStr];
    const isToday = dateStr === todayStr();
    const s = holidayName ? STATUS_STYLE['Holiday'] : { fg: '#1B2430', bg: '#F5F6F8' };
    cells.push(`<div style="background:${s.bg};color:${s.fg};border-radius:8px;padding:8px 6px;min-height:52px;overflow-wrap:break-word;${isToday ? 'outline:2px solid #1565C0;' : ''}">
      <div style="font-weight:700;">${d}</div>
      ${holidayName ? `<div class="cal-status" style="font-size:0.72em;font-weight:600;overflow-wrap:break-word;hyphens:auto;">${escapeHtml(holidayName)}</div>` : ''}
    </div>`);
  }

  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const navLink = (y, m) => `/calendar?employee_id=${escapeHtml(employeeId)}&view=company&year=${y}&month=${m}`;

  const yearHolidays = await db.prepare('SELECT * FROM holidays WHERE date LIKE ? ORDER BY date').all(`${year}-%`);
  const yearRows = yearHolidays.map(h => `
    <tr>
      <td>${escapeHtml(h.date)}</td>
      <td>${escapeHtml(h.name)}</td>
      <td>${isAdmin ? actionButton('/admin/holidays/delete', { date: h.date, return_year: year, return_month: month, employee_id: employeeId }, 'Delete', '#C62828') : ''}</td>
    </tr>`).join('') || `<tr><td colspan="3" style="color:#9AA5B1;">No holidays in ${year}</td></tr>`;

  const body = `
    ${calendarViewToggle(employeeId, 'company')}
    ${error ? `<div class="card" style="color:#C62828;">${escapeHtml(error)}</div>` : ''}
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;">
        <a href="${navLink(prevYear, prevMonth)}" style="text-decoration:none;font-size:1.2em;">&#8249;</a>
        <div style="font-weight:700;font-size:1.1em;">${monthName} ${year}</div>
        <a href="${navLink(nextYear, nextMonth)}" style="text-decoration:none;font-size:1.2em;">&#8250;</a>
      </div>
      <div class="cal-grid" style="display:grid;grid-template-columns:repeat(7,minmax(0,1fr));gap:6px;">${headerCells.join('')}${cells.join('')}</div>
    </div>
    ${isAdmin ? `
    <div class="card">
      <div style="font-weight:700;margin-bottom:10px;">Add Holiday</div>
      <form method="POST" action="/admin/holidays/add" style="display:flex;gap:10px;flex-wrap:wrap;align-items:flex-end;">
        <input type="hidden" name="employee_id" value="${escapeHtml(employeeId)}">
        <div>
          <label style="display:block;font-size:0.8em;color:#7C8896;">Date</label>
          <input type="date" name="date" required value="${escapeHtml(`${year}-${monthStr}-01`)}" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;">
        </div>
        <div style="flex:1;min-width:200px;">
          <label style="display:block;font-size:0.8em;color:#7C8896;">Name</label>
          <input type="text" name="name" required placeholder="e.g. Diwali" style="padding:6px;border-radius:6px;border:1px solid #D0D5DA;width:100%;">
        </div>
        <button type="submit" style="padding:8px 16px;border-radius:6px;border:none;background:#1565C0;color:#fff;font-weight:600;">Add Holiday</button>
      </form>
    </div>` : ''}
    <div class="card">
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <div style="font-weight:700;">Holidays in ${year}</div>
        <div style="display:flex;gap:10px;">
          <a href="${navLink(year - 1, month)}" style="text-decoration:none;font-size:0.85em;color:#1565C0;font-weight:600;">&larr; ${year - 1}</a>
          <a href="${navLink(year + 1, month)}" style="text-decoration:none;font-size:0.85em;color:#1565C0;font-weight:600;">${year + 1} &rarr;</a>
        </div>
      </div>
      <p style="color:#7C8896;font-size:0.85em;margin-top:0;">
        The 3 national holidays (Republic Day, Independence Day, Gandhi Jayanti) are seeded automatically for
        2024&ndash;2030 &mdash; deleting one here will bring it back on the next server restart.
      </p>
      <table><tr><th>Date</th><th>Name</th><th></th></tr>${yearRows}</table>
    </div>`;
  return pageShell('Company Calendar', employeeId, 'calendar-company', body, user);
}

async function renderNotifications(employee, notifications, user) {
  const lang = langOf(user);
  const rows = notifications.map(n => `
    <div class="card" style="padding:14px 18px;${n.read ? '' : 'border-left:3px solid #1565C0;'}">
      <div style="font-size:0.78em;color:#9AA5B1;">${escapeHtml(n.created_at)}</div>
      <div>${escapeHtml(n.message)}</div>
    </div>`).join('') || `<div class="card" style="color:#9AA5B1;">${t(lang, 'notifications.none')}</div>`;
  return pageShell(t(lang, 'notifications.title'), employee.id, 'notifications', rows, user);
}

async function renderAdminNotifications(notifications, user) {
  const rows = (await Promise.all(notifications.map(async n => {
    const emp = await getEmployee(n.employee_id);
    return `
    <div class="card" style="padding:14px 18px;${n.read ? '' : 'border-left:3px solid #1565C0;'}">
      <div style="font-size:0.78em;color:#9AA5B1;">${escapeHtml(n.created_at)} &middot; ${escapeHtml(emp ? emp.name : n.employee_id)} <span style="color:#9AA5B1;">(${escapeHtml(n.employee_id)})</span></div>
      <div>${escapeHtml(n.message)}</div>
    </div>`;
  }))).join('') || `<div class="card" style="color:#9AA5B1;">No notifications yet</div>`;
  return pageShell('Notifications', '', 'notifications', rows, user);
}

function sendHtml(res, html) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

function sendJson(res, statusCode, data) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data, null, 2));
}

// Quoting alone isn't enough: Excel and Sheets treat a cell starting with = + - @
// (or a leading tab/CR) as a formula and run it when the file is opened, quotes or
// not. Employee names reach every one of these exports as typed, so a name entered
// as =HYPERLINK(...) becomes live in whoever opens the report. A leading apostrophe
// pins the cell to text; Excel hides it, and the value still reads correctly.
function csvField(value) {
  const raw = String(value ?? '');
  const s = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
// The legend goes below the data, after a blank row, so the headings stay in row 1 and
// sorting or filtering the table in Excel leaves the legend alone.
function toCsv(headers, rows, legend = []) {
  const legendRows = legend.length ? [[], ['Legend'], ...legend] : [];
  return [headers, ...rows, ...legendRows].map(row => row.map(csvField).join(',')).join('\r\n') + '\r\n';
}
// The charset header only helps a browser rendering the response; a file saved to
// disk and opened in Excel is read with the machine's own codepage instead, which
// mangles anything non-ASCII — Tamil employee names here, and ₹ if a report ever
// carries an amount. A UTF-8 BOM is what Excel actually looks for. Added here, in
// the one place every report is sent from, so no individual export can forget it.
function sendCsv(res, filename, csv) {
  const body = Buffer.from(`\ufeff${csv}`, 'utf8');
  res.writeHead(200, {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="${filename}"`,
    'Content-Length': body.length,
  });
  res.end(body);
}
// Caps how much of a request body we'll buffer into memory — an unbounded read
// lets one request (no auth required to trigger it, since the body is read before
// most routes check credentials) exhaust server memory. 64KB comfortably covers any
// real login/punch/form payload. The ADMS device gets a much larger allowance since
// a catch-up push after an extended outage can legitimately contain many records.
const MAX_BODY_BYTES = 64 * 1024;
const MAX_ADMS_BODY_BYTES = 2 * 1024 * 1024;
function tooLargeError() {
  return Object.assign(new Error('Request body too large'), { statusCode: 413 });
}
// Reads the raw request body as a string. Works both with a live request stream
// (the standalone Node server) and when the platform has already buffered the body
// into req.body as a string/Buffer (some serverless runtimes, incl. Vercel).
function bufferBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    if (typeof req.body === 'string') {
      if (Buffer.byteLength(req.body, 'utf8') > maxBytes) return reject(tooLargeError());
      return resolve(req.body);
    }
    if (Buffer.isBuffer(req.body)) {
      if (req.body.length > maxBytes) return reject(tooLargeError());
      return resolve(req.body.toString('utf8'));
    }
    const chunks = [];
    let total = 0;
    let done = false;
    req.on('data', (chunk) => {
      if (done) return;
      total += chunk.length;
      if (total > maxBytes) {
        done = true;
        // Stop accumulating (later chunks hit the `done` guard above and are
        // dropped) but don't destroy the socket — req and res share it, and
        // destroying it here would prevent the 413 response from ever reaching
        // the client. The rest of the body just drains and gets discarded.
        chunks.length = 0;
        reject(tooLargeError());
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks).toString('utf8')); } });
    req.on('error', e => { if (!done) { done = true; reject(e); } });
  });
}
async function readJsonBody(req) {
  // Some runtimes pre-parse JSON into req.body — use it as-is if so.
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const raw = await bufferBody(req);
  return raw ? JSON.parse(raw) : {};
}
async function readFormBody(req, maxBytes = MAX_BODY_BYTES) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  return Object.fromEntries(new URLSearchParams(await bufferBody(req, maxBytes)));
}
// Like readFormBody, but a field posted more than once (one per table row) comes back
// as an array of every value rather than just the last.
async function readFormBodyLists(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const params = new URLSearchParams(await bufferBody(req));
  const out = {};
  for (const key of new Set(params.keys())) {
    const all = params.getAll(key);
    out[key] = all.length > 1 ? all : all[0];
  }
  return out;
}
// ADMS log uploads are plain tab/newline-separated text, not JSON or form-encoded —
// and can be a large batch after the device catches up from an outage, hence the
// bigger allowance.
async function readTextBody(req) {
  return bufferBody(req, MAX_ADMS_BODY_BYTES);
}

// Employee document uploads (photo, ID proofs, resume, certificates). There is no
// multipart/form-data parser anywhere in this app and deliberately no new dependency
// added for one — the browser base64-encodes the file and posts it as JSON instead,
// which is why the body allowance has to cover both the file itself and base64's
// ~37% size overhead, not just the raw file size.
const MAX_DOCUMENT_BYTES = 2 * 1024 * 1024; // 2MB per file, enforced on the decoded size
const MAX_DOCUMENT_UPLOAD_BODY_BYTES = 3 * 1024 * 1024; // covers base64 overhead + JSON wrapper
// Up to 6 photos of at most 500 KB each, base64-encoded, plus the stops. Stays under
// Vercel's 4.5 MB request limit.
const MAX_FIELD_TRIP_BODY_BYTES = 4.2 * 1024 * 1024;
async function readFieldTripBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const raw = await bufferBody(req, MAX_FIELD_TRIP_BODY_BYTES);
  return raw ? JSON.parse(raw) : {};
}
async function readDocumentUploadBody(req) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  const raw = await bufferBody(req, MAX_DOCUMENT_UPLOAD_BODY_BYTES);
  return raw ? JSON.parse(raw) : {};
}

const DOCUMENT_TYPES = [
  { key: 'photo', label: 'Photo', multiple: false },
  { key: 'aadhaar', label: 'Aadhaar Card', multiple: false },
  { key: 'pan', label: 'PAN Card', multiple: false },
  { key: 'resume', label: 'Resume', multiple: false },
  { key: 'education_certificate', label: 'Education Certificate', multiple: true },
  { key: 'other', label: 'Other', multiple: true },
];
const DOCUMENT_TYPE_KEYS = DOCUMENT_TYPES.map(d => d.key);
const ALLOWED_DOCUMENT_CONTENT_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'application/pdf'];

// Count of document types this employee hasn't uploaded anything for yet — shown as
// a badge on the "Documents" nav link, same pattern as the notifications count.
async function pendingDocumentCount(employeeId) {
  const rows = await db.prepare('SELECT DISTINCT doc_type FROM employee_documents WHERE employee_id = ?').all(employeeId);
  const uploaded = new Set(rows.map(r => r.doc_type));
  return DOCUMENT_TYPES.filter(t => !uploaded.has(t.key)).length;
}

// --- Sessions: persisted in the sessions table, so a restart (crash, NSSM
// redeploy, power loss) doesn't silently log everyone out. ---
// Deliberately long-lived: this is installed as a PWA and used for daily
// attendance, not signed into fresh each time like a banking app. 30 days idle
// means it stays open as long as the phone is used at least monthly; 90 days
// absolute means even someone who opens it every single day still logs in
// again roughly every 3 months — a backstop on how long a lost or
// stolen phone stays signed in even if it is never reported.
const SESSION_IDLE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // sliding: 30 days since last request
const SESSION_ABSOLUTE_TTL_MS = 90 * 24 * 60 * 60 * 1000; // hard cap: 90 days since login, regardless of activity
// (The one-time sweep of already-expired sessions runs in init(), above.)
async function createSession(user) {
  const token = crypto.randomBytes(24).toString('hex');
  const now = Date.now();
  await db.prepare(
    'INSERT INTO sessions (token, user_id, username, role, employee_id, created_at, last_activity_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
  ).run(token, user.id, user.username, user.role, user.employee_id, now, now);
  return token;
}
function parseCookies(req) {
  const header = req.headers.cookie;
  if (!header) return {};
  return Object.fromEntries(header.split(';').map(p => {
    const i = p.indexOf('=');
    return [p.slice(0, i).trim(), decodeURIComponent(p.slice(i + 1).trim())];
  }));
}
async function deleteSession(token) {
  await db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
}
function locationiqUrl(path) {
  return new URL(CONFIG.LOCATIONIQ_BASE_URL.replace(/\/$/, '') + path);
}
function formatDurationSeconds(sec) {
  if (sec == null) return '';
  const mins = Math.round(sec / 60);
  if (mins < 60) return mins + ' min' + (mins === 1 ? '' : 's');
  const h = Math.floor(mins / 60), m = mins % 60;
  return h + ' hr' + (h === 1 ? '' : 's') + (m ? ' ' + m + ' min' : '');
}

// --- LocationIQ: autocomplete, forward/reverse geocode, driving distance ---
// LocationIQ autocomplete returns an array of {display_name, lat, lon, ...} (or an
// {error} object when nothing matches). Each result already carries coordinates, so a
// picked suggestion needs no extra geocoding before the distance call.
function parseAutocomplete(data) {
  if (!Array.isArray(data)) return [];
  return data
    .map(r => ({ description: r.display_name, lat: r.lat, lon: r.lon }))
    .filter(x => x.description && x.lat != null && x.lon != null);
}
async function placesAutocomplete(input) {
  if (!CONFIG.LOCATIONIQ_API_KEY) throw new Error('Maps API key is not configured on the server.');
  const url = locationiqUrl('/autocomplete');
  url.searchParams.set('key', CONFIG.LOCATIONIQ_API_KEY);
  url.searchParams.set('q', input);
  url.searchParams.set('limit', '10');
  url.searchParams.set('dedupe', '1');
  if (CONFIG.PLACES_COUNTRY) url.searchParams.set('countrycodes', CONFIG.PLACES_COUNTRY);
  if (CONFIG.PLACES_VIEWBOX) { url.searchParams.set('viewbox', CONFIG.PLACES_VIEWBOX); url.searchParams.set('bounded', '1'); }
  let data;
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    data = await resp.json();
  } catch {
    throw new Error('Could not reach the maps service.');
  }
  return parseAutocomplete(data);
}

// Forward geocode: used when the user typed an address but didn't pick a suggestion, so
// we have no coordinates yet. Returns { lat, lon, display } or null.
function parseForwardGeocode(data) {
  if (!Array.isArray(data) || !data.length) return null;
  const r = data[0];
  if (r.lat == null || r.lon == null) return null;
  return { lat: r.lat, lon: r.lon, display: r.display_name || '' };
}
async function forwardGeocode(text) {
  if (!CONFIG.LOCATIONIQ_API_KEY) throw new Error('Maps API key is not configured on the server.');
  const url = locationiqUrl('/search');
  url.searchParams.set('key', CONFIG.LOCATIONIQ_API_KEY);
  url.searchParams.set('q', text);
  url.searchParams.set('format', 'json');
  url.searchParams.set('limit', '1');
  if (CONFIG.PLACES_COUNTRY) url.searchParams.set('countrycodes', CONFIG.PLACES_COUNTRY);
  if (CONFIG.PLACES_VIEWBOX) { url.searchParams.set('viewbox', CONFIG.PLACES_VIEWBOX); url.searchParams.set('bounded', '1'); }
  let data;
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    data = await resp.json();
  } catch {
    throw new Error('Could not reach the maps service.');
  }
  return parseForwardGeocode(data);
}

// Reverse geocode "lat,lon" into a readable address. Returns '' on any failure — callers
// must never let a geocoding hiccup block the punch itself.
function parseReverseGeocode(data) {
  if (!data || data.error) return '';
  return data.display_name || '';
}
async function reverseGeocode(lat, lon) {
  if (!CONFIG.LOCATIONIQ_API_KEY) return '';
  const url = locationiqUrl('/reverse');
  url.searchParams.set('key', CONFIG.LOCATIONIQ_API_KEY);
  url.searchParams.set('lat', lat);
  url.searchParams.set('lon', lon);
  url.searchParams.set('format', 'json');
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
    return parseReverseGeocode(await resp.json());
  } catch { return ''; }
}

// Road route through every stop of a field trip via LocationIQ Directions (OSRM), in one
// call. The URL takes lon,lat order. Each leg in the response is the road distance from
// one point to the next, which is what each stop shows and what the total adds up.
async function roadRouteByCoords(points) {
  if (!CONFIG.LOCATIONIQ_API_KEY) throw new Error('Maps API key is not configured on the server.');
  const url = locationiqUrl('/directions/driving/' + directionsCoords(points));
  url.searchParams.set('key', CONFIG.LOCATIONIQ_API_KEY);
  url.searchParams.set('overview', 'false');
  let data;
  try {
    const resp = await fetch(url, { signal: AbortSignal.timeout(10000) });
    data = await resp.json();
  } catch {
    throw new Error('Could not reach the maps service — check the server\'s internet connection.');
  }
  return parseRouteLegs(data, points.length);
}

function tripError(message, status) { const e = new Error(message); e.status = status; return e; }

// Resolves { stops: [{ address, lat?, lon? }], round_trip } to the road route through them.
// A picked suggestion supplies its coordinates; a typed address is geocoded here and the
// match LocationIQ chose comes back as that stop's address, so the employee sees it
// before submitting. Throws Error (with .status) on bad input / no match / no route.
//
// Coordinates arrive from the browser, and the distance they produce is what the trip
// pays, so they are only used where they land inside the area addresses are bounded to
// (stopNeedsGeocode); anything else is re-derived from the stop's own address. The
// address an approver reads therefore always matches the points that were measured.
async function resolveTripRoute(body) {
  const cleaned = cleanStops(body && body.stops, CONFIG.FIELD_TRIP_MAX_STOPS);
  if (cleaned.error) throw tripError(cleaned.error, 400);
  const box = parseViewbox(CONFIG.PLACES_VIEWBOX);
  const stops = [];
  for (const s of cleaned.stops) {
    if (!stopNeedsGeocode(s, box)) { stops.push(s); continue; }
    const found = await forwardGeocode(s.address);
    if (!found) throw tripError(`Could not find "${s.address}". Pick a suggestion from the list.`, 422);
    stops.push({ address: found.display || s.address, lat: Number(found.lat), lon: Number(found.lon), geocoded: true });
  }
  const roundTrip = !!(body && (body.round_trip === true || body.round_trip === 1 || body.round_trip === '1' || body.round_trip === 'true'));
  const route = await roadRouteByCoords(routePoints(stops, roundTrip));
  const legs = stops.map((s, i) => ({ address: s.address, lat: s.lat, lon: s.lon, km: i === 0 ? 0 : route.legsKm[i - 1], geocoded: !!s.geocoded }));
  const returnKm = roundTrip ? route.legsKm[route.legsKm.length - 1] : null;
  const ratePerKm = CONFIG.FIELD_TRIP_RATE_PER_KM || 0;
  return {
    stops: legs, roundTrip, returnKm,
    distanceKm: route.distanceKm,
    durationText: formatDurationSeconds(route.durationSec),
    ratePerKm, amount: reimbursement(route.distanceKm, ratePerKm),
  };
}

async function getSessionUser(req) {
  const token = parseCookies(req).session;
  if (!token) return null;
  const row = await db.prepare('SELECT * FROM sessions WHERE token = ?').get(token);
  if (!row) return null;
  const userRow = await db.prepare('SELECT language, onboarding_seen_version, language_set, (SELECT confirmed_email FROM employees WHERE id = users.employee_id) AS confirmed_email FROM users WHERE id = ?').get(row.user_id);
  // Checked on every request, so a login stops the moment the last working day is over.
  if (row.employee_id && hasLeft(await getEmployee(row.employee_id), todayStr())) {
    await deleteSession(token);
    return null;
  }
  const session = {
    userId: row.user_id, username: row.username, role: row.role, employeeId: row.employee_id,
    createdAt: row.created_at, lastActivityAt: row.last_activity_at,
    language: (userRow && userRow.language) || 'en',
    onboardingSeenVersion: (userRow && userRow.onboarding_seen_version) || 0,
    languageSet: !!(userRow && userRow.language_set),
    emailSetupShown: !!row.email_setup_shown,
    confirmedEmail: (userRow && userRow.confirmed_email) || '',
  };
  const now = Date.now();
  if (now - session.createdAt > SESSION_ABSOLUTE_TTL_MS || now - session.lastActivityAt > SESSION_IDLE_TTL_MS) {
    await deleteSession(token); // expired — never resurrect, force a fresh login
    return null;
  }
  session.lastActivityAt = now; // sliding window: any authenticated request extends the idle timer
  await db.prepare('UPDATE sessions SET last_activity_at = ? WHERE token = ?').run(now, token);
  const ctx = requestContext.getStore();
  if (ctx) ctx.user = session;
  return session;
}

// Sign-in events, before there is a session. A failed attempt records whose account was
// targeted — but only when the typed username actually matches one.
//
// The raw text from the username box is never stored. People put their password in that
// box: a mis-focus, or a password manager filling the wrong field. This log is permanent
// by design ("nothing is ever deleted"), readable by every admin and manager, and
// exported to CSV, so a password that lands in it cannot be taken back out. Trying to
// tell a password from a username by its shape doesn't work either — an API key and an
// employee id are both just short printable strings. Matching against the users table is
// --- Read-only JSON API (/api/employees, /api/attendance) ---
// These two predate the login system and were open to the public internet until
// 2026-11-12: /api/employees answered SELECT * for every employee (including the
// biometric device_pin, mobile and email) and /api/attendance would then compute any
// of those people's day for any date. Nothing in this repo or the CRM calls either
// one, and neither is documented, so the fix is the same two trust levels /api/punch
// already uses rather than deleting them: a machine with the punch API key, or a
// logged-in session. An employee session is confined to its own record, matching how
// every page in here already treats a logged-in employee.
//
// device_pin is deliberately not in the field list. It is the credential the device
// authenticates a person by, so it belongs only to /admin/device-pins, never in a
// JSON payload — see API_EMPLOYEE_FIELDS.
const API_EMPLOYEE_FIELDS = 'id, name, shift_start, shift_end, shift_custom, onsite_enabled, date_joined, role, designation, reports_to, branch, mobile, email';

// null means "no read at all" (401). { all: true } is every employee; { employeeId }
// is that one only. Kept separate from the route so it can be unit-tested.
function apiReadScope({ authorizedViaApiKey = false, user = null } = {}) {
  if (authorizedViaApiKey) return { all: true };
  if (!user) return null;
  if (isManagementRole(user)) return { all: true };
  if (user.employeeId) return { employeeId: user.employeeId };
  return null;
}

// Same key and header as /api/punch: one shared secret for the device side of this
// gateway. A request carrying it is never looked up as a session.
async function apiReadAuth(req) {
  const authorizedViaApiKey = req.headers['x-api-key'] === CONFIG.PUNCH_API_KEY;
  return { authorizedViaApiKey, user: authorizedViaApiKey ? null : await getSessionUser(req) };
}

// the only test that can't be fooled, and a miss tells us all we need: someone tried an
// account that doesn't exist. The IP, device and time are still recorded, so a real
// intrusion attempt stays just as visible.
function safeLoginUsername(username, account) {
  return account ? account.username : '';
}
async function logLoginEvent(action, username, account) {
  if (account === undefined) account = await db.prepare('SELECT * FROM users WHERE username = ?').get(username || '');
  const safe = safeLoginUsername(username, account);
  await logActivity(action, account ? account.employee_id : null,
    action === 'login' ? '' : (safe ? `Username entered: ${safe}` : 'No such username (what was typed is not recorded)'),
    { actorUsername: safe || '(unknown)', actorRole: account ? account.role : '' });
}

// Every route handler lives in here, unchanged. The wrapper below catches whatever
// this throws or rejects so one bad request can never take down the whole process.
async function handleRequest(req, res) {
  const parsed = new URL(req.url, `http://${req.headers.host}`);

  // POST /api/punch  { employee_id, timestamp?, direction?, source? }
  // This is the endpoint the biometric device (or its middleware) calls per punch.
  if (parsed.pathname === '/api/punch' && req.method === 'POST') {
    // Two trust levels call this endpoint: the biometric device (API key, source
    // defaults to 'biometric') and a logged-in employee's or manager's own browser
    // session (the Punch button) — session auth is restricted below to the caller's own
    // employee_id and a located punch, which the server marks office or remote.
    const apiKey = req.headers['x-api-key'];
    const authorizedViaApiKey = apiKey === CONFIG.PUNCH_API_KEY;
    const sessionUser = authorizedViaApiKey ? null : await getSessionUser(req);
    // Any logged-in account linked to an employee record can punch for itself:
    // employees, and managers (who are registered as employees too).
    const authorizedViaSession = !authorizedViaApiKey && !!sessionUser && !!sessionUser.employeeId;
    if (!authorizedViaApiKey && !authorizedViaSession) {
      logSecurityEvent('punch_auth_failed', { ip: getClientIp(req), hadApiKeyHeader: !!apiKey, hadSession: !!sessionUser });
      return sendJson(res, 401, { error: 'Unauthorized' });
    }

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err && err.statusCode === 413) return sendJson(res, 413, { error: 'Request body too large' });
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
    const { employee_id, timestamp, direction, source, location, marked_by } = body;
    if (!employee_id) return sendJson(res, 400, { error: 'employee_id is required' });

    // Settle what this punch *is* once, before anything is checked against it. A
    // missing field used to fall back differently in different checks here, so
    // omitting it skipped the location check and was then stored as 'biometric' —
    // the most trusted source there is.
    let punchSource = source || (authorizedViaSession ? 'remote' : 'biometric');

    if (authorizedViaSession) {
      if (employee_id !== sessionUser.employeeId) {
        logSecurityEvent('punch_auth_failed', { ip: getClientIp(req), reason: 'session employee_id mismatch', sessionEmployeeId: sessionUser.employeeId, requestedEmployeeId: employee_id });
        return sendJson(res, 403, { error: 'You can only punch your own attendance.' });
      }
      if (!LOCATED_PUNCH_SOURCES.includes(punchSource)) {
        return sendJson(res, 403, { error: 'Only office or remote punches are allowed from a logged-in session.' });
      }
      // The Punch button records "now", decided here. Accepting a time (or a direction,
      // or who marked it) from the browser would let anyone backdate or reshape their
      // own attendance by editing the request; the button never sends these.
      if (timestamp !== undefined || direction !== undefined || marked_by !== undefined) {
        logSecurityEvent('punch_field_rejected', { ip: getClientIp(req), employeeId: sessionUser.employeeId, timestamp: timestamp !== undefined, direction: direction !== undefined, markedBy: marked_by !== undefined });
        return sendJson(res, 400, { error: "A punch from the app is always recorded at the current time." });
      }
    } else {
      // The device (or its middleware) sends its own punch times, e.g. when catching up
      // after an outage. Malformed ones would be stored as-is and break day matching.
      if (timestamp !== undefined && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(timestamp))) {
        return sendJson(res, 400, { error: 'timestamp must be "YYYY-MM-DD HH:MM:SS"' });
      }
      if (direction !== undefined && !['in', 'out'].includes(direction)) {
        return sendJson(res, 400, { error: 'direction must be "in" or "out"' });
      }
    }

    const employee = await getEmployee(employee_id);
    if (!employee) return sendJson(res, 404, { error: `Unknown employee_id: ${employee_id}` });

    // A dashboard loaded before the office became a GPS radius tries a location-less
    // 'wifi' punch first; this answer makes it fall back to sending the location.
    if (punchSource === 'wifi' && !location) {
      return sendJson(res, 409, { error: 'Your location is needed to punch.', code: 'not_on_office_wifi' });
    }
    // A Punch-button punch must carry the phone's real coordinates — a typed-in place
    // name can't be verified — and where they fall decides the branch, and so office
    // or remote. The client's own claim is never trusted for that. At a branch that
    // isn't the employee's own it's remote and flagged as a deviation for a manager.
    let coords = null;
    let punchBranch = '';
    let deviation = false;
    if (LOCATED_PUNCH_SOURCES.includes(punchSource)) {
      coords = parseLatLng(location);
      if (!coords) {
        return sendJson(res, 400, { error: "Punching needs your phone's location. Allow location access and try again." });
      }
      const branch = branchAtPoint(coords, employee.branch);
      punchBranch = branch ? branch.name : '';
      deviation = isBranchDeviation(employee.branch, punchBranch);
      punchSource = branch && !deviation ? 'office' : 'remote';
    } else if (punchSource === 'biometric' && deviceBranch()) {
      punchBranch = deviceBranch().name;
      deviation = isBranchDeviation(employee.branch, punchBranch);
    }

    const ts = timestamp || formatTimestamp(new Date());
    const dir = direction || await inferPunchDirection(employee_id, ts);
    // Turn a remote punch's "lat,lng" into a readable address so a manager sees a place,
    // not coordinates. Best-effort: never blocks the punch. A punch at a branch shows the
    // branch name instead, and keeps its coordinates so the decision can be checked.
    const locationAddress = coords && !punchBranch ? await reverseGeocode(coords.lat, coords.lng) : '';
    const inserted = await recordPunch(employee_id, ts, dir, punchSource, '', coords ? location.trim() : '', marked_by || '', locationAddress, punchBranch, deviation);

    const dayStatus = await computeDayStatus(employee_id, ts.split(' ')[0]);
    return sendJson(res, 200, { employee_id, name: employee.name, direction: dir, timestamp: ts, dayStatus, duplicate: !inserted });
  }

  // POST /api/break  { employee_id }
  // Self-service break toggle for a logged-in employee: pauses/resumes their work-hours
  // clock. Only makes sense while a punch-in is open, so it's rejected otherwise.
  if (parsed.pathname === '/api/break' && req.method === 'POST') {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser || sessionUser.role !== 'employee') {
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      if (err && err.statusCode === 413) return sendJson(res, 413, { error: 'Request body too large' });
      return sendJson(res, 400, { error: 'Invalid JSON body' });
    }
    const { employee_id } = body;
    if (!employee_id) return sendJson(res, 400, { error: 'employee_id is required' });
    if (employee_id !== sessionUser.employeeId) {
      return sendJson(res, 403, { error: 'You can only manage your own breaks.' });
    }
    const employee = await getEmployee(employee_id);
    if (!employee) return sendJson(res, 404, { error: `Unknown employee_id: ${employee_id}` });

    const today = todayStr();
    const currentStatus = await computeDayStatus(employee_id, today);
    if (currentStatus.status !== 'Active') {
      return sendJson(res, 403, { error: 'You can only take a break while punched in.' });
    }

    const now = formatTimestamp(new Date());
    if (currentStatus.onBreak) {
      await db.prepare('UPDATE breaks SET end_ts = ? WHERE employee_id = ? AND end_ts IS NULL').run(now, employee_id);
      await logActivity('break_end', employee_id);
    } else {
      await db.prepare('INSERT INTO breaks (employee_id, start_ts) VALUES (?, ?)').run(employee_id, now);
      await logActivity('break_start', employee_id);
    }
    const dayStatus = await computeDayStatus(employee_id, today);
    return sendJson(res, 200, { employee_id, onBreak: dayStatus.onBreak, timestamp: now, dayStatus });
  }

  // GET /api/places/autocomplete?q= — type-ahead address suggestions (each carries lat/lon).
  if (parsed.pathname === '/api/places/autocomplete' && req.method === 'GET') {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) return sendJson(res, 401, { error: 'Unauthorized' });
    const q = (parsed.searchParams.get('q') || '').trim();
    if (q.length < 3) return sendJson(res, 200, { suggestions: [] });
    try {
      return sendJson(res, 200, { suggestions: await placesAutocomplete(q) });
    } catch (e) {
      return sendJson(res, 502, { error: e.message || 'Autocomplete failed.' });
    }
  }

  // POST /api/field-trip/distance { stops: [{ address, lat?, lon? }], round_trip } — the
  // road route through every stop, each leg's km, and the amount at today's rate. A
  // picked suggestion supplies its coords; a typed address is geocoded first. The key
  // stays server-side.
  if (parsed.pathname === '/api/field-trip/distance' && req.method === 'POST') {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser) return sendJson(res, 401, { error: 'Unauthorized' });
    let body;
    try { body = await readJsonBody(req); } catch (err) { if (err && err.statusCode === 413) return sendJson(res, 413, { error: 'Request body too large' }); return sendJson(res, 400, { error: 'Invalid JSON body' }); }
    try {
      return sendJson(res, 200, await resolveTripRoute(body));
    } catch (e) {
      return sendJson(res, e.status || 502, { error: e.message || 'Could not calculate distance.' });
    }
  }

  // POST /api/field-trip/record { date, stops, round_trip, reason, photos: [{ filename,
  // content_type, data_base64 }] } — recomputes the route server-side (whatever distance
  // the browser showed is ignored), freezes today's rate and the amount on the trip, and
  // saves it with its photos for the manager to approve.
  if (parsed.pathname === '/api/field-trip/record' && req.method === 'POST') {
    const sessionUser = await getSessionUser(req);
    if (!sessionUser || !sessionUser.employeeId) return sendJson(res, 401, { error: 'Only an employee can record a field trip.' });
    let body;
    try { body = await readFieldTripBody(req); } catch (err) { if (err && err.statusCode === 413) return sendJson(res, 413, { error: 'The photos are too large together. Remove one and try again.' }); return sendJson(res, 400, { error: 'Invalid JSON body' }); }
    const reason = cleanNote(body && body.reason);
    if (reason.error) return sendJson(res, 400, { error: t(langOf(sessionUser), reason.error === 'notes.err_too_long' ? 'notes.err_too_long' : 'notes.err_reason_required', { max: NOTE_MAX_LENGTH }) });
    const now = formatTimestamp(new Date());
    const date = cleanTripDate(body && body.date, now.split(' ')[0]);
    if (date.error) return sendJson(res, 400, { error: date.error });
    const photos = cleanPhotos(body && body.photos, { required: CONFIG.FIELD_TRIP_PHOTO_REQUIRED === 'on' });
    if (photos.error) return sendJson(res, 400, { error: photos.error });
    let r;
    try {
      r = await resolveTripRoute(body);
    } catch (e) {
      return sendJson(res, e.status || 502, { error: e.message || 'Could not record the trip.' });
    }
    const stored = r.stops.map(s => ({ address: s.address, lat: s.lat, lon: s.lon, km: s.km }));
    const first = stored[0].address, last = r.roundTrip ? stored[0].address : stored[stored.length - 1].address;
    const inserted = await db.prepare(
      `INSERT INTO field_trips (employee_id, date, recorded_at, from_address, to_address, distance_km, reason, stops, round_trip, rate_per_km, amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(sessionUser.employeeId, date.value, now, first, last, r.distanceKm, reason.value, JSON.stringify(stored), r.roundTrip ? 1 : 0, r.ratePerKm || null, r.amount);
    const tripId = inserted.lastInsertRowid;
    if (photos.photos.length) {
      try {
        await db.batch(photos.photos.map(ph => ({
          sql: 'INSERT INTO field_trip_photos (trip_id, employee_id, filename, content_type, size_bytes, data, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
          args: [tripId, sessionUser.employeeId, ph.filename, ph.contentType, ph.data.length, ph.data, now],
        })));
      } catch {
        // A trip without the photos it was submitted with would mislead the approver.
        await db.prepare('DELETE FROM field_trips WHERE id = ?').run(tripId);
        return sendJson(res, 502, { error: 'Could not save the photos. Try again.' });
      }
    }
    const amountText = r.amount !== null ? ` · ${formatInr(r.amount)}` : '';
    startRequestAlert('field_trips', tripId);
    await logActivity('field_trip', sessionUser.employeeId, `${stored.map(s => s.address.split(',')[0]).join(' → ')}${r.roundTrip ? ' → back' : ''}, ${r.distanceKm} km${amountText} · ${reason.value}`);
    return sendJson(res, 200, { recorded: true, id: tripId, ...r });
  }

  // --- ZKTeco ADMS push protocol (K40 Pro biometric device) ---
  // Configure the device's Menu > Comm > ADMS > Server URL/Port to point here; it
  // pushes attendance logs on its own schedule. These routes speak the device's
  // native protocol and translate each record into the same punches table
  // /api/punch uses, via the employees.device_pin mapping (see /admin/device-pins).
  if (parsed.pathname.startsWith('/iclock/')) {
    const sn = parsed.searchParams.get('SN') || '';
    // Fails closed: no configured serial means no device is connected yet, so every
    // push is rejected. See the ZK_DEVICE_SN setting.
    if (!CONFIG.ZK_DEVICE_SN || sn !== CONFIG.ZK_DEVICE_SN) {
      logSecurityEvent('adms_auth_failed', { ip: getClientIp(req), path: parsed.pathname, sn });
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      return res.end('unauthorized device');
    }
    await recordDeviceContact(sn);

    // Handshake: the device asks what to do on connect. Limit it to pushing
    // attendance logs only (no user/fingerprint sync) and keep it in plain batch
    // push mode — Realtime=1 puts some firmwares into a streaming mode this
    // adapter doesn't implement, so leave it off.
    if (parsed.pathname === '/iclock/cdata' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end([
        `GET OPTION FROM: ${sn}`,
        'Stamp=9999',
        'OpStamp=9999',
        'ErrorDelay=60',
        `Delay=${DEVICE_POLL_SECONDS}`,
        'TransTables=ATTLOG',
        'Realtime=0',
        'Encrypt=0',
      ].join('\n'));
    }

    // Attendance log upload: plain text, one record per line, tab-separated
    // "<device PIN>\t<YYYY-MM-DD HH:MM:SS>\t...". Status/verify-method fields are
    // ignored — same in/out inference /api/punch falls back to when unspecified.
    if (parsed.pathname === '/iclock/cdata' && req.method === 'POST') {
      const table = parsed.searchParams.get('table') || '';
      const text = await readTextBody(req);
      let ingested = 0;
      let duplicates = 0;
      if (table === 'ATTLOG') {
        const counts = await ingestAttlogText(sn, text);
        ingested = counts.ingested;
        duplicates = counts.received - counts.ingested;
      }
      if (ingested > 0) console.log(`[adms] ingested ${ingested} punch(es) from device ${sn}`);
      // The device resends its unacknowledged log on every retry, so a batch
      // showing up again in full (all duplicates) is normal, not an error.
      if (duplicates > 0) console.log(`[adms] skipped ${duplicates} duplicate punch(es) from device ${sn}`);
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('OK');
    }

    // Command polling: hands the device the oldest queued re-sync, if any. With nothing
    // to send, this is also where an auto-checkout held during an outage resumes.
    if (parsed.pathname === '/iclock/getrequest' && req.method === 'GET') {
      const command = await db.prepare("SELECT * FROM device_commands WHERE sn = ? AND status = 'queued' ORDER BY id ASC LIMIT 1").get(sn);
      if (command) {
        const claimed = await db.prepare("UPDATE device_commands SET status = 'sent', sent_at = ? WHERE id = ? AND status = 'queued'")
          .run(formatTimestamp(new Date()), command.id);
        if (claimed.changes) {
          console.log(`[adms] sent command #${command.id} to device ${sn}: ${command.command}`);
          res.writeHead(200, { 'Content-Type': 'text/plain' });
          return res.end(`C:${command.id}:${command.command}`);
        }
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('OK');
    }

    // The device's answer to a command ("ID=12&Return=0&CMD=DATA" per line).
    if (parsed.pathname === '/iclock/devicecmd' && req.method === 'POST') {
      const acks = parseDeviceCmdAcks(await readTextBody(req));
      for (const ack of acks) {
        await db.prepare("UPDATE device_commands SET status = ?, return_code = ?, done_at = ? WHERE id = ? AND sn = ? AND status IN ('queued', 'sent')")
          .run(ack.ok ? 'done' : 'failed', ack.returnCode, formatTimestamp(new Date()), ack.id, sn);
        console.log(`[adms] device ${sn} answered command #${ack.id}: Return=${ack.returnCode}`);
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('OK');
    }

    // Newer firmwares send a re-sync's records here instead of /iclock/cdata.
    if (parsed.pathname === '/iclock/querydata' && req.method === 'POST') {
      const text = await readTextBody(req);
      const tableName = (parsed.searchParams.get('tablename') || parsed.searchParams.get('table') || '').toUpperCase();
      if (tableName === 'ATTLOG' || tableName === 'TRANSACTION') {
        const cmdId = Number(parsed.searchParams.get('cmdid')) || null;
        const { received, ingested } = await ingestAttlogText(sn, text, cmdId);
        console.log(`[adms] querydata from device ${sn}: ${received} record(s), ${ingested} new`);
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('OK');
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    return res.end('not found');
  }

  if (parsed.pathname === '/api/employees' && req.method === 'GET') {
    const scope = apiReadScope(await apiReadAuth(req));
    if (!scope) {
      logSecurityEvent('api_read_auth_failed', { ip: getClientIp(req), path: parsed.pathname });
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const rows = scope.all
      ? await db.prepare(`SELECT ${API_EMPLOYEE_FIELDS} FROM employees WHERE last_day IS NULL OR (last_day >= ? AND login_stopped = 0)`).all(todayStr())
      : await db.prepare(`SELECT ${API_EMPLOYEE_FIELDS} FROM employees WHERE id = ?`).all(scope.employeeId);
    return sendJson(res, 200, rows);
  }

  // GET /api/attendance?employee_id=EMP-001&date=2026-07-28
  if (parsed.pathname === '/api/attendance' && req.method === 'GET') {
    const scope = apiReadScope(await apiReadAuth(req));
    if (!scope) {
      logSecurityEvent('api_read_auth_failed', { ip: getClientIp(req), path: parsed.pathname });
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const employee_id = parsed.searchParams.get('employee_id') || (scope.all ? '' : scope.employeeId);
    const date = parsed.searchParams.get('date');
    if (!employee_id) return sendJson(res, 400, { error: 'employee_id is required' });
    // 404, not 403: an employee asking about a colleague learns nothing about whether
    // that id exists, which is the same answer they get for a typo.
    if (!scope.all && employee_id !== scope.employeeId) {
      logSecurityEvent('api_read_scope_denied', { ip: getClientIp(req), path: parsed.pathname });
      return sendJson(res, 404, { error: `Unknown employee_id: ${employee_id}` });
    }
    const status = await computeDayStatus(employee_id, date || todayStr());
    if (!status) return sendJson(res, 404, { error: `Unknown employee_id: ${employee_id}` });
    return sendJson(res, 200, status);
  }

  if (parsed.pathname === '/health') {
    return sendJson(res, 200, { ok: true });
  }

  // Auto punch-out endpoint for Vercel Cron (daily safety runs; the outside
  // every-5-minute schedule gives it its real timing, see /internal/punchin-reminder). In standalone
  // mode a setInterval handles this instead; here Cron POSTs/GETs this path with an
  // "Authorization: Bearer <CRON_SECRET>" header. Rejects anything without the secret
  // so it can't be triggered by the public internet.
  if (parsed.pathname === '/internal/auto-checkout') {
    const expected = process.env.CRON_SECRET;
    const provided = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
    if (!expected || provided !== expected) {
      logSecurityEvent('cron_auth_failed', { ip: getClientIp(req) });
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const result = await runScheduledAutoCheckout();
    // Same daily schedule deletes medical certificate images past the retention period.
    let certificatesDeleted;
    try { certificatesDeleted = await runCertificateRetention(); } catch (err) {
      console.error('certificate retention sweep failed:', err.message);
      certificatesDeleted = 'failed';
    }
    return sendJson(res, 200, { ok: true, ran: 'auto-checkout', ...result, certificatesDeleted });
  }

  // Daily report emails for Vercel Cron: ?kind=morning (10:00 IST) or evening (19:00 IST).
  // Same CRON_SECRET guard as the auto-checkout above.
  if (parsed.pathname === '/internal/daily-report' || parsed.pathname.startsWith('/internal/daily-report/')) {
    const expected = process.env.CRON_SECRET;
    const provided = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
    if (!expected || provided !== expected) {
      logSecurityEvent('cron_auth_failed', { ip: getClientIp(req) });
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    const kind = reportKindFromPath(parsed.pathname, parsed.searchParams.get('kind'));
    if (!kind) return sendJson(res, 400, { error: 'kind must be morning or evening' });
    try {
      const outcome = await runDailyReport(kind);
      return sendJson(res, 200, { ok: true, ran: `daily-report:${kind}`, outcome });
    } catch (err) {
      console.error(`daily ${kind} report failed:`, err.message);
      return sendJson(res, 502, { ok: false, error: 'Report email failed' });
    }
  }

  // Called every 5 minutes by the CRM's cron (/api/cron/attendance-punchin-reminder;
  // Vercel Hobby cron can't run that often). It used to send punch-in reminder emails
  // too; those were removed, so it now only runs the auto punch-out. Same CRON_SECRET
  // guard as above.
  if (parsed.pathname === '/internal/punchin-reminder') {
    const expected = process.env.CRON_SECRET;
    const provided = (req.headers['authorization'] || '').replace(/^Bearer\s+/i, '');
    if (!expected || provided !== expected) {
      logSecurityEvent('cron_auth_failed', { ip: getClientIp(req) });
      return sendJson(res, 401, { error: 'Unauthorized' });
    }
    // This schedule gives auto punch-outs their timing: each person's is due 15
    // minutes after their own shift end.
    let autoCheckout;
    try {
      autoCheckout = await runScheduledAutoCheckout();
    } catch (err) {
      console.error('auto punch-out failed:', err.message);
      autoCheckout = { outcome: 'failed' };
    }
    return sendJson(res, 200, { ok: true, ran: 'punchin-reminder', reminders: 'removed', autoCheckout });
  }

  // PWA static assets — unauthenticated on purpose: the browser fetches these
  // (manifest, service worker, icons) as part of install/registration, which can
  // happen from the login screen before any session exists.
  if (parsed.pathname === '/manifest.json' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/manifest+json; charset=utf-8' });
    return res.end(JSON.stringify(MANIFEST));
  }
  if (parsed.pathname === '/sw.js' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Service-Worker-Allowed': '/' });
    return res.end(SERVICE_WORKER_JS);
  }
  if (parsed.pathname === '/offline.html' && req.method === 'GET') {
    return sendHtml(res, OFFLINE_HTML);
  }
  if (parsed.pathname.startsWith('/icons/') && req.method === 'GET') {
    const file = parsed.pathname.slice('/icons/'.length);
    if (Object.hasOwn(ICON_FILES, file)) {
      res.writeHead(200, { 'Content-Type': ICON_FILES[file], 'Cache-Control': 'public, max-age=86400' });
      return res.end(iconBuffers[file]);
    }
    res.writeHead(404);
    return res.end();
  }

  // Vercel serves these from public/ without reaching this function; this is for running locally.
  if (parsed.pathname.startsWith(PDFJS_PATH) && req.method === 'GET') {
    const file = parsed.pathname.slice(PDFJS_PATH.length);
    if (!PDFJS_FILES.includes(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'public, max-age=86400' });
    return res.end(fs.readFileSync(path.join(__dirname, 'public', PDFJS_PATH, file)));
  }

  const pageLang = chosenLang(req, parsed) || 'en';
  if (parsed.pathname === '/login' && req.method === 'GET') {
    rememberLang(res, parsed);
    return sendHtml(res, renderLogin(null, { lang: pageLang }));
  }

  // Must be the caller's IP, not the socket's. On Vercel every request arrives from the
  // platform's own proxy, so req.socket.remoteAddress is the same value for everyone,
  // which would make every per-network limit below one limit shared by the whole internet.
  const loginIp = getClientIp(req) || 'unknown';
  const startSession = async (account) => {
    await logLoginEvent('login', account.username, account);
    const token = await createSession(account);
    res.writeHead(302, {
      'Set-Cookie': [
        `session=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${Math.floor(SESSION_ABSOLUTE_TTL_MS / 1000)}`,
        'login_req=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0',
        'login_id=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0',
      ],
      Location: usesPassword(account) && account.must_change_password ? '/change-password' : '/',
    });
    return res.end();
  };

  // The ID goes in a cookie rather than the URL, which ends up in request logs. login_req
  // lasts as long as a verification link, so a request made here is still known to be ours.
  const rememberLogin = (username, requestToken) => res.setHeader('Set-Cookie', [`login_req=${requestToken}`, `login_id=${encodeURIComponent(username)}`]
    .map(c => `${c}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${LOGIN_CODES.VERIFY_LINK_TTL_MS / 1000}`));
  const showLoginStatus = async (found, requestToken, options = {}) => {
    const again = (key) => sendHtml(res, renderLogin(t(pageLang, key, { id: found.username }), { lang: pageLang, username: found.username }));
    // A code from a manager still works, so that way in stays open.
    if (found.step === 'limited') return sendHtml(res, renderLoginCode(pageLang, found.username, { error: t(pageLang, 'auth.error_lookups') }));
    if (found.step === 'unknown') return again('auth.error_unknown_id');
    if (found.step === 'closed') return again('auth.error_closed');
    if (found.step === 'verified') return sendHtml(res, renderLogin(null, { lang: pageLang, username: found.username }));
    const langCookie = res.getHeader('Set-Cookie');
    rememberLogin(found.username, requestToken);
    if (langCookie) res.setHeader('Set-Cookie', [].concat(langCookie, res.getHeader('Set-Cookie')));
    const sentAt = found.step === 'verify' ? await verifyLinkSentAt(found.account.id, found.employee.email) : null;
    return sendHtml(res, renderLoginStatus(pageLang, found, { ...options, sentAt }));
  };

  if (parsed.pathname === '/login' && req.method === 'POST') {
    const form = await readFormBody(req);
    const username = (form.username || '').trim().slice(0, 60);
    if (!username) return sendHtml(res, renderLogin(t(pageLang, 'auth.error_id'), { lang: pageLang }));

    if (form.password !== undefined) {
      if (await isLoginRateLimited(username, loginIp)) {
        logSecurityEvent('login_rate_limited', { username, ip: loginIp });
        await logLoginEvent('login_blocked', username);
        return sendHtml(res, renderPasswordLogin(pageLang, username, t(pageLang, 'auth.error_rate')));
      }
      const account = await accountByUsername(username);
      const ok = usesPassword(account) && verifyPassword(form.password, account.password_hash);
      await recordLoginAttempt(username, loginIp, ok);
      if (ok) return startSession(account);
      logSecurityEvent('login_failed', { username, ip: loginIp });
      await logLoginEvent('login_failed', username, account);
      return sendHtml(res, renderPasswordLogin(pageLang, username, t(pageLang, 'auth.error_login')));
    }
    // Before the lookup limit, or a busy office network would lock the main admin out.
    if (usesPassword(await accountByUsername(username))) return sendHtml(res, renderPasswordLogin(pageLang, username));
    const requestToken = parseCookies(req).login_req || LOGIN_CODES.generateRequestToken();
    const found = await lookUpLogin(username, loginIp, requestToken);
    if (found.step === 'verified') {
      const problem = await requestLoginCode(found.account, found.employee, loginIp, requestToken);
      rememberLogin(found.username, requestToken);
      if (!problem) { res.writeHead(302, { Location: '/login/code' }); return res.end(); }
      if (problem === 'auth.failed_heading') return sendHtml(res, renderLoginCode(pageLang, found.username, { failedTo: found.employee.confirmed_email }));
      const sentTo = await hasLiveEmailCode(found.username, requestToken) ? found.employee.confirmed_email : '';
      return sendHtml(res, renderLoginCode(pageLang, found.username, { sentTo, error: t(pageLang, problem) }));
    }
    return showLoginStatus(found, requestToken, { notice: form.check ? 'not_yet' : '' });
  }

  // Which step is holding this ID up, for a refresh or a change of language.
  if (parsed.pathname === '/login/status' && req.method === 'GET') {
    const { login_id: username, login_req: requestToken } = parseCookies(req);
    if (!username || !requestToken) { res.writeHead(302, { Location: '/login' }); return res.end(); }
    rememberLang(res, parsed);
    const found = await lookUpLogin(username.slice(0, 60), loginIp, requestToken);
    if (found.step === 'verified') { res.writeHead(302, { Location: '/login' }); return res.end(); }
    return showLoginStatus(found, requestToken, { change: parsed.searchParams.get('change') === '1' });
  }

  // Asking for the verification email (again), to the address a manager put on file or the
  // one this browser asked to use.
  if (parsed.pathname === '/login/verify-email' && req.method === 'POST') {
    const username = ((await readFormBody(req)).username || '').trim().slice(0, 60);
    const requestToken = parseCookies(req).login_req || LOGIN_CODES.generateRequestToken();
    const found = await lookUpLogin(username, loginIp, requestToken);
    if (found.step !== 'verify' && found.step !== 'verify_own') return showLoginStatus(found, requestToken);
    const own = found.step === 'verify_own';
    const problem = await sendVerifyLink(req, {
      account: found.account, employee: found.employee, email: own ? found.own.email : found.employee.email, own,
      request: { ip: loginIp, token: requestToken }, lang: pageLang,
    });
    return showLoginStatus(found, requestToken, problem ? { error: t(pageLang, problem) } : { notice: 'sent' });
  }

  // Someone with no usable address on file types one. Anyone could be typing, so it does
  // nothing until it is verified and then approved by a manager.
  if (parsed.pathname === '/login/add-email' && req.method === 'POST') {
    const form = await readFormBody(req);
    const email = (form.email || '').trim().toLowerCase();
    const requestToken = parseCookies(req).login_req || LOGIN_CODES.generateRequestToken();
    const found = await lookUpLogin((form.username || '').trim().slice(0, 60), loginIp, requestToken);
    if (found.step !== 'add' && found.step !== 'verify_own') return showLoginStatus(found, requestToken);
    const refuse = (key) => showLoginStatus(found, requestToken, { error: t(pageLang, key), typed: email, change: true });
    if (!isValidEmail(email) || email.length > 200) return refuse('auth.error_email');
    const problem = await sendVerifyLink(req, { account: found.account, employee: found.employee, email, own: true, request: { ip: loginIp, token: requestToken }, lang: pageLang });
    if (problem) return refuse(problem);
    // A link sent to a different address from this browser is for one they've replaced.
    await db.prepare('UPDATE email_verifications SET closed_at = ? WHERE user_id = ? AND own = 1 AND request_hash = ? AND email <> ? AND closed_at IS NULL')
      .run(Date.now(), found.account.id, LOGIN_CODES.hashRequestToken(requestToken), email);
    const own = await ownVerification(found.account.id, requestToken);
    return showLoginStatus({ ...found, step: 'verify_own', own }, requestToken, { notice: 'sent' });
  }

  if (parsed.pathname === '/verify-email' && (req.method === 'GET' || req.method === 'POST')) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.method === 'GET') {
      rememberLang(res, parsed);
      return sendHtml(res, renderVerifyLanding(pageLang));
    }
    const form = await readFormBody(req);
    const token = form.token || '';
    const username = (form.username || '').trim().slice(0, 60);
    // Without an ID it has only been opened, which doesn't use up a try.
    const result = username ? await useVerifyLink(token, username) : await verifyLinkState(token);
    return sendHtml(res, renderVerifyLink(pageLang, token, { ...result, error: result.error ? t(pageLang, result.error) : null }));
  }

  if (parsed.pathname === '/login/code' && (req.method === 'GET' || req.method === 'POST')) {
    const form = req.method === 'POST' ? await readFormBody(req) : null;
    const { login_id: lastId, login_req: requestToken } = parseCookies(req);
    const username = ((form ? form.username : lastId) || '').trim().slice(0, 60);
    if (!username) { res.writeHead(302, { Location: '/login' }); return res.end(); }
    // Only a browser that has just been emailed a code is told where it went.
    const sentTo = async () => {
      if (parsed.searchParams.get('from') === 'manager' || !(await hasLiveEmailCode(username, requestToken))) return '';
      const account = await accountByUsername(username);
      const employee = account && account.employee_id ? await getEmployee(account.employee_id) : null;
      return (employee && employee.confirmed_email) || '';
    };
    if (!form) {
      rememberLang(res, parsed);
      return sendHtml(res, renderLoginCode(pageLang, username, { sentTo: await sentTo() }));
    }
    const { account, error } = await checkLoginCode(username, form.code, requestToken);
    if (account) return startSession(account);
    logSecurityEvent('login_code_failed', { ip: loginIp });
    return sendHtml(res, renderLoginCode(pageLang, username, { sentTo: await sentTo(), error: t(pageLang, error) }));
  }

  if (parsed.pathname === '/logout' && req.method === 'GET') {
    const token = parseCookies(req).session;
    if (token) {
      const session = await db.prepare('SELECT username, role, employee_id FROM sessions WHERE token = ?').get(token);
      if (session) await logActivity('logout', session.employee_id, '', { actorUsername: session.username, actorRole: session.role });
      await deleteSession(token);
    }
    res.writeHead(302, { 'Set-Cookie': 'session=; HttpOnly; Path=/; Max-Age=0', Location: '/login' });
    return res.end();
  }

  // --- Everything below requires a logged-in session ---
  const user = await getSessionUser(req);
  if (!user) {
    res.writeHead(302, { Location: '/login' });
    return res.end();
  }
  // A login that has a password (see usesPassword) must replace a seeded or handed-over
  // one before doing anything else — enforced on every request, not just at login, so navigating away from /change-password can't be used to skip it.
  const mustChangePassword = await requiresPasswordChange(user.userId);
  if (mustChangePassword && !['/change-password', '/logout', '/settings/language'].includes(parsed.pathname)) {
    res.writeHead(302, { Location: '/change-password' });
    return res.end();
  }

  if (parsed.pathname === '/change-password' && user.employeeId) {
    res.writeHead(302, { Location: '/dashboard' }); // employees have no password
    return res.end();
  }
  if (parsed.pathname === '/change-password' && req.method === 'GET') {
    return sendHtml(res, renderChangePassword(null, user, mustChangePassword));
  }

  if (parsed.pathname === '/change-password' && req.method === 'POST') {
    const form = await readFormBody(req);
    const lang = langOf(user);
    const refuse = (key) => sendHtml(res, renderChangePassword(t(lang, key), user, mustChangePassword));
    const account = await db.prepare('SELECT * FROM users WHERE id = ?').get(user.userId);
    if (!account || (!mustChangePassword && !verifyPassword(form.current_password || '', account.password_hash))) {
      return refuse('auth.error_current');
    }
    const problem = LOGIN_CODES.newPasswordProblem(form.new_password, form.confirm_password);
    if (problem) return refuse(problem);
    if (verifyPassword(form.new_password, account.password_hash)) return refuse('auth.error_same');
    await db.batch([
      { sql: 'UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?', args: [hashPassword(form.new_password), account.id] },
      { sql: 'DELETE FROM sessions WHERE user_id = ? AND token <> ?', args: [account.id, parseCookies(req).session] },
    ]);
    await logActivity('password_changed', user.employeeId);
    res.writeHead(302, { Location: '/dashboard?notice=password_changed' });
    return res.end();
  }

  // --- The email login codes go to. Needs an employee profile to hold the address ---
  if (parsed.pathname === '/email-setup' || parsed.pathname.startsWith('/email-setup/')) {
    const employee = user.employeeId && accountEmailOn() ? await getEmployee(user.employeeId) : null;
    if (!employee) { res.writeHead(302, { Location: '/dashboard' }); return res.end(); }
    const lang = langOf(user);
    if (parsed.pathname === '/email-setup' && req.method === 'GET') {
      return sendHtml(res, renderEmailSetup(user, employee, {
        other: parsed.searchParams.get('other') === '1',
      }));
    }
    if (parsed.pathname === '/email-setup/send' && req.method === 'POST') {
      // Lower case, so Name@Gmail.com and name@gmail.com are one address, not a change.
      const email = ((await readFormBody(req)).email || '').trim().toLowerCase();
      if (!isValidEmail(email) || email.length > 200) {
        return sendHtml(res, renderEmailSetup(user, employee, { error: t(lang, 'auth.error_email'), other: true, typed: email }));
      }
      if (email === employee.confirmed_email) {
        // Going back to the address already confirmed: drop the pending change, nothing to prove.
        await db.batch([
          { sql: 'UPDATE employees SET email = confirmed_email WHERE id = ?', args: [employee.id] },
          { sql: 'UPDATE email_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', args: [Date.now(), user.userId] },
        ]);
        res.writeHead(302, { Location: '/dashboard' });
        return res.end();
      }
      const problem = await sendEmailCode(user, employee, email);
      if (problem) return sendHtml(res, renderEmailSetup(user, await getEmployee(employee.id), { error: t(lang, problem), other: true, typed: email }));
      res.writeHead(302, { Location: '/email-setup/code' });
      return res.end();
    }
    if (parsed.pathname === '/email-setup/code' || parsed.pathname === '/email-setup/confirm') {
      const pending = await latestEmailCode(user.userId);
      if (!pending || req.method !== (parsed.pathname === '/email-setup/code' ? 'GET' : 'POST')) {
        res.writeHead(302, { Location: pending ? '/email-setup/code' : '/email-setup' });
        return res.end();
      }
      if (req.method === 'GET') return sendHtml(res, renderEmailCode(user, pending.email));
      const problem = await confirmEmailCode(user, employee, (await readFormBody(req)).code);
      if (problem) return sendHtml(res, renderEmailCode(user, pending.email, t(lang, problem)));
      res.writeHead(302, { Location: '/dashboard?notice=email_confirmed' });
      return res.end();
    }
  }

  if (parsed.pathname === '/settings/language' && req.method === 'POST') {
    const langCookie = {};
    if (user.role === 'employee') {
      const form = await readFormBody(req);
      const lang = form.lang === 'ta' ? 'ta' : 'en';
      await db.prepare('UPDATE users SET language = ?, language_set = 1 WHERE id = ?').run(lang, user.userId);
      // So the login pages on this device use it too.
      langCookie['Set-Cookie'] = langCookieHeader(lang);
      if (lang !== user.language) await logActivity('language_changed', user.employeeId, lang === 'ta' ? 'Tamil' : 'English');
    }
    // Only a path on this site: "//other.site" or "/\other.site" would send people elsewhere.
    const back = parsed.searchParams.get('return') || '';
    res.writeHead(302, { Location: /^\/(?![/\\])/.test(back) ? back : '/dashboard', ...langCookie });
    return res.end();
  }

  // Employees are locked to their own employee_id, no matter what's in the URL.
  // Admins can pass employee_id to view/act on anyone (defaults to the first employee).
  async function resolveEmployeeId() {
    if (user.role === 'employee') return user.employeeId;
    const employees = await currentEmployees();
    return parsed.searchParams.get('employee_id') || (employees[0] && employees[0].id);
  }

  if (parsed.pathname === '/' && req.method === 'GET') {
    res.writeHead(302, { Location: `/dashboard?employee_id=${encodeURIComponent(await resolveEmployeeId() || '')}` });
    return res.end();
  }

  if (parsed.pathname === '/dashboard' && req.method === 'GET') {
    // Once per login, anyone without a confirmed email is offered the setup screen first.
    // Marked before it is shown, so "Not now" goes straight through to the dashboard.
    if (user.employeeId && !user.emailSetupShown && accountEmailOn()) {
      await db.prepare('UPDATE sessions SET email_setup_shown = 1 WHERE token = ?').run(parseCookies(req).session);
      if (!user.confirmedEmail) {
        res.writeHead(302, { Location: '/email-setup' });
        return res.end();
      }
    }
    if (isManagementRole(user)) {
      const dateStr = dateParam(parsed.searchParams.get('date'), todayStr());
      // Single-day snapshot instead of a live computeDayStatus() call per employee —
      // same batching as computeMonthlyStatusGrid, just a one-day range. See
      // createAttendanceSnapshot's comment for why this matters on a network-backed db.
      const snapshot = await createAttendanceSnapshot(dateStr, dateStr, dateStr);
      const rows = await Promise.all(snapshot.employees.filter(e => employedOn(e, dateStr)).map(async employee => ({ employee, status: await snapshot.computeDayStatus(employee.id, dateStr) })));
      // Managers are registered as employees, so they punch like one; the main admin
      // login isn't linked to an employee and gets no card.
      const selfEmployee = user.employeeId ? await getEmployee(user.employeeId) : null;
      if (selfEmployee) {
        try { await performAutoCheckout({ employeeId: selfEmployee.id }); } catch (err) { console.error('auto punch-out on dashboard failed:', err.message); }
      }
      const myAttendance = selfEmployee ? { employee: selfEmployee, dayStatus: await computeDayStatus(selfEmployee.id, todayStr()) } : null;
      const sn = CONFIG.ZK_DEVICE_SN;
      const deviceCard = sn ? {
        device: await getDeviceStatus(sn),
        lastCommand: await db.prepare('SELECT * FROM device_commands WHERE sn = ? ORDER BY id DESC LIMIT 1').get(sn),
        resyncNotice: parsed.searchParams.get('resync'),
      } : null;
      // A date in the address asks for the full day sheet; without one, the manager gets Today.
      if (parsed.searchParams.has('date')) {
        return sendHtml(res, await renderAdminAttendance(dateStr, rows, user, { basePath: '/dashboard', title: 'Day sheet', activeNav: 'more', showStats: true }));
      }
      // The device only takes space on Today when something is wrong, or a re-sync was just asked for.
      const attention = deviceCard && (deviceCard.resyncNotice || (deviceCard.device && isDeviceOffline(deviceCard.device.last_seen) && shouldShowOfflineAlert(deviceCard.device.last_seen)));
      return sendHtml(res, await renderTeamToday(rows, user, { myAttendance, deviceCard: attention ? deviceStatusCard(deviceCard) : '' }));
    }
    const employeeId = await resolveEmployeeId();
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    // Anything already due is applied before the page is built, so the dashboard never
    // shows a day still running past its auto punch-out.
    try { await performAutoCheckout({ employeeId }); } catch (err) { console.error('auto punch-out on dashboard failed:', err.message); }
    const dayStatus = await computeDayStatus(employeeId, todayStr());
    const punches = await getPunchesForDay(employeeId, todayStr());
    const breaks = await getBreaksForDay(employeeId, todayStr());
    const overtimeMinutes = await computeOvertimeMinutes(employee, todayStr());
    const overtimeAuthorized = await isOvertimeAuthorized(employeeId, todayStr());
    const leaveBalances = await getLeaveBalanceDisplay(employeeId);
    const forceOnboardingTour = parsed.searchParams.get('tour') === '1';
    const missedCheckoutDays = await getUncorrectedMissedCheckouts(employeeId);
    return sendHtml(res, await renderDashboard(employee, dayStatus, punches, user, overtimeMinutes, overtimeAuthorized, leaveBalances, breaks, forceOnboardingTour, missedCheckoutDays));
  }

  // Marks the current onboarding content as seen — called when the tour finishes
  // (or is skipped) or the "what's new" modal is dismissed. Not called by the
  // ?tour=1 replay, so replaying never marks a real "what's new" as read.
  if (parsed.pathname === '/onboarding/ack' && req.method === 'POST') {
    await db.prepare('UPDATE users SET onboarding_seen_version = ? WHERE id = ?').run(ONBOARDING.CURRENT_VERSION, user.userId);
    return sendJson(res, 200, { ok: true });
  }

  if (['/approve', '/people', '/more'].includes(parsed.pathname) && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(302, { Location: '/dashboard' }); return res.end(); }
    const render = { '/approve': renderApprove, '/people': renderPeople, '/more': renderMore }[parsed.pathname];
    return sendHtml(res, await render(user));
  }

  if ((parsed.pathname === '/ask' || parsed.pathname === '/requests') && req.method === 'GET') {
    // Managers have their own menu; these are the staff screens.
    const employee = user.role === 'employee' ? await getEmployee(user.employeeId) : null;
    if (!employee) { res.writeHead(302, { Location: '/dashboard' }); return res.end(); }
    return sendHtml(res, parsed.pathname === '/ask' ? await renderStaffAsk(employee, user) : await renderStaffRequests(employee, user));
  }

  if (parsed.pathname === '/calendar' && req.method === 'GET') {
    const employeeId = await resolveEmployeeId();
    const now = new Date();
    const year = Number(parsed.searchParams.get('year')) || now.getFullYear();
    const month = Number(parsed.searchParams.get('month')) || (now.getMonth() + 1);
    // Company Calendar shows holidays, which have nothing to do with any one employee —
    // it must render even before the first employee is ever registered, since setting up
    // holidays ahead of hiring is a reasonable thing for a fresh admin to do first. Check
    // this before the employee lookup below, which the personal calendar genuinely needs.
    if (parsed.searchParams.get('view') === 'company' && isManagementRole(user)) {
      return sendHtml(res, await renderCompanyCalendar(year, month, employeeId, user));
    }
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    return sendHtml(res, await renderCalendar(employee, year, month, user));
  }

  if (parsed.pathname === '/leave' && req.method === 'GET') {
    if (isManagementRole(user)) {
      const rows = await Promise.all((await currentEmployees()).map(async employee => ({ employee, balances: await getLeaveBalanceDisplay(employee.id) })));
      return sendHtml(res, await renderAdminLeave(await getAllLeaveRequests(), rows, user));
    }
    const employeeId = await resolveEmployeeId();
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const lang = langOf(user);
    const reapply = await resolveReapply('leave_requests', parsed.searchParams.get('reapply'), employeeId);
    return sendHtml(res, await renderLeave(employee, await getLeaveBalanceDisplay(employeeId), await getLeaveRequests(employeeId), user,
      reapply.errorKey ? t(lang, reapply.errorKey) : null, { previous: reapply.previous || null }));
  }

  if (parsed.pathname === '/leave/apply' && req.method === 'POST') {
    // Leave applications can only be filed by the employee themselves — not by admin on their behalf.
    if (user.role !== 'employee') { res.writeHead(403); return res.end('Only an employee can apply for their own leave.'); }
    const employeeId = user.employeeId;
    const lang = langOf(user);
    let form;
    try { form = await readFormBody(req, MAX_CERTIFICATE_FORM_BYTES); } catch (err) {
      if (err && err.statusCode === 413) { res.writeHead(413); return res.end(t(lang, 'leave.cert_err_size')); }
      throw err;
    }
    const leaveType = form.leave_type;
    const startDate = form.start_date;
    const endDate = form.end_date;
    const employee = await getEmployee(employeeId);
    if (!employee || !LEAVE_TYPES.includes(leaveType) || !startDate || !endDate) {
      res.writeHead(400); return res.end('Missing required fields');
    }
    const reapply = await resolveReapply('leave_requests', form.previous_request_id, employeeId);
    const previous = reapply.previous || null;
    const showError = async message => sendHtml(res, await renderLeave(employee, await getLeaveBalanceDisplay(employeeId), await getLeaveRequests(employeeId), user,
      message, { previous, leave_type: leaveType, start_date: startDate, end_date: endDate, reason: form.reason || '' }));
    if (reapply.errorKey) return showError(t(lang, reapply.errorKey));
    const reason = cleanNote(form.reason);
    if (reason.error) return showError(t(lang, reason.error === 'notes.err_too_long' ? 'notes.err_too_long' : 'notes.err_reason_required', { max: NOTE_MAX_LENGTH }));
    if (endDate < startDate) return showError(t(lang, 'leave.err_dates'));
    const certificate = leaveType === CERTIFICATE_LEAVE_TYPE ? readCertificateFields(form) : { file: null };
    if (certificate.errorKey) return showError(t(lang, certificate.errorKey));
    const duplicate = await db.prepare(
      `SELECT id FROM leave_requests WHERE employee_id = ? AND leave_type = ? AND status = 'pending'
       AND date(start_date) <= date(?) AND date(end_date) >= date(?)`
    ).get(employeeId, leaveType, endDate, startDate);
    if (duplicate) return showError('You already have a pending request for these dates.');
    const filed = await insertFollowUp(() => db.prepare(
      'INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, reason, status, requested_at, previous_request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(employeeId, leaveType, startDate, endDate, reason.value, 'pending', formatTimestamp(new Date()), previous ? previous.id : null));
    if (filed.duplicate) return showError(t(lang, 'notes.err_reapply_done'));
    const request = { id: filed.result.lastInsertRowid, employee_id: employeeId };
    if (certificate.file) {
      checkCertificateLater(await saveCertificate(request, certificate.file));
    } else if (previous && leaveType === CERTIFICATE_LEAVE_TYPE) {
      // Applying again keeps the certificate from the rejected attempt unless a new one
      // was chosen. It's checked again only if the dates changed.
      const old = (await latestCertificatesByRequest([previous.id])).get(previous.id);
      if (old && !old.purged_at) {
        const sameDates = previous.start_date === startDate && previous.end_date === endDate && previous.leave_type === leaveType;
        const copied = await db.prepare(
          `INSERT INTO leave_certificates (leave_request_id, employee_id, filename, content_type, size_bytes, data, uploaded_at, check_status, check_summary, check_findings, checked_at)
           SELECT ?, employee_id, filename, content_type, size_bytes, data, uploaded_at, ${sameDates ? 'check_status, check_summary, check_findings, checked_at' : "'not_checked', '', '[]', NULL"}
           FROM leave_certificates WHERE id = ?`
        ).run(request.id, old.id);
        if (!sameDates || old.check_status === 'not_checked' || old.check_status === 'error') checkCertificateLater(copied.lastInsertRowid);
      }
    }
    startRequestAlert('leave_requests', request.id);
    await logActivity('leave_applied', employeeId, `${leaveType}, ${startDate} to ${endDate} · ${reason.value}${previous ? ` (applied again after #${previous.id} was rejected)` : ''}${certificate.file ? ' · certificate attached' : ''}`);
    res.writeHead(302, { Location: `/leave?employee_id=${encodeURIComponent(employeeId)}` });
    return res.end();
  }

  if (parsed.pathname === '/leave/decide' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Only an admin or manager can approve or reject leave.'); }
    const form = await readFormBody(req);
    const id = form.id;
    const request = await db.prepare('SELECT * FROM leave_requests WHERE id = ?').get(id);
    if (!request) { res.writeHead(404); return res.end('Unknown leave request'); }
    const decision = readDecision(form);
    if (decision.error) return sendDecisionError(res, user, decision.error, backTo(form, '/leave'), 'leave');
    if (isOwnRequest(user, request.employee_id)) return sendOwnRequest(res, user, backTo(form, '/leave'), 'leave');

    const suffix = decisionNoteSuffix(decision.note, user.username);
    const summary = `${request.employee_id}: ${request.leave_type} ${request.start_date}–${request.end_date} · ${decision.note}`;

    if (!(await claimDecision('leave_requests', id, decision.action === 'approve' ? 'approved' : 'rejected', decision.note, user))) {
      return sendAlreadyDecided(res, user, 'leave_requests', id, decision.note, backTo(form, '/leave'), 'leave');
    }
    if (decision.action === 'approve') {
      // Casual/Sick no longer draw from a balance — see MONTHLY_PAID_LEAVE_TYPES.
      if (BALANCE_POOL_LEAVE_TYPES.includes(request.leave_type)) {
        const days = await countLeaveDays(request.start_date, request.end_date);
        await db.prepare('UPDATE leave_balances SET balance = balance - ? WHERE employee_id = ? AND leave_type = ?')
          .run(days, request.employee_id, request.leave_type);
      }
      await createNotification(request.employee_id, `Your ${request.leave_type} request for ${request.start_date} to ${request.end_date} has been approved.${suffix}`);
      await logAdminAction(user.username, 'approve', 'leave_request', id, summary, request.employee_id);
    } else {
      await createNotification(request.employee_id, `Your ${request.leave_type} request for ${request.start_date} to ${request.end_date} has been rejected.${suffix} You can apply again from the Leave page.`);
      await logAdminAction(user.username, 'reject', 'leave_request', id, summary, request.employee_id);
    }
    res.writeHead(302, { Location: backTo(form, '/leave') });
    return res.end();
  }

  // An employee adds or replaces the medical certificate on their own pending Sick Leave.
  if (parsed.pathname === '/leave/certificate' && req.method === 'POST') {
    if (user.role !== 'employee') { res.writeHead(403); return res.end('Only the employee can attach their certificate.'); }
    const lang = langOf(user);
    let form;
    try { form = await readFormBody(req, MAX_CERTIFICATE_FORM_BYTES); } catch (err) {
      if (err && err.statusCode === 413) { res.writeHead(413); return res.end(t(lang, 'leave.cert_err_size')); }
      throw err;
    }
    const request = await getRequestById('leave_requests', form.leave_request_id);
    const employee = await getEmployee(user.employeeId);
    if (!request || !employee || request.employee_id !== user.employeeId) { res.writeHead(404); return res.end('Unknown leave request'); }
    const showError = async message => sendHtml(res, await renderLeave(employee, await getLeaveBalanceDisplay(employee.id), await getLeaveRequests(employee.id), user, message));
    if (request.status !== 'pending' || request.leave_type !== CERTIFICATE_LEAVE_TYPE) return showError(t(lang, 'leave.cert_err_not_pending'));
    const certificate = readCertificateFields(form);
    if (certificate.errorKey) return showError(t(lang, certificate.errorKey));
    if (!certificate.file) return showError(t(lang, 'leave.cert_err_type'));
    checkCertificateLater(await saveCertificate(request, certificate.file));
    await logActivity('leave_certificate', employee.id, `Certificate for ${request.leave_type} ${request.start_date} to ${request.end_date}`);
    res.writeHead(302, { Location: '/leave' });
    return res.end();
  }

  // Managers only — same rule as employee documents: once uploaded, the employee sees
  // that it's on file, not the file.
  if (parsed.pathname === '/leave/certificate' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const cert = await db.prepare('SELECT * FROM leave_certificates WHERE id = ?').get(parsed.searchParams.get('id'));
    if (!cert) { res.writeHead(404); return res.end('Not found'); }
    if (cert.purged_at) {
      res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`This certificate was deleted on ${cert.purged_at.slice(0, 10)}, ${CERTIFICATE_RETENTION_DAYS} days after the leave was decided. The check result is still shown on the Leave page.`);
    }
    res.writeHead(200, {
      'Content-Type': cert.content_type,
      'Content-Length': cert.size_bytes,
      'Content-Disposition': `inline; filename="${String(cert.filename).replace(/["\r\n]/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
    });
    return res.end(Buffer.isBuffer(cert.data) ? cert.data : Buffer.from(cert.data));
  }

  if (parsed.pathname === '/leave/certificate/check' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const cert = await db.prepare('SELECT id, leave_request_id, purged_at FROM leave_certificates WHERE id = ?').get(form.id);
    if (!cert) { res.writeHead(404); return res.end('Not found'); }
    if (cert.purged_at) {
      res.writeHead(410, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end(`This certificate was deleted on ${cert.purged_at.slice(0, 10)}, ${CERTIFICATE_RETENTION_DAYS} days after the leave was decided, so it can't be checked. The earlier check result is still shown on the Leave page.`);
    }
    await runCertificateCheck(cert.id);
    await logAdminAction(user.username, 'check_certificate', 'leave_request', cert.leave_request_id, `Certificate #${cert.id}`);
    res.writeHead(302, { Location: '/leave' });
    return res.end();
  }

  if (parsed.pathname === '/permission' && req.method === 'GET') {
    const now = new Date();
    if (isManagementRole(user)) {
      const hoursReportRows = await Promise.all(employedInMonth(await allEmployees(), now.getFullYear(), now.getMonth() + 1).map(async employee => ({
        employee,
        ...(await computeMonthlyPermissionSummary(employee.id, now.getFullYear(), now.getMonth() + 1)),
      })));
      return sendHtml(res, await renderAdminPermission(await getAllPermissionRequests(), hoursReportRows, user));
    }
    const employeeId = await resolveEmployeeId();
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const monthlySummary = await computeMonthlyPermissionSummary(employeeId, now.getFullYear(), now.getMonth() + 1);
    const reapply = await resolveReapply('permission_requests', parsed.searchParams.get('reapply'), employeeId);
    return sendHtml(res, await renderPermission(employee, await getPermissionRequests(employeeId), monthlySummary, user,
      reapply.errorKey ? t(langOf(user), reapply.errorKey) : null, { previous: reapply.previous || null }));
  }

  if (parsed.pathname === '/permission/apply' && req.method === 'POST') {
    // Permission requests can only be filed by the employee themselves — not by admin on their behalf.
    if (user.role !== 'employee') { res.writeHead(403); return res.end('Only an employee can apply for their own permission.'); }
    const employeeId = user.employeeId;
    const form = await readFormBody(req);
    const date = form.date;
    const leaveTime = form.leave_time;
    if (!date || !leaveTime) {
      res.writeHead(400); return res.end('Missing required fields');
    }
    const employee = await getEmployee(employeeId);
    const lang = langOf(user);
    const reapply = await resolveReapply('permission_requests', form.previous_request_id, employeeId);
    const previous = reapply.previous || null;
    async function rejectWithError(message) {
      const now = new Date();
      const monthlySummary = await computeMonthlyPermissionSummary(employeeId, now.getFullYear(), now.getMonth() + 1);
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(await renderPermission(employee, await getPermissionRequests(employeeId), monthlySummary, user, message,
        { previous, date, leave_time: leaveTime, reason: form.reason || '' }));
    }
    if (reapply.errorKey) return rejectWithError(t(lang, reapply.errorKey));
    const cleaned = cleanNote(form.reason);
    if (cleaned.error) return rejectWithError(t(lang, cleaned.error === 'notes.err_too_long' ? 'notes.err_too_long' : 'notes.err_reason_required', { max: NOTE_MAX_LENGTH }));
    const reason = cleaned.value;
    // Cuts off last-minute requests: today's permission must be filed with at least 30
    // minutes' notice before the shift starts, not scrambled in right beforehand. Applying
    // again for the same date after a rejection is exempt — the first request was on time.
    const refiling = refilingWaiverApplies(previous, date, todayStr());
    if (date === todayStr() && !refiling) {
      const shift = getShiftForDate(employee, date);
      const nowMinutes = new Date().getHours() * 60 + new Date().getMinutes();
      if (nowMinutes >= parseTimeToMinutes(shift.start) - 30) {
        return rejectWithError(`Too late to apply for today — permission requests must be submitted at least 30 minutes before your shift starts (${shift.start}).`);
      }
    }
    const duplicate = await db.prepare(
      "SELECT id FROM permission_requests WHERE employee_id = ? AND date = ? AND status = 'pending'"
    ).get(employeeId, date);
    if (duplicate) {
      return rejectWithError('You already have a pending request for this date.');
    }
    const filed = await insertFollowUp(() => db.prepare(
      'INSERT INTO permission_requests (employee_id, date, leave_time, reason, status, requested_at, previous_request_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(employeeId, date, leaveTime, reason, 'pending', formatTimestamp(new Date()), previous ? previous.id : null));
    if (filed.duplicate) return rejectWithError(t(lang, 'notes.err_reapply_done'));
    startRequestAlert('permission_requests', filed.result.lastInsertRowid);
    await logActivity('permission_applied', employeeId, `Leave at ${leaveTime} on ${date} · ${reason}${previous ? ` (applied again after #${previous.id} was rejected)` : ''}`);
    res.writeHead(302, { Location: `/permission?employee_id=${encodeURIComponent(employeeId)}` });
    return res.end();
  }

  if (parsed.pathname === '/permission/decide' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Only an admin or manager can approve or reject permission requests.'); }
    const form = await readFormBody(req);
    const id = form.id;
    const request = await db.prepare('SELECT * FROM permission_requests WHERE id = ?').get(id);
    if (!request) { res.writeHead(404); return res.end('Unknown permission request'); }
    const decision = readDecision(form);
    if (decision.error) return sendDecisionError(res, user, decision.error, backTo(form, '/permission'), 'permission');
    if (isOwnRequest(user, request.employee_id)) return sendOwnRequest(res, user, backTo(form, '/permission'), 'permission');

    const suffix = decisionNoteSuffix(decision.note, user.username);
    const summary = `${request.employee_id}: leave at ${request.leave_time} on ${request.date} · ${decision.note}`;

    if (!(await claimDecision('permission_requests', id, decision.action === 'approve' ? 'approved' : 'rejected', decision.note, user))) {
      return sendAlreadyDecided(res, user, 'permission_requests', id, decision.note, backTo(form, '/permission'), 'permission');
    }
    if (decision.action === 'approve') {
      await createNotification(request.employee_id, `Your permission to leave at ${request.leave_time} on ${request.date} has been approved.${suffix}`);
      await logAdminAction(user.username, 'approve', 'permission_request', id, summary, request.employee_id);
    } else {
      await createNotification(request.employee_id, `Your permission to leave at ${request.leave_time} on ${request.date} has been rejected.${suffix} You can apply again from the Permission page.`);
      await logAdminAction(user.username, 'reject', 'permission_request', id, summary, request.employee_id);
    }
    res.writeHead(302, { Location: backTo(form, '/permission') });
    return res.end();
  }

  if (parsed.pathname === '/corrections' && req.method === 'GET') {
    if (isManagementRole(user)) {
      return sendHtml(res, await renderAdminCorrections(await getAllCorrectionRequests(), user));
    }
    const employeeId = await resolveEmployeeId();
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const prefill = { date: parsed.searchParams.get('date') || '', kind: parsed.searchParams.get('kind') || '' };
    const reapply = await resolveReapply('correction_requests', parsed.searchParams.get('reapply'), employeeId);
    prefill.previous = reapply.previous || null;
    return sendHtml(res, await renderCorrections(employee, await getCorrectionRequests(employeeId), user, reapply.errorKey ? { key: reapply.errorKey } : null, prefill));
  }

  if (parsed.pathname === '/corrections/apply' && req.method === 'POST') {
    // Filed by the employee themselves only — same rule as permission requests.
    if (user.role !== 'employee') { res.writeHead(403); return res.end('Only an employee can request a correction for themselves.'); }
    const employee = await getEmployee(user.employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const form = await readFormBody(req);
    const kind = form.kind;
    const request = {
      date: (form.date || '').trim(),
      kind,
      check_in_time: kind === 'check_out' ? null : (form.check_in_time || '').trim(),
      check_out_time: kind === 'check_in' ? null : (form.check_out_time || '').trim(),
      reason: (form.reason || '').trim(),
    };
    const reapply = await resolveReapply('correction_requests', form.previous_request_id, employee.id);
    const previous = reapply.previous || null;
    const reasonCheck = cleanNote(request.reason);
    let error = reapply.errorKey ? { key: reapply.errorKey }
      : reasonCheck.error ? { key: reasonCheck.error === 'notes.err_too_long' ? 'notes.err_too_long' : 'corrections.err_reason', vars: { max: NOTE_MAX_LENGTH } }
      : await validateCorrection(employee, request, { refiling: refilingWaiverApplies(previous, request.date, todayStr()) });
    // With no decision date there's no window to name, so the plain month error stands.
    const windowClosedOn = previous && previous.date === request.date ? refileWaiverEnds(previous) : null;
    if (error && error.key === 'corrections.err_other_month' && windowClosedOn) {
      error = { key: 'corrections.refile_closed', vars: { date: windowClosedOn } };
    }
    if (error) {
      return sendHtml(res, await renderCorrections(employee, await getCorrectionRequests(employee.id), user, error, { ...request, previous }));
    }
    const filed = await insertFollowUp(() => db.prepare(
      'INSERT INTO correction_requests (employee_id, date, kind, check_in_time, check_out_time, reason, status, requested_at, previous_request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(employee.id, request.date, request.kind, request.check_in_time, request.check_out_time, request.reason, 'pending', formatTimestamp(new Date()), previous ? previous.id : null));
    if (filed.duplicate) {
      return sendHtml(res, await renderCorrections(employee, await getCorrectionRequests(employee.id), user, { key: 'notes.err_reapply_done' }, { ...request, previous }));
    }
    startRequestAlert('correction_requests', filed.result.lastInsertRowid);
    await logActivity('correction_applied', employee.id, [request.date,
      request.check_in_time && `in ${request.check_in_time}`, request.check_out_time && `out ${request.check_out_time}`,
      request.reason, previous && `applied again after #${previous.id} was rejected`].filter(Boolean).join(' · '));
    res.writeHead(302, { Location: `/corrections?employee_id=${encodeURIComponent(employee.id)}` });
    return res.end();
  }

  if (parsed.pathname === '/corrections/decide' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Only an admin or manager can approve or reject corrections.'); }
    const form = await readFormBody(req);
    const request = await db.prepare('SELECT * FROM correction_requests WHERE id = ?').get(form.id);
    if (!request) { res.writeHead(404); return res.end('Unknown correction request'); }
    const decision = readDecision(form);
    if (decision.error) return sendDecisionError(res, user, decision.error, backTo(form, '/corrections'), 'corrections');
    if (isOwnRequest(user, request.employee_id)) return sendOwnRequest(res, user, backTo(form, '/corrections'), 'corrections');

    if (request.status !== 'pending') return sendAlreadyDecided(res, user, 'correction_requests', request.id, decision.note, backTo(form, '/corrections'), 'corrections');
    const suffix = decisionNoteSuffix(decision.note, user.username);
    const summary = `${request.employee_id}: ${request.kind} on ${request.date} (${correctionTimesText(request, 'en')}) · ${decision.note}`;
    if (decision.action === 'approve') {
      const employee = await getEmployee(request.employee_id);
      const error = employee
        ? await validateCorrection(employee, request, { excludeId: request.id, forApproval: true })
        : { key: 'corrections.err_date' };
      if (error) {
        const message = `Can't approve ${employee ? employee.name : request.employee_id}'s correction for ${request.date}: ${t('en', error.key, error.vars)} Reject it instead.`;
        return sendHtml(res, await renderAdminCorrections(await getAllCorrectionRequests(), user, message));
      }
      // Claim the request first so a double-click can't insert the punches twice.
      if (!(await claimDecision('correction_requests', request.id, 'approved', decision.note, user))) {
        return sendAlreadyDecided(res, user, 'correction_requests', request.id, decision.note, backTo(form, '/corrections'), 'corrections');
      }
      if (request.check_in_time) await recordPunch(request.employee_id, `${request.date} ${request.check_in_time}:00`, 'in', 'correction', `Correction #${request.id}`, '', user.username);
      if (request.check_out_time) await recordPunch(request.employee_id, `${request.date} ${request.check_out_time}:00`, 'out', 'correction', `Correction #${request.id}`, '', user.username);
      await createNotification(request.employee_id, `Your correction for ${request.date} (${correctionTimesText(request, 'en')}) has been approved.${suffix}`);
      await logAdminAction(user.username, 'approve', 'correction_request', request.id, summary, request.employee_id);
    } else if (!(await claimDecision('correction_requests', request.id, 'rejected', decision.note, user))) {
      return sendAlreadyDecided(res, user, 'correction_requests', request.id, decision.note, backTo(form, '/corrections'), 'corrections');
    } else {
      await createNotification(request.employee_id, `Your correction for ${request.date} (${correctionTimesText(request, 'en')}) has been rejected.${suffix} You can apply again from the Corrections page.`);
      await logAdminAction(user.username, 'reject', 'correction_request', request.id, summary, request.employee_id);
    }
    res.writeHead(302, { Location: backTo(form, '/corrections') });
    return res.end();
  }

  if (parsed.pathname === '/overtime' && req.method === 'GET') {
    if (isManagementRole(user)) {
      const now = new Date();
      const hoursReportRows = await Promise.all(employedInMonth(await allEmployees(), now.getFullYear(), now.getMonth() + 1).map(async employee => ({
        employee,
        ...(await computeMonthlyOvertimeSummary(employee, now.getFullYear(), now.getMonth() + 1)),
      })));
      return sendHtml(res, await renderAdminOvertime(await getAllOvertimeRequests(), hoursReportRows, user));
    }
    const employeeId = await resolveEmployeeId();
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const today = todayStr();
    const todayOvertimeMinutes = await computeOvertimeMinutes(employee, today);
    const todayAuthorized = await isOvertimeAuthorized(employeeId, today);
    const reapply = await resolveReapply('overtime_requests', parsed.searchParams.get('reapply'), employeeId);
    return sendHtml(res, await renderOvertime(employee, await getOvertimeRequests(employeeId), todayOvertimeMinutes, todayAuthorized, user,
      reapply.errorKey ? t(langOf(user), reapply.errorKey) : null, { previous: reapply.previous || null }));
  }

  if (parsed.pathname === '/overtime/apply' && req.method === 'POST') {
    const isAdmin = isManagementRole(user);
    // Employees file their own requests, which need a separate admin approval. Admins can also
    // file on behalf of staff who can't (e.g. no phone) — that's recorded as already authorized,
    // skipping the approval step, since the admin is the one asserting it happened. A
    // manager's own overtime is not that: it waits for someone else like anyone's.
    if (!isAdmin && user.role !== 'employee') {
      res.writeHead(403); return res.end('Only an employee or admin can request overtime.');
    }
    const form = await readFormBody(req);
    const employeeId = isAdmin ? form.employee_id : user.employeeId;
    const date = form.date;
    const plannedHours = form.planned_hours;
    if (!employeeId || !date || !plannedHours) {
      res.writeHead(400); return res.end('Missing required fields');
    }
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(400); return res.end('Unknown employee'); }
    const lang = langOf(user);
    const reapply = isAdmin ? { previous: null } : await resolveReapply('overtime_requests', form.previous_request_id, employeeId);
    const previous = reapply.previous || null;
    const showError = async (employeeMessage, adminMessage = employeeMessage) => {
      if (isAdmin) {
        const now = new Date();
        const hoursReportRows = await Promise.all(employedInMonth(await allEmployees(), now.getFullYear(), now.getMonth() + 1).map(async e => ({
          employee: e,
          ...(await computeMonthlyOvertimeSummary(e, now.getFullYear(), now.getMonth() + 1)),
        })));
        return sendHtml(res, await renderAdminOvertime(await getAllOvertimeRequests(), hoursReportRows, user, adminMessage));
      }
      const today = todayStr();
      return sendHtml(res, await renderOvertime(
        employee, await getOvertimeRequests(employeeId),
        await computeOvertimeMinutes(employee, today), await isOvertimeAuthorized(employeeId, today),
        user, employeeMessage, { previous, date, planned_hours: plannedHours, reason: form.reason || '' }
      ));
    };
    if (reapply.errorKey) return showError(t(lang, reapply.errorKey));
    const cleaned = cleanNote(form.reason);
    if (cleaned.error) return showError(t(isAdmin ? 'en' : lang, cleaned.error === 'notes.err_too_long' ? 'notes.err_too_long' : 'notes.err_reason_required', { max: NOTE_MAX_LENGTH }));
    const reason = cleaned.value;
    if (!employedOn(employee, date)) return showError(`${employee.name} wasn't employed on ${date}.`);
    const duplicate = await db.prepare(
      "SELECT id FROM overtime_requests WHERE employee_id = ? AND date = ? AND status = 'pending'"
    ).get(employeeId, date);
    if (duplicate) {
      return showError('You already have a pending overtime request for this date.', `${employee.name} already has a pending overtime request for this date.`);
    }
    if (isAdmin && !isOwnRequest(user, employeeId)) {
      // Recorded by a manager as already authorized, so their reason is also the decision note.
      const timestamp = formatTimestamp(new Date());
      await db.prepare(
        'INSERT INTO overtime_requests (employee_id, date, planned_hours, reason, status, requested_at, decided_at, decided_by, decision_note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(employeeId, date, Number(plannedHours), reason, 'approved', timestamp, timestamp, user.username, reason);
      await logAdminAction(user.username, 'record', 'overtime_request', employeeId, `${employeeId}: ${date}, ${plannedHours}h planned (filed by admin, auto-approved)`, employeeId);
      await createNotification(employeeId, `Your admin recorded ${plannedHours}h of overtime for you on ${date}.`);
      res.writeHead(302, { Location: '/overtime' });
      return res.end();
    }
    const filed = await insertFollowUp(() => db.prepare(
      'INSERT INTO overtime_requests (employee_id, date, planned_hours, reason, status, requested_at, previous_request_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
    ).run(employeeId, date, Number(plannedHours), reason, 'pending', formatTimestamp(new Date()), previous ? previous.id : null));
    if (filed.duplicate) return showError(t(lang, 'notes.err_reapply_done'));
    startRequestAlert('overtime_requests', filed.result.lastInsertRowid);
    await logActivity('overtime_applied', employeeId, `${date}, ${plannedHours}h planned · ${reason}${previous ? ` (applied again after #${previous.id} was rejected)` : ''}`);
    res.writeHead(302, { Location: `/overtime?employee_id=${encodeURIComponent(employeeId)}` });
    return res.end();
  }

  if (parsed.pathname === '/overtime/decide' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Only an admin or manager can approve or reject overtime requests.'); }
    const form = await readFormBody(req);
    const id = form.id;
    const request = await db.prepare('SELECT * FROM overtime_requests WHERE id = ?').get(id);
    if (!request) { res.writeHead(404); return res.end('Unknown overtime request'); }
    const decision = readDecision(form);
    if (decision.error) return sendDecisionError(res, user, decision.error, backTo(form, '/overtime'), 'overtime');
    if (isOwnRequest(user, request.employee_id)) return sendOwnRequest(res, user, backTo(form, '/overtime'), 'overtime');

    const suffix = decisionNoteSuffix(decision.note, user.username);
    const summary = `${request.employee_id}: ${request.date}, ${request.planned_hours}h planned · ${decision.note}`;

    if (!(await claimDecision('overtime_requests', id, decision.action === 'approve' ? 'approved' : 'rejected', decision.note, user))) {
      return sendAlreadyDecided(res, user, 'overtime_requests', id, decision.note, backTo(form, '/overtime'), 'overtime');
    }
    if (decision.action === 'approve') {
      await createNotification(request.employee_id, `Your overtime request for ${request.date} has been approved.${suffix}`);
      await logAdminAction(user.username, 'approve', 'overtime_request', id, summary, request.employee_id);
    } else {
      await logAdminAction(user.username, 'reject', 'overtime_request', id, summary, request.employee_id);
      await createNotification(request.employee_id, `Your overtime request for ${request.date} has been rejected.${suffix} You can apply again from the Overtime page.`);
    }
    res.writeHead(302, { Location: backTo(form, '/overtime') });
    return res.end();
  }

  if (parsed.pathname === '/admin/activity-log' && req.method === 'GET') {
    if (!isAdminRole(user)) { res.writeHead(403); return res.end('Admin access only.'); }
    return sendHtml(res, await renderActivityLog(user, activityFiltersFrom(parsed.searchParams)));
  }

  if (parsed.pathname === '/admin/activity-log.csv' && req.method === 'GET') {
    if (!isAdminRole(user)) { res.writeHead(403); return res.end('Admin access only.'); }
    const filters = activityFiltersFrom(parsed.searchParams);
    const lookups = await activityLookups(await allEmployees());
    const rows = await queryActivity(filters);
    await logAdminAction(user.username, 'download_report', 'activity_log', `${filters.from}..${filters.to}`, filters.employeeId || '', filters.employeeId || null);
    return sendCsv(res, `activity-log-${filters.from}-to-${filters.to}.csv`,
      toCsv(ACTIVITY_CSV_HEADERS, rows.map(r => activityCsvRow(r, lookups))));
  }

  if (parsed.pathname === '/admin/remote-punches' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const punches = await db.prepare(
      // A remote punch made at another branch is a deviation, listed on Deviations instead.
      `SELECT * FROM punches WHERE source IN (${REMOTE_SOURCE_VALUES.map(() => '?').join(',')}) AND COALESCE(branch, '') = '' ORDER BY timestamp DESC LIMIT ?`
    ).all(...REMOTE_SOURCE_VALUES, REMOTE_PUNCH_LOG_LIMIT);
    return sendHtml(res, await renderAdminRemotePunches(punches, user));
  }

  if (parsed.pathname === '/admin/deviations' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const today = todayStr();
    const from = isDate(parsed.searchParams.get('from')) ? parsed.searchParams.get('from') : `${today.slice(0, 7)}-01`;
    const to = isDate(parsed.searchParams.get('to')) ? parsed.searchParams.get('to') : today;
    return sendHtml(res, await renderAdminDeviations(user, { from, to }));
  }

  if (parsed.pathname === '/admin/deviations/decide' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const employeeId = String(form.employee_id || '');
    const date = String(form.date || '');
    const decision = String(form.decision || '');
    if (isOwnRequest(user, employeeId)) return sendOwnRequest(res, user, '/admin/deviations', 'deviations');
    const employee = await getEmployee(employeeId);
    const isDeviationDay = /^\d{4}-\d{2}-\d{2}$/.test(date) && !!(await db.prepare(
      'SELECT 1 FROM punches WHERE employee_id = ? AND timestamp LIKE ? AND deviation = 1 LIMIT 1'
    ).get(employeeId, `${date}%`));
    if (!employee || !isDeviationDay || !['accepted', 'absent', 'half_day', 'undo'].includes(decision)) {
      res.writeHead(400); return res.end('Not a deviation day, or not a decision.');
    }
    if (decision === 'undo') {
      await db.prepare('DELETE FROM deviation_reviews WHERE employee_id = ? AND date = ?').run(employeeId, date);
      await logAdminAction(user.username, 'deviation_undo', 'deviation', `${employeeId}:${date}`, '', employeeId);
    } else {
      await db.prepare(
        'INSERT INTO deviation_reviews (employee_id, date, decision, reviewed_by, reviewed_at) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT(employee_id, date) DO UPDATE SET decision = excluded.decision, reviewed_by = excluded.reviewed_by, reviewed_at = excluded.reviewed_at'
      ).run(employeeId, date, decision, user.username, formatTimestamp(new Date()));
      await logAdminAction(user.username, `deviation_${decision}`, 'deviation', `${employeeId}:${date}`, DEVIATION_DECISION_LABELS[decision], employeeId);
      if (decision !== 'accepted') {
        const where = [...new Set((await getPunchesForDay(employeeId, date)).filter(p => p.deviation).map(p => p.branch))].join(', ');
        await createNotification(employeeId, `Your attendance on ${date} was marked ${decision === 'absent' ? 'Absent' : 'Half Day'}: you punched at ${where}, which isn't your branch${employeeBranches(employee.branch).names.length ? ` (${employeeBranchLabel(employee.branch)})` : ''}.`);
      }
    }
    const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '');
    const back = isDate(form.from) && isDate(form.to) ? `?from=${form.from}&to=${form.to}` : '';
    res.writeHead(303, { Location: backTo(form, `/admin/deviations${back}`) });
    return res.end();
  }

  // Retired: on-site duty became remote punching from the Dashboard's Punch button.
  if (parsed.pathname === '/onsite' && req.method === 'GET') {
    res.writeHead(302, { Location: isManagementRole(user) ? '/admin/remote-punches' : '/dashboard' });
    return res.end();
  }

  if (parsed.pathname === '/field-trip' && req.method === 'GET') {
    if (!CONFIG.LOCATIONIQ_API_KEY) { res.writeHead(404); return res.end('Not found'); }
    if (isManagementRole(user)) {
      const trips = await db.prepare('SELECT * FROM field_trips ORDER BY id DESC LIMIT 200').all();
      return sendHtml(res, await renderAdminFieldTrips(trips, user));
    }
    const employeeId = user.employeeId;
    const trips = await db.prepare('SELECT * FROM field_trips WHERE employee_id = ? ORDER BY id DESC LIMIT 20').all(employeeId);
    return sendHtml(res, await renderFieldTrip(employeeId, trips, user));
  }

  // A field trip photo. Managers see every trip's; an employee sees only their own.
  if (parsed.pathname === '/field-trip/photo' && req.method === 'GET') {
    const photo = await db.prepare('SELECT * FROM field_trip_photos WHERE id = ?').get(parsed.searchParams.get('id'));
    if (!photo || (!isManagementRole(user) && photo.employee_id !== user.employeeId)) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': photo.content_type,
      'Content-Length': photo.size_bytes,
      'Content-Disposition': `inline; filename="${String(photo.filename).replace(/["\r\n]/g, '')}"`,
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
    });
    return res.end(Buffer.isBuffer(photo.data) ? photo.data : Buffer.from(photo.data));
  }

  if (parsed.pathname === '/field-trip/decide' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Only an admin or manager can approve or reject field trips.'); }
    const form = await readFormBody(req);
    const id = form.id;
    const trip = await db.prepare('SELECT * FROM field_trips WHERE id = ?').get(id);
    if (!trip) { res.writeHead(404); return res.end('Unknown field trip'); }
    const decision = readDecision(form);
    if (decision.error) return sendDecisionError(res, user, decision.error, backTo(form, '/field-trip'), 'field-trip');
    if (isOwnRequest(user, trip.employee_id)) return sendOwnRequest(res, user, backTo(form, '/field-trip'), 'field-trip');

    const suffix = decisionNoteSuffix(decision.note, user.username);
    const summary = `${trip.employee_id}: ${trip.date}, ${trip.distance_km}km${trip.amount != null ? ` (${formatInr(trip.amount)})` : ''} · ${decision.note}`;
    const described = tripSummaryText(trip);

    if (!(await claimDecision('field_trips', id, decision.action === 'approve' ? 'approved' : 'rejected', decision.note, user))) {
      return sendAlreadyDecided(res, user, 'field_trips', id, decision.note, backTo(form, '/field-trip'), 'field-trip');
    }
    if (decision.action === 'approve') {
      await createNotification(trip.employee_id, `Your field trip on ${trip.date} (${described}) has been approved for reimbursement.${suffix}`);
      await logAdminAction(user.username, 'approve', 'field_trip', id, summary, trip.employee_id);
    } else {
      await createNotification(trip.employee_id, `Your field trip on ${trip.date} (${described}) was not approved for reimbursement.${suffix} You can submit it again from the Field Trips page.`);
      await logAdminAction(user.username, 'reject', 'field_trip', id, summary, trip.employee_id);
    }
    res.writeHead(302, { Location: backTo(form, '/field-trip') });
    return res.end();
  }

  // Submitting a rejected trip again: the same trip (date, route, distance) with a new
  // reason, as a fresh pending row pointing back at the rejected one.
  if (parsed.pathname === '/field-trip/reapply' && req.method === 'POST') {
    if (user.role !== 'employee') { res.writeHead(403); return res.end('Only the employee can submit their trip again.'); }
    const form = await readFormBody(req);
    const lang = langOf(user);
    const reapply = await resolveReapply('field_trips', form.previous_request_id, user.employeeId);
    const reason = cleanNote(form.reason);
    const errorKey = reapply.errorKey || (!reapply.previous && 'notes.err_reapply_unknown')
      || (reason.error && (reason.error === 'notes.err_too_long' ? 'notes.err_too_long' : 'notes.err_reason_required'));
    if (errorKey) {
      const trips = await db.prepare('SELECT * FROM field_trips WHERE employee_id = ? ORDER BY id DESC LIMIT 20').all(user.employeeId);
      return sendHtml(res, await renderFieldTrip(user.employeeId, trips, user, t(lang, errorKey, { max: NOTE_MAX_LENGTH })));
    }
    const previous = reapply.previous;
    // Same trip, so the same stops, rate and amount it was first submitted with, and the
    // same photos copied onto the new attempt.
    const now = formatTimestamp(new Date());
    const filed = await insertFollowUp(() => db.prepare(
      `INSERT INTO field_trips (employee_id, date, recorded_at, from_address, to_address, distance_km, reason, previous_request_id, stops, round_trip, rate_per_km, amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(previous.employee_id, previous.date, now, previous.from_address, previous.to_address, previous.distance_km, reason.value, previous.id,
      previous.stops || null, previous.round_trip || 0, previous.rate_per_km == null ? null : previous.rate_per_km, previous.amount == null ? null : previous.amount));
    if (filed.duplicate) {
      const trips = await db.prepare('SELECT * FROM field_trips WHERE employee_id = ? ORDER BY id DESC LIMIT 20').all(user.employeeId);
      return sendHtml(res, await renderFieldTrip(user.employeeId, trips, user, t(lang, 'notes.err_reapply_done')));
    }
    const inserted = filed.result;
    await db.prepare(
      `INSERT INTO field_trip_photos (trip_id, employee_id, filename, content_type, size_bytes, data, uploaded_at)
       SELECT ?, employee_id, filename, content_type, size_bytes, data, uploaded_at FROM field_trip_photos WHERE trip_id = ? ORDER BY id`
    ).run(inserted.lastInsertRowid, previous.id);
    startRequestAlert('field_trips', inserted.lastInsertRowid);
    await logActivity('field_trip', previous.employee_id, `Submitted again: ${tripSummaryText(previous)} · ${reason.value}`);
    res.writeHead(302, { Location: '/field-trip' });
    return res.end();
  }

  if (parsed.pathname === '/notifications' && req.method === 'GET') {
    if (isManagementRole(user)) {
      // Admin is browsing everyone's notifications, not acknowledging their own —
      // must not mark other employees' notifications as read on their behalf.
      return sendHtml(res, await renderAdminNotifications(await getAllNotifications(), user));
    }
    const employeeId = await resolveEmployeeId();
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const notifications = await getNotifications(employeeId);
    await db.prepare('UPDATE notifications SET read = 1 WHERE employee_id = ?').run(employeeId);
    return sendHtml(res, await renderNotifications(employee, notifications, user));
  }

  // Retired — merged into /dashboard. Redirect so old links/bookmarks still land somewhere useful.
  if (parsed.pathname === '/admin/attendance' && req.method === 'GET') {
    const dateStr = parsed.searchParams.get('date');
    res.writeHead(302, { Location: dateStr ? `/dashboard?date=${encodeURIComponent(dateStr)}` : '/dashboard' });
    return res.end();
  }

  // Retired — merged into /leave. Redirect so old links/bookmarks still land somewhere useful.
  if (parsed.pathname === '/admin/leave' && req.method === 'GET') {
    res.writeHead(302, { Location: '/leave' });
    return res.end();
  }

  // Retired path (renamed to the fuller Employee Registration form/tab) — redirect
  // so any old bookmark/link still lands somewhere useful.
  if (parsed.pathname === '/admin/add-employee' && req.method === 'GET') {
    res.writeHead(302, { Location: '/admin/employee-registration' });
    return res.end();
  }

  // The one time a manager's login code is on screen. Rendered straight from the POST that
  // made it, and kept out of the browser's cache.
  async function showLoginCode(employeeId, signedOut, error = null) {
    const account = await db.prepare('SELECT * FROM users WHERE employee_id = ?').get(employeeId);
    const code = await issueManagerCode(account);
    // Derived from the request itself rather than a fixed constant — this app has no
    // single canonical hostname (custom domain vs. the vercel.app one), so whichever
    // host the admin is actually browsing on is the one the employee should be told.
    const proto = req.headers['x-forwarded-proto'] || 'https';
    res.setHeader('Cache-Control', 'no-store');
    const details = { ...(await getEmployee(employeeId)), code, signedOut, loginUrl: `${proto}://${req.headers.host}` };
    return sendHtml(res, await renderEmployeeRegistration(user, error, details));
  }
  // Emails the link that verifies the address on file. Returns an i18n error key or null.
  async function emailVerifyLink(employee) {
    const account = await db.prepare('SELECT * FROM users WHERE employee_id = ?').get(employee.id);
    return account ? await sendVerifyLink(req, { account, employee, email: employee.email }) : 'auth.error_send';
  }

  if (parsed.pathname === '/admin/employee-registration' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const renamedEmployee = await getEmployee(parsed.searchParams.get('renamed'));
    const renamed = renamedEmployee
      ? { id: renamedEmployee.id, name: renamedEmployee.name, from: parsed.searchParams.get('from') || '' }
      : null;
    try { await settleLeavers(); } catch (err) { console.error('settling leavers failed:', err.message); }
    return sendHtml(res, await renderEmployeeRegistration(user, null, null, renamed,
      { show: parsed.searchParams.get('show'), notice: await removalNotice(parsed.searchParams) }));
  }

  if (parsed.pathname === '/admin/employee-registration' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBodyLists(req);
    const name = (form.name || '').trim();
    const role = (form.role || '').trim();
    const designation = (form.designation || '').trim();
    const reportsTo = (form.reports_to || '').trim();
    const dateJoined = (form.date_joined || '').trim();
    const email = (form.email || '').trim();
    // Defaults to 'employee' on anything unrecognized rather than erroring the whole
    // registration over it — this field only controls in-app permissions, never
    // employment data, so failing safe (least privilege) beats blocking the form.
    const accountRole = ACCOUNT_ROLES.includes(form.account_role) ? form.account_role : 'employee';
    if (!name || !dateJoined) {
      return sendHtml(res, await renderEmployeeRegistration(user, 'Name and date joined are both required.'));
    }
    const mobile = normalizeMobile(form.mobile);
    if (!mobile) {
      return sendHtml(res, await renderEmployeeRegistration(user, 'Enter a valid 10-digit mobile number.'));
    }
    // Without one they can't log in unless a manager gives them a code each time.
    if (!isValidEmail(email) || email.length > 200) {
      return sendHtml(res, await renderEmployeeRegistration(user, 'Enter a valid email address. Their login codes are sent there.'));
    }
    if (role && !EMPLOYMENT_TYPES.includes(role)) {
      return sendHtml(res, await renderEmployeeRegistration(user, 'Unknown role.'));
    }
    const { value: branch, error: branchError } = branchFromForm(form);
    if (branchError) {
      return sendHtml(res, await renderEmployeeRegistration(user, branchError));
    }
    const shift = shiftFromForm(form, branch);
    if (shift.error) {
      return sendHtml(res, await renderEmployeeRegistration(user, shift.error));
    }
    const shiftStart = shift.start;
    const shiftEnd = shift.end;
    if (reportsTo && !(await currentEmployees()).some(e => e.id === reportsTo)) {
      return sendHtml(res, await renderEmployeeRegistration(user, 'Unknown "reports to" employee.'));
    }
    const employeeNumber = parseEmployeeNumber(form.employee_number);
    if (!employeeNumber) {
      return sendHtml(res, await renderEmployeeRegistration(user, 'Enter the Emp ID # as a number, e.g. 15.'));
    }
    const id = formatEmployeeId(employeeNumber);
    const holder = await employeeIdHolder(id);
    if (holder) {
      return sendHtml(res, await renderEmployeeRegistration(user, `${id} is already used by ${holder}. Check the Emp ID # against HR records.`));
    }
    // Employee row, leave balances and login go in together — a half-registered
    // employee with no login (or a login with no employee) would need hand repair.
    try {
      await db.batch([
        {
          sql: 'INSERT INTO employees (id, name, shift_start, shift_end, shift_custom, date_joined, role, designation, branch, reports_to, mobile, email) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          args: [id, name, shiftStart, shiftEnd, shift.custom ? 1 : 0, dateJoined, role || null, designation || null, branch || null, reportsTo || null, mobile, email],
        },
        ...BALANCE_POOL_LEAVE_TYPES.map(type => ({
          sql: 'INSERT INTO leave_balances (employee_id, leave_type, balance) VALUES (?, ?, ?)',
          args: [id, type, DEFAULT_LEAVE_BALANCE[type]],
        })),
        {
          sql: 'INSERT INTO users (username, password_hash, role, employee_id, must_change_password) VALUES (?, ?, ?, ?, 0)',
          // The column can't be empty, so it holds a password nobody knows.
          args: [id, hashPassword(crypto.randomBytes(32).toString('hex')), accountRole, id],
        },
      ]);
    } catch (err) {
      // Two admins registering the same Emp ID # at the same moment — the check above
      // passed for both, the database let only one through.
      if (/unique constraint/i.test(err && err.message || '')) {
        return sendHtml(res, await renderEmployeeRegistration(user, `${id} was just taken by another registration. Check the Emp ID # and try again.`));
      }
      throw err;
    }
    await logAdminAction(user.username, 'add_employee', 'employee', id, `${name} (${accountRole})`);
    // This form again (not the dashboard) so the admin sees what to tell the employee.
    // They verify their email by link; a code is only needed when no email can be sent.
    if (!accountEmailOn()) return showLoginCode(id, false);
    const registered = await getEmployee(id);
    if (await emailVerifyLink(registered)) {
      return showLoginCode(id, false, `${name} is registered, but the verification email to ${email} couldn't be sent. Check the address, and give them the login code below for now.`);
    }
    return sendHtml(res, await renderEmployeeRegistration(user, null, { ...registered, verifySent: true, registered: true }));
  }

  if (parsed.pathname === '/admin/employee/send-verification' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const employee = await getEmployee(form.employee_id);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    if (hasLeft(employee, todayStr())) {
      return sendHtml(res, await renderEmployeeRegistration(user, `${employee.name} has left, so they can't log in. Bring them back first.`, null, null, { show: 'left' }));
    }
    // `email` is the address the manager was looking at. Vouching for one that has changed
    // since would let whoever changed it in, so they're shown the page again instead.
    const verified = (employee.confirmed_email || '').toLowerCase() === (employee.email || '').toLowerCase();
    if (!employee.email || employee.email !== form.email || verified) {
      return sendHtml(res, await renderEmployeeRegistration(user, `${employee.name}'s email has changed since you opened this page. Check it below and try again.`));
    }
    // Vouching for your own address is for another manager, like any other approval.
    if (Number(employee.email_unvouched) && employee.id === user.employeeId) {
      return sendHtml(res, await renderEmployeeRegistration(user, 'You entered this email yourself, so another manager has to send the link. Or verify it now from your dashboard.'));
    }
    if (await emailVerifyLink(employee)) {
      return sendHtml(res, await renderEmployeeRegistration(user, `The email to ${employee.email} couldn't be sent. Check the address, or try again later.`));
    }
    await db.prepare('UPDATE employees SET email_unvouched = 0 WHERE id = ? AND email = ?').run(employee.id, employee.email);
    await logAdminAction(user.username, 'send_verification', 'employee', employee.id, employee.name);
    return sendHtml(res, await renderEmployeeRegistration(user, null, { ...employee, verifySent: true }));
  }

  if (parsed.pathname === '/admin/employee/email-approval' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    if (form.decision !== 'approve' && form.decision !== 'decline') { res.writeHead(400); return res.end('Unknown decision'); }
    await decideEmailApproval(req, user, Number(form.id), form.decision === 'approve');
    res.writeHead(302, { Location: backTo(form, '/admin/employee-registration') });
    return res.end();
  }

  // --- Removing an employee (see employment.js) ---
  if (['/admin/employee/remove', '/admin/employee/cancel-leaving', '/admin/employee/bring-back', '/admin/employee/delete'].includes(parsed.pathname)) {
    const action = parsed.pathname.slice('/admin/employee/'.length);
    const isPost = req.method === 'POST';
    if (!isPost && !(req.method === 'GET' && (action === 'remove' || action === 'bring-back'))) { res.writeHead(405); return res.end('Method not allowed'); }
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = isPost ? await readFormBody(req) : {};
    const employee = await getEmployee(isPost ? form.employee_id : parsed.searchParams.get('employee_id'));
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const { id, name } = employee;
    const today = todayStr();
    const backToList = (query) => { res.writeHead(302, { Location: `/admin/employee-registration?${new URLSearchParams(query)}` }); return res.end(); };

    if (action === 'cancel-leaving') {
      // Only before they have gone; after that it is "Bring back".
      if (employee.last_day && !hasLeft(employee, today)) {
        await db.batch([returnStatement(employee)]);
        await logAdminAction(user.username, 'cancel_leaving', 'employee', id, `${name}: last working day was to be ${employee.last_day}`);
      }
      return backToList({ staying: id });
    }

    if (action === 'bring-back') {
      if (!hasLeft(employee, today)) return backToList({});
      if (!isPost) return sendHtml(res, await renderBringBack(employee, user));
      if (!isDate(form.from) || form.from <= employee.last_day) {
        return sendHtml(res, await renderBringBack(employee, user, { error: `Choose a day after ${dayText(employee.last_day)}, their last working day.` }));
      }
      const workedDays = await daysPunchedAfter(db, id, employee.last_day, form.from);
      if (workedDays && form.confirm_away !== form.from) {
        return sendHtml(res, await renderBringBack(employee, user, { error: 'Please check the first day back.', from: form.from, workedDays }));
      }
      await db.batch([returnStatement(employee, form.from)]);
      await logAdminAction(user.username, 'bring_back', 'employee', id, `${name}: back from ${form.from}, last working day was ${employee.last_day}`);
      return backToList({ back: id });
    }

    // Both ways of removing someone. Nobody removes themselves: they'd be logged out of
    // the only page that can undo it.
    if (user.employeeId === id) { res.writeHead(403); return res.end("You can't remove yourself. Ask another manager or the main admin."); }

    if (action === 'delete') {
      if (!isAdminRole(user)) { res.writeHead(403); return res.end('Only the main admin can delete an employee.'); }
      const refuse = async (error) => sendHtml(res, await renderRemoveEmployee(employee, user, { error, form: { mode: 'delete' } }));
      if ((form.typed_id || '').trim().toUpperCase() !== id.toUpperCase()) return refuse(`Type ${id} exactly to confirm.`);
      const blocker = deleteBlocker(await recordCounts(db, id));
      if (blocker) return refuse(`${name} can't be deleted: ${blocker}.`);
      await db.batch(deleteStatements(id));
      if (await getEmployee(id)) return refuse(`${name} can't be deleted: something was recorded for them just now.`);
      await logAdminAction(user.username, 'delete_employee', 'employee', id, `${name} (${id})`, `${id} (deleted)`);
      return backToList({ deleted: id });
    }

    if (employee.last_day) return backToList(hasLeft(employee, today) ? { show: 'left' } : {});
    if (!isPost) return sendHtml(res, await renderRemoveEmployee(employee, user));
    const refuse = async (error, extra = {}) => sendHtml(res, await renderRemoveEmployee(employee, user, { error, form, ...extra }));
    const lastDay = form.last_day;
    if (!isDate(lastDay)) return refuse('Choose their last working day.');
    if (employee.date_joined && lastDay < employee.date_joined) return refuse(`Choose a last working day on or after ${dayText(employee.date_joined)}, when they joined.`);
    const reason = LEAVING_REASONS.includes(form.reason) ? form.reason : '';
    const hasTeam = (await currentEmployees()).some(e => e.reports_to === id);
    const newManager = form.handover_to && form.handover_to !== 'none' ? await getEmployee(form.handover_to) : null;
    if (hasTeam && !form.handover_to) return refuse('Choose who takes over their team.');
    if (hasTeam && form.handover_to !== 'none' && (!newManager || newManager.id === id || newManager.last_day)) return refuse('Choose someone who still works here to take over their team.');
    const laterDays = await daysPunchedAfter(db, id, lastDay);
    if (laterDays && form.confirm_later !== lastDay) return refuse('Please check the last working day.', { laterDays });

    await db.batch([markAsLeftStatement(id, { lastDay, stopNow: lastDay === today && form.stop_now === '1', reason, handoverTo: newManager ? newManager.id : '' })]);
    await settleLeavers();
    await logAdminAction(user.username, 'mark_left', 'employee', id,
      [`${name}: last working day ${lastDay}`, reason, newManager && `team moves to ${newManager.name}`].filter(Boolean).join(' · '));
    return backToList({ left: id, ...(hasLeft(await getEmployee(id), today) ? { show: 'left' } : {}) });
  }

  if (parsed.pathname === '/admin/employee/login-code' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const employeeId = form.employee_id;
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const account = await db.prepare('SELECT id FROM users WHERE employee_id = ?').get(employeeId);
    if (!account) { res.writeHead(404); return res.end('This employee has no login'); }
    if (hasLeft(employee, todayStr())) {
      return sendHtml(res, await renderEmployeeRegistration(user, `${employee.name} has left, so they can't log in. Bring them back first.`, null, null, { show: 'left' }));
    }
    // Also revokes any session the employee currently holds: if this is because the phone
    // was lost, leaving it signed in would defeat the point.
    // The confirmed email goes too: if someone else switched it to their own address, they
    // would otherwise keep getting this person's login codes. They confirm one again.
    await db.batch([
      { sql: 'DELETE FROM sessions WHERE employee_id = ?', args: [employeeId] },
      { sql: 'UPDATE employees SET confirmed_email = NULL WHERE id = ?', args: [employeeId] },
      { sql: 'UPDATE email_codes SET used_at = ? WHERE user_id = ? AND used_at IS NULL', args: [Date.now(), account.id] },
      closeVerifications(account.id),
    ]);
    await logAdminAction(user.username, 'give_login_code', 'employee', employeeId, employee.name);
    return showLoginCode(employeeId, true);
  }

  // Two trust levels, same shape as /api/punch: an employee's own logged-in session
  // (restricted below to their own employee_id) or a management session (may specify
  // any employee_id, to upload on someone's behalf). There is no device/API-key path
  // here — this is not something the biometric device or any external system posts to.
  if (parsed.pathname === '/api/employee-documents/upload' && req.method === 'POST') {
    let body;
    try {
      body = await readDocumentUploadBody(req);
    } catch (err) {
      if (err && err.statusCode === 413) return sendJson(res, 413, { error: 'File is too large.' });
      return sendJson(res, 400, { error: 'Invalid request body.' });
    }
    const { employee_id, doc_type, filename, content_type, data_base64 } = body;
    if (!employee_id || !doc_type || !filename || !content_type || !data_base64) {
      return sendJson(res, 400, { error: 'employee_id, doc_type, filename, content_type, and data_base64 are all required.' });
    }
    if (user.role === 'employee') {
      if (employee_id !== user.employeeId) {
        logSecurityEvent('document_upload_auth_failed', { ip: getClientIp(req), reason: 'session employee_id mismatch', sessionEmployeeId: user.employeeId, requestedEmployeeId: employee_id });
        return sendJson(res, 403, { error: 'You can only upload your own documents.' });
      }
    } else if (!isManagementRole(user)) {
      return sendJson(res, 403, { error: 'Admin or manager access only.' });
    }
    if (!DOCUMENT_TYPE_KEYS.includes(doc_type)) {
      return sendJson(res, 400, { error: 'Unknown document type.' });
    }
    if (!ALLOWED_DOCUMENT_CONTENT_TYPES.includes(content_type)) {
      return sendJson(res, 400, { error: 'Only JPEG, PNG, WebP, or PDF files are accepted.' });
    }
    const employee = await getEmployee(employee_id);
    if (!employee) { return sendJson(res, 404, { error: 'Unknown employee.' }); }
    let data;
    try {
      data = Buffer.from(data_base64, 'base64');
    } catch {
      return sendJson(res, 400, { error: 'Could not decode the uploaded file.' });
    }
    // The 3MB body allowance above covers base64 overhead loosely — the real limit
    // that matters is the decoded file size, checked here precisely.
    if (data.length === 0 || data.length > MAX_DOCUMENT_BYTES) {
      return sendJson(res, 413, { error: `File must be between 1 byte and ${Math.floor(MAX_DOCUMENT_BYTES / (1024 * 1024))}MB.` });
    }
    await db.prepare(
      'INSERT INTO employee_documents (employee_id, doc_type, filename, content_type, size_bytes, data, uploaded_by, uploaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(employee_id, doc_type, String(filename).slice(0, 255), content_type, data.length, data, user.username, formatTimestamp(new Date()));
    const docSummary = `${DOCUMENT_TYPES.find(d => d.key === doc_type).label}: ${filename}`;
    // Employees upload their own paperwork too — that isn't an admin action.
    if (isManagementRole(user)) await logAdminAction(user.username, 'upload_document', 'employee', employee_id, docSummary);
    else await logActivity('document_uploaded', employee_id, docSummary);
    return sendJson(res, 200, { ok: true });
  }

  // Employee's own view — upload only, no view/download of what's already on file
  // (that is deliberately management-only, see /admin/employee/documents below).
  if (parsed.pathname === '/documents' && req.method === 'GET') {
    if (user.role !== 'employee') { res.writeHead(403); return res.end("This page is for an employee's own documents."); }
    const employee = await getEmployee(user.employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const existing = await db.prepare('SELECT doc_type, filename, uploaded_at FROM employee_documents WHERE employee_id = ? ORDER BY uploaded_at DESC').all(user.employeeId);
    return sendHtml(res, await renderEmployeeDocuments(employee, existing, user));
  }

  // Management view — the only place any of these files can actually be seen again.
  if (parsed.pathname === '/admin/employee/documents' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const employee = await getEmployee(parsed.searchParams.get('employee_id'));
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const docs = await db.prepare('SELECT id, doc_type, filename, content_type, size_bytes, uploaded_by, uploaded_at FROM employee_documents WHERE employee_id = ? ORDER BY uploaded_at DESC').all(employee.id);
    return sendHtml(res, await renderAdminEmployeeDocuments(employee, docs, user));
  }

  if (parsed.pathname === '/admin/employee/documents/download' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const doc = await db.prepare('SELECT * FROM employee_documents WHERE id = ?').get(parsed.searchParams.get('id'));
    if (!doc) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': doc.content_type,
      'Content-Length': doc.size_bytes,
      // inline (not attachment) so an image/PDF opens in the browser tab rather than
      // forcing a download dialog; the filename still comes along either way.
      'Content-Disposition': `inline; filename="${String(doc.filename).replace(/"/g, '')}"`,
    });
    return res.end(Buffer.isBuffer(doc.data) ? doc.data : Buffer.from(doc.data));
  }

  if (parsed.pathname === '/admin/employee/edit' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const employee = await getEmployee(parsed.searchParams.get('employee_id'));
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    return sendHtml(res, await renderEditEmployee(employee, user));
  }

  if (parsed.pathname === '/admin/employee/edit' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBodyLists(req);
    const employeeId = form.employee_id;
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const name = (form.name || '').trim();
    const role = (form.role || '').trim();
    const designation = (form.designation || '').trim();
    const reportsTo = (form.reports_to || '').trim();
    const dateJoined = (form.date_joined || '').trim();
    const email = (form.email || '').trim();
    if (!name || !dateJoined) {
      return sendHtml(res, await renderEditEmployee(employee, user, 'Name and date joined are both required.'));
    }
    const mobile = normalizeMobile(form.mobile);
    if (!mobile) {
      return sendHtml(res, await renderEditEmployee(employee, user, 'Enter a valid 10-digit mobile number.'));
    }
    if (email && !isValidEmail(email)) {
      return sendHtml(res, await renderEditEmployee(employee, user, 'Enter a valid email address.'));
    }
    if (role && !EMPLOYMENT_TYPES.includes(role)) {
      return sendHtml(res, await renderEditEmployee(employee, user, 'Unknown role.'));
    }
    // Also accepts branches already on file for this employee, even if they've since
    // been renamed or removed from the configured list — otherwise editing any other
    // field on this employee (or just re-saving the form untouched) would be blocked
    // with "Unknown branch." until the admin manually picks currently-valid ones.
    const { value: branch, error: branchError } = branchFromForm(form, employee.branch);
    if (branchError) {
      return sendHtml(res, await renderEditEmployee(employee, user, branchError));
    }
    const shift = shiftFromForm(form, branch, employee);
    if (shift.error) {
      return sendHtml(res, await renderEditEmployee(employee, user, shift.error));
    }
    if (reportsTo === employeeId) {
      return sendHtml(res, await renderEditEmployee(employee, user, 'An employee cannot report to themselves.'));
    }
    if (reportsTo && !(await currentEmployees()).some(e => e.id === reportsTo)) {
      return sendHtml(res, await renderEditEmployee(employee, user, 'Unknown "reports to" employee.'));
    }
    // A blank/absent field (an old cached form) keeps the current id; anything typed
    // must be a valid number.
    const employeeNumber = (form.employee_number || '').trim() ? parseEmployeeNumber(form.employee_number) : null;
    if ((form.employee_number || '').trim() && !employeeNumber) {
      return sendHtml(res, await renderEditEmployee(employee, user, 'Enter the Emp ID # as a number, e.g. 15.'));
    }
    const newId = employeeNumber ? formatEmployeeId(employeeNumber) : employeeId;
    if (newId !== employeeId) {
      const holder = await employeeIdHolder(newId);
      if (holder) {
        return sendHtml(res, await renderEditEmployee(employee, user, `${newId} is already used by ${holder}. Change that employee's Emp ID # first.`));
      }
    }
    const currentAccountRole = await accountRoleForEmployee(employeeId);
    // Same "absent or invalid keeps the current value" rule as branch above — an old
    // cached form or a stray request without this field must not silently demote
    // someone, since account_role governs what the employee's login can do.
    const accountRole = ACCOUNT_ROLES.includes(form.account_role) ? form.account_role : currentAccountRole;
    // What this save changes, for the Activity Log. Emp ID # and account role have
    // entries of their own below, so they aren't repeated here.
    const nameOfId = async (id) => { if (!id) return ''; const e = await getEmployee(id); return e ? e.name : id; };
    const showShift = (start, end, custom) => (start && end ? `${start}–${end} (${Number(custom) ? 'custom' : 'branch timings'})` : '');
    const editChanges = fieldChanges([
      { label: 'Name', from: employee.name, to: name },
      { label: 'Shift', from: showShift(employee.shift_start, employee.shift_end, employee.shift_custom), to: showShift(shift.start, shift.end, shift.custom) },
      { label: 'Branch', from: employeeBranchLabel(employee.branch), to: employeeBranchLabel(branch) },
      { label: 'Designation', from: employee.designation, to: designation },
      { label: 'Employment type', from: employee.role, to: role },
      { label: 'Reports to', from: await nameOfId(employee.reports_to), to: await nameOfId(reportsTo) },
      { label: 'Date joined', from: employee.date_joined, to: dateJoined },
      { label: 'Mobile', from: employee.mobile, to: mobile },
      { label: 'Email', from: employee.email, to: email },
    ]);
    await db.prepare(
      'UPDATE employees SET name = ?, shift_start = ?, shift_end = ?, shift_custom = ?, date_joined = ?, role = ?, designation = ?, branch = ?, reports_to = ?, mobile = ?, email = ? WHERE id = ?'
    ).run(name, shift.start, shift.end, shift.custom ? 1 : 0, dateJoined, role || null, designation || null, branch || null, reportsTo || null, mobile, email || null, employeeId);
    const emailChanged = email !== (employee.email || '');
    if (emailChanged) {
      // Typed by a manager, so vouched for. Links to the old address, and requests the
      // employee made to use another one, are settled by this.
      await db.prepare('UPDATE employees SET email_unvouched = 0 WHERE id = ?').run(employeeId);
      await db.prepare('UPDATE email_verifications SET closed_at = ? WHERE closed_at IS NULL AND user_id IN (SELECT id FROM users WHERE employee_id = ?)').run(Date.now(), employeeId);
      // A code already sent was for the address just replaced. The verified address keeps
      // working until the employee verifies the new one; removing the email removes both.
      await db.prepare('UPDATE email_codes SET used_at = ? WHERE used_at IS NULL AND user_id IN (SELECT id FROM users WHERE employee_id = ?)').run(Date.now(), employeeId);
      if (!email) {
        await db.prepare('UPDATE employees SET confirmed_email = NULL WHERE id = ?').run(employeeId);
        await db.prepare('UPDATE login_codes SET used_at = ? WHERE used_at IS NULL AND user_id IN (SELECT id FROM users WHERE employee_id = ?)').run(Date.now(), employeeId);
      }
    }
    if (newId !== employeeId) {
      try {
        await db.batch(renameEmployeeStatements(employeeId, newId));
      } catch (err) {
        if (/unique constraint/i.test(err && err.message || '')) {
          return sendHtml(res, await renderEditEmployee(await getEmployee(employeeId), user, `${newId} was just taken, so the Emp ID # was not changed. Check it and try again.`));
        }
        throw err;
      }
      await logAdminAction(user.username, 'change_employee_id', 'employee', newId, `${name}: ${employeeId} -> ${newId}`);
    }
    if (accountRole !== currentAccountRole) {
      await db.prepare('UPDATE users SET role = ? WHERE employee_id = ?').run(accountRole, newId);
      // Session role is copied in at login time, not re-read per request — without this,
      // the old permission level would keep working until the account's next login.
      await db.prepare('DELETE FROM sessions WHERE employee_id = ?').run(newId);
      await logAdminAction(user.username, 'change_account_role', 'employee', newId, `${name}: ${currentAccountRole} -> ${accountRole}`);
    }
    // A save that only changed the Emp ID # or account role is already fully described
    // by those entries; one that changed nothing at all still says so.
    if (editChanges.length || (newId === employeeId && accountRole === currentAccountRole)) {
      await logAdminAction(user.username, 'edit_employee', 'employee', newId, name, newId, editChanges);
    }
    if (emailChanged && email && accountEmailOn()) {
      const saved = await getEmployee(newId);
      if (LOGIN_CODES.emailState(saved) !== 'confirmed' && !hasLeft(saved, todayStr())) {
        const failed = await emailVerifyLink(saved);
        const renamed = newId !== employeeId ? { id: newId, name, from: employeeId } : null;
        return sendHtml(res, await renderEmployeeRegistration(user,
          failed ? `Saved, but the verification email to ${email} couldn't be sent. Check the address, or try again later.` : null,
          failed ? null : { ...saved, verifySent: true }, renamed));
      }
    }
    res.writeHead(302, {
      Location: newId !== employeeId
        ? `/admin/employee-registration?renamed=${encodeURIComponent(newId)}&from=${encodeURIComponent(employeeId)}`
        : '/admin/employee-registration',
    });
    return res.end();
  }

  // Retired — holidays now live under the Calendar tab's "Company Calendar" view.
  // Redirect so any old bookmark/link still lands somewhere useful.
  if (parsed.pathname === '/admin/holidays' && req.method === 'GET') {
    res.writeHead(302, { Location: '/calendar?view=company' });
    return res.end();
  }

  if (parsed.pathname === '/admin/holidays/add' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const date = (form.date || '').trim();
    const name = (form.name || '').trim();
    const employeeId = form.employee_id || '';
    const now = new Date();
    const contextYear = date.slice(0, 4) || String(now.getFullYear());
    const contextMonth = Number(date.slice(5, 7)) || (now.getMonth() + 1);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !name) {
      return sendHtml(res, await renderCompanyCalendar(Number(contextYear), contextMonth, employeeId, user, 'A valid date and a name are both required.'));
    }
    const existing = await db.prepare('SELECT 1 FROM holidays WHERE date = ?').get(date);
    if (existing) {
      return sendHtml(res, await renderCompanyCalendar(Number(contextYear), contextMonth, employeeId, user, `A holiday is already recorded on ${date}.`));
    }
    await db.prepare('INSERT INTO holidays (date, name) VALUES (?, ?)').run(date, name);
    await logAdminAction(user.username, 'add_holiday', 'holiday', date, name);
    res.writeHead(302, { Location: `/calendar?view=company&year=${contextYear}&month=${contextMonth}&employee_id=${encodeURIComponent(employeeId)}` });
    return res.end();
  }

  if (parsed.pathname === '/admin/holidays/delete' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const date = (form.date || '').trim();
    const returnYear = form.return_year || new Date().getFullYear();
    const returnMonth = form.return_month || (new Date().getMonth() + 1);
    const employeeId = form.employee_id || '';
    await db.prepare('DELETE FROM holidays WHERE date = ?').run(date);
    await logAdminAction(user.username, 'delete_holiday', 'holiday', date, '');
    res.writeHead(302, { Location: `/calendar?view=company&year=${returnYear}&month=${returnMonth}&employee_id=${encodeURIComponent(employeeId)}` });
    return res.end();
  }

  if (parsed.pathname === '/admin/reports' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const { year, month, monthStr } = parseMonthParam(parsed);
    const [statusGrid, leaveRows] = await Promise.all([computeMonthlyStatusGrid(year, month), computeLeaveReport(year, month)]);
    const punchInRows = computePunchInReport(statusGrid);
    const punchInGrid = computePunchInGrid(statusGrid);
    const workingHours = computeWorkingHoursGrid(statusGrid);
    const muster = computeMusterReport(statusGrid);
    return sendHtml(res, await renderReports(monthStr, punchInRows, punchInGrid, workingHours, leaveRows, muster, user));
  }

  // What the daily report email looks like for a given day — read-only, never sends.
  // ?kind=morning|evening&date=YYYY-MM-DD (defaults: morning, today).
  if (parsed.pathname === '/admin/daily-report' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const kind = parsed.searchParams.get('kind') || 'morning';
    const date = parsed.searchParams.get('date') || todayStr();
    if (!Object.hasOwn(DAILY_REPORTS, kind) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      res.writeHead(400); return res.end('kind must be morning or evening, date YYYY-MM-DD.');
    }
    const { report, email } = await renderDailyReport(kind, date);
    if (report.skipped) return sendHtml(res, `<p style="font-family:sans-serif;padding:24px;">No ${kind} report on ${escapeHtml(date)} (${escapeHtml(report.skipped)}).</p>`);
    return sendHtml(res, email.html);
  }

  if (parsed.pathname === '/admin/reports/hours-worked.csv' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const { year, month, monthStr } = parseMonthParam(parsed);
    const grid = computeWorkingHoursGrid(await computeMonthlyStatusGrid(year, month));
    const dayHeaders = Array.from({ length: grid.daysInMonth }, (_, i) => String(i + 1));
    const csv = toCsv(
      ['Employee ID', 'Name', ...dayHeaders, 'Total'],
      grid.rows.map(r => [r.id, r.name, ...r.cells.map(c => c.text), r.total]),
      REPORT_CSV_LEGENDS.hoursWorked
    );
    await logAdminAction(user.username, 'download_report', 'hours_worked_report', monthStr, '');
    return sendCsv(res, `hours-worked-${monthStr}.csv`, csv);
  }

  if (parsed.pathname === '/admin/reports/punch-in.csv' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const { year, month, monthStr } = parseMonthParam(parsed);
    const rows = computePunchInReport(await computeMonthlyStatusGrid(year, month));
    const csv = toCsv(
      ['Employee ID', 'Name', 'Present', 'Late', 'Half Day', 'Absent', 'Total Hours Worked', 'Overtime Hours', 'Missed Check-outs', 'Corrections Used'],
      rows.map(r => [r.id, r.name, r.present, r.late, r.halfDay, r.absent, r.totalHours, r.overtimeHours, r.missedCheckouts, r.correctionsUsed]),
      REPORT_CSV_LEGENDS.punchInSummary
    );
    await logAdminAction(user.username, 'download_report', 'punch_in_report', monthStr, '');
    return sendCsv(res, `punch-in-report-${monthStr}.csv`, csv);
  }

  if (parsed.pathname === '/admin/reports/punch-in-detail.csv' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const { year, month, monthStr } = parseMonthParam(parsed);
    const grid = computePunchInGrid(await computeMonthlyStatusGrid(year, month));
    const dayHeaders = Array.from({ length: grid.daysInMonth }, (_, i) => String(i + 1));
    const csv = toCsv(
      ['Employee ID', 'Name', ...dayHeaders],
      grid.rows.map(r => [r.id, r.name, ...r.cells.map(c => c.text)]),
      REPORT_CSV_LEGENDS.punchInDetail
    );
    await logAdminAction(user.username, 'download_report', 'punch_in_detail_report', monthStr, '');
    return sendCsv(res, `punch-in-detail-${monthStr}.csv`, csv);
  }

  if (parsed.pathname === '/admin/reports/leave.csv' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const { year, month, monthStr } = parseMonthParam(parsed);
    const rows = await computeLeaveReport(year, month);
    const csv = toCsv(
      ['Employee ID', 'Name', ...LEAVE_TYPES, 'Total Days', 'Unpaid Days'],
      rows.map(r => [r.id, r.name, ...LEAVE_TYPES.map(t => r.perType[t] || 0), r.totalDays, r.unpaidDays]),
      REPORT_CSV_LEGENDS.leave
    );
    await logAdminAction(user.username, 'download_report', 'leave_report', monthStr, '');
    return sendCsv(res, `leave-report-${monthStr}.csv`, csv);
  }

  if (parsed.pathname === '/admin/reports/muster.csv' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const { year, month, monthStr } = parseMonthParam(parsed);
    const muster = computeMusterReport(await computeMonthlyStatusGrid(year, month));
    const dayHeaders = Array.from({ length: muster.daysInMonth }, (_, i) => String(i + 1));
    const csv = toCsv(
      ['Employee ID', 'Name', ...dayHeaders, 'Present Days'],
      [
        ...muster.rows.map(r => [r.id, r.name, ...r.cells.map(c => c.code), r.presentDays]),
        ['', 'Present Count', ...muster.dailyPresentCounts, ''],
      ],
      REPORT_CSV_LEGENDS.muster
    );
    await logAdminAction(user.username, 'download_report', 'muster_report', monthStr, '');
    return sendCsv(res, `muster-report-${monthStr}.csv`, csv);
  }

  if (parsed.pathname === '/admin/settings' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    return sendHtml(res, await renderAdminSettings(user));
  }

  if (parsed.pathname === '/admin/device/resync' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const from = (form.from || '').trim();
    const to = (form.to || '').trim();
    const isDate = v => /^\d{4}-\d{2}-\d{2}$/.test(v);
    let error = null;
    if (!CONFIG.ZK_DEVICE_SN) error = 'Set the device serial number first.';
    else if (!isDate(from) || !isDate(to)) error = 'Choose a From and To date.';
    else if (from > to) error = 'From must be on or before To.';
    else if (to > todayStr()) error = "To can't be in the future.";
    // Keeps one reply from the device to a manageable size.
    else if ((new Date(`${to}T00:00:00`) - new Date(`${from}T00:00:00`)) / 86400000 > 31) error = 'Re-sync at most 31 days at a time.';
    if (error) return sendHtml(res, await renderAdminSettings(user, { error }));
    const startTs = `${from} 00:00:00`, endTs = `${to} 23:59:59`;
    // With the device checking in only every DEVICE_POLL_SECONDS, a repeat click while
    // the first request is still waiting would just queue the same work twice.
    const pending = await db.prepare("SELECT id FROM device_commands WHERE sn = ? AND status = 'queued' AND range_start = ? AND range_end = ?")
      .get(CONFIG.ZK_DEVICE_SN, startTs, endTs);
    if (!pending) {
      await queueDeviceResync(CONFIG.ZK_DEVICE_SN, startTs, endTs, `Manual (${user.username})`, user.username);
      await logAdminAction(user.username, 'device_resync', 'device', CONFIG.ZK_DEVICE_SN, `${from} to ${to}`);
    }
    if (form.return === 'dashboard') {
      res.writeHead(303, { Location: `/dashboard?resync=${pending ? 'pending' : 'queued'}` });
      return res.end();
    }
    return sendHtml(res, await renderAdminSettings(user, { notice: pending
      ? `A re-sync for ${from} to ${to} is already waiting for the device's next check-in, so another one wasn't added.`
      : `Re-sync for ${from} to ${to} requested. The device picks it up at its next check-in (within ${DEVICE_POLL_SECONDS / 60} minutes while it's online).` }));
  }

  if (parsed.pathname === '/admin/settings' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const changed = [];
    const invalid = [];
    const settingChanges = [];
    for (const def of SETTING_DEFS) {
      const submitted = form[def.key];
      const clearing = form[`__clear__${def.key}`] === '1';
      // A field absent from the submission entirely is left alone. The real form always
      // posts every field, so an empty string still means "clear this"; but a partial or
      // truncated POST must not silently wipe settings it never mentioned — clearing
      // DEVICE_CLOCK_OFFSET_MINUTES that way would restore its 150-minute fallback and
      // quietly shift every device punch by two and a half hours.
      if (submitted === undefined && !clearing) continue;
      // A blank secret means "leave it alone" (the field is never pre-filled, so an
      // admin editing something else would otherwise erase every key on the page).
      // Clearing a secret is the explicit checkbox instead.
      if (def.secret && !clearing && submitted === '') continue;
      const value = clearing ? '' : String(submitted === undefined ? '' : submitted).trim();
      if (value === '') {
        const existing = await db.prepare('SELECT key, value FROM app_settings WHERE key = ?').get(def.key);
        if (!existing) continue;
        await db.prepare('DELETE FROM app_settings WHERE key = ?').run(def.key);
        changed.push(`${def.key} cleared`);
        settingChanges.push(hidesValue(def) ? { field: def.label, hidden: true } : { field: def.label, from: existing.value, to: '(cleared)' });
        continue;
      }
      // An invalid value is not saved, so the setting keeps working with what it had.
      const problem = def.validate ? def.validate(value) : null;
      if (problem) { invalid.push(problem); continue; }
      const existing = await db.prepare('SELECT value FROM app_settings WHERE key = ?').get(def.key);
      if (existing && existing.value === value) continue;
      await db.prepare(
        'INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ' +
        'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by'
      ).run(def.key, value, formatTimestamp(new Date()), user.username);
      changed.push(`${def.key} updated`);
      // With nothing saved yet, what was in force came from the environment or the
      // built-in default, which CONFIG already holds.
      const before = existing ? existing.value : (CONFIG[def.key] == null ? '' : String(CONFIG[def.key]));
      settingChanges.push(...fieldChanges([{ label: def.label, from: before, to: value, hidden: hidesValue(def) }]));
    }
    if (changed.length) {
      // Records old and new values, except for the credentials (see hidesValue),
      // which are only marked as changed — the log is readable in-app and exported
      // to CSV.
      await logAdminAction(user.username, 'settings_updated', 'app_settings', 'settings', changed.join(', '), null, settingChanges);
    }
    await loadSettings({ force: true });
    return sendHtml(res, await renderAdminSettings(user, {
      error: invalid.length ? `Not saved: ${invalid.join(' ')}` : null,
      notice: changed.length ? `Saved: ${changed.join(', ')}.` : (invalid.length ? null : 'No changes to save.'),
    }));
  }

  if (parsed.pathname === '/admin/branches' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBodyLists(req);
    const list = v => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
    const ids = list(form.id), names = list(form.name), locations = list(form.location);
    const shiftStarts = list(form.shift_start), shiftEnds = list(form.shift_end), satStarts = list(form.sat_start), satEnds = list(form.sat_end);
    const halfSaturdays = list(form.half_saturdays);
    const deleting = new Set(list(form.delete).map(Number));
    const rows = ids.map((id, i) => ({
      id: id ? Number(id) : null, name: String(names[i] || '').trim(), location: String(locations[i] || '').trim(),
      shift_start: String(shiftStarts[i] || '').trim(), shift_end: String(shiftEnds[i] || '').trim(),
      sat_start: String(satStarts[i] || '').trim(), sat_end: String(satEnds[i] || '').trim(),
      half_saturdays: halfSaturdays[i] === '1' ? 1 : 0,
    }))
      // The always-present blank "new branch" row, left empty (its timings are prefilled).
      .filter(r => r.id || r.name || r.location);
    const kept = rows.filter(r => !deleting.has(r.id));
    let error = null;
    const seen = new Set();
    for (const r of kept) {
      if (!r.name) error = 'Every branch needs a name.';
      else if (['multi-branch', 'all branches'].includes(r.name.toLowerCase()) || r.name === MULTI_BRANCH) error = `"${r.name}" is reserved for employees at every branch.`;
      else if (r.name.startsWith('[')) error = 'A branch name can\'t start with "[".';
      else if (seen.has(r.name.toLowerCase())) error = `There are two branches called ${r.name}.`;
      else if (r.location && !parseLatLng(r.location)) error = `${r.name}'s location must be "latitude, longitude", e.g. 13.06184, 80.24674.`;
      else if (![r.shift_start, r.shift_end].every(v => /^\d{2}:\d{2}$/.test(v))) error = `${r.name} needs a start and end time for its weekday shift.`;
      else if (parseTimeToMinutes(r.shift_end) <= parseTimeToMinutes(r.shift_start)) error = `${r.name}'s weekday shift must end after it starts.`;
      else if (r.half_saturdays && ![r.sat_start, r.sat_end].every(v => /^\d{2}:\d{2}$/.test(v))) error = `${r.name} needs a start and end time for its half Saturday.`;
      else if (r.half_saturdays && parseTimeToMinutes(r.sat_end) <= parseTimeToMinutes(r.sat_start)) error = `${r.name}'s half Saturday must end after it starts.`;
      if (error) break;
      seen.add(r.name.toLowerCase());
    }
    const existing = Object.fromEntries(CONFIG.BRANCH_LIST.map(b => [b.id, b]));
    const counts = await employeeCountsByBranch();
    for (const id of deleting) {
      const b = existing[id];
      if (b && counts[b.name]) error = `${b.name} still has employees. Move them to another branch first.`;
    }
    if (error) return sendHtml(res, await renderAdminSettings(user, { error }));

    const changed = [];
    const branchChanges = [];
    for (const id of deleting) {
      if (!existing[id]) continue;
      await db.prepare('DELETE FROM branches WHERE id = ?').run(id);
      changed.push(`${existing[id].name} deleted`);
      branchChanges.push({ field: existing[id].name, note: 'deleted' });
    }
    // Two passes so swapping two names doesn't trip the UNIQUE constraint midway.
    for (const r of kept.filter(r => r.id && existing[r.id] && existing[r.id].name !== r.name)) {
      await db.prepare('UPDATE branches SET name = ? WHERE id = ?').run(`__renaming__${r.id}`, r.id);
    }
    let newId = null;
    const renames = new Map();
    const shiftChanges = [];
    for (const [i, r] of kept.entries()) {
      const before = r.id ? existing[r.id] : null;
      if (before) {
        await db.prepare('UPDATE branches SET name = ?, location = ?, sort_order = ?, shift_start = ?, shift_end = ?, half_saturdays = ?, sat_start = ?, sat_end = ? WHERE id = ?')
          .run(r.name, r.location, i, r.shift_start, r.shift_end, r.half_saturdays, r.sat_start, r.sat_end, r.id);
        if (before.name !== r.name) {
          renames.set(before.name, r.name);
          changed.push(`${before.name} renamed to ${r.name}`);
          branchChanges.push({ field: 'Branch name', from: before.name, to: r.name });
        }
        if (before.half_saturdays !== r.half_saturdays) {
          changed.push(`${r.name} half Saturdays ${r.half_saturdays ? 'on' : 'off'}`);
          branchChanges.push({ field: `${r.name} half Saturdays`, from: before.half_saturdays ? 'on' : 'off', to: r.half_saturdays ? 'on' : 'off' });
        }
        if (before.shift_start !== r.shift_start || before.shift_end !== r.shift_end) {
          changed.push(`${r.name} shift ${r.shift_start}-${r.shift_end}`);
          branchChanges.push({ field: `${r.name} shift`, from: `${before.shift_start}–${before.shift_end}`, to: `${r.shift_start}–${r.shift_end}` });
          shiftChanges.push(r);
        }
        if (r.half_saturdays && (before.sat_start !== r.sat_start || before.sat_end !== r.sat_end)) {
          changed.push(`${r.name} half Saturday ${r.sat_start}-${r.sat_end}`);
          branchChanges.push({ field: `${r.name} half Saturday`, from: before.sat_start && before.sat_end ? `${before.sat_start}–${before.sat_end}` : '', to: `${r.sat_start}–${r.sat_end}` });
        }
        if (before.locationText !== r.location) {
          changed.push(`${r.name} location ${r.location ? 'set' : 'cleared'}`);
          branchChanges.push(...fieldChanges([{ label: `${r.name} location`, from: before.locationText, to: r.location }]));
        }
      } else {
        const result = await db.prepare('INSERT INTO branches (name, location, sort_order, shift_start, shift_end, half_saturdays, sat_start, sat_end) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
          .run(r.name, r.location, i, r.shift_start, r.shift_end, r.half_saturdays, r.sat_start, r.sat_end);
        newId = Number(result.lastInsertRowid);
        changed.push(`${r.name} added`);
        branchChanges.push({ field: r.name, note: `added · shift ${r.shift_start}–${r.shift_end}${r.location ? ` · location ${r.location}` : ''}` });
      }
    }
    // One scan and one transaction for every rename in this save, rather than a scan
    // and a loose UPDATE per employee per branch. A branch name only lives in
    // employees.branch as text — inside a JSON array for anyone with several — so SQL
    // can't rewrite it in place the way a single `WHERE branch = ?` used to. Left
    // un-batched, a lambda timing out midway leaves some employees pointing at a
    // branch that no longer exists, and every punch they make at their own office is
    // flagged as a deviation. All the renames are applied in one pass per employee so
    // that swapping two branch names moves people once, not there and back.
    if (renames.size) {
      const updates = [];
      for (const e of await db.prepare('SELECT id, branch FROM employees').all()) {
        const renamed = renameEmployeeBranches(e.branch, renames);
        if (renamed !== e.branch) updates.push({ sql: 'UPDATE employees SET branch = ? WHERE id = ?', args: [renamed, e.id] });
      }
      if (updates.length) await db.batch(updates);
    }

    // Keep the timings saved on employees who follow a changed branch (and belong only
    // to it) in step, so the employee list and any fallback show the same hours.
    if (shiftChanges.length) {
      const updates = [];
      for (const e of await db.prepare('SELECT id, branch, shift_custom FROM employees').all()) {
        if (Number(e.shift_custom)) continue;
        const eb = employeeBranches(e.branch);
        const r = !eb.all && eb.names.length === 1 ? shiftChanges.find(c => c.name === eb.names[0]) : null;
        if (r) updates.push({ sql: 'UPDATE employees SET shift_start = ?, shift_end = ? WHERE id = ?', args: [r.shift_start, r.shift_end, e.id] });
      }
      if (updates.length) await db.batch(updates);
    }

    const deviceChoice = form.device_branch === 'new' ? newId : (form.device_branch ? Number(form.device_branch) : null);
    const deviceBefore = deviceBranch();
    if ((deviceBefore ? deviceBefore.id : null) !== deviceChoice) {
      await db.prepare('UPDATE branches SET has_device = CASE WHEN id = ? THEN 1 ELSE 0 END').run(deviceChoice);
      changed.push('biometric device branch changed');
      const deviceAfter = deviceChoice === newId ? kept.find(r => !r.id) : kept.find(r => r.id === deviceChoice);
      branchChanges.push(...fieldChanges([{ label: 'Biometric device branch', from: deviceBefore ? deviceBefore.name : '', to: deviceAfter ? deviceAfter.name : '' }]));
    }
    if (changed.length) await logAdminAction(user.username, 'branches_updated', 'branches', 'branches', changed.join(', '), null, branchChanges);
    await loadSettings({ force: true });
    return sendHtml(res, await renderAdminSettings(user, { notice: changed.length ? `Saved: ${changed.join(', ')}.` : 'No changes to save.' }));
  }

  if (parsed.pathname === '/admin/punches/relabel-office' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const changes = await punchesToRecheck();
    for (const c of changes) {
      await db.prepare('UPDATE punches SET source = ?, branch = ?, deviation = ? WHERE id = ?').run(c.source, c.branch, c.deviation ? 1 : 0, c.id);
    }
    if (changes.length) {
      await logAdminAction(user.username, 'punches_rechecked', 'punches', changes.map(c => c.id).join(','),
        `${changes.length} punch(es) re-checked against branch locations (radius ${CONFIG.OFFICE_RADIUS_METERS} m)`);
    }
    return sendHtml(res, await renderAdminSettings(user, { notice: changes.length
      ? `Updated ${changes.length} punch${changes.length === 1 ? '' : 'es'}.`
      : "Every punch already matches today's branches." }));
  }

  if (parsed.pathname === '/admin/settings/generate-punch-key' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const key = crypto.randomBytes(24).toString('hex');
    await db.prepare(
      'INSERT INTO app_settings (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by'
    ).run('PUNCH_API_KEY', key, formatTimestamp(new Date()), user.username);
    await logAdminAction(user.username, 'punch_api_key_generated', 'app_settings', 'PUNCH_API_KEY', '');
    await loadSettings({ force: true });
    // Shown once, in the response to the request that created it — the stored value is
    // never rendered again, so this is the only chance to copy it into the device.
    return sendHtml(res, await renderAdminSettings(user, {
      revealedKey: 'PUNCH_API_KEY',
      revealedValue: key,
      notice: 'A new punch API key is saved and in effect. Any device still sending the old key will now be rejected.',
    }));
  }

  if (parsed.pathname === '/admin/device-pins' && req.method === 'GET') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    return sendHtml(res, await renderDevicePins(user));
  }

  if (parsed.pathname === '/admin/set-device-pin' && req.method === 'POST') {
    if (!isManagementRole(user)) { res.writeHead(403); return res.end('Admin or manager access only.'); }
    const form = await readFormBody(req);
    const employeeId = form.employee_id;
    const employee = await getEmployee(employeeId);
    if (!employee) { res.writeHead(404); return res.end('Unknown employee'); }
    const pin = (form.device_pin || '').trim();
    if (pin) {
      const existing = await getEmployeeByDevicePin(pin);
      if (existing && existing.id !== employeeId) {
        return sendHtml(res, await renderDevicePins(user, `PIN "${pin}" is already assigned to ${existing.name} (${existing.id}).`));
      }
    }
    await db.prepare('UPDATE employees SET device_pin = ? WHERE id = ?').run(pin || null, employeeId);
    // The PIN is what the biometric device authenticates a punch with, so it is
    // recorded as changed and never written down — this log is readable in-app and
    // exported to CSV, the same reason the API keys in Settings are hidden.
    await logAdminAction(user.username, 'set_device_pin', 'employee', employeeId, '', employeeId,
      [pin ? { field: 'Device PIN', hidden: true } : { field: 'Device PIN', note: 'cleared' }]);
    res.writeHead(302, { Location: '/admin/device-pins' });
    return res.end();
  }

  sendJson(res, 404, { error: 'Not found' });
}

// The request pipeline: log, route, and turn any unhandled throw into a clean 500.
// Shared by the standalone HTTP server (local dev / Windows NSSM) and the Vercel
// serverless function (see api/index.js).
async function serve(req, res) {
  console.log(`[inbound] ${req.method} ${req.url} from ${getClientIp(req)}`);
  // Internal staff tool on a public hostname — nothing here should ever appear in a
  // search result. Set once here rather than per-route: Node merges headers set this
  // way with any later writeHead(status, {...}), and no route sets X-Robots-Tag itself.
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, nosnippet, noarchive, noimageindex');
  // Refresh admin-editable settings before routing. Cached (SETTINGS_CACHE_TTL_MS) so
  // this is not a query per request, and it swallows its own errors, so a settings
  // outage degrades to environment defaults rather than failing the request.
  await loadSettings();
  warnAboutUnsetSettings();
  try {
    await requestContext.run({ req, user: null }, () => handleRequest(req, res));
  } catch (err) {
    console.error(`[error] ${req.method} ${req.url}:`, err);
    logSecurityEvent('unhandled_error', { method: req.method, url: req.url, message: err && err.message });
    if (res.headersSent) {
      // A route already started writing a response (e.g. a redirect) before failing
      // later — we can't send a second response, so just end the connection cleanly.
      res.destroy();
      return;
    }
    // Safety net for the many readFormBody()/readTextBody() call sites that don't
    // locally catch — an oversized body should surface as 413, not a generic 500.
    if (err && err.statusCode === 413) {
      return sendJson(res, 413, { error: 'Request body too large' });
    }
    if (req.url && req.url.startsWith('/api/')) {
      sendJson(res, 500, { error: 'Something went wrong' });
    } else {
      res.writeHead(500, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end('<html><body style="font-family:-apple-system,sans-serif;padding:40px;"><h2>Something went wrong</h2><p>Please try again, or contact your admin if this keeps happening.</p></body></html>');
    }
  }
}

// init() is idempotent (CREATE TABLE IF NOT EXISTS, seed only when empty), but we
// still memoize it so each serverless cold start runs it at most once, and every
// request waits for it before touching the DB.
let _initPromise = null;
function ensureInit() {
  if (!_initPromise) _initPromise = init();
  return _initPromise;
}

// Default export is a serverless request handler (ensure init, then serve), so a
// platform that loads this file directly as a function gets a valid handler — not
// an object, which fails with "the default export must be a function or server".
// The named helpers are attached as properties for the standalone entry (below)
// and api/index.js.
async function handler(req, res) {
  await ensureInit();
  await serve(req, res);
}
module.exports = handler;
module.exports.serve = serve;
module.exports.handleRequest = handleRequest;
module.exports.ensureInit = ensureInit;
module.exports.init = init;
// Exported for the unit tests — a pure string function, no server needed.
module.exports.csvField = csvField;
module.exports.dateParam = dateParam;
// Exported for the unit tests — pure, no server needed.
module.exports.safeLoginUsername = safeLoginUsername;
module.exports.sendCsv = sendCsv;
module.exports.toCsv = toCsv;
module.exports.REPORT_CSV_LEGENDS = REPORT_CSV_LEGENDS;
module.exports.MUSTER_STATUS_CODE = MUSTER_STATUS_CODE;
// Exported for the unit tests — the settings' own parse/validate are pure.
module.exports.SETTING_DEFS_BY_KEY = SETTING_DEFS_BY_KEY;
module.exports.apiReadScope = apiReadScope;
module.exports.SETTING_DEFS = SETTING_DEFS;
module.exports.hidesValue = hidesValue;
module.exports.API_EMPLOYEE_FIELDS = API_EMPLOYEE_FIELDS;
// resolveTripRoute talks to LocationIQ and nothing else, so a test can stand in for
// fetch and check which coordinates a trip is actually measured from. CONFIG goes with
// it because the rule depends on PLACES_VIEWBOX.
module.exports.resolveTripRoute = resolveTripRoute;
module.exports.CONFIG = CONFIG;

// Standalone mode: only when run directly (`node server.js`) — local dev and the
// Windows NSSM service. On Vercel this file is imported, so this block is skipped
// and there's no long-lived process, listener, or setInterval.
if (require.main === module) {
  init().then(() => {
    checkAndRunAutoCheckout(); // catch up on any auto punch-outs due while the server was down (fire-and-forget)
    setInterval(checkAndRunAutoCheckout, 60 * 1000);
    http.createServer(serve).listen(PORT, '0.0.0.0', () => {
      console.log(`Attendance gateway running at http://localhost:${PORT}`);
    });
  }).catch((err) => {
    console.error('Startup failed during init():', err);
    process.exit(1);
  });
}
