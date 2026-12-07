const express = require('express');
const router = express.Router();
const { db, logAudit } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { generateQuotationPdf } = require('../services/pdfService');
const { getQuotationPdfFilename } = require('../utils/filenameHelper');
const { calculateQuotationFinancials } = require('../utils/quotationEngine');
const { getTodayYMD, addDaysYMD, toYMDString, computeValidityDays, syncValidityTextInTerms, formatToDMY } = require('../utils/dateHelper');
const { getOrComputePdf, invalidateCachedPdfPrefix } = require('../services/pdfCacheService');
const { readStoredFile } = require('../services/cloudFileService');
const { publishSyncEvent } = require('../services/syncService');

router.use(requireAuth);

function getUserConversionDefaults(userId) {
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  settingsRows.forEach((r) => { settings[r.key] = r.value; });
  const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(userId);
  userRows.forEach((r) => { settings[r.key] = r.value; });
  return {
    defaultDays: Math.max(1, parseInt(settings.default_validity_days, 10) || 7),
    defaultTerms: (settings.default_terms || '').trim()
  };
}

function computeConversionPayload(body = {}, userId = null) {
  const {
    source_type = 'optech_pdf',
    source_filename = '',
    source_hash = '',
    optech_quote_no = '',
    optech_date = '',
    quotation_date = '',
    quotation_number = '',
    customer_name = 'Walk-in Customer',
    customer_phone = '',
    customer_address = '',
    customer_gstin = '',
    payment_terms = 'Cash',
    validity_days,
    validity_date = '',
    items = [],
    discount_percent = 0,
    gst_rate = 18,
    is_tax_inclusive = true,
    delivery_charges = 0,
    paper_format = 'A4',
    action_taken = 'download',
    origin_screen = 'optech_modal',
    notes = ''
  } = body;

  const { defaultDays, defaultTerms } = userId
    ? getUserConversionDefaults(userId)
    : { defaultDays: 7, defaultTerms: '' };

  const serverToday = getTodayYMD();
  const issueDateInput = quotation_date || optech_date || serverToday;
  const issueDateYmd = toYMDString(issueDateInput) || serverToday;

  if (quotation_date && toYMDString(quotation_date) < serverToday) {
    const err = new Error(`Quotation Date cannot be in the past (before ${formatToDMY(serverToday)}).`);
    err.status = 400;
    throw err;
  }

  const normalizedItems = Array.isArray(items)
    ? items.map((it) => {
        const qty = Math.max(0.01, Math.round((parseFloat(it.quantity) || 1) * 100) / 100);
        const rate = Math.max(0, parseFloat(it.sale_rate) || 0);
        return {
          product_id: it.product_id || null,
          item_name: String(it.item_name || 'Item').trim(),
          details: String(it.details || ''),
          hsn_sac: String(it.hsn_sac || ''),
          unit: String(it.unit || 'Nos'),
          quantity: qty,
          sale_rate: rate,
          tax_percent: parseFloat(it.tax_percent) || parseFloat(gst_rate) || 18,
          line_total: Math.round(qty * rate * 100) / 100
        };
      })
    : [];

  const engineResult = calculateQuotationFinancials({
    items: normalizedItems,
    discount_percent,
    is_tax_inclusive: Boolean(is_tax_inclusive),
    default_gst_rate: parseFloat(gst_rate) || 18,
    delivery_charges: parseFloat(delivery_charges) || 0,
    customer_gstin: customer_gstin || ''
  });

  const displayQuoteNo = (quotation_number || optech_quote_no || '').trim() || `CONV-${Date.now().toString().slice(-8)}`;
  const fallbackDays = Math.max(1, parseInt(validity_days, 10) || defaultDays);
  const resolvedValidUntil = validity_date
    ? toYMDString(validity_date)
    : addDaysYMD(issueDateYmd >= serverToday ? issueDateYmd : serverToday, fallbackDays);

  if (!resolvedValidUntil) {
    const err = new Error('Invalid Valid Until Date provided.');
    err.status = 400;
    throw err;
  }
  const effectiveStartForValid = issueDateYmd >= serverToday ? issueDateYmd : serverToday;
  if (validity_date && (resolvedValidUntil < serverToday || resolvedValidUntil < effectiveStartForValid)) {
    const err = new Error(`Valid Until Date cannot be earlier than Quotation Date or today (${formatToDMY(effectiveStartForValid)}).`);
    err.status = 400;
    throw err;
  }

  const validDaysNum = computeValidityDays(issueDateYmd, resolvedValidUntil, fallbackDays);
  const resolvedNotes = syncValidityTextInTerms(String(notes || defaultTerms || '').trim(), validDaysNum);

  return {
    source_type,
    source_filename: String(source_filename || ''),
    source_hash: String(source_hash || ''),
    optech_quote_no: String(optech_quote_no || displayQuoteNo),
    optech_date: issueDateYmd,
    quotation_number: displayQuoteNo,
    customer_name: String(customer_name || 'Walk-in Customer').trim(),
    customer_phone: String(customer_phone || '').trim(),
    customer_address: String(customer_address || '').trim(),
    customer_gstin: String(customer_gstin || '').trim(),
    terms_mode: String(payment_terms || 'Cash').trim(),
    validity_days: validDaysNum,
    valid_until: resolvedValidUntil,
    notes: resolvedNotes,
    items: normalizedItems,
    items_json: JSON.stringify(normalizedItems),
    item_count: normalizedItems.length,
    subtotal: body.subtotal != null && !is_tax_inclusive ? parseFloat(body.subtotal) : engineResult.subtotal,
    gst_amount: body.gst_amount != null && !is_tax_inclusive ? parseFloat(body.gst_amount) : engineResult.totalTaxAmount,
    total_amount: body.grand_total != null && !is_tax_inclusive ? parseFloat(body.grand_total) : engineResult.grandTotal,
    is_tax_inclusive: is_tax_inclusive ? 1 : 0,
    action_taken: String(action_taken || 'download'),
    origin_screen: String(origin_screen || 'optech_modal'),
    paper_format: String(paper_format || 'A4').toUpperCase() === 'A5' ? 'A5' : 'A4',
    source_file_id: body.source_file_id ? Number(body.source_file_id) : null
  };
}

// GET /api/conversions - List PDF conversion history scoped strictly to authenticated user
router.get('/', (req, res) => {
  const { search = '', page = 1, limit = 25 } = req.query;
  const userId = req.user.id;

  let whereClause = 'WHERE user_id = ?';
  const params = [userId];

  if (search && search.trim()) {
    const q = `%${search.trim()}%`;
    whereClause += ' AND (quotation_number LIKE ? OR optech_quote_no LIKE ? OR customer_name LIKE ? OR customer_phone LIKE ? OR source_filename LIKE ?)';
    params.push(q, q, q, q, q);
  }

  const total = db.prepare(`SELECT COUNT(*) as total FROM pdf_conversions ${whereClause}`).get(...params).total;
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 25));
  const offset = (pageNum - 1) * limitNum;

  const conversions = db.prepare(`
    SELECT id, user_id, source_type, source_filename, source_file_id, optech_quote_no, optech_date, quotation_number,
           customer_name, customer_phone, customer_address, customer_gstin, terms_mode,
           validity_days, valid_until, item_count, subtotal, gst_amount, total_amount,
           is_tax_inclusive, action_taken, origin_screen, paper_format, download_count,
           whatsapp_sent, version, last_downloaded_at, created_at, updated_at
    FROM pdf_conversions
    ${whereClause}
    ORDER BY id DESC
    LIMIT ? OFFSET ?
  `).all(...params, limitNum, offset).map((c) => ({
    ...c,
    source_file_url: c.source_file_id ? `/api/files/${c.source_file_id}/download` : null
  }));

  res.json({
    conversions,
    total,
    page: pageNum,
    limit: limitNum,
    totalPages: Math.ceil(total / limitNum) || 1
  });
});

// POST /api/conversions - Record an Optech / PDF conversion WITHOUT polluting Quote History (quotations)
router.post('/', (req, res) => {
  const userId = req.user.id;
  if (!req.body || !Array.isArray(req.body.items) || req.body.items.length === 0) {
    return res.status(400).json({ error: 'At least one item is required to convert a PDF quotation.' });
  }

  let payload;
  try {
    payload = computeConversionPayload(req.body, userId);
  } catch (validationErr) {
    return res.status(validationErr.status || 400).json({ error: validationErr.message });
  }

  // Deduplicate rapid repeated clicks on the exact same converted quote for the same user (within 10 minutes)
  let conversionId = null;
  const recentDuplicate = db.prepare(`
    SELECT id FROM pdf_conversions
    WHERE user_id = ?
      AND quotation_number = ?
      AND customer_name = ?
      AND item_count = ?
      AND datetime(created_at) >= datetime('now', '-10 minutes')
    ORDER BY id DESC
    LIMIT 1
  `).get(userId, payload.quotation_number, payload.customer_name, payload.item_count);

  if (recentDuplicate) {
    conversionId = recentDuplicate.id;
    db.prepare(`
      UPDATE pdf_conversions
      SET customer_phone = ?, customer_address = ?, customer_gstin = ?, terms_mode = ?,
          optech_date = ?, validity_days = ?, valid_until = ?, notes = ?, items_json = ?, item_count = ?,
          subtotal = ?, gst_amount = ?, total_amount = ?, is_tax_inclusive = ?,
          action_taken = ?, paper_format = ?,
          source_file_id = COALESCE(?, source_file_id),
          version = COALESCE(version, 1) + 1,
          updated_at = datetime('now')
      WHERE id = ? AND user_id = ?
    `).run(
      payload.customer_phone,
      payload.customer_address,
      payload.customer_gstin,
      payload.terms_mode,
      payload.optech_date,
      payload.validity_days,
      payload.valid_until,
      payload.notes,
      payload.items_json,
      payload.item_count,
      payload.subtotal,
      payload.gst_amount,
      payload.total_amount,
      payload.is_tax_inclusive,
      payload.action_taken,
      payload.paper_format,
      payload.source_file_id,
      conversionId,
      userId
    );
  } else {
    const info = db.prepare(`
      INSERT INTO pdf_conversions (
        user_id, source_type, source_filename, source_hash, source_file_id, optech_quote_no, optech_date,
        quotation_number, customer_name, customer_phone, customer_address, customer_gstin,
        terms_mode, validity_days, valid_until, notes, items_json, item_count,
        subtotal, gst_amount, total_amount, is_tax_inclusive,
        action_taken, origin_screen, paper_format, version
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)
    `).run(
      userId,
      payload.source_type,
      payload.source_filename,
      payload.source_hash,
      payload.source_file_id,
      payload.optech_quote_no,
      payload.optech_date,
      payload.quotation_number,
      payload.customer_name,
      payload.customer_phone,
      payload.customer_address,
      payload.customer_gstin,
      payload.terms_mode,
      payload.validity_days,
      payload.valid_until,
      payload.notes,
      payload.items_json,
      payload.item_count,
      payload.subtotal,
      payload.gst_amount,
      payload.total_amount,
      payload.is_tax_inclusive,
      payload.action_taken,
      payload.origin_screen,
      payload.paper_format
    );
    conversionId = info.lastInsertRowid;
  }

  logAudit(
    userId,
    req.user.email,
    req.user.role,
    'CONVERT_PDF',
    'PDF_CONVERSION',
    conversionId,
    `Converted Optech/Source PDF ${payload.quotation_number} (${payload.item_count} items, ₹${Number(payload.total_amount).toFixed(2)}) via ${payload.origin_screen}`
  );

  const saved = db.prepare('SELECT * FROM pdf_conversions WHERE id = ? AND user_id = ?').get(conversionId, userId);
  publishSyncEvent({
    userId,
    module: 'conversions',
    action: recentDuplicate ? 'updated' : 'created',
    entityId: saved.id,
    version: saved.version || 1,
    sourceDevice: req.headers['x-device-id'] || null
  });

  res.json({
    success: true,
    conversion: {
      ...saved,
      source_file_url: saved.source_file_id ? `/api/files/${saved.source_file_id}/download` : null,
      items: JSON.parse(saved.items_json || '[]')
    },
    message: `Converted quotation ${saved.quotation_number} saved to PDF Conversion History`
  });
});

// GET /api/conversions/:id - Single conversion detail
router.get('/:id', (req, res) => {
  const row = db.prepare('SELECT * FROM pdf_conversions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) {
    return res.status(404).json({ error: 'PDF conversion record not found' });
  }
  res.json({
    conversion: {
      ...row,
      source_file_url: row.source_file_id ? `/api/files/${row.source_file_id}/download` : null,
      items: JSON.parse(row.items_json || '[]')
    }
  });
});

// GET /api/conversions/:id/source-pdf - Download original uploaded Optech PDF stored in cloud storage
router.get('/:id/source-pdf', async (req, res) => {
  try {
    const row = db.prepare('SELECT id, user_id, source_file_id, source_filename FROM pdf_conversions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row || !row.source_file_id) {
      return res.status(404).json({ error: 'Original uploaded source PDF is not attached to this conversion record.' });
    }
    const stored = await readStoredFile(row.source_file_id, req.user.id);
    if (!stored || !stored.buffer) {
      return res.status(404).json({ error: 'Source PDF file could not be retrieved.' });
    }
    const safeName = String(stored.meta.original_filename || row.source_filename || 'source.pdf').replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', stored.meta.mime_type || 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Content-Length', stored.buffer.length);
    return res.send(stored.buffer);
  } catch (err) {
    console.error('[Conversion Source PDF Error]:', err);
    return res.status(500).json({ error: 'Failed to retrieve original source PDF' });
  }
});

// GET /api/conversions/:id/pdf - Render converted quotation PDF without inserting into quotations
router.get('/:id/pdf', async (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM pdf_conversions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) {
      return res.status(404).json({ error: 'PDF conversion record not found' });
    }

    const items = JSON.parse(row.items_json || '[]');
    const paperFormat = req.query.format
      ? (req.query.format.toUpperCase() === 'A5' ? 'A5' : 'A4')
      : (row.paper_format === 'A5' ? 'A5' : 'A4');

    const quotationData = {
      quotation_number: row.quotation_number,
      customer_name: row.customer_name,
      customer_phone: row.customer_phone,
      customer_address: row.customer_address,
      customer_gstin: row.customer_gstin,
      payment_terms: row.terms_mode || 'Cash',
      quotation_date: row.optech_date || row.created_at.split('T')[0],
      validity_date: row.valid_until,
      validity_days: row.validity_days,
      notes: row.notes || '',
      is_tax_inclusive: row.is_tax_inclusive,
      subtotal: row.subtotal,
      gst_amount: row.gst_amount,
      grand_total: row.total_amount,
      paper_format: paperFormat,
      items
    };

    const settingsRows = db.prepare('SELECT key, value FROM settings').all();
    const settings = {};
    settingsRows.forEach((r) => { settings[r.key] = r.value; });
    const userSettingsRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(req.user.id);
    userSettingsRows.forEach((r) => { settings[r.key] = r.value; });

    const filename = getQuotationPdfFilename(row.customer_name, row.quotation_number);
    const disposition = req.query.download === 'true' ? 'attachment' : 'inline';

    if (req.query.download === 'true') {
      db.prepare(`
        UPDATE pdf_conversions
        SET download_count = download_count + 1,
            last_downloaded_at = datetime('now'),
            updated_at = datetime('now')
        WHERE id = ? AND user_id = ?
      `).run(row.id, req.user.id);
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    const cacheKey = `conv:${row.id}:${row.updated_at}:${paperFormat}`;
    const tStart = Date.now();
    const { buffer: pdfBuf, cacheHit } = await getOrComputePdf(
      cacheKey,
      () => generateQuotationPdf(quotationData, settings, null)
    );
    res.setHeader('X-Cache-Hit', String(cacheHit));
    res.setHeader('X-Generation-Ms', String(cacheHit ? 0 : (Date.now() - tStart)));
    return res.end(pdfBuf);
  } catch (err) {
    console.error('[Conversion PDF Error]:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: `Failed to generate converted PDF: ${err.message}` });
    }
  }
});

// POST /api/conversions/:id/mark-shared
router.post('/:id/mark-shared', (req, res) => {
  const info = db.prepare(`
    UPDATE pdf_conversions
    SET whatsapp_sent = whatsapp_sent + 1, action_taken = 'share', version = COALESCE(version, 1) + 1, updated_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(req.params.id, req.user.id);
  if (info.changes === 0) {
    return res.status(404).json({ error: 'PDF conversion record not found' });
  }
  publishSyncEvent({ userId: req.user.id, module: 'conversions', action: 'shared', entityId: req.params.id, sourceDevice: req.headers['x-device-id'] || null });
  res.json({ success: true });
});

// DELETE /api/conversions/:id
router.delete('/:id', (req, res) => {
  const row = db.prepare('SELECT id, quotation_number FROM pdf_conversions WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
  if (!row) {
    return res.status(404).json({ error: 'PDF conversion record not found' });
  }
  db.prepare('DELETE FROM pdf_conversions WHERE id = ? AND user_id = ?').run(row.id, req.user.id);
  logAudit(req.user.id, req.user.email, req.user.role, 'DELETE_CONVERSION', 'PDF_CONVERSION', row.id, `Deleted PDF conversion ${row.quotation_number}`);
  publishSyncEvent({ userId: req.user.id, module: 'conversions', action: 'deleted', entityId: row.id, sourceDevice: req.headers['x-device-id'] || null });
  res.json({ success: true, message: `Deleted conversion ${row.quotation_number}` });
});

module.exports = router;
