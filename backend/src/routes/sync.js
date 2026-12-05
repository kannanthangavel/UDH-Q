const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { getStorageBackendInfo } = require('../services/cloudFileService');
const { subscribeUserStream, getLatestSyncState, publishSyncEvent } = require('../services/syncService');

router.use(requireAuth);

// GET /api/sync/stream - Real-time per-user SSE stream for instant cross-device updates
router.get('/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }

  const deviceId = String(req.query.deviceId || req.headers['x-device-id'] || '');
  const unsubscribe = subscribeUserStream(req.user.id, res, deviceId);

  const initialState = getLatestSyncState(req.user.id, 0);
  res.write(`event: connected\ndata: ${JSON.stringify({ ...initialState, storage: getStorageBackendInfo() })}\n\n`);

  const heartbeat = setInterval(() => {
    try {
      res.write(`: keepalive ${Date.now()}\n\n`);
    } catch {
      clearInterval(heartbeat);
      unsubscribe();
    }
  }, 25000);
  if (typeof heartbeat.unref === 'function') {
    heartbeat.unref();
  }

  req.on('close', () => {
    clearInterval(heartbeat);
    unsubscribe();
  });
});

// GET /api/sync/state - Polling & reconnect catch-up endpoint
router.get('/state', (req, res) => {
  const since = Number(req.query.since || 0);
  const state = getLatestSyncState(req.user.id, Number.isFinite(since) ? since : 0);

  const activePriceList = db.prepare(`
    SELECT id, name, version, item_count, updated_at, file_id
    FROM price_lists
    WHERE user_id = ? AND is_active = 1 AND status != 'deleted'
    ORDER BY id DESC LIMIT 1
  `).get(req.user.id) || null;

  const draftRow = db.prepare(`
    SELECT version, updated_at FROM quotation_drafts WHERE user_id = ?
  `).get(req.user.id) || null;

  res.json({
    ...state,
    storage: getStorageBackendInfo(),
    activePriceList,
    draftVersion: draftRow ? draftRow.version : 0,
    draftUpdatedAt: draftRow ? draftRow.updated_at : null
  });
});

// GET /api/sync/draft - Fetch server-persisted active quotation draft
router.get('/draft', (req, res) => {
  const row = db.prepare('SELECT draft_json, version, updated_at FROM quotation_drafts WHERE user_id = ?').get(req.user.id);
  if (!row) {
    return res.json({ draft: null, version: 0, updated_at: null });
  }
  try {
    return res.json({
      draft: JSON.parse(row.draft_json),
      version: row.version,
      updated_at: row.updated_at
    });
  } catch {
    return res.json({ draft: null, version: row.version, updated_at: row.updated_at });
  }
});

// PUT /api/sync/draft - Save active quotation draft to cloud with optimistic concurrency protection
router.put('/draft', (req, res) => {
  const { draft, expected_version } = req.body || {};
  if (!draft || typeof draft !== 'object') {
    return res.status(400).json({ error: 'Valid draft payload is required.' });
  }

  const existing = db.prepare('SELECT draft_json, version, updated_at FROM quotation_drafts WHERE user_id = ?').get(req.user.id);
  if (existing && expected_version != null && Number(expected_version) !== Number(existing.version)) {
    let latestDraft = null;
    try { latestDraft = JSON.parse(existing.draft_json); } catch {}
    return res.status(409).json({
      error: 'A newer quotation draft was saved from another device. Reload the latest draft or choose to overwrite.',
      code: 'VERSION_CONFLICT',
      latestVersion: existing.version,
      latestUpdatedAt: existing.updated_at,
      latestDraft
    });
  }

  const nextVersion = existing ? Number(existing.version) + 1 : 1;
  db.prepare(`
    INSERT INTO quotation_drafts (user_id, draft_json, version, updated_at)
    VALUES (?, ?, ?, datetime('now'))
    ON CONFLICT(user_id) DO UPDATE SET
      draft_json = excluded.draft_json,
      version = excluded.version,
      updated_at = datetime('now')
  `).run(req.user.id, JSON.stringify(draft), nextVersion);

  const saved = db.prepare('SELECT version, updated_at FROM quotation_drafts WHERE user_id = ?').get(req.user.id);
  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'draft', action: 'updated', entityId: req.user.id, version: saved.version, sourceDevice });

  res.json({ success: true, version: saved.version, updated_at: saved.updated_at });
});

// DELETE /api/sync/draft - Clear server quotation draft after saving or discarding
router.delete('/draft', (req, res) => {
  db.prepare('DELETE FROM quotation_drafts WHERE user_id = ?').run(req.user.id);
  const sourceDevice = req.headers['x-device-id'] || null;
  publishSyncEvent({ userId: req.user.id, module: 'draft', action: 'cleared', entityId: req.user.id, version: 0, sourceDevice });
  res.json({ success: true });
});

module.exports = router;
