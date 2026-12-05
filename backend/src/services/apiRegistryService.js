const { db, logAudit } = require('../db/database');
const { encryptSecret, decryptSecret, redactSecret, redactObjectSecrets } = require('../utils/cryptoSecrets');

const ENV_DEFAULTS = {
  whatsapp_cloud: () => ({
    config: {
      api_version: 'v21.0',
      app_id: process.env.META_APP_ID || '',
      phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || '',
      business_account_id: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '',
      template_name: process.env.WHATSAPP_TEMPLATE_NAME || 'quotation_document_alert',
      template_language: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en'
    },
    secrets: {
      access_token: process.env.WHATSAPP_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN || '',
      app_secret: process.env.WHATSAPP_APP_SECRET || '',
      verify_token: process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || process.env.META_VERIFY_TOKEN || ''
    }
  }),
  cloudflare_turnstile: () => ({
    config: {
      site_key: process.env.TURNSTILE_SITE_KEY || ''
    },
    secrets: {
      secret_key: process.env.TURNSTILE_SECRET_KEY || ''
    }
  }),
  smtp_email: () => ({
    config: {
      webhook_url: process.env.SECURITY_ALERT_WEBHOOK_URL || '',
      from_email: process.env.ALERT_FROM_EMAIL || ''
    },
    secrets: {
      api_key: process.env.SECURITY_ALERT_API_KEY || ''
    }
  }),
  n8n_webhook: () => ({
    config: {
      webhook_url: process.env.N8N_WEBHOOK_URL || ''
    },
    secrets: {
      bearer_token: process.env.N8N_WEBHOOK_TOKEN || ''
    }
  })
};

function recordApiLog({
  providerKey,
  operation,
  httpStatus = null,
  latencyMs = null,
  success = true,
  errorMessage = '',
  requestSummary = null,
  responseSummary = null,
  triggeredBy = null
}) {
  try {
    const cleanReq = requestSummary ? JSON.stringify(redactObjectSecrets(requestSummary)).slice(0, 1500) : null;
    const cleanRes = responseSummary ? JSON.stringify(redactObjectSecrets(responseSummary)).slice(0, 1500) : null;
    db.prepare(`
      INSERT INTO api_logs (
        provider_key, operation, http_status, latency_ms, success,
        error_message, request_summary, response_summary, triggered_by
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      providerKey,
      operation,
      httpStatus,
      latencyMs,
      success ? 1 : 0,
      errorMessage ? String(errorMessage).slice(0, 500) : null,
      cleanReq,
      cleanRes,
      triggeredBy
    );
  } catch (err) {
    console.error('[API_LOGS ERROR]', err.message);
  }
}

function getProviderCredentials(providerKey) {
  const row = db.prepare('SELECT * FROM api_integrations WHERE provider_key = ?').get(providerKey);
  const envFn = ENV_DEFAULTS[providerKey];
  const envData = envFn ? envFn() : { config: {}, secrets: {} };

  let dbConfig = {};
  let dbSecrets = {};
  if (row) {
    try { dbConfig = JSON.parse(row.config_json || '{}'); } catch {}
    if (row.secrets_enc) {
      try { dbSecrets = JSON.parse(decryptSecret(row.secrets_enc) || '{}'); } catch {}
    }
  }

  // Merge non-empty DB config over env defaults (or env fallback when DB field empty)
  const mergedConfig = { ...envData.config };
  for (const [k, v] of Object.entries(dbConfig)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      mergedConfig[k] = v;
    }
  }

  const mergedSecrets = { ...envData.secrets };
  for (const [k, v] of Object.entries(dbSecrets)) {
    if (v !== undefined && v !== null && String(v).trim() !== '') {
      mergedSecrets[k] = v;
    }
  }

  const hasSecrets = Object.values(mergedSecrets).some((v) => Boolean(v && String(v).trim()));
  const enabled = row
    ? (Boolean(row.is_enabled) || (row.status === 'unconfigured' && hasSecrets))
    : hasSecrets;

  return {
    row,
    enabled,
    config: mergedConfig,
    secrets: mergedSecrets
  };
}

function listIntegrationsSanitized() {
  const rows = db.prepare('SELECT * FROM api_integrations ORDER BY id ASC').all();
  return rows.map((row) => {
    const resolved = getProviderCredentials(row.provider_key);
    const secretHints = {};
    for (const [k, v] of Object.entries(resolved.secrets)) {
      secretHints[k] = {
        configured: Boolean(v && String(v).trim()),
        masked: v ? redactSecret(v, 4) : ''
      };
    }

    const recentStats = db.prepare(`
      SELECT
        COUNT(*) as total_calls,
        SUM(CASE WHEN success = 0 THEN 1 ELSE 0 END) as failed_calls,
        ROUND(AVG(latency_ms)) as avg_latency_ms
      FROM api_logs
      WHERE provider_key = ? AND datetime(created_at) >= datetime('now', '-24 hours')
    `).get(row.provider_key);

    return {
      id: row.id,
      provider_key: row.provider_key,
      display_name: row.display_name,
      category: row.category,
      is_enabled: Boolean(row.is_enabled),
      status: row.status,
      config: resolved.config,
      secretHints,
      last_checked_at: row.last_checked_at,
      last_latency_ms: row.last_latency_ms,
      last_error: row.last_error,
      stats24h: {
        totalCalls: recentStats?.total_calls || 0,
        failedCalls: recentStats?.failed_calls || 0,
        avgLatencyMs: recentStats?.avg_latency_ms || null
      },
      updated_at: row.updated_at
    };
  });
}

function isMaskedValue(val) {
  if (!val || typeof val !== 'string') return false;
  return val.includes('••••') || val.includes('****');
}

function updateIntegrationConfig(providerKey, { is_enabled, config = {}, secrets = {} }, user) {
  const row = db.prepare('SELECT * FROM api_integrations WHERE provider_key = ?').get(providerKey);
  if (!row) {
    throw new Error(`Unknown integration provider: ${providerKey}`);
  }

  let existingCfg = {};
  let existingSecrets = {};
  try { existingCfg = JSON.parse(row.config_json || '{}'); } catch {}
  if (row.secrets_enc) {
    try { existingSecrets = JSON.parse(decryptSecret(row.secrets_enc) || '{}'); } catch {}
  }

  const nextCfg = { ...existingCfg };
  for (const [k, v] of Object.entries(config || {})) {
    nextCfg[k] = typeof v === 'string' ? v.trim() : v;
  }

  const nextSecrets = { ...existingSecrets };
  for (const [k, v] of Object.entries(secrets || {})) {
    if (v === null || v === undefined) continue;
    const str = String(v).trim();
    if (!str || isMaskedValue(str)) {
      // Preserve existing encrypted secret when UI submits blank or redacted placeholder
      continue;
    }
    nextSecrets[k] = str;
  }

  const secretsEnc = Object.keys(nextSecrets).length > 0
    ? encryptSecret(JSON.stringify(nextSecrets))
    : '';

  const enabledVal = is_enabled !== undefined ? (is_enabled ? 1 : 0) : row.is_enabled;
  const hasAnyCredential =
    Object.values(nextSecrets).some(Boolean) ||
    Object.values(getProviderCredentials(providerKey).secrets).some(Boolean);
  const nextStatus = !enabledVal
    ? 'disabled'
    : (hasAnyCredential ? 'configured' : 'unconfigured');

  db.prepare(`
    UPDATE api_integrations
    SET is_enabled = ?,
        config_json = ?,
        secrets_enc = ?,
        status = ?,
        updated_by = ?,
        updated_at = datetime('now')
    WHERE provider_key = ?
  `).run(enabledVal, JSON.stringify(nextCfg), secretsEnc, nextStatus, user?.id || null, providerKey);

  if (user) {
    logAudit(
      user.id,
      user.email,
      user.role,
      'UPDATE_INTEGRATION',
      'API_INTEGRATION',
      providerKey,
      `Updated configuration for ${providerKey} (enabled=${Boolean(enabledVal)})`
    );
  }

  return listIntegrationsSanitized().find((i) => i.provider_key === providerKey);
}

async function testIntegrationConnection(providerKey, user) {
  const creds = getProviderCredentials(providerKey);
  const start = Date.now();
  let result = {
    success: false,
    status: 'error',
    latencyMs: 0,
    message: '',
    details: {}
  };

  try {
    if (providerKey === 'whatsapp_cloud') {
      const { phone_number_id, api_version = 'v21.0' } = creds.config;
      const { access_token } = creds.secrets;
      if (!phone_number_id || !access_token) {
        result = {
          success: false,
          status: 'unconfigured',
          latencyMs: Date.now() - start,
          message: 'Missing WhatsApp Phone Number ID or Access Token. Configure Meta Cloud API credentials first.'
        };
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7000);
        const url = `https://graph.facebook.com/${api_version}/${encodeURIComponent(phone_number_id)}?fields=id,display_phone_number,verified_name,quality_rating`;
        const resp = await fetch(url, {
          headers: { Authorization: `Bearer ${access_token}` },
          signal: controller.signal
        });
        clearTimeout(timer);
        const latencyMs = Date.now() - start;
        const body = await resp.json().catch(() => ({}));
        if (resp.ok && body.id) {
          result = {
            success: true,
            status: 'connected',
            latencyMs,
            message: `Connected to Meta WhatsApp (${body.verified_name || body.display_phone_number || body.id})`,
            details: {
              id: body.id,
              display_phone_number: body.display_phone_number,
              verified_name: body.verified_name,
              quality_rating: body.quality_rating
            }
          };
        } else {
          result = {
            success: false,
            status: 'error',
            latencyMs,
            message: body?.error?.message || `Meta Graph API returned HTTP ${resp.status}`,
            details: { httpStatus: resp.status, errorCode: body?.error?.code }
          };
        }
        recordApiLog({
          providerKey,
          operation: 'TEST_CONNECTION',
          httpStatus: resp.status,
          latencyMs,
          success: result.success,
          errorMessage: result.success ? '' : result.message,
          requestSummary: { phone_number_id, api_version },
          responseSummary: body,
          triggeredBy: user?.id || null
        });
      }
    } else if (providerKey === 'cloudflare_turnstile') {
      const { site_key } = creds.config;
      const { secret_key } = creds.secrets;
      const latencyMs = Date.now() - start;
      if (!site_key || !secret_key) {
        result = {
          success: false,
          status: 'unconfigured',
          latencyMs,
          message: 'Missing Cloudflare Turnstile Site Key or Secret Key.'
        };
      } else {
        result = {
          success: true,
          status: 'connected',
          latencyMs,
          message: 'Cloudflare Turnstile Site Key & encrypted Secret Key are present and ready for login verification.'
        };
      }
      recordApiLog({
        providerKey,
        operation: 'TEST_CONNECTION',
        httpStatus: 200,
        latencyMs,
        success: result.success,
        errorMessage: result.success ? '' : result.message,
        requestSummary: { hasSiteKey: Boolean(site_key) },
        responseSummary: { status: result.status },
        triggeredBy: user?.id || null
      });
    } else {
      const webhookUrl = creds.config.webhook_url;
      if (!webhookUrl) {
        result = {
          success: false,
          status: 'unconfigured',
          latencyMs: Date.now() - start,
          message: `No webhook URL configured for ${providerKey}.`
        };
      } else {
        const parsed = new URL(webhookUrl);
        if (!['http:', 'https:'].includes(parsed.protocol)) {
          throw new Error('Webhook URL must use http or https protocol');
        }
        result = {
          success: true,
          status: 'connected',
          latencyMs: Date.now() - start,
          message: `Webhook endpoint URL (${parsed.origin}${parsed.pathname}) is valid.`
        };
      }
      recordApiLog({
        providerKey,
        operation: 'TEST_CONNECTION',
        httpStatus: result.success ? 200 : 400,
        latencyMs: result.latencyMs,
        success: result.success,
        errorMessage: result.success ? '' : result.message,
        requestSummary: { webhook_url: webhookUrl || '' },
        responseSummary: { status: result.status },
        triggeredBy: user?.id || null
      });
    }
  } catch (err) {
    result = {
      success: false,
      status: 'error',
      latencyMs: Date.now() - start,
      message: err.name === 'AbortError' ? 'Connection test timed out' : err.message
    };
    recordApiLog({
      providerKey,
      operation: 'TEST_CONNECTION',
      httpStatus: 0,
      latencyMs: result.latencyMs,
      success: false,
      errorMessage: result.message,
      triggeredBy: user?.id || null
    });
  }

  db.prepare(`
    UPDATE api_integrations
    SET status = ?,
        last_checked_at = datetime('now'),
        last_latency_ms = ?,
        last_error = ?,
        updated_at = datetime('now')
    WHERE provider_key = ?
  `).run(result.status, result.latencyMs, result.success ? null : result.message, providerKey);

  return result;
}

module.exports = {
  recordApiLog,
  getProviderCredentials,
  listIntegrationsSanitized,
  updateIntegrationConfig,
  testIntegrationConnection
};
