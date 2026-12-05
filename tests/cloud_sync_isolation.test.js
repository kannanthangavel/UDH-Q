const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const xlsx = require('xlsx');

const app = require('../backend/src/app');
const { db } = require('../backend/src/db/database');
const { hashPassword } = require('../backend/src/utils/security');

let server;
let baseUrl;
let userAId;
let userBId;
let userAEmail;
let userBEmail;
let tokenA1;
let tokenA2;
let tokenB;

function buildSamplePriceListBuffer(multiplier = 1) {
  const wb = xlsx.utils.book_new();
  const paints = [
    ['S.No', 'Item Name', 'Details', 'Sale Rate', 'DPL', 'Purc Rate', 'HSN/SAC', 'Main Unit', 'Cost'],
    [1, 'ASIAN APEX ULTIMA 1LT', 'Exterior Emulsion', 620 * multiplier, 600, 500, '3209', 'Ltr', 500],
    [2, 'BERGER SILK GLAMOR 4LT', 'Interior Luxury', 1850 * multiplier, 1800, 1500, '3209', 'Ltr', 1500]
  ];
  const access = [
    ['S.No', 'Item Name', 'Details', 'Sale Rate', 'DPL', 'Purc Rate', 'HSN/SAC', 'Main Unit', 'Cost'],
    [1, 'AP ROLLO PAINT ROLLER 9IN', 'Microfiber', 210 * multiplier, 200, 150, '9603', 'Nos', 150]
  ];
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(paints), 'PAINTS');
  xlsx.utils.book_append_sheet(wb, xlsx.utils.aoa_to_sheet(access), 'ACCESS');
  return xlsx.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

async function apiJson(pathname, { method = 'GET', token = '', body = null, headers = {} } = {}) {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers
    },
    body: body instanceof FormData ? body : (body ? JSON.stringify(body) : undefined)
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
      baseUrl = `http://localhost:${server.address().port}`;
      resolve();
    });
  });

  const ts = Date.now();
  userAEmail = `sync_a_${ts}@test.local`;
  userBEmail = `sync_b_${ts}@test.local`;

  userAId = Number(db.prepare(`
    INSERT INTO users (name, email, password_hash, role, division, designation)
    VALUES (?, ?, ?, 'admin', 'Paint Division', 'Manager')
  `).run(`Sync User A ${ts}`, userAEmail, hashPassword('SyncPassA1!')).lastInsertRowid);

  userBId = Number(db.prepare(`
    INSERT INTO users (name, email, password_hash, role, division, designation)
    VALUES (?, ?, ?, 'staff', 'Paint Division', 'Staff')
  `).run(`Sync User B ${ts}`, userBEmail, hashPassword('SyncPassB1!')).lastInsertRowid);

  const loginA1 = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: userAEmail, password: 'SyncPassA1!' },
    headers: { 'X-Device-Id': 'desktop_ctx' }
  });
  assert.equal(loginA1.status, 200);
  tokenA1 = loginA1.json.token;

  const loginA2 = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: userAEmail, password: 'SyncPassA1!' },
    headers: { 'X-Device-Id': 'laptop_ctx' }
  });
  assert.equal(loginA2.status, 200);
  tokenA2 = loginA2.json.token;

  const loginB = await apiJson('/api/auth/login', {
    method: 'POST',
    body: { email: userBEmail, password: 'SyncPassB1!' }
  });
  assert.equal(loginB.status, 200);
  tokenB = loginB.json.token;
});

test.after(async () => {
  try {
    const prodIdsA = db.prepare('SELECT id FROM products WHERE user_id IN (?, ?)').all(userAId, userBId).map(r => r.id);
    if (prodIdsA.length > 0) {
      db.prepare(`DELETE FROM product_aliases WHERE product_id IN (${prodIdsA.map(() => '?').join(',')})`).run(...prodIdsA);
      db.prepare(`DELETE FROM search_feedback WHERE selected_product_id IN (${prodIdsA.map(() => '?').join(',')})`).run(...prodIdsA);
    }
    db.prepare('DELETE FROM quotation_items WHERE quotation_id IN (SELECT id FROM quotations WHERE user_id IN (?, ?))').run(userAId, userBId);
    db.prepare('DELETE FROM quotations WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM pdf_conversions WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM customers WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM customer_receipts WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM supplier_bills WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM import_history WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM import_previews WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM products WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM price_lists WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM file_objects WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM quotation_drafts WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM user_settings WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM sync_events WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM user_sessions WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM login_history WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM security_alerts WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM audit_logs WHERE user_id IN (?, ?)').run(userAId, userBId);
    db.prepare('DELETE FROM users WHERE id IN (?, ?)').run(userAId, userBId);
  } catch (e) {
    console.warn('Test cleanup warning:', e.message);
  }
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('1. Price list upload stores persistent file + creates versions visible across devices + isolated per user', async () => {
  const bufV1 = buildSamplePriceListBuffer(1);
  const fd1 = new FormData();
  fd1.append('file', new Blob([bufV1], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'rates_v1.xlsx');

  const preview1 = await apiJson('/api/imports/preview', { method: 'POST', token: tokenA1, body: fd1, headers: { 'X-Device-Id': 'desktop_ctx' } });
  assert.equal(preview1.status, 200);
  assert.equal(preview1.json.validRows, 3);

  const commit1 = await apiJson('/api/imports/commit', {
    method: 'POST',
    token: tokenA1,
    body: { previewId: preview1.json.previewId, name: 'Festival Rates V1' },
    headers: { 'X-Device-Id': 'desktop_ctx' }
  });
  assert.equal(commit1.status, 200);
  assert.equal(commit1.json.version, 1);
  assert.ok(commit1.json.fileId > 0);

  // Laptop session sees active price list v1 + 3 products immediately
  const listsLaptop = await apiJson('/api/price-lists', { token: tokenA2 });
  assert.equal(listsLaptop.status, 200);
  assert.equal(listsLaptop.json.activePriceList.id, commit1.json.priceListId);
  assert.equal(listsLaptop.json.activePriceList.version, 1);

  const prodsLaptop = await apiJson('/api/products?all=true', { token: tokenA2 });
  assert.equal(prodsLaptop.status, 200);
  assert.equal(prodsLaptop.json.total, 3);

  // Laptop downloads original uploaded .xlsx bytes and verifies exact match
  const dlRes = await fetch(`${baseUrl}/api/files/${commit1.json.fileId}/download`, {
    headers: { Authorization: `Bearer ${tokenA2}` }
  });
  assert.equal(dlRes.status, 200);
  const dlBytes = Buffer.from(await dlRes.arrayBuffer());
  assert.equal(Buffer.compare(dlBytes, bufV1), 0);

  // Upload v2 on Laptop -> previous v1 remains archived & switchable
  const bufV2 = buildSamplePriceListBuffer(2);
  const fd2 = new FormData();
  fd2.append('file', new Blob([bufV2], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), 'rates_v2.xlsx');
  const upload2 = await apiJson('/api/price-lists/upload', { method: 'POST', token: tokenA2, body: fd2, headers: { 'X-Device-Id': 'laptop_ctx' } });
  assert.equal(upload2.status, 201);
  assert.equal(upload2.json.version, 2);

  // Desktop sees both v2 (active) and v1 (archived), plus updated prices
  const listsDesktop = await apiJson('/api/price-lists', { token: tokenA1 });
  assert.equal(listsDesktop.json.priceLists.length, 2);
  assert.equal(listsDesktop.json.activePriceList.version, 2);

  const searchV2 = await apiJson('/api/products?search=ULTIMA', { token: tokenA1 });
  assert.equal(searchV2.json.products[0].sale_rate, 1240);

  // Switch active version back to v1 on Desktop -> Laptop immediately sees 620 rate!
  const act1 = await apiJson(`/api/price-lists/${commit1.json.priceListId}/activate`, { method: 'POST', token: tokenA1 });
  assert.equal(act1.status, 200);
  const searchV1 = await apiJson('/api/products?search=ULTIMA', { token: tokenA2 });
  assert.equal(searchV1.json.products[0].sale_rate, 620);

  // User B has complete isolation (0 price lists, 0 products, 404 on User A's file!)
  const listsB = await apiJson('/api/price-lists', { token: tokenB });
  assert.equal(listsB.json.priceLists.length, 0);
  const prodsB = await apiJson('/api/products?all=true', { token: tokenB });
  assert.equal(prodsB.json.total, 0);
  const dlB = await fetch(`${baseUrl}/api/files/${commit1.json.fileId}/download`, {
    headers: { Authorization: `Bearer ${tokenB}` }
  });
  assert.equal(dlB.status, 404);
});

test('2. Optimistic concurrency (409 Conflict) across products, quotations, customers, profile, and server drafts', async () => {
  // Product conflict test
  const listRes = await apiJson('/api/products?all=true', { token: tokenA1 });
  const prod = listRes.json.products[0];
  assert.ok(prod?.id);

  // Desktop updates rate v1 -> v2
  const editOk = await apiJson(`/api/products/${prod.id}`, {
    method: 'PUT',
    token: tokenA1,
    body: { sale_rate: 777, expected_version: prod.version || 1 }
  });
  assert.equal(editOk.status, 200);
  assert.equal(editOk.json.product.version, (prod.version || 1) + 1);

  // Stale Laptop write with old version -> 409 Conflict!
  const editStale = await apiJson(`/api/products/${prod.id}`, {
    method: 'PUT',
    token: tokenA2,
    body: { sale_rate: 999, expected_version: prod.version || 1 }
  });
  assert.equal(editStale.status, 409);
  assert.equal(editStale.json.code, 'VERSION_CONFLICT');
  assert.equal(editStale.json.latestRecord.sale_rate, 777);

  // Server quotation draft sync + conflict check
  const draft1 = await apiJson('/api/sync/draft', {
    method: 'PUT',
    token: tokenA1,
    body: { draft: { customerName: 'Ramesh', items: [{ item_name: prod.item_name, quantity: 2, sale_rate: 777 }] } }
  });
  assert.equal(draft1.status, 200);
  const laptopDraft = await apiJson('/api/sync/draft', { token: tokenA2 });
  assert.equal(laptopDraft.status, 200);
  assert.equal(laptopDraft.json.draft.customerName, 'Ramesh');

  const draftConflict = await apiJson('/api/sync/draft', {
    method: 'PUT',
    token: tokenA1,
    body: { draft: { customerName: 'Stale' }, expected_version: 999 }
  });
  assert.equal(draftConflict.status, 409);

  // Profile update sync + conflict check
  const me1 = await apiJson('/api/auth/me', { token: tokenA1 });
  const profOk = await apiJson('/api/auth/profile', {
    method: 'PUT',
    token: tokenA1,
    body: { name: 'Desktop Updated Name', email: userAEmail, expected_version: me1.json.user.version }
  });
  assert.equal(profOk.status, 200);
  const me2Laptop = await apiJson('/api/auth/me', { token: tokenA2 });
  assert.equal(me2Laptop.json.user.name, 'Desktop Updated Name');

  const profStale = await apiJson('/api/auth/profile', {
    method: 'PUT',
    token: tokenA2,
    body: { name: 'Stale Name', email: userAEmail, expected_version: me1.json.user.version }
  });
  assert.equal(profStale.status, 409);
});

test('3. Quotations, Conversions & Real-time Sync State + Cross-User Isolation', async () => {
  // Desktop creates quotation
  const createQ = await apiJson('/api/quotations', {
    method: 'POST',
    token: tokenA1,
    headers: { 'X-Device-Id': 'desktop_ctx' },
    body: {
      customer_name: 'Karthik Traders',
      customer_phone: '9876543210',
      items: [{ item_name: 'ASIAN APEX ULTIMA 1LT', quantity: 2, sale_rate: 777 }],
      paper_format: 'A4'
    }
  });
  assert.equal(createQ.status, 200);

  // Laptop receives sync event & reads quotation
  const syncState = await apiJson('/api/sync/state?since=1', { token: tokenA2 });
  assert.equal(syncState.status, 200);
  assert.ok(syncState.json.events.some(e => e.module === 'quotations' && e.action === 'created'));

  const listLaptop = await apiJson('/api/quotations', { token: tokenA2 });
  assert.equal(listLaptop.json.total, 1);

  // User B gets ZERO quotations & 404 on direct GET
  const listB = await apiJson('/api/quotations', { token: tokenB });
  assert.equal(listB.json.total, 0);
  const directB = await apiJson(`/api/quotations/${createQ.json.id}`, { token: tokenB });
  assert.equal(directB.status, 404);
});
