'use strict';
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (iso) => iso ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '—';

let map, markers = [], routeLine, currentTracking = null, refreshTimer = null;
let chargesFor = null, chargesShownFor = null;

// Secure customer charges link (chargesToken/invoiceToken in the URL): the
// billing card is PHYSICALLY FIRST under the header — no hero, form, map or
// timeline above it, zero scrolling. Scroll-based landing failed in
// WhatsApp/iOS in-app browsers, so we move the node to the top of <main>
// before anything async renders and show a loading placeholder there. This
// also works with a cached older index.html (charges card nested in the
// tracking section): the node itself is moved out to the top.
const secureChargesLink = (() => {
  const p = new URLSearchParams(location.search);
  return Boolean(p.get('chargesToken') || p.get('invoiceToken'));
})();
function initSecureChargesView() {
  if (!secureChargesLink) return;
  document.body.classList.add('secure-charges');
  const section = $('#chargesSection') || $('#charges');
  const main = document.querySelector('main');
  if (section && main && main.firstElementChild !== section) main.prepend(section);
  if (section) section.hidden = false;
  const intro = $('#chargesIntro');
  if (intro) { intro.textContent = 'Loading your shipment charges…'; intro.hidden = false; }
  window.scrollTo(0, 0);
}
initSecureChargesView();

async function loadBrand() {
  try {
    const { brand } = await (await fetch('/api/config')).json();
    document.title = `${brand.name} Tracking — Live Shipment Tracking`;
    $('#brandName').textContent = brand.name;
    $('#brandTagline').textContent = brand.tagline;
    $('#footerBrand').textContent = brand.name;
    document.documentElement.style.setProperty('--primary', brand.primary);
    document.documentElement.style.setProperty('--accent', brand.accent);
    if (brand.phone) {
      const a = $('#brandPhone');
      a.textContent = brand.phone;
      a.href = `tel:${brand.phone.replace(/[^+\d]/g, '')}`;
    }
    $('#footerContact').textContent = [brand.address, brand.phone, brand.email].filter(Boolean).join(' · ');
    const website = $('#footerWebsite');
    if (website && brand.website) { website.href = brand.website; website.textContent = brand.website.replace(/^https?:\/\//, '').replace(/\/$/, ''); }
  } catch { /* keep defaults */ }
}

function initMap() {
  if (map || typeof L === 'undefined') return;
  map = L.map('map', { scrollWheelZoom: false }).setView([40.45, -74.45], 9);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18, attribution: '&copy; OpenStreetMap contributors',
  }).addTo(map);
}

function pinIcon(kind, label) {
  return L.divIcon({
    className: 'map-pin-wrap',
    html: `<span class="map-pin ${kind}">${label}</span>`,
    iconSize: [72, 28], iconAnchor: [36, 14],
  });
}

function renderMap(s) {
  initMap();
  if (!map) { $('#locationText').textContent = 'Map unavailable — see timeline.'; return; }
  markers.forEach((m) => m.remove()); markers = [];
  if (routeLine) routeLine.remove();
  const coordEvents = (s.events || []).filter((e) => e.lat != null && e.lng != null);
  const origin = (s.originLat != null && s.originLng != null)
    ? [s.originLat, s.originLng]
    : (coordEvents.length ? [coordEvents[0].lat, coordEvents[0].lng] : null);
  const destination = (s.destinationLat != null && s.destinationLng != null)
    ? [s.destinationLat, s.destinationLng] : null;
  const current = s.currentLocation ? [s.currentLocation.lat, s.currentLocation.lng] : null;
  const points = [];
  const addPoint = (p) => {
    if (!p) return;
    const last = points[points.length - 1];
    if (!last || last[0] !== p[0] || last[1] !== p[1]) points.push(p);
  };
  addPoint(origin);
  coordEvents.forEach((e) => addPoint([e.lat, e.lng]));
  addPoint(current);
  addPoint(destination);
  if (points.length > 1) {
    routeLine = L.polyline(points, { color: '#d71920', weight: 4, dashArray: '6 8' }).addTo(map);
  }
  coordEvents.forEach((e) => {
    markers.push(L.circleMarker([e.lat, e.lng], { radius: 6, color: '#082744', fillColor: '#fff', fillOpacity: 1, weight: 3 })
      .addTo(map).bindPopup(`<strong>${esc(e.label)}</strong><br>${esc(e.city)}<br>${esc(fmtDate(e.at))}`));
  });
  if (origin) {
    markers.push(L.marker(origin, { icon: pinIcon('origin', '● Origin') }).addTo(map)
      .bindPopup(`<strong>Origin</strong><br>${esc(s.originCity)}`));
  }
  if (current) {
    markers.push(L.marker(current, { icon: pinIcon('current', '➤ Driver') }).addTo(map)
      .bindPopup(`<strong>Current location</strong><br>${esc(s.currentLocation.label || '')}<br>${esc(fmtDate(s.currentLocation.updatedAt))}`));
  }
  if (destination) {
    markers.push(L.marker(destination, { icon: pinIcon('destination', '⚑ Destination') }).addTo(map)
      .bindPopup(`<strong>Destination</strong><br>${esc(s.destinationCity)}`));
  }
  if (points.length) map.fitBounds(points, { padding: [48, 48], maxZoom: 12 });
  setTimeout(() => map.invalidateSize(), 150);
}

function renderShipment(s) {
  $('#track').hidden = false;
  const cs = $('#chargesSection'); if (cs) cs.hidden = false;
  $('#trackTitle').textContent = s.trackingNumber;
  $('#trackMeta').textContent = `${s.originCity} → ${s.destinationCity} · Updated ${fmtDate(s.updatedAt)}`;
  $('#statusPill').textContent = s.statusLabel;
  $('#statusPill').dataset.status = s.status;
  $('#factOrigin').textContent = s.originCity;
  $('#factDestination').textContent = s.destinationCity;
  $('#factService').textContent = s.serviceLevel || '—';
  $('#factEta').textContent = s.status === 'delivered' ? 'Delivered' : fmtDate(s.eta);
  $('#factPieces').textContent = [s.pieces ? `${s.pieces} pc` : '', s.weight].filter(Boolean).join(' · ') || '—';
  const pod = s.proofOfDelivery || {};
  $('#factPod').textContent = pod.status === 'signed'
    ? `Signed${pod.signedBy ? ` by ${pod.signedBy}` : ''} · ${fmtDate(pod.deliveredAt)}`
    : (s.status === 'delivered' ? 'Delivered' : 'Pending delivery');
  $('#locationText').textContent = s.currentLocation
    ? `${s.currentLocation.label || 'En route'} · ${fmtDate(s.currentLocation.updatedAt)}`
    : 'Location will appear once the driver is en route.';
  $('#refreshText').textContent = ['delivered', 'returned', 'cancelled'].includes(s.status) ? '' : '· auto-refreshes every 15s';
  const events = [...(s.events || [])].reverse();
  $('#timeline').innerHTML = events.map((e, i) => `
    <li class="${i === 0 ? 'latest' : ''}">
      <strong>${esc(e.label)}</strong>
      <small>${esc(e.city)} · ${esc(fmtDate(e.at))}</small>
    </li>`).join('') || '<li>No updates yet.</li>';
  renderMap(s);
}

async function track(number, { scroll = true } = {}) {
  const err = $('#trackError');
  err.hidden = true;
  try {
    const r = await fetch(`/api/track/${encodeURIComponent(number)}`);
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Tracking failed.');
    if (chargesFor && chargesFor !== data.shipment.trackingNumber) resetCharges();
    currentTracking = data.shipment.trackingNumber;
    chargesFor = currentTracking;
    renderShipment(data.shipment);
    const hasChargesLink = new URLSearchParams(location.search).has('chargesToken')
      || new URLSearchParams(location.search).has('invoiceToken');
    maybeShowCharges();
    if (scroll && !hasChargesLink) {
      $('#trackingInput').blur();
      requestAnimationFrame(() => {
        $('.map-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
    clearInterval(refreshTimer);
    if (!['delivered', 'returned', 'cancelled'].includes(data.shipment.status)) {
      refreshTimer = setInterval(() => track(currentTracking, { scroll: false }), 15000);
    }
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
    if (secureChargesLink) {
      // Error state stays billing-card-first, not buried under the hero.
      const ce = $('#chargesError');
      ce.textContent = 'That customer tracking link did not work. Please open the latest link dispatch sent you, or contact A1 Xpress support for a new one.';
      ce.hidden = false;
      $('#chargesIntro').hidden = true;
    }
  }
}

$('#trackForm').addEventListener('submit', (e) => {
  e.preventDefault();
  track($('#trackingInput').value.trim());
});

// ---------- charges card (customer tracking link) ----------
const fmtMoney = (cents, currency) => new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);

function resetCharges() {
  chargesFor = null; chargesShownFor = null;
  $('#chargesCard').hidden = true;
  $('#chargesError').hidden = true;
  $('#chargesIntro').hidden = false;
}

function renderCharges(charges) {
  $('#chargesIntro').hidden = true;
  $('#chargesError').hidden = true;
  $('#chargesCard').hidden = false;
  $('#chargesRef').textContent = charges.number;
  $('#chargesMeta').textContent = charges.customerName ? `Billed to ${charges.customerName}` : '';
  const statusEl = $('#chargesStatus');
  statusEl.textContent = charges.status;
  statusEl.className = `badge ${charges.status}`;
  $('#chargesTotal').textContent = charges.totalFormatted;
  $('#chargesDue').textContent = charges.dueDate ? `Due ${charges.dueDate}` : '';
  $('#chargesItems').innerHTML = charges.items.map((i) => `<tr>
    <td>${esc(i.description)}</td><td>${i.qty}</td>
    <td>${fmtMoney(i.unitAmountCents, charges.currency)}</td>
    <td><strong>${fmtMoney(i.qty * i.unitAmountCents, charges.currency)}</strong></td></tr>`).join('');
  $('#chargesNotes').textContent = charges.notes || '';
  $('#chargesPaid').hidden = charges.status !== 'paid';
  $('#chargesVoid').hidden = charges.status !== 'void';
  const showPayment = charges.status !== 'paid' && charges.status !== 'void';
  $('#chargesPaymentBox').hidden = !showPayment;
  if (showPayment) {
    $('#chargesPaymentInstruction').textContent = charges.paymentInstruction
      || 'Pay using the same payment method used for your purchase.';
    const extra = $('#chargesPaymentInstructions');
    extra.textContent = charges.paymentInstructions || '';
    extra.hidden = !charges.paymentInstructions;
    const method = charges.originalPaymentMethod || 'your original payment method';
    const phone = charges.supportPhone || '+1 (209) 645-4384';
    const action = $('#chargesPaymentAction');
    if (method === 'Credit Card' && charges.cardPayUrl) {
      $('#chargesPaymentWriteup').textContent =
        `Amount due: ${charges.totalFormatted} for invoice ${charges.number}. Tap Pay with Credit Card and the secure card payment page opens.`;
      action.textContent = 'Pay with Credit Card';
      action.href = charges.cardPayUrl;
      action.target = '_blank';
      action.rel = 'noopener';
    } else if (method === 'Cash App' && charges.cashAppPayUrl) {
      $('#chargesPaymentWriteup').textContent = charges.cashAppPayUrl.startsWith('https://lightning-cash.vercel.app')
        ? `Amount due: ${charges.totalFormatted} for invoice ${charges.number}. Tap Pay with Cash App, then enter exactly ${charges.totalFormatted} on A1's payment page.`
        : `Tap Pay with Cash App and the Cash App payment page opens with ${charges.totalFormatted} ready for invoice ${charges.number}.`;
      action.textContent = 'Pay with Cash App';
      action.href = charges.cashAppPayUrl;
      action.target = '_blank';
      action.rel = 'noopener';
    } else {
      $('#chargesPaymentWriteup').textContent =
        `To pay by ${method}, message ${phone} and we will send you the payment details for invoice ${charges.number}.`;
      action.textContent = `Message ${phone}`;
      action.removeAttribute('target');
      action.removeAttribute('rel');
      const body = `Hi A1 Xpress, I'm ready to pay ${charges.totalFormatted} for shipment ${charges.shipmentTrackingNumber || currentTracking} (invoice ${charges.number}) by ${method}. Please send me the payment details.`;
      action.href = `sms:${phone.replace(/[^+\d]/g, '')}?&body=${encodeURIComponent(body)}`;
    }
  }
}

// Billing card is already physically first on secure links (see
// initSecureChargesView); this is belt-and-braces only — pin to the top once
// charges render so a restored scroll position can't hide the amount.
function scrollToChargesCard() {
  if (!secureChargesLink) return;
  $('#trackingInput').blur();
  window.scrollTo(0, 0);
}

async function showChargesFromLink(linkToken) {
  const err = $('#chargesError');
  err.hidden = true;
  try {
    const r = await fetch(`/api/track/${encodeURIComponent(currentTracking)}/charges`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: linkToken }),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'That customer tracking link did not work.');
    chargesShownFor = currentTracking;
    renderCharges(data.charges);
    scrollToChargesCard();
    return true;
  } catch (e) {
    err.textContent = e.message;
    err.hidden = false;
    return false;
  }
}

function stripChargesTokenFromUrl() {
  // Once the customer tracking link has done its job, keep the token out of the
  // address bar / browser history.
  const url = new URL(location.href);
  if (!url.searchParams.has('chargesToken') && !url.searchParams.has('invoiceToken')) return;
  url.searchParams.delete('chargesToken');
  url.searchParams.delete('invoiceToken');
  history.replaceState(null, '', url);
}

function maybeShowCharges() {
  if (!currentTracking || chargesShownFor === currentTracking) return;
  const p = new URLSearchParams(location.search);
  const linkToken = p.get('chargesToken') || p.get('invoiceToken');
  if (linkToken) showChargesFromLink(linkToken).finally(stripChargesTokenFromUrl);
}

$('#quoteForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const msg = $('#quoteMsg');
  const body = Object.fromEntries(new FormData(e.target).entries());
  try {
    const r = await fetch('/api/quotes', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Could not send request.');
    msg.textContent = '✓ ' + data.message;
    msg.className = 'full success';
    e.target.reset();
  } catch (err) {
    msg.textContent = err.message;
    msg.className = 'full error';
  }
  msg.hidden = false;
});

loadBrand();
const params = new URLSearchParams(location.search);
if (params.get('tracking')) {
  $('#trackingInput').value = params.get('tracking');
  track(params.get('tracking'));
}
