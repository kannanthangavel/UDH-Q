const { numberToIndianWords, formatINR } = require('../utils/numberToWords');
const { formatToDMY } = require('../utils/dateHelper');
const {
  escapeHtml,
  getEmbeddedNotoSansCss,
  getLogoDataUrl,
  renderHtmlToPdfBuffer,
  getSharedLayoutCss,
  buildCorporateHeaderHtml,
  buildTermsAndSignFooterHtml,
  buildBottomMetaLineHtml
} = require('./quotationHtmlPdfService');

function buildReceiptHtml({ receipt, settings = {}, logoDataUrl = '', fontCss = '' }) {
  const isA5 = String(receipt.paper_format || 'A4').toUpperCase() === 'A5';
  const companyName = settings.company_name || 'UDHAYAM AGENCIES';
  const recNo = receipt.receipt_number || 'UDR-2026-000001';
  const recDate = formatToDMY(receipt.payment_date) || formatToDMY(new Date());
  const payMode = String(receipt.payment_mode || 'Cash').trim();

  const custName = receipt.customer_name || 'Customer Name';
  const custPhone = receipt.customer_phone && String(receipt.customer_phone).trim() !== '-' ? String(receipt.customer_phone).trim() : '';
  const custGstin = receipt.customer_gstin && String(receipt.customer_gstin).trim() !== '-' ? String(receipt.customer_gstin).trim() : '';
  const custAddress = receipt.customer_address && String(receipt.customer_address).trim() !== '-' ? String(receipt.customer_address).trim() : '';

  const billNo = receipt.bill_no && String(receipt.bill_no).trim() ? String(receipt.bill_no).trim() : 'Direct Settlement';
  const refNo = receipt.reference_no && String(receipt.reference_no).trim() ? String(receipt.reference_no).trim() : 'Direct Clearance';

  const prevAmt = Math.max(0, parseFloat(receipt.previous_amount) || 0);
  const paidAmt = Math.max(0, parseFloat(receipt.amount_paid) || 0);
  const balAmt = Math.max(0, parseFloat(receipt.balance_amount) || 0);
  const hasBalance = balAmt > 0;
  const amountInWords = numberToIndianWords(paidAmt);

  const noteText = (receipt.notes && receipt.notes.trim().length > 0 && !/auto-generated/i.test(receipt.notes))
    ? receipt.notes.trim()
    : 'Payment successfully credited against stated invoice / ledger account.';

  const receiptTerms = [
    '1. Official receipt of payment against supply of materials.',
    '2. Cheque / DD / NEFT payments are subject to bank realization.',
    '3. Computer-generated receipt; valid without physical signature.',
    '4. Subject to Perundurai jurisdiction only.'
  ];

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Payment Receipt ${escapeHtml(recNo)}</title>
<style>
${getSharedLayoutCss({ isA5, fontCss, badgeWarn: hasBalance })}

.receipt-hero-grid {
  margin-top: ${isA5 ? '8px' : '12px'};
  display: grid;
  grid-template-columns: 1.2fr 1fr;
  gap: ${isA5 ? '8px' : '12px'};
}

.amount-card {
  border-radius: 8px;
  padding: ${isA5 ? '10px 12px' : '14px 16px'};
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.amount-card.paid {
  background: #ECFDF5;
  border: 1.5px solid #10B981;
}

.amount-card.due {
  background: ${hasBalance ? '#FFFBEB' : '#F8FAFC'};
  border: 1.5px solid ${hasBalance ? '#F59E0B' : '#CBD5E1'};
}

.amt-label {
  font-size: ${isA5 ? '7.5px' : '9px'};
  font-weight: 800;
  letter-spacing: 0.06em;
  text-transform: uppercase;
}

.amount-card.paid .amt-label { color: #0B4A3A; }
.amount-card.due .amt-label { color: ${hasBalance ? '#92400E' : '#475569'}; }

.amt-value {
  font-size: ${isA5 ? '18px' : '24px'};
  font-weight: 800;
  line-height: 1.15;
  margin-top: 3px;
}

.amount-card.paid .amt-value { color: #047857; }
.amount-card.due .amt-value { color: ${hasBalance ? '#B45309' : '#0F172A'}; }

.amt-sub {
  font-size: ${isA5 ? '7.5px' : '9px'};
  margin-top: 4px;
  line-height: 1.3;
}

.amount-card.paid .amt-sub { color: #065F46; font-style: italic; font-weight: 600; }
.amount-card.due .amt-sub { color: ${hasBalance ? '#B45309' : '#166534'}; font-weight: 700; }

.receipt-details-card {
  margin-top: ${isA5 ? '8px' : '12px'};
  border: 1px solid #CBD5E1;
  border-radius: 8px;
  overflow: hidden;
  background: #FFFFFF;
}

table.settle-table {
  width: 100%;
  border-collapse: collapse;
}

table.settle-table thead th {
  background: #0B4A3A;
  color: #FFFFFF;
  font-size: ${isA5 ? '7.5px' : '8.8px'};
  font-weight: 700;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: ${isA5 ? '5px 7px' : '7px 10px'};
  border-right: 1px solid rgba(255, 255, 255, 0.16);
  text-align: left;
}

table.settle-table thead th:last-child { border-right: none; }

table.settle-table tbody td {
  padding: ${isA5 ? '7px 7px' : '9px 10px'};
  font-size: ${isA5 ? '8.5px' : '10px'};
  font-weight: 700;
  color: #0F172A;
  border-right: 1px solid #E2E8F0;
  vertical-align: top;
}

table.settle-table tbody td:last-child { border-right: none; }

.bill-remarks-card {
  margin-top: ${isA5 ? '8px' : '10px'};
}

table.bill-remarks-table tbody tr + tr td {
  border-top: 1px solid #CBD5E1;
}

table.bill-remarks-table tbody td.ref-key-cell {
  width: 23%;
  background: #F8FAFC;
  color: #0B4A3A;
  font-weight: 800;
  font-size: ${isA5 ? '8px' : '9.2px'};
  white-space: nowrap;
}

table.bill-remarks-table tbody td.ref-val-cell {
  width: 77%;
  color: #0F172A;
  font-weight: 600;
  font-size: ${isA5 ? '8.2px' : '9.5px'};
  line-height: 1.45;
  white-space: pre-wrap;
  word-break: break-word;
  overflow-wrap: anywhere;
}

table.bill-remarks-table tbody td.ref-note-cell {
  color: #334155;
}

.spacer-grow { flex: 1 0 auto; }
</style>
</head>
<body>
  <div class="page-shell">
    ${buildCorporateHeaderHtml({
      settings,
      logoDataUrl,
      pillTitle: 'PAYMENT RECEIPT',
      docNoLabel: 'R. No.:',
      docNo: recNo,
      dateLabel: 'Date:',
      dateValue: recDate,
      extraMetaHtml: `<div class="meta-line">Mode: ${escapeHtml(payMode.toUpperCase())}</div>`,
      badgeText: hasBalance ? 'PART SETTLED' : 'PAYMENT RECEIVED'
    })}

    <div class="customer-box">
      <div class="customer-label">RECEIVED WITH THANKS FROM:</div>
      <div class="customer-name">${escapeHtml(custName)}</div>
      ${(custPhone || custGstin) ? `
      <div class="customer-meta">
        ${custPhone ? `Phone: ${escapeHtml(custPhone)}` : ''}${custPhone && custGstin ? ' &nbsp;|&nbsp; ' : ''}${custGstin ? `GSTIN: ${escapeHtml(custGstin)}` : ''}
      </div>` : ''}
      ${custAddress ? `<div class="customer-meta">Address: ${escapeHtml(custAddress)}</div>` : ''}
    </div>

    <div class="receipt-details-card">
      <table class="settle-table">
        <thead>
          <tr>
            <th style="width:28%">PAYMENT MODE</th>
            <th style="width:42%">ON ACCOUNT / TXN REF</th>
            <th style="width:30%">SETTLEMENT TYPE</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style="color:#0B4A3A;">${escapeHtml(payMode.toUpperCase())}</td>
            <td>${escapeHtml(refNo)}</td>
            <td>${hasBalance ? 'Part Bill Settlement' : 'Full Settlement'}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="receipt-details-card bill-remarks-card">
      <table class="settle-table bill-remarks-table">
        <thead>
          <tr>
            <th colspan="2">BILL REFERENCES &amp; REMARKS</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="ref-key-cell">Bill / Invoice No(s)</td>
            <td class="ref-val-cell">${escapeHtml(billNo)}</td>
          </tr>
          <tr>
            <td class="ref-key-cell">Remarks</td>
            <td class="ref-val-cell ref-note-cell">${escapeHtml(noteText)}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="receipt-hero-grid">
      <div class="amount-card paid">
        <div class="amt-label">AMOUNT RECEIVED</div>
        <div class="amt-value">${escapeHtml(formatINR(paidAmt, '₹'))}</div>
        <div class="amt-sub">${escapeHtml(amountInWords)}</div>
      </div>

      <div class="amount-card due">
        <div class="amt-label">${hasBalance ? 'CLOSING BALANCE DUE' : 'OUTSTANDING BALANCE'}</div>
        <div class="amt-value">${escapeHtml(formatINR(balAmt, '₹'))}</div>
        <div class="amt-sub">${hasBalance ? 'Pending bill settlement' : 'All bill dues fully cleared'}</div>
      </div>
    </div>

    <div class="spacer-grow"></div>

    <div class="bottom-section">
      <div class="totals-card">
        <table class="totals-table">
          <thead>
            <tr>
              ${prevAmt > 0 ? '<th class="th-right">PREVIOUS BALANCE (PRE AMT)</th>' : ''}
              <th class="th-right">RECEIVED AMOUNT (RCVD AMT)</th>
              <th class="th-right">BALANCE DUE (BAL AMT)</th>
              <th class="th-center">STATUS</th>
              <th class="th-right grand-head">NET PAID</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              ${prevAmt > 0 ? `<td class="t-right">${escapeHtml(formatINR(prevAmt, '₹'))}</td>` : ''}
              <td class="t-right">${escapeHtml(formatINR(paidAmt, '₹'))}</td>
              <td class="t-right">${escapeHtml(formatINR(balAmt, '₹'))}</td>
              <td class="t-center">${hasBalance ? 'Part Settled' : 'Cleared'}</td>
              <td class="t-right grand-cell">${escapeHtml(formatINR(paidAmt, '₹'))}</td>
            </tr>
          </tbody>
        </table>
        <div class="words-bar">
          <div class="words-text">
            <strong>Amount in Words:</strong> <span class="words-value">${escapeHtml(amountInWords)}</span>
          </div>
          <div class="gst-badge ${hasBalance ? 'warn' : ''}">${hasBalance ? 'Balance Pending' : 'Payment Confirmed'}</div>
        </div>
      </div>

      <div class="footer-card">
        ${buildTermsAndSignFooterHtml({
          companyName,
          termsTitle: 'RECEIPT ACKNOWLEDGEMENT & TERMS:',
          termsLines: receiptTerms,
          custAcceptTitle: 'RECEIVED RECEIPT',
          signatureLabel: 'Customer Signature',
          authLabel: 'Authorised Signatory'
        })}
      </div>

      ${buildBottomMetaLineHtml(settings, 'Computer-generated payment receipt valid without physical signature.')}
    </div>
  </div>
</body>
</html>`;
}

async function generateReceiptPdf(receipt, settings = {}, res = null) {
  const isA5 = String(receipt.paper_format || 'A4').toUpperCase() === 'A5';
  const t0 = Date.now();
  const reqTag = `receipt-pdf-${t0.toString(36)}`;
  const logoDataUrl = getLogoDataUrl(settings);
  const fontCss = getEmbeddedNotoSansCss();
  const html = buildReceiptHtml({
    receipt,
    settings,
    logoDataUrl,
    fontCss
  });
  const tHtml = Date.now();

  return renderHtmlToPdfBuffer(html, { isA5, reqTag, tStart: t0, tHtml, res });
}

module.exports = {
  generateReceiptPdf,
  buildReceiptHtml,
  numberToIndianWords
};
