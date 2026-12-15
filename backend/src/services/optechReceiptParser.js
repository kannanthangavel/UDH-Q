/**
 * UD-QM Optech Receipt PDF Parser Service
 * Parses customer payment receipt / voucher PDFs exported from Optech Billing Software
 * and converts them into structured UD-QM Customer Receipt data.
 */

const { extractTextFromPdf } = require('./optechPdfParser');
const { toYMDString, getTodayYMD } = require('../utils/dateHelper');
const { db } = require('../db/database');

const SHOP_PHONES = new Set(['9715622499', '9715722499', '8870022499']);
const HEADER_NOISE_RE = /^(?:\(ORIGINAL\)|UDHAYAM|PAINT|ELECTRICAL|41\/10|M\.?\s*R\.?\s*COMPLEX|KMR\s*COMPLEX|OLD\s*BUS\s*STAND|PERUNDURAI|ERODE|GSTIN\b|udhayamagency|RECEIPT\b|PAYMENT\s*RECEIPT\b|RECEIPT\s*VOUCHER\b|CASH\s*RECEIPT\b|BANK\s*RECEIPT\b|AUTHORISED\s*SIGNATORY|FOR\s+UDHAYAM|E\.\s*&\s*O\.?\s*E\.?)/i;

function parseNumericAmount(raw) {
  if (raw == null) return null;
  const cleaned = String(raw).replace(/,/g, '').replace(/[^\d.]/g, ' ').trim().split(/\s+/)[0];
  if (!cleaned) return null;
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
}

function parseIndianWordsAmount(text) {
  if (!text) return 0;
  const m = String(text).match(/(?:Rupees|Rs\.?)\s+([A-Za-z\s-]+?)\s+Only/i);
  if (!m) return 0;

  const units = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
    sixty: 60, seventy: 70, eighty: 80, ninety: 90
  };
  const scales = { hundred: 100, thousand: 1000, lakh: 100000, lakhs: 100000, crore: 10000000, crores: 10000000 };

  let total = 0;
  let current = 0;
  const tokens = m[1].toLowerCase().replace(/-/g, ' ').split(/\s+/).filter(Boolean);
  for (const tok of tokens) {
    if (tok === 'and' || tok === 'paise') continue;
    if (units[tok] !== undefined) {
      current += units[tok];
    } else if (tok === 'hundred') {
      current = (current || 1) * 100;
    } else if (scales[tok]) {
      total += (current || 1) * scales[tok];
      current = 0;
    }
  }
  return total + current;
}

function normalizePaymentMode(raw) {
  const s = String(raw || '').toLowerCase();
  if (/(upi|gpay|google\s*pay|phonepe|paytm|qr\b)/i.test(s)) return 'UPI';
  if (/(cheque|chq|dd\b)/i.test(s)) return 'Cheque';
  if (/(neft|rtgs|imps|bank\s*transfer|online|wire|bank)/i.test(s)) return 'Bank Transfer';
  if (/cash/i.test(s)) return 'Cash';
  return 'Cash';
}

function enrichCustomerFromDb(parsed, userId) {
  if (!userId || !parsed.customer_name) return;
  try {
    const cleanName = parsed.customer_name.trim().toLowerCase();
    const match = db.prepare(`
      SELECT name, phone, address FROM customers
      WHERE user_id = ? AND (LOWER(name) = ? OR LOWER(name) LIKE ?)
      ORDER BY CASE WHEN LOWER(name) = ? THEN 0 ELSE 1 END, id DESC
      LIMIT 1
    `).get(userId, cleanName, `%${cleanName}%`, cleanName);

    if (match) {
      if (!parsed.customer_phone && match.phone) parsed.customer_phone = match.phone;
      if (!parsed.customer_address && match.address) parsed.customer_address = match.address;
    }
  } catch (err) {
    // Non-fatal customer lookup
  }
}

function parseOptechReceiptText(rawText, options = {}) {
  const todayYmd = getTodayYMD();
  const warnings = [];

  if (!rawText || !rawText.trim()) {
    warnings.push('No selectable text found inside PDF (scanned image PDFs may need manual field verification).');
    return {
      receipt: {
        optech_receipt_no: '',
        customer_name: '',
        customer_phone: '',
        customer_address: '',
        bill_no: '',
        payment_date: todayYmd,
        payment_mode: 'Cash',
        reference_no: '',
        amount_paid: 0,
        balance_amount: 0,
        notes: ''
      },
      warnings
    };
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  let optechReceiptNo = '';
  let paymentDate = '';
  let customerName = '';
  let customerPhone = '';
  const customerAddressParts = [];
  const billNos = [];
  let paymentModeRaw = '';
  let referenceNo = '';
  let amountPaid = null;
  let balanceAmount = null;
  let notes = '';
  let inCustomerBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.replace(/(\d),(\d)/g, '$1$2').trim();

    // Receipt / Voucher Number
    if (!optechReceiptNo) {
      const recMatch = line.match(/^(?:Receipt\s*No\.?|Rec\.?\s*No\.?|Voucher\s*No\.?|Vch\.?\s*No\.?|Vr\.?\s*No\.?|No\.?)\s*[:\-]\s*([A-Za-z0-9\-\/]+)/i);
      if (recMatch && !/GSTIN|PAN|IFSC|A\/C|Account|Phone|Bill/i.test(line)) {
        optechReceiptNo = recMatch[1].trim();
        inCustomerBlock = false;
        continue;
      }
    }

    // Payment Date
    if (!paymentDate) {
      const dateMatch = line.match(/(?:Receipt\s*Date|Payment\s*Date|Voucher\s*Date|Date)\s*[:\-]\s*(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4}|\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2})/i);
      if (dateMatch) {
        let dStr = dateMatch[1].replace(/\./g, '/');
        if (/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2}$/.test(dStr)) {
          const parts = dStr.split(/[\/\-]/);
          dStr = `${parts[0]}/${parts[1]}/20${parts[2]}`;
        }
        paymentDate = toYMDString(dStr);
        inCustomerBlock = false;
      }
    }

    // Customer block start
    const partyMatch = line.match(/^(?:Received\s+with\s+thanks\s+from|Received\s+From|Party\s*Name|Party|Customer\s*Name|Customer|Client|Account|To\.?|M\/s\.?)\s*[:\-]?\s*(.+)$/i);
    if (partyMatch && !customerName && !/UDHAYAM\s+AGENCIES/i.test(partyMatch[1])) {
      const candidate = partyMatch[1]
        .replace(/\b(?:GSTIN|Ph|Mob|Mobile|Phone|Date|Receipt|Voucher).*$/i, '')
        .trim();
      if (candidate.length >= 2 && !HEADER_NOISE_RE.test(candidate)) {
        customerName = candidate;
        inCustomerBlock = true;
        continue;
      }
    }

    // Phone number capture (ignoring shop phones)
    const phoneMatch = line.match(/(?:Ph(?:one)?|Mob(?:ile)?|Cell|Contact)\s*[:.\-]?\s*(?:\+91[\s\-]?)?([6-9]\d{9})\b/i);
    if (phoneMatch && !SHOP_PHONES.has(phoneMatch[1])) {
      customerPhone = phoneMatch[1];
    } else if (!customerPhone && !HEADER_NOISE_RE.test(line)) {
      const barePhone = line.match(/\b([6-9]\d{9})\b/);
      if (barePhone && !SHOP_PHONES.has(barePhone[1])) {
        customerPhone = barePhone[1];
      }
    }

    // End customer address collection when structural labels begin
    if (inCustomerBlock) {
      if (
        /^(?:Bill|Invoice|Inv|Payment|Pay\s*Mode|Mode|Ref|Txn|UTR|Chq|Cheque|Amount|Received|Balance|Net|Total|Narration|Remarks|Notes|S\.?No|Sl\.?\s*No|Date|No\.?\s*:)/i.test(line)
      ) {
        inCustomerBlock = false;
      } else if (!HEADER_NOISE_RE.test(line) && !phoneMatch && !/^GSTIN/i.test(line)) {
        const cleanAddr = line.replace(/\b(?:GSTIN|PAN)\s*[:\-].*$/i, '').trim();
        if (cleanAddr && cleanAddr.length >= 2 && cleanAddr !== customerName) {
          customerAddressParts.push(cleanAddr);
        }
      }
    }

    // Bill / Invoice No
    const billMatch = line.match(/(?:Against\s*Bill|Ref\.?\s*Bill|Bill\s*No\.?|Invoice\s*No\.?|Inv\.?\s*No\.?)\s*[:\-]\s*([A-Za-z0-9\-\/, ]+?)(?:\s+(?:Date|Mode|Amt|Amount|$))/i)
      || line.match(/^(?:Against\s*Bill|Ref\.?\s*Bill|Bill\s*No\.?|Invoice\s*No\.?|Inv\.?\s*No\.?)\s*[:\-]\s*([A-Za-z0-9\-\/, ]+)$/i);
    if (billMatch && billMatch[1]) {
      const bVal = billMatch[1].trim();
      if (bVal && !billNos.includes(bVal)) billNos.push(bVal);
    }

    // Tabular Bill Settlement Row: "1  UD12345  18/11/2026  15000.00  10000.00  5000.00"
    const billRowMatch = line.match(/^\d{1,3}\s+([A-Za-z0-9\-\/]{2,20})\s+\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\s+[\d.]+\s+([\d.]+)(?:\s+([\d.]+))?$/);
    if (billRowMatch) {
      if (!billNos.includes(billRowMatch[1])) billNos.push(billRowMatch[1]);
      if (amountPaid === null) amountPaid = parseNumericAmount(billRowMatch[2]);
      if (balanceAmount === null && billRowMatch[3] !== undefined) balanceAmount = parseNumericAmount(billRowMatch[3]);
    }

    // Payment Mode
    const modeMatch = line.match(/(?:Payment\s*Mode|Pay\s*Mode|Mode\s*of\s*Payment|Mode|Paid\s*By|By)\s*[:\-]\s*([A-Za-z \/]+)/i);
    if (modeMatch && !paymentModeRaw) {
      paymentModeRaw = modeMatch[1].trim();
    } else if (!paymentModeRaw && /\b(?:UPI|GPay|PhonePe|Paytm|Cheque|Chq|NEFT|RTGS|IMPS|Cash Receipt)\b/i.test(line)) {
      paymentModeRaw = line;
    }

    // Reference / Transaction / Cheque No
    if (!referenceNo) {
      const refMatch = line.match(/(?:Txn\.?\s*(?:ID|No\.?)|Transaction\s*(?:ID|No\.?)|UTR\s*(?:No\.?)?|Cheque\s*No\.?|Chq\.?\s*No\.?|DD\s*No\.?|Ref\.?\s*(?:ID|No\.?)|Reference\s*(?:ID|No\.?))\s*[:\-]\s*([A-Za-z0-9\-\/]+)/i);
      if (refMatch && !/Bill/i.test(line)) {
        referenceNo = refMatch[1].trim();
      }
    }

    // Amount Paid / Received
    const paidMatch = line.match(/(?:Amount\s*Received|Received\s*Amount|Amount\s*Paid|Paid\s*Amount|Receipt\s*Amount|Cash\s*Received|Cheque\s*Amount|Net\s*Amount|Total\s*Received|Total\s*Amount)\s*[:\-]?\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
    if (paidMatch) {
      const val = parseNumericAmount(paidMatch[1]);
      if (val && val > 0) amountPaid = val;
    } else if (amountPaid === null) {
      const genericAmtMatch = line.match(/^Amount\s*[:\-]\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
      if (genericAmtMatch) {
        const val = parseNumericAmount(genericAmtMatch[1]);
        if (val && val > 0) amountPaid = val;
      }
    }

    // Balance / Outstanding Due
    const balMatch = line.match(/(?:Outstanding\s*Balance|Balance\s*Due|Closing\s*Balance|Pending\s*Balance|Balance\s*Amount|Due\s*Amount|Balance)\s*[:\-]?\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
    if (balMatch) {
      const val = parseNumericAmount(balMatch[1]);
      if (val !== null) balanceAmount = val;
    }

    // Narration / Remarks / Notes
    if (!notes) {
      const noteMatch = line.match(/^(?:Narration|Remarks|Notes|Being)\s*[:\-]?\s*(.+)$/i);
      if (noteMatch && noteMatch[1]) {
        notes = noteMatch[1].trim();
      }
    }
  }

  // Fallback for Amount Paid from Indian Words line ("Rupees Ten Thousand Only")
  if (!amountPaid || amountPaid <= 0) {
    const wordsAmt = parseIndianWordsAmount(rawText);
    if (wordsAmt > 0) amountPaid = wordsAmt;
  }

  // Last fallback for Customer Name from filename if still blank
  if (!customerName && options.filename) {
    const base = String(options.filename)
      .replace(/\.pdf$/i, '')
      .replace(/^(?:receipt|optech|rec|voucher)[_\-\s]+/i, '')
      .replace(/[_\-]+/g, ' ')
      .trim();
    if (base && !/^\d+$/.test(base) && base.length >= 2) {
      customerName = base;
      warnings.push('Customer Name could not be read automatically; inferred from filename — please verify.');
    }
  }

  const parsedReceipt = {
    optech_receipt_no: optechReceiptNo,
    customer_name: customerName,
    customer_phone: customerPhone,
    customer_address: customerAddressParts.join(', '),
    bill_no: billNos.join(', '),
    payment_date: paymentDate || todayYmd,
    payment_mode: normalizePaymentMode(paymentModeRaw),
    reference_no: referenceNo,
    amount_paid: amountPaid || 0,
    balance_amount: balanceAmount || 0,
    notes: notes
  };

  enrichCustomerFromDb(parsedReceipt, options.userId);

  if (!parsedReceipt.customer_name) warnings.push('Customer Name was not detected — please enter it below.');
  if (!(parsedReceipt.amount_paid > 0)) warnings.push('Amount Paid was not detected — please verify before converting.');

  return {
    receipt: parsedReceipt,
    warnings
  };
}

async function processOptechReceiptPdf(buffer, options = {}) {
  const extractedText = await extractTextFromPdf(buffer);
  const parsed = parseOptechReceiptText(extractedText, options);
  return {
    ...parsed,
    documentType: 'optech_receipt',
    rawExtractedText: extractedText.slice(0, 1500)
  };
}

module.exports = {
  parseOptechReceiptText,
  processOptechReceiptPdf,
  parseIndianWordsAmount,
  normalizePaymentMode
};
