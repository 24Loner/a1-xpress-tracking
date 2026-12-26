'use strict';
/*
 * A1 Xpress Tracking — courier tracking platform
 * ---------------------------------------
 * Public tracking + live map, password-protected dispatch admin,
 * customers, itemized invoices published through customer tracking links,
 * driver GPS ping intake, and quote requests.
 *
 * Data layer: Neon-compatible Postgres via DATABASE_URL in production
 * (see lib/store.js). A JSON file fallback exists only for local
 * development when DATABASE_URL is unset and NODE_ENV is not production;
 * it is never used on Vercel. Admin sessions are stored in Postgres too.
 */
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { createStore } = require('./lib/store');
const { sendMail } = require('./lib/mailer');
const { normalizeCashAppLink, cashAppPayUrl, isApprovedLightningLink, CASH_APP_LINK_ERROR } = require('./lib/cashapp');
const { normalizeCardPaymentLink, CARD_LINK_ERROR } = require('./lib/cardlink');

// ---------- tiny .env loader (no dependency) ----------
(function loadEnv() {
  const envPath = path.join(__dirname, '.env');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/i);
    if (m && process.env[m[1]] === undefined) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
})();

const PORT = Number(process.env.PORT || 3000);

const BRAND = {
  name: process.env.BRAND_NAME || 'A1 Xpress',
  tagline: process.env.BRAND_TAGLINE || 'Tracking · Trucking & messenger service. On time, every time.',
  phone: process.env.BRAND_PHONE || '+1 (209) 645-4384',
  email: process.env.BRAND_EMAIL || 'dispatch@a1xpressnj.com',
  address: process.env.BRAND_ADDRESS || '1 Broad Street Suite #17, Freehold, NJ 07728',
  website: process.env.BRAND_WEBSITE || 'https://a1xpressnj.com/',
  primary: /^#[0-9a-f]{6}$/i.test(process.env.BRAND_PRIMARY || '') ? process.env.BRAND_PRIMARY : '#082744',
  accent: /^#[0-9a-f]{6}$/i.test(process.env.BRAND_ACCENT || '') ? process.env.BRAND_ACCENT : '#d71920',
};

const STATUSES = ['created', 'picked_up', 'in_transit', 'at_facility', 'on_hold', 'out_for_delivery',
  'delivery_attempted', 'exception', 'delivered', 'returned', 'cancelled'];
const STATUS_LABELS = {
  created: 'Shipment created', picked_up: 'Picked up', in_transit: 'In transit',
  at_facility: 'At facility', on_hold: 'On hold', out_for_delivery: 'Out for delivery',
  delivery_attempted: 'Delivery attempted', exception: 'Delivery exception',
  delivered: 'Delivered', returned: 'Returned', cancelled: 'Cancelled',
};

// ---------- helpers ----------
const nowIso = () => new Date().toISOString();
const id = () => crypto.randomUUID();
const token = () => crypto.randomBytes(32).toString('base64url');
const clean = (v, max = 300) => String(v ?? '').trim().slice(0, max);
const isEmail = (v) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
function num(v, min, max) {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}
function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ''));
  const bb = Buffer.from(String(b || ''));
  return ba.length === bb.length && ba.length > 0 && crypto.timingSafeEqual(ba, bb);
}
function money(cents, currency = 'USD') {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency.toUpperCase() })
    .format((Number(cents) || 0) / 100);
}

// Location text typed in Dispatch must move the map pin, not just rename it.
// When a place label changes without new manual coordinates, geocode the label.
const KNOWN_PLACES = {
  'freehold, nj': [40.2601, -74.2738],
  'staten island, ny': [40.5795, -74.1502],
  'brooklyn, ny': [40.6782, -73.9442],
  'kensington, ny': [40.6407, -73.9726],
  'queens, ny': [40.7282, -73.7949],
  'manhattan, ny': [40.7831, -73.9712],
  'new york, ny': [40.7128, -74.0060],
  'newark, nj': [40.7357, -74.1724],
  'elizabeth, nj': [40.6640, -74.2107],
  'jersey city, nj': [40.7178, -74.0431],
  'trenton, nj': [40.2206, -74.7597],
  'philadelphia, pa': [39.9526, -75.1652],
};
const geocodeCache = new Map();
async function geocodePlace(label) {
  const query = clean(label, 200);
  if (!query) return null;
  const key = query.toLowerCase().replace(/\s+/g, ' ');
  if (KNOWN_PLACES[key]) return { lat: KNOWN_PLACES[key][0], lng: KNOWN_PLACES[key][1] };
  if (geocodeCache.has(key)) return geocodeCache.get(key);
  let result = null;
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=us&q=${encodeURIComponent(query)}`;
    const response = await fetch(url, {
      headers: { 'User-Agent': 'A1XpressTracking/1.0 (dispatch geocoding)', Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    if (response.ok) {
      const rows = await response.json();
      const lat = num(rows?.[0]?.lat, -90, 90);
      const lng = num(rows?.[0]?.lon, -180, 180);
      if (lat !== null && lng !== null) result = { lat, lng };
    }
  } catch { result = null; }
  geocodeCache.set(key, result);
  return result;
}
const sameCoords = (aLat, aLng, bLat, bLng) => aLat === bLat && aLng === bLng;
async function resolveShipmentCoordinates(shipment, previous, body) {
  const b = body || {};
  // Origin / destination pins follow their city text when coordinates are
  // blank or were left at the previous city's coordinates.
  for (const side of ['origin', 'destination']) {
    const cityField = `${side}City`;
    const latField = `${side}Lat`;
    const lngField = `${side}Lng`;
    const cityChanged = !previous || shipment[cityField] !== previous[cityField];
    const coordsBlank = shipment[latField] == null || shipment[lngField] == null;
    const coordsStale = previous && sameCoords(shipment[latField], shipment[lngField], previous[latField], previous[lngField]);
    if (shipment[cityField] && (coordsBlank || (cityChanged && coordsStale))) {
      const found = await geocodePlace(shipment[cityField]);
      if (!found) return `Could not find "${shipment[cityField]}" on the map. Enter its latitude and longitude.`;
      shipment[latField] = found.lat;
      shipment[lngField] = found.lng;
    }
  }
  // Current/driver pin follows the actual location text.
  const current = shipment.currentLocation;
  if (current?.label) {
    const old = previous?.currentLocation || null;
    const labelChanged = !old || current.label !== old.label;
    const coordsBlank = current.lat == null || current.lng == null;
    const coordsStale = old && sameCoords(current.lat, current.lng, old.lat, old.lng);
    const manualCoords = b.currentLat !== undefined && b.currentLng !== undefined
      && b.currentLat !== '' && b.currentLng !== '' && !coordsStale;
    if (!manualCoords && (coordsBlank || (labelChanged && coordsStale))) {
      const found = await geocodePlace(current.label);
      if (!found) return `Could not find "${current.label}" on the map. Enter its latitude and longitude.`;
      current.lat = found.lat;
      current.lng = found.lng;
      if (shipment._editUpdate) shipment._editUpdate.locationChanged = true;
    }
  }
  return null;
}
// Customer tracking links are how charges open for the billed customer.
// Tokens are 32 random bytes and expire; dispatch can rotate to reissue.
const LINK_TTL_DAYS = Math.max(1, Math.min(365, Number(process.env.CUSTOMER_LINK_DAYS) || 30));
const newTokenExpiry = () => new Date(Date.now() + LINK_TTL_DAYS * 24 * 3600e3).toISOString();
function tokenValid(inv, supplied) {
  return Boolean(inv && supplied && safeEqual(inv.token, clean(supplied, 200))
    && (!inv.tokenExpiresAt || new Date(inv.tokenExpiresAt) > new Date()));
}
const ORIGINAL_PAYMENT_METHODS = ['Card', 'Credit Card', 'Cash App', 'Zelle', 'Apple Pay', 'Bank transfer', 'Other'];
function cleanOriginalPaymentMethod(v) {
  const value = clean(v, 40);
  return ORIGINAL_PAYMENT_METHODS.includes(value) ? value : '';
}
function paymentInstruction(inv) {
  const method = cleanOriginalPaymentMethod(inv.originalPaymentMethod);
  if (method === 'Credit Card' && normalizeCardPaymentLink(inv.cardPaymentLink)) {
    return `Pay with Credit Card using the button below — it opens the secure card payment page. Amount due: ${money(invoiceTotal(inv))}.`;
  }
  if (method === 'Cash App' && normalizeCashAppLink(inv.cashAppLink)) {
    return isApprovedLightningLink(inv.cashAppLink)
      ? `Pay with Cash App using the button below — it opens A1's Cash App payment page. Enter the exact amount due: ${money(invoiceTotal(inv))}.`
      : 'Pay with Cash App using the button below — it opens the Cash App payment page with the amount ready.';
  }
  return method
    ? `Pay using the same payment method used for your purchase: ${method}.`
    : 'Pay using the same payment method used for your purchase.';
}
// Validates the Cash App link for a charge. Required and strictly
// cash.app/$cashtag or the approved Lightning link when Cash App is
// the selected method; cleared for
// every other method so no payment link rides along unseen.
function resolveCashAppLink(method, value) {
  if (method !== 'Cash App') return { cashAppLink: '' };
  const cashAppLink = normalizeCashAppLink(value);
  if (!cashAppLink) return { error: CASH_APP_LINK_ERROR };
  return { cashAppLink };
}
// Credit Card link: Dispatch pastes the payment-page link manually per
// charge. Required https link when Credit Card is selected; cleared for
// every other method. The raw link is never rendered as visible text to
// the customer — only as the Pay button href while unpaid.
function resolveCardPaymentLink(method, value) {
  if (method !== 'Credit Card') return { cardPaymentLink: '' };
  const cardPaymentLink = normalizeCardPaymentLink(value);
  if (!cardPaymentLink) return { error: CARD_LINK_ERROR };
  return { cardPaymentLink };
}

function baseUrl(req) {
  return (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
}
const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function emailShell(title, bodyHtml, ctaText, ctaUrl) {
  return `<div style="font-family:Arial,sans-serif;color:#10233b;line-height:1.55;max-width:640px;margin:0 auto;padding:24px">
    <img src="https://a1xpressnj.com/a1-logo.png" alt="A1 Xpress" width="64" height="64" style="border-radius:12px">
    <h1 style="font-size:24px;margin:18px 0 10px">${escHtml(title)}</h1>
    ${bodyHtml}
    <p style="margin:24px 0"><a href="${escHtml(ctaUrl)}" style="display:inline-block;background:#ed1c24;color:#fff;text-decoration:none;font-weight:700;padding:14px 22px;border-radius:12px">${escHtml(ctaText)}</a></p>
    <p style="color:#5b6b7d">Questions? Message ${escHtml(BRAND.phone)} or email ${escHtml(BRAND.email)}.</p>
    <p style="margin-top:28px"><strong>A1 Xpress Dispatch</strong><br>${escHtml(BRAND.email)}<br>${escHtml(BRAND.phone)}<br>https://a1xpressnj.com</p>
  </div>`;
}
async function emailShipmentCreated(req, shipment, customer) {
  if (!customer?.email || !isEmail(customer.email)) return { sent: false, skipped: true, reason: 'no customer email' };
  const url = `${baseUrl(req)}/?tracking=${encodeURIComponent(shipment.trackingNumber)}`;
  return sendMail({
    to: customer.email,
    subject: `Your A1 Xpress shipment ${shipment.trackingNumber} has been created`,
    text: `Hello ${customer.company || customer.name || 'there'},\n\nYour A1 Xpress shipment ${shipment.trackingNumber} has been created.\nRoute: ${shipment.originCity} to ${shipment.destinationCity}\nStatus: ${STATUS_LABELS[shipment.status] || shipment.status}\n\nTrack it live here: ${url}\n\nQuestions? Message ${BRAND.phone} or email ${BRAND.email}.\n\nA1 Xpress Dispatch`,
    html: emailShell('Your shipment has been created', `<p>Hello ${escHtml(customer.company || customer.name || 'there')},</p><p>Your A1 Xpress shipment <strong>${escHtml(shipment.trackingNumber)}</strong> has been created.</p><p><strong>Route:</strong> ${escHtml(shipment.originCity)} → ${escHtml(shipment.destinationCity)}<br><strong>Status:</strong> ${escHtml(STATUS_LABELS[shipment.status] || shipment.status)}</p>`, 'Track your shipment', url),
  });
}
async function emailCharges(req, invoice, shipment, customer) {
  if (!customer?.email || !isEmail(customer.email)) return { sent: false, skipped: true, reason: 'no customer email' };
  const url = shipment
    ? `${baseUrl(req)}/?tracking=${encodeURIComponent(shipment.trackingNumber)}&chargesToken=${invoice.token}#charges`
    : `${baseUrl(req)}/invoice.html?token=${invoice.token}`;
  const total = money(invoiceTotal(invoice));
  const method = cleanOriginalPaymentMethod(invoice.originalPaymentMethod);
  return sendMail({
    to: customer.email,
    subject: `A1 Xpress charges for shipment ${shipment?.trackingNumber || invoice.number}: ${total}`,
    text: `Hello ${customer.company || customer.name || 'there'},\n\nCharges have been added for your A1 Xpress shipment ${shipment?.trackingNumber || ''}.\nInvoice: ${invoice.number}\nTotal due: ${total}${invoice.dueDate ? `\nDue: ${invoice.dueDate}` : ''}${method ? `\nPay using the same payment method used for your purchase: ${method}.` : ''}\n\nView your shipment and charges here: ${url}\n\nQuestions? Message ${BRAND.phone} or email ${BRAND.email}.\n\nA1 Xpress Dispatch`,
    html: emailShell('Charges added to your shipment', `<p>Hello ${escHtml(customer.company || customer.name || 'there')},</p><p>Charges have been added for your A1 Xpress shipment <strong>${escHtml(shipment?.trackingNumber || '')}</strong>.</p><p><strong>Invoice:</strong> ${escHtml(invoice.number)}<br><strong>Total due:</strong> ${escHtml(total)}${invoice.dueDate ? `<br><strong>Due:</strong> ${escHtml(invoice.dueDate)}` : ''}${method ? `<br><strong>Payment method:</strong> ${escHtml(method)}` : ''}</p>`, 'View shipment & charges', url),
  });
}

// ---------- data store ----------
const store = createStore({ rootDir: __dirname, newTokenExpiry });
function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}
const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const invoiceTotal = (inv) => inv.items.reduce((s, i) => s + i.qty * i.unitAmountCents, 0);
function invoicePublic(inv, db) {
  const customer = db.customers.find((c) => c.id === inv.customerId);
  const shipment = db.shipments.find((s) => s.id === inv.shipmentId);
  const overdue = inv.status === 'sent' && inv.dueDate && inv.dueDate < new Date().toISOString().slice(0, 10);
  return {
    id: inv.id, number: inv.number, status: overdue ? 'overdue' : inv.status,
    customerName: customer ? (customer.company || customer.name) : '',
    shipmentTrackingNumber: shipment ? shipment.trackingNumber : '',
    items: inv.items, totalCents: invoiceTotal(inv),
    totalFormatted: money(invoiceTotal(inv)),
    currency: 'USD',
    dueDate: inv.dueDate, notes: inv.notes, paidAt: inv.paidAt,
    originalPaymentMethod: cleanOriginalPaymentMethod(inv.originalPaymentMethod),
    cashAppLink: cleanOriginalPaymentMethod(inv.originalPaymentMethod) === 'Cash App'
      ? (normalizeCashAppLink(inv.cashAppLink) || '') : '',
    // Pay button target only while unpaid; paid/void charges expose no
    // payment link, so the customer page cannot offer Pay after Confirm Paid.
    cashAppPayUrl: cleanOriginalPaymentMethod(inv.originalPaymentMethod) === 'Cash App'
      && inv.status !== 'paid' && inv.status !== 'void'
      ? cashAppPayUrl(inv.cashAppLink, invoiceTotal(inv)) : '',
    cardPayUrl: cleanOriginalPaymentMethod(inv.originalPaymentMethod) === 'Credit Card'
      && inv.status !== 'paid' && inv.status !== 'void'
      ? normalizeCardPaymentLink(inv.cardPaymentLink) : '',
    paymentInstructions: clean(inv.paymentInstructions, 1000),
    paymentInstruction: paymentInstruction(inv),
    supportPhone: BRAND.phone,
    supportEmail: BRAND.email,
  };
}
function publicShipment(s) {
  // Masked view: cities, status, map points only. No party names/addresses,
  // no phone/email, and never any charges — billing is revealed only via
  // the customer tracking link on the charges endpoint.
  return {
    trackingNumber: s.trackingNumber,
    status: s.status, statusLabel: STATUS_LABELS[s.status] || s.status,
    serviceLevel: s.serviceLevel, originCity: s.originCity, destinationCity: s.destinationCity,
    originLat: s.originLat ?? null, originLng: s.originLng ?? null,
    destinationLat: s.destinationLat ?? null, destinationLng: s.destinationLng ?? null,
    eta: s.eta, pieces: s.pieces, weight: s.weight,
    currentLocation: s.currentLocation,
    proofOfDelivery: {
      status: s.proofOfDelivery?.status || 'pending',
      signedBy: s.proofOfDelivery?.signedBy || '',
      deliveredAt: s.proofOfDelivery?.deliveredAt || null,
    },
    events: [...(s.events || [])].sort((a, b) => new Date(a.at) - new Date(b.at))
      .map((e) => ({ status: e.status, label: e.label, city: e.city, lat: e.lat, lng: e.lng, at: e.at })),
    updatedAt: s.updatedAt,
  };
}

// Latest billed (non-draft, non-void) invoice tied to a shipment, if any.
function invoiceForShipment(db, shipmentId) {
  return db.invoices
    .filter((i) => i.shipmentId === shipmentId && ['sent', 'paid'].includes(i.status))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))[0] || null;
}
// ---------- app ----------
const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'SAMEORIGIN',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'geolocation=(), microphone=(), camera=()',
    'Content-Security-Policy': [
      "default-src 'self'",
      "script-src 'self' https://unpkg.com",
      "style-src 'self' https://unpkg.com 'unsafe-inline'",
      "img-src 'self' data: https://*.tile.openstreetmap.org https://unpkg.com",
      "connect-src 'self'",
      "font-src 'self'",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  });
  next();
});

app.use(express.json({ limit: '256kb' }));

// Homepage HTML is never cached (a cached page made a correct fix look
// unmade on the customer's phone). Secure customer charges links are marked
// billing-first server-side so the FIRST paint already has the charges card
// at the top with the hero hidden — no scroll, no flash of timeline/map.
// app.js additionally moves the card node to the top of <main>, which also
// covers phones still holding an older cached index.html.
const indexHtmlPath = path.join(__dirname, 'public', 'index.html');
app.get(['/', '/index.html'], (req, res) => {
  let html = fs.readFileSync(indexHtmlPath, 'utf8');
  if (req.query.chargesToken || req.query.invoiceToken) {
    html = html
      .replace('<body>', '<body class="secure-charges">')
      .replace('<section id="chargesSection" class="charges-section" hidden>',
        '<section id="chargesSection" class="charges-section">')
      .replace('Open your customer tracking link and any charges will appear here with your shipment.',
        'Loading your shipment charges…');
  }
  res.set('Cache-Control', 'no-store');
  res.type('html').send(html);
});
app.use(express.static(path.join(__dirname, 'public'), {
  extensions: ['html'],
  maxAge: '1h',
  setHeaders(res, filePath) {
    if (filePath.endsWith('.html')) res.setHeader('Cache-Control', 'no-store');
  },
}));

// simple rate limiter
function rateLimit({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const key = req.ip;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= max) return res.status(429).json({ error: 'Too many requests. Try again later.' });
    arr.push(now); hits.set(key, arr);
    next();
  };
}

// ---------- auth ----------
function parseCookies(req) {
  return Object.fromEntries((req.get('cookie') || '').split(';').map((c) => {
    const i = c.indexOf('='); return i < 0 ? [c.trim(), ''] : [c.slice(0, i).trim(), decodeURIComponent(c.slice(i + 1))];
  }).filter(([k]) => k));
}
async function requireAdmin(req, res, next) {
  try {
    const t = parseCookies(req).session;
    if (!(await store.sessionValid(t))) return res.status(401).json({ error: 'Admin login required' });
    next();
  } catch (err) { next(err); }
}

app.get('/api/health', asyncHandler(async (req, res) => {
  const dbInfo = await store.health();
  res.json({ ok: true, brand: BRAND.name, database: dbInfo.mode, time: nowIso() });
}));
app.get('/api/config', (req, res) => res.json({ brand: BRAND }));

app.post('/api/admin/login', rateLimit({ windowMs: 15 * 60e3, max: 8 }), asyncHandler(async (req, res) => {
  if (!process.env.ADMIN_PASSWORD) return res.status(503).json({ error: 'Admin is not configured. Set ADMIN_PASSWORD.' });
  if (!safeEqual(clean(req.body?.password, 200), process.env.ADMIN_PASSWORD)) {
    return res.status(401).json({ error: 'Incorrect password' });
  }
  const t = token();
  await store.createSession(t, Date.now() + 12 * 3600e3);
  const secure = req.secure || req.get('x-forwarded-proto') === 'https';
  res.set('Set-Cookie', `session=${t}; HttpOnly; Path=/; Max-Age=${12 * 3600}; SameSite=Lax${secure ? '; Secure' : ''}`);
  res.json({ ok: true });
}));
app.post('/api/admin/logout', asyncHandler(async (req, res) => {
  await store.deleteSession(parseCookies(req).session);
  res.set('Set-Cookie', 'session=; HttpOnly; Path=/; Max-Age=0; SameSite=Lax');
  res.json({ ok: true });
}));

// ---------- public tracking ----------
app.get('/api/track/:number', rateLimit({ windowMs: 60e3, max: 60 }), asyncHandler(async (req, res) => {
  const numStr = clean(req.params.number, 64).toUpperCase();
  const db = await store.read();
  const s = db.shipments.find((x) => x.trackingNumber.toUpperCase() === numStr);
  if (!s) return res.status(404).json({ error: 'No shipment found for that tracking number.' });
  res.json({ shipment: publicShipment(s) });
}));

// ---------- charges card (customer tracking link) ----------
// Dispatch publishes charges only through the billed customer's
// unguessable Customer tracking link. Opening it shows the itemized card immediately.
// Tracking number alone reveals nothing. Wrong/expired links get a
// generic 401 and are rate-limited per IP + tracking number.
const chargesFailures = new Map(); // key -> [timestamps]
function chargesRateLimited(key) {
  const now = Date.now();
  const arr = (chargesFailures.get(key) || []).filter((t) => now - t < 15 * 60e3);
  chargesFailures.set(key, arr);
  return arr.length >= 5;
}
function recordChargesFailure(key) {
  const arr = chargesFailures.get(key) || [];
  arr.push(Date.now());
  chargesFailures.set(key, arr);
}

app.post('/api/track/:number/charges', asyncHandler(async (req, res) => {
  const numStr = clean(req.params.number, 64).toUpperCase();
  const key = `${req.ip}|${numStr}`;
  if (chargesRateLimited(key)) {
    return res.status(429).json({ error: 'Too many attempts. Wait 15 minutes or contact A1 Xpress support.' });
  }
  const db = await store.read();
  const shipment = db.shipments.find((x) => x.trackingNumber.toUpperCase() === numStr);
  const inv = shipment ? invoiceForShipment(db, shipment.id) : null;
  if (!inv || !tokenValid(inv, req.body?.token)) {
    recordChargesFailure(key);
    // Generic on purpose: reveals nothing about whether charges exist.
    return res.status(401).json({ error: 'That customer tracking link did not work. Please open the latest link dispatch sent you, or contact A1 Xpress support for a new one.' });
  }
  chargesFailures.delete(key);
  res.json({ charges: invoicePublic(inv, db) });
}));

// ---------- quote requests ----------
app.post('/api/quotes', rateLimit({ windowMs: 60e3, max: 10 }), asyncHandler(async (req, res) => {
  const b = req.body || {};
  const q = {
    id: id(), status: 'new', createdAt: nowIso(),
    name: clean(b.name, 120), company: clean(b.company, 160), email: clean(b.email, 160),
    phone: clean(b.phone, 40), pickupCity: clean(b.pickupCity, 120),
    deliveryCity: clean(b.deliveryCity, 120), service: clean(b.service, 80), details: clean(b.details, 1000),
  };
  if (!q.name || !isEmail(q.email) || !q.pickupCity || !q.deliveryCity) {
    return res.status(400).json({ error: 'Name, a valid email, pickup city, and delivery city are required.' });
  }
  await store.mutate((db) => { db.quotes.unshift(q); });
  res.status(201).json({ ok: true, message: 'Request received. Dispatch will reply shortly.' });
}));

// ---------- driver GPS intake ----------
app.post('/api/gps/ping', rateLimit({ windowMs: 60e3, max: 240 }), asyncHandler(async (req, res) => {
  if (!process.env.GPS_API_KEY) return res.status(503).json({ error: 'GPS intake not configured. Set GPS_API_KEY.' });
  if (!safeEqual(req.get('x-api-key') || '', process.env.GPS_API_KEY)) return res.status(401).json({ error: 'Invalid API key' });
  const b = req.body || {};
  const lat = num(b.lat, -90, 90), lng = num(b.lng, -180, 180);
  if (lat === null || lng === null) return res.status(400).json({ error: 'Valid lat and lng are required.' });
  const result = await store.mutate((db) => {
    const s = db.shipments.find((x) =>
      (b.shipmentId && x.id === b.shipmentId) ||
      (b.trackingNumber && x.trackingNumber.toUpperCase() === clean(b.trackingNumber, 64).toUpperCase()));
    if (!s) throw httpError(404, 'Shipment not found.');
    s.currentLocation = { lat, lng, label: clean(b.label, 160) || s.currentLocation?.label || '', updatedAt: nowIso() };
    s.locationHistory = [...(s.locationHistory || []), { lat, lng, speed: num(b.speed, 0, 300), heading: num(b.heading, 0, 360), at: nowIso() }].slice(-500);
    s.updatedAt = nowIso();
    return { trackingNumber: s.trackingNumber, currentLocation: s.currentLocation };
  });
  res.json({ ok: true, ...result });
}));

// ---------- customer invoice page API ----------
app.get('/api/invoices/by-token/:token', rateLimit({ windowMs: 60e3, max: 60 }), asyncHandler(async (req, res) => {
  const db = await store.read();
  const inv = db.invoices.find((i) => tokenValid(i, req.params.token));
  if (!inv) return res.status(404).json({ error: 'Invoice link not found or expired.' });
  res.json({ invoice: invoicePublic(inv, db), brand: BRAND });
}));


// ---------- admin API ----------
const admin = express.Router();
admin.use(requireAdmin);

admin.get('/dashboard', asyncHandler(async (req, res) => {
  const db = await store.read();
  const active = db.shipments.filter((s) => !['delivered', 'returned', 'cancelled'].includes(s.status));
  const unpaid = db.invoices.filter((i) => i.status === 'sent');
  res.json({
    stats: {
      shipments: db.shipments.length, activeShipments: active.length,
      delivered: db.shipments.filter((s) => s.status === 'delivered').length,
      customers: db.customers.length, newQuotes: db.quotes.filter((q) => q.status === 'new').length,
      unpaidInvoices: unpaid.length,
      unpaidTotalFormatted: money(unpaid.reduce((s, i) => s + invoiceTotal(i), 0)),
    },
    recentShipments: [...db.shipments].sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt)).slice(0, 8),
    recentQuotes: db.quotes.slice(0, 8),
  });
}));

function validateShipment(b, existing = {}, db) {
  const s = { ...existing };
  const fields = ['trackingNumber', 'customerId', 'serviceLevel', 'originCity', 'destinationCity',
    'shipperName', 'recipientName', 'shipperAddress', 'recipientAddress', 'driverName', 'vehicle', 'weight'];
  for (const f of fields) if (b[f] !== undefined) s[f] = clean(b[f], 300);
  if (b.status !== undefined) {
    if (!STATUSES.includes(b.status)) return { error: 'Invalid status.' };
    s.status = b.status;
  }
  if (b.eta !== undefined) s.eta = b.eta ? new Date(b.eta).toISOString() : null;
  if (b.pieces !== undefined) s.pieces = Math.max(1, Math.min(999, Number(b.pieces) || 1));
  for (const [field, min, max] of [['originLat', -90, 90], ['originLng', -180, 180], ['destinationLat', -90, 90], ['destinationLng', -180, 180]]) {
    if (b[field] !== undefined) {
      if (b[field] === '' || b[field] === null) s[field] = null;
      else {
        const v = num(b[field], min, max);
        if (v === null) return { error: `Invalid ${field}.` };
        s[field] = v;
      }
    }
  }
  const currentFields = ['currentLocationLabel', 'currentLat', 'currentLng', 'currentLocationEventLabel', 'currentLocationNote', 'signedBy'];
  if (currentFields.some((f) => b[f] !== undefined)) {
    const oldCurrent = existing.currentLocation || null;
    const label = b.currentLocationLabel !== undefined ? clean(b.currentLocationLabel, 160) : (oldCurrent?.label || '');
    const latRaw = b.currentLat !== undefined ? b.currentLat : oldCurrent?.lat;
    const lngRaw = b.currentLng !== undefined ? b.currentLng : oldCurrent?.lng;
    const lat = latRaw === '' || latRaw == null ? null : num(latRaw, -90, 90);
    const lng = lngRaw === '' || lngRaw == null ? null : num(lngRaw, -180, 180);
    if ((latRaw !== '' && latRaw != null && lat === null) || (lngRaw !== '' && lngRaw != null && lng === null)) {
      return { error: 'Invalid current location coordinates.' };
    }
    if ((lat === null) !== (lng === null)) return { error: 'Enter both current latitude and longitude, or leave both blank.' };
    const changed = !oldCurrent
      ? Boolean(label || lat !== null)
      : label !== (oldCurrent.label || '') || lat !== (oldCurrent.lat ?? null) || lng !== (oldCurrent.lng ?? null);
    s.currentLocation = (label || lat !== null)
      ? { lat, lng, label, updatedAt: changed ? nowIso() : (oldCurrent?.updatedAt || nowIso()) }
      : null;
    s._editUpdate = {
      locationChanged: changed,
      eventLabel: clean(b.currentLocationEventLabel, 200),
      note: clean(b.currentLocationNote, 500),
      signedBy: clean(b.signedBy, 80),
    };
  }
  if (!s.trackingNumber) {
    // System-generated format, e.g. A1X-1234-5678 (unique-checked).
    do {
      s.trackingNumber = `A1X-${String(crypto.randomInt(0, 10000)).padStart(4, '0')}-${String(crypto.randomInt(0, 10000)).padStart(4, '0')}`;
    } while (db.shipments.some((x) => x.trackingNumber === s.trackingNumber && x.id !== s.id));
  }
  s.trackingNumber = s.trackingNumber.toUpperCase().replace(/[^A-Z0-9-]/g, '').slice(0, 32);
  if (!s.originCity || !s.destinationCity) return { error: 'Origin and destination city are required.' };
  const dupe = db.shipments.find((x) => x.trackingNumber === s.trackingNumber && x.id !== s.id);
  if (dupe) return { error: 'That tracking number already exists.' };
  return { shipment: s };
}

admin.get('/shipments', asyncHandler(async (req, res) => res.json({ shipments: (await store.read()).shipments })));
admin.post('/shipments', asyncHandler(async (req, res) => {
  const snapshot = await store.read();
  const { shipment, error } = validateShipment(req.body || {}, {
    id: id(), status: 'created', serviceLevel: 'Same-day', pieces: 1, weight: '',
    driverName: '', vehicle: '', eta: null, events: [], locationHistory: [], currentLocation: null,
    originLat: null, originLng: null, destinationLat: null, destinationLng: null,
    proofOfDelivery: { status: 'pending', signedBy: '', deliveredAt: null, note: '' },
    createdAt: nowIso(),
  }, snapshot);
  if (error) return res.status(400).json({ error });
  const geocodeError = await resolveShipmentCoordinates(shipment, null, req.body || {});
  if (geocodeError) return res.status(400).json({ error: geocodeError });
  const editUpdate = shipment._editUpdate || {};
  delete shipment._editUpdate;
  shipment.events.push({
    id: id(), status: shipment.status, label: editUpdate.eventLabel || STATUS_LABELS[shipment.status],
    city: shipment.currentLocation?.label || shipment.originCity,
    lat: shipment.currentLocation?.lat ?? shipment.originLat,
    lng: shipment.currentLocation?.lng ?? shipment.originLng,
    at: nowIso(), note: editUpdate.note || '',
  });
  if (shipment.status === 'delivered') {
    shipment.proofOfDelivery = {
      status: 'signed', signedBy: editUpdate.signedBy || '', deliveredAt: nowIso(), note: editUpdate.note || '',
    };
  }
  shipment.updatedAt = nowIso();
  const saved = await store.mutate((db) => {
    if (db.shipments.some((x) => x.trackingNumber === shipment.trackingNumber)) {
      throw httpError(400, 'That tracking number already exists.');
    }
    db.shipments.unshift(shipment);
    return shipment;
  });
  const customer = snapshot.customers.find((c) => c.id === saved.customerId);
  const email = await emailShipmentCreated(req, saved, customer);
  res.status(201).json({ shipment: saved, email });
}));
admin.put('/shipments/:id', asyncHandler(async (req, res) => {
  const snapshot = await store.read();
  const previous = snapshot.shipments.find((s) => s.id === req.params.id);
  if (!previous) return res.status(404).json({ error: 'Shipment not found.' });
  const { shipment, error } = validateShipment(req.body || {}, previous, snapshot);
  if (error) return res.status(400).json({ error });
  const geocodeError = await resolveShipmentCoordinates(shipment, previous, req.body || {});
  if (geocodeError) return res.status(400).json({ error: geocodeError });
  const editUpdate = shipment._editUpdate || {};
  delete shipment._editUpdate;
  if (editUpdate.locationChanged || shipment.status !== previous.status || editUpdate.eventLabel) {
    const at = nowIso();
    shipment.events = [...(shipment.events || []), {
      id: id(), status: shipment.status,
      label: editUpdate.eventLabel || STATUS_LABELS[shipment.status],
      city: shipment.currentLocation?.label || '',
      lat: shipment.currentLocation?.lat ?? null,
      lng: shipment.currentLocation?.lng ?? null,
      at, note: editUpdate.note || '',
    }];
    if (shipment.currentLocation) shipment.currentLocation.updatedAt = at;
    if (shipment.status === 'delivered') {
      shipment.proofOfDelivery = {
        status: 'signed', signedBy: editUpdate.signedBy || previous.proofOfDelivery?.signedBy || '',
        deliveredAt: at, note: editUpdate.note || '',
      };
    }
  } else if (editUpdate.signedBy !== undefined && shipment.proofOfDelivery) {
    shipment.proofOfDelivery = { ...shipment.proofOfDelivery, signedBy: editUpdate.signedBy };
  }
  shipment.updatedAt = nowIso();
  const saved = await store.mutate((db) => {
    const idx = db.shipments.findIndex((s) => s.id === req.params.id);
    if (idx < 0) throw httpError(404, 'Shipment not found.');
    if (db.shipments.some((x) => x.trackingNumber === shipment.trackingNumber && x.id !== shipment.id)) {
      throw httpError(400, 'That tracking number already exists.');
    }
    db.shipments[idx] = shipment;
    return shipment;
  });
  res.json({ shipment: saved });
}));
admin.delete('/shipments/:id', asyncHandler(async (req, res) => {
  await store.mutate((db) => {
    const before = db.shipments.length;
    db.shipments = db.shipments.filter((s) => s.id !== req.params.id);
    if (db.shipments.length === before) throw httpError(404, 'Shipment not found.');
  });
  res.json({ ok: true });
}));
admin.post('/shipments/:id/events', asyncHandler(async (req, res) => {
  const snapshot = await store.read();
  if (!snapshot.shipments.some((x) => x.id === req.params.id)) {
    return res.status(404).json({ error: 'Shipment not found.' });
  }
  const b = req.body || {};
  if (!STATUSES.includes(b.status)) return res.status(400).json({ error: 'Invalid status.' });
  let lat = b.lat === '' || b.lat == null ? null : num(b.lat, -90, 90);
  let lng = b.lng === '' || b.lng == null ? null : num(b.lng, -180, 180);
  if ((b.lat != null && b.lat !== '' && lat === null) || (b.lng != null && b.lng !== '' && lng === null)) {
    return res.status(400).json({ error: 'Invalid coordinates.' });
  }
  if ((lat === null || lng === null) && clean(b.city, 160)) {
    const found = await geocodePlace(b.city);
    if (!found) return res.status(400).json({ error: `Could not find "${clean(b.city, 160)}" on the map. Enter its latitude and longitude.` });
    lat = found.lat;
    lng = found.lng;
  }
  const ev = {
    id: id(), status: b.status, label: clean(b.label, 200) || STATUS_LABELS[b.status],
    city: clean(b.city, 160), lat, lng, at: b.at ? new Date(b.at).toISOString() : nowIso(), note: clean(b.note, 500),
  };
  const saved = await store.mutate((db) => {
  const s = db.shipments.find((x) => x.id === req.params.id);
  if (!s) throw httpError(404, 'Shipment not found.');
  s.events = [...(s.events || []), ev];
  s.status = b.status;
  if (lat !== null && lng !== null) {
    s.currentLocation = { lat, lng, label: ev.city || ev.label, updatedAt: ev.at };
  } else if (ev.city) {
    s.currentLocation = {
      lat: s.currentLocation?.lat ?? null,
      lng: s.currentLocation?.lng ?? null,
      label: ev.city,
      updatedAt: ev.at,
    };
  }
  if (b.status === 'delivered') {
    s.proofOfDelivery = {
      status: clean(b.podStatus, 40) || 'signed', signedBy: clean(b.signedBy, 80),
      deliveredAt: ev.at, note: clean(b.note, 500),
    };
  }
  s.updatedAt = nowIso();
  return s;
  });
  res.status(201).json({ shipment: saved });
}));

admin.get('/customers', asyncHandler(async (req, res) => res.json({ customers: (await store.read()).customers })));
admin.post('/customers', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const c = {
    id: id(), createdAt: nowIso(),
    name: clean(b.name, 160), company: clean(b.company, 160), email: clean(b.email, 160),
    phone: clean(b.phone, 40), notes: clean(b.notes, 1000),
  };
  if (!c.name && !c.company) return res.status(400).json({ error: 'Customer name or company is required.' });
  if (c.email && !isEmail(c.email)) return res.status(400).json({ error: 'Invalid email.' });
  await store.mutate((db) => { db.customers.unshift(c); });
  res.status(201).json({ customer: c });
}));
admin.put('/customers/:id', asyncHandler(async (req, res) => {
  const customer = await store.mutate((db) => {
    const c = db.customers.find((x) => x.id === req.params.id);
    if (!c) throw httpError(404, 'Customer not found.');
    for (const f of ['name', 'company', 'email', 'phone', 'notes']) {
      if (req.body?.[f] !== undefined) c[f] = clean(req.body[f], f === 'notes' ? 1000 : 200);
    }
    if (c.email && !isEmail(c.email)) throw httpError(400, 'Invalid email.');
    return c;
  });
  res.json({ customer });
}));
admin.delete('/customers/:id', asyncHandler(async (req, res) => {
  await store.mutate((db) => { db.customers = db.customers.filter((c) => c.id !== req.params.id); });
  res.json({ ok: true });
}));

function validateInvoiceItems(items) {
  if (!Array.isArray(items) || !items.length || items.length > 50) return null;
  const out = [];
  for (const i of items) {
    const description = clean(i.description, 240);
    const qty = Math.round(Number(i.qty));
    const unitAmountCents = Math.round(Number(i.unitAmountCents));
    if (!description || !(qty >= 1 && qty <= 10000) || !(unitAmountCents >= 0 && unitAmountCents <= 100000000)) return null;
    out.push({ description, qty, unitAmountCents });
  }
  return out;
}
function adminInvoice(inv, req, db) {
  const base = (process.env.BASE_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');
  const shipment = db.shipments.find((s) => s.id === inv.shipmentId);
  const safeInv = Object.fromEntries([
    'id', 'number', 'customerId', 'shipmentId', 'status', 'items', 'dueDate',
    'notes', 'originalPaymentMethod', 'cashAppLink', 'cardPaymentLink', 'paymentInstructions', 'paidAt',
    'createdAt', 'updatedAt', 'token', 'tokenExpiresAt',
  ].filter((field) => field in inv).map((field) => [field, inv[field]]));
  return {
    ...safeInv, ...invoicePublic(inv, db), token: inv.token,
    invoiceUrl: `${base}/invoice.html?token=${inv.token}`,
    // Main customer link: lands on the shipment page with the itemized
    // charges card already visible. Invoices without a
    // shipment fall back to the customer invoice page.
    chargesUrl: shipment
      ? `${base}/?tracking=${encodeURIComponent(shipment.trackingNumber)}&chargesToken=${inv.token}#charges`
      : '',
    customerUrl: shipment
      ? `${base}/?tracking=${encodeURIComponent(shipment.trackingNumber)}&chargesToken=${inv.token}#charges`
      : `${base}/invoice.html?token=${inv.token}`,
    linkExpiresAt: inv.tokenExpiresAt || null,
  };
}
admin.get('/invoices', asyncHandler(async (req, res) => {
  const db = await store.read();
  res.json({ invoices: db.invoices.map((i) => adminInvoice(i, req, db)) });
}));
admin.post('/invoices', asyncHandler(async (req, res) => {
  const b = req.body || {};
  const items = validateInvoiceItems(b.items);
  if (!items) return res.status(400).json({ error: 'Add at least one valid line item (description, qty, amount).' });
  const originalPaymentMethod = cleanOriginalPaymentMethod(b.originalPaymentMethod);
  if (b.originalPaymentMethod && !originalPaymentMethod) return res.status(400).json({ error: 'Choose the original purchase payment method.' });
  const cashApp = resolveCashAppLink(originalPaymentMethod, b.cashAppLink);
  if (cashApp.error) return res.status(400).json({ error: cashApp.error });
  const card = resolveCardPaymentLink(originalPaymentMethod, b.cardPaymentLink);
  if (card.error) return res.status(400).json({ error: card.error });
  const created = await store.mutate((db) => {
  if (b.customerId && !db.customers.some((c) => c.id === b.customerId)) throw httpError(400, 'Customer not found.');
  if (b.shipmentId && !db.shipments.some((s) => s.id === b.shipmentId)) throw httpError(400, 'Shipment not found.');
  const inv = {
    id: id(), token: token(), tokenExpiresAt: newTokenExpiry(),
    number: clean(b.number, 40) || `INV-${new Date().getFullYear()}-${String(db.invoices.length + 1001)}`,
    customerId: clean(b.customerId, 80), shipmentId: clean(b.shipmentId, 80),
    status: ['draft', 'sent'].includes(b.status) ? b.status : 'sent',
    items, dueDate: clean(b.dueDate, 20), notes: clean(b.notes, 1000),
    originalPaymentMethod,
    cashAppLink: cashApp.cashAppLink,
    cardPaymentLink: card.cardPaymentLink,
    paymentInstructions: clean(b.paymentInstructions, 1000),
    paidAt: null, createdAt: nowIso(), updatedAt: nowIso(),
  };
  db.invoices.unshift(inv);
  const shipment = db.shipments.find((s) => s.id === inv.shipmentId);
  const customer = db.customers.find((c) => c.id === (inv.customerId || shipment?.customerId));
  return { invoice: adminInvoice(inv, req, db), rawInvoice: inv, shipment, customer };
  });
  const email = created.rawInvoice.status === 'sent'
    ? await emailCharges(req, created.rawInvoice, created.shipment, created.customer)
    : { sent: false, skipped: true, reason: 'draft invoice' };
  res.status(201).json({ invoice: created.invoice, email });
}));
admin.patch('/invoices/:id', asyncHandler(async (req, res) => {
  const updated = await store.mutate((db) => {
  const inv = db.invoices.find((i) => i.id === req.params.id);
  if (!inv) throw httpError(404, 'Invoice not found.');
  const previousStatus = inv.status;
  if (req.body?.status !== undefined) {
    const status = clean(req.body.status, 20);
    if (!['draft', 'sent', 'paid', 'void'].includes(status)) throw httpError(400, 'Invalid invoice status.');
    inv.status = status;
    inv.paidAt = status === 'paid' ? (inv.paidAt || nowIso()) : null;
  }
  if (req.body?.originalPaymentMethod !== undefined) {
    const originalPaymentMethod = cleanOriginalPaymentMethod(req.body.originalPaymentMethod);
    if (req.body.originalPaymentMethod && !originalPaymentMethod) throw httpError(400, 'Choose the original purchase payment method.');
    inv.originalPaymentMethod = originalPaymentMethod;
  }
  if (req.body?.originalPaymentMethod !== undefined || req.body?.cashAppLink !== undefined) {
    const cashApp = resolveCashAppLink(
      inv.originalPaymentMethod,
      req.body?.cashAppLink !== undefined ? req.body.cashAppLink : inv.cashAppLink
    );
    if (cashApp.error) throw httpError(400, cashApp.error);
    inv.cashAppLink = cashApp.cashAppLink;
  }
  if (req.body?.originalPaymentMethod !== undefined || req.body?.cardPaymentLink !== undefined) {
    const card = resolveCardPaymentLink(
      inv.originalPaymentMethod,
      req.body?.cardPaymentLink !== undefined ? req.body.cardPaymentLink : inv.cardPaymentLink
    );
    if (card.error) throw httpError(400, card.error);
    inv.cardPaymentLink = card.cardPaymentLink;
  }
  if (req.body?.paymentInstructions !== undefined) {
    inv.paymentInstructions = clean(req.body.paymentInstructions, 1000);
  }
  inv.updatedAt = nowIso();
  const shipment = db.shipments.find((s) => s.id === inv.shipmentId);
  const customer = db.customers.find((c) => c.id === (inv.customerId || shipment?.customerId));
  return { invoice: adminInvoice(inv, req, db), rawInvoice: inv, shipment, customer, previousStatus };
  });
  const email = updated.previousStatus !== 'sent' && updated.rawInvoice.status === 'sent'
    ? await emailCharges(req, updated.rawInvoice, updated.shipment, updated.customer)
    : { sent: false, skipped: true, reason: 'no email trigger' };
  res.json({ invoice: updated.invoice, email });
}));
admin.post('/invoices/:id/rotate-link', asyncHandler(async (req, res) => {
  const rotated = await store.mutate((db) => {
    const inv = db.invoices.find((i) => i.id === req.params.id);
    if (!inv) throw httpError(404, 'Invoice not found.');
    inv.token = token(); inv.tokenExpiresAt = newTokenExpiry(); inv.updatedAt = nowIso();
    const shipment = db.shipments.find((s) => s.id === inv.shipmentId);
    const customer = db.customers.find((c) => c.id === (inv.customerId || shipment?.customerId));
    return { invoice: adminInvoice(inv, req, db), rawInvoice: inv, shipment, customer };
  });
  const email = rotated.rawInvoice.status === 'sent'
    ? await emailCharges(req, rotated.rawInvoice, rotated.shipment, rotated.customer)
    : { sent: false, skipped: true, reason: 'draft invoice' };
  res.json({ invoice: rotated.invoice, email });
}));

admin.get('/quotes', asyncHandler(async (req, res) => res.json({ quotes: (await store.read()).quotes })));
admin.patch('/quotes/:id', asyncHandler(async (req, res) => {
  const quote = await store.mutate((db) => {
    const q = db.quotes.find((x) => x.id === req.params.id);
    if (!q) throw httpError(404, 'Quote not found.');
    if (['new', 'contacted', 'quoted', 'closed'].includes(req.body?.status)) q.status = req.body.status;
    return q;
  });
  res.json({ quote });
}));

app.use('/api/admin', admin);

app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
app.get('*', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(indexHtmlPath);
});

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  const status = Number(err.status) || 500;
  if (status >= 500) console.error(err);
  res.status(status).json({
    error: status >= 500 && err.name !== 'StoreConfigError'
      ? 'Something went wrong. Please try again.'
      : err.message,
  });
});

if (require.main === module) {
  store.init()
    .then((info) => {
      app.listen(PORT, () => {
        console.log(`${BRAND.name} Tracking platform listening on http://localhost:${PORT} (${info.mode})`);
        if (!process.env.ADMIN_PASSWORD) console.warn('WARNING: ADMIN_PASSWORD is not set — admin login is disabled.');
      });
    })
    .catch((err) => {
      console.error(`Database initialization failed: ${err.message}`);
      process.exitCode = 1;
    });
}

// Vercel's Express preset loads server.js directly and requires the default
// export to be the Express app function. Attach named properties so tests and
// api/index.js can still destructure { app, store, ... }.
app.app = app;
app.store = store;
app.STATUSES = STATUSES;
app.STATUS_LABELS = STATUS_LABELS;
module.exports = app;
