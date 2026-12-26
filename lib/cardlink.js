'use strict';

// Credit Card payment links for customer charges. Dispatch pastes the
// payment-page link manually per charge; the customer only ever sees a
// "Pay with Credit Card" button, never the raw link as visible text.
const CARD_LINK_ERROR =
  'Enter the credit card payment link as a full https:// link to the payment page (for example https://pay.example.com/invoice/123).';

function normalizeCardPaymentLink(value) {
  const raw = String(value ?? '').trim();
  if (!raw || raw.length > 2048 || /\s/.test(raw)) return '';
  let url;
  try { url = new URL(raw); } catch { return ''; }
  if (url.protocol !== 'https:') return '';
  if (url.username || url.password) return '';
  const host = url.hostname.toLowerCase();
  if (!host || host === 'localhost' || !host.includes('.')) return '';
  if (!/^[a-z0-9.-]+$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) return '';
  return url.toString();
}

module.exports = { normalizeCardPaymentLink, CARD_LINK_ERROR };
