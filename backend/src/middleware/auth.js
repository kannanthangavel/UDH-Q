const { db } = require('../db/database');
const { verifyTimingSafeString } = require('../utils/security');

const SESSION_COOKIE_NAME = 'ud_qm_session';

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  const pairs = cookieHeader.split(';');
  for (const pair of pairs) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key) {
      try {
        cookies[key] = decodeURIComponent(val);
      } catch {
        cookies[key] = val;
      }
    }
  }
  return cookies;
}

function isRequestSecure(req) {
  return Boolean(
    req.secure ||
    req.headers['x-forwarded-proto'] === 'https' ||
    (req.headers['cf-visitor'] && String(req.headers['cf-visitor']).includes('https'))
  );
}

function getSessionCookieOptions(req) {
  const secure = isRequestSecure(req);
  return {
    httpOnly: true,
    secure,
    sameSite: secure ? 'none' : 'lax',
    path: '/',
    maxAge: 30 * 24 * 60 * 60 * 1000
  };
}

function securityHeadersMiddleware(req, res, next) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-XSS-Protection', '0');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  if (isRequestSecure(req)) {
    res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  next();
}

function extractSessionToken(req) {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  if (req.headers['x-auth-token']) {
    const token = String(req.headers['x-auth-token']).trim();
    if (token) return token;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE_NAME]) {
    return cookies[SESSION_COOKIE_NAME];
  }
  return null;
}

function authMiddleware(req, res, next) {
  req.user = null;
  req.authError = null;
  req.isApiKey = false;

  // 1. Check API Key (External n8n / webhook server-to-server integrations)
  const apiKeyHeader = req.headers['x-api-key'];
  if (apiKeyHeader) {
    const storedKeyRow = db.prepare("SELECT value FROM settings WHERE key = 'api_key'").get();
    if (storedKeyRow && storedKeyRow.value && verifyTimingSafeString(apiKeyHeader, storedKeyRow.value)) {
      const adminUser = db.prepare("SELECT id, name, email, role, phone, division, designation, avatar_url FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
      req.user = adminUser || { id: 1, name: 'API Integration', email: 'api@udhayam.com', role: 'admin' };
      req.isApiKey = true;
      return next();
    }
    req.authError = 'INVALID_API_KEY';
    return next();
  }

  // 2. Check Session Token (Bearer header, x-auth-token, or HttpOnly cookie)
  const token = extractSessionToken(req);
  if (token) {
    const session = db.prepare(`
      SELECT s.token, s.user_id, s.expires_at, s.revoked_at, s.last_active_at,
             u.id as uid, u.name, u.email, u.role, u.phone, u.division, u.designation, u.avatar_url
      FROM user_sessions s
      JOIN users u ON s.user_id = u.id
      WHERE s.token = ?
        AND s.revoked_at IS NULL
        AND datetime(s.expires_at) > datetime('now')
    `).get(token);

    if (session) {
      // Throttle last_active_at updates to at most once every 60 seconds
      const lastActiveMs = session.last_active_at ? Date.parse(`${session.last_active_at}Z`) : 0;
      if (!lastActiveMs || Date.now() - lastActiveMs > 60000) {
        try {
          db.prepare("UPDATE user_sessions SET last_active_at = datetime('now') WHERE token = ?").run(token);
        } catch {}
      }

      req.user = {
        id: session.uid,
        name: session.name,
        email: session.email,
        role: session.role,
        phone: session.phone || '',
        division: session.division || 'Paint Division',
        designation: session.designation || '',
        avatar_url: session.avatar_url,
        token: session.token
      };
      return next();
    }

    req.authError = 'SESSION_REVOKED_OR_EXPIRED';
    return next();
  }

  // 3. Unauthenticated request — do NOT fall back to Master Admin!
  return next();
}

function requireAuth(req, res, next) {
  if (!req.user) {
    if (req.authError === 'SESSION_REVOKED_OR_EXPIRED') {
      return res.status(401).json({
        error: 'Session has expired or was revoked. Please sign in again.',
        code: 'SESSION_REVOKED_OR_EXPIRED'
      });
    }
    if (req.authError === 'INVALID_API_KEY') {
      return res.status(401).json({
        error: 'Invalid API key provided.',
        code: 'INVALID_API_KEY'
      });
    }
    return res.status(401).json({
      error: 'Authentication required. Please log in.',
      code: 'AUTH_REQUIRED'
    });
  }
  next();
}

function requireAdmin(req, res, next) {
  if (!req.user) {
    return requireAuth(req, res, next);
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({
      error: 'Admin privileges are required to perform this action',
      code: 'FORBIDDEN'
    });
  }
  next();
}

function sanitizeProduct(product, isAdminArg = null) {
  if (!product) return null;
  const copy = { ...product };
  const isStaff = isAdminArg === false || copy.userRole === 'staff' || (copy._role && copy._role !== 'admin');
  if (isStaff) {
    delete copy.purc_rate;
    delete copy.dpl;
    delete copy.cost;
  }
  return copy;
}

function sanitizeProducts(products, user) {
  if (!Array.isArray(products)) return [];
  const isAdmin = user === true || (user && user.role === 'admin');
  if (isAdmin) return products;

  return products.map((p) => {
    const copy = { ...p };
    delete copy.purc_rate;
    delete copy.dpl;
    delete copy.cost;
    return copy;
  });
}

module.exports = {
  SESSION_COOKIE_NAME,
  parseCookies,
  getSessionCookieOptions,
  securityHeadersMiddleware,
  authMiddleware,
  requireAuth,
  requireAdmin,
  sanitizeProduct,
  sanitizeProducts
};
