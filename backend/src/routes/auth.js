const express = require('express');
const router = express.Router();
const { db, logAudit } = require('../db/database');
const { verifyPassword, needsPasswordRehash, generateToken, hashPassword } = require('../utils/security');
const {
  SESSION_COOKIE_NAME,
  getSessionCookieOptions,
  requireAdmin,
  requireAuth
} = require('../middleware/auth');
const {
  buildSessionMeta,
  getTurnstileConfig,
  verifyTurnstileToken,
  checkLoginRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  dispatchSecurityAlert,
  recordLoginEvent
} = require('../services/securityService');
const { publishSyncEvent } = require('../services/syncService');

function formatUserResponse(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    phone: user.phone || '',
    division: user.division || 'Paint Division',
    designation: user.designation || '',
    avatar_url: user.avatar_url || null,
    version: user.version || 1,
    updated_at: user.updated_at || null
  };
}

// GET /api/auth/turnstile-config - Public non-secret site key for login challenge
router.get('/turnstile-config', (req, res) => {
  const cfg = getTurnstileConfig();
  res.json({
    enabled: cfg.enabled,
    configured: cfg.configured,
    siteKey: cfg.enabled ? cfg.siteKey : ''
  });
});

// POST /api/auth/login - Authenticated session with rate limiting, lockout, Turnstile & Geo/Device audit
router.post('/login', async (req, res) => {
  const { email, username, password, turnstileToken } = req.body || {};
  const identifier = (username || email || '').trim();

  if (!identifier || !password) {
    return res.status(400).json({ error: 'Username/email and password are required' });
  }

  const meta = await buildSessionMeta(req);
  const rateCheck = checkLoginRateLimit(identifier, meta.ip_address);

  const user = db.prepare(`
    SELECT * FROM users
    WHERE LOWER(email) = LOWER(?) OR LOWER(name) = LOWER(?)
    LIMIT 1
  `).get(identifier, identifier);

  if (!rateCheck.allowed) {
    await recordLoginEvent({
      user,
      emailAttempted: identifier,
      status: 'blocked',
      failureReason: rateCheck.reason,
      meta
    });
    res.setHeader('Retry-After', String(rateCheck.retryAfterSeconds));
    return res.status(429).json({
      error: rateCheck.reason,
      retryAfterSeconds: rateCheck.retryAfterSeconds
    });
  }

  if (rateCheck.progressiveDelayMs > 0) {
    await new Promise((r) => setTimeout(r, rateCheck.progressiveDelayMs));
  }

  const turnstileCheck = await verifyTurnstileToken(turnstileToken, meta.ip_address);
  if (!turnstileCheck.verified) {
    recordFailedLogin(identifier, meta.ip_address);
    await recordLoginEvent({
      user,
      emailAttempted: identifier,
      status: 'failed',
      failureReason: 'turnstile_failed',
      meta
    });
    return res.status(400).json({ error: turnstileCheck.error });
  }

  if (!user || !verifyPassword(password, user.password_hash)) {
    const attemptCount = recordFailedLogin(identifier, meta.ip_address);
    await recordLoginEvent({
      user,
      emailAttempted: identifier,
      status: 'failed',
      failureReason: 'invalid_credentials',
      meta
    });
    const remaining = Math.max(0, 5 - attemptCount);
    return res.status(401).json({
      error: remaining > 0
        ? `Invalid username or password (${remaining} attempt${remaining === 1 ? '' : 's'} remaining before temporary lock)`
        : 'Too many failed login attempts. Account temporarily locked for 15 minutes.'
    });
  }

  // Transparently upgrade legacy 1000-iter PBKDF2 hashes to 100000-iter v2 hashes
  if (needsPasswordRehash(user.password_hash)) {
    try {
      db.prepare("UPDATE users SET password_hash = ?, updated_at = datetime('now') WHERE id = ?")
        .run(hashPassword(password), user.id);
    } catch {}
  }

  clearFailedLogins(identifier, meta.ip_address);

  const token = generateToken();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(`
    INSERT INTO user_sessions (
      token, user_id, expires_at, ip_address, approx_location,
      browser, os, device_type, user_agent, last_active_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    token,
    user.id,
    expiresAt,
    meta.ip_address,
    meta.approx_location,
    meta.browser,
    meta.os,
    meta.device_type,
    meta.user_agent
  );

  const riskEval = await recordLoginEvent({
    user,
    emailAttempted: identifier,
    status: 'success',
    sessionToken: token,
    meta
  });

  logAudit(user.id, user.email, user.role, 'LOGIN', 'USER', user.id, `User ${user.name} logged in from ${meta.ip_address} (${meta.browser} on ${meta.os})`);

  res.cookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));
  res.json({
    token,
    user: formatUserResponse(user),
    sessionMeta: {
      ip_address: meta.ip_address,
      approx_location: meta.approx_location,
      browser: meta.browser,
      os: meta.os,
      isSuspicious: riskEval.isSuspicious
    }
  });
});

// POST /api/auth/quick-switch (Admin-only controlled role impersonation)
router.post('/quick-switch', requireAdmin, async (req, res) => {
  const { role } = req.body || {};
  const targetRole = role === 'admin' ? 'admin' : 'staff';

  const user = db.prepare('SELECT * FROM users WHERE role = ? ORDER BY id ASC LIMIT 1').get(targetRole);
  if (!user) {
    return res.status(404).json({ error: `User with role ${targetRole} not found` });
  }

  const meta = await buildSessionMeta(req);
  const token = generateToken();
  const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

  db.prepare(`
    INSERT INTO user_sessions (
      token, user_id, expires_at, ip_address, approx_location,
      browser, os, device_type, user_agent, last_active_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
  `).run(
    token, user.id, expiresAt,
    meta.ip_address, meta.approx_location, meta.browser, meta.os, meta.device_type, meta.user_agent
  );

  logAudit(req.user.id, req.user.email, req.user.role, 'ROLE_SWITCH', 'USER', user.id, `Admin switched session to ${user.role} (${user.name})`);

  res.cookie(SESSION_COOKIE_NAME, token, getSessionCookieOptions(req));
  res.json({
    token,
    user: formatUserResponse(user)
  });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  const token = req.user?.token;
  if (token) {
    db.prepare("UPDATE user_sessions SET revoked_at = datetime('now'), revoked_reason = 'logout' WHERE token = ?").run(token);
    logAudit(req.user.id, req.user.email, req.user.role, 'LOGOUT', 'SESSION', req.user.id, 'User logged out current device session');
  }
  const opts = getSessionCookieOptions(req);
  res.clearCookie(SESSION_COOKIE_NAME, { path: opts.path, httpOnly: opts.httpOnly, secure: opts.secure, sameSite: opts.sameSite });
  res.json({ success: true, message: 'Logged out successfully' });
});

// GET /api/auth/me - Strict session validation (never exposes default admin when unauthenticated)
router.get('/me', (req, res) => {
  if (!req.user) {
    return res.status(401).json({
      user: null,
      isAuthenticated: false,
      error: req.authError === 'SESSION_REVOKED_OR_EXPIRED'
        ? 'Session expired or revoked. Please sign in again.'
        : 'Not authenticated'
    });
  }
  const freshUser = db.prepare(`
    SELECT id, name, email, role, phone, division, designation, avatar_url, version, updated_at
    FROM users WHERE id = ?
  `).get(req.user.id);
  if (!freshUser) {
    return res.status(401).json({ user: null, isAuthenticated: false, error: 'Account no longer exists' });
  }
  res.json({ user: formatUserResponse(freshUser), isAuthenticated: true });
});

// GET /api/auth/users (Admin only)
router.get('/users', requireAdmin, (req, res) => {
  const users = db.prepare(`
    SELECT id, name, email, role, phone, division, designation, avatar_url, created_at, updated_at
    FROM users ORDER BY id ASC
  `).all();
  res.json({ users });
});

// POST /api/auth/users (Admin only)
router.post('/users', requireAdmin, (req, res) => {
  const { name, email, password, role, phone, division, designation } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email, and password are required' });
  }
  if (String(password).length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long' });
  }

  const normalizedRole = role === 'admin' ? 'admin' : 'staff';
  const cleanName = String(name).trim();
  const cleanEmail = String(email).toLowerCase().trim();
  try {
    const result = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, phone, division, designation)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      cleanName,
      cleanEmail,
      hashPassword(password),
      normalizedRole,
      phone ? String(phone).trim() : null,
      division ? String(division).trim() : 'Paint Division',
      designation ? String(designation).trim() : (normalizedRole === 'admin' ? 'Administrator' : 'Sales Staff')
    );

    logAudit(req.user.id, req.user.email, req.user.role, 'CREATE_USER', 'USER', result.lastInsertRowid, `Created user ${cleanEmail} with role ${normalizedRole}`);

    res.json({
      success: true,
      user: {
        id: result.lastInsertRowid,
        name: cleanName,
        email: cleanEmail,
        role: normalizedRole,
        phone: phone || '',
        division: division || 'Paint Division',
        designation: designation || ''
      }
    });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint')) {
      return res.status(400).json({ error: 'A user with this email already exists' });
    }
    res.status(500).json({ error: 'Failed to create user' });
  }
});

// PUT /api/auth/profile - Persistent authenticated profile update with optimistic concurrency check
router.put('/profile', requireAuth, async (req, res) => {
  const userId = req.user.id;
  const { name, email, password, phone, division, designation, expected_version } = req.body || {};

  if (!name || !String(name).trim() || !email || !String(email).trim()) {
    return res.status(400).json({ error: 'Name and email are required' });
  }

  const currentProfile = db.prepare(`
    SELECT id, name, email, role, phone, division, designation, avatar_url, version, updated_at
    FROM users WHERE id = ?
  `).get(userId);
  if (!currentProfile) {
    return res.status(404).json({ error: 'User account not found' });
  }

  if (expected_version != null && Number(expected_version) !== Number(currentProfile.version || 1)) {
    return res.status(409).json({
      error: 'Your profile was updated from another device. Latest profile loaded.',
      code: 'VERSION_CONFLICT',
      latestRecord: formatUserResponse(currentProfile)
    });
  }

  const cleanName = String(name).trim();
  const cleanEmail = String(email).toLowerCase().trim();
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(cleanEmail)) {
    return res.status(400).json({ error: 'Please provide a valid email address' });
  }

  if (password && String(password).trim() && String(password).trim().length < 6) {
    return res.status(400).json({ error: 'Password must be at least 6 characters long' });
  }

  try {
    if (password && String(password).trim()) {
      db.prepare(`
        UPDATE users
        SET name = ?, email = ?, phone = ?, division = ?, designation = ?, password_hash = ?,
            version = COALESCE(version, 1) + 1, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        cleanName,
        cleanEmail,
        phone !== undefined ? String(phone).trim() : (req.user.phone || ''),
        division !== undefined ? String(division).trim() : (req.user.division || 'Paint Division'),
        designation !== undefined ? String(designation).trim() : (req.user.designation || ''),
        hashPassword(String(password).trim()),
        userId
      );
    } else {
      db.prepare(`
        UPDATE users
        SET name = ?, email = ?, phone = ?, division = ?, designation = ?,
            version = COALESCE(version, 1) + 1, updated_at = datetime('now')
        WHERE id = ?
      `).run(
        cleanName,
        cleanEmail,
        phone !== undefined ? String(phone).trim() : (req.user.phone || ''),
        division !== undefined ? String(division).trim() : (req.user.division || 'Paint Division'),
        designation !== undefined ? String(designation).trim() : (req.user.designation || ''),
        userId
      );
    }

    const updated = db.prepare(`
      SELECT id, name, email, role, phone, division, designation, avatar_url, version, updated_at
      FROM users WHERE id = ?
    `).get(userId);

    logAudit(userId, updated.email, updated.role, 'UPDATE_PROFILE', 'USER', userId, `Updated profile for ${updated.name} (${updated.email})`);
    await dispatchSecurityAlert({
      userId,
      alertType: 'profile_changed',
      severity: 'info',
      title: 'Profile Information Updated',
      message: `Your account profile (${updated.name}, ${updated.email}) was updated.`,
      metadata: { updated_at: updated.updated_at }
    });

    publishSyncEvent({
      userId,
      module: 'profile',
      action: 'updated',
      entityId: userId,
      version: updated.version || 1,
      sourceDevice: req.headers['x-device-id'] || null
    });

    res.json({
      success: true,
      user: formatUserResponse(updated),
      message: 'Profile updated successfully'
    });
  } catch (err) {
    if (err.message.includes('UNIQUE constraint')) {
      return res.status(400).json({ error: 'A user with this email already exists' });
    }
    res.status(500).json({ error: 'Failed to update profile: ' + err.message });
  }
});

// POST /api/auth/change-password - Change current authenticated user password
router.post('/change-password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = req.body || {};
  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: 'Current password and new password are required' });
  }

  const userId = req.user.id;
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) {
    return res.status(404).json({ error: 'User account not found' });
  }

  if (!verifyPassword(currentPassword, user.password_hash)) {
    return res.status(400).json({ error: 'Current password is incorrect' });
  }

  if (String(newPassword).length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters long' });
  }

  db.prepare(`
    UPDATE users
    SET password_hash = ?, updated_at = datetime('now')
    WHERE id = ?
  `).run(hashPassword(newPassword), userId);

  logAudit(userId, user.email, user.role, 'CHANGE_PASSWORD', 'USER', userId, `Changed password for user ${user.name}`);
  await dispatchSecurityAlert({
    userId,
    alertType: 'password_changed',
    severity: 'warning',
    title: 'Account Password Changed',
    message: `The password for ${user.email} was changed. If this wasn't you, log out all other devices immediately.`,
    metadata: {}
  });

  res.json({ success: true, message: 'Password changed successfully' });
});

module.exports = router;
