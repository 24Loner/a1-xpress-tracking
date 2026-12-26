'use strict';
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmtDate = (iso) => iso ? new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso)) : '—';
let state = { shipments: [], customers: [], invoices: [], quotes: [] };
let lastCreatedInvoice = null;

async function api(path, opts = {}) {
  const r = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || `Request failed (${r.status})`);
  return data;
}
function msg(text, ok = true) {
  const el = $('#adminMsg');
  el.textContent = text;
  el.className = ok ? 'success' : 'notice';
  el.hidden = false;
  setTimeout(() => { el.hidden = true; }, 6000);
}

async function refresh() {
  const [dash, shipments, customers, invoices, quotes, config] = await Promise.all([
    api('/api/admin/dashboard'), api('/api/admin/shipments'), api('/api/admin/customers'),
    api('/api/admin/invoices'), api('/api/admin/quotes'), api('/api/config'),
  ]);
  state = { shipments: shipments.shipments, customers: customers.customers, invoices: invoices.invoices, quotes: quotes.quotes };
  $('#brandName').textContent = config.brand.name;
  document.title = `${config.brand.name} Dispatch Admin`;
  document.documentElement.style.setProperty('--primary', config.brand.primary);
  document.documentElement.style.setProperty('--accent', config.brand.accent);
  const s = dash.stats;
  $('#stats').innerHTML = [
    ['Active shipments', s.activeShipments], ['Delivered', s.delivered],
    ['Unpaid invoices', `${s.unpaidInvoices} · ${s.unpaidTotalFormatted}`], ['New quote requests', s.newQuotes],
  ].map(([k, v]) => `<div class="stat"><small>${esc(k)}</small><strong>${esc(v)}</strong></div>`).join('');
  renderAll();
}

function customerOptions(selected = '') {
  return '<option value="">— No customer —</option>' + state.customers.map((c) =>
    `<option value="${c.id}" ${c.id === selected ? 'selected' : ''}>${esc(c.company || c.name)}</option>`).join('');
}
function shipmentOptions(selected = '', blankLabel = null) {
  const blank = blankLabel ? `<option value="">${blankLabel}</option>` : '';
  return blank + state.shipments.map((s) =>
    `<option value="${s.id}" ${s.id === selected ? 'selected' : ''}>${esc(s.trackingNumber)} — ${esc(s.originCity)} → ${esc(s.destinationCity)}</option>`).join('');
}

function renderAll() {
  $('#shipmentCustomer').innerHTML = customerOptions($('#shipmentCustomer').value);
  $('#invoiceCustomer').innerHTML = customerOptions($('#invoiceCustomer').value);
  $('#eventShipment').innerHTML = shipmentOptions($('#eventShipment').value);
  $('#invoiceShipment').innerHTML = shipmentOptions($('#invoiceShipment').value, '— No shipment —');

  $('#shipmentsTable').innerHTML = state.shipments.map((s) => `<tr>
    <td><a href="/?tracking=${encodeURIComponent(s.trackingNumber)}" target="_blank" rel="noopener"><strong>${esc(s.trackingNumber)}</strong></a></td>
    <td><span class="badge">${esc(s.status.replace(/_/g, ' '))}</span></td>
    <td>${esc(s.originCity)} → ${esc(s.destinationCity)}</td>
    <td>${esc([s.driverName, s.vehicle].filter(Boolean).join(' · ') || '—')}</td>
    <td>${esc(fmtDate(s.eta))}</td>
    <td><div class="row-actions">
      <button class="ghost small" data-edit-shipment="${s.id}">Edit</button>
      <button class="ghost small" data-invoice-for="${s.id}">Bill</button>
      <button class="danger small" data-delete-shipment="${s.id}">Delete</button>
    </div></td></tr>`).join('') || '<tr><td colspan="6">No shipments yet.</td></tr>';

  $('#invoicesTable').innerHTML = state.invoices.map((i) => `<tr>
    <td><strong>${esc(i.number)}</strong>
      <details><summary>Charges</summary>
        ${(i.items || []).map((it) => `<div>${esc(it.description)} × ${it.qty} — <strong>$${(it.qty * it.unitAmountCents / 100).toFixed(2)}</strong></div>`).join('')}
        <div>Total <strong>${esc(i.totalFormatted)}</strong>${i.dueDate ? ` · Due ${esc(i.dueDate)}` : ''}</div>
      </details>
      <small>🔗 Customer tracking link${i.linkExpiresAt ? ` expires ${esc(fmtDate(i.linkExpiresAt))}` : ''}${i.originalPaymentMethod ? ` · Original payment method: ${esc(i.originalPaymentMethod)}` : ''}${i.cashAppLink ? ` · Cash App: ${esc(i.cashAppLink)}` : ''}${i.cardPaymentLink ? ` · Credit Card link saved` : ''}</small>
    </td>
    <td>${esc(i.customerName || '—')}</td><td>${esc(i.shipmentTrackingNumber || '—')}</td>
    <td><strong>${esc(i.totalFormatted)}</strong></td><td>${esc(i.dueDate || '—')}</td>
    <td><span class="badge ${esc(i.status)}">${esc(i.status)}</span></td>
    <td><div class="stack" style="gap:.5rem;min-width:240px">
      <input readonly value="${esc(i.customerUrl || i.invoiceUrl)}" aria-label="Customer charges link for ${esc(i.number)}" onclick="this.select()">
      <div class="row-actions">
        <button class="ghost small" data-copy-link="${esc(i.customerUrl || i.invoiceUrl)}">Copy link</button>
        <a class="badge" href="${esc(i.customerUrl || i.invoiceUrl)}" target="_blank" rel="noopener">Open</a>
      </div>
    </div></td>
    <td><div class="row-actions">
      ${i.status !== 'paid' ? `<button class="small" data-invoice-status="paid" data-id="${i.id}">Confirm paid</button>` : '<span class="badge paid">Paid ✓</span>'}
      ${i.status !== 'void' ? `<button class="danger small" data-invoice-status="void" data-id="${i.id}">Void</button>` : ''}
      <button class="ghost small" data-rotate-link="${i.id}">New link</button>
    </div></td></tr>`).join('') || '<tr><td colspan="8">No invoices yet.</td></tr>';

  $('#customersTable').innerHTML = state.customers.map((c) => `<tr>
    <td><strong>${esc(c.company || c.name)}</strong><br><small>${esc(c.company ? c.name : '')}</small></td>
    <td>${esc(c.email || '—')}</td><td>${esc(c.phone || '—')}</td>
    <td><button class="danger small" data-delete-customer="${c.id}">Delete</button></td></tr>`).join('')
    || '<tr><td colspan="4">No customers yet.</td></tr>';

  $('#quotesTable').innerHTML = state.quotes.map((q) => `<tr>
    <td>${esc(fmtDate(q.createdAt))}</td>
    <td><strong>${esc(q.name)}</strong><br><small>${esc([q.company, q.email, q.phone].filter(Boolean).join(' · '))}</small></td>
    <td>${esc(q.pickupCity)} → ${esc(q.deliveryCity)}</td>
    <td>${esc(q.service)}</td><td>${esc(q.details || '—')}</td>
    <td><select data-quote-status="${q.id}">
      ${['new', 'contacted', 'quoted', 'closed'].map((st) => `<option ${st === q.status ? 'selected' : ''}>${st}</option>`).join('')}
    </select></td></tr>`).join('') || '<tr><td colspan="6">No quote requests yet.</td></tr>';
}

// tabs
document.querySelectorAll('[data-tab]').forEach((btn) => btn.addEventListener('click', () => {
  document.querySelectorAll('[data-tab]').forEach((b) => b.classList.toggle('active', b === btn));
  document.querySelectorAll('[data-panel]').forEach((p) => { p.hidden = p.dataset.panel !== btn.dataset.tab; });
}));
function showTab(name) { document.querySelector(`[data-tab="${name}"]`).click(); }

// auth
$('#loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/login', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
    $('#loginView').hidden = true;
    $('#adminView').hidden = false;
    $('#logoutBtn').hidden = false;
    await refresh();
  } catch (err) {
    const el = $('#loginError');
    el.textContent = err.message; el.hidden = false;
  }
});
$('#logoutBtn').addEventListener('click', async () => {
  await api('/api/admin/logout', { method: 'POST' }).catch(() => {});
  location.reload();
});

// shipments
$('#shipmentForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  const idVal = body.id; delete body.id;
  try {
    let result;
    if (idVal) result = await api(`/api/admin/shipments/${idVal}`, { method: 'PUT', body: JSON.stringify(body) });
    else result = await api('/api/admin/shipments', { method: 'POST', body: JSON.stringify(body) });
    e.target.reset(); $('#shipmentFormTitle').textContent = 'New shipment';
    await refresh();
    msg(!idVal && result.email?.sent ? 'Shipment saved. Tracking email sent to customer.' : (!idVal && result.email?.skipped ? `Shipment saved. Email not sent: ${result.email.reason}.` : 'Shipment saved.'));
  } catch (err) { msg(err.message, false); }
});
$('#shipmentReset').addEventListener('click', () => {
  $('#shipmentForm').reset();
  $('#shipmentForm').id.value = '';
  $('#shipmentFormTitle').textContent = 'New shipment';
});
$('#eventForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const body = Object.fromEntries(new FormData(e.target));
  const shipmentId = body.shipmentId; delete body.shipmentId;
  try {
    await api(`/api/admin/shipments/${shipmentId}/events`, { method: 'POST', body: JSON.stringify(body) });
    await refresh(); msg('Update posted — public tracking and map refreshed.');
  } catch (err) { msg(err.message, false); }
});

// invoice items
function addItemRow(desc = '', qty = 1, amount = '') {
  const row = document.createElement('div');
  row.className = 'item-row';
  row.innerHTML = `
    <input placeholder="Description — e.g. Same-day delivery" value="${esc(desc)}" data-item-desc>
    <input type="number" min="1" value="${qty}" data-item-qty aria-label="Quantity">
    <input type="number" min="0" step="0.01" placeholder="$0.00" value="${amount}" data-item-amount aria-label="Unit amount in dollars">
    <button type="button" class="ghost small" data-remove-item aria-label="Remove item">✕</button>`;
  row.querySelector('[data-remove-item]').addEventListener('click', () => row.remove());
  $('#invoiceItems').appendChild(row);
}
addItemRow('Delivery service', 1, '');
$('#addItemBtn').addEventListener('click', () => addItemRow());

function showCreatedInvoice(invoice, email) {
  lastCreatedInvoice = invoice;
  const link = invoice.customerUrl || invoice.invoiceUrl;
  $('#createdInvoicePanel').hidden = false;
  $('#createdInvoiceTitle').textContent = `Charges created — ${invoice.number} · ${invoice.totalFormatted}`;
  $('#createdInvoiceLink').value = link;
  $('#openCreatedInvoiceLink').href = link;
  const paidBtn = $('#markCreatedInvoicePaid');
  paidBtn.hidden = invoice.status === 'paid';
  paidBtn.textContent = invoice.status === 'paid' ? 'Paid ✓' : 'Confirm charges paid';
  $('#createdInvoiceStatus').textContent = invoice.status === 'paid'
    ? 'Paid ✓ — customer link now shows these charges as paid.'
    : `${email?.sent ? 'Charges email sent to customer. ' : ''}Link stays here until you create another charge. Copy it anytime.`;
  $('#createdInvoicePanel').scrollIntoView({ behavior: 'smooth', block: 'center' });
}
async function copyText(text, input) {
  try { await navigator.clipboard.writeText(text); return true; }
  catch {
    if (input) { input.focus(); input.select(); return document.execCommand('copy'); }
    return false;
  }
}
$('#copyCreatedInvoiceLink').addEventListener('click', async () => {
  const input = $('#createdInvoiceLink');
  msg(await copyText(input.value, input) ? 'Customer charges link copied.' : 'Tap the link field, select all, and copy.');
});
$('#markCreatedInvoicePaid').addEventListener('click', async () => {
  if (!lastCreatedInvoice) return;
  if (!confirm(`Confirm charges ${lastCreatedInvoice.number} (${lastCreatedInvoice.totalFormatted}) have been paid?`)) return;
  try {
    const { invoice } = await api(`/api/admin/invoices/${lastCreatedInvoice.id}`, {
      method: 'PATCH', body: JSON.stringify({ status: 'paid' }),
    });
    await refresh();
    showCreatedInvoice(invoice);
    msg('Charges confirmed paid. Customer link now shows Paid.');
  } catch (err) { msg(err.message, false); }
});

// Payment link fields only appear (and are required) for their method:
// Cash App link for Cash App charges, credit card payment link for
// Credit Card charges. Hidden and cleared for every other method.
function syncPaymentLinkFields() {
  const form = $('#invoiceForm');
  const isCashApp = form.originalPaymentMethod.value === 'Cash App';
  $('#cashAppLinkField').hidden = !isCashApp;
  $('#cashAppLinkInput').required = isCashApp;
  if (!isCashApp) $('#cashAppLinkInput').value = '';
  const isCreditCard = form.originalPaymentMethod.value === 'Credit Card';
  $('#cardPaymentLinkField').hidden = !isCreditCard;
  $('#cardPaymentLinkInput').required = isCreditCard;
  if (!isCreditCard) $('#cardPaymentLinkInput').value = '';
}
$('#invoiceForm').originalPaymentMethod.addEventListener('change', syncPaymentLinkFields);
syncPaymentLinkFields();

$('#invoiceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const items = [...document.querySelectorAll('#invoiceItems .item-row')].map((row) => ({
    description: row.querySelector('[data-item-desc]').value,
    qty: Number(row.querySelector('[data-item-qty]').value),
    unitAmountCents: Math.round(Number(row.querySelector('[data-item-amount]').value) * 100),
  })).filter((i) => i.description.trim());
  try {
    const { invoice, email } = await api('/api/admin/invoices', {
      method: 'POST',
      body: JSON.stringify({
        customerId: fd.get('customerId'), shipmentId: fd.get('shipmentId'),
        dueDate: fd.get('dueDate'), notes: fd.get('notes'), items,
        originalPaymentMethod: fd.get('originalPaymentMethod'),
        cashAppLink: fd.get('originalPaymentMethod') === 'Cash App' ? fd.get('cashAppLink') : '',
        cardPaymentLink: fd.get('originalPaymentMethod') === 'Credit Card' ? fd.get('cardPaymentLink') : '',
        paymentInstructions: fd.get('paymentInstructions'),
      }),
    });
    await refresh();
    showCreatedInvoice(invoice, email);
    await copyText(invoice.customerUrl || invoice.invoiceUrl, $('#createdInvoiceLink'));
    msg(`Invoice ${invoice.number} created. Link copied and kept below.${email?.sent ? ' Charges email sent.' : ` Email not sent: ${email?.reason || 'unknown'}.`}`);
  } catch (err) { msg(err.message, false); }
});

// customers
$('#customerForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    await api('/api/admin/customers', { method: 'POST', body: JSON.stringify(Object.fromEntries(new FormData(e.target))) });
    e.target.reset(); await refresh(); msg('Customer added.');
  } catch (err) { msg(err.message, false); }
});

// delegated actions
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button'); if (!t) return;
  try {
    if (t.dataset.editShipment) {
      const s = state.shipments.find((x) => x.id === t.dataset.editShipment);
      const form = $('#shipmentForm');
      for (const [k, v] of Object.entries(s)) {
        if (form[k] && typeof v !== 'object') form[k].value = v ?? '';
      }
      form.id.value = s.id;
      form.currentLocationLabel.value = s.currentLocation?.label || '';
      form.currentLat.value = s.currentLocation?.lat ?? '';
      form.currentLng.value = s.currentLocation?.lng ?? '';
      form.currentLocationEventLabel.value = '';
      form.currentLocationNote.value = '';
      form.signedBy.value = s.proofOfDelivery?.signedBy || '';
      if (s.eta) form.eta.value = s.eta.slice(0, 16);
      $('#shipmentFormTitle').textContent = `Edit ${s.trackingNumber}`;
      form.scrollIntoView({ behavior: 'smooth' });
    } else if (t.dataset.deleteShipment) {
      if (!confirm('Delete this shipment?')) return;
      await api(`/api/admin/shipments/${t.dataset.deleteShipment}`, { method: 'DELETE' });
      await refresh(); msg('Shipment deleted.');
    } else if (t.dataset.invoiceFor) {
      showTab('invoices');
      $('#invoiceShipment').value = t.dataset.invoiceFor;
      const s = state.shipments.find((x) => x.id === t.dataset.invoiceFor);
      if (s?.customerId) $('#invoiceCustomer').value = s.customerId;
    } else if (t.dataset.copyLink) {
      const copied = await copyText(t.dataset.copyLink); msg(copied ? 'Customer charges link copied.' : 'Copy failed — tap the link field and copy manually.', copied);
    } else if (t.dataset.invoiceStatus) {
      if (t.dataset.invoiceStatus === 'paid' && !confirm('Confirm these charges have been paid? Customer link will show Paid.')) return;
      const { invoice } = await api(`/api/admin/invoices/${t.dataset.id}`, { method: 'PATCH', body: JSON.stringify({ status: t.dataset.invoiceStatus }) });
      await refresh();
      if (lastCreatedInvoice?.id === invoice.id) showCreatedInvoice(invoice);
      msg(t.dataset.invoiceStatus === 'paid' ? 'Charges confirmed paid. Customer link now shows Paid.' : `Invoice marked ${t.dataset.invoiceStatus}.`);
    } else if (t.dataset.rotateLink) {
      const { invoice } = await api(`/api/admin/invoices/${t.dataset.rotateLink}/rotate-link`, { method: 'POST' });
      await refresh();
      showCreatedInvoice(invoice);
      msg('New customer charges link generated — old link no longer works. New link is kept below.');
    } else if (t.dataset.deleteCustomer) {
      if (!confirm('Delete this customer?')) return;
      await api(`/api/admin/customers/${t.dataset.deleteCustomer}`, { method: 'DELETE' });
      await refresh(); msg('Customer deleted.');
    }
  } catch (err) { msg(err.message, false); }
});
document.addEventListener('change', async (e) => {
  if (e.target.dataset.quoteStatus) {
    await api(`/api/admin/quotes/${e.target.dataset.quoteStatus}`, {
      method: 'PATCH', body: JSON.stringify({ status: e.target.value }),
    }).then(() => msg('Quote status updated.')).catch((err) => msg(err.message, false));
  }
});

// try existing session
api('/api/admin/dashboard').then(async () => {
  $('#loginView').hidden = true;
  $('#adminView').hidden = false;
  $('#logoutBtn').hidden = false;
  await refresh();
}).catch(() => {});
