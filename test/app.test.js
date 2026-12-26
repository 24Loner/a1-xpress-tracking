'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'a1xpress-test-'));
process.env.NODE_ENV = 'test';
delete process.env.DATABASE_URL;
delete process.env.VERCEL;
process.env.DATA_FILE = path.join(tmpDir, 'db.json');
process.env.ADMIN_PASSWORD = 'test-admin-password';
process.env.GPS_API_KEY = 'test-gps-key';
process.env.BASE_URL = 'https://a1xpressnj.com';

const { app, STATUSES } = require('../server');

let server;
let base;
let cookie = '';

async function request(pathname, options = {}) {
  const response = await fetch(`${base}${pathname}`, {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...(options.headers || {}) },
  });
  const text = await response.text();
  let body;
  try { body = JSON.parse(text); } catch { body = text; }
  return { response, body };
}

test.before(async () => {
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('production flow preserves tracking, charges, edit, geocoding, quote, and GPS behavior', async () => {
  assert.equal(STATUSES.length, 11);
  assert.ok(STATUSES.includes('on_hold'));

  let result = await request('/api/health');
  assert.equal(result.response.status, 200);
  assert.equal(result.body.database, 'file-dev');

  result = await request('/api/admin/dashboard');
  assert.equal(result.response.status, 401);

  result = await request('/api/admin/login', {
    method: 'POST', body: JSON.stringify({ password: 'wrong' }),
  });
  assert.equal(result.response.status, 401);

  result = await request('/api/admin/login', {
    method: 'POST', body: JSON.stringify({ password: 'test-admin-password' }),
  });
  assert.equal(result.response.status, 200);
  cookie = result.response.headers.get('set-cookie').split(';')[0];
  assert.match(cookie, /^session=/);

  result = await request('/api/admin/customers', {
    method: 'POST',
    body: JSON.stringify({ name: 'Private Customer', company: 'Private Co', email: 'customer@example.com' }),
  });
  assert.equal(result.response.status, 201);
  const customer = result.body.customer;

  result = await request('/api/admin/shipments', {
    method: 'POST',
    body: JSON.stringify({
      customerId: customer.id,
      trackingNumber: 'A1X-TEST-1001',
      status: 'in_transit',
      serviceLevel: 'Same-day',
      originCity: 'Freehold, NJ',
      destinationCity: 'Brooklyn, NY',
      shipperName: 'Secret Shipper',
      recipientName: 'Secret Recipient',
      shipperAddress: 'Secret Origin Address',
      recipientAddress: 'Secret Destination Address',
      currentLocationLabel: 'Staten Island, NY',
      pieces: 2,
      weight: '20 lb',
    }),
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  let shipment = result.body.shipment;
  assert.deepEqual([shipment.originLat, shipment.originLng], [40.2601, -74.2738]);
  assert.deepEqual([shipment.destinationLat, shipment.destinationLng], [40.6782, -73.9442]);
  assert.deepEqual([shipment.currentLocation.lat, shipment.currentLocation.lng], [40.5795, -74.1502]);

  result = await request('/api/admin/invoices', {
    method: 'POST',
    body: JSON.stringify({
      customerId: customer.id,
      shipmentId: shipment.id,
      status: 'sent',
      originalPaymentMethod: 'Zelle',
      paymentInstructions: 'Use the reference dispatch gave you.',
      items: [
        { description: 'Same-day courier service', qty: 1, unitAmountCents: 16500 },
        { description: 'Fuel surcharge', qty: 1, unitAmountCents: 1450 },
      ],
    }),
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  const invoice = result.body.invoice;
  assert.equal(invoice.totalCents, 17950);
  assert.match(invoice.customerUrl, /^https:\/\/a1xpressnj\.com\/\?tracking=A1X-TEST-1001&chargesToken=[^#]+#charges$/);

  // Tracking-number search must not leak billing or party details.
  result = await request('/api/track/A1X-TEST-1001');
  assert.equal(result.response.status, 200);
  const publicJson = JSON.stringify(result.body);
  for (const forbidden of ['Secret Shipper', 'Secret Recipient', 'Private Customer', '17950', '$179.50', 'Zelle', invoice.number, 'charges', 'invoice']) {
    assert.ok(!publicJson.includes(forbidden), `public tracking leaked ${forbidden}`);
  }

  result = await request('/api/track/A1X-TEST-1001/charges', {
    method: 'POST', body: JSON.stringify({ token: 'wrong-token' }),
  });
  assert.equal(result.response.status, 401);
  assert.ok(!JSON.stringify(result.body).includes('17950'));

  result = await request('/api/track/A1X-TEST-1001/charges', {
    method: 'POST', body: JSON.stringify({ token: invoice.token }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.charges.totalFormatted, '$179.50');
  assert.equal(result.body.charges.originalPaymentMethod, 'Zelle');
  assert.equal(result.body.charges.supportPhone, '+1 (209) 645-4384');
  assert.equal(result.body.charges.supportEmail, 'dispatch@a1xpressnj.com');

  // Cash App charges: link is required; cash.app or approved Lightning only.
  for (const badLink of [undefined, '', 'https://lightning-cash.vercel.app.evil.com', 'http://lightning-cash.vercel.app', 'https://example.com/$A1XpressTest']) {
    result = await request('/api/admin/invoices', {
      method: 'POST',
      body: JSON.stringify({
        customerId: customer.id, shipmentId: shipment.id, status: 'sent',
        originalPaymentMethod: 'Cash App', cashAppLink: badLink,
        items: [{ description: 'Cash App test charge', qty: 1, unitAmountCents: 20450 }],
      }),
    });
    assert.equal(result.response.status, 400, `Cash App link ${badLink} must be rejected`);
    assert.match(result.body.error, /cash\.app\/\$cashtag/);
  }

  result = await request('/api/admin/invoices', {
    method: 'POST',
    body: JSON.stringify({
      customerId: customer.id, shipmentId: shipment.id, status: 'sent',
      originalPaymentMethod: 'Cash App', cashAppLink: '$A1XpressTest',
      items: [{ description: 'Cash App test charge', qty: 1, unitAmountCents: 20450 }],
    }),
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  const cashInvoice = result.body.invoice;
  assert.equal(cashInvoice.cashAppLink, 'https://cash.app/$A1XpressTest');
  assert.equal(cashInvoice.cashAppPayUrl, 'https://cash.app/$A1XpressTest/204.50');

  // Public tracking search must not leak the Cash App link or billing.
  result = await request('/api/track/A1X-TEST-1001');
  assert.equal(result.response.status, 200);
  for (const forbidden of ['A1XpressTest', 'cash.app', '20450', '$204.50', 'Cash App']) {
    assert.ok(!JSON.stringify(result.body).includes(forbidden), `public tracking leaked ${forbidden}`);
  }

  // Billed customer's private link shows the Pay with Cash App target.
  result = await request('/api/track/A1X-TEST-1001/charges', {
    method: 'POST', body: JSON.stringify({ token: cashInvoice.token }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.charges.originalPaymentMethod, 'Cash App');
  assert.equal(result.body.charges.cashAppPayUrl, 'https://cash.app/$A1XpressTest/204.50');

  // Confirm Paid removes the payment target.
  result = await request(`/api/admin/invoices/${cashInvoice.id}`, {
    method: 'PATCH', body: JSON.stringify({ status: 'paid' }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.invoice.status, 'paid');
  assert.equal(result.body.invoice.cashAppPayUrl, '');
  result = await request('/api/track/A1X-TEST-1001/charges', {
    method: 'POST', body: JSON.stringify({ token: cashInvoice.token }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.charges.status, 'paid');
  assert.equal(result.body.charges.cashAppPayUrl, '');

  // Approved Lightning link charge: pay URL is the exact approved page.
  result = await request('/api/admin/invoices', {
    method: 'POST',
    body: JSON.stringify({
      customerId: customer.id, shipmentId: shipment.id, status: 'sent',
      originalPaymentMethod: 'Cash App', cashAppLink: 'https://lightning-cash.vercel.app/',
      items: [{ description: 'Cash App Lightning test charge', qty: 1, unitAmountCents: 20450 }],
    }),
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  const lightningInvoice = result.body.invoice;
  assert.equal(lightningInvoice.cashAppLink, 'https://lightning-cash.vercel.app');
  assert.equal(lightningInvoice.cashAppPayUrl, 'https://lightning-cash.vercel.app');
  assert.match(lightningInvoice.paymentInstruction, /Enter the exact amount due: \$204\.50/);
  result = await request('/api/track/A1X-TEST-1001');
  for (const forbidden of ['lightning-cash', '20450', '$204.50', 'Cash App']) {
    assert.ok(!JSON.stringify(result.body).includes(forbidden), `public tracking leaked ${forbidden}`);
  }
  result = await request('/api/track/A1X-TEST-1001/charges', {
    method: 'POST', body: JSON.stringify({ token: lightningInvoice.token }),
  });
  assert.equal(result.body.charges.cashAppPayUrl, 'https://lightning-cash.vercel.app');
  result = await request(`/api/admin/invoices/${lightningInvoice.id}`, {
    method: 'PATCH', body: JSON.stringify({ status: 'paid' }),
  });
  assert.equal(result.body.invoice.cashAppPayUrl, '');

  // Credit Card charges: manual https payment link required, button-only.
  for (const badLink of [undefined, '', 'http://example.com/pay', 'javascript:alert(1)',
    'data:text/html,hi', 'https://user:pass@example.com/pay']) {
    result = await request('/api/admin/invoices', {
      method: 'POST',
      body: JSON.stringify({
        customerId: customer.id, shipmentId: shipment.id, status: 'sent',
        originalPaymentMethod: 'Credit Card', cardPaymentLink: badLink,
        items: [{ description: 'Credit Card test charge', qty: 1, unitAmountCents: 17500 }],
      }),
    });
    assert.equal(result.response.status, 400, `Credit Card link ${badLink} must be rejected`);
    assert.match(result.body.error, /credit card payment link/);
  }
  result = await request('/api/admin/invoices', {
    method: 'POST',
    body: JSON.stringify({
      customerId: customer.id, shipmentId: shipment.id, status: 'sent',
      originalPaymentMethod: 'Credit Card', cardPaymentLink: 'https://example.com/pay',
      items: [{ description: 'Credit Card test charge', qty: 1, unitAmountCents: 17500 }],
    }),
  });
  assert.equal(result.response.status, 201, JSON.stringify(result.body));
  const cardInvoice = result.body.invoice;
  assert.equal(cardInvoice.cardPaymentLink, 'https://example.com/pay');
  assert.equal(cardInvoice.cardPayUrl, 'https://example.com/pay');
  assert.equal(cardInvoice.cashAppPayUrl, '');
  assert.match(cardInvoice.paymentInstruction, /Amount due: \$175\.00/);
  // Public tracking must not leak method/link/billing.
  result = await request('/api/track/A1X-TEST-1001');
  for (const forbidden of ['example.com', 'Credit Card', '17500', '$175.00']) {
    assert.ok(!JSON.stringify(result.body).includes(forbidden), `public tracking leaked ${forbidden}`);
  }
  // Private charges: pay URL present, raw link field not exposed.
  result = await request('/api/track/A1X-TEST-1001/charges', {
    method: 'POST', body: JSON.stringify({ token: cardInvoice.token }),
  });
  assert.equal(result.body.charges.originalPaymentMethod, 'Credit Card');
  assert.equal(result.body.charges.cardPayUrl, 'https://example.com/pay');
  assert.equal(result.body.charges.cardPaymentLink, undefined);
  // Confirm Paid removes the pay URL.
  result = await request(`/api/admin/invoices/${cardInvoice.id}`, {
    method: 'PATCH', body: JSON.stringify({ status: 'paid' }),
  });
  assert.equal(result.body.invoice.cardPayUrl, '');
  result = await request('/api/track/A1X-TEST-1001/charges', {
    method: 'POST', body: JSON.stringify({ token: cardInvoice.token }),
  });
  assert.equal(result.body.charges.status, 'paid');
  assert.equal(result.body.charges.cardPayUrl, '');

  // Other payment methods unchanged: Cash App link field is cleared,
  // no Pay URL, prepared-message flow to +1 (209) 645-4384 stays.
  for (const method of ['Zelle', 'Apple Pay', 'Card', 'Bank transfer', 'Other']) {
    result = await request('/api/admin/invoices', {
      method: 'POST',
      body: JSON.stringify({
        customerId: customer.id, shipmentId: shipment.id, status: 'sent',
        originalPaymentMethod: method, cashAppLink: 'https://lightning-cash.vercel.app', cardPaymentLink: 'https://example.com/pay',
        items: [{ description: `${method} test charge`, qty: 1, unitAmountCents: 5000 }],
      }),
    });
    assert.equal(result.response.status, 201, `${method}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.invoice.cashAppLink, '', `${method} must clear Cash App link`);
    assert.equal(result.body.invoice.cashAppPayUrl, '', `${method} must have no Pay URL`);
    assert.equal(result.body.invoice.cardPaymentLink, '', `${method} must clear Credit Card link`);
    assert.equal(result.body.invoice.cardPayUrl, '', `${method} must have no card Pay URL`);
    assert.equal(result.body.invoice.paymentInstruction,
      `Pay using the same payment method used for your purchase: ${method}.`);
    assert.equal(result.body.invoice.supportPhone, '+1 (209) 645-4384');
  }

  // Label-only edit with stale Staten Island coordinates must geocode Newark.
  result = await request(`/api/admin/shipments/${shipment.id}`, {
    method: 'PUT',
    body: JSON.stringify({
      status: 'on_hold',
      currentLocationLabel: 'Newark, NJ',
      currentLat: 40.5795,
      currentLng: -74.1502,
      driverName: 'Test Driver',
      vehicle: 'Cargo Van 12',
    }),
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.body));
  shipment = result.body.shipment;
  assert.equal(shipment.status, 'on_hold');
  assert.deepEqual([shipment.currentLocation.lat, shipment.currentLocation.lng], [40.7357, -74.1724]);
  assert.equal(shipment.events.at(-1).status, 'on_hold');
  assert.equal(shipment.events.at(-1).city, 'Newark, NJ');

  result = await request(`/api/admin/shipments/${shipment.id}/events`, {
    method: 'POST',
    body: JSON.stringify({ status: 'at_facility', city: 'Elizabeth, NJ' }),
  });
  assert.equal(result.response.status, 201);
  assert.deepEqual(
    [result.body.shipment.currentLocation.lat, result.body.shipment.currentLocation.lng],
    [40.6640, -74.2107]
  );

  result = await request('/api/quotes', {
    method: 'POST',
    body: JSON.stringify({
      name: 'Quote Person', email: 'quote@example.com', pickupCity: 'Freehold, NJ', deliveryCity: 'Brooklyn, NY',
    }),
  });
  assert.equal(result.response.status, 201);

  result = await request('/api/gps/ping', {
    method: 'POST',
    headers: { 'x-api-key': 'test-gps-key' },
    body: JSON.stringify({ trackingNumber: 'A1X-TEST-1001', lat: 40.7, lng: -74.1, label: 'En route' }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.currentLocation.label, 'En route');

  result = await request(`/api/admin/invoices/${invoice.id}`, {
    method: 'PATCH', body: JSON.stringify({ status: 'paid' }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.invoice.status, 'paid');
  assert.ok(result.body.invoice.paidAt);

  result = await request(`/api/admin/invoices/${invoice.id}`, {
    method: 'PATCH', body: JSON.stringify({ status: 'void' }),
  });
  assert.equal(result.response.status, 200);
  assert.equal(result.body.invoice.status, 'void');
  assert.equal(result.body.invoice.paidAt, null);
});
