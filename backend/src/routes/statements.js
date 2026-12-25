const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const { db, getNextStatementNumber, logAudit } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { processOptechStatementPdf } = require('../services/optechStatementParser');
const { generateStatementPdf } = require('../services/statementPdfService');
const { storeUploadedFile } = require('../services/cloudFileService');
const { getStatementPdfFilename } = require('../utils/filenameHelper');
const { toYMDString, getTodayYMD } = require('../utils/dateHelper');

router.use(requireAuth);

const statementPdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 30 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext === '.pdf' || file.mimetype === 'application/pdf') {
      cb(null, true);
    } else {
      cb(new Error('Only PDF statement documents are supported.'));
    }
  }
});

// POST /api/statements/upload-optech-pdf - Parse Optech multi-page ledger/statement PDF
router.post('/upload-optech-pdf', (req, res, next) => {
  statementPdfUpload.any()(req, res, (err) => {
    if (err) {
      return res.status(400).json({ error: err.message });
    }
    if (req.files && req.files.length > 0) {
      req.file = req.files[0];
    }
    next();
  });
}, async (req, res) => {
  try {
    if (!req.file || !req.file.buffer) {
      return res.status(400).json({ error: 'Please upload an Optech Statement / Ledger PDF file.' });
    }

    const storedSource = await storeUploadedFile({
      userId: req.user.id,
      category: 'optech_statement_pdf',
      buffer: req.file.buffer,
      originalFilename: req.file.originalname,
      mimeType: req.file.mimetype || 'application/pdf',
      version: 1
    });

    const parsed = await processOptechStatementPdf(req.file.buffer, {
      userId: req.user.id,
      filename: req.file.originalname
    });

    logAudit(
      req.user.id,
      req.user.email,
      req.user.role,
      'PARSE_OPTECH_STATEMENT_PDF',
      'STATEMENT',
      null,
      `Parsed Optech Statement PDF "${req.file.originalname}" for ${parsed.statement?.customer_name || 'Customer'} (${parsed.statement?.entries?.length || 0} entries)`
    );

    res.json({
      success: true,
      filename: req.file.originalname,
      source_file_id: storedSource?.id || null,
      source_file_url: storedSource?.id ? `/api/files/${storedSource.id}/download` : null,
      ...parsed
    });
  } catch (error) {
    console.error('[Optech Statement PDF Upload Error]:', error);
    res.status(500).json({ error: error.message || 'Failed to process Optech Statement PDF.' });
  }
});

// GET /api/statements - List saved statements
router.get('/', (req, res) => {
  try {
    const { search = '', page = 1, limit = 20 } = req.query;
    const offset = (Math.max(1, parseInt(page, 10)) - 1) * parseInt(limit, 10);
    const searchTerm = `%${search.trim()}%`;

    const total = db.prepare(`
      SELECT COUNT(*) as total FROM customer_statements
      WHERE user_id = ? AND (customer_name LIKE ? OR statement_number LIKE ? OR customer_phone LIKE ?)
    `).get(req.user.id, searchTerm, searchTerm, searchTerm).total;

    const statements = db.prepare(`
      SELECT id, statement_number, customer_name, customer_phone, customer_address, customer_gstin,
             period_from, period_to, opening_balance, opening_balance_type, total_debit, total_credit,
             closing_balance, closing_balance_type, entry_count, paper_format, source_filename, created_at
      FROM customer_statements
      WHERE user_id = ? AND (customer_name LIKE ? OR statement_number LIKE ? OR customer_phone LIKE ?)
      ORDER BY id DESC
      LIMIT ? OFFSET ?
    `).all(req.user.id, searchTerm, searchTerm, searchTerm, parseInt(limit, 10), offset);

    res.json({
      statements,
      total,
      page: parseInt(page, 10),
      totalPages: Math.ceil(total / parseInt(limit, 10)) || 1
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/statements/:id - Get single statement with entries
router.get('/:id', (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM customer_statements WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) {
      return res.status(404).json({ error: 'Statement not found' });
    }
    res.json({ statement: { ...row, entries: JSON.parse(row.entries_json || '[]') } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// POST /api/statements - Save converted statement record
router.post('/', (req, res) => {
  try {
    const {
      customer_name,
      customer_phone = '',
      customer_address = '',
      customer_gstin = '',
      period_from = '',
      period_to = '',
      opening_balance = 0,
      opening_balance_type = 'Dr',
      total_debit = 0,
      total_credit = 0,
      closing_balance = 0,
      closing_balance_type = 'Dr',
      entries = [],
      paper_format = 'A4',
      source_filename = ''
    } = req.body;

    if (!customer_name || !customer_name.trim()) {
      return res.status(400).json({ error: 'Customer name is required' });
    }

    const cleanEntries = Array.isArray(entries) ? entries : [];
    const statement_number = getNextStatementNumber();

    const result = db.prepare(`
      INSERT INTO customer_statements (
        user_id, statement_number, customer_name, customer_phone, customer_address, customer_gstin,
        period_from, period_to, opening_balance, opening_balance_type, total_debit, total_credit,
        closing_balance, closing_balance_type, entry_count, entries_json, paper_format, source_filename, created_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      req.user.id,
      statement_number,
      customer_name.trim(),
      String(customer_phone || '').trim(),
      String(customer_address || '').trim(),
      String(customer_gstin || '').trim(),
      toYMDString(period_from) || getTodayYMD(),
      toYMDString(period_to) || getTodayYMD(),
      Math.abs(parseFloat(opening_balance) || 0),
      String(opening_balance_type || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr',
      Math.max(0, parseFloat(total_debit) || 0),
      Math.max(0, parseFloat(total_credit) || 0),
      Math.abs(parseFloat(closing_balance) || 0),
      String(closing_balance_type || 'Dr').toUpperCase() === 'CR' ? 'Cr' : 'Dr',
      cleanEntries.length,
      JSON.stringify(cleanEntries),
      String(paper_format || 'A4').toUpperCase() === 'A5' ? 'A5' : 'A4',
      String(source_filename || '').trim(),
      req.user.id
    );

    logAudit(
      req.user.id,
      req.user.email,
      req.user.role,
      'CREATE_STATEMENT',
      'STATEMENT',
      result.lastInsertRowid,
      `Created statement ${statement_number} for ${customer_name} (${cleanEntries.length} entries)`
    );

    const created = db.prepare('SELECT * FROM customer_statements WHERE id = ?').get(result.lastInsertRowid);
    res.status(201).json({
      success: true,
      statement: { ...created, entries: cleanEntries }
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// GET /api/statements/:id/pdf - Stream multi-page Statement PDF
router.get('/:id/pdf', async (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM customer_statements WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) {
      return res.status(404).json({ error: 'Statement not found' });
    }

    const settingsRows = db.prepare('SELECT key, value FROM settings').all();
    const settings = {};
    settingsRows.forEach(r => settings[r.key] = r.value);
    const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(req.user.id);
    userRows.forEach(r => settings[r.key] = r.value);

    const format = String(req.query.format || row.paper_format || 'A4').toUpperCase() === 'A5' ? 'A5' : 'A4';
    const statementData = {
      ...row,
      paper_format: format,
      entries: JSON.parse(row.entries_json || '[]')
    };

    const filename = getStatementPdfFilename(statementData.customer_name, statementData.statement_number);
    const disposition = req.query.download === 'true' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await generateStatementPdf(statementData, settings, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).json({ error: err.message });
    }
  }
});

// DELETE /api/statements/:id - Delete statement
router.delete('/:id', (req, res) => {
  try {
    const row = db.prepare('SELECT * FROM customer_statements WHERE id = ? AND user_id = ?').get(req.params.id, req.user.id);
    if (!row) {
      return res.status(404).json({ error: 'Statement not found' });
    }
    db.prepare('DELETE FROM customer_statements WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
