// The frame around every staff page: title, the initials menu and three tabs.
//
// Managers and the admin get the same frame with their own four tabs.
//
// The tabs sit at the top on purpose. A fixed bar along the bottom edge was tried before
// and an installed iOS home-screen app's swipe-up gesture swallowed its taps.

const TABS = [
  { id: 'dashboard', href: '/dashboard', key: 'staff.tab.today' },
  { id: 'calendar', href: '/calendar', key: 'staff.tab.month', anchor: 'navCalendar' },
  { id: 'requests', href: '/requests', key: 'staff.tab.requests', anchor: 'navLeave' },
];
const MANAGER_TABS = [
  { id: 'dashboard', href: '/dashboard', label: 'Today' },
  { id: 'approve', href: '/approve', label: 'Approve' },
  { id: 'people', href: '/people', label: 'People' },
  { id: 'more', href: '/more', label: 'More' },
];
// Which tab each older page sits under. Anything not listed is under More.
const MANAGER_SECTION = {
  dashboard: 'dashboard', approve: 'approve', leave: 'approve', permission: 'approve', corrections: 'approve',
  overtime: 'approve', 'field-trip': 'approve', deviations: 'approve',
  people: 'people', calendar: 'people', documents: 'people', 'employee-registration': 'people',
};

// Pages reached from "What do you need?".
const ASK_NAMES = { leave: 'leave', permission: 'early', corrections: 'forgot', 'field-trip': 'travel', overtime: 'extra' };
const ASK_PAGES = Object.keys(ASK_NAMES);

const MANAGER_CSS = `
  .mgr .main { margin-left: 0; }
  .mgr .wrap { max-width: 960px; padding: 0 14px calc(24px + env(safe-area-inset-bottom)); }
  .mgr .staff-head { max-width: 960px; }
  .mgr-narrow { max-width: 560px; margin: 0 auto; }
  .mgr-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 11px 0; border-top: 1px solid #EEF1F3; color: #1B2430; text-decoration: none; }
  .mgr-row small { display: block; color: #7C8896; }
  .mgr-row .side { color: #7C8896; white-space: nowrap; font-size: 0.9em; }
  .mgr-group > summary { font-weight: 700; cursor: pointer; padding: 2px 0; }
  .mgr-group.alert > summary { color: #8A5300; }
  .mgr-links a { display: inline-block; margin-right: 14px; font-weight: 600; color: #1565C0; text-decoration: none; padding: 6px 0; }
  .mgr-badge { display: inline-block; min-width: 18px; margin-left: 5px; padding: 0 5px; border-radius: 999px; background: #C62828; color: #fff; font-size: 0.75em; line-height: 18px; }
  .mgr .decide-form textarea { font-size: 16px; }
  .mgr .decide-form button { flex: 1; min-height: 44px; }
`;

// The frame's shared parts plus the staff page layout.
// The header and tabs, shared by both frames.
const HEADER_CSS = `
  .staff-row { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
  .staff-btn { display: block; text-align: center; padding: 14px; border-radius: 12px; border: 1px solid #D0D5DA; background: #fff; color: #1B2430; text-decoration: none; font-weight: 700; }
  .staff-btn.primary { background: #1565C0; border-color: #1565C0; color: #fff; }
  .staff-choice { display: flex; gap: 14px; align-items: center; background: #fff; border: 1px solid #E1E5E9; border-radius: 12px; padding: 14px; margin-bottom: 10px; color: #1B2430; text-decoration: none; }
  .staff-choice .ico { font-size: 1.5em; }
  .staff-choice small { display: block; color: #7C8896; }
  .staff-tag { font-size: 0.82em; font-weight: 700; white-space: nowrap; }
  .staff-head { max-width: 560px; margin: 0 auto; padding: calc(10px + env(safe-area-inset-top)) 14px 0; }
  .staff-top { display: flex; justify-content: space-between; align-items: center; min-height: 44px; }
  .staff-title { font-weight: 700; font-size: 1.2em; }
  .staff-menu { position: relative; }
  .staff-menu summary { list-style: none; cursor: pointer; width: 40px; height: 40px; border-radius: 50%; background: #DBE5F6; color: #1565C0; display: grid; place-items: center; font-weight: 700; font-size: 0.85em; position: relative; }
  .staff-menu summary::-webkit-details-marker { display: none; }
  .staff-menu .dot { position: absolute; top: 0; right: 0; width: 11px; height: 11px; border-radius: 50%; background: #C62828; border: 2px solid #F5F6F8; }
  .staff-menu .panel { position: absolute; right: 0; top: 46px; z-index: 40; width: 230px; background: #fff; border: 1px solid #E1E5E9; border-radius: 12px; box-shadow: 0 8px 24px rgba(15,20,25,0.16); padding: 6px; }
  .staff-menu .panel a { display: block; padding: 12px 10px; color: #1B2430; text-decoration: none; border-radius: 8px; }
  .staff-menu .panel form { padding: 8px 4px; }
  .staff-tabs { display: flex; gap: 6px; margin: 10px 0 14px; background: #E8EBEF; border-radius: 12px; padding: 4px; }
  .staff-tabs a { flex: 1; text-align: center; padding: 10px 4px; border-radius: 9px; color: #4C5A68; text-decoration: none; font-weight: 600; font-size: 0.92em; }
  .staff-tabs a.active { background: #fff; color: #1565C0; box-shadow: 0 1px 3px rgba(15,20,25,0.12); }
`;

const STAFF_CSS = `
  .staff .main { margin-left: 0; display: block; }
  .staff .wrap { max-width: 560px; margin: 0 auto; padding: 0 14px calc(24px + env(safe-area-inset-bottom)); display: flex; flex-direction: column; }
  .staff .wrap > * { flex: none; }
  .staff .card { padding: 16px; margin-bottom: 12px; }
  .staff .card-summary { order: 2; }
  .staff .card-history { order: 3; }
  .staff-back { display: inline-block; padding: 4px 0 12px; color: #1565C0; font-weight: 600; text-decoration: none; }
  /* The page title already names the form. */
  .staff .card:has(> form[action$="/apply"]) > div:first-child { display: none; }
  .staff form[action$="/apply"] { flex-direction: column !important; align-items: stretch !important; }
  .staff form[action$="/apply"] input:not([type=hidden]):not([type=file]), .staff form[action$="/apply"] select { width: 100% !important; min-height: 46px; }
  .staff form[action$="/apply"] > button[type=submit] { min-height: 48px; }
  /* Tables become one block per row, each value under its heading, so nothing runs off. */
  .staff table.stack, .staff table.stack tbody, .staff table.stack tr, .staff table.stack td { display: block; }
  .staff table.stack tr.head { display: none; }
  .staff table.stack tr { padding: 10px 0; border-bottom: 1px solid #EEF1F3; }
  .staff table.stack td { border: 0; padding: 3px 0; overflow-wrap: anywhere; min-width: 0 !important; white-space: normal !important; }
  .staff table.stack td[data-label]::before { content: attr(data-label) ": "; color: #7C8896; }
  .staff-big button { width: 100%; padding: 26px 0 !important; border-radius: 18px !important; background: #1565C0 !important; color: #fff !important; font-size: 1.45em !important; }
  .staff-second button { width: 100%; padding: 13px !important; border-radius: 12px !important; border: 1px solid #D0D5DA !important; background: #fff !important; color: #1B2430 !important; font-weight: 700; }
  .tone-fine { background: #E3F3EA; color: #1E7F4F; }
  .tone-check { background: #FDEECB; color: #8A5300; }
  .tone-off { background: #EEF1F3; color: #7C8896; }
  .tone-none { background: #fff; color: #1B2430; }
`;

// Headings become per-cell labels, for the stacked layout above.
const STACK_SCRIPT = `<script>
  document.querySelectorAll('.staff table').forEach(function (table) {
    var rows = table.rows, head = rows[0];
    if (!head || !head.querySelector('th')) return;
    table.classList.add('stack'); head.classList.add('head');
    for (var i = 1; i < rows.length; i++) {
      for (var c = 0; c < rows[i].cells.length; c++) {
        var cell = rows[i].cells[c];
        if (cell.colSpan === 1 && head.cells[c]) cell.setAttribute('data-label', head.cells[c].textContent.trim());
      }
    }
  });
  document.addEventListener('click', function (e) {
    var menu = document.getElementById('staffMenu');
    if (menu && menu.open && !menu.contains(e.target)) menu.open = false;
  });
</script>`;

function initials(name) {
  const words = String(name || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase() || '?';
}

function menuHtml({ name, menu, extra, hasAlert, label }) {
  return `<details class="staff-menu" id="staffMenu">
          <summary id="navNotifications" aria-label="${label}">${name}${hasAlert ? '<span class="dot"></span>' : ''}</summary>
          <div class="panel">${menu.map(m => `<a href="${m.href}">${m.label}</a>`).join('')}${extra}</div>
        </details>`;
}

// Management pages are English only. `waiting` is how many things need a decision.
function managerHeader({ activeNav, title, name, menu, waiting, escapeHtml }) {
  const current = MANAGER_SECTION[activeNav] || 'more';
  return `
    <div class="staff-head">
      <div class="staff-top">
        <div class="staff-title">${escapeHtml(title)}</div>
        ${menuHtml({ name: escapeHtml(initials(name)), menu, extra: '', hasAlert: false, label: 'Menu' })}
      </div>
      <div class="staff-tabs">${MANAGER_TABS.map(tab => `<a href="${tab.href}" class="${current === tab.id ? 'active' : ''}">${tab.label}${tab.id === 'approve' && waiting ? `<span class="mgr-badge">${Number(waiting)}</span>` : ''}</a>`).join('')}</div>
    </div>`;
}

// menu: [{ href, label }]. Every string passed in is already safe HTML.
function staffHeader({ activeNav, title, name, menu, extra, hasAlert, t, escapeHtml }) {
  const isAsk = ASK_PAGES.includes(activeNav) || activeNav === 'ask';
  const current = isAsk ? 'requests' : activeNav === 'calendar-company' ? 'calendar' : activeNav;
  return `
    <div class="staff-head">
      <div class="staff-top">
        <div class="staff-title">${escapeHtml(ASK_NAMES[activeNav] ? t(`staff.ask.${ASK_NAMES[activeNav]}`) : title)}</div>
        ${menuHtml({ name: escapeHtml(initials(name)), menu, extra, hasAlert, label: escapeHtml(t('staff.menu')) })}
      </div>
      <div class="staff-tabs">${TABS.map(tab => `<a${tab.anchor ? ` id="${tab.anchor}"` : ''} href="${tab.href}" class="${current === tab.id ? 'active' : ''}">${escapeHtml(t(tab.key))}</a>`).join('')}</div>
      ${ASK_PAGES.includes(activeNav) ? `<a class="staff-back" href="/ask">&lsaquo; ${escapeHtml(t('staff.ask.title'))}</a>` : ''}
    </div>`;
}

// Closes the initials menu on a tap elsewhere (managers have no table script).
const MENU_SCRIPT = `<script>
  document.addEventListener('click', function (e) {
    var menu = document.getElementById('staffMenu');
    if (menu && menu.open && !menu.contains(e.target)) menu.open = false;
  });
</script>`;

module.exports = { ASK_PAGES, HEADER_CSS, MANAGER_CSS, MENU_SCRIPT, STAFF_CSS, STACK_SCRIPT, initials, managerHeader, staffHeader };
