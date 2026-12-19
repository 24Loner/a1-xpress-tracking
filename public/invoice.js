'use strict';
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const params = new URLSearchParams(location.search);
const tokenValue = params.get('token') || '';

function fmt(cents, currency) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

async function load() {
  if (!tokenValue) {
    $('#invoiceError').textContent = 'This invoice link is incomplete. Please use the full customer tracking link you were sent.';
    $('#invoiceError').hidden = false;
    return;
  }
  try {
    const r = await fetch(`/api/invoices/by-token/${encodeURIComponent(tokenValue)}`);
    const data = await r.json();
    if (!r.ok) throw new Error(data.error || 'Invoice not found.');
    const inv = data.invoice;
    const brand = data.brand;
    document.title = `${inv.number} — ${brand.name}`;
    $('#brandName').textContent = brand.name;
    $('#footerBrand').textContent = brand.name;
    $('#footerContact').textContent = [brand.address, brand.phone, brand.email].filter(Boolean).join(' · ');
    const website = $('#footerWebsite');
    if (website && brand.website) { website.href = brand.website; website.textContent = brand.website.replace(/^https?:\/\//, '').replace(/\/$/, ''); }
    document.documentElement.style.setProperty('--primary', brand.primary);
    document.documentElement.style.setProperty('--accent', brand.accent);

    $('#invoiceCard').hidden = false;
    $('#invNumber').textContent = inv.number;
    $('#invMeta').textContent = inv.customerName ? `Billed to ${inv.customerName}` : '';
    const statusEl = $('#invStatus');
    statusEl.textContent = inv.status;
    statusEl.className = `badge ${inv.status}`;
    $('#invTotal').textContent = inv.totalFormatted;
    $('#invDue').textContent = inv.dueDate ? `Due ${inv.dueDate}` : '';
    $('#invItems').innerHTML = inv.items.map((i) => `<tr>
      <td>${esc(i.description)}</td><td>${i.qty}</td>
      <td>${fmt(i.unitAmountCents, inv.currency)}</td>
      <td><strong>${fmt(i.qty * i.unitAmountCents, inv.currency)}</strong></td></tr>`).join('');
    $('#invNotes').textContent = inv.notes || '';
    $('#invShipment').innerHTML = inv.shipmentTrackingNumber
      ? `Shipment reference: <a href="/?tracking=${encodeURIComponent(inv.shipmentTrackingNumber)}">${esc(inv.shipmentTrackingNumber)}</a>`
      : '';

    if (inv.status === 'paid') {
      $('#paidBox').hidden = false;
    } else if (inv.status === 'void') {
      $('#voidBox').hidden = false;
    } else {
      $('#paymentBox').hidden = false;
      $('#paymentInstruction').textContent = inv.paymentInstruction
        || 'Pay using the same payment method used for your purchase.';
      const extra = $('#paymentInstructions');
      extra.textContent = inv.paymentInstructions || '';
      extra.hidden = !inv.paymentInstructions;
    }
  } catch (e) {
    $('#invoiceError').textContent = e.message;
    $('#invoiceError').hidden = false;
  }
}


load();
