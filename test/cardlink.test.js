'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCardPaymentLink } = require('../lib/cardlink');

test('Credit Card link validation accepts https payment pages only', () => {
  assert.equal(normalizeCardPaymentLink('https://example.com/pay'), 'https://example.com/pay');
  assert.equal(normalizeCardPaymentLink(' https://pay.example.com/invoice/123?x=1 '),
    'https://pay.example.com/invoice/123?x=1');
  for (const bad of ['', undefined, 'http://example.com/pay', 'javascript:alert(1)',
    'data:text/html,hi', 'https://user:pass@example.com/pay', 'example.com/pay',
    'https://localhost/pay', 'https://exa mple.com/pay']) {
    assert.equal(normalizeCardPaymentLink(bad), '', `${bad} must be rejected`);
  }
});
