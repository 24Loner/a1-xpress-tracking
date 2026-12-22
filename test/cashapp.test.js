'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { normalizeCashAppLink, cashAppPayUrl } = require('../lib/cashapp');

test('Cash App link validation accepts cash.app/$cashtag, a bare $cashtag, or the approved Lightning link', () => {
  assert.equal(normalizeCashAppLink('$A1XpressTest'), 'https://cash.app/$A1XpressTest');
  assert.equal(normalizeCashAppLink(' https://cash.app/$A1XpressTest '), 'https://cash.app/$A1XpressTest');
  assert.equal(normalizeCashAppLink('https://cash.app/$A1XpressTest/'), 'https://cash.app/$A1XpressTest');
  assert.equal(normalizeCashAppLink('https://cash.app/$A1XpressTest/25.50'), 'https://cash.app/$A1XpressTest/25.50');
  // A1's approved Lightning payment page (exact host only).
  assert.equal(normalizeCashAppLink('https://lightning-cash.vercel.app'), 'https://lightning-cash.vercel.app');
  assert.equal(normalizeCashAppLink('https://lightning-cash.vercel.app/'), 'https://lightning-cash.vercel.app');
  assert.equal(normalizeCashAppLink(' https://lightning-cash.vercel.app '), 'https://lightning-cash.vercel.app');
  // Lookalike / other payment pages are never accepted.
  for (const bad of [
    'https://lightning-cash.vercel.app/$A1XpressTest',
    'https://lightning-cash.vercel.app?amount=25',
    'https://lightning-cash.vercel.app.evil.com',
    'https://evil-lightning-cash.vercel.app',
    'https://lightning-cash2.vercel.app',
    'http://lightning-cash.vercel.app',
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
  assert.equal(cashAppPayUrl('https://lightning-cash.vercel.app', 20450), 'https://lightning-cash.vercel.app');
  assert.equal(cashAppPayUrl('https://lightning-cash.vercel.app/', 20450), 'https://lightning-cash.vercel.app');
  assert.equal(cashAppPayUrl('https://lightning-cash.vercel.app.evil.com', 20450), '');
});
