const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');

const app = require('../backend/src/app');
const { db } = require('../backend/src/db/database');
const { hashPassword } = require('../backend/src/utils/security');
const { getTodayYMD, addDaysYMD, computeValidityDays, syncValidityTextInTerms } = require('../backend/src/utils/dateHelper');
const { generateQuotationPdf } = require('../backend/src/services/quotationHtmlPdfService');
const { extractTextFromPdf } = require('../backend/src/services/optechPdfParser');

let server;
let baseUrl;
let userId;
let token;
let userEmail;

async function apiReq(pathname, { method = 'GET', body = null } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, headers: res.headers, json, text };
}

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });

  const ts = Date.now();
  userEmail = `val_qa_${ts}@test.local`;
  userId = Number(db.prepare(`
    INSERT INTO users (name, email, password_hash, role, division, designation)
    VALUES (?, ?, ?, 'staff', 'Paint Division', 'Tester')
  `).run('Validity QA', userEmail, hashPassword('ValidPass1!')).lastInsertRowid);

  const loginRes = await apiReq('/api/auth/login', {
    method: 'POST',
    body: { email: userEmail, password: 'ValidPass1!' }
  });
  assert.equal(loginRes.status, 200);
  token = loginRes.json.token;
});

test.after(async () => {
  try {
    db.prepare('DELETE FROM quotation_items WHERE quotation_id IN (SELECT id FROM quotations WHERE user_id = ?)').run(userId);
    db.prepare('DELETE FROM quotations WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM pdf_conversions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM customers WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM user_settings WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM sync_events WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM user_sessions WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM login_history WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM security_alerts WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM audit_logs WHERE user_id = ?').run(userId);
    db.prepare('DELETE FROM users WHERE id = ?').run(userId);
  } catch {}
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('1. syncValidityTextInTerms and computeValidityDays handle 7, 15, 30 days accurately without timezone drift', () => {
  const days7 = computeValidityDays('2026-12-07', '2026-12-14', 15);
  assert.equal(days7, 7);

  const days30 = computeValidityDays('2026-12-07', '2027-01-06', 7);
  assert.equal(days30, 30);

  const synced7 = syncValidityTextInTerms('1. Quotation valid for 15 days from date of issue.\n2. Goods once sold...', 7);
  assert.match(synced7, /1\. Quotation valid for 7 days from date of issue\./);

  const synced30 = syncValidityTextInTerms(synced7, 30);
  assert.match(synced30, /1\. Quotation valid for 30 days from date of issue\./);
});

test('2. Rejects past quotation dates and validity dates earlier than quotation_date or today on quotations and conversions', async () => {
  const today = getTodayYMD();
  const yesterday = addDaysYMD(today, -1);
  const lastMonth = addDaysYMD(today, -32);
  const plus7 = addDaysYMD(today, 7);
  const plus10 = addDaysYMD(today, 10);

  // Past quotation_date rejected on POST /api/quotations
  const pastQuoteRes = await apiReq('/api/quotations', {
    method: 'POST',
    body: {
      customer_name: 'Past Date Client',
      customer_phone: '9876543210',
      quotation_date: lastMonth,
      validity_date: plus7,
      items: [{ item_name: 'ITEM 1', quantity: 1, sale_rate: 100 }]
    }
  });
  assert.equal(pastQuoteRes.status, 400);

  // Past validity_date rejected on POST /api/quotations
  const pastValidRes = await apiReq('/api/quotations', {
    method: 'POST',
    body: {
      customer_name: 'Past Valid Client',
      customer_phone: '9876543210',
      quotation_date: today,
      validity_date: yesterday,
      items: [{ item_name: 'ITEM 1', quantity: 1, sale_rate: 100 }]
    }
  });
  assert.equal(pastValidRes.status, 400);

  // validity_date earlier than future quotation_date rejected on POST /api/quotations
  const beforeQuoteRes = await apiReq('/api/quotations', {
    method: 'POST',
    body: {
      customer_name: 'Before Quote Client',
      customer_phone: '9876543210',
      quotation_date: plus10,
      validity_date: plus7,
      items: [{ item_name: 'ITEM 1', quantity: 1, sale_rate: 100 }]
    }
  });
  assert.equal(beforeQuoteRes.status, 400);

  // Past validity_date rejected on POST /api/conversions
  const pastConvRes = await apiReq('/api/conversions', {
    method: 'POST',
    body: {
      customer_name: 'Past Conv Client',
      customer_phone: '9876543210',
      quotation_date: today,
      validity_date: yesterday,
      items: [{ item_name: 'ITEM 1', quantity: 1, sale_rate: 100 }]
    }
  });
  assert.equal(pastConvRes.status, 400);
});

test('3. User profile default_validity_days (7 days) and manual 30-day override dynamically update PDF Terms & Conditions', async () => {
  // Set user preference default_validity_days = 7
  const prefRes = await apiReq('/api/settings/preferences', {
    method: 'POST',
    body: { default_validity_days: '7' }
  });
  assert.equal(prefRes.status, 200);

  const today = getTodayYMD();
  const plus30 = addDaysYMD(today, 30);

  // Conversion without explicit validity_date defaults to profile 7 days and renders "7 days" in Terms (not 15!)
  const conv7Res = await apiReq('/api/conversions', {
    method: 'POST',
    body: {
      customer_name: 'Default Seven Client',
      customer_phone: '9876543210',
      quotation_date: today,
      items: [{ item_name: 'AP PAINT 1L', quantity: 1, sale_rate: 500 }]
    }
  });
  assert.equal(conv7Res.status, 200);
  assert.equal(conv7Res.json.conversion.validity_days, 7);
  assert.equal(conv7Res.json.conversion.valid_until, addDaysYMD(today, 7));

  const pdf7Res = await fetch(`${baseUrl}/api/conversions/${conv7Res.json.conversion.id}/pdf`, {
    headers: { Authorization: `Bearer ${token}` }
  });
  assert.equal(pdf7Res.status, 200);
  const txt7 = await extractTextFromPdf(Buffer.from(await pdf7Res.arrayBuffer()));
  assert.ok(txt7.includes('1. Quotation valid for 7 days from date of issue.'), 'PDF Terms must show 7 days matching profile default');

  // Direct PDF generation when validity_date is 30 days ahead dynamically updates Terms even if raw notes still said 15 days
  const buf30 = await generateQuotationPdf({
    quotation_number: 'UDQ-2026-VAL30',
    quotation_date: today,
    validity_date: plus30,
    customer_name: 'Thirty Day Client',
    customer_phone: '9876543210',
    payment_terms: 'Cash',
    notes: '1. Quotation valid for 15 days from date of issue.\n2. Goods once sold will not be taken back.',
    items: [{ item_name: 'AP PAINT 20L', quantity: 1, sale_rate: 4500, tax_percent: 18, line_total: 4500 }]
  }, { default_validity_days: '7' });
  const txt30 = await extractTextFromPdf(buf30);
  assert.ok(txt30.includes('1. Quotation valid for 30 days from date of issue.'), 'PDF Terms must dynamically show 30 days when validity_date is +30 days');
});
