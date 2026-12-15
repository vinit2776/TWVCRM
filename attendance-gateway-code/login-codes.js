'use strict';

// Logging in with a 6-digit code instead of a password: one emailed to the address the
// employee confirmed, or a one-time one from a manager. Pure helpers only (no database,
// no request), kept out of server.js so they can be unit-tested.
const crypto = require('node:crypto');
const { t } = require('./i18n');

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
function emailDocument(lang, { heading, intro, code, footer }) {
  const p = (text, extra = '') => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#4C5A68;${extra}">${escapeHtml(text)}</p>`;
  const html = `<!DOCTYPE html><html lang="${lang}"><body style="margin:0;padding:24px;background:#F5F6F8;font-family:-apple-system,'Segoe UI',Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border:1px solid #E1E5E9;border-radius:12px;"><tr><td style="padding:28px;">
<h1 style="margin:0 0 12px;font-size:20px;color:#1B2430;">${escapeHtml(heading)}</h1>
${p(intro)}
${code ? `<p style="margin:0 0 16px;font-size:30px;font-weight:700;letter-spacing:6px;color:#1B2430;">${escapeHtml(code)}</p>` : ''}
${p(footer, 'margin-bottom:0;font-size:13px;')}
</td></tr></table></td></tr></table></body></html>`;
  const text = [heading, intro, code, footer].filter(Boolean).join('\n\n') + '\n';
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
  generateCode, generateRequestToken, hashRequestToken,
  canRequestLoginCode, cleanCode, newPasswordProblem, emailState,
  loginCodeEmail, confirmEmailEmail, emailChangedEmail,
};
