const { db } = require('../db/database');
const { getTrustedClientIp, parseUserAgent, lookupApproxLocation } = require('../utils/requestMeta');
const { decryptSecret } = require('../utils/cryptoSecrets');

const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MINUTES = 15;
const WINDOW_MINUTES = 15;

async function buildSessionMeta(req) {
  const ip_address = getTrustedClientIp(req);
  const ua = parseUserAgent(req.headers['user-agent']);
  const approx_location = await lookupApproxLocation(ip_address, req.headers);
  return {
    ip_address,
    approx_location,
    browser: ua.browser,
    os: ua.os,
    device_type: ua.device_type,
    user_agent: ua.raw
  };
}

function getTurnstileConfig() {
  let dbSecret = '';
  let dbSiteKey = '';
  let enabled = false;
  try {
    const row = db.prepare("SELECT is_enabled, config_json, secrets_enc FROM api_integrations WHERE provider_key = 'cloudflare_turnstile'").get();
    if (row) {
      enabled = Boolean(row.is_enabled);
      const cfg = JSON.parse(row.config_json || '{}');
      dbSiteKey = cfg.site_key || '';
      if (row.secrets_enc) {
        const sec = JSON.parse(decryptSecret(row.secrets_enc) || '{}');
        dbSecret = sec.secret_key || '';
      }
    }
  } catch {}

  const siteKey = dbSiteKey || process.env.TURNSTILE_SITE_KEY || '';
  const secretKey = dbSecret || process.env.TURNSTILE_SECRET_KEY || '';
  const configured = Boolean(siteKey && secretKey);
  return {
    configured,
    enabled: configured && (enabled || Boolean(process.env.TURNSTILE_SECRET_KEY)),
    siteKey,
    secretKey
  };
}

async function verifyTurnstileToken(token, remoteIp) {
  const cfg = getTurnstileConfig();
  if (!cfg.enabled || !cfg.secretKey) {
    return { required: false, verified: true, configured: cfg.configured };
  }
  if (!token || typeof token !== 'string') {
    return { required: true, verified: false, error: 'Please complete the Cloudflare Turnstile security check.' };
  }

  try {
    const form = new URLSearchParams();
    form.set('secret', cfg.secretKey);
    form.set('response', token);
    if (remoteIp) form.set('remoteip', remoteIp);

    const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: form.toString()
    });
    const data = await res.json();
    if (data && data.success) {
      return { required: true, verified: true, configured: true };
    }
    return {
      required: true,
      verified: false,
      error: 'Cloudflare Turnstile verification failed. Please retry.',
      codes: data?.['error-codes'] || []
    };
  } catch (err) {
    return {
      required: true,
      verified: false,
      error: 'Unable to verify Cloudflare Turnstile challenge right now.'
    };
  }
}

function getAttemptKeys(identifier, ip) {
  const keys = [];
  if (ip) keys.push(`ip:${ip}`);
  if (identifier) keys.push(`acct:${String(identifier).trim().toLowerCase()}`);
  return keys;
}

function checkLoginRateLimit(identifier, ip) {
  const keys = getAttemptKeys(identifier, ip);
  const nowMs = Date.now();
  let highestCount = 0;

  for (const key of keys) {
    const row = db.prepare('SELECT * FROM failed_login_attempts WHERE attempt_key = ?').get(key);
    if (!row) continue;

    if (row.locked_until) {
      const lockMs = Date.parse(row.locked_until.includes('Z') ? row.locked_until : `${row.locked_until}Z`);
      if (!Number.isNaN(lockMs) && lockMs > nowMs) {
        const retryAfterSeconds = Math.max(1, Math.ceil((lockMs - nowMs) / 1000));
        return {
          allowed: false,
          retryAfterSeconds,
          reason: `Too many failed login attempts. Locked for ${Math.ceil(retryAfterSeconds / 60)} minute(s).`
        };
      }
      // Lock expired — reset stale row
      db.prepare('DELETE FROM failed_login_attempts WHERE attempt_key = ?').run(key);
      continue;
    }

    const firstMs = Date.parse(row.first_attempt_at.includes('Z') ? row.first_attempt_at : `${row.first_attempt_at}Z`);
    if (!Number.isNaN(firstMs) && nowMs - firstMs > WINDOW_MINUTES * 60 * 1000) {
      db.prepare('DELETE FROM failed_login_attempts WHERE attempt_key = ?').run(key);
      continue;
    }

    highestCount = Math.max(highestCount, row.attempt_count || 0);
  }

  return {
    allowed: true,
    attemptCount: highestCount,
    progressiveDelayMs: highestCount >= 2 ? Math.min(1200, (highestCount - 1) * 350) : 0
  };
}

function recordFailedLogin(identifier, ip) {
  const keys = getAttemptKeys(identifier, ip);
  const nowIso = new Date().toISOString();
  const lockIso = new Date(Date.now() + LOCKOUT_MINUTES * 60 * 1000).toISOString();
  let maxAttempts = 0;

  const selectStmt = db.prepare('SELECT * FROM failed_login_attempts WHERE attempt_key = ?');
  const upsertStmt = db.prepare(`
    INSERT INTO failed_login_attempts (attempt_key, attempt_count, first_attempt_at, last_attempt_at, locked_until)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(attempt_key) DO UPDATE SET
      attempt_count = excluded.attempt_count,
      first_attempt_at = excluded.first_attempt_at,
      last_attempt_at = excluded.last_attempt_at,
      locked_until = excluded.locked_until
  `);

  for (const key of keys) {
    const existing = selectStmt.get(key);
    let nextCount = 1;
    let firstAt = nowIso;
    if (existing) {
      const firstMs = Date.parse(existing.first_attempt_at);
      if (!Number.isNaN(firstMs) && Date.now() - firstMs <= WINDOW_MINUTES * 60 * 1000) {
        nextCount = (existing.attempt_count || 0) + 1;
        firstAt = existing.first_attempt_at;
      }
    }
    const lockedUntil = nextCount >= MAX_FAILED_ATTEMPTS ? lockIso : null;
    upsertStmt.run(key, nextCount, firstAt, nowIso, lockedUntil);
    maxAttempts = Math.max(maxAttempts, nextCount);
  }

  return maxAttempts;
}

function clearFailedLogins(identifier, ip) {
  const keys = getAttemptKeys(identifier, ip);
  const delStmt = db.prepare('DELETE FROM failed_login_attempts WHERE attempt_key = ?');
  for (const key of keys) {
    delStmt.run(key);
  }
}

async function dispatchSecurityAlert({ userId, alertType, severity = 'warning', title, message, metadata = {} }) {
  if (!userId) return null;
  let emailStatus = 'not_configured';

  try {
    const emailIntegration = db.prepare("SELECT is_enabled, config_json, secrets_enc FROM api_integrations WHERE provider_key = 'smtp_email'").get();
    if (emailIntegration && emailIntegration.is_enabled) {
      const cfg = JSON.parse(emailIntegration.config_json || '{}');
      const secrets = emailIntegration.secrets_enc ? JSON.parse(decryptSecret(emailIntegration.secrets_enc) || '{}') : {};
      const webhookUrl = cfg.webhook_url || process.env.SECURITY_ALERT_WEBHOOK_URL;
      if (webhookUrl) {
        const userRow = db.prepare('SELECT email, name FROM users WHERE id = ?').get(userId);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3000);
        try {
          const resp = await fetch(webhookUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              ...(secrets.api_key ? { Authorization: `Bearer ${secrets.api_key}` } : {})
            },
            body: JSON.stringify({
              to: userRow?.email,
              name: userRow?.name,
              from: cfg.from_email || 'security@udhayamagencies.local',
              subject: `[UD-QM Security Alert] ${title}`,
              text: message,
              alertType,
              severity,
              metadata
            }),
            signal: controller.signal
          });
          emailStatus = resp.ok ? 'sent' : 'failed';
        } catch {
          emailStatus = 'failed';
        } finally {
          clearTimeout(timer);
        }
      }
    }
  } catch {
    emailStatus = 'failed';
  }

  const res = db.prepare(`
    INSERT INTO security_alerts (user_id, alert_type, severity, title, message, metadata_json, email_status)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(userId, alertType, severity, title, message, JSON.stringify(metadata), emailStatus);

  return res.lastInsertRowid;
}

async function recordLoginEvent({ user, emailAttempted, status, failureReason = null, sessionToken = null, meta }) {
  let isSuspicious = 0;
  let suspiciousReasons = [];

  if (user && status === 'success') {
    const priorSuccessCount = db.prepare(`
      SELECT COUNT(*) as cnt FROM login_history WHERE user_id = ? AND status = 'success'
    `).get(user.id).cnt;

    if (priorSuccessCount > 0) {
      const seenIp = db.prepare(`
        SELECT 1 FROM login_history WHERE user_id = ? AND status = 'success' AND ip_address = ? LIMIT 1
      `).get(user.id, meta.ip_address);

      const seenDevice = db.prepare(`
        SELECT 1 FROM login_history WHERE user_id = ? AND status = 'success' AND browser = ? AND os = ? LIMIT 1
      `).get(user.id, meta.browser, meta.os);

      if (!seenIp) suspiciousReasons.push(`New IP address (${meta.ip_address})`);
      if (!seenDevice) suspiciousReasons.push(`New device/browser (${meta.browser} on ${meta.os})`);
    }

    const recentFailures = db.prepare(`
      SELECT COUNT(*) as cnt FROM login_history
      WHERE (user_id = ? OR LOWER(email_attempted) = LOWER(?))
        AND status = 'failed'
        AND datetime(created_at) >= datetime('now', '-30 minutes')
    `).get(user.id, emailAttempted || user.email).cnt;

    if (recentFailures >= 3) {
      suspiciousReasons.push(`${recentFailures} recent failed login attempts`);
    }

    if (suspiciousReasons.length > 0) {
      isSuspicious = 1;
      await dispatchSecurityAlert({
        userId: user.id,
        alertType: seenReasonType(suspiciousReasons),
        severity: recentFailures >= 3 ? 'critical' : 'warning',
        title: 'Suspicious Login Activity Detected',
        message: `Signed in from ${meta.browser} on ${meta.os} (${meta.ip_address}, ${meta.approx_location}). Signals: ${suspiciousReasons.join('; ')}.`,
        metadata: { ...meta, reasons: suspiciousReasons }
      });
    }
  } else if (user && status === 'failed') {
    const recentFailures = db.prepare(`
      SELECT COUNT(*) as cnt FROM login_history
      WHERE (user_id = ? OR LOWER(email_attempted) = LOWER(?))
        AND status IN ('failed', 'blocked')
        AND datetime(created_at) >= datetime('now', '-15 minutes')
    `).get(user.id, emailAttempted || user.email).cnt;

    if (recentFailures + 1 === 3 || recentFailures + 1 === 5) {
      isSuspicious = 1;
      suspiciousReasons.push(`${recentFailures + 1} failed login attempts in 15 minutes`);
      await dispatchSecurityAlert({
        userId: user.id,
        alertType: 'multiple_failed_logins',
        severity: 'critical',
        title: 'Multiple Failed Login Attempts',
        message: `Detected ${recentFailures + 1} failed login attempts on account ${user.email} from ${meta.ip_address} (${meta.browser} on ${meta.os}).`,
        metadata: meta
      });
    }
  }

  const info = db.prepare(`
    INSERT INTO login_history (
      user_id, email_attempted, status, failure_reason, session_token,
      ip_address, approx_location, browser, os, device_type, user_agent,
      is_suspicious, suspicious_reason
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    user ? user.id : null,
    emailAttempted || user?.email || '',
    status,
    failureReason,
    sessionToken,
    meta.ip_address,
    meta.approx_location,
    meta.browser,
    meta.os,
    meta.device_type,
    meta.user_agent,
    isSuspicious,
    suspiciousReasons.join('; ') || null
  );

  return {
    id: info.lastInsertRowid,
    isSuspicious: Boolean(isSuspicious),
    suspiciousReasons
  };
}

function seenReasonType(reasons) {
  const joined = reasons.join(' ');
  if (joined.includes('failed')) return 'multiple_failed_logins';
  if (joined.includes('IP')) return 'new_ip';
  return 'new_device';
}

module.exports = {
  buildSessionMeta,
  getTurnstileConfig,
  verifyTurnstileToken,
  checkLoginRateLimit,
  recordFailedLogin,
  clearFailedLogins,
  dispatchSecurityAlert,
  recordLoginEvent
};
