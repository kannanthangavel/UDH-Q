import { getQuickDownloadUrl } from '../api/client';
import { formatToDMY } from './dateHelper';

export function normalizeIndianPhone(raw) {
  if (!raw) return '';
  let digits = String(raw).replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 12 && digits.startsWith('91')) {
    digits = digits.slice(2);
  }
  if (digits.length > 10) {
    digits = digits.slice(-10);
  }
  return digits;
}

export function buildOfficialWhatsAppMessage(quotation, { isConversionDoc = false, lang = 'english' } = {}) {
  const doc = quotation || {};
  const grandTotalFormatted = Number(doc.grand_total ?? doc.total_amount ?? 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  const quoteDateFormatted = formatToDMY(doc.quotation_date || doc.optech_date) || formatToDMY(new Date());
  const validTillFormatted = formatToDMY(doc.validity_date || doc.valid_until, doc.quotation_date || doc.optech_date, 7);
  const pdfDownloadUrl = getQuickDownloadUrl(
    isConversionDoc ? 'conversion' : 'quote',
    doc.id || doc.quotation_number
  );

  if (lang === 'tamil') {
    return (
`வணக்கம் ${doc.customer_name || 'சார் / மேடம்'}! 🙏
*UDHAYAM AGENCIES - Perundurai*

📋 *மதிப்பீடு எண்:* ${doc.quotation_number}
📅 *தேதி:* ${quoteDateFormatted}
💰 *மொத்தத் தொகை:* *₹${grandTotalFormatted}*
⏳ *செல்லுபடியாகும் நாள்:* ${validTillFormatted}

📄 *PDF பதிவிறக்கம்:*
${pdfDownloadUrl}

📞 +91 97156 22499
📞 +91 88700 22499
நன்றி! UDHAYAM AGENCIES`
    );
  }

  if (lang === 'tanglish') {
    return (
`Hello ${doc.customer_name || 'Sir / Madam'}! 🙏
*UDHAYAM AGENCIES - Perundurai*

📋 *Quotation No:* ${doc.quotation_number}
📅 *Date:* ${quoteDateFormatted}
💰 *Total Amount:* *₹${grandTotalFormatted}*
⏳ *Valid Till:* ${validTillFormatted}

📄 *Download PDF:*
${pdfDownloadUrl}

📞 +91 97156 22499
📞 +91 88700 22499
Thank you! UDHAYAM AGENCIES`
    );
  }

  return (
`Hello ${doc.customer_name || 'Customer'},

On behalf of UDHAYAM AGENCIES - Perundurai, please find the quotation details below:

📋 Quotation No: ${doc.quotation_number}
📅 Date: ${quoteDateFormatted}
💰 Total Amount: ₹${grandTotalFormatted}
⏳ Valid Till: ${validTillFormatted}

📄 Download Quotation PDF:
${pdfDownloadUrl}

Please feel free to contact us for any changes or additional details.

📞 +91 97156 22499
📞 +91 88700 22499

Thank you,
UDHAYAM AGENCIES`
  );
}

export function buildOfficialReceiptWhatsAppMessage(receipt) {
  const rec = receipt || {};
  const formattedPaid = Number(rec.amount_paid || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  const formattedBal = Number(rec.balance_amount || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  const dateFormatted = formatToDMY(rec.payment_date) || formatToDMY(new Date());
  const pdfUrl = getQuickDownloadUrl('receipt', rec.id || rec.receipt_number);

  return (
`Hello ${rec.customer_name || 'Customer'},

Thank you for your payment! Please find your official payment receipt from UDHAYAM AGENCIES below:

🧾 *Receipt No:* ${rec.receipt_number || ''}
📅 *Date:* ${dateFormatted}
📄 *Bill / Ref No:* ${rec.bill_no || 'Direct'}
💳 *Payment Mode:* ${rec.payment_mode || 'Cash'}
💰 *Amount Received:* ₹${formattedPaid}
⚖️ *Remaining Balance:* ₹${formattedBal}

📥 *Download Receipt PDF:*
${pdfUrl}

Thank you for your business with UDHAYAM AGENCIES!

📞 +91 97156 22499
📞 +91 88700 22499
UDHAYAM AGENCIES - Perundurai`
  );
}

export function buildOfficialStatementWhatsAppMessage(statement) {
  const st = statement || {};
  const fmt = (v) => Number(v || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
  const fromStr = formatToDMY(st.period_from) || '';
  const toStr = formatToDMY(st.period_to) || '';
  const periodStr = (fromStr && toStr) ? `${fromStr} to ${toStr}` : (fromStr || toStr || formatToDMY(new Date()));
  const pdfUrl = getQuickDownloadUrl('statement', st.id || st.statement_number);

  return (
`Hello ${st.customer_name || 'Customer'},

Please find your updated account ledger statement from UDHAYAM AGENCIES below:

📑 *Statement No:* ${st.statement_number || ''}
📅 *Period:* ${periodStr}
💰 *Total Debit:* ₹${fmt(st.total_debit)}
✅ *Total Credit:* ₹${fmt(st.total_credit)}
⚖️ *Closing Balance:* ₹${fmt(st.closing_balance)} ${st.closing_balance_type || 'Dr'}

📥 *Download Statement PDF:*
${pdfUrl}

Please verify the entries and let us know if you have any questions.

📞 +91 97156 22499
📞 +91 88700 22499
UDHAYAM AGENCIES - Perundurai`
  );
}

export function buildWhatsAppWebChatUrl(phone10Digits, messageText) {
  const cleanDigits = normalizeIndianPhone(phone10Digits);
  const recipient = `91${cleanDigits}`;
  return `https://web.whatsapp.com/send?phone=${recipient}&text=${encodeURIComponent(messageText || '')}`;
}

export function openWhatsAppWebChat({ phone10Digits, messageText, preOpenedTab = null }) {
  const cleanDigits = normalizeIndianPhone(phone10Digits);
  const waUrl = buildWhatsAppWebChatUrl(cleanDigits, messageText);

  let fallbackWaUrl = '';
  if (preOpenedTab && !preOpenedTab.closed) {
    try {
      preOpenedTab.opener = null;
    } catch {}
    preOpenedTab.location.href = waUrl;
  } else {
    const opened = typeof window !== 'undefined'
      ? window.open(waUrl, '_blank', 'noopener,noreferrer')
      : null;
    if (!opened) fallbackWaUrl = waUrl;
  }

  return {
    waUrl,
    fallbackWaUrl,
    notice: `Opened WhatsApp Web chat for +91 ${cleanDigits} with quotation summary and live PDF link.`
  };
}
