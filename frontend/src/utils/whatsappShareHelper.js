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

export function buildWhatsAppWebChatUrl(phone10Digits, messageText) {
  const cleanDigits = normalizeIndianPhone(phone10Digits);
  const recipient = `91${cleanDigits}`;
  return `https://web.whatsapp.com/send?phone=${recipient}&text=${encodeURIComponent(messageText || '')}`;
}

export function canUseNativeFileShare(pdfBlob, filename) {
  if (typeof navigator === 'undefined' || typeof File === 'undefined') return false;
  if (typeof navigator.share !== 'function' || typeof navigator.canShare !== 'function') return false;
  try {
    const pdfFile = new File([pdfBlob], filename || 'Quotation.pdf', { type: 'application/pdf' });
    return Boolean(navigator.canShare({ files: [pdfFile] }));
  } catch {
    return false;
  }
}

export function shouldPreOpenWhatsAppTab(waCloudConfigured, shareMode = 'copy') {
  if (waCloudConfigured || shareMode !== 'link' || typeof window === 'undefined') return false;
  return true;
}

export async function dispatchPdfViaShareMode({
  mode = 'copy',
  pdfBlob,
  filename,
  phone10Digits,
  messageText,
  title,
  preOpenedTab = null
}) {
  const cleanDigits = normalizeIndianPhone(phone10Digits);
  const waUrl = buildWhatsAppWebChatUrl(cleanDigits, messageText);

  if (mode === 'copy') {
    if (canUseNativeFileShare(pdfBlob, filename)) {
      try {
        const pdfFile = new File([pdfBlob], filename, { type: 'application/pdf' });
        await navigator.share({
          files: [pdfFile],
          title: title || filename,
          text: messageText || ''
        });
        return {
          outcome: 'shared_copy',
          waUrl: '',
          fallbackWaUrl: '',
          notice: `Shared PDF copy (${filename}) with message content directly via your device share sheet.`
        };
      } catch (err) {
        if (err?.name === 'AbortError') {
          return {
            outcome: 'cancelled',
            waUrl: '',
            fallbackWaUrl: '',
            notice: 'Share sheet cancelled — no separate PDF downloaded.'
          };
        }
        if (err?.name === 'NotAllowedError') {
          return {
            outcome: 'gesture_expired',
            needsRetryClick: true,
            waUrl: '',
            fallbackWaUrl: '',
            notice: `PDF copy (${filename}) is ready! Click "Share with WhatsApp" once more to open Share Sheet with the PDF attached.`
          };
        }
      }
    }

    return {
      outcome: 'unsupported',
      waUrl,
      fallbackWaUrl: waUrl,
      notice: `Your browser does not support native OS file sharing for PDFs directly into web.whatsapp.com. Click "Open WhatsApp Web" to send the live link, or configure Meta WhatsApp Cloud API in API Management to send attached PDFs automatically.`
    };
  }

  // Share Link mode: open WhatsApp Web chat directly with message + live PDF link (no separate file download)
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
    outcome: 'shared_link',
    waUrl,
    fallbackWaUrl,
    notice: `Opened WhatsApp Web chat for +91 ${cleanDigits} with quotation summary & live PDF link.`
  };
}
