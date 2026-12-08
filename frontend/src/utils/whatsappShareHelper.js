import { getQuickDownloadUrl, triggerBlobDownload } from '../api/client';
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

export function buildWhatsAppWebChatUrl(phone10Digits, messageText) {
  const cleanDigits = normalizeIndianPhone(phone10Digits);
  const recipient = `91${cleanDigits}`;
  return `https://web.whatsapp.com/send?phone=${recipient}&text=${encodeURIComponent(messageText || '')}`;
}

export function isTouchMobileDevice() {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  const mobileUa = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
  const coarsePointer = typeof window !== 'undefined' && window.matchMedia
    ? window.matchMedia('(pointer: coarse)').matches
    : false;
  return mobileUa && (coarsePointer || /Android|iPhone|iPad|iPod/i.test(ua));
}

export function shouldPreOpenWhatsAppTab(waCloudConfigured) {
  if (waCloudConfigured || typeof window === 'undefined') return false;
  if (isTouchMobileDevice() && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    return false;
  }
  return true;
}

async function tryMobileNativePdfShare({ pdfBlob, filename, title, text }) {
  if (!isTouchMobileDevice()) return 'unsupported';
  if (typeof navigator === 'undefined' || typeof File === 'undefined') return 'unsupported';
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return 'unsupported';

  try {
    const pdfFile = new File([pdfBlob], filename, { type: 'application/pdf' });
    if (!navigator.canShare({ files: [pdfFile] })) return 'unsupported';
    await navigator.share({
      files: [pdfFile],
      title: title || filename,
      text: text || ''
    });
    return 'shared';
  } catch (err) {
    if (err?.name === 'AbortError') return 'cancelled';
    return 'unsupported';
  }
}

export async function dispatchPdfViaWhatsAppWeb({
  pdfBlob,
  filename,
  phone10Digits,
  messageText,
  title,
  preOpenedTab = null
}) {
  const cleanDigits = normalizeIndianPhone(phone10Digits);
  const nativeOutcome = await tryMobileNativePdfShare({
    pdfBlob,
    filename,
    title,
    text: messageText
  });

  if (nativeOutcome === 'shared') {
    if (preOpenedTab && !preOpenedTab.closed) {
      try { preOpenedTab.close(); } catch {}
    }
    return {
      mode: 'native_share',
      waUrl: '',
      fallbackWaUrl: '',
      notice: `Shared ${filename} PDF file directly via device share sheet.`
    };
  }

  triggerBlobDownload(pdfBlob, filename);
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
    mode: 'whatsapp_web',
    waUrl,
    fallbackWaUrl,
    notice: `Downloaded ${filename} & opened WhatsApp Web for +91 ${cleanDigits}. Note: browsers forbid sites from auto-attaching local files to web.whatsapp.com — drop the downloaded PDF into chat (live PDF link is pre-filled), or configure WhatsApp Cloud API in API Management for 1-click PDF dispatch.`
  };
}
