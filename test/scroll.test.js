'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(root, 'public/app.js'), 'utf8');
const indexHtml = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
const serverJs = fs.readFileSync(path.join(root, 'server.js'), 'utf8');

test('customer charges link lands straight on the billing card', () => {
  // Anchor target exists and new Dispatch links carry it.
  assert.match(indexHtml, /class="card charges-card" id="charges"/);
  assert.match(serverJs, /chargesToken=\$\{inv\.token\}#charges/);
  assert.match(serverJs, /chargesToken=\$\{invoice\.token\}#charges/);
  // Old links without the anchor still auto-scroll after charges render:
  // instant jump (not a cancellable smooth scroll) with layout-shift
  // corrections that stop when the customer scrolls themselves.
  assert.match(appJs, /function scrollToChargesCard\(\)/);
  assert.match(appJs, /renderCharges\(data\.charges\);\s+scrollToChargesCard\(\);/);
  assert.match(appJs, /window\.scrollTo\(\{ top: y, behavior: 'auto' \}\)/);
  assert.match(appJs, /addEventListener\('touchstart', cancelChargesScroll/);
  assert.doesNotMatch(appJs, /chargesCard'\)\.scrollIntoView\(\{ behavior: 'smooth'/);
  // Public tracking search (no token) still scrolls to the map, not billing.
  assert.match(appJs, /if \(scroll && !hasChargesLink\)/);
});
