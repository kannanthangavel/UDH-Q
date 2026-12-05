const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const { db, logAudit } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { parseWorkbook, commitImport } = require('../services/excelService');
const { invalidateProductCache } = require('../services/productSearchService');
const { getStorageBackendInfo, storeUploadedFile, softDeleteStoredFile } = require('../services/cloudFileService');
const { publishSyncEvent } = require('../services/syncService');

router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') {
      cb(null, true);
    } else {
      cb(new Error('Only .xlsx, .xls, and .csv files are supported.'));
    }
  }
});

const uploadMiddleware = (req, res, next) => {
  upload.any()(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (req.files && req.files.length > 0) {
      req.file = req.files[0];
    }
    next();
  });
};

// GET /api/price-lists - List all versions owned by current user + active version
router.get('/', (req, res) => {
  const priceLists = db.prepare(`
    SELECT pl.*,
           fo.file_size,
           fo.mime_type,
           fo.storage_provider,
           fo.storage_key
    FROM price_lists pl
    LEFT JOIN file_objects fo ON fo.id = pl.file_id
    WHERE pl.user_id = ? AND pl.status != 'deleted'
    ORDER BY pl.is_active DESC, pl.version DESC, pl.id DESC
  `).all(req.user.id).map((pl) => ({
    ...pl,
    fileUrl: pl.file_id ? `/api/files/${pl.file_id}/download` : null
  }));

  const activePriceList = priceLists.find((p) => Number(p.is_active) === 1) || null;
  res.json({
    priceLists,
    activePriceList,
    storage: getStorageBackendInfo()
  });
});

// POST /api/price-lists/upload - Direct atomic file storage + parse + new active version commit
router.post('/upload', uploadMiddleware, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Please select an Excel or CSV rate sheet file to upload.' });
  }

  try {
    const parsed = parseWorkbook(req.file.buffer, req.file.originalname, req.user.id);
    if (parsed.errors && parsed.errors.length > 0) {
      return res.status(400).json({ error: parsed.errors.join('; '), parsed });
    }

    const verRow = db.prepare('SELECT COALESCE(MAX(version), 0) as maxVer FROM price_lists WHERE user_id = ?').get(req.user.id);
    const nextVer = (verRow?.maxVer || 0) + 1;

    const storedFile = await storeUploadedFile({
      userId: req.user.id,
      category: 'price_list',
      buffer: req.file.buffer,
      originalFilename: req.file.originalname,
      mimeType: req.file.mimetype || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      version: nextVer
    });

    const result = commitImport(parsed, req.user, {
      storedFile,
      priceListName: req.body?.name
    });

    invalidateProductCache(req.user.id);
    const sourceDevice = req.headers['x-device-id'] || null;
    publishSyncEvent({ userId: req.user.id, module: 'price_list', action: 'imported', entityId: result.priceListId, version: result.version, sourceDevice });
    publishSyncEvent({ userId: req.user.id, module: 'products', action: 'replaced', entityId: result.priceListId, version: result.version, sourceDevice });

    res.status(201).json(result);
  } catch (err) {
    console.error('[PRICE LIST UPLOAD ERROR]', err);
    res.status(400).json({ error: 'Failed to process and upload price list: ' + err.message });
  }
});

// POST /api/price-lists/:id/activate - Switch active price list version safely
router.post('/:id/activate', (req, res) => {
  const listId = Number(req.params.id);
  const target = db.prepare(`
    SELECT * FROM price_lists WHERE id = ? AND user_id = ? AND status != 'deleted'
  `).get(listId, req.user.id);

  if (!target) {
    return res.status(404).json({ error: 'Price list version not found for your account.' });
  }

  const activateTx = db.transaction(() => {
    db.prepare(`
      UPDATE price_lists
      SET is_active = 0, status = 'archived', updated_at = datetime('now')
      WHERE user_id = ? AND status != 'deleted' AND id != ?
    `).run(req.user.id, listId);

    db.prepare(`
      UPDATE price_lists
      SET is_active = 1, status = 'active', updated_at = datetime('now')
      WHERE id = ? AND user_id = ?
    `).run(listId, req.user.id);

    db.prepare(`
      UPDATE products
      SET is_active = CASE WHEN price_list_id = ? THEN 1 ELSE 0 END,
          updated_at = datetime('now')
      WHERE user_id = ?
    `).run(listId, req.user.id);

    logAudit(req.user.id, req.user.email, req.user.role, 'ACTIVATE_PRICE_LIST', 'PRICE_LIST', listId, `Activated price list "${target.name}" (v${target.version})`);
  });

  activateTx();
  invalidateProductCache(req.user.id);

  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'price_list', action: 'activated', entityId: listId, version: target.version, sourceDevice });
  publishSyncEvent({ userId: req.user.id, module: 'products', action: 'replaced', entityId: listId, version: target.version, sourceDevice });

  const updated = db.prepare('SELECT * FROM price_lists WHERE id = ?').get(listId);
  res.json({ success: true, activePriceList: { ...updated, fileUrl: updated.file_id ? `/api/files/${updated.file_id}/download` : null } });
});

// DELETE /api/price-lists/:id - Delete a price list version owned by this user
router.delete('/:id', (req, res) => {
  const listId = Number(req.params.id);
  const target = db.prepare(`
    SELECT * FROM price_lists WHERE id = ? AND user_id = ? AND status != 'deleted'
  `).get(listId, req.user.id);

  if (!target) {
    return res.status(404).json({ error: 'Price list version not found.' });
  }

  const delTx = db.transaction(() => {
    db.prepare(`
      UPDATE price_lists SET is_active = 0, status = 'deleted', updated_at = datetime('now')
      WHERE id = ? AND user_id = ?
    `).run(listId, req.user.id);

    db.prepare(`
      UPDATE products SET is_active = 0, updated_at = datetime('now')
      WHERE user_id = ? AND price_list_id = ?
    `).run(req.user.id, listId);

    if (target.file_id) {
      softDeleteStoredFile(target.file_id, req.user.id);
    }

    logAudit(req.user.id, req.user.email, req.user.role, 'DELETE_PRICE_LIST', 'PRICE_LIST', listId, `Deleted price list "${target.name}" (v${target.version})`);
  });

  delTx();
  invalidateProductCache(req.user.id);

  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'price_list', action: 'deleted', entityId: listId, version: target.version, sourceDevice });
  publishSyncEvent({ userId: req.user.id, module: 'products', action: 'replaced', entityId: listId, version: target.version, sourceDevice });

  res.json({ success: true, deletedId: listId });
});

module.exports = router;
