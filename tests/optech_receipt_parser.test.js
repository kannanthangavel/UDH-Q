const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const PDFDocument = require('pdfkit');

const app = require('../backend/src/app');
const { db } = require('../backend/src/db/database');
const { hashPassword } = require('../backend/src/utils/security');
const {
  parseOptechReceiptText,
  processOptechReceiptPdf,
  parseIndianWordsAmount,
  normalizePaymentMode
} = require('../backend/src/services/optechReceiptParser');

function buildOptechReceiptPdf(lines) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ margin: 40 });
    const chunks = [];
    doc.on('data', (c) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    doc.fontSize(10).text(lines.join('\n'));
    doc.end();
  });
}

test('parseOptechReceiptText extracts real Optech Receipt #2039 with 23 multi-line bills & S/R remarks cleanly', () => {
  const realOptech2039 = `
    UDHAYAM AGENCIES
    41/10,M.R. Complex,
    Old Bus Stand Road,
    perundurai
    udhayamagency2013@gmail.com
    RECEIPT
    Receipt No : 2039
    Date : 23/11/2026
    To. M/s.AP ENGINEERS
    SIPCOT, PERUNDURAI ERODE (DT)
    Ph: 9789258666
    GSTIN : 33AGTPB7732P1ZU
    The sum of Rupees NINETY EIGHT THOUSAND THREE HUNDRED AND
    NINETY THREE ONLY
    By Cheque On Account of : INDIAN BANK, PERUNDURAI
    Rs.98,393.00
    B.34864, 34869, 34962, 35487, 35506, 35731, 35742, 35943
    36055, 36336, 36415, 36875, 36909, 37045, 37606, 37829, 38094
    38191, 38362, 38435, 38437, 38467, 38629
    (Rs:99774 LES S/R NO:494 Rs:1381=Rs:98393)
    Pre Amt: 208615.00 Rcvd Amt: 98393.00 Bal Amt: 110222.00
    Received Receipt For UDHAYAM AGENCIES
    Signature Signature
  `;

  const { receipt, warnings } = parseOptechReceiptText(realOptech2039);
  assert.equal(receipt.optech_receipt_no, '2039');
  assert.equal(receipt.payment_date, '2026-11-23');
  assert.equal(receipt.customer_name, 'AP ENGINEERS');
  assert.equal(receipt.customer_phone, '9789258666');
  assert.equal(receipt.customer_gstin, '33AGTPB7732P1ZU');
  assert.match(receipt.customer_address, /SIPCOT, PERUNDURAI/i);
  assert.equal(receipt.payment_mode, 'Cheque');
  assert.equal(receipt.reference_no, 'INDIAN BANK, PERUNDURAI');
  assert.match(receipt.bill_no, /^B\.34864,.*38629$/);
  assert.equal(receipt.bill_no.split(',').length, 23);
  assert.match(receipt.notes, /LES S\/R NO:494/i);
  assert.ok(!/NINETY THREE ONLY/i.test(receipt.notes), 'Amount in words line must not leak into notes');
  assert.equal(receipt.previous_amount, 208615);
  assert.equal(receipt.amount_paid, 98393);
  assert.equal(receipt.balance_amount, 110222);
  assert.equal(warnings.length, 0);
});

test('parseOptechReceiptText extracts real Optech Receipt #2252 (EASTERN ENGINEERS, NEFT, Pre/Rcvd/Bal Amt)', () => {
  const realOptech2252 = `
    UDHAYAM AGENCIES
    41/10,M.R. Complex,
    Old Bus Stand Road,
    perundurai
    udhayamagency2013@gmail.com
    RECEIPT
    Receipt No : 2252
    Date : 14/12/2026
    To. M/s.EASTERN ENGINEERS
    SF NO 418,KARUKKANKATTUR PIRIVU KOVAI MA
    Ph: 9994511808
    GSTIN : 33BLRPS4392G3ZI
    The sum of Rupees ONE LAKH FIFTY THOUSAND ONLY
    By Cheque On Account of : INDIAN BANK, PERUNDURAI
    Rs.1,50,000.00
    NEFT RECEIVED
    Pre Amt: 279092.00 Rcvd Amt: 150000.00 Bal Amt: 129092.00
    Received Receipt For UDHAYAM AGENCIES
    Signature Signature
  `;

  const { receipt, warnings } = parseOptechReceiptText(realOptech2252);
  assert.equal(receipt.optech_receipt_no, '2252');
  assert.equal(receipt.payment_date, '2026-12-14');
  assert.equal(receipt.customer_name, 'EASTERN ENGINEERS');
  assert.equal(receipt.customer_phone, '9994511808');
  assert.equal(receipt.customer_gstin, '33BLRPS4392G3ZI');
  assert.match(receipt.customer_address, /KARUKKANKATTUR PIRIVU/i);
  assert.equal(receipt.payment_mode, 'Bank Transfer');
  assert.equal(receipt.reference_no, 'INDIAN BANK, PERUNDURAI');
  assert.equal(receipt.previous_amount, 279092);
  assert.equal(receipt.amount_paid, 150000);
  assert.equal(receipt.balance_amount, 129092);
  assert.match(receipt.notes, /NEFT RECEIVED/i);
  assert.equal(warnings.length, 0);
});

test('parseOptechReceiptText extracts standard Optech Receipt Voucher fields cleanly', () => {
  const sampleText = `
    (ORIGINAL)
    GSTIN: 33AADFU6496M1ZJ PAINT:9715622499
    UDHAYAM AGENCIES
    41/10, M.R. Complex, Old Bus Stand Road, Perundurai
    PAYMENT RECEIPT
    Receipt No : REC-2026-412
    Date : 14/12/2026
    Received From : MILKY MIST DAIRY FOOD PVT LTD
    Pattakaran Palayam, Perundurai
    Ph : 9842711223
    Bill No : UD12345
    Payment Mode : UPI (GPay)
    Txn ID : UPI412998877
    Amount Received : Rs. 15,000.00
    Balance Due : Rs. 3,865.00
    Remarks : Part settlement against exterior emulsion invoice
  `;

  const { receipt, warnings } = parseOptechReceiptText(sampleText);
  assert.equal(receipt.optech_receipt_no, 'REC-2026-412');
  assert.equal(receipt.payment_date, '2026-12-14');
  assert.equal(receipt.customer_name, 'MILKY MIST DAIRY FOOD PVT LTD');
  assert.equal(receipt.customer_phone, '9842711223');
  assert.match(receipt.customer_address, /Pattakaran Palayam/i);
  assert.equal(receipt.bill_no, 'UD12345');
  assert.equal(receipt.payment_mode, 'UPI');
  assert.equal(receipt.reference_no, 'UPI412998877');
  assert.equal(receipt.amount_paid, 15000);
  assert.equal(receipt.balance_amount, 3865);
  assert.match(receipt.notes, /Part settlement/i);
  assert.equal(warnings.length, 0);
});

test('parseIndianWordsAmount and normalizePaymentMode handle varied Optech formats', () => {
  assert.equal(parseIndianWordsAmount('Rupees Thirty Two Thousand Nine Hundred And Ninety Only'), 32990);
  assert.equal(normalizePaymentMode('GPay QR'), 'UPI');
  assert.equal(normalizePaymentMode('CHQ 2515646'), 'Cheque');
  assert.equal(normalizePaymentMode('NEFT / RTGS'), 'Bank Transfer');
  assert.equal(normalizePaymentMode('Cash Receipt'), 'Cash');
});

test('POST /api/receipts/upload-optech-pdf and POST /api/receipts convert Optech Receipt PDF to UD-QM Receipt PDF', async () => {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const ts = Date.now();
  const email = `rec_import_${ts}@test.local`;
  const pass = 'RecPass1!';

  const userId = Number(db.prepare(`
    INSERT INTO users (name, email, password_hash, role, division, designation)
    VALUES ('Receipt QA', ?, ?, 'admin', 'Paint Division', 'Manager')
  `).run(email, hashPassword(pass)).lastInsertRowid);

  let createdReceiptId = null;
  let storedFileId = null;
  try {
    const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: pass })
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();

    const samplePdf = await buildOptechReceiptPdf([
      'UDHAYAM AGENCIES',
      'Perundurai',
      'RECEIPT VOUCHER',
      `Voucher No : OP-${ts}`,
      'Date : 15/12/2026',
      'Received with thanks from : Sri Murugan Traders',
      'Erode Main Road, Perundurai',
      'Mob : 8870011223',
      'Against Bill : 1182',
      'Payment Mode : Cheque',
      'Cheque No : 778899',
      'Amount Received : 24,500.00',
      'Closing Balance : 1,500.00',
      'Narration : Received cheque towards Asian Paints bill'
    ]);

    // Check direct service call
    const parsedDirect = await processOptechReceiptPdf(samplePdf, { userId, filename: 'receipt.pdf' });
    assert.equal(parsedDirect.documentType, 'optech_receipt');
    assert.equal(parsedDirect.receipt.amount_paid, 24500);

    // Upload via HTTP multipart route
    const form = new FormData();
    form.append('file', new Blob([samplePdf], { type: 'application/pdf' }), `optech_rec_${ts}.pdf`);
    const uploadRes = await fetch(`${baseUrl}/api/receipts/upload-optech-pdf`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form
    });
    assert.equal(uploadRes.status, 200);
    const uploaded = await uploadRes.json();
    storedFileId = uploaded.source_file_id;
    assert.equal(uploaded.success, true);
    assert.equal(uploaded.receipt.customer_name, 'Sri Murugan Traders');
    assert.equal(uploaded.receipt.payment_mode, 'Cheque');
    assert.equal(uploaded.receipt.amount_paid, 24500);
    assert.equal(uploaded.receipt.balance_amount, 1500);

    // Save converted UD-QM receipt
    const createRes = await fetch(`${baseUrl}/api/receipts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        receipt_number: uploaded.receipt.optech_receipt_no,
        customer_name: uploaded.receipt.customer_name,
        customer_phone: uploaded.receipt.customer_phone,
        customer_address: uploaded.receipt.customer_address,
        bill_no: uploaded.receipt.bill_no,
        payment_date: uploaded.receipt.payment_date,
        payment_mode: uploaded.receipt.payment_mode,
        reference_no: uploaded.receipt.reference_no,
        amount_paid: uploaded.receipt.amount_paid,
        balance_amount: uploaded.receipt.balance_amount,
        notes: uploaded.receipt.notes,
        paper_format: 'A4'
      })
    });
    assert.equal(createRes.status, 201);
    const createdJson = await createRes.json();
    createdReceiptId = createdJson.receipt.id;
    assert.equal(createdJson.receipt.receipt_number, `OP-${ts}`);

    // Verify UD-QM PDF stream & /download/receipt link both return %PDF-
    const pdfRes = await fetch(`${baseUrl}/api/receipts/${createdReceiptId}/pdf?format=A4&download=true`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    assert.equal(pdfRes.status, 200);
    assert.match(pdfRes.headers.get('content-disposition') || '', /^attachment;/);
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.equal(pdfBuf.slice(0, 5).toString('utf8'), '%PDF-');

    const dlRes = await fetch(`${baseUrl}/download/receipt/${createdReceiptId}`);
    assert.equal(dlRes.status, 200);
    const dlBuf = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(dlBuf.slice(0, 5).toString('utf8'), '%PDF-');
  } finally {
    try {
      if (createdReceiptId) db.prepare('DELETE FROM customer_receipts WHERE id = ?').run(createdReceiptId);
      if (storedFileId) db.prepare('DELETE FROM file_objects WHERE id = ?').run(storedFileId);
      db.prepare('DELETE FROM sync_events WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM login_history WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM audit_logs WHERE user_id = ?').run(userId);
      db.prepare('DELETE FROM users WHERE id = ?').run(userId);
    } catch {}
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});
