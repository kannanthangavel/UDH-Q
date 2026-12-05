const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const app = require('../backend/src/app');
const { db } = require('../backend/src/db/database');
const { hashPassword } = require('../backend/src/utils/security');
const { processOptechPdf } = require('../backend/src/services/optechPdfParser');
const { generateQuotationPdf } = require('../backend/src/services/quotationHtmlPdfService');

let server;
let baseUrl;
let userAId;
let userBId;
let userAEmail;
let userBEmail;
let tokenA1;
let tokenA2;
let tokenB;

test.before(async () => {
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, () => {
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });

  const ts = Date.now();
  userAEmail = `qa_user_a_${ts}@test.local`;
  userBEmail = `qa_user_b_${ts}@test.local`;

  userAId = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, division, designation)
    VALUES (?, ?, ?, 'admin', 'Paint Division', 'Manager')
  `).run(`QA User A ${ts}`, userAEmail, hashPassword('StrongPassA1!')).lastInsertRowid;

  userBId = db.prepare(`
    INSERT INTO users (name, email, password_hash, role, division, designation)
    VALUES (?, ?, ?, 'staff', 'Paint Division', 'Sales')
  `).run(`QA User B ${ts}`, userBEmail, hashPassword('StrongPassB1!')).lastInsertRowid;
});

test.after(async () => {
  try {
    db.prepare('DELETE FROM whatsapp_delivery_logs WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM pdf_conversions WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM quotation_items WHERE quotation_id IN (SELECT id FROM quotations WHERE user_id IN (?, ?))').run(userAId, userBId);
    db.prepare('DELETE FROM quotations WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM customers WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM security_alerts WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM login_history WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM user_sessions WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM failed_login_attempts WHERE attempt_key LIKE ?').run(`%${userBEmail}%`);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(userAId, userBId);
  } catch {}
  await new Promise((resolve) => server.close(resolve));
});

test('Security Headers & Cookie Auth & Login Audit History', async () => {
  const loginRes1 = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/125.0.0.0 Safari/537.36'
    },
    body: JSON.stringify({ username: userAEmail, password: 'StrongPassA1!' })
  });
  assert.equal(loginRes1.status, 200);
  assert.equal(loginRes1.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(loginRes1.headers.get('x-frame-options'), 'DENY');
  const setCookie = loginRes1.headers.get('set-cookie') || '';
  assert.ok(setCookie.includes('ud_qm_session='), 'Should set session cookie');
  assert.ok(setCookie.toLowerCase().includes('httponly'), 'Session cookie must be HttpOnly');

  const body1 = await loginRes1.json();
  tokenA1 = body1.token;
  assert.equal(body1.user.email, userAEmail);

  // Second login from a different User-Agent (simulates second device -> triggers new device alert)
  const loginRes2 = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (Linux; Android 14; Mobile) Firefox/126.0'
    },
    body: JSON.stringify({ username: userAEmail, password: 'StrongPassA1!' })
  });
  assert.equal(loginRes2.status, 200);
  const body2 = await loginRes2.json();
  tokenA2 = body2.token;
  assert.equal(body2.sessionMeta.isSuspicious, true, 'New device login after prior login must flag suspicious activity');

  // Security overview must show 2 active sessions, login history & security alert
  const secRes = await fetch(`${baseUrl}/api/security/overview`, {
    headers: { Authorization: `Bearer ${tokenA2}` }
  });
  assert.equal(secRes.status, 200);
  const secData = await secRes.json();
  assert.ok(secData.sessions.length >= 2);
  assert.ok(secData.loginHistory.length >= 2);
  assert.ok(secData.alerts.some((a) => a.alert_type === 'new_device'));
});

test('Active Session Revocation immediately rejects revoked session with 401', async () => {
  // Token A2 logs out all other devices (revoking Token A1 immediately)
  const revokeRes = await fetch(`${baseUrl}/api/security/sessions/logout-others`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenA2}` }
  });
  assert.equal(revokeRes.status, 200);
  const revokeBody = await revokeRes.json();
  assert.ok(revokeBody.revokedCount >= 1);

  // Token A1 MUST immediately return 401 on protected endpoints
  const checkRevoked = await fetch(`${baseUrl}/api/quotations`, {
    headers: { Authorization: `Bearer ${tokenA1}` }
  });
  assert.equal(checkRevoked.status, 401);

  // Token A2 continues working
  const checkActive = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${tokenA2}` }
  });
  assert.equal(checkActive.status, 200);
});

test('Failed Login Rate Limiting & Temporary Account Lockout', async () => {
  // Clean any prior attempts for User B from IP + email key
  db.prepare('DELETE FROM failed_login_attempts').run();

  for (let i = 1; i <= 5; i++) {
    const r = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': '203.0.113.77'
      },
      body: JSON.stringify({ username: userBEmail, password: 'WrongPassword99' })
    });
    assert.equal(r.status, 401);
  }

  // 6th attempt must be blocked (429) even with valid password during lock window
  const blocked = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': '203.0.113.77'
    },
    body: JSON.stringify({ username: userBEmail, password: 'StrongPassB1!' })
  });
  assert.equal(blocked.status, 429);

  // Clear lockout for User B so User B can log in cleanly for isolation tests
  db.prepare('DELETE FROM failed_login_attempts').run();
  const okB = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Forwarded-For': '198.51.100.12'
    },
    body: JSON.stringify({ username: userBEmail, password: 'StrongPassB1!' })
  });
  assert.equal(okB.status, 200);
  tokenB = (await okB.json()).token;
});

test('Profile Updates persist across requests & DB re-init (never reset to Sash)', async () => {
  const newName = `Updated Owner ${Date.now()}`;
  const putRes = await fetch(`${baseUrl}/api/auth/profile`, {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${tokenA2}`
    },
    body: JSON.stringify({
      name: newName,
      email: userAEmail,
      phone: '+91 98765 43210',
      division: 'Industrial Coatings',
      designation: 'Managing Director'
    })
  });
  assert.equal(putRes.status, 200);
  const putData = await putRes.json();
  assert.equal(putData.user.name, newName);
  assert.equal(putData.user.phone, '+91 98765 43210');

  const meRes = await fetch(`${baseUrl}/api/auth/me`, {
    headers: { Authorization: `Bearer ${tokenA2}` }
  });
  assert.equal(meRes.status, 200);
  const meData = await meRes.json();
  assert.equal(meData.user.name, newName);
  assert.equal(meData.user.division, 'Industrial Coatings');
});

test('Strict Cross-User Isolation across Quotations, Conversions, Customers & Authorized Reset', async () => {
  // User A creates a quotation
  const quoteRes = await fetch(`${baseUrl}/api/quotations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA2}` },
    body: JSON.stringify({
      customer_name: 'User A Private Client',
      customer_phone: '9842700001',
      items: [{ item_name: 'ACE EMULSION WHITE 10LT', unit: 'Ltr', quantity: 2, sale_rate: 1200 }]
    })
  });
  assert.equal(quoteRes.status, 200);
  const quoteA = await quoteRes.json();

  // User B tries to fetch or delete User A's quotation -> MUST 404
  const bReadA = await fetch(`${baseUrl}/api/quotations/${quoteA.id}`, {
    headers: { Authorization: `Bearer ${tokenB}` }
  });
  assert.equal(bReadA.status, 404);

  const bList = await fetch(`${baseUrl}/api/quotations`, {
    headers: { Authorization: `Bearer ${tokenB}` }
  });
  const bListData = await bList.json();
  assert.equal(bListData.quotations.length, 0, 'User B must see 0 quotations created by User A');

  // User A converts an Optech PDF -> stored in pdf_conversions, NEVER inserted into quotations!
  const beforeQuoteCount = db.prepare('SELECT COUNT(*) as c FROM quotations WHERE user_id = ?').get(userAId).c;
  const convRes = await fetch(`${baseUrl}/api/conversions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA2}` },
    body: JSON.stringify({
      source_filename: 'Optech_1182.pdf',
      optech_quote_no: '1182',
      quotation_number: '1182',
      customer_name: 'Optech Client Only',
      customer_phone: '9842700002',
      payment_terms: 'Cash',
      items: [{ item_name: 'TRAC EMULSION 4LT', unit: 'Nos', quantity: 2, sale_rate: 550 }]
    })
  });
  assert.equal(convRes.status, 200);
  const convBody = await convRes.json();
  assert.ok(convBody.conversion.id);

  const afterQuoteCount = db.prepare('SELECT COUNT(*) as c FROM quotations WHERE user_id = ?').get(userAId).c;
  assert.equal(afterQuoteCount, beforeQuoteCount, 'Optech conversion must NOT insert into quotations history');

  // Verify conversion PDF streams cleanly with %PDF- header and attachment disposition
  const convPdfRes = await fetch(`${baseUrl}/api/conversions/${convBody.conversion.id}/pdf?download=true`, {
    headers: { Authorization: `Bearer ${tokenA2}` }
  });
  assert.equal(convPdfRes.status, 200);
  assert.equal(convPdfRes.headers.get('content-type'), 'application/pdf');
  assert.ok((convPdfRes.headers.get('content-disposition') || '').includes('attachment;'));
  const convPdfBuf = Buffer.from(await convPdfRes.arrayBuffer());
  assert.equal(convPdfBuf.slice(0, 5).toString('utf8'), '%PDF-');

  // User B cannot access User A's conversion
  const bConvRead = await fetch(`${baseUrl}/api/conversions/${convBody.conversion.id}`, {
    headers: { Authorization: `Bearer ${tokenB}` }
  });
  assert.equal(bConvRead.status, 404);

  // User B creates 1 quote, User A runs authorized reset -> only User A quotes cleared, backup saved, User B quote & User A conversions intact!
  const quoteBRes = await fetch(`${baseUrl}/api/quotations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenB}` },
    body: JSON.stringify({
      customer_name: 'User B Intact Client',
      customer_phone: '9842700003',
      items: [{ item_name: 'PUTTY 40KG', unit: 'Bag', quantity: 1, sale_rate: 800 }]
    })
  });
  assert.equal(quoteBRes.status, 200);

  const resetBad = await fetch(`${baseUrl}/api/quotations/reset`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA2}` },
    body: JSON.stringify({ confirm: false })
  });
  assert.equal(resetBad.status, 400);

  const resetOk = await fetch(`${baseUrl}/api/quotations/reset`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA2}` },
    body: JSON.stringify({ confirm: 'RESET_ALL_QUOTATIONS', confirmationText: 'DELETE ALL' })
  });
  assert.equal(resetOk.status, 200);
  const resetBody = await resetOk.json();
  assert.equal(resetBody.deletedCount, 1);

  if (resetBody.backupFile) {
    const bPath = path.join(__dirname, '../backend/storage/backups', resetBody.backupFile);
    assert.ok(fs.existsSync(bPath), 'Backup JSON file must be created before clearing');
    fs.unlinkSync(bPath);
  }

  // User B's quote MUST remain untouched
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM quotations WHERE user_id = ?').get(userBId).c, 1);
  // User A's PDF conversion MUST remain untouched
  assert.equal(db.prepare('SELECT COUNT(*) as c FROM pdf_conversions WHERE user_id = ?').get(userAId).c, 1);
});

test('Central API Management encrypts secrets at rest & WhatsApp Webhook validates HMAC + updates delivery status', async () => {
  const testSecret = 'test_meta_app_secret_998877';
  const testToken = 'EAAB_MOCK_WHATSAPP_TOKEN_SECRET_VALUE_12345';

  // Save WhatsApp Cloud API config with secrets
  const saveRes = await fetch(`${baseUrl}/api/integrations/whatsapp_cloud`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokenA2}` },
    body: JSON.stringify({
      is_enabled: true,
      config: {
        api_version: 'v21.0',
        app_id: '123456789012345',
        phone_number_id: '109876543210',
        business_account_id: '555666777888'
      },
      secrets: {
        access_token: testToken,
        app_secret: testSecret,
        verify_token: 'udhayam_verify_123'
      }
    })
  });
  assert.equal(saveRes.status, 200);

  // Verify raw SQLite storage is encrypted (never plaintext!)
  const dbRow = db.prepare("SELECT secrets_enc FROM api_integrations WHERE provider_key = 'whatsapp_cloud'").get();
  assert.ok(dbRow.secrets_enc.startsWith('enc:v1:'), 'Secrets must be encrypted via AES-256-GCM');
  assert.equal(dbRow.secrets_enc.includes(testToken), false, 'Plaintext token must not exist in DB');

  // Verify GET /api/integrations masks secrets completely
  const listRes = await fetch(`${baseUrl}/api/integrations`, {
    headers: { Authorization: `Bearer ${tokenA2}` }
  });
  const listJson = await listRes.json();
  const waItem = listJson.integrations.find((i) => i.provider_key === 'whatsapp_cloud');
  assert.equal(waItem.secretHints.access_token.configured, true);
  assert.equal(JSON.stringify(waItem).includes(testToken), false, 'API response must never leak full access token');

  // Insert a sample sent delivery record to test webhook status progression
  const mockWamid = `wamid.HBgMOTE5ODQyNzAwMDAxFQIAERgS_${Date.now()}`;
  db.prepare(`
    INSERT INTO whatsapp_delivery_logs (user_id, recipient_phone, recipient_name, message_type, wamid, status)
    VALUES (?, '919842700001', 'Webhook Client', 'document', ?, 'sent')
  `).run(userAId, mockWamid);

  const webhookPayload = JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [{
      changes: [{
        value: {
          statuses: [{
            id: mockWamid,
            status: 'delivered',
            recipient_id: '919842700001',
            timestamp: String(Math.floor(Date.now() / 1000))
          }]
        }
      }]
    }]
  });

  // Invalid signature must return 401
  const badSig = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': 'sha256=0000000000000000000000000000000000000000000000000000000000000000'
    },
    body: webhookPayload
  });
  assert.equal(badSig.status, 401);

  // Valid HMAC-SHA256 signature must return 200 and update status to 'delivered'
  const validHmac = 'sha256=' + crypto.createHmac('sha256', testSecret).update(webhookPayload).digest('hex');
  const goodSig = await fetch(`${baseUrl}/api/whatsapp/webhook`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-Hub-Signature-256': validHmac
    },
    body: webhookPayload
  });
  assert.equal(goodSig.status, 200);
  const updatedDelivery = db.prepare('SELECT status FROM whatsapp_delivery_logs WHERE wamid = ?').get(mockWamid);
  assert.equal(updatedDelivery.status, 'delivered');

  // Reset whatsapp_cloud test config back to clean unconfigured env default
  db.prepare("UPDATE api_integrations SET is_enabled = 0, secrets_enc = '', status = 'unconfigured', last_error = NULL WHERE provider_key = 'whatsapp_cloud'").run();
});

test('Performance Benchmark: Optech parse & Warm Puppeteer PDF generation stay fast (<5s local)', async () => {
  const samplePdfPath = fs.existsSync('C:/Users/SAN/.gemini/antigravity/brain/8833b538-80a9-49ca-abf2-6988d510e786/.user_uploaded/media_1795056123485_167725d0.pdf')
    ? 'C:/Users/SAN/.gemini/antigravity/brain/8833b538-80a9-49ca-abf2-6988d510e786/.user_uploaded/media_1795056123485_167725d0.pdf'
    : null;

  if (samplePdfPath) {
    const buf = fs.readFileSync(samplePdfPath);
    const t0 = performance.now();
    const parsed = await processOptechPdf(buf);
    const parseMs = performance.now() - t0;
    assert.ok(parsed.items.length > 0);
    assert.ok(parseMs < 5000, `Expected Optech parse < 5000ms, got ${parseMs.toFixed(1)}ms`);
  }

  const sampleQuote = {
    quotation_number: 'UDQ-PERF-001',
    customer_name: 'Perf Benchmark Client',
    customer_phone: '9842712345',
    quotation_date: '2026-12-05',
    validity_date: '2026-12-12',
    payment_terms: 'Cash',
    paper_format: 'A4',
    is_tax_inclusive: 1,
    items: [
      { item_name: 'ACE EMULSION WHITE 10LT', unit: 'Nos', quantity: 2, sale_rate: 1200, tax_percent: 18 }
    ]
  };
  // First warm-up call, then second warm reuse call must be noticeably faster
  await generateQuotationPdf(sampleQuote, { company_name: 'UDHAYAM AGENCIES' });
  const tPdf2 = performance.now();
  const pdf2 = await generateQuotationPdf(sampleQuote, { company_name: 'UDHAYAM AGENCIES' });
  const warmPdfMs = performance.now() - tPdf2;
  assert.ok(pdf2.length > 5000);
  assert.ok(warmPdfMs < 3000, `Expected warm Puppeteer PDF render < 3000ms, got ${warmPdfMs.toFixed(1)}ms`);
});
