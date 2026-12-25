/**
 * UD-QM Optech Statement / Account Ledger PDF Parser Service
 * Parses multi-page customer ledger / statement PDFs exported from Optech Billing Software
 * into structured UD-QM Statement data.
 */

const { extractTextFromPdf } = require('./optechPdfParser');
const { toYMDString, formatToDMY, getTodayYMD } = require('../utils/dateHelper');
const { db } = require('../db/database');

const SHOP_PHONES = new Set(['9715622499', '9715722499', '8870022499']);

function round2(val) {
  return Math.round((Number(val) || 0) * 100) / 100;
}

function parseAmount(raw) {
  if (raw == null) return 0;
  const cleaned = String(raw).replace(/,/g, '').replace(/[^\d.\-]/g, '');
  if (!cleaned) return 0;
  const num = parseFloat(cleaned);
  return Number.isFinite(num) ? round2(num) : 0;
}

function normalizeDateToken(raw) {
  if (!raw) return '';
  let dStr = String(raw).trim().replace(/\./g, '/');
  if (/^\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2}$/.test(dStr)) {
    const parts = dStr.split(/[\/\-]/);
    dStr = `${parts[0]}/${parts[1]}/20${parts[2]}`;
  }
  return toYMDString(dStr) || '';
}

function isRuleOrBlank(line) {
  return !line || /^[=\-_*\s]{4,}$/.test(line);
}

function isHeaderNoise(line) {
  return (
    /^Ledger\s+of\s*:/i.test(line) ||
    /^Date\s+Particulars\s+Vch/i.test(line) ||
    /^Page\s+No\s*:/i.test(line) ||
    /^==+/.test(line)
  );
}

function isCreditParticulars(particulars) {
  return /^(?:Receipt|Sales\s+Return|Credit\s+Note|Payment\s+Received|Cash\s+Receipt|Bank\s+Receipt|Discount|Round\s*Off\s*\(Cr\))/i.test(
    String(particulars || '').trim()
  );
}

function isDebitParticulars(particulars) {
  return /^(?:Sales|Debit\s+Note|Opening\s+Balance|Bill|Invoice|Purchase\s+Return|Payment\s+Made|Charges|Interest)/i.test(
    String(particulars || '').trim()
  );
}

function enrichCustomerFromDb(statement, userId) {
  if (!userId || !statement.customer_name) return;
  try {
    const cleanName = statement.customer_name.trim().toLowerCase();
    const match = db.prepare(`
      SELECT name, phone, address, gstin FROM customers
      WHERE user_id = ? AND (LOWER(name) = ? OR LOWER(name) LIKE ?)
      ORDER BY CASE WHEN LOWER(name) = ? THEN 0 ELSE 1 END, id DESC
      LIMIT 1
    `).get(userId, cleanName, `%${cleanName}%`, cleanName);

    if (match) {
      if (!statement.customer_phone && match.phone) statement.customer_phone = match.phone;
      if (!statement.customer_address && match.address) statement.customer_address = match.address;
      if (!statement.customer_gstin && match.gstin) statement.customer_gstin = match.gstin;
    }
  } catch (err) {
    // Non-fatal customer lookup
  }
}

/**
 * Parse a single Optech ledger transaction line.
 * Supports:
 * - "04/04/2026 Sales                  UD619      6,490.00                25,060.00 Dr"
 * - "Sales                  UD623      1,580.00                26,640.00 Dr"
 * - "14/04/2026 Receipt                  69                    6,752.00   60,938.00 Dr"
 * - "10/12/2026 Receipt                                           90.00   16,354.00 Dr"
 * - "18/05/2026 Sales Return             118                   3,035.00   66,910.00 Dr"
 */
function parseTransactionLine(rawLine, currentDate, prevSignedBalance) {
  const line = String(rawLine || '').trim();
  if (!line || isRuleOrBlank(line) || isHeaderNoise(line)) return null;

  // Must end with a balance figure optionally followed by Dr / Cr
  const trailingMatch = line.match(
    /^(.*?)\s+(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})\s+(Dr|Cr)?\s*$/i
  );
  if (!trailingMatch) return null;

  let head = trailingMatch[1].trim();
  const balanceAbs = parseAmount(trailingMatch[2]);
  const balanceType = (trailingMatch[3] || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr';
  const signedBalance = balanceType === 'Cr' ? -balanceAbs : balanceAbs;

  // Optional leading date
  let dateYmd = currentDate || '';
  const dateLead = head.match(/^(\d{1,2}[\/.\-]\d{1,2}[\/.\-]\d{2,4})\s+(.+)$/);
  if (dateLead) {
    const parsedDate = normalizeDateToken(dateLead[1]);
    if (parsedDate) dateYmd = parsedDate;
    head = dateLead[2].trim();
  }

  // Extract transaction amount right before balance
  const amtMatch = head.match(/^(.*?)\s+(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})\s*$/);
  if (!amtMatch) return null;

  const amount = parseAmount(amtMatch[2]);
  const leftPart = amtMatch[1].trim();
  if (!leftPart || amount <= 0 && !/Opening\s+Balance/i.test(leftPart)) return null;

  // Guard against summary lines accidentally matching
  if (/^(?:Tot\.?\s*Cr|Tot\.?\s*Dr|Total\b|Opening\s+Balance|Closing\s+Balance)/i.test(leftPart)) {
    return null;
  }

  // Split particulars and optional voucher number
  let particulars = leftPart;
  let voucherNo = '';

  const vchMatch = leftPart.match(/^(Sales\s+Return|Credit\s+Note|Debit\s+Note|Purchase\s+Return|Sales|Receipt|Purchase|Payment|Journal)\b\s*(.*)$/i);
  if (vchMatch) {
    particulars = vchMatch[1].replace(/\s+/g, ' ').trim();
    const rest = (vchMatch[2] || '').trim();
    if (rest && /^[A-Za-z0-9\-\/]+$/.test(rest)) {
      voucherNo = rest;
    } else if (rest) {
      // e.g. voucher number + inline note
      const tokMatch = rest.match(/^([A-Za-z0-9\-\/]+)\s+(.+)$/);
      if (tokMatch) {
        voucherNo = tokMatch[1];
        particulars = `${particulars} ${tokMatch[2]}`;
      } else {
        voucherNo = rest;
      }
    }
  } else {
    // Generic fallback: if last token contains a digit and looks like a voucher ID
    const parts = leftPart.split(/\s+/);
    if (parts.length >= 2 && /\d/.test(parts[parts.length - 1]) && parts[parts.length - 1].length <= 16) {
      voucherNo = parts.pop();
      particulars = parts.join(' ');
    }
  }

  // Determine debit vs credit with mathematical running-balance reconciliation first
  let debit = 0;
  let credit = 0;

  if (prevSignedBalance !== null && Number.isFinite(prevSignedBalance)) {
    const delta = round2(signedBalance - prevSignedBalance);
    if (Math.abs(delta - amount) <= 0.05) {
      debit = amount;
    } else if (Math.abs(delta + amount) <= 0.05) {
      credit = amount;
    }
  }

  // Fallback to particulars classification if balance delta didn't cleanly match
  if (debit === 0 && credit === 0) {
    if (isCreditParticulars(particulars)) {
      credit = amount;
    } else if (isDebitParticulars(particulars)) {
      debit = amount;
    } else {
      debit = amount;
    }
  }

  return {
    date: dateYmd,
    date_display: dateYmd ? formatToDMY(dateYmd) : '',
    particulars,
    narration: '',
    voucher_no: voucherNo,
    debit,
    credit,
    balance: balanceAbs,
    balance_type: balanceType,
    _signed_balance: signedBalance
  };
}

function parseOptechStatementText(rawText, options = {}) {
  const warnings = [];
  const todayYmd = getTodayYMD();

  if (!rawText || !rawText.trim()) {
    warnings.push('No selectable text found inside PDF (scanned image PDFs cannot be parsed automatically).');
    return {
      statement: {
        customer_name: '',
        customer_phone: '',
        customer_address: '',
        customer_gstin: '',
        period_from: todayYmd,
        period_to: todayYmd,
        opening_balance: 0,
        opening_balance_type: 'Dr',
        total_debit: 0,
        total_credit: 0,
        closing_balance: 0,
        closing_balance_type: 'Dr',
        source_page_count: 1,
        entries: []
      },
      warnings
    };
  }

  const lines = String(rawText)
    .split(/\r?\n/)
    .map((l) => l.replace(/\u00a0/g, ' ').trim());

  let customerName = '';
  let customerPhone = '';
  let customerAddress = '';
  let customerGstin = '';
  let maxPageNo = 1;

  let openingBalance = 0;
  let openingBalanceType = 'Dr';
  let printedTotalDebit = null;
  let printedTotalCredit = null;
  let printedClosingBalance = null;
  let printedClosingType = 'Dr';

  const entries = [];
  let currentDate = '';
  let prevSignedBalance = null;
  let headerMetaCaptured = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (isRuleOrBlank(line)) continue;

    // Capture Page No
    const pageMatch = line.match(/Page\s+No\s*:\s*(\d+)/i);
    if (pageMatch) {
      const pNo = parseInt(pageMatch[1], 10);
      if (pNo > maxPageNo) maxPageNo = pNo;
    }

    // Capture Ledger party name ("Ledger of: SHEELA FOAM LTD   Page No: 1")
    const ledgerMatch = line.match(/^Ledger\s+of\s*:\s*(.+?)(?:\s+Page\s+No\s*:.*)?$/i);
    if (ledgerMatch) {
      if (!customerName) {
        customerName = ledgerMatch[1].replace(/\s+Page\s+No.*$/i, '').trim();
      }
      continue;
    }

    // Capture column header line
    if (/^Date\s+Particulars\s+Vch/i.test(line)) {
      headerMetaCaptured = true;
      continue;
    }

    // Address / Phone line appearing right under "Ledger of:" before the first column header
    if (customerName && !headerMetaCaptured && entries.length === 0) {
      const phoneMatch = line.match(/(?:Cell|Ph(?:one)?|Mob(?:ile)?|Contact)\s*[:.\-]?\s*(?:\+91[\s\-]?)?([6-9]\d{9})\b/i);
      if (phoneMatch && !SHOP_PHONES.has(phoneMatch[1])) {
        customerPhone = phoneMatch[1];
      }
      const gstMatch = line.match(/\bGSTIN\s*[:\-]?\s*([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1})\b/i);
      if (gstMatch && gstMatch[1].toUpperCase() !== '33AADFU6496M1ZJ') {
        customerGstin = gstMatch[1].toUpperCase();
      }
      const addrClean = line
        .replace(/(?:Cell|Ph(?:one)?|Mob(?:ile)?|Contact)\s*[:.\-]?\s*(?:\+91[\s\-]?)?\d{8,12}/gi, '')
        .replace(/\bGSTIN\s*[:\-]?\s*[A-Z0-9]+/gi, '')
        .replace(/,\s*,/g, ',')
        .replace(/^[\s,]+|[\s,]+$/g, '')
        .trim();
      if (addrClean && !customerAddress) {
        customerAddress = addrClean;
      } else if (addrClean && !customerAddress.includes(addrClean)) {
        customerAddress = `${customerAddress}, ${addrClean}`;
      }
      continue;
    }

    // Opening Balance ("Opening Balance :   18570.00" or "Opening Balance : 18,570.00 Dr")
    const openingMatch = line.match(/^Opening\s+Balance\s*[:\-]?\s*(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2}|\d+)\s*(Dr|Cr)?/i);
    if (openingMatch) {
      openingBalance = parseAmount(openingMatch[1]);
      openingBalanceType = (openingMatch[2] || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr';
      prevSignedBalance = openingBalanceType === 'Cr' ? -openingBalance : openingBalance;
      continue;
    }

    // Summary Totals: Tot Cr / Tot Dr / Closing Balance
    const totCrMatch = line.match(/^Tot\.?\s*Cr\s*[:\-]\s*(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})/i);
    if (totCrMatch) {
      printedTotalCredit = parseAmount(totCrMatch[1]);
      continue;
    }
    const totDrMatch = line.match(/^Tot\.?\s*Dr\s*[:\-]\s*(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2})/i);
    if (totDrMatch) {
      printedTotalDebit = parseAmount(totDrMatch[1]);
      continue;
    }
    const closingMatch = line.match(/^Closing\s+Balance\s*[:\-]?\s*(\d{1,3}(?:,\d{2,3})*\.\d{2}|\d+\.\d{2}|\d+)\s*(Dr|Cr)?/i);
    if (closingMatch) {
      printedClosingBalance = parseAmount(closingMatch[1]);
      if (closingMatch[2]) {
        printedClosingType = closingMatch[2].toUpperCase() === 'CR' ? 'Cr' : 'Dr';
      }
      continue;
    }

    // Try parsing as a transaction row
    const tx = parseTransactionLine(line, currentDate, prevSignedBalance);
    if (tx) {
      if (tx.date) currentDate = tx.date;
      prevSignedBalance = tx._signed_balance;
      delete tx._signed_balance;
      entries.push(tx);
      continue;
    }

    // Otherwise, treat as a narration continuation line (e.g. "IND-OCC A/C", "South Indian Bank")
    // including across page breaks (e.g. Page 4 Receipt 779 -> Page 5 "IND-OCC A/C")!
    if (entries.length > 0 && !isHeaderNoise(line) && !/^Total\b|^Page\s+No/i.test(line)) {
      const lastEntry = entries[entries.length - 1];
      if (!lastEntry.narration) {
        lastEntry.narration = line;
      } else if (!lastEntry.narration.includes(line)) {
        lastEntry.narration = `${lastEntry.narration} | ${line}`;
      }
    }
  }

  // Compute totals from parsed entries
  const computedDebit = round2(entries.reduce((sum, e) => sum + (Number(e.debit) || 0), 0));
  const computedCredit = round2(entries.reduce((sum, e) => sum + (Number(e.credit) || 0), 0));

  const signedOpening = openingBalanceType === 'Cr' ? -openingBalance : openingBalance;
  const computedSignedClosing = round2(signedOpening + computedDebit - computedCredit);
  const computedClosing = Math.abs(computedSignedClosing);
  const computedClosingType = computedSignedClosing < 0 ? 'Cr' : 'Dr';

  const totalDebit = computedDebit > 0 ? computedDebit : (printedTotalDebit || 0);
  const totalCredit = computedCredit > 0 ? computedCredit : (printedTotalCredit || 0);
  const closingBalance = entries.length > 0 ? computedClosing : (printedClosingBalance || openingBalance);
  const closingBalanceType = entries.length > 0 ? computedClosingType : printedClosingType;

  // Cross-check parsed totals against printed Optech totals
  if (printedTotalDebit !== null && Math.abs(computedDebit - printedTotalDebit) > 1) {
    warnings.push(
      `Parsed Debit total (₹${computedDebit.toFixed(2)}) differs from Optech printed Tot Dr (₹${printedTotalDebit.toFixed(2)}). Please verify entries.`
    );
  }
  if (printedTotalCredit !== null && Math.abs(computedCredit - printedTotalCredit) > 1) {
    warnings.push(
      `Parsed Credit total (₹${computedCredit.toFixed(2)}) differs from Optech printed Tot Cr (₹${printedTotalCredit.toFixed(2)}). Please verify entries.`
    );
  }
  if (printedClosingBalance !== null && Math.abs(closingBalance - printedClosingBalance) > 1) {
    warnings.push(
      `Parsed Closing Balance (₹${closingBalance.toFixed(2)}) differs from Optech printed Closing Balance (₹${printedClosingBalance.toFixed(2)}).`
    );
  }

  // Determine statement date period
  const datedEntries = entries.map((e) => e.date).filter(Boolean);
  const periodFrom = datedEntries.length > 0 ? datedEntries[0] : todayYmd;
  const periodTo = datedEntries.length > 0 ? datedEntries[datedEntries.length - 1] : todayYmd;

  if (!customerName && options.filename) {
    const base = String(options.filename)
      .replace(/\.pdf$/i, '')
      .replace(/^(?:statement|ledger|optech)[_\-\s]+/i, '')
      .replace(/[_\-]+/g, ' ')
      .trim();
    if (base && !/^\d+$/.test(base) && base.length >= 2) {
      customerName = base;
      warnings.push('Customer Name could not be read automatically; inferred from filename — please verify.');
    }
  }

  if (!customerName) warnings.push('Customer Name was not detected — please enter it below.');
  if (entries.length === 0) warnings.push('No ledger transaction rows were detected in this PDF.');

  const statement = {
    customer_name: customerName,
    customer_phone: customerPhone,
    customer_address: customerAddress,
    customer_gstin: customerGstin,
    period_from: periodFrom,
    period_to: periodTo,
    opening_balance: openingBalance,
    opening_balance_type: openingBalanceType,
    total_debit: totalDebit,
    total_credit: totalCredit,
    closing_balance: closingBalance,
    closing_balance_type: closingBalanceType,
    source_page_count: maxPageNo,
    entries
  };

  enrichCustomerFromDb(statement, options.userId);

  return { statement, warnings };
}

async function processOptechStatementPdf(buffer, options = {}) {
  const extractedText = await extractTextFromPdf(buffer);
  const parsed = parseOptechStatementText(extractedText, options);
  return {
    ...parsed,
    documentType: 'optech_statement',
    rawExtractedText: extractedText.slice(0, 1500)
  };
}

module.exports = {
  parseOptechStatementText,
  parseTransactionLine,
  processOptechStatementPdf
};
