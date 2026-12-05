const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { generatePriceListPdf } = require('../services/pdfService');
const { getActivePriceList } = require('../services/productSearchService');

// GET /api/price-list/pdf
router.get('/pdf', requireAuth, (req, res) => {
  const { section = 'combined', format = 'a4', download = 'false', priceListId } = req.query;
  const paperFormat = format.toUpperCase() === 'A5' ? 'A5' : 'A4';
  const sec = section.toLowerCase();

  const targetList = priceListId
    ? db.prepare("SELECT * FROM price_lists WHERE id = ? AND user_id = ? AND status != 'deleted'").get(Number(priceListId), req.user.id)
    : getActivePriceList(req.user.id);

  let sql = 'SELECT s_no, item_name, details, sale_rate, main_unit, hsn_sac FROM products WHERE is_active = 1 AND user_id = ?';
  const params = [req.user.id];
  if (targetList) {
    sql += ' AND price_list_id = ?';
    params.push(targetList.id);
  }
  let sectionTitle = 'ALL PRODUCTS (PAINTS & ACCESSORIES)';

  if (sec === 'paints') {
    sql += " AND section = 'PAINTS'";
    sectionTitle = 'PAINTS SECTION';
  } else if (sec === 'access' || sec === 'accessories') {
    sql += " AND section = 'ACCESS'";
    sectionTitle = 'ACCESSORIES SECTION';
  }

  sql += ' ORDER BY section DESC, s_no ASC, id ASC';
  const products = db.prepare(sql).all(...params);

  // Load settings merged with per-user preferences
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  settingsRows.forEach(r => { settings[r.key] = r.value; });
  const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(req.user.id);
  userRows.forEach(r => { settings[r.key] = r.value; });

  const filename = `UD-QM-PriceList-${sec.toUpperCase()}-${paperFormat}.pdf`;
  const disposition = download === 'true' ? 'attachment' : 'inline';

  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"`);

  generatePriceListPdf(products, sectionTitle, paperFormat, settings, res);
});

module.exports = router;
