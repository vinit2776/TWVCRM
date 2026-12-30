'use strict';

// Logging in with a 6-digit code instead of a password: one emailed to the address the
// employee confirmed, or a one-time one from a manager. Pure helpers only (no database,
// no request), kept out of server.js so they can be unit-tested.
const crypto = require('node:crypto');
const { t } = require('./i18n');
const { parseEmployeeNumber, formatEmployeeId } = require('./employee-ids');

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const CODE_TTL_MS = 30 * MINUTE_MS;
const CODE_MAX_TRIES = 5;
const MANAGER_CODE_TTL_MS = 24 * HOUR_MS;
// Codes that confirm an email, per signed-in account.
const EMAIL_CODES_PER_HOUR = 5;
// Login codes. The first is per account AND network, so a stranger who knows an employee
// ID can't use up that person's own requests. The second caps one account across all
// networks: with `CODE_MAX_TRIES` guesses a code, it is what keeps guessing hopeless, and it
// keeps anyone's inbox from being flooded. The third stops one network trying every ID.
const LOGIN_CODES_PER_HOUR = 5;
const LOGIN_CODES_PER_DAY = 20;
const LOGIN_CODES_PER_NETWORK_HOUR = 100;
// The login page says whether an ID exists and how far along its email is, so one network
// only gets to look up so many. High enough for a whole office behind one connection.
const LOOKUPS_PER_NETWORK_HOUR = 200;
// Links that verify an email. Few tries at the ID, because IDs are easy to guess and the
// link may have gone to a stranger. The per-address limit keeps the "add your email" form
// from being used to flood somebody's inbox.
const VERIFY_LINK_TTL_MS = 7 * 24 * HOUR_MS;
const VERIFY_LINK_MAX_TRIES = 5;
const VERIFY_LINKS_PER_ADDRESS_HOUR = 5;
// Links to an address typed on the login page. Anyone can ask for one, to anybody's inbox,
// so these are far fewer: the daily limit covers the whole app, and is what stops a
// stranger using up the email allowance that login codes need.
const TYPED_LINKS_PER_NETWORK_HOUR = 10;
const TYPED_LINKS_PER_DAY = 40;

// Only logins with no employee profile (the main admin) have a password.
const MIN_PASSWORD_LENGTH = 8;
// The old shared default. Printed in this repo's history, so it must never be a password.
const OLD_DEFAULT_PASSWORD = 'password123';

function generateCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

// Ties an emailed code to the browser that asked for it. The browser keeps the token in a
// cookie; the database only holds its hash.
function generateRequestToken() {
  return crypto.randomBytes(24).toString('hex');
}
function hashRequestToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// `recent` is the last day's emailed-code requests for this account: [{ ip, created_at }].
function canRequestLoginCode(recent, ip, networkLastHour, now) {
  return recent.length < LOGIN_CODES_PER_DAY
    && recent.filter(r => r.ip === ip && r.created_at > now - HOUR_MS).length < LOGIN_CODES_PER_HOUR
    && networkLastHour < LOGIN_CODES_PER_NETWORK_HOUR;
}

// The same for a link to an address typed on the login page. `recent` is the last day's for
// this ID, from any network. The daily limit doesn't stop a network's first request, so
// strangers elsewhere can't use it to keep the real employee out.
function canRequestTypedLink(recent, ip, now) {
  const mine = recent.filter(r => r.ip === ip);
  return mine.length === 0
    || (recent.length < LOGIN_CODES_PER_DAY && mine.filter(r => r.created_at > now - HOUR_MS).length < LOGIN_CODES_PER_HOUR);
}

// The ID as it's stored, for what people type: "EMP-015", "emp15", "15". Anything else (the
// main admin's username) comes back as typed.
function loginIdFrom(typed) {
  const number = parseEmployeeNumber(typed);
  return number ? formatEmployeeId(number) : typed;
}

// "priya@gmail.com" -> "pr•••••@gmail.com": enough to know which inbox to open.
function maskEmail(email) {
  const at = email.lastIndexOf('@');
  return `${email.slice(0, Math.min(2, Math.max(1, at - 1)))}•••••${email.slice(at)}`;
}

// The address a manager has vouched for: typed in by one, or approved. An address the
// employee typed isn't, because whoever holds their phone could have typed it.
function vouchedEmail(employee) {
  return (employee && !Number(employee.email_unvouched) && employee.email) || '';
}

// What stands between this ID and a login code. `own` is the newest request this browser
// made to use an address typed on the login page, if any.
//   'unknown' | 'verified' | 'verify' (a manager's address) | 'waiting' (for approval)
//   | 'verify_own' (an address typed here) | 'add' (no usable address)
function loginStep(employee, own) {
  if (!employee) return 'unknown';
  if (employee.confirmed_email) return 'verified';
  if (vouchedEmail(employee)) return 'verify';
  if (own && !own.closed_at) return own.verified_at ? 'waiting' : 'verify_own';
  return 'add';
}

// People paste codes with spaces, or type the gap they see in the email.
function cleanCode(typed) {
  return String(typed || '').replace(/\s/g, '').slice(0, 12);
}

// i18n key of what's wrong with a new password, or null when it's fine.
function newPasswordProblem(password, confirmation) {
  if (!password || password.length < MIN_PASSWORD_LENGTH) return 'auth.error_short';
  if (password === OLD_DEFAULT_PASSWORD) return 'auth.error_default';
  if (password !== confirmation) return 'auth.error_mismatch';
  return null;
}

// employees.email is the address on file; employees.confirmed_email is the one its owner
// has proved they can read, and the only one a login code is ever sent to.
//   'none' | 'unconfirmed' (nothing usable yet) | 'changing' (old one still works) | 'confirmed'
function emailState(employee) {
  const onFile = (employee && employee.email) || '';
  const confirmed = (employee && employee.confirmed_email) || '';
  if (!confirmed) return onFile ? 'unconfirmed' : 'none';
  return onFile.toLowerCase() === confirmed.toLowerCase() ? 'confirmed' : 'changing';
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Email clients ignore stylesheets, so everything is inline.
function emailDocument(lang, { heading, intro, code, button, footer }) {
  const p = (text, extra = '') => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#4C5A68;${extra}">${escapeHtml(text)}</p>`;
  const html = `<!DOCTYPE html><html lang="${lang}"><body style="margin:0;padding:24px;background:#F5F6F8;font-family:-apple-system,'Segoe UI',Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border:1px solid #E1E5E9;border-radius:12px;"><tr><td style="padding:28px;">
<h1 style="margin:0 0 12px;font-size:20px;color:#1B2430;">${escapeHtml(heading)}</h1>
${p(intro)}
${code ? `<p style="margin:0 0 16px;font-size:30px;font-weight:700;letter-spacing:6px;color:#1B2430;">${escapeHtml(code)}</p>` : ''}
${button ? `<p style="margin:0 0 20px;"><a href="${escapeHtml(button.url)}" style="display:inline-block;padding:12px 22px;background:#1565C0;color:#ffffff;border-radius:8px;font-size:15px;font-weight:600;text-decoration:none;">${escapeHtml(button.label)}</a></p>` : ''}
${p(footer, 'margin-bottom:0;font-size:13px;')}
</td></tr></table></td></tr></table></body></html>`;
  const text = [heading, intro, code, button && button.url, footer].filter(Boolean).join('\n\n') + '\n';
  return { subject: heading, html, text };
}

function loginCodeEmail(lang, { username, code }) {
  return emailDocument(lang, {
    heading: t(lang, 'auth.mail_login_heading'),
    intro: t(lang, 'auth.mail_login_intro', { id: username }),
    code,
    footer: t(lang, 'auth.mail_login_footer'),
  });
}
// Deliberately names no employee ID: if the address was mistyped, a stranger reads this.
function confirmEmailEmail(lang, { code }) {
  return emailDocument(lang, {
    heading: t(lang, 'auth.mail_code_heading'),
    intro: t(lang, 'auth.mail_code_intro'),
    code,
    footer: t(lang, 'auth.mail_code_footer'),
  });
}
// Names no employee ID either, for the same reason: the page it opens asks for it.
function verifyLinkEmail(lang, { url }) {
  return emailDocument(lang, {
    heading: t(lang, 'auth.mail_link_heading'),
    intro: t(lang, 'auth.mail_link_intro'),
    button: { label: t(lang, 'auth.link_button'), url },
    footer: t(lang, 'auth.mail_link_footer'),
  });
}
function emailApprovedEmail(lang, { url }) {
  return emailDocument(lang, {
    heading: t(lang, 'auth.mail_approved_heading'),
    intro: t(lang, 'auth.mail_approved_intro'),
    button: { label: t(lang, 'auth.login'), url },
    footer: t(lang, 'auth.mail_approved_footer'),
  });
}
function emailChangedEmail(lang, { username }) {
  return emailDocument(lang, {
    heading: t(lang, 'auth.mail_email_changed'),
    intro: t(lang, 'auth.mail_changed_intro', { id: username }),
    footer: t(lang, 'auth.mail_changed_footer'),
  });
}

module.exports = {
  HOUR_MS, CODE_TTL_MS, CODE_MAX_TRIES, MANAGER_CODE_TTL_MS,
  EMAIL_CODES_PER_HOUR, LOGIN_CODES_PER_HOUR, LOGIN_CODES_PER_DAY, LOGIN_CODES_PER_NETWORK_HOUR,
  LOOKUPS_PER_NETWORK_HOUR, VERIFY_LINK_TTL_MS, VERIFY_LINK_MAX_TRIES, VERIFY_LINKS_PER_ADDRESS_HOUR,
  TYPED_LINKS_PER_NETWORK_HOUR, TYPED_LINKS_PER_DAY,
  generateCode, generateRequestToken, hashRequestToken,
  canRequestLoginCode, canRequestTypedLink, loginIdFrom, maskEmail, vouchedEmail, loginStep, cleanCode, newPasswordProblem, emailState,
  loginCodeEmail, confirmEmailEmail, verifyLinkEmail, emailApprovedEmail, emailChangedEmail,
};
