'use strict';

// Self-service passwords: the emailed reset link, the 6-digit code that confirms a
// recovery email, and one-time temporary passwords. Pure helpers only (no database, no
// request), kept out of server.js so they can be unit-tested.
const crypto = require('node:crypto');
const { t } = require('./i18n');

const MINUTE_MS = 60 * 1000;
const RESET_LINK_TTL_MS = 30 * MINUTE_MS;
const EMAIL_CODE_TTL_MS = 30 * MINUTE_MS;
const EMAIL_CODE_MAX_TRIES = 5;
const EMAIL_CODES_PER_HOUR = 5;
const TEMP_PASSWORD_TTL_MS = 7 * 24 * 60 * MINUTE_MS;
const LIMIT_WINDOW_MS = 60 * MINUTE_MS;
// Counted per account AND network, so a stranger who knows an employee ID can't use up
// that person's own requests. The second number caps one account across all networks, so
// nobody's inbox can be flooded either.
const RESETS_PER_NETWORK = 3;
const RESETS_PER_ACCOUNT = 10;

const MIN_PASSWORD_LENGTH = 8;
// What every new or reset account used to be given. Printed in this repo's history, so
// it must never be anyone's password again.
const OLD_DEFAULT_PASSWORD = 'password123';

// No 0/o, 1/l/i: these get read out over the phone and copied off a screen.
const TEMP_PASSWORD_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
function generateTempPassword() {
  return Array.from({ length: 10 }, () => TEMP_PASSWORD_ALPHABET[crypto.randomInt(TEMP_PASSWORD_ALPHABET.length)]).join('');
}

function generateEmailCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

// The link carries the token; the database only ever holds its hash, so reading the
// table doesn't give anyone a working link.
function generateResetToken() {
  return crypto.randomBytes(32).toString('hex');
}
function hashResetToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

// `recent` is this account's requests inside LIMIT_WINDOW_MS: [{ ip }].
function canRequestReset(recent, ip) {
  return recent.length < RESETS_PER_ACCOUNT
    && recent.filter(r => r.ip === ip).length < RESETS_PER_NETWORK;
}

// i18n key of what's wrong with a new password, or null when it's fine.
function newPasswordProblem(password, confirmation) {
  if (!password || password.length < MIN_PASSWORD_LENGTH) return 'auth.error_short';
  if (password === OLD_DEFAULT_PASSWORD) return 'auth.error_default';
  if (password !== confirmation) return 'auth.error_mismatch';
  return null;
}

// employees.email is the address on file; employees.recovery_email is the one its owner
// has proved they can read, and the only one a reset link is ever sent to.
//   'none' | 'unconfirmed' (nothing usable yet) | 'changing' (old one still works) | 'confirmed'
function emailState(employee) {
  const onFile = (employee && employee.email) || '';
  const confirmed = (employee && employee.recovery_email) || '';
  if (!confirmed) return onFile ? 'unconfirmed' : 'none';
  return onFile === confirmed ? 'confirmed' : 'changing';
}

// Keeps reset tokens out of the request log.
function loggableUrl(url) {
  return String(url || '').replace(/([?&]token=)[^&#]*/gi, '$1[hidden]');
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Email clients ignore stylesheets, so everything is inline.
function emailDocument(lang, { heading, intro, button, code, footer }) {
  const p = (text, extra = '') => `<p style="margin:0 0 16px;font-size:15px;line-height:1.6;color:#4C5A68;${extra}">${escapeHtml(text)}</p>`;
  const html = `<!DOCTYPE html><html lang="${lang}"><body style="margin:0;padding:24px;background:#F5F6F8;font-family:-apple-system,'Segoe UI',Arial,sans-serif;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:440px;background:#ffffff;border:1px solid #E1E5E9;border-radius:12px;"><tr><td style="padding:28px;">
<h1 style="margin:0 0 12px;font-size:20px;color:#1B2430;">${escapeHtml(heading)}</h1>
${p(intro)}
${code ? `<p style="margin:0 0 16px;font-size:30px;font-weight:700;letter-spacing:6px;color:#1B2430;">${escapeHtml(code)}</p>` : ''}
${button ? `<p style="margin:0 0 20px;"><a href="${escapeHtml(button.url)}" style="display:inline-block;background:#1565C0;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:12px 20px;border-radius:8px;">${escapeHtml(button.label)}</a></p>` : ''}
${p(footer, 'margin-bottom:0;font-size:13px;')}
</td></tr></table></td></tr></table></body></html>`;
  const text = [heading, intro, code, button && `${button.label}: ${button.url}`, footer].filter(Boolean).join('\n\n') + '\n';
  return { subject: heading, html, text };
}

function resetLinkEmail(lang, { username, url }) {
  return emailDocument(lang, {
    heading: t(lang, 'auth.mail_reset_heading'),
    intro: t(lang, 'auth.mail_reset_intro', { id: username }),
    button: { label: t(lang, 'auth.new_heading'), url },
    footer: t(lang, 'auth.mail_reset_footer'),
  });
}
// Deliberately names no employee ID: if the address was mistyped, a stranger reads this.
function emailCodeEmail(lang, { code }) {
  return emailDocument(lang, {
    heading: t(lang, 'auth.mail_code_heading'),
    intro: t(lang, 'auth.mail_code_intro'),
    code,
    footer: t(lang, 'auth.mail_code_footer'),
  });
}
function changeAlertEmail(lang, { username, what }) {
  return emailDocument(lang, {
    heading: t(lang, what === 'email' ? 'auth.mail_email_changed' : 'auth.mail_password_changed'),
    intro: t(lang, 'auth.mail_changed_intro', { id: username }),
    footer: t(lang, 'auth.mail_changed_footer'),
  });
}

module.exports = {
  RESET_LINK_TTL_MS, EMAIL_CODE_TTL_MS, EMAIL_CODE_MAX_TRIES, EMAIL_CODES_PER_HOUR, TEMP_PASSWORD_TTL_MS, LIMIT_WINDOW_MS,
  RESETS_PER_NETWORK, RESETS_PER_ACCOUNT, OLD_DEFAULT_PASSWORD,
  generateTempPassword, generateEmailCode, generateResetToken, hashResetToken,
  canRequestReset, newPasswordProblem, emailState, loggableUrl,
  resetLinkEmail, emailCodeEmail, changeAlertEmail,
};
