'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCashAppLink, cashAppPayUrl } = require('../lib/cashapp');

test('Cash App link validation accepts only cash.app/$cashtag or a bare $cashtag', () => {
  assert.equal(normalizeCashAppLink('$A1XpressTest'), 'https://cash.app/$A1XpressTest');
  assert.equal(normalizeCashAppLink(' https://cash.app/$A1XpressTest '), 'https://cash.app/$A1XpressTest');
  assert.equal(normalizeCashAppLink('https://cash.app/$A1XpressTest/'), 'https://cash.app/$A1XpressTest');
  assert.equal(normalizeCashAppLink('https://cash.app/$A1XpressTest/25.50'), 'https://cash.app/$A1XpressTest/25.50');
  // Personal / lookalike payment pages are never accepted.
  for (const bad of [
    'https://lightning-cash.vercel.app',
    'https://lightning-cash.vercel.app/$A1XpressTest',
    'http://cash.app/$A1XpressTest',
    'https://www.cash.app/$A1XpressTest',
    'https://cash.app.evil.example/$A1XpressTest',
    'https://cash.app/A1XpressTest',
    'https://cash.app/$A1XpressTest?amount=25',
    'cash.app/$A1XpressTest',
    'A1XpressTest',
    '$',
    '',
    null,
  ]) {
    assert.equal(normalizeCashAppLink(bad), null, `should reject ${bad}`);
  }
});

test('Cash App pay URL appends the charge total unless the link already has an amount', () => {
  assert.equal(cashAppPayUrl('$A1XpressTest', 20450), 'https://cash.app/$A1XpressTest/204.50');
  assert.equal(cashAppPayUrl('https://cash.app/$A1XpressTest', 10000), 'https://cash.app/$A1XpressTest/100.00');
  assert.equal(cashAppPayUrl('https://cash.app/$A1XpressTest/25.50', 20450), 'https://cash.app/$A1XpressTest/25.50');
  assert.equal(cashAppPayUrl('https://lightning-cash.vercel.app', 20450), '');
});
