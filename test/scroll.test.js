'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const stylesCss = fs.readFileSync(path.join(root, 'public/styles.css'), 'utf8');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

test('customer charges link is billing-card-first, not scroll-dependent', () => {
  assert.match(indexHtml, /<section id="chargesSection" class="charges-section" hidden>/);
  assert.ok(indexHtml.indexOf('id="chargesSection"') > indexHtml.indexOf('id="track"'));
  assert.ok(indexHtml.indexOf('id="chargesSection"') < indexHtml.indexOf('id="services"'));
  assert.match(indexHtml, /class="card charges-card" id="charges"/);
  assert.match(serverJs, /chargesToken=\$\{inv\.token\}#charges/);
  assert.match(serverJs, /chargesToken=\$\{invoice\.token\}#charges/);
  assert.match(serverJs, /req\.query\.chargesToken \|\| req\.query\.invoiceToken/);
  assert.match(serverJs, /<body class="secure-charges">/);
  assert.match(serverJs, /Cache-Control', 'no-store'/);
  assert.match(appJs, /function initSecureChargesView\(\)/);
  assert.match(appJs, /main\.prepend\(section\)/);
  assert.match(appJs, /Loading your shipment charges…/);
  assert.match(appJs, /initSecureChargesView\(\);/);
  assert.match(stylesCss, /body\.secure-charges \.hero\{display:none\}/);
  assert.match(stylesCss, /body\.secure-charges \.charges-section\{display:block/);
  assert.doesNotMatch(appJs, /charges.*scrollIntoView/);
  assert.match(appJs, /renderCharges\(data\.charges\);\s+scrollToChargesCard\(\);/);
  assert.match(indexHtml, /\/app\.js\?v=/);
  assert.match(indexHtml, /\/styles\.css\?v=/);
  assert.match(appJs, /if \(scroll && !hasChargesLink\)/);
  assert.match(appJs, /map-card'\)\.scrollIntoView/);
});

test('billing card is compact on phones so it fits one viewport', () => {
  assert.match(stylesCss, /\.charges-card,#invoiceCard\{padding:\.75rem \.9rem;border-radius:16px/);
  assert.match(stylesCss, /\.charges-card \.pay-action,#invoiceCard \.pay-action\{min-height:48px/);
  assert.match(stylesCss, /body\.secure-charges \.site-header\{min-height:62px/);
  assert.match(stylesCss, /\.charges-card \.pay-box,#invoiceCard \.pay-box\{margin-top:\.55rem;padding:\.7rem/);
  assert.match(indexHtml, /styles\.css\?v=20261226-credit-card/);
});

test('billing card sits below header stripe with a clear gap, not glued', () => {
  // header stripe is 8px tall hanging below header; padding includes it
  assert.match(stylesCss, /\.site-header::after\{[^}]*bottom:-8px;height:8px/);
  assert.match(stylesCss, /body\.secure-charges \.charges-section\{display:block;padding-top:48px;scroll-margin-top:132px\}/); // 40px clear gap desktop
  assert.match(stylesCss, /body\.secure-charges \.charges-section\{padding-top:48px;scroll-margin-top:110px\}/); // 40px clear gap mobile
  // #charges anchor must not slide card under sticky navbar
  assert.match(stylesCss, /#chargesSection,#charges\{scroll-margin-top:110px\}/);
  // inline critical spacing survives a cached stylesheet
  assert.match(indexHtml, /critical secure-view spacing/);
  assert.match(indexHtml, /body\.secure-charges \.charges-section\{display:block;padding-top:48px/);
});
