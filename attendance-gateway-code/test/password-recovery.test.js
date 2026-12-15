'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

// The whole flow runs against a throwaway database file. No email can leave: every call
// to the email service is answered here, and any other outside call fails the test.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'attendance-recovery-'));
process.env.TURSO_DATABASE_URL = `file:${path.join(dir, 'test.db')}`;
process.env.TURSO_AUTH_TOKEN = '';
process.env.SEED_DEMO_DATA = 'true';
process.env.RESEND_API_KEY = 'test-key';
process.env.APP_URL = 'https://attendance.test';

const R = require('../password-recovery');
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
  await db.execute("UPDATE users SET must_change_password = 0");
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
  return { get: go, post: go, login: (username, password) => go('/login', { username, password }) };
}
const one = async (sql, args = []) => (await db.execute({ sql, args })).rows[0];
const lastCode = () => mail.at(-1).text.match(/\b\d{6}\b/)[0];
const linkIn = (m) => m.text.match(/https:\/\/attendance\.test(\/reset-password\?token=[0-9a-f]+)/)[1];
const tempPasswordIn = (html) => html.match(/Password: ([a-z0-9]{10})</)[1];

test('rules: limits, password checks, email state, log redaction', () => {
  const from = (ip, n) => Array.from({ length: n }, () => ({ ip }));
  assert.equal(R.canRequestReset(from('a', 2), 'a'), true);
  assert.equal(R.canRequestReset(from('a', 3), 'a'), false);
  assert.equal(R.canRequestReset(from('a', 3), 'b'), true, "a stranger's requests don't use up yours");
  assert.equal(R.canRequestReset([...from('a', 3), ...from('b', 3), ...from('c', 4)], 'd'), false);
  assert.equal(R.newPasswordProblem('short', 'short'), 'auth.error_short');
  assert.equal(R.newPasswordProblem('password123', 'password123'), 'auth.error_default');
  assert.equal(R.newPasswordProblem('longenough', 'different'), 'auth.error_mismatch');
  assert.equal(R.newPasswordProblem('longenough', 'longenough'), null);
  assert.equal(R.emailState({}), 'none');
  assert.equal(R.emailState({ email: 'a@x.in' }), 'unconfirmed');
  assert.equal(R.emailState({ email: 'b@x.in', recovery_email: 'a@x.in' }), 'changing');
  assert.equal(R.emailState({ email: 'a@x.in', recovery_email: 'a@x.in' }), 'confirmed');
  assert.equal(R.loggableUrl('/reset-password?lang=ta&token=abc123'), '/reset-password?lang=ta&token=[hidden]');
});

test('every sign-in text has a Tamil version with the same placeholders', () => {
  for (const key of Object.keys(EN).filter(k => /^auth\.|^nav\.change_/.test(k))) {
    assert.ok(TA[key], `${key} has no Tamil`);
    assert.deepEqual(TA[key].match(/{{\w+}}/g), EN[key].match(/{{\w+}}/g), key);
  }
});

test('no email on file: set up with a code, then reset by link without a manager', async () => {
  const phone = browser();
  const setup = await phone.login('EMP-001', 'password123');
  assert.equal(setup.url, '/email-setup', 'offered right after login');
  assert.match(setup.html, /Add your email/);
  assert.match((await phone.get('/dashboard')).html, /Add your email so you can reset/, '"Not now" reaches the dashboard, with a reminder');

  mail = [];
  assert.match((await phone.post('/email-setup/send', { email: 'nope' })).html, /valid email/);
  assert.match((await phone.post('/email-setup/send', { email: 'one@example.com' })).html, /one@example\.com/);
  assert.doesNotMatch(mail[0].text, /EMP-001/, 'a stranger at a mistyped address learns no employee ID');

  await browser().post('/forgot-password', { username: 'EMP-001' });
  assert.equal(mail.length, 1, 'an unconfirmed address never gets a reset link');

  const code = lastCode();
  assert.match((await phone.post('/email-setup/confirm', { code: code === '000000' ? '000001' : '000000' })).html, /isn't right/);
  assert.match((await phone.post('/email-setup/confirm', { code })).html, /Email confirmed/);

  mail = [];
  const other = browser('10.0.0.2');
  assert.match((await other.post('/forgot-password', { username: 'emp-001' })).html, /Check your email/);
  await other.post('/forgot-password', { username: 'EMP-001' });
  assert.deepEqual(mail.map(m => m.to), [['one@example.com'], ['one@example.com']]);
  const [first, second] = mail.map(linkIn);
  const stored = await one('SELECT token_hash FROM password_resets ORDER BY id LIMIT 1');
  assert.ok(!first.includes(stored.token_hash));

  assert.match((await other.get(first)).html, /Set a new password/, 'an older link still works');
  await other.get(first);
  const token = first.split('token=')[1];
  assert.match((await other.post('/reset-password', { token, new_password: 'short', confirm_password: 'short' })).html, /at least 8/);
  mail = [];
  assert.match((await other.post('/reset-password', { token, new_password: 'my-own-pass', confirm_password: 'my-own-pass' })).html, /Password saved/);
  assert.match(mail[0].subject, /password was changed/);
  assert.match((await other.get(first)).html, /no longer works/);
  assert.match((await other.get(second)).html, /no longer works/, 'using one link ends the others');
  assert.equal((await phone.get('/dashboard')).url, '/login', 'signed out everywhere');
  assert.match((await other.login('EMP-001', 'my-own-pass')).url, /^\/dashboard/, 'a confirmed email skips the setup screen');
});

test('forgot password gives nothing away and is limited per network', async () => {
  const strip = (html, id) => html.split(id).join('ID');
  const known = await browser('10.0.1.1').post('/forgot-password', { username: 'EMP-001' });
  const unknown = await browser('10.0.1.1').post('/forgot-password', { username: 'EMP-999' });
  assert.equal(strip(known.html, 'EMP-001'), strip(unknown.html, 'EMP-999'));
  mail = [];
  for (let i = 0; i < 3; i++) await browser('10.0.1.1').post('/forgot-password', { username: 'EMP-001' });
  assert.equal(mail.length, 2, 'the fourth from one network is not sent');
  await browser('10.0.1.2').post('/forgot-password', { username: 'EMP-001' });
  assert.equal(mail.length, 3, 'another network still can');
});

test('codes: five tries, then only a new one works', async () => {
  const phone = browser();
  await phone.login('EMP-002', 'password123');
  await phone.post('/email-setup/send', { email: 'two@example.com' });
  const code = lastCode();
  const wrong = code === '111111' ? '222222' : '111111';
  for (let i = 0; i < 4; i++) assert.match((await phone.post('/email-setup/confirm', { code: wrong })).html, /isn't right/);
  assert.match((await phone.post('/email-setup/confirm', { code: wrong })).html, /Too many wrong/);
  assert.match((await phone.post('/email-setup/confirm', { code })).html, /Too many wrong/);
  await phone.post('/email-setup/send', { email: 'two@example.com' });
  await db.execute('UPDATE email_codes SET expires_at = 1 WHERE used_at IS NULL');
  assert.match((await phone.post('/email-setup/confirm', { code: lastCode() })).html, /expired/);
  await phone.post('/email-setup/send', { email: 'two@example.com' });
  assert.match((await phone.post('/email-setup/confirm', { code: lastCode() })).html, /Email confirmed/);
});

test('changing a confirmed email: the old one works until the new one is confirmed, then is told', async () => {
  const phone = browser();
  await phone.login('EMP-002', 'password123');
  await phone.post('/email-setup/send', { email: 'two-new@example.com' });
  const code = lastCode();
  mail = [];
  await browser().post('/forgot-password', { username: 'EMP-002' });
  assert.deepEqual(mail[0].to, ['two@example.com']);
  const link = linkIn(mail[0]);
  mail = [];
  await phone.post('/email-setup/confirm', { code });
  assert.deepEqual(mail[0].to, ['two@example.com']);
  assert.match(mail[0].subject, /email was changed/);
  assert.match((await browser().get(link)).html, /no longer works/);
});

test('manager: resets with a one-time password, and cannot confirm an email for someone', async () => {
  const boss = browser();
  await boss.login('admin', 'admin123');
  const list = await boss.get('/admin/employee-registration');
  assert.match(list.html, /Still on password123/);
  const reset = await boss.post('/admin/employee/reset-password', { employee_id: 'EMP-003' });
  const temp = tempPasswordIn(reset.html);
  assert.doesNotMatch((await boss.get('/admin/employee-registration')).html, new RegExp(temp), 'shown once only');

  const phone = browser();
  assert.match((await phone.login('EMP-003', 'password123')).html, /Incorrect/);
  const forced = await phone.login('EMP-003', temp);
  assert.equal(forced.url, '/change-password');
  assert.doesNotMatch(forced.html, /current_password/);
  assert.equal((await phone.get('/dashboard')).url, '/change-password', 'no way round it');
  assert.match((await phone.post('/change-password', { new_password: temp, confirm_password: temp })).html, /different from the current/);
  assert.match((await phone.post('/change-password', { new_password: 'three-own-pass', confirm_password: 'three-own-pass' })).html, /password recovery/);

  const again = tempPasswordIn((await boss.post('/admin/employee/reset-password', { employee_id: 'EMP-003' })).html);
  await db.execute("UPDATE users SET temp_password_expires_at = 1 WHERE employee_id = 'EMP-003'");
  assert.match((await browser().login('EMP-003', again)).html, /temporary password has expired/);
  assert.match((await boss.get('/admin/employee-registration')).html, /Temporary password expired/);

  mail = [];
  await db.execute("UPDATE employees SET email = 'three@example.com' WHERE id = 'EMP-003'");
  await browser().post('/forgot-password', { username: 'EMP-003' });
  assert.equal(mail.length, 0);
});

test('change password while signed in keeps this device and signs out the rest', async () => {
  const phone = browser(), laptop = browser();
  await phone.login('EMP-004', 'password123');
  await laptop.login('EMP-004', 'password123');
  const body = { new_password: 'four-own-pass', confirm_password: 'four-own-pass' };
  assert.match((await phone.post('/change-password', { ...body, current_password: 'wrong' })).html, /Current password is incorrect/);
  assert.match((await phone.post('/change-password', { ...body, current_password: 'password123' })).html, /Password changed/);
  assert.equal((await laptop.get('/dashboard')).url, '/login');
});

test('an email that fails to send is said where it helps and logged without the address', async () => {
  mailFails = true;
  const logged = [];
  const realError = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  try {
    const phone = browser();
    await phone.login('EMP-005', 'password123');
    assert.match((await phone.post('/email-setup/send', { email: 'five@example.com' })).html, /couldn't send/);
    assert.match((await browser('10.0.9.9').post('/forgot-password', { username: 'EMP-002' })).html, /Check your email/);
  } finally {
    mailFails = false;
    console.error = realError;
  }
  assert.doesNotMatch(logged.join('\n'), /@example\.com/);
  const row = await one("SELECT * FROM activity_log WHERE action = 'recovery_email_failed' AND employee_id = 'EMP-005'");
  assert.equal(activitySentence(row, { employeeName: () => 'Employee 5' }).map(x => x.text).join(''), 'An email to Employee 5 could not be sent');
});
