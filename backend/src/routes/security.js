const express = require('express');
const router = express.Router();
const { db, logAudit } = require('../db/database');
const { requireAuth, SESSION_COOKIE_NAME, getSessionCookieOptions } = require('../middleware/auth');

// GET /api/security/overview - Unified security dashboard data scoped to authenticated user
router.get('/overview', requireAuth, (req, res) => {
  const userId = req.user.id;
  const currentToken = req.user.token;

  const sessions = db.prepare(`
    SELECT token, user_id, ip_address, approx_location, browser, os, device_type,
           created_at, last_active_at, expires_at, revoked_at, revoked_reason
    FROM user_sessions
    WHERE user_id = ?
      AND revoked_at IS NULL
      AND datetime(expires_at) > datetime('now')
    ORDER BY COALESCE(last_active_at, created_at) DESC
    LIMIT 50
  `).all(userId).map((s) => ({
    session_id: s.token.slice(0, 12) + '...',
    token_id: s.token,
    is_current: Boolean(currentToken && s.token === currentToken),
    ip_address: s.ip_address || 'Unknown',
    approx_location: s.approx_location || 'Unknown Location',
    browser: s.browser || 'Unknown Browser',
    os: s.os || 'Unknown OS',
    device_type: s.device_type || 'Desktop',
    created_at: s.created_at,
    last_active_at: s.last_active_at || s.created_at,
    expires_at: s.expires_at
  }));

  const loginHistory = db.prepare(`
    SELECT id, email_attempted, status, failure_reason, session_token,
           ip_address, approx_location, browser, os, device_type,
           is_suspicious, suspicious_reason, created_at
    FROM login_history
    WHERE user_id = ?
    ORDER BY datetime(created_at) DESC, id DESC
    LIMIT 50
  `).all(userId).map((row) => ({
    ...row,
    session_id: row.session_token ? `${row.session_token.slice(0, 12)}...` : null,
    session_token: undefined
  }));

  const alerts = db.prepare(`
    SELECT id, alert_type, severity, title, message, metadata_json, email_status, is_read, created_at
    FROM security_alerts
    WHERE user_id = ?
    ORDER BY datetime(created_at) DESC, id DESC
    LIMIT 30
  `).all(userId);

  const unreadAlerts = alerts.filter((a) => !a.is_read).length;

  const activityLogs = db.prepare(`
    SELECT id, action, entity, entity_id, details, timestamp as created_at
    FROM audit_logs
    WHERE user_id = ?
    ORDER BY datetime(timestamp) DESC, id DESC
    LIMIT 60
  `).all(userId);

  res.json({
    sessions,
    loginHistory,
    alerts,
    unreadAlerts,
    activityLogs
  });
});

// GET /api/security/sessions
router.get('/sessions', requireAuth, (req, res) => {
  const userId = req.user.id;
  const currentToken = req.user.token;

  const sessions = db.prepare(`
    SELECT token, ip_address, approx_location, browser, os, device_type,
           created_at, last_active_at, expires_at, revoked_at, revoked_reason
    FROM user_sessions
    WHERE user_id = ?
    ORDER BY COALESCE(last_active_at, created_at) DESC
    LIMIT 50
  `).all(userId).map((s) => ({
    session_id: s.token.slice(0, 12) + '...',
    token_id: s.token,
    is_current: Boolean(currentToken && s.token === currentToken),
    is_active: !s.revoked_at && Date.parse(`${s.expires_at}Z`) > Date.now(),
    ip_address: s.ip_address || 'Unknown',
    approx_location: s.approx_location || 'Unknown Location',
    browser: s.browser || 'Unknown Browser',
    os: s.os || 'Unknown OS',
    device_type: s.device_type || 'Desktop',
    created_at: s.created_at,
    last_active_at: s.last_active_at || s.created_at,
    expires_at: s.expires_at,
    revoked_at: s.revoked_at,
    revoked_reason: s.revoked_reason
  }));

  res.json({ sessions });
});

// POST /api/security/sessions/logout-current - Logout This Device
router.post('/sessions/logout-current', requireAuth, (req, res) => {
  const token = req.user.token;
  if (token) {
    db.prepare("UPDATE user_sessions SET revoked_at = datetime('now'), revoked_reason = 'logout_current_device' WHERE token = ? AND user_id = ?")
      .run(token, req.user.id);
    logAudit(req.user.id, req.user.email, req.user.role, 'LOGOUT_DEVICE', 'SESSION', req.user.id, 'Logged out current device session');
  }
  const opts = getSessionCookieOptions(req);
  res.clearCookie(SESSION_COOKIE_NAME, { path: opts.path, httpOnly: opts.httpOnly, secure: opts.secure, sameSite: opts.sameSite });
  res.json({ success: true, message: 'Current device logged out' });
});

// POST /api/security/sessions/logout-others - Logout All Other Devices immediately
router.post('/sessions/logout-others', requireAuth, (req, res) => {
  const userId = req.user.id;
  const currentToken = req.user.token || '';

  const info = db.prepare(`
    UPDATE user_sessions
    SET revoked_at = datetime('now'), revoked_reason = 'logout_all_other_devices'
    WHERE user_id = ?
      AND revoked_at IS NULL
      AND token != ?
  `).run(userId, currentToken);

  logAudit(userId, req.user.email, req.user.role, 'REVOKE_OTHER_SESSIONS', 'SESSION', userId, `Logged out ${info.changes} other active session(s)`);
  res.json({
    success: true,
    revokedCount: info.changes,
    message: `Logged out ${info.changes} other session(s) successfully`
  });
});

// POST /api/security/sessions/:tokenId/revoke - Revoke specific session
router.post('/sessions/:tokenId/revoke', requireAuth, (req, res) => {
  const { tokenId } = req.params;
  const userId = req.user.id;

  const existing = db.prepare('SELECT token, user_id FROM user_sessions WHERE token = ? AND user_id = ?').get(tokenId, userId);
  if (!existing) {
    return res.status(404).json({ error: 'Session not found' });
  }

  db.prepare("UPDATE user_sessions SET revoked_at = datetime('now'), revoked_reason = 'manual_revoke' WHERE token = ? AND user_id = ?")
    .run(tokenId, userId);

  const isCurrent = req.user.token === tokenId;
  if (isCurrent) {
    const opts = getSessionCookieOptions(req);
    res.clearCookie(SESSION_COOKIE_NAME, { path: opts.path, httpOnly: opts.httpOnly, secure: opts.secure, sameSite: opts.sameSite });
  }

  logAudit(userId, req.user.email, req.user.role, 'REVOKE_SESSION', 'SESSION', userId, `Revoked session ${tokenId.slice(0, 12)}...`);
  res.json({
    success: true,
    revokedCurrent: isCurrent,
    message: isCurrent ? 'Current session revoked' : 'Session revoked immediately'
  });
});

// POST /api/security/alerts/:id/read
router.post('/alerts/:id/read', requireAuth, (req, res) => {
  const info = db.prepare('UPDATE security_alerts SET is_read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.user.id);
  if (info.changes === 0) return res.status(404).json({ error: 'Alert not found' });
  res.json({ success: true });
});

// POST /api/security/alerts/read-all
router.post('/alerts/read-all', requireAuth, (req, res) => {
  db.prepare('UPDATE security_alerts SET is_read = 1 WHERE user_id = ?').run(req.user.id);
  res.json({ success: true });
});

module.exports = router;
