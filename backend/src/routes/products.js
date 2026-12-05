const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { requireAuth, sanitizeProducts, sanitizeProduct } = require('../middleware/auth');
const { searchProductsSmart, invalidateProductCache, getActivePriceList } = require('../services/productSearchService');
const { publishSyncEvent } = require('../services/syncService');

router.use(requireAuth);

function resolveUserPriceList(userId, requestedId = null) {
  if (requestedId) {
    return db.prepare(`
      SELECT * FROM price_lists
      WHERE id = ? AND user_id = ? AND status != 'deleted'
    `).get(Number(requestedId), userId) || null;
  }
  return getActivePriceList(userId);
}

function recountPriceList(priceListId) {
  if (!priceListId) return;
  const total = db.prepare('SELECT COUNT(*) as c FROM products WHERE price_list_id = ? AND is_active = 1').get(priceListId).c;
  const paints = db.prepare("SELECT COUNT(*) as c FROM products WHERE price_list_id = ? AND is_active = 1 AND section = 'PAINTS'").get(priceListId).c;
  const access = db.prepare("SELECT COUNT(*) as c FROM products WHERE price_list_id = ? AND is_active = 1 AND section = 'ACCESS'").get(priceListId).c;
  db.prepare(`
    UPDATE price_lists
    SET item_count = ?, paints_count = ?, access_count = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(total, paints, access, priceListId);
}

// GET /api/products/counts
router.get('/counts', (req, res) => {
  const activePriceList = resolveUserPriceList(req.user.id, req.query.priceListId);
  const filterSql = activePriceList
    ? 'WHERE user_id = ? AND price_list_id = ? AND is_active = 1'
    : 'WHERE user_id = ? AND is_active = 1';
  const baseParams = activePriceList ? [req.user.id, activePriceList.id] : [req.user.id];

  const total = db.prepare(`SELECT COUNT(*) as count FROM products ${filterSql}`).get(...baseParams).count;
  const paints = db.prepare(`SELECT COUNT(*) as count FROM products ${filterSql} AND section = 'PAINTS'`).get(...baseParams).count;
  const access = db.prepare(`SELECT COUNT(*) as count FROM products ${filterSql} AND section = 'ACCESS'`).get(...baseParams).count;

  res.json({ total, paints, access, activePriceList });
});

// GET /api/products
router.get('/', (req, res) => {
  const { search, section, page = 1, limit = 50, all = 'false', priceListId } = req.query;
  const isAdmin = req.user?.role === 'admin';
  const isAll = all === 'true' || limit === 'all' || limit === '0';
  const activePriceList = resolveUserPriceList(req.user.id, priceListId);

  // If a search query is provided, use the Advanced Multi-Attribute & Typo-Tolerant Search scoped to user & price list
  if (search && search.trim()) {
    const parsedLimit = isAll ? null : (parseInt(limit, 10) || 50);
    const parsedPage = isAll ? 1 : (parseInt(page, 10) || 1);

    const searchRes = searchProductsSmart({
      search: search.trim(),
      section,
      limit: parsedLimit,
      page: parsedPage,
      isAdmin,
      userId: req.user.id,
      priceListId: activePriceList?.id || null
    });

    const sanitized = sanitizeProducts(searchRes.products, req.user);
    const limitVal = isAll ? (searchRes.total || 1) : (parsedLimit || 50);
    return res.json({
      products: sanitized,
      total: searchRes.total,
      page: parsedPage,
      limit: limitVal,
      totalPages: isAll ? 1 : Math.ceil(searchRes.total / limitVal),
      ambiguous: searchRes.ambiguous,
      distinctTypes: searchRes.distinctTypes,
      suggestions: searchRes.suggestions,
      parsedQuery: searchRes.parsedQuery,
      activePriceList,
      isAdmin
    });
  }

  // Standard browsing without search
  let sql = 'SELECT * FROM products WHERE is_active = 1 AND user_id = ?';
  const params = [req.user.id];

  if (activePriceList) {
    sql += ' AND price_list_id = ?';
    params.push(activePriceList.id);
  }

  if (section && (section === 'PAINTS' || section === 'ACCESS')) {
    sql += ' AND section = ?';
    params.push(section);
  }

  const countSql = sql.replace('SELECT *', 'SELECT COUNT(*) as total');
  const countRow = db.prepare(countSql).get(...params);
  const total = countRow ? countRow.total : 0;

  sql += ' ORDER BY s_no ASC, id ASC';

  if (!isAll) {
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.max(1, parseInt(limit, 10) || 50);
    const offset = (pageNum - 1) * limitNum;
    sql += ' LIMIT ? OFFSET ?';
    params.push(limitNum, offset);
  }

  const products = db.prepare(sql).all(...params);
  const sanitized = sanitizeProducts(products, req.user);

  const limitVal = isAll ? (total || 1) : (parseInt(limit, 10) || 50);
  res.json({
    products: sanitized,
    total,
    page: isAll ? 1 : (parseInt(page, 10) || 1),
    limit: limitVal,
    totalPages: isAll ? 1 : Math.ceil(total / limitVal),
    activePriceList,
    isAdmin
  });
});

// GET /api/products/:id
router.get('/:id', (req, res) => {
  const isAdmin = req.user?.role === 'admin';
  const product = db.prepare('SELECT * FROM products WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!product) {
    return res.status(404).json({ error: 'Product not found' });
  }

  res.json({ product: sanitizeProduct(product, isAdmin) });
});

// POST /api/products - Manual Item Creation scoped to user's active Price List
router.post('/', (req, res) => {
  const {
    item_name,
    details = '',
    sale_rate,
    section = 'PAINTS',
    main_unit = 'Nos',
    hsn_sac = '',
    dpl = 0,
    purc_rate = 0,
    cost = 0
  } = req.body;

  if (!item_name || !item_name.trim()) {
    return res.status(400).json({ error: 'Item Name is required' });
  }
  if (sale_rate === undefined || isNaN(parseFloat(sale_rate))) {
    return res.status(400).json({ error: 'Valid Sale Rate is required' });
  }

  const normalizedSection = section === 'ACCESS' ? 'ACCESS' : 'PAINTS';
  let activeList = getActivePriceList(req.user.id);

  if (!activeList) {
    const verRow = db.prepare('SELECT COALESCE(MAX(version), 0) as maxVer FROM price_lists WHERE user_id = ?').get(req.user.id);
    const nextVer = (verRow?.maxVer || 0) + 1;
    const plRes = db.prepare(`
      INSERT INTO price_lists (user_id, name, original_filename, version, is_active, status, item_count, paints_count, access_count)
      VALUES (?, 'Manual Price List', 'manual_entries', ?, 1, 'active', 0, 0, 0)
    `).run(req.user.id, nextVer);
    activeList = db.prepare('SELECT * FROM price_lists WHERE id = ?').get(plRes.lastInsertRowid);
  }

  const maxSnoRow = db.prepare('SELECT MAX(s_no) as max_sno FROM products WHERE user_id = ? AND price_list_id = ? AND section = ?').get(req.user.id, activeList.id, normalizedSection);
  const nextSno = (maxSnoRow?.max_sno || 0) + 1;

  const result = db.prepare(`
    INSERT INTO products (
      user_id, price_list_id, s_no, item_name, details, sale_rate, dpl, purc_rate, hsn_sac, main_unit, cost,
      section, source_filename, is_active, version, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'Manual Entry', 1, 1, datetime('now'))
  `).run(
    req.user.id,
    activeList.id,
    nextSno,
    item_name.trim().toUpperCase(),
    details.trim(),
    parseFloat(sale_rate),
    parseFloat(dpl) || 0,
    parseFloat(purc_rate) || 0,
    String(hsn_sac || '').trim(),
    String(main_unit || 'Nos').trim(),
    parseFloat(cost) || 0,
    normalizedSection
  );

  recountPriceList(activeList.id);
  invalidateProductCache(req.user.id);

  const newProduct = db.prepare('SELECT * FROM products WHERE id = ?').get(result.lastInsertRowid);
  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'products', action: 'created', entityId: newProduct.id, version: newProduct.version, sourceDevice });
  publishSyncEvent({ userId: req.user.id, module: 'price_list', action: 'updated', entityId: activeList.id, version: activeList.version, sourceDevice });

  res.status(201).json({
    success: true,
    product: newProduct,
    message: `Product ${item_name} created successfully in ${normalizedSection} section`
  });
});

// PUT /api/products/:id - Update product with optimistic concurrency check
router.put('/:id', (req, res) => {
  const {
    item_name,
    details,
    sale_rate,
    section,
    main_unit,
    hsn_sac,
    dpl,
    purc_rate,
    cost,
    expected_version
  } = req.body;

  const existing = db.prepare('SELECT * FROM products WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: 'Product not found' });
  }

  if (expected_version != null && Number(expected_version) !== Number(existing.version || 1)) {
    return res.status(409).json({
      error: 'This product was modified on another device. Latest values are shown — review and save again.',
      code: 'VERSION_CONFLICT',
      latestRecord: existing
    });
  }

  db.prepare(`
    UPDATE products SET
      item_name = COALESCE(?, item_name),
      details = COALESCE(?, details),
      sale_rate = COALESCE(?, sale_rate),
      section = COALESCE(?, section),
      main_unit = COALESCE(?, main_unit),
      hsn_sac = COALESCE(?, hsn_sac),
      dpl = COALESCE(?, dpl),
      purc_rate = COALESCE(?, purc_rate),
      cost = COALESCE(?, cost),
      version = COALESCE(version, 1) + 1,
      updated_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(
    item_name !== undefined ? item_name.trim().toUpperCase() : null,
    details !== undefined ? details.trim() : null,
    sale_rate !== undefined ? parseFloat(sale_rate) : null,
    section !== undefined ? section : null,
    main_unit !== undefined ? main_unit.trim() : null,
    hsn_sac !== undefined ? String(hsn_sac).trim() : null,
    dpl !== undefined ? parseFloat(dpl) : null,
    purc_rate !== undefined ? parseFloat(purc_rate) : null,
    cost !== undefined ? parseFloat(cost) : null,
    req.params.id,
    req.user.id
  );

  if (existing.price_list_id) {
    recountPriceList(existing.price_list_id);
  }
  invalidateProductCache(req.user.id);
  const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);

  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'products', action: 'updated', entityId: updated.id, version: updated.version, sourceDevice });

  res.json({ success: true, product: updated });
});

// POST /api/products/feedback - Active Learning & Keyword Training
router.post('/feedback', (req, res) => {
  const { query, productId, action = 'selected' } = req.body;
  if (!query || !productId) {
    return res.status(400).json({ error: 'Query and productId are required' });
  }

  const owned = db.prepare('SELECT id FROM products WHERE id = ? AND user_id = ?').get(parseInt(productId, 10), req.user.id);
  if (!owned) {
    return res.status(404).json({ error: 'Product not found for this account' });
  }

  const { recordSearchFeedback } = require('../services/product-matching');
  recordSearchFeedback(query, parseInt(productId, 10), action);

  res.json({
    success: true,
    message: 'Training signal recorded and product alias updated.'
  });
});

// DELETE /api/products/reset - Clear current user's Price Lists & Products
router.delete('/reset', (req, res) => {
  const { confirm } = req.body || {};
  if (confirm !== 'RESET_ALL_PRODUCTS' && confirm !== true) {
    return res.status(400).json({ error: 'Explicit confirmation required to clear price list' });
  }

  let deletedCount = 0;
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM product_aliases WHERE product_id IN (SELECT id FROM products WHERE user_id = ?)').run(req.user.id);
    db.prepare('DELETE FROM search_feedback WHERE selected_product_id IN (SELECT id FROM products WHERE user_id = ?)').run(req.user.id);
    deletedCount = db.prepare('DELETE FROM products WHERE user_id = ?').run(req.user.id).changes;
    db.prepare("UPDATE price_lists SET is_active = 0, status = 'deleted', updated_at = datetime('now') WHERE user_id = ?").run(req.user.id);
    db.prepare('DELETE FROM import_history WHERE user_id = ?').run(req.user.id);
    db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES ('skip_auto_seed', '1', datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')
    `).run();
  });
  tx();
  invalidateProductCache(req.user.id);

  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'price_list', action: 'reset', sourceDevice });
  publishSyncEvent({ userId: req.user.id, module: 'products', action: 'reset', sourceDevice });

  res.json({ success: true, deletedCount, message: `Cleared ${deletedCount} price list items` });
});

// DELETE /api/products/:id - Delete product owned by user
router.delete('/:id', (req, res) => {
  const existing = db.prepare('SELECT id, price_list_id FROM products WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!existing) {
    return res.status(404).json({ error: 'Product not found' });
  }

  db.prepare("UPDATE products SET is_active = 0, version = COALESCE(version, 1) + 1, updated_at = datetime('now') WHERE id = ? AND user_id = ?")
    .run(req.params.id, req.user.id);

  if (existing.price_list_id) {
    recountPriceList(existing.price_list_id);
  }
  invalidateProductCache(req.user.id);

  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'products', action: 'deleted', entityId: req.params.id, sourceDevice });

  res.json({ success: true, message: 'Product removed' });
});

module.exports = router;
