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
  assert.match(stylesCss, /\.charges-card,#invoiceCard\{padding:\.85rem \.9rem;border-radius:16px/);
  assert.match(stylesCss, /\.charges-card \.pay-action,#invoiceCard \.pay-action\{min-height:48px/);
  assert.match(stylesCss, /body\.secure-charges \.site-header\{min-height:62px/);
  assert.match(stylesCss, /\.charges-card \.pay-box,#invoiceCard \.pay-box\{margin-top:\.65rem;padding:\.75rem/);
  assert.match(indexHtml, /styles\.css\?v=20261222-compact-card/);
});
