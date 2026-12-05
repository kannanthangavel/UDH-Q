const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { getStorageBackendInfo, readStoredFile } = require('../services/cloudFileService');

router.use(requireAuth);

// GET /api/files/storage-status
router.get('/storage-status', (req, res) => {
  res.json(getStorageBackendInfo());
});

// GET /api/files - List uploaded cloud files owned by authenticated user (metadata only)
router.get('/', (req, res) => {
  const files = db.prepare(`
    SELECT id, user_id, category, original_filename, storage_key, storage_provider, mime_type, file_size, file_hash, version, status, created_at, updated_at
    FROM file_objects
    WHERE user_id = ? AND status != 'deleted'
    ORDER BY id DESC
    LIMIT 100
  `).all(req.user.id);

  res.json({ files, storage: getStorageBackendInfo() });
});

// GET /api/files/:id/download - Authenticated ownership-checked download
router.get('/:id/download', async (req, res) => {
  try {
    const fileId = Number(req.params.id);
    if (!Number.isInteger(fileId) || fileId <= 0) {
      return res.status(400).json({ error: 'Invalid file ID' });
    }

    const stored = await readStoredFile(fileId, req.user.id);
    if (!stored || !stored.buffer) {
      return res.status(404).json({ error: 'File not found or not accessible for this account.' });
    }

    const safeName = String(stored.meta.original_filename || `file-${fileId}`).replace(/["\r\n]/g, '_');
    res.setHeader('Content-Type', stored.meta.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}"`);
    res.setHeader('Content-Length', stored.buffer.length);
    if (stored.meta.file_hash) {
      res.setHeader('X-File-Hash', stored.meta.file_hash);
    }
    return res.send(stored.buffer);
  } catch (err) {
    console.error('[FILE DOWNLOAD ERROR]', err);
    return res.status(500).json({ error: 'Failed to retrieve stored file: ' + err.message });
  }
});

module.exports = router;
