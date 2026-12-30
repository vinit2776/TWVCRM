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
  assert.match(page.html, /Verify your email first/);
  assert.equal(mail.length, 0, 'an address nobody verified is never sent a login code');

  const handed = await managerCode('EMP-001');
  const setup = await phone.enter('emp-001', handed);
  assert.equal(setup.url, '/email-setup', 'asked to confirm right after login');
  assert.match(setup.html, /Is it yours\?/);
  assert.match(setup.html, /one@example\.com/);
  assert.match((await phone.get('/dashboard')).html, /Verify your email so you can log in/, '"Not now" reaches the dashboard, with a reminder');

  await phone.post('/email-setup/send', { email: 'one@example.com' });
  assert.doesNotMatch(mail[0].text, /EMP-001/, 'a stranger at a mistyped address learns no employee ID');
  const confirm = lastCode();
  assert.match((await phone.post('/email-setup/confirm', { code: wrongFor(confirm) })).html, /isn't right/);
  const home = await phone.post('/email-setup/confirm', { code: confirm });
  assert.match(home.html, /Email verified\. Your login codes/);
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

test('the code page says where the code went, and when there were too many tries or codes', async () => {
  const a = browser('10.0.1.1');
  mail = [];
  const page = await a.ask('emp2');
  assert.equal(page.url, '/login/code');
  assert.match(page.html, /tw•••••@example\.com/);
  assert.doesNotMatch(page.html, /two@example/, 'never the whole address');
  assert.doesNotMatch((await browser('10.0.1.2').get('/login/code')).html, /example\.com/, 'nor to a browser that asked for nothing');
  const wrong = wrongFor(lastCode());
  for (let i = 0; i < 4; i++) assert.match((await a.enter('EMP-002', wrong)).html, /isn't right/);
  assert.match((await a.enter('EMP-002', wrong)).html, /Too many wrong codes/);
  for (let i = 0; i < 4; i++) await a.ask('EMP-002');
  assert.match((await a.ask('EMP-002')).html, /Too many codes sent/, 'the sixth in an hour from one network is refused');
  assert.equal(mail.length, 5);
});

test('an unknown ID is said to be unknown, and one network can only look up so many', async () => {
  const a = browser('10.0.12.1');
  assert.match((await a.ask('EMP-999')).html, /We can't find EMP-999/);
  assert.match((await a.ask('<b>x')).html, /We can't find &lt;b&gt;x/);
  const now = Date.now();
  await db.batch(Array.from({ length: R.LOOKUPS_PER_NETWORK_HOUR }, () => ({
    sql: "INSERT INTO login_codes (kind, user_id, id_key, code_hash, ip, created_at, expires_at) VALUES ('lookup', 0, 'x', '', '10.0.12.2', ?, ?)", args: [now, now],
  })));
  mail = [];
  const b = browser('10.0.12.2');
  for (const id of ['EMP-002', 'EMP-999']) assert.match((await b.ask(id)).html, /Too many tries from this network/);
  assert.equal(mail.length, 0);
  assert.match((await b.ask('admin')).html, /type="password"/, 'the main admin is not locked out');
  assert.match((await b.enter('2', await managerCode('EMP-002'))).url, /^\/email-setup/, "a manager's code still works");
  await db.execute("UPDATE employees SET confirmed_email = email WHERE id = 'EMP-002'");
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

// --- Verifying an email with a link ---
const linkIn = (m) => new URL(m.text.match(/https?:\S+\/verify-email#token=\w+/)[0]);
const tokenIn = (link) => new URLSearchParams(link.hash.slice(1)).get('token');
const verify = (b, link, username) => b.post('/verify-email', { token: tokenIn(link), username });
// Opening a link: the page it lands on posts the token, as its script does.
const openLink = (b, link) => b.post('/verify-email', { token: tokenIn(link) });
const employee = (id) => one('SELECT * FROM employees WHERE id = ?', [id]);
const reset = (id, email = null, unvouched = 0) => db.batch([
  { sql: 'UPDATE employees SET email = ?, confirmed_email = NULL, email_unvouched = ? WHERE id = ?', args: [email, unvouched, id] },
  { sql: 'DELETE FROM email_verifications', args: [] },
]);
const enrol = async (number, email) => (await bossBrowser()).post('/admin/employee-registration', {
  employee_number: String(number), name: `New Person ${number}`, mobile: '9876543210', email, date_joined: '2026-12-01',
  account_role: 'employee', role: 'Full-time', branch_mode: 'one', branch: 'Branch 1', shift_custom: '1', shift_start: '09:30', shift_end: '18:30',
});
const waitFor = async (check) => { for (let i = 0; i < 100 && !check(); i++) await new Promise(r => setTimeout(r, 10)); };

test('what stands between an ID and a code', () => {
  assert.equal(R.loginStep(null), 'unknown');
  assert.equal(R.loginStep({ confirmed_email: 'a@x.in', email: 'b@x.in' }), 'verified');
  assert.equal(R.loginStep({ email: 'a@x.in' }), 'verify');
  assert.equal(R.loginStep({ email: 'a@x.in', email_unvouched: 1 }), 'add', 'nobody but the phone holder has seen this address');
  assert.equal(R.loginStep({}, { verified_at: null, closed_at: null }), 'verify_own');
  assert.equal(R.loginStep({}, { verified_at: 1, closed_at: null }), 'waiting');
  assert.equal(R.loginStep({}, { verified_at: 1, closed_at: 2, decision: 'declined' }), 'add');
  assert.deepEqual(['59', 'emp59', 'EMP-059', 'admin'].map(R.loginIdFrom), ['EMP-059', 'EMP-059', 'EMP-059', 'admin']);
  assert.deepEqual(['priya@x.in', 'ab@x.in', 'a@x.in'].map(R.maskEmail), ['pr•••••@x.in', 'a•••••@x.in', 'a•••••@x.in']);
});

test('enrolling with an email sends a link; no code until it is verified; then codes work', async () => {
  mail = [];
  const { html } = await enrol(77, 'seven@example.com');
  assert.match(html, /New Person 77 is registered as EMP-077/);
  assert.doesNotMatch(html, /Login code:/);
  assert.deepEqual(mail.map(m => m.to[0]), ['seven@example.com']);
  assert.doesNotMatch(mail[0].text + mail[0].html, /EMP-077/, 'a stranger at a mistyped address learns no employee ID');
  const link = linkIn(mail[0]);

  const phone = browser('10.1.1.1');
  const early = await phone.ask('77');
  assert.match(early.html, /isn't verified, so we can't send you a login code\. We sent a link to se•••••@example\.com on \d+ \w+/);
  assert.match(early.html, /Send verification email again/);
  assert.match((await phone.post('/login', { username: 'EMP-077', check: '1' })).html, /isn't verified yet/);
  assert.match((await phone.post('/login/verify-email', { username: 'EMP-077' })).html, /Verification email sent to se•••••@example\.com/);
  assert.equal(mail.length, 2);

  assert.match((await openLink(phone, link)).html, /Enter your employee ID to finish/);
  assert.equal((await employee('EMP-077')).confirmed_email, null, 'opening the link is not enough: mail scanners do that');
  assert.match((await verify(phone, link, 'EMP-001')).html, /doesn't match this email/);
  assert.match((await verify(phone, link, 'emp 77')).html, /Your login codes will now be sent to this email/);
  assert.equal((await employee('EMP-077')).confirmed_email, 'seven@example.com');
  assert.match((await openLink(phone, link)).html, /Email verified/, 'tapping it again is not an error');
  assert.match((await openLink(phone, linkIn(mail[1]))).html, /no longer works/);

  mail = [];
  await phone.ask('77');
  assert.deepEqual(mail[0].to, ['seven@example.com']);
  assert.match((await phone.enter('EMP-077', lastCode())).url, /^\/dashboard/);
});

test('enrolling needs an email', async () => {
  mail = [];
  for (const email of ['', '  ', 'nope']) assert.match((await enrol(78, email)).html, /Enter a valid email address/);
  assert.equal(await employee('EMP-078'), undefined);
  assert.equal(mail.length, 0);
});

test('enrolling when the email fails to send gives a login code instead', async () => {
  const realError = console.error;
  console.error = () => {};
  mailFails = true;
  try {
    const failed = await enrol(79, 'nine@example.com');
    assert.match(failed.html, /couldn't be sent/);
    assert.equal((await browser('10.1.2.1').enter('EMP-079', failed.html.match(/Login code: (\d{6})</)[1])).url, '/email-setup');
    assert.match((await browser('10.1.2.2').post('/login/verify-email', { username: '79' })).html, /couldn't send the email/);
  } finally { mailFails = false; console.error = realError; }
});

test('a link dies after five wrong IDs, a week, a corrected address, or a manager code', async () => {
  const boss = await bossBrowser(), b = browser('10.1.3.1');
  const fresh = async () => {
    await reset('EMP-004', 'typo@example.com');
    mail = [];
    await boss.post('/admin/employee/send-verification', { employee_id: 'EMP-004', email: 'typo@example.com' });
    return linkIn(mail[0]);
  };
  let link = await fresh();
  await Promise.all(Array.from({ length: 9 }, () => verify(b, link, 'EMP-001')));
  assert.match((await verify(b, link, 'EMP-004')).html, /no longer works/, 'guessed at');
  link = await fresh();
  await db.execute('UPDATE email_verifications SET expires_at = 1');
  assert.match((await verify(b, link, 'EMP-004')).html, /no longer works/, 'expired');
  link = await fresh();
  await managerCode('EMP-004');
  assert.match((await verify(b, link, 'EMP-004')).html, /no longer works/, 'replaced by a manager code');
  link = await fresh();
  const e = await employee('EMP-004');
  mail = [];
  const saved = await boss.post('/admin/employee/edit', {
    employee_id: 'EMP-004', name: e.name, mobile: '9876543210', email: 'right@example.com', date_joined: '2026-12-01',
    account_role: 'employee', branch_mode: 'one', branch: 'Branch 1', shift_custom: '1', shift_start: '09:30', shift_end: '18:30',
  });
  assert.match(saved.html, /Verification email sent to/);
  assert.deepEqual(mail[0].to, ['right@example.com']);
  assert.match((await verify(b, link, 'EMP-004')).html, /no longer works/, 'the address was corrected');
  assert.match((await verify(b, linkIn(mail[0]), 'EMP-004')).html, /Your login codes will now/);
  assert.match((await verify(b, new URL('http://x/verify-email#token=nope'), 'EMP-004')).html, /no longer works/);
});

test('no email: they add one, verify it, and it does nothing until a manager approves', async () => {
  await reset('EMP-003');
  const phone = browser('10.1.4.1'), stranger = browser('10.1.4.2');
  assert.match((await phone.ask('3')).html, /Add your email/);
  assert.match((await phone.post('/login/add-email', { username: 'EMP-003', email: 'nope' })).html, /valid email/);
  mail = [];
  assert.match((await phone.post('/login/add-email', { username: 'EMP-003', email: 'Mine@Example.com' })).html, /Verification email sent to mine@example\.com/);
  assert.deepEqual(mail[0].to, ['mine@example.com']);
  assert.match((await stranger.ask('EMP-003')).html, /Add your email/, "another browser doesn't see it");
  await db.execute("UPDATE employees SET confirmed_email = 'boss@example.com', email = 'boss@example.com' WHERE id = 'EMP-001'");
  await db.execute("UPDATE users SET role = 'manager' WHERE username IN ('EMP-001', 'EMP-003')");
  const link = linkIn(mail[0]);
  mail = [];
  assert.match((await verify(phone, link, '3')).html, /Waiting for your manager/);
  await waitFor(() => mail.length);
  assert.ok(mail[0].to.includes('boss@example.com') && !mail[0].to.includes('mine@example.com'), 'managers are told');
  assert.match(mail[0].text, /mine@example\.com/);
  mail = [];
  assert.match((await phone.ask('EMP-003')).html, /Waiting for your manager/);
  assert.match((await phone.get('/login/status')).html, /Waiting for your manager/);
  assert.equal(mail.length, 0, 'no code before approval');
  assert.equal((await employee('EMP-003')).email, null);

  // Their own request is for someone else to decide.
  const { id } = await one('SELECT id FROM email_verifications WHERE verified_at IS NOT NULL AND closed_at IS NULL');
  const self = browser('10.1.4.3');
  // A code issued directly, because "Give login code" would settle the request.
  await db.execute({
    sql: "INSERT INTO login_codes (kind, user_id, id_key, code_hash, created_at, expires_at) SELECT 'manager', id, 'x', (SELECT password_hash FROM users WHERE username = 'EMP-001'), ?, ? FROM users WHERE username = 'EMP-003'",
    args: [Date.now(), Date.now() + 60000],
  });
  assert.match((await self.enter('EMP-003', 'password123')).url, /^\/(dashboard|email-setup)/, 'signed in as a manager');
  assert.doesNotMatch((await self.get('/admin/employee-registration')).html, /mine@example\.com/);
  await self.post('/admin/employee/email-approval', { id, decision: 'approve' });
  assert.equal((await employee('EMP-003')).confirmed_email, null, 'not approved by themselves');
  await db.execute("UPDATE users SET role = 'employee' WHERE username IN ('EMP-001', 'EMP-003')");
  assert.equal((await (await setUp('EMP-002', 'two@example.com', '10.1.4.9')).post('/admin/employee/email-approval', { id, decision: 'approve' })).status, 403);

  const boss = await bossBrowser();
  assert.match((await boss.get('/dashboard')).html, /Emails waiting for approval \(1\)[\s\S]*mine@example\.com/);
  assert.match((await boss.get('/admin/employee-registration')).html, /Employee Registration \(1\)/);
  mail = [];
  await boss.post('/admin/employee/email-approval', { id, decision: 'approve' });
  assert.equal((await employee('EMP-003')).confirmed_email, 'mine@example.com');
  assert.match(mail[0].subject, /email is approved/);
  assert.doesNotMatch((await boss.get('/dashboard')).html, /Emails waiting for approval/);
  await phone.ask('EMP-003');
  assert.match((await phone.enter('EMP-003', lastCode())).url, /^\/dashboard/);
});

test('a declined email never gets a code, and the employee is told', async () => {
  await reset('EMP-003');
  const phone = browser('10.1.5.1'), boss = await bossBrowser();
  mail = [];
  await phone.post('/login/add-email', { username: 'EMP-003', email: 'other@example.com' });
  const link = linkIn(mail[0]);
  await verify(phone, link, 'EMP-003');
  const { id } = await one('SELECT id FROM email_verifications WHERE closed_at IS NULL');
  await boss.post('/admin/employee/email-approval', { id, decision: 'decline' });
  await boss.post('/admin/employee/email-approval', { id, decision: 'approve' });
  assert.equal((await employee('EMP-003')).confirmed_email, null, 'decided once');
  assert.match((await phone.ask('EMP-003')).html, /didn't approve that email/);
  assert.match((await verify(phone, link, 'EMP-003')).html, /no longer works/);
});

test('an address the employee typed in the app needs a manager before a link can verify it', async () => {
  await reset('EMP-005', 'manager-typed@example.com');
  const thief = browser('10.1.6.1');
  await thief.enter('EMP-005', await managerCode('EMP-005'));
  await thief.post('/email-setup/send', { email: 'thief@example.com' });
  await thief.post('/email-setup/confirm', { code: lastCode() });
  await managerCode('EMP-005'); // the phone was lost
  mail = [];
  assert.match((await thief.ask('EMP-005')).html, /Add your email/, 'not offered a link to the address they switched to');
  await thief.post('/login/verify-email', { username: 'EMP-005' });
  assert.equal(mail.length, 0);
  const boss = await bossBrowser();
  assert.match((await boss.post('/admin/employee/send-verification', { employee_id: 'EMP-005', email: 'manager-typed@example.com' })).html, /has changed since/);
  assert.equal(mail.length, 0, 'vouches only for the address the manager was looking at');
});

test('verification emails are limited per network, and per address', async () => {
  await reset('EMP-004', 'four@example.com');
  await db.execute("UPDATE employees SET email = NULL, confirmed_email = NULL WHERE id IN ('EMP-003', 'EMP-005')");
  mail = [];
  const b = browser('10.1.7.1');
  for (let i = 0; i < 5; i++) await b.post('/login/verify-email', { username: 'EMP-004' });
  assert.match((await b.post('/login/verify-email', { username: 'EMP-004' })).html, /Too many emails sent/);
  assert.equal(mail.length, 5);
  for (let i = 0; i < 4; i++) await browser(`10.1.8.${i}`).post('/login/add-email', { username: 'EMP-003', email: 'victim@example.com' });
  await browser('10.1.8.8').post('/login/add-email', { username: 'EMP-005', email: 'victim@example.com' });
  assert.match((await browser('10.1.8.9').post('/login/add-email', { username: 'EMP-005', email: 'VICTIM@example.com' })).html, /Too many emails sent/);
  assert.equal(mail.length, 10);
});

test('links to typed addresses are few per network, even at once, and per day for everyone', async () => {
  await db.execute('DELETE FROM email_verifications');
  await db.execute("UPDATE employees SET email = NULL, confirmed_email = NULL WHERE id IN ('EMP-003', 'EMP-004', 'EMP-005')");
  const add = (ip, id, email) => browser(ip).post('/login/add-email', { username: id, email });
  mail = [];
  await Promise.all(Array.from({ length: 24 }, (_, i) => add('10.1.10.1', `EMP-00${3 + i % 3}`, `s${i}@example.com`)));
  assert.equal(mail.length, R.TYPED_LINKS_PER_NETWORK_HOUR);
  // Strangers have used up this ID's day; the employee's own network still gets one.
  const { user_id } = await one("SELECT id AS user_id FROM users WHERE employee_id = 'EMP-003'");
  const fill = (n) => db.batch(Array.from({ length: n }, (_, i) => ({
    sql: "INSERT INTO email_verifications (user_id, email, own, token_hash, ip, created_at, expires_at) VALUES (?, 'x@example.com', 1, ?, '10.1.10.2', ?, 1)",
    args: [user_id, `fill-${n}-${i}`, Date.now() - 2 * R.HOUR_MS],
  })));
  await fill(R.LOGIN_CODES_PER_DAY);
  assert.match((await add('10.1.10.3', 'EMP-003', 'owner@example.com')).html, /Verification email sent/);
  assert.match((await add('10.1.10.3', 'EMP-003', 'owner@example.com')).html, /Too many emails sent/);
  await fill(R.TYPED_LINKS_PER_DAY - R.LOGIN_CODES_PER_DAY - R.TYPED_LINKS_PER_NETWORK_HOUR - 1);
  mail = [];
  assert.match((await add('10.1.10.4', 'EMP-005', 'late@example.com')).html, /Too many emails sent/);
  assert.equal(mail.length, 0);
  // Addresses a manager put on file don't share that limit.
  await db.execute("UPDATE employees SET email = 'four@example.com' WHERE id = 'EMP-004'");
  assert.match((await browser('10.1.10.5').post('/login/verify-email', { username: 'EMP-004' })).html, /Verification email sent/);
  await db.execute('DELETE FROM email_verifications');
});

test("a link's token never reaches the server log, and opening it uses up no tries", async () => {
  await reset('EMP-004', 'four@example.com');
  mail = [];
  const b = browser('10.1.11.1'), logged = [], real = console.log;
  console.log = (...args) => logged.push(args.join(' '));
  try {
    await b.post('/login/verify-email', { username: 'EMP-004' });
    const link = linkIn(mail[0]);
    assert.equal(link.search, '');
    assert.match((await b.get(link.pathname)).html, /location\.hash/);
    for (let i = 0; i < 6; i++) assert.match((await openLink(b, link)).html, /Enter your employee ID to finish/);
    assert.match((await verify(b, link, 'EMP-004')).html, /Your login codes will now/);
    assert.ok(logged.length > 0 && !logged.some(l => l.includes(tokenIn(link))));
  } finally { console.log = real; }
});

test('someone who has left gets no code, link or approval, and deleting clears their links', async () => {
  const boss = await bossBrowser(), b = browser('10.1.12.1');
  const leave = (id, on) => db.execute({ sql: 'UPDATE employees SET last_day = ? WHERE id = ?', args: [on ? '2020-01-01' : null, id] });
  await db.execute('DELETE FROM email_verifications');
  await reset('EMP-004', 'four@example.com');
  await reset('EMP-003');
  mail = [];
  await b.post('/login/verify-email', { username: 'EMP-004' });
  const link = linkIn(mail[0]);
  await b.post('/login/add-email', { username: 'EMP-003', email: 'mine@example.com' });
  await verify(b, linkIn(mail[1]), 'EMP-003');
  const { id } = await one('SELECT id FROM email_verifications WHERE own = 1');
  await leave('EMP-003', true);
  await leave('EMP-004', true);
  mail = [];
  for (const who of ['EMP-003', '4']) assert.match((await b.ask(who)).html, /This login is closed/);
  assert.match((await b.post('/login/verify-email', { username: 'EMP-004' })).html, /This login is closed/);
  assert.match((await b.post('/login/add-email', { username: 'EMP-003', email: 'again@example.com' })).html, /This login is closed/);
  assert.match((await verify(b, link, 'EMP-004')).html, /no longer works/);
  assert.match((await boss.post('/admin/employee/send-verification', { employee_id: 'EMP-004', email: 'four@example.com' })).html, /has left/);
  assert.doesNotMatch((await boss.get('/dashboard')).html, /Emails waiting for approval/);
  await boss.post('/admin/employee/email-approval', { id, decision: 'approve' });
  assert.equal((await employee('EMP-003')).confirmed_email, null);
  assert.equal((await employee('EMP-004')).confirmed_email, null);
  assert.equal(mail.length, 0);
  // Opening the employee list settles them: nothing they started is left open.
  await boss.get('/admin/employee-registration');
  assert.equal((await one('SELECT COUNT(*) AS c FROM email_verifications WHERE closed_at IS NULL')).c, 0);
  await leave('EMP-003', false);
  await leave('EMP-004', false);

  await enrol(91, 'mistake@example.com');
  const { user } = await one("SELECT id AS user FROM users WHERE employee_id = 'EMP-091'");
  const links = async () => (await one('SELECT COUNT(*) AS c FROM email_verifications WHERE user_id = ?', [user])).c;
  assert.equal(await links(), 1);
  await boss.post('/admin/employee/delete', { employee_id: 'EMP-091', typed_id: 'EMP-091' });
  assert.equal(await employee('EMP-091'), undefined);
  assert.equal(await links(), 0);
});

test('the waiting pages come in Tamil', async () => {
  await reset('EMP-004', 'four@example.com');
  const b = browser('10.1.9.1');
  await b.get('/login?lang=ta');
  assert.match((await b.ask('4')).html, /முதலில் உங்கள் மின்னஞ்சலை உறுதிசெய்யவும்/);
  assert.match((await b.get('/login/status?lang=en')).html, /Verify your email first/);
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
    await db.execute("UPDATE employees SET email = 'fails@example.com', confirmed_email = 'fails@example.com' WHERE id = 'EMP-003'");
    assert.match((await browser('10.0.10.3').ask('EMP-003')).html, /The code couldn't be sent[\s\S]*fa•••••@example\.com/);
  } finally {
    mailFails = false;
    console.error = realError;
  }
  assert.doesNotMatch(logged.join('\n'), /@example\.com/);
  const row = await one("SELECT * FROM activity_log WHERE action = 'account_email_failed' AND employee_id = 'EMP-005'");
  assert.equal(activitySentence(row, { employeeName: () => 'Employee 5' }).map(x => x.text).join(''), 'An email to Employee 5 could not be sent');
});
