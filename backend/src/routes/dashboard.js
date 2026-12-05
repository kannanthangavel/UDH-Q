const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { getActivePriceList } = require('../services/productSearchService');

// GET /api/dashboard - Dashboard summary metrics scoped to authenticated user
router.get('/', requireAuth, (req, res) => {
  const userId = req.user.id;

  // Quotation metrics (strictly user-scoped)
  const totalQuotes = db.prepare('SELECT COUNT(*) as count, COALESCE(SUM(grand_total), 0) as total_val FROM quotations WHERE user_id = ?').get(userId);
  const pendingQuotes = db.prepare("SELECT COUNT(*) as count, COALESCE(SUM(grand_total), 0) as total_val FROM quotations WHERE user_id = ? AND status IN ('Created', 'Draft', 'Shared')").get(userId);
  const acceptedQuotes = db.prepare("SELECT COUNT(*) as count, COALESCE(SUM(grand_total), 0) as total_val FROM quotations WHERE user_id = ? AND status = 'Accepted'").get(userId);

  // Separate PDF Conversion count for visibility without polluting quotations
  const totalConversions = db.prepare('SELECT COUNT(*) as count FROM pdf_conversions WHERE user_id = ?').get(userId).count;

  // User-scoped active Price List & product catalog counts
  const activePriceList = getActivePriceList(userId);
  const prodWhere = activePriceList
    ? 'WHERE user_id = ? AND price_list_id = ? AND is_active = 1'
    : 'WHERE user_id = ? AND is_active = 1';
  const prodParams = activePriceList ? [userId, activePriceList.id] : [userId];

  const totalProducts = db.prepare(`SELECT COUNT(*) as count FROM products ${prodWhere}`).get(...prodParams).count;
  const paintProducts = db.prepare(`SELECT COUNT(*) as count FROM products ${prodWhere} AND section = 'PAINTS'`).get(...prodParams).count;
  const accessProducts = db.prepare(`SELECT COUNT(*) as count FROM products ${prodWhere} AND section = 'ACCESS'`).get(...prodParams).count;

  // Recent quotations (last 8 owned by user)
  const recentQuotations = db.prepare(`
    SELECT id, quotation_number, customer_name, customer_phone, quotation_date, grand_total, status, paper_format, created_by
    FROM quotations
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT 8
  `).all(userId);

  // Customer count scoped to user
  const customerCount = db.prepare('SELECT COUNT(*) as count FROM customers WHERE user_id = ?').get(userId).count;

  // Latest Rate Sheet Import scoped to user
  const latestImport = db.prepare('SELECT filename, imported_by, import_timestamp, rows_imported, file_id, version FROM import_history WHERE user_id = ? ORDER BY id DESC LIMIT 1').get(userId) || null;

  res.json({
    metrics: {
      totalQuotations: totalQuotes.count,
      totalQuotationValue: totalQuotes.total_val,
      pendingQuotations: pendingQuotes.count,
      pendingValue: pendingQuotes.total_val,
      acceptedQuotations: acceptedQuotes.count,
      acceptedValue: acceptedQuotes.total_val,
      totalConversions,
      totalProducts,
      paintProducts,
      accessProducts,
      customerCount
    },
    activePriceList,
    latestImport,
    recentQuotations
  });
});

module.exports = router;
