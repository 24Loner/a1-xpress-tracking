'use strict';
const nodemailer = require('nodemailer');

let transporter = null;
function smtpConfig() {
  const host = process.env.SMTP_HOST || 'smtp.zoho.com';
  const port = Number(process.env.SMTP_PORT || 465);
  const user = process.env.SMTP_USER || process.env.BRAND_EMAIL || 'dispatch@a1xpressnj.com';
  const pass = process.env.SMTP_PASS || process.env.ZOHO_SMTP_PASSWORD || '';
  const from = process.env.SMTP_FROM || `A1 Xpress Dispatch <${user}>`;
  return { host, port, user, pass, from };
}
function mailConfigured() {
  const c = smtpConfig();
  return Boolean(c.host && c.user && c.pass);
}
function getTransporter() {
  if (!transporter) {
    const c = smtpConfig();
    transporter = nodemailer.createTransport({
      host: c.host,
      port: c.port,
      secure: c.port === 465,
      auth: { user: c.user, pass: c.pass },
    });
  }
  return transporter;
}
async function sendMail({ to, subject, text, html }) {
  if (!to) return { sent: false, skipped: true, reason: 'no customer email' };
  if (!mailConfigured()) return { sent: false, skipped: true, reason: 'SMTP not configured' };
  try {
    const info = await getTransporter().sendMail({
      from: smtpConfig().from,
      to,
      subject,
      text,
      html,
    });
    return { sent: true, messageId: info.messageId || '' };
  } catch (err) {
    console.error('Email send failed:', err.message);
    return { sent: false, skipped: false, reason: 'email send failed' };
  }
}
module.exports = { sendMail, mailConfigured };
