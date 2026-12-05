const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { parseWorkbook, commitImport } = require('../services/excelService');
const { invalidateProductCache } = require('../services/productSearchService');
const { storeUploadedFile } = require('../services/cloudFileService');
const { publishSyncEvent } = require('../services/syncService');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { db } = require('../db/database');

router.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25MB max
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') {
      cb(null, true);
    } else {
      cb(new Error('Only .xlsx, .xls, and .csv files are supported.'));
    }
  }
});

// Flexible multer middleware accepting any field name for excel/csv
const excelUploadMiddleware = (req, res, next) => {
  upload.any()(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (req.files && req.files.length > 0) {
      req.file = req.files[0];
    }
    next();
  });
};

// POST /api/imports/preview
router.post('/preview', excelUploadMiddleware, (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Please select an Excel or CSV rate sheet file to upload.' });
  }

  try {
    const parsed = parseWorkbook(req.file.buffer, req.file.originalname, req.user.id);
    const previewId = 'prev_' + Date.now() + '_' + Math.random().toString(36).substring(2, 8);

    // Persist preview in central SQLite so multi-worker / restarts never lose uploaded preview
    db.prepare(`
      DELETE FROM import_previews
      WHERE user_id = ? AND created_at < datetime('now', '-4 hours')
    `).run(req.user.id);

    db.prepare(`
      INSERT INTO import_previews (preview_id, user_id, filename, mime_type, file_buffer, parsed_json)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      previewId,
      req.user.id,
      req.file.originalname,
      req.file.mimetype || 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      req.file.buffer,
      JSON.stringify(parsed)
    );

    res.json({
      previewId,
      filename: parsed.filename,
      fileHash: parsed.fileHash,
      fileSize: req.file.size || req.file.buffer.length,
      sheetsFound: parsed.sheetsFound,
      sections: {
        PAINTS: parsed.sections.PAINTS ? {
          sheetName: parsed.sections.PAINTS.sheetName,
          itemCount: parsed.sections.PAINTS.itemCount,
          preview: parsed.sections.PAINTS.preview,
          headers: parsed.sections.PAINTS.headers
        } : null,
        ACCESS: parsed.sections.ACCESS ? {
          sheetName: parsed.sections.ACCESS.sheetName,
          itemCount: parsed.sections.ACCESS.itemCount,
          preview: parsed.sections.ACCESS.preview,
          headers: parsed.sections.ACCESS.headers
        } : null
      },
      totalRows: parsed.totalRows,
      validRows: parsed.validRows,
      errors: parsed.errors,
      warnings: parsed.warnings,
      isDuplicate: parsed.isDuplicate,
      previousImport: parsed.previousImport
    });
  } catch (err) {
    console.error('Preview error:', err);
    res.status(400).json({ error: 'Failed to parse workbook: ' + err.message });
  }
});

// POST /api/imports/commit
router.post('/commit', async (req, res) => {
  const { previewId, name } = req.body;
  if (!previewId) {
    return res.status(400).json({ error: 'previewId is required.' });
  }

  const previewRow = db.prepare(`
    SELECT * FROM import_previews WHERE preview_id = ? AND user_id = ?
  `).get(previewId, req.user.id);

  if (!previewRow) {
    return res.status(400).json({ error: 'Preview session expired or not found. Please upload the file again.' });
  }

  try {
    const parsedData = JSON.parse(previewRow.parsed_json);
    const verRow = db.prepare('SELECT COALESCE(MAX(version), 0) as maxVer FROM price_lists WHERE user_id = ?').get(req.user.id);
    const nextVer = (verRow?.maxVer || 0) + 1;

    const storedFile = await storeUploadedFile({
      userId: req.user.id,
      category: 'price_list',
      buffer: previewRow.file_buffer,
      originalFilename: previewRow.filename,
      mimeType: previewRow.mime_type,
      version: nextVer
    });

    const result = commitImport(parsedData, req.user, {
      storedFile,
      priceListName: name
    });

    invalidateProductCache(req.user.id);
    db.prepare('DELETE FROM import_previews WHERE preview_id = ?').run(previewId);

    const sourceDevice = req.headers['x-device-id'] || null;
    publishSyncEvent({ userId: req.user.id, module: 'price_list', action: 'imported', entityId: result.priceListId, version: result.version, sourceDevice });
    publishSyncEvent({ userId: req.user.id, module: 'products', action: 'replaced', entityId: result.priceListId, version: result.version, sourceDevice });

    res.json(result);
  } catch (err) {
    console.error('Commit error:', err);
    res.status(500).json({ error: 'Failed to import rate sheet: ' + err.message });
  }
});

// GET /api/imports/history
router.get('/history', (req, res) => {
  const history = db.prepare(`
    SELECT ih.*, pl.is_active, pl.status as price_list_status, pl.name as price_list_name
    FROM import_history ih
    LEFT JOIN price_lists pl ON pl.id = ih.price_list_id
    WHERE ih.user_id = ?
    ORDER BY ih.id DESC
    LIMIT 50
  `).all(req.user.id);
  res.json({ history });
});

// POST /api/imports/seed-official (Admin only: Quick re-seed from official rates file)
router.post('/seed-official', requireAdmin, async (req, res) => {
  const rateFilePath = path.join(__dirname, '../../storage/uploads/rates/4. RATES [04.11.2026].xlsx');
  if (!fs.existsSync(rateFilePath)) {
    return res.status(404).json({ error: 'Official rate sheet file not found on server.' });
  }

  try {
    const buffer = fs.readFileSync(rateFilePath);
    const parsed = parseWorkbook(buffer, '4. RATES [04.11.2026].xlsx', req.user.id);
    const verRow = db.prepare('SELECT COALESCE(MAX(version), 0) as maxVer FROM price_lists WHERE user_id = ?').get(req.user.id);
    const storedFile = await storeUploadedFile({
      userId: req.user.id,
      category: 'price_list',
      buffer,
      originalFilename: '4. RATES [04.11.2026].xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      version: (verRow?.maxVer || 0) + 1
    });

    const result = commitImport(parsed, req.user, { storedFile });
    invalidateProductCache(req.user.id);

    const sourceDevice = req.headers['x-device-id'] || null;
    publishSyncEvent({ userId: req.user.id, module: 'price_list', action: 'imported', entityId: result.priceListId, version: result.version, sourceDevice });
    publishSyncEvent({ userId: req.user.id, module: 'products', action: 'replaced', entityId: result.priceListId, version: result.version, sourceDevice });

    res.json({ success: true, message: 'Official rate sheet imported successfully!', ...result });
  } catch (err) {
    res.status(500).json({ error: 'Failed to seed official rates: ' + err.message });
  }
});

module.exports = router;
