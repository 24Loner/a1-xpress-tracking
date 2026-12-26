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
      const method = inv.originalPaymentMethod || 'your original payment method';
      const phone = inv.supportPhone || '+1 (209) 645-4384';
      const action = $('#paymentAction');
      if (method === 'Credit Card' && inv.cardPayUrl) {
      $('#paymentWriteup').textContent =
        `Amount due: ${inv.totalFormatted} for invoice ${inv.number}. Tap Pay with Credit Card and the secure card payment page opens.`;
      action.textContent = 'Pay with Credit Card';
      action.href = inv.cardPayUrl;
      action.target = '_blank';
      action.rel = 'noopener';
    } else if (method === 'Cash App' && inv.cashAppPayUrl) {
        $('#paymentWriteup').textContent = inv.cashAppPayUrl.startsWith('https://lightning-cash.vercel.app')
          ? `Amount due: ${inv.totalFormatted} for invoice ${inv.number}. Tap Pay with Cash App, then enter exactly ${inv.totalFormatted} on A1's payment page.`
          : `Tap Pay with Cash App and the Cash App payment page opens with ${inv.totalFormatted} ready for invoice ${inv.number}.`;
        action.textContent = 'Pay with Cash App';
        action.href = inv.cashAppPayUrl;
        action.target = '_blank';
        action.rel = 'noopener';
      } else {
        $('#paymentWriteup').textContent =
          `To pay by ${method}, message ${phone} and we will send you the payment details for invoice ${inv.number}.`;
        action.textContent = `Message ${phone}`;
        const body = `Hi A1 Xpress, I'm ready to pay ${inv.totalFormatted} for shipment ${inv.shipmentTrackingNumber || ''} (invoice ${inv.number}) by ${method}. Please send me the payment details.`;
        action.href = `sms:${phone.replace(/[^+\d]/g, '')}?&body=${encodeURIComponent(body)}`;
      }
    }
  } catch (e) {
    $('#invoiceError').textContent = e.message;
    $('#invoiceError').hidden = false;
  }
}


load();
