const { db } = require('../db/database');

// Per-user SSE subscriber streams: Map<userId, Set<{ res, deviceId }>>
const userStreams = new Map();

function publishSyncEvent({ userId, module, action = 'updated', entityId = null, version = null, sourceDevice = null }) {
  if (!userId) return null;

  let seq = 0;
  try {
    const info = db.prepare(`
      INSERT INTO sync_events (user_id, module, action, entity_id, version, source_device)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(userId, module, action, entityId != null ? String(entityId) : null, version, sourceDevice);
    seq = Number(info.lastInsertRowid || 0);
  } catch (err) {
    console.warn('[SYNC EVENT LOG WARNING]', err.message);
  }

  const payload = {
    seq,
    userId,
    module,
    action,
    entityId,
    version,
    sourceDevice,
    timestamp: new Date().toISOString()
  };

  const subs = userStreams.get(userId);
  if (subs && subs.size > 0) {
    const frame = `event: sync\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const sub of subs) {
      try {
        sub.res.write(frame);
      } catch {
        subs.delete(sub);
      }
    }
  }

  return payload;
}

function subscribeUserStream(userId, res, deviceId = '') {
  if (!userStreams.has(userId)) {
    userStreams.set(userId, new Set());
  }
  const entry = { res, deviceId };
  userStreams.get(userId).add(entry);

  return () => {
    const set = userStreams.get(userId);
    if (set) {
      set.delete(entry);
      if (set.size === 0) userStreams.delete(userId);
    }
  };
}

function getLatestSyncState(userId, sinceSeq = 0) {
  const latestRow = db.prepare('SELECT COALESCE(MAX(id), 0) as latest_seq FROM sync_events WHERE user_id = ?').get(userId);
  const events = sinceSeq > 0
    ? db.prepare(`
        SELECT id as seq, module, action, entity_id as entityId, version, source_device as sourceDevice, created_at as timestamp
        FROM sync_events
        WHERE user_id = ? AND id > ?
        ORDER BY id ASC
        LIMIT 100
      `).all(userId, sinceSeq)
    : [];

  return {
    latestSeq: Number(latestRow?.latest_seq || 0),
    events,
    activeConnections: userStreams.get(userId)?.size || 0,
    serverTime: new Date().toISOString()
  };
}

module.exports = {
  publishSyncEvent,
  subscribeUserStream,
  getLatestSyncState
};
