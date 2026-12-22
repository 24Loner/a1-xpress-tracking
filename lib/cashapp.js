'use strict';

// Cash App payment links for customer charges.
// Only a genuine Cash App link is accepted: https://cash.app/$cashtag
// (optionally already carrying an amount, cash.app/$cashtag/25.50), or a
// bare $cashtag which is normalized to that form. Every other domain/URL
// is rejected so a personal or lookalike payment page can never be
// embedded as A1's Cash App link.
const CASHTAG = '[A-Za-z0-9_]{1,20}';
const BARE_RE = new RegExp(`^\\$(${CASHTAG})$`);
const URL_RE = new RegExp(`^https://cash\\.app/\\$(${CASHTAG})(?:/(\\d+(?:\\.\\d{1,2})?))?/?$`);

function normalizeCashAppLink(value) {
  const raw = String(value ?? '').trim();
  if (!raw) return null;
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
  if (cashAppLinkHasAmount(normalized)) return normalized;
  const cents = Math.max(0, Math.round(Number(totalCents) || 0));
  return `${normalized}/${(cents / 100).toFixed(2)}`;
}

const CASH_APP_LINK_ERROR =
  'Enter A1\u2019s Cash App link as https://cash.app/$cashtag (or just the $cashtag). Other links are not accepted.';

module.exports = { normalizeCashAppLink, cashAppLinkHasAmount, cashAppPayUrl, CASH_APP_LINK_ERROR };
