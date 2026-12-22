'use strict';

// Cash App payment links for customer charges.
// Accepted: https://cash.app/$cashtag (optionally already carrying an
// amount, cash.app/$cashtag/25.50), a bare $cashtag normalized to that
// form, or A1's approved Lightning payment page exactly:
// https://lightning-cash.vercel.app (confirmed by A1 on WhatsApp
// +1 732-431-9112, 2026-12-22; payments into their Rizful wallet).
// Every other domain/URL — including lookalike hosts, subdomains, other
// vercel.app apps and http — is rejected.
const CASHTAG = '[A-Za-z0-9_]{1,20}';
const BARE_RE = new RegExp(`^\\$(${CASHTAG})$`);
const URL_RE = new RegExp(`^https://cash\\.app/\\$(${CASHTAG})(?:/(\\d+(?:\\.\\d{1,2})?))?/?$`);

const APPROVED_LIGHTNING_LINK = 'https://lightning-cash.vercel.app';
const APPROVED_LIGHTNING_RE = /^https:\/\/lightning-cash\.vercel\.app\/?$/;

function isApprovedLightningLink(value) {
  return APPROVED_LIGHTNING_RE.test(String(value ?? '').trim());
}

function normalizeCashAppLink(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  if (isApprovedLightningLink(raw)) return APPROVED_LIGHTNING_LINK;
  const bare = raw.match(BARE_RE);
  if (bare) return `https://cash.app/$${bare[1]}`;
  const url = raw.match(URL_RE);
  if (url) return `https://cash.app/$${url[1]}${url[2] ? `/${url[2]}` : ''}`;
  return null;
}

function cashAppLinkHasAmount(link) {
  const m = String(link || '').match(URL_RE);
  return Boolean(m && m[2]);
}

// Payment-page URL for a charge: if the admin link already carries an
// amount it is used exactly as entered; otherwise the charge total is
// appended in Cash App format (cash.app/$cashtag/204.50) so the payment
// page opens prefilled.
function cashAppPayUrl(link, totalCents) {
  const normalized = normalizeCashAppLink(link);
  if (!normalized) return '';
  // Approved Lightning page has no amount-prefill parameter; link as-is
  // and the charges card shows the exact amount due to enter.
  if (normalized === APPROVED_LIGHTNING_LINK) return normalized;
  if (cashAppLinkHasAmount(normalized)) return normalized;
  const cents = Math.max(0, Math.round(Number(totalCents) || 0));
  return `${normalized}/${(cents / 100).toFixed(2)}`;
}

const CASH_APP_LINK_ERROR =
  'Enter A1\u2019s Cash App link as https://cash.app/$cashtag (or just the $cashtag), or the approved https://lightning-cash.vercel.app link. Other links are not accepted.';

module.exports = { normalizeCashAppLink, cashAppLinkHasAmount, cashAppPayUrl, isApprovedLightningLink, APPROVED_LIGHTNING_LINK, CASH_APP_LINK_ERROR };
