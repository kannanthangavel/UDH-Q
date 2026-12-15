/**
 * UD-QM Optech Receipt PDF Parser Service
 * Parses customer payment receipt / voucher PDFs exported from Optech Billing Software
 * and converts them into structured UD-QM Customer Receipt data.
 */

const { extractTextFromPdf } = require('./optechPdfParser');
const { toYMDString, getTodayYMD } = require('../utils/dateHelper');
const { db } = require('../db/database');

const SHOP_PHONES = new Set(['9715622499', '9715722499', '8870022499']);
const HEADER_NOISE_RE = /^(?:\(ORIGINAL\)|UDHAYAM|PAINT|ELECTRICAL|41\/10|M\.?\s*R\.?\s*COMPLEX|KMR\s*COMPLEX|OLD\s*BUS\s*STAND|PERUNDURAI|ERODE|GSTIN\b|udhayamagency|RECEIPT\b|PAYMENT\s*RECEIPT\b|RECEIPT\s*VOUCHER\b|CASH\s*RECEIPT\b|BANK\s*RECEIPT\b|AUTHORISED\s*SIGNATORY|FOR\s+UDHAYAM|E\.\s*&\s*O\.?\s*E\.?|RECEIVED\s+RECEIPT|SIGNATURE\b)/i;

function parseNumericAmount(raw) {
  if (raw == null) return null;
  const cleaned = String(raw).replace(/,/g, '').replace(/[^\d.]/g, ' ').trim().split(/\s+/)[0];
  if (!cleaned) return null;
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? Math.round(num * 100) / 100 : null;
}

function parseIndianWordsAmount(text) {
  if (!text) return 0;
  const m = String(text).match(/(?:The\s+sum\s+of\s+)?(?:Rupees|Rs\.?)\s+([A-Za-z\s-]+?)\s+Only/i);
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
  if (/(neft|rtgs|imps|bank\s*transfer|online|wire)/i.test(s)) return 'Bank Transfer';
  if (/(cheque|chq|dd\b)/i.test(s)) return 'Cheque';
  if (/bank/i.test(s)) return 'Bank Transfer';
  if (/cash/i.test(s)) return 'Cash';
  return 'Cash';
}

function cleanCustomerPartyName(rawName) {
  return String(rawName || '')
    .replace(/^(?:To\.?\s*)?(?:M\/s\.?|Messrs\.?)\s*/i, '')
    .replace(/\b(?:Receipt\s*No|Voucher\s*No|Date|GSTIN|PAN|Ph|Phone|Mob|Mobile).*$/i, '')
    .trim();
}

function enrichCustomerFromDb(parsed, userId) {
  if (!userId || !parsed.customer_name) return;
  try {
    const cleanName = parsed.customer_name.trim().toLowerCase();
    const match = db.prepare(`
      SELECT name, phone, address, gstin FROM customers
      WHERE user_id = ? AND (LOWER(name) = ? OR LOWER(name) LIKE ?)
      ORDER BY CASE WHEN LOWER(name) = ? THEN 0 ELSE 1 END, id DESC
      LIMIT 1
    `).get(userId, cleanName, `%${cleanName}%`, cleanName);

    if (match) {
      if (!parsed.customer_phone && match.phone) parsed.customer_phone = match.phone;
      if (!parsed.customer_address && match.address) parsed.customer_address = match.address;
      if (!parsed.customer_gstin && match.gstin) parsed.customer_gstin = match.gstin;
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
        customer_gstin: '',
        bill_no: '',
        payment_date: todayYmd,
        payment_mode: 'Cash',
        reference_no: '',
        previous_amount: 0,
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
  let customerGstin = '';
  const customerAddressParts = [];
  const billParts = [];
  let paymentModeRawExplicit = '';
  let templateModeLine = '';
  let referenceNo = '';
  let onAccountOf = '';
  let previousAmount = null;
  let amountPaid = null;
  let balanceAmount = null;
  let standaloneBoxAmount = null;
  const noteParts = [];

  let inCustomerBlock = false;
  let inWordsBlock = false;
  let inBodyBlock = false;
  let inBillListBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const rawLine = lines[i];
    const line = rawLine.replace(/(\d),(\d{3}(?:,\d{3}|\.\d+)?\b)/g, '$1$2').trim();

    // Receipt / Voucher Number
    if (!optechReceiptNo) {
      const recMatch = line.match(/(?:Receipt\s*No\.?|Rec\.?\s*No\.?|Voucher\s*No\.?|Vch\.?\s*No\.?|Vr\.?\s*No\.?)\s*[:\-]\s*([A-Za-z0-9\-\/]+)/i)
        || line.match(/^No\.?\s*[:\-]\s*([A-Za-z0-9\-\/]+)/i);
      if (recMatch && !/GSTIN|PAN|IFSC|A\/C|Account|Phone|Bill/i.test(recMatch[0])) {
        optechReceiptNo = recMatch[1].trim();
        if (/^Receipt\s*No/i.test(line)) inCustomerBlock = false;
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
      }
    }

    // Customer GSTIN inside customer block (ignoring shop GSTIN)
    const gstinMatch = line.match(/\bGSTIN\s*[:\-]?\s*([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1})\b/i);
    if (gstinMatch && gstinMatch[1].toUpperCase() !== '33AADFU6496M1ZJ') {
      customerGstin = gstinMatch[1].toUpperCase();
      inCustomerBlock = false;
      continue;
    }

    // Customer block start ("To. M/s.EASTERN ENGINEERS" or "Received From : ...")
    if (!customerName && !inBodyBlock) {
      const partyMatch = line.match(/^(?:Received\s+with\s+thanks\s+from|Received\s+From|Party\s*Name|Party|Customer\s*Name|Customer|Client|Account|To\.?(?:\s*M\/s\.?)?|M\/s\.?)\s*[:\-]?\s*(.+)$/i);
      if (partyMatch && !/UDHAYAM\s+AGENCIES/i.test(partyMatch[1])) {
        const candidate = cleanCustomerPartyName(partyMatch[1]);
        if (candidate.length >= 2 && !HEADER_NOISE_RE.test(candidate)) {
          customerName = candidate;
          inCustomerBlock = true;
          continue;
        }
      }
    }

    // Phone number capture (ignoring shop phones)
    const phoneMatch = line.match(/(?:Ph(?:one)?|Mob(?:ile)?|Cell|Contact)\s*[:.\-]?\s*(?:\+91[\s\-]?)?([6-9]\d{9})\b/i);
    if (phoneMatch && !SHOP_PHONES.has(phoneMatch[1])) {
      customerPhone = phoneMatch[1];
      continue;
    } else if (!customerPhone && !inBodyBlock && !HEADER_NOISE_RE.test(line)) {
      const barePhone = line.match(/\b([6-9]\d{9})\b/);
      if (barePhone && !SHOP_PHONES.has(barePhone[1])) {
        customerPhone = barePhone[1];
      }
    }

    // Amount in words continuation tracking ("The sum of Rupees ... AND \n ... ONLY")
    if (/^The\s+sum\s+of\s+/i.test(rawLine)) {
      inCustomerBlock = false;
      inBodyBlock = true;
      inWordsBlock = !/\bOnly$/i.test(rawLine);
      continue;
    }
    if (inWordsBlock) {
      if (/\bOnly$/i.test(rawLine) || /^[A-Z\s-]+ONLY$/i.test(rawLine)) {
        inWordsBlock = false;
      }
      continue;
    }

    // Customer address collection before body begins
    if (inCustomerBlock) {
      if (
        /^(?:By\s+(?:Cheque|Cash|UPI|NEFT|RTGS|Bank)|On\s+Account|Pre\.?\s*Amt|Rcvd\.?\s*Amt|Bal\.?\s*Amt|Rs\.?\s*[\d,.]+|₹|Bill|Invoice|Inv|Payment|Pay\s*Mode|Mode|Ref|Txn|UTR|Chq|Cheque|Amount|Received|Balance|Net|Total|Narration|Remarks|Notes|S\.?No|Sl\.?\s*No|Receipt\s*No|Date|GSTIN)/i.test(line)
      ) {
        inCustomerBlock = false;
      } else if (!HEADER_NOISE_RE.test(line)) {
        const cleanAddr = line.replace(/\b(?:GSTIN|PAN|Date|Receipt\s*No)\s*[:\-].*$/i, '').trim();
        if (cleanAddr && cleanAddr.length >= 2 && cleanAddr !== customerName) {
          customerAddressParts.push(cleanAddr);
          continue;
        }
      }
    }

    // Stop body capture on footer/ledger summary lines
    if (/^(?:Pre\.?\s*Amt|Rcvd\.?\s*Amt|Bal\.?\s*Amt|Received\s+Receipt|For\s+UDHAYAM|Signature\b)/i.test(line)) {
      inBodyBlock = false;
      inBillListBlock = false;
    }

    // Optech "Pre Amt: 208615.00 Rcvd Amt: 98393.00 Bal Amt: 110222.00"
    const preAmtMatch = line.match(/\bPre\.?\s*Amt\.?\s*[:\-]\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
    if (preAmtMatch) {
      const val = parseNumericAmount(preAmtMatch[1]);
      if (val !== null) previousAmount = val;
    }
    const rcvdAmtMatch = line.match(/\bRcvd\.?\s*Amt\.?\s*[:\-]\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
    if (rcvdAmtMatch) {
      const val = parseNumericAmount(rcvdAmtMatch[1]);
      if (val !== null && val > 0) amountPaid = val;
    }
    const balAmtMatch = line.match(/\bBal\.?\s*Amt\.?\s*[:\-]\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
    if (balAmtMatch) {
      const val = parseNumericAmount(balAmtMatch[1]);
      if (val !== null) balanceAmount = val;
    }
    if (preAmtMatch || rcvdAmtMatch || balAmtMatch) {
      continue;
    }

    // Optech "By Cheque On Account of : INDIAN BANK, PERUNDURAI"
    const byOnAcctMatch = line.match(/^By\s+([A-Za-z \/]+?)\s+On\s+Account\s+of\s*[:\-]\s*(.+)$/i);
    if (byOnAcctMatch) {
      templateModeLine = byOnAcctMatch[1].trim();
      onAccountOf = byOnAcctMatch[2].trim();
      if (!referenceNo && onAccountOf) referenceNo = onAccountOf;
      inBodyBlock = true;
      continue;
    }

    const onAcctOnlyMatch = line.match(/^On\s+Account\s+of\s*[:\-]\s*(.+)$/i);
    if (onAcctOnlyMatch && onAcctOnlyMatch[1]) {
      onAccountOf = onAcctOnlyMatch[1].trim();
      if (!referenceNo) referenceNo = onAccountOf;
      inBodyBlock = true;
      continue;
    }

    // Standalone boxed Optech amount: "Rs.98,393.00"
    const standaloneRsMatch = line.match(/^(?:Rs\.?|₹|INR)\s*([\d.]+)$/i);
    if (standaloneRsMatch) {
      const val = parseNumericAmount(standaloneRsMatch[1]);
      if (val && val > 0) standaloneBoxAmount = val;
      inBodyBlock = true;
      continue;
    }

    // Explicit Bill / Invoice No label
    const billMatch = rawLine.match(/(?:Against\s*Bill|Ref\.?\s*Bill|Bill\s*No\.?|Invoice\s*No\.?|Inv\.?\s*No\.?)\s*[:\-]\s*([A-Za-z0-9\-\/, .]+?)(?:\s+(?:Date|Mode|Amt|Amount|$))/i)
      || rawLine.match(/^(?:Against\s*Bill|Ref\.?\s*Bill|Bill\s*No\.?|Invoice\s*No\.?|Inv\.?\s*No\.?)\s*[:\-]\s*([A-Za-z0-9\-\/, .]+)$/i);
    if (billMatch && billMatch[1]) {
      const bVal = billMatch[1].trim();
      if (bVal && !billParts.includes(bVal)) billParts.push(bVal);
      inBodyBlock = true;
      continue;
    }

    // Optech compact multi-bill list ("B.34864, 34869, 34962, ..." and wrapped numeric continuation lines)
    if (inBodyBlock && (/^B\.\s*\d+/i.test(rawLine) || (inBillListBlock && /^\d[\d,\s\-A-Za-z\/]{3,}$/.test(rawLine) && !/[=()]/.test(rawLine)))) {
      inBillListBlock = true;
      const cleanedBills = rawLine.replace(/,?\s*$/, '').trim();
      if (cleanedBills) billParts.push(cleanedBills);
      continue;
    }
    inBillListBlock = false;

    // Tabular Bill Settlement Row: "1  UD12345  18/11/2026  15000.00  10000.00  5000.00"
    const billRowMatch = line.match(/^\d{1,3}\s+([A-Za-z0-9\-\/]{2,20})\s+\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4}\s+[\d.]+\s+([\d.]+)(?:\s+([\d.]+))?$/);
    if (billRowMatch) {
      if (!billParts.includes(billRowMatch[1])) billParts.push(billRowMatch[1]);
      if (amountPaid === null) amountPaid = parseNumericAmount(billRowMatch[2]);
      if (balanceAmount === null && billRowMatch[3] !== undefined) balanceAmount = parseNumericAmount(billRowMatch[3]);
      continue;
    }

    // Payment Mode (explicit NEFT/RTGS/UPI/Cash overrides static Optech "By Cheque" label)
    const modeMatch = line.match(/(?:Payment\s*Mode|Pay\s*Mode|Mode\s*of\s*Payment|Mode|Paid\s*By)\s*[:\-]\s*([A-Za-z \/()]+)/i);
    if (modeMatch && !paymentModeRawExplicit) {
      paymentModeRawExplicit = modeMatch[1].trim();
      continue;
    } else if (/\b(?:NEFT|RTGS|IMPS|UPI|GPay|Google\s*Pay|PhonePe|Paytm|Cash\s*Received)\b/i.test(rawLine)) {
      paymentModeRawExplicit = rawLine;
      if (!/Payment\s*Mode|Mode/i.test(rawLine) && !HEADER_NOISE_RE.test(rawLine)) {
        noteParts.push(rawLine);
      }
      continue;
    }

    // Reference / Transaction / Cheque No
    const refMatch = line.match(/(?:Txn\.?\s*(?:ID|No\.?)|Transaction\s*(?:ID|No\.?)|UTR\s*(?:No\.?)?|Cheque\s*No\.?|Chq\.?\s*No\.?|DD\s*No\.?|Ref\.?\s*(?:ID|No\.?)|Reference\s*(?:ID|No\.?))\s*[:\-]\s*([A-Za-z0-9\-\/]+)/i);
    if (refMatch && !/Bill/i.test(line)) {
      referenceNo = refMatch[1].trim();
      continue;
    }

    // Amount Paid / Received (labeled)
    const paidMatch = line.match(/(?:Amount\s*Received|Received\s*Amount|Amount\s*Paid|Paid\s*Amount|Receipt\s*Amount|Cash\s*Received|Cheque\s*Amount|Net\s*Amount|Total\s*Received|Total\s*Amount)\s*[:\-]?\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
    if (paidMatch) {
      const val = parseNumericAmount(paidMatch[1]);
      if (val && val > 0) amountPaid = val;
      continue;
    } else if (amountPaid === null) {
      const genericAmtMatch = line.match(/^Amount\s*[:\-]\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
      if (genericAmtMatch) {
        const val = parseNumericAmount(genericAmtMatch[1]);
        if (val && val > 0) amountPaid = val;
        continue;
      }
    }

    // Balance / Outstanding Due (labeled)
    const balMatch = line.match(/(?:Outstanding\s*Balance|Balance\s*Due|Closing\s*Balance|Pending\s*Balance|Balance\s*Amount|Due\s*Amount|Balance)\s*[:\-]?\s*(?:Rs\.?|₹|INR)?\s*([\d.]+)/i);
    if (balMatch) {
      const val = parseNumericAmount(balMatch[1]);
      if (val !== null) balanceAmount = val;
      continue;
    }

    // Explicit Narration / Remarks / Notes label
    const noteMatch = rawLine.match(/^(?:Narration|Remarks|Notes|Being)\s*[:\-]?\s*(.+)$/i);
    if (noteMatch && noteMatch[1]) {
      noteParts.push(noteMatch[1].trim());
      continue;
    }

    // Capture free-form body remarks / return adjustments like "(Rs:99774 LES S/R NO:494 Rs:1381=Rs:98393)"
    if (inBodyBlock && !HEADER_NOISE_RE.test(rawLine) && !/^Receipt\s*No|^Date\b|^GSTIN\b/i.test(rawLine)) {
      noteParts.push(rawLine);
    }
  }

  if ((!amountPaid || amountPaid <= 0) && standaloneBoxAmount > 0) {
    amountPaid = standaloneBoxAmount;
  }

  // Fallback for Amount Paid from Indian Words line
  if (!amountPaid || amountPaid <= 0) {
    const wordsAmt = parseIndianWordsAmount(rawText);
    if (wordsAmt > 0) amountPaid = wordsAmt;
  }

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

  const effectiveModeSource = paymentModeRawExplicit || templateModeLine;
  const dedupedNotes = [...new Set(noteParts.filter(Boolean))].join(' | ');
  const combinedBills = billParts
    .map(b => b.replace(/,?\s*$/, '').trim())
    .filter(Boolean)
    .join(', ');

  const parsedReceipt = {
    optech_receipt_no: optechReceiptNo,
    customer_name: customerName,
    customer_phone: customerPhone,
    customer_address: customerAddressParts.join(', '),
    customer_gstin: customerGstin,
    bill_no: combinedBills,
    payment_date: paymentDate || todayYmd,
    payment_mode: normalizePaymentMode(effectiveModeSource),
    reference_no: referenceNo,
    previous_amount: previousAmount || 0,
    amount_paid: amountPaid || 0,
    balance_amount: balanceAmount || 0,
    notes: dedupedNotes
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
