'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

// The whole flow runs against a throwaway database file. No email can leave: every call
// to the email service is answered here, and any other outside call fails the test.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-login-'));
process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'test.db')}`;
process.env.TURSO_AUTH_TOKEN = '';
process.env.SEED_DEMO_DATA = 'true';
process.env.RESEND_API_KEY = 'test-key';

const R = require('../login-codes');
const { EN, TA } = require('../i18n');
const { activitySentence } = require('../activity-log');
const handler = require('../server');
const { createClient } = require('@libsql/client');

const realFetch = global.fetch;
let mail = [];
let mailFails = false;
let server, base, db;

before(async () => {
  global.fetch = async (url, opts) => {
    if (String(url).startsWith(base)) return realFetch(url, opts);
    assert.equal(String(url), 'https://api.resend.com/emails');
    if (mailFails) return new Response('no such address someone@example.com', { status: 500 });
    mail.push(JSON.parse(opts.body));
    return new Response('{"id":"1"}', { status: 200 });
  };
  await handler.ensureInit();
  server = http.createServer(handler.serve);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  db = createClient({ url: process.env.TURSO_DATABASE_URL });
  await db.execute("UPDATE users SET must_change_password = 0 WHERE username = 'admin'");
});
after(() => {
  global.fetch = realFetch;
  server.close();
  server.closeAllConnections();
  db.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

// A browser, roughly: its own cookies, and it follows redirects.
function browser(ip = '10.0.0.1') {
  const cookies = {};
  const go = async (url, form) => {
    const res = await realFetch(base + url, {
      method: form ? 'POST' : 'GET', redirect: 'manual',
      headers: {
        Cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '), 'X-Forwarded-For': ip,
        ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      },
      body: form ? new URLSearchParams(form).toString() : undefined,
    });
    for (const c of res.headers.getSetCookie()) { const [, k, v] = c.match(/^([^=]+)=([^;]*)/); cookies[k] = v; }
    if (res.status === 302) return go(new URL(res.headers.get('location'), base).href.slice(base.length));
    return { url, status: res.status, html: await res.text() };
  };
  return { cookies, get: go, post: go, ask: (username) => go('/login', { username }), enter: (username, code) => go('/login/code', { username, code }) };
}
const one = async (sql, args = []) => (await db.execute({ sql, args })).rows[0];
const codeIn = (m) => m.text.match(/\b\d{6}\b/)[0];
const lastCode = () => codeIn(mail.at(-1));
const wrongFor = (...codes) => ['111111', '222222', '333333'].find(c => !codes.includes(c));
async function bossBrowser() {
  const b = browser('10.9.9.9');
  await b.post('/login', { username: 'admin', password: 'admin123' });
  return b;
}
async function managerCode(id) {
  const { html } = await (await bossBrowser()).post('/admin/employee/login-code', { employee_id: id });
  return html.match(/Login code: (\d{6})</)[1];
}
// Logs in with a manager's code and confirms an email, as a first-time employee does.
async function setUp(id, email, ip) {
  const phone = browser(ip);
  await phone.ask(id);
  await phone.enter(id, await managerCode(id));
  await phone.post('/email-setup/send', { email });
  await phone.post('/email-setup/confirm', { code: lastCode() });
  return phone;
}

test('rules: limits, password checks, email state', () => {
  const now = 10 * 24 * R.HOUR_MS;
  const from = (ip, n, ago = 0) => Array.from({ length: n }, () => ({ ip, created_at: now - ago }));
  assert.equal(R.canRequestLoginCode(from('a', 4), 'a', 4, now), true);
  assert.equal(R.canRequestLoginCode(from('a', 5), 'a', 5, now), false);
  assert.equal(R.canRequestLoginCode(from('a', 5), 'b', 0, now), true, "a stranger's requests don't use up yours");
  assert.equal(R.canRequestLoginCode(from('a', 5, 2 * R.HOUR_MS), 'a', 0, now), true, 'an hour later you can again');
  assert.equal(R.canRequestLoginCode(from('a', 20, 2 * R.HOUR_MS), 'b', 0, now), false, 'one account, all networks, one day');
  assert.equal(R.canRequestLoginCode([], 'a', 100, now), false);
  assert.match(R.generateCode(), /^\d{6}$/);
  assert.equal(R.cleanCode(' 123 456 '), '123456');
  assert.equal(R.newPasswordProblem('short', 'short'), 'auth.error_short');
  assert.equal(R.newPasswordProblem('password123', 'password123'), 'auth.error_default');
  assert.equal(R.newPasswordProblem('longenough', 'different'), 'auth.error_mismatch');
  assert.equal(R.newPasswordProblem('longenough', 'longenough'), null);
  assert.equal(R.emailState({}), 'none');
  assert.equal(R.emailState({ email: 'a@x.in' }), 'unconfirmed');
  assert.equal(R.emailState({ email: 'b@x.in', confirmed_email: 'a@x.in' }), 'changing');
  assert.equal(R.emailState({ email: 'a@x.in', confirmed_email: 'a@x.in' }), 'confirmed');
});

test('every sign-in text has a Tamil version with the same placeholders', () => {
  for (const key of Object.keys(EN).filter(k => /^auth\.|^nav\.change_/.test(k))) {
    assert.ok(TA[key], `${key} has no Tamil`);
    assert.deepEqual(TA[key].match(/{{\w+}}/g), EN[key].match(/{{\w+}}/g), key);
  }
});

test('first login with a manager code, confirm the email, then log back in with an emailed code', async () => {
  await db.execute("UPDATE employees SET email = 'one@example.com' WHERE id = 'EMP-001'");
  const phone = browser();
  mail = [];
  const page = await phone.ask('emp-001');
  assert.equal(page.url, '/login/code');
  assert.equal(mail.length, 0, 'an address nobody confirmed is never sent a login code');

  const handed = await managerCode('EMP-001');
  const setup = await phone.enter('emp-001', handed);
  assert.equal(setup.url, '/email-setup', 'asked to confirm right after login');
  assert.match(setup.html, /Is it yours\?/);
  assert.match(setup.html, /one@example\.com/);
  assert.match((await phone.get('/dashboard')).html, /Confirm your email so you can log in/, '"Not now" reaches the dashboard, with a reminder');

  await phone.post('/email-setup/send', { email: 'one@example.com' });
  assert.doesNotMatch(mail[0].text, /EMP-001/, 'a stranger at a mistyped address learns no employee ID');
  const confirm = lastCode();
  assert.match((await phone.post('/email-setup/confirm', { code: wrongFor(confirm) })).html, /isn't right/);
  const home = await phone.post('/email-setup/confirm', { code: confirm });
  assert.match(home.html, /Email confirmed\. Your login codes/);
  assert.doesNotMatch(home.html, /\/change-password/, 'no password in the menu');

  await phone.get('/logout');
  mail = [];
  await phone.ask('EMP-001');
  assert.deepEqual(mail[0].to, ['one@example.com']);
  const code = lastCode();
  assert.match((await phone.enter('EMP-001', handed)).html, /isn't right/, 'a used manager code is dead');
  assert.match((await phone.enter('EMP-001', ` ${code.slice(0, 3)} ${code.slice(3)}`)).url, /^\/dashboard/, 'straight in, no setup again');
  await phone.get('/logout');
  await phone.ask('EMP-001');
  if (lastCode() !== code) assert.match((await phone.enter('EMP-001', code)).html, /isn't right/, 'works once');
  const stored = await one('SELECT * FROM login_codes ORDER BY id DESC LIMIT 1');
  assert.ok(!JSON.stringify(stored).includes(lastCode()) && !/EMP-001/.test(JSON.stringify(stored)));
});

test('an employee password no longer opens anything', async () => {
  const b = browser('10.0.3.1');
  assert.match((await b.post('/login', { username: 'EMP-002', password: 'password123' })).html, /Incorrect/);
  assert.equal((await b.get('/dashboard')).url, '/login');
  const phone = await setUp('EMP-002', 'two@example.com', '10.0.3.2');
  assert.match((await phone.get('/change-password')).url, /^\/dashboard/);
});

test('the login page gives nothing away, also after wrong codes', async () => {
  const strip = (html, id) => html.split(id).join('ID');
  const a = browser('10.0.1.1'), b = browser('10.0.1.2');
  mail = [];
  const pages = [[await a.ask('EMP-002'), await b.ask('EMP-999')]];
  assert.equal(mail.length, 1);
  const wrong = wrongFor(lastCode());
  for (let i = 0; i < 6; i++) pages.push([await a.enter('EMP-002', wrong), await b.enter('EMP-999', wrong)]);
  for (let i = 0; i < 5; i++) pages.push([await a.ask('EMP-002'), await b.ask('EMP-999')]);
  for (const [known, unknown] of pages) assert.equal(strip(known.html, 'EMP-002'), strip(unknown.html, 'EMP-999'));
  assert.match(pages[4][0].html, /isn't right/);
  assert.match(pages[5][0].html, /Too many wrong codes/);
  assert.match(pages.at(-1)[0].html, /Too many codes sent/, 'the sixth in an hour from one network is refused');
  assert.equal(mail.length, 5);
});

test('emailed codes: five tries, expiry, a late earlier one, and only in the browser that asked', async () => {
  const phone = browser('10.0.4.1'), stranger = browser('10.0.4.2');
  await phone.ask('EMP-002');
  const first = lastCode();
  for (let i = 0; i < 5; i++) await phone.enter('EMP-002', wrongFor(first));
  assert.match((await phone.enter('EMP-002', first)).html, /Too many wrong/, 'right code, too late');
  await phone.ask('EMP-002');
  await db.execute('UPDATE login_codes SET expires_at = 1 WHERE used_at IS NULL');
  assert.match((await phone.enter('EMP-002', lastCode())).html, /expired/);

  await phone.ask('EMP-002');
  const earlier = lastCode();
  await stranger.ask('EMP-002');
  assert.match((await stranger.enter('EMP-002', earlier)).html, /isn't right/, 'not in another browser');
  for (let i = 0; i < 5; i++) await stranger.enter('EMP-002', wrongFor(earlier, lastCode()));
  await phone.ask('EMP-002');
  assert.match((await phone.enter('EMP-002', earlier)).url, /^\/dashboard/, "the earlier code still works, and a stranger's guesses don't use up its tries");
});

test('many guesses at once still get only five tries', async () => {
  const phone = browser('10.0.5.1');
  await phone.ask('EMP-002');
  const code = lastCode();
  await Promise.all(Array.from({ length: 12 }, () => phone.enter('EMP-002', wrongFor(code))));
  assert.equal((await one('SELECT tries FROM login_codes ORDER BY id DESC LIMIT 1')).tries, 5);
});

test('changing the email: the old one gets codes until the new one is confirmed, then is told', async () => {
  const phone = await setUp('EMP-003', 'three@example.com', '10.0.6.1');
  await phone.post('/email-setup/send', { email: 'new@example.com' });
  const confirm = lastCode();
  const other = browser('10.0.6.2');
  mail = [];
  await other.ask('EMP-003');
  assert.deepEqual(mail[0].to, ['three@example.com']);
  const old = lastCode();
  mail = [];
  await phone.post('/email-setup/confirm', { code: confirm });
  assert.deepEqual(mail[0].to, ['three@example.com']);
  assert.match(mail[0].subject, /email was changed/);
  assert.match((await other.enter('EMP-003', old)).html, /isn't right|Too many/, 'a code sent to the old address dies with it');
  mail = [];
  await other.ask('EMP-003');
  assert.deepEqual(mail[0].to, ['new@example.com']);
});

test('manager code: shown once, replaces the last, expires, signs out other devices, needs a manager', async () => {
  const phone = await setUp('EMP-004', 'four@example.com', '10.0.7.1');
  assert.equal((await phone.post('/admin/employee/login-code', { employee_id: 'EMP-001' })).status, 403);
  const boss = await bossBrowser();
  const first = await managerCode('EMP-004');
  assert.equal((await phone.get('/dashboard')).url, '/login', 'a lost phone is logged out');
  assert.doesNotMatch((await boss.get('/admin/employee-registration')).html, new RegExp(`Login code: ${first}`));
  const second = await managerCode('EMP-004');
  const b = browser('10.0.7.2');
  if (first !== second) assert.match((await b.enter('EMP-004', first)).html, /isn't right/);
  await db.execute("UPDATE login_codes SET expires_at = 1 WHERE kind = 'manager'");
  assert.match((await b.enter('EMP-004', second)).html, /expired/);
  assert.match((await b.enter('EMP-004', await managerCode('EMP-004'))).url, /^\/email-setup/, 'in, and asked to confirm an email again');
  const log = await one("SELECT * FROM activity_log WHERE action = 'give_login_code' AND employee_id = 'EMP-004' LIMIT 1");
  assert.ok(log, 'recorded');
});

test("a manager's code takes back an email someone else switched to", async () => {
  const thief = await setUp('EMP-005', 'five@example.com', '10.0.9.1');
  await thief.post('/email-setup/send', { email: 'thief@example.com' });
  await thief.post('/email-setup/confirm', { code: lastCode() });
  assert.equal((await one("SELECT confirmed_email FROM employees WHERE id = 'EMP-005'")).confirmed_email, 'thief@example.com');
  const owner = browser('10.0.9.2');
  assert.match((await owner.enter('EMP-005', await managerCode('EMP-005'))).url, /^\/email-setup/, 'asked to confirm an email again');
  assert.equal((await one("SELECT confirmed_email FROM employees WHERE id = 'EMP-005'")).confirmed_email, null);
  assert.equal((await thief.get('/dashboard')).url, '/login');
  mail = [];
  await browser('10.0.9.3').ask('EMP-005');
  assert.equal(mail.length, 0, 'no login code goes to the old address');
});

test('an email typed in capitals is the same address', async () => {
  const phone = await setUp('EMP-002', 'Two@Example.com', '10.0.10.1');
  assert.equal((await one("SELECT confirmed_email FROM employees WHERE id = 'EMP-002'")).confirmed_email, 'two@example.com');
  assert.equal(R.emailState({ email: 'Two@Example.com', confirmed_email: 'two@example.com' }), 'confirmed');
  mail = [];
  await phone.post('/email-setup/send', { email: 'TWO@example.com' });
  assert.equal(mail.length, 0, 'no code: nothing changed');
});

test('the language switch only returns to a page on this site', async () => {
  const phone = await setUp('EMP-001', 'one-lang@example.com', '10.0.11.1');
  const where = async (back) => {
    const res = await realFetch(`${base}/settings/language?return=${encodeURIComponent(back)}`, {
      method: 'POST', redirect: 'manual',
      headers: { Cookie: `session=${phone.cookies.session}`, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'lang=en',
    });
    return res.headers.get('location');
  };
  assert.equal(await where('/attendance?x=1'), '/attendance?x=1');
  assert.equal(await where('//evil.example'), '/dashboard');
  assert.equal(await where('/\\evil.example'), '/dashboard');
  assert.equal(await where('https://evil.example'), '/dashboard');
});

test('registering someone gives them a login code', async () => {
  const boss = await bossBrowser();
  const { html } = await boss.post('/admin/employee-registration', {
    employee_number: '77', name: 'New Person', mobile: '9876543210', email: 'seven@example.com', date_joined: '2026-12-01',
    account_role: 'employee', role: 'Full-time', branch_mode: 'one', branch: 'Branch 1', shift_custom: '1', shift_start: '09:30', shift_end: '18:30',
  });
  const code = html.match(/Login code: (\d{6})</);
  assert.ok(code, (html.match(/color:#C62828[^>]*>([^<]*)/) || [])[1]);
  assert.equal((await browser('10.0.8.1').enter('EMP-077', code[1])).url, '/email-setup');
});

test('the main admin keeps a password, changed only with the current one', async () => {
  const boss = browser('10.0.9.1'), laptop = browser('10.0.9.2');
  mail = [];
  assert.match((await boss.ask('admin')).html, /type="password"/);
  assert.equal(mail.length, 0);
  for (const b of [boss, laptop]) await b.post('/login', { username: 'admin', password: 'admin123' });
  const body = { new_password: 'boss-own-pass', confirm_password: 'boss-own-pass' };
  assert.match((await boss.post('/change-password', { ...body, current_password: 'wrong' })).html, /Current password is incorrect/);
  assert.match((await boss.post('/change-password', { ...body, current_password: 'admin123' })).html, /Password changed/);
  assert.equal((await laptop.get('/dashboard')).url, '/login');
  const { hash } = await one("SELECT password_hash AS hash FROM users WHERE username = 'EMP-001'");
  await db.execute({ sql: "UPDATE users SET password_hash = ?, must_change_password = 1 WHERE username = 'admin'", args: [hash] });
  const forced = await browser('10.0.9.3').post('/login', { username: 'admin', password: 'password123' });
  assert.equal(forced.url, '/change-password');
  await db.execute("UPDATE users SET must_change_password = 0 WHERE username = 'admin'");
});

test('an email that fails to send is said where it helps and logged without the address', async () => {
  mailFails = true;
  const logged = [];
  const realError = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const boss = browser('10.0.10.1');
    await boss.post('/login', { username: 'admin', password: 'password123' });
    const { html } = await boss.post('/admin/employee/login-code', { employee_id: 'EMP-005' });
    const phone = browser('10.0.10.2');
    await phone.enter('EMP-005', html.match(/Login code: (\d{6})</)[1]);
    assert.match((await phone.post('/email-setup/send', { email: 'five@example.com' })).html, /couldn't send/);
    assert.match((await browser('10.0.10.3').ask('EMP-003')).html, /If EMP-003 has a confirmed email/);
  } finally {
    mailFails = false;
    console.error = realError;
  }
  assert.doesNotMatch(logged.join('\n'), /@example\.com/);
  const row = await one("SELECT * FROM activity_log WHERE action = 'account_email_failed' AND employee_id = 'EMP-005'");
  assert.equal(activitySentence(row, { employeeName: () => 'Employee 5' }).map(x => x.text).join(''), 'An email to Employee 5 could not be sent');
});
