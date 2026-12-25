const { formatINR } = require('../utils/numberToWords');
const { formatToDMY } = require('../utils/dateHelper');
const {
  escapeHtml,
  getEmbeddedNotoSansCss,
  getLogoDataUrl,
  renderHtmlToPdfBuffer,
  getSharedLayoutCss,
  buildCorporateHeaderHtml
} = require('./quotationHtmlPdfService');

function formatBal(amount, type = 'Dr') {
  const abs = Math.abs(Number(amount) || 0);
  const label = String(type || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr';
  return `${formatINR(abs, '₹')} ${label}`;
}

function getParticularBadgeClass(particulars) {
  const p = String(particulars || '').toLowerCase();
  if (p.includes('sales return') || p.includes('credit note')) return 'row-return';
  if (p.includes('receipt') || p.includes('payment')) return 'row-receipt';
  return '';
}

function buildStatementHtml({ statement, settings = {}, logoDataUrl = '', fontCss = '' }) {
  const isA5 = String(statement.paper_format || 'A4').toUpperCase() === 'A5';
  const companyName = settings.company_name || 'UDHAYAM AGENCIES';
  const stmtNo = statement.statement_number || 'UDS-2026-000001';
  const generatedDate = formatToDMY(statement.generated_date || new Date());
  const periodFrom = formatToDMY(statement.period_from) || '';
  const periodTo = formatToDMY(statement.period_to) || '';
  const periodLabel = (periodFrom && periodTo)
    ? `${periodFrom} to ${periodTo}`
    : (periodFrom || periodTo || generatedDate);

  const custName = statement.customer_name || 'Customer Account';
  const custPhone = statement.customer_phone && String(statement.customer_phone).trim() !== '-' ? String(statement.customer_phone).trim() : '';
  const custGstin = statement.customer_gstin && String(statement.customer_gstin).trim() !== '-' ? String(statement.customer_gstin).trim() : '';
  const custAddress = statement.customer_address && String(statement.customer_address).trim() !== '-' ? String(statement.customer_address).trim() : '';

  const entries = Array.isArray(statement.entries) ? statement.entries : [];

  const openingBal = Math.abs(Number(statement.opening_balance) || 0);
  const openingType = String(statement.opening_balance_type || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr';
  const totalDebit = Math.max(0, Number(statement.total_debit) || 0);
  const totalCredit = Math.max(0, Number(statement.total_credit) || 0);
  const closingBal = Math.abs(Number(statement.closing_balance) || 0);
  const closingType = String(statement.closing_balance_type || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr';
  const hasDue = closingType === 'Dr' && closingBal > 0;
  const openingPlusDebit = Math.round(((openingType === 'Dr' ? openingBal : 0) + totalDebit) * 100) / 100;

  const entryRowsHtml = entries.map((e, idx) => {
    const rowClass = getParticularBadgeClass(e.particulars);
    const dateText = e.date_display || (e.date ? formatToDMY(e.date) : '');
    const debitVal = Number(e.debit) || 0;
    const creditVal = Number(e.credit) || 0;
    const balVal = Math.abs(Number(e.balance) || 0);
    const balType = String(e.balance_type || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr';
    const narration = e.narration ? String(e.narration).trim() : '';
    const vchNo = e.voucher_no ? String(e.voucher_no).trim() : '-';

    let pillHtml = '';
    const pLower = String(e.particulars || '').toLowerCase();
    if (pLower.includes('sales return') || pLower.includes('credit note')) {
      pillHtml = '<span class="tx-tag tag-return">Return</span>';
    } else if (pLower.includes('receipt') || pLower.includes('payment')) {
      pillHtml = '<span class="tx-tag tag-receipt">Cr</span>';
    }

    return `<tr class="${rowClass} ${idx % 2 === 1 ? 'zebra' : ''}">
      <td class="col-date">${escapeHtml(dateText)}</td>
      <td class="col-part">
        <div class="part-main">${escapeHtml(e.particulars || '')}${pillHtml}</div>
        ${narration ? `<div class="part-sub">${escapeHtml(narration)}</div>` : ''}
      </td>
      <td class="col-vch">${escapeHtml(vchNo)}</td>
      <td class="col-num col-dr">${debitVal > 0 ? escapeHtml(formatINR(debitVal, '')) : ''}</td>
      <td class="col-num col-cr">${creditVal > 0 ? escapeHtml(formatINR(creditVal, '')) : ''}</td>
      <td class="col-bal">${escapeHtml(formatINR(balVal, ''))} <span class="bal-type ${balType === 'Cr' ? 'cr' : 'dr'}">${balType}</span></td>
    </tr>`;
  }).join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<title>Account Statement ${escapeHtml(stmtNo)}</title>
<style>
${getSharedLayoutCss({ isA5, fontCss, badgeWarn: hasDue })}

/* Override single-page shell so long 5-15 page statements paginate smoothly */
html, body {
  height: auto !important;
  min-height: 0 !important;
  background: #FFFFFF;
}

@page {
  size: ${isA5 ? 'A5 portrait' : 'A4 portrait'};
  margin: ${isA5 ? '8mm 6mm 11mm 6mm' : '9mm 9mm 13mm 9mm'};
}

.statement-shell {
  width: 100%;
  display: block;
}

.kpi-grid {
  margin-top: ${isA5 ? '7px' : '10px'};
  display: grid;
  grid-template-columns: repeat(4, 1fr);
  gap: ${isA5 ? '5px' : '8px'};
  break-inside: avoid;
  page-break-inside: avoid;
}

.kpi-card {
  border-radius: 7px;
  padding: ${isA5 ? '6px 7px' : '8px 10px'};
  background: #F8FAFC;
  border: 1px solid #CBD5E1;
}

.kpi-card.debit {
  background: #F8FAFC;
  border-color: #CBD5E1;
}

.kpi-card.credit {
  background: #F0FDF4;
  border-color: #86EFAC;
}

.kpi-card.closing {
  background: ${hasDue ? '#FFFBEB' : '#ECFDF5'};
  border: 1.5px solid ${hasDue ? '#F59E0B' : '#10B981'};
}

.kpi-label {
  font-size: ${isA5 ? '6.2px' : '7.4px'};
  font-weight: 800;
  color: #475569;
  letter-spacing: 0.04em;
  text-transform: uppercase;
}

.kpi-card.credit .kpi-label { color: #065F46; }
.kpi-card.closing .kpi-label { color: ${hasDue ? '#92400E' : '#065F46'}; }

.kpi-val {
  margin-top: 2px;
  font-size: ${isA5 ? '10px' : '12.5px'};
  font-weight: 800;
  color: #0F172A;
  font-variant-numeric: tabular-nums;
}

.kpi-card.credit .kpi-val { color: #047857; }
.kpi-card.closing .kpi-val { color: ${hasDue ? '#B45309' : '#047857'}; }

.ledger-wrap {
  margin-top: ${isA5 ? '7px' : '10px'};
  border: 1px solid #CBD5E1;
  border-radius: 7px;
  overflow: visible;
}

table.ledger-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
}

table.ledger-table thead {
  display: table-header-group;
}

table.ledger-table thead th {
  background: #0B4A3A;
  color: #FFFFFF;
  font-size: ${isA5 ? '6.8px' : '8px'};
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: ${isA5 ? '5px 5px' : '6.5px 7px'};
  border-right: 1px solid rgba(255, 255, 255, 0.16);
  text-align: left;
}

table.ledger-table thead th:last-child { border-right: none; }
table.ledger-table thead th.th-right { text-align: right; }

table.ledger-table tbody tr {
  break-inside: avoid;
  page-break-inside: avoid;
}

table.ledger-table tbody td {
  padding: ${isA5 ? '4px 5px' : '4.8px 7px'};
  font-size: ${isA5 ? '7px' : '8.2px'};
  color: #0F172A;
  border-bottom: 1px solid #E2E8F0;
  border-right: 1px solid #F1F5F9;
  vertical-align: top;
  font-variant-numeric: tabular-nums;
}

table.ledger-table tbody td:last-child { border-right: none; }

table.ledger-table tbody tr.zebra td {
  background: #F8FAFC;
}

table.ledger-table tbody tr.row-receipt td {
  background: #F0FDF4;
}

table.ledger-table tbody tr.row-return td {
  background: #FFFBEB;
}

table.ledger-table tbody tr.opening-row td {
  background: #ECFDF5;
  font-weight: 800;
  color: #0B4A3A;
  border-bottom: 1.5px solid #10B981;
  padding: ${isA5 ? '4.8px 5px' : '6px 7px'};
}

td.col-date {
  width: 13%;
  white-space: nowrap;
  font-weight: 600;
  color: #334155;
}

td.col-part {
  width: 31%;
  word-break: break-word;
}

.part-main {
  font-weight: 700;
  color: #0F172A;
  display: flex;
  align-items: center;
  gap: 5px;
}

.part-sub {
  font-size: ${isA5 ? '6.2px' : '7.1px'};
  font-weight: 600;
  color: #475569;
  margin-top: 1px;
}

.tx-tag {
  font-size: ${isA5 ? '5.4px' : '6.2px'};
  font-weight: 800;
  text-transform: uppercase;
  padding: 1px 4px;
  border-radius: 3px;
  letter-spacing: 0.03em;
}

.tag-receipt {
  background: #DCFCE7;
  color: #166534;
}

.tag-return {
  background: #FEF3C7;
  color: #92400E;
}

td.col-vch {
  width: 12%;
  font-weight: 600;
  color: #334155;
  white-space: nowrap;
}

td.col-num {
  width: 14%;
  text-align: right;
  white-space: nowrap;
  font-weight: 600;
}

td.col-cr {
  color: #047857;
  font-weight: 700;
}

td.col-bal {
  width: 16%;
  text-align: right;
  white-space: nowrap;
  font-weight: 700;
  color: #0F172A;
}

.bal-type {
  font-size: ${isA5 ? '6px' : '6.9px'};
  font-weight: 800;
  margin-left: 1px;
}

.bal-type.dr { color: #92400E; }
.bal-type.cr { color: #047857; }

.summary-closing-card {
  margin-top: ${isA5 ? '8px' : '12px'};
  border: 1.5px solid #0B4A3A;
  border-radius: 7px;
  overflow: hidden;
  break-inside: avoid;
  page-break-inside: avoid;
}

table.summary-table {
  width: 100%;
  border-collapse: collapse;
}

table.summary-table thead th {
  background: #0B4A3A;
  color: #FFFFFF;
  font-size: ${isA5 ? '6.6px' : '7.8px'};
  font-weight: 800;
  text-transform: uppercase;
  letter-spacing: 0.04em;
  padding: ${isA5 ? '5px 6px' : '6.5px 9px'};
  text-align: right;
  border-right: 1px solid rgba(255, 255, 255, 0.16);
}

table.summary-table thead th:last-child {
  background: #84CC16;
  color: #0B4A3A;
  border-right: none;
}

table.summary-table tbody td {
  padding: ${isA5 ? '6px 6px' : '8px 9px'};
  text-align: right;
  font-size: ${isA5 ? '9px' : '11px'};
  font-weight: 800;
  color: #0F172A;
  border-right: 1px solid #E2E8F0;
  font-variant-numeric: tabular-nums;
}

table.summary-table tbody td:last-child {
  background: ${hasDue ? '#FFFBEB' : '#ECFDF5'};
  color: ${hasDue ? '#B45309' : '#047857'};
  border-right: none;
}

.statement-sign-bar {
  margin-top: ${isA5 ? '8px' : '12px'};
  border: 1px solid #CBD5E1;
  border-radius: 7px;
  padding: ${isA5 ? '7px 9px' : '10px 14px'};
  display: flex;
  justify-content: space-between;
  align-items: flex-end;
  gap: 12px;
  background: #FFFFFF;
  break-inside: avoid;
  page-break-inside: avoid;
}

.sign-note {
  font-size: ${isA5 ? '6.8px' : '7.8px'};
  color: #475569;
  line-height: 1.45;
  max-width: 65%;
}

.sign-note strong {
  color: #0B4A3A;
  display: block;
  margin-bottom: 2px;
  font-size: ${isA5 ? '7px' : '8.2px'};
}

.stmt-sign-box {
  text-align: right;
  min-width: 155px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
}

.stmt-sign-for {
  font-size: ${isA5 ? '7px' : '8.2px'};
  font-weight: 800;
  color: #0B4A3A;
}

.stmt-sign-line {
  width: 145px;
  margin-top: ${isA5 ? '18px' : '24px'};
  border-top: 1px dashed #94A3B8;
  padding-top: 3px;
  font-size: ${isA5 ? '6.6px' : '7.6px'};
  color: #475569;
  font-weight: 600;
  text-align: center;
}
</style>
</head>
<body>
  <div class="statement-shell">
    ${buildCorporateHeaderHtml({
      settings,
      logoDataUrl,
      pillTitle: 'ACCOUNT STATEMENT',
      docNoLabel: 'Stmt No:',
      docNo: stmtNo,
      dateLabel: 'Date:',
      dateValue: generatedDate,
      extraMetaHtml: `<div class="meta-line">Period: ${escapeHtml(periodLabel)}</div><div class="meta-line">Entries: ${entries.length}</div>`,
      badgeText: hasDue ? 'BALANCE DUE' : 'SETTLED'
    })}

    <div class="customer-box">
      <div class="customer-label">STATEMENT OF ACCOUNT FOR:</div>
      <div class="customer-name">${escapeHtml(custName)}</div>
      ${(custPhone || custGstin) ? `
      <div class="customer-meta">
        ${custPhone ? `Phone: ${escapeHtml(custPhone)}` : ''}${custPhone && custGstin ? ' &nbsp;|&nbsp; ' : ''}${custGstin ? `GSTIN: ${escapeHtml(custGstin)}` : ''}
      </div>` : ''}
      ${custAddress ? `<div class="customer-meta">Address: ${escapeHtml(custAddress)}</div>` : ''}
    </div>

    <div class="kpi-grid">
      <div class="kpi-card">
        <div class="kpi-label">Opening Balance</div>
        <div class="kpi-val">${escapeHtml(formatBal(openingBal, openingType))}</div>
      </div>
      <div class="kpi-card debit">
        <div class="kpi-label">Total Debit (Sales)</div>
        <div class="kpi-val">${escapeHtml(formatINR(totalDebit, '₹'))}</div>
      </div>
      <div class="kpi-card credit">
        <div class="kpi-label">Total Credit (Rcpt / S/R)</div>
        <div class="kpi-val">${escapeHtml(formatINR(totalCredit, '₹'))}</div>
      </div>
      <div class="kpi-card closing">
        <div class="kpi-label">Closing Balance</div>
        <div class="kpi-val">${escapeHtml(formatBal(closingBal, closingType))}</div>
      </div>
    </div>

    <div class="ledger-wrap">
      <table class="ledger-table">
        <thead>
          <tr>
            <th style="width:13%">DATE</th>
            <th style="width:31%">PARTICULARS</th>
            <th style="width:12%">VCH NO</th>
            <th style="width:14%" class="th-right">DEBIT (₹)</th>
            <th style="width:14%" class="th-right">CREDIT (₹)</th>
            <th style="width:16%" class="th-right">BALANCE (₹)</th>
          </tr>
        </thead>
        <tbody>
          <tr class="opening-row">
            <td class="col-date">${escapeHtml(periodFrom)}</td>
            <td class="col-part">Opening Balance</td>
            <td class="col-vch">-</td>
            <td class="col-num">${openingType === 'Dr' && openingBal > 0 ? escapeHtml(formatINR(openingBal, '')) : ''}</td>
            <td class="col-num">${openingType === 'Cr' && openingBal > 0 ? escapeHtml(formatINR(openingBal, '')) : ''}</td>
            <td class="col-bal">${escapeHtml(formatINR(openingBal, ''))} <span class="bal-type ${openingType === 'Cr' ? 'cr' : 'dr'}">${openingType}</span></td>
          </tr>
          ${entryRowsHtml}
        </tbody>
      </table>
    </div>

    <div class="summary-closing-card">
      <table class="summary-table">
        <thead>
          <tr>
            <th style="width:24%">OPENING + DEBIT (₹)</th>
            <th style="width:24%">TOTAL DEBIT (₹)</th>
            <th style="width:24%">TOTAL CREDIT (₹)</th>
            <th style="width:28%">CLOSING BALANCE</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>${escapeHtml(formatINR(openingPlusDebit, '₹'))}</td>
            <td>${escapeHtml(formatINR(totalDebit, '₹'))}</td>
            <td style="color:#047857;">${escapeHtml(formatINR(totalCredit, '₹'))}</td>
            <td>${escapeHtml(formatBal(closingBal, closingType))}</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div class="statement-sign-bar">
      <div class="sign-note">
        <strong>STATEMENT ACKNOWLEDGEMENT &amp; NOTES:</strong>
        1. Please verify all invoice and receipt entries listed above and notify us within 7 days of any discrepancy.<br />
        2. Cheque / DD / NEFT payments are subject to bank realization.<br />
        3. Computer-generated account statement issued by ${escapeHtml(companyName)}; valid without physical signature.
      </div>
      <div class="stmt-sign-box">
        <div class="stmt-sign-for">For ${escapeHtml(companyName)}</div>
        <div class="stmt-sign-line">Authorised Signatory</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function buildStatementFooterTemplate({ statement, settings = {} }) {
  const companyName = escapeHtml(settings.company_name || 'UDHAYAM AGENCIES');
  const custName = escapeHtml(statement.customer_name || 'Customer');
  const generatedDate = escapeHtml(formatToDMY(statement.generated_date || new Date()));

  return `
    <div style="width:100%; font-family:'Segoe UI',Arial,sans-serif; font-size:7.5px; color:#64748B; padding:0 9mm; display:flex; justify-content:space-between; align-items:center; border-top:1px solid #E2E8F0; padding-top:3px;">
      <span>${companyName} &bull; Account Statement: ${custName} &bull; Generated ${generatedDate}</span>
      <span style="font-weight:700; color:#0B4A3A;">Page <span class="pageNumber"></span> of <span class="totalPages"></span></span>
    </div>
  `;
}

async function generateStatementPdf(statement, settings = {}, res = null) {
  const isA5 = String(statement.paper_format || 'A4').toUpperCase() === 'A5';
  const t0 = Date.now();
  const reqTag = `stmt-pdf-${t0.toString(36)}`;
  const logoDataUrl = getLogoDataUrl(settings);
  const fontCss = getEmbeddedNotoSansCss();
  const html = buildStatementHtml({
    statement,
    settings,
    logoDataUrl,
    fontCss
  });
  const tHtml = Date.now();

  const footerTemplate = buildStatementFooterTemplate({ statement, settings });

  return renderHtmlToPdfBuffer(html, {
    isA5,
    reqTag,
    tStart: t0,
    tHtml,
    res,
    displayHeaderFooter: true,
    headerTemplate: '<div></div>',
    footerTemplate,
    preferCSSPageSize: true,
    margin: isA5
      ? { top: '8mm', right: '6mm', bottom: '11mm', left: '6mm' }
      : { top: '9mm', right: '9mm', bottom: '13mm', left: '9mm' }
  });
}

module.exports = {
  generateStatementPdf,
  buildStatementHtml
};
