const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { db, logAudit } = require('../db/database');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { getUploadsSubdir } = require('../utils/storagePaths');
const { storeUploadedFile } = require('../services/cloudFileService');
const { publishSyncEvent } = require('../services/syncService');

router.use(requireAuth);

// Multer storage for logo / company profile image upload
const logoStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, getUploadsSubdir('logos'));
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const uniqueName = `company_logo_${Date.now()}${ext}`;
    cb(null, uniqueName);
  }
});

const uploadLogo = multer({
  storage: logoStorage,
  limits: { fileSize: 5 * 1024 * 1024 }, // 5MB max
  fileFilter: (req, file, cb) => {
    const allowedExts = ['.png', '.jpg', '.jpeg', '.webp', '.svg'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedExts.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only PNG, JPG, WEBP, and SVG image files are allowed.'));
    }
  }
});

// Multer storage for manual UPI payment QR code upload
const qrStorage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, getUploadsSubdir('qr'));
  },
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const uniqueName = `payment_qr_${Date.now()}${ext}`;
    cb(null, uniqueName);
  }
});

const uploadQr = multer({
  storage: qrStorage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedExts = ['.png', '.jpg', '.jpeg', '.webp'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowedExts.includes(ext)) {
      cb(null, true);
    } else {
      cb(new Error('Only PNG, JPG, and WEBP image files are allowed for payment QR codes.'));
    }
  }
});

// GET /api/settings - Get global settings merged with user's synced personal preferences
router.get('/', (req, res) => {
  const rows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  rows.forEach(r => settings[r.key] = r.value);

  const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(req.user.id);
  const userPreferences = {};
  userRows.forEach(r => {
    settings[r.key] = r.value;
    userPreferences[r.key] = r.value;
  });

  res.json({ settings, userPreferences });
});

// POST /api/settings/preferences - Save personal user preferences synced across all user's devices
router.post('/preferences', (req, res) => {
  const updates = req.body;
  if (!updates || typeof updates !== 'object') {
    return res.status(400).json({ error: 'Preferences object required' });
  }

  const upsertUser = db.prepare(`
    INSERT INTO user_settings (user_id, key, value, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);

  const tx = db.transaction(() => {
    for (const [key, value] of Object.entries(updates)) {
      upsertUser.run(req.user.id, key, String(value ?? ''));
    }
  });
  tx();

  const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(req.user.id);
  const userPreferences = {};
  userRows.forEach(r => { userPreferences[r.key] = r.value; });

  publishSyncEvent({
    userId: req.user.id,
    module: 'settings',
    action: 'preferences_updated',
    entityId: req.user.id,
    sourceDevice: req.headers['x-device-id'] || null
  });

  res.json({ success: true, userPreferences, message: 'Preferences synced successfully' });
});

// POST /api/settings - Update application settings (Admin only)
router.post('/', requireAdmin, (req, res) => {
  const updates = req.body;
  if (!updates || typeof updates !== 'object') {
    return res.status(400).json({ error: 'Settings object required' });
  }

  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);

  const transaction = db.transaction(() => {
    for (const [key, value] of Object.entries(updates)) {
      upsert.run(key, String(value ?? ''));
    }

    logAudit(
      req.user?.id || 1,
      req.user?.email || 'kids@udhayam.com',
      req.user?.role || 'admin',
      'UPDATE_SETTINGS',
      'SETTINGS',
      'general',
      `Updated settings: ${Object.keys(updates).join(', ')}`
    );
  });

  transaction();

  const rows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  rows.forEach(r => settings[r.key] = r.value);
  const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(req.user.id);
  userRows.forEach(r => settings[r.key] = r.value);

  publishSyncEvent({
    userId: req.user.id,
    module: 'settings',
    action: 'updated',
    entityId: 'general',
    sourceDevice: req.headers['x-device-id'] || null
  });

  res.json({ success: true, settings, message: 'Settings updated successfully' });
});

// Robust upload middlewares accepting any file field name (logo, qr, qr_code, file)
const logoUploadMiddleware = (req, res, next) => {
  uploadLogo.any()(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (req.files && req.files.length > 0) {
      req.file = req.files[0];
    }
    next();
  });
};

const qrUploadMiddleware = (req, res, next) => {
  uploadQr.any()(req, res, (err) => {
    if (err) return res.status(400).json({ error: err.message });
    if (req.files && req.files.length > 0) {
      req.file = req.files[0];
    }
    next();
  });
};

// POST /api/settings/logo - Upload company logo / profile image
router.post('/logo', requireAdmin, logoUploadMiddleware, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Please choose an image file to upload.' });
  }

  const filename = req.file.filename;
  let base64Data = '';
  let storedLogo = null;
  try {
    const fileBuf = fs.readFileSync(req.file.path);
    const mime = req.file.mimetype || 'image/png';
    base64Data = `data:${mime};base64,${fileBuf.toString('base64')}`;
    storedLogo = await storeUploadedFile({
      userId: req.user.id,
      category: 'branding_logo',
      buffer: fileBuf,
      originalFilename: req.file.originalname || filename,
      mimeType: mime,
      version: 1
    });
  } catch (err) {
    console.warn('Failed to persist logo:', err.message);
  }

  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);

  upsert.run('company_logo', filename);
  if (base64Data) {
    upsert.run('company_logo_data', base64Data);
  }
  if (storedLogo?.id) {
    upsert.run('company_logo_file_id', String(storedLogo.id));
  }

  logAudit(
    req.user?.id || 1,
    req.user?.email || 'kids@udhayam.com',
    req.user?.role || 'admin',
    'UPLOAD_LOGO',
    'SETTINGS',
    'logo',
    `Uploaded new company logo: ${filename}`
  );

  publishSyncEvent({ userId: req.user.id, module: 'settings', action: 'logo_updated', sourceDevice: req.headers['x-device-id'] || null });

  res.json({
    success: true,
    filename,
    company_logo_data: base64Data || undefined,
    url: storedLogo?.id ? `/api/files/${storedLogo.id}/download` : `/uploads/logos/${filename}`,
    message: 'Company logo uploaded and updated successfully'
  });
});

// DELETE /api/settings/logo - Reset to official default logo
router.delete('/logo', requireAdmin, (req, res) => {
  db.prepare(`
    UPDATE settings SET value = 'udhayam_logo.png', updated_at = datetime('now')
    WHERE key = 'company_logo'
  `).run();

  db.prepare(`
    UPDATE settings SET value = '', updated_at = datetime('now')
    WHERE key = 'company_logo_data'
  `).run();

  logAudit(
    req.user?.id || 1,
    req.user?.email || 'kids@udhayam.com',
    req.user?.role || 'admin',
    'RESET_LOGO',
    'SETTINGS',
    'logo',
    'Reset company logo to default udhayam_logo.png'
  );

  publishSyncEvent({ userId: req.user.id, module: 'settings', action: 'logo_reset', sourceDevice: req.headers['x-device-id'] || null });

  res.json({
    success: true,
    filename: 'udhayam_logo.png',
    url: '/uploads/logos/udhayam_logo.png',
    message: 'Reset to default official Udhayam Agencies logo'
  });
});

// POST /api/settings/qr-code - Upload manual payment UPI QR code image
router.post('/qr-code', requireAdmin, qrUploadMiddleware, async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'Please choose a QR code image file to upload.' });
  }

  const filename = req.file.filename;
  let base64Data = '';
  let storedQr = null;
  try {
    const fileBuf = fs.readFileSync(req.file.path);
    const mime = req.file.mimetype || 'image/png';
    base64Data = `data:${mime};base64,${fileBuf.toString('base64')}`;
    storedQr = await storeUploadedFile({
      userId: req.user.id,
      category: 'branding_qr',
      buffer: fileBuf,
      originalFilename: req.file.originalname || filename,
      mimeType: mime,
      version: 1
    });
  } catch (err) {
    console.warn('Failed to persist QR:', err.message);
  }

  const upsert = db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES (?, ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `);

  upsert.run('payment_qr_code', filename);
  if (base64Data) {
    upsert.run('payment_qr_code_data', base64Data);
  }
  if (storedQr?.id) {
    upsert.run('payment_qr_file_id', String(storedQr.id));
  }

  logAudit(
    req.user?.id || 1,
    req.user?.email || 'kids@udhayam.com',
    req.user?.role || 'admin',
    'UPLOAD_QR_CODE',
    'SETTINGS',
    'qr_code',
    `Uploaded manual payment UPI QR code: ${filename}`
  );

  publishSyncEvent({ userId: req.user.id, module: 'settings', action: 'qr_updated', sourceDevice: req.headers['x-device-id'] || null });

  res.json({
    success: true,
    filename,
    payment_qr_code_data: base64Data || undefined,
    url: storedQr?.id ? `/api/files/${storedQr.id}/download` : `/uploads/qr/${filename}`,
    message: 'Payment UPI QR code uploaded and attached successfully'
  });
});

// DELETE /api/settings/qr-code - Reset to default generated UPI QR code
router.delete('/qr-code', requireAdmin, (req, res) => {
  db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES ('payment_qr_code', 'default_upi_qr.png', datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = 'default_upi_qr.png', updated_at = datetime('now')
  `).run();

  db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES ('payment_qr_code_data', '', datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = '', updated_at = datetime('now')
  `).run();

  logAudit(
    req.user?.id || 1,
    req.user?.email || 'kids@udhayam.com',
    req.user?.role || 'admin',
    'RESET_QR_CODE',
    'SETTINGS',
    'qr_code',
    'Reset payment QR code to default'
  );

  res.json({
    success: true,
    filename: 'default_upi_qr.png',
    url: '/uploads/qr/default_upi_qr.png',
    message: 'Reset payment QR code to default UPI QR'
  });
});

// GET /api/settings/api-key - Retrieve current API Key for n8n / external webhook integrations (Admin only)
router.get('/api-key', requireAdmin, (req, res) => {
  let row = db.prepare("SELECT value FROM settings WHERE key = 'api_key'").get();
  if (!row || !row.value) {
    const generated = 'udqm_live_' + crypto.randomBytes(24).toString('hex');
    db.prepare(`
      INSERT INTO settings (key, value, updated_at)
      VALUES ('api_key', ?, datetime('now'))
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
    `).run(generated);
    row = { value: generated };
  }

  const origin = req.protocol + '://' + req.get('host');
  res.json({
    success: true,
    apiKey: row.value,
    endpoints: {
      parseMessage: `${origin}/api/whatsapp/parse`,
      createQuotation: `${origin}/api/quotations`,
      getQuotation: `${origin}/api/quotations/:id`,
      getQuotationPdf: `${origin}/api/quotations/:id/pdf`,
      searchProducts: `${origin}/api/products`
    }
  });
});

// POST /api/settings/api-key/regenerate - Regenerate API Key (Admin only)
router.post('/api-key/regenerate', requireAdmin, (req, res) => {
  const newApiKey = 'udqm_live_' + crypto.randomBytes(24).toString('hex');
  db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES ('api_key', ?, datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')
  `).run(newApiKey);

  logAudit(
    req.user?.id || 1,
    req.user?.email || 'kids@udhayam.com',
    req.user?.role || 'admin',
    'REGENERATE_API_KEY',
    'SETTINGS',
    'api_key',
    'Regenerated UD-QM API Key for n8n automation'
  );

  res.json({
    success: true,
    apiKey: newApiKey,
    message: 'New API Key generated successfully'
  });
});

module.exports = router;
