const crypto = require('crypto');
const { getProviderCredentials } = require('../../services/apiRegistryService');

/**
 * Meta WhatsApp Cloud API Webhook Handler & Signature Verification
 */
function handleWebhookVerification(req, res) {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  const creds = getProviderCredentials('whatsapp_cloud');
  const expectedToken = creds.secrets.verify_token || process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || process.env.META_VERIFY_TOKEN || '';

  if (mode === 'subscribe' && expectedToken && token === expectedToken) {
    return res.status(200).send(challenge);
  }
  return res.sendStatus(403);
}

function verifyMetaSignature(req) {
  const creds = getProviderCredentials('whatsapp_cloud');
  const appSecret = creds.secrets.app_secret || process.env.WHATSAPP_APP_SECRET || '';
  if (!appSecret) {
    return { checked: false, valid: true };
  }

  const signatureHeader = req.headers['x-hub-signature-256'];
  if (!signatureHeader || !String(signatureHeader).startsWith('sha256=')) {
    return { checked: true, valid: false, reason: 'Missing X-Hub-Signature-256 header' };
  }

  const rawBuf = Buffer.isBuffer(req.rawBody) ? req.rawBody : Buffer.from(JSON.stringify(req.body || {}), 'utf8');
  const expected = 'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBuf).digest('hex');

  const sigBuf = Buffer.from(String(signatureHeader), 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length) {
    return { checked: true, valid: false, reason: 'Signature length mismatch' };
  }
  const ok = crypto.timingSafeEqual(sigBuf, expBuf);
  return { checked: true, valid: ok, reason: ok ? null : 'Signature mismatch' };
}

function parseIncomingMessage(body) {
  try {
    const entry = body?.entry?.[0];
    const changes = entry?.changes?.[0];
    const message = changes?.value?.messages?.[0];
    const contact = changes?.value?.contacts?.[0];

    if (!message) return null;

    return {
      messageId: message.id,
      from: message.from,
      senderName: contact?.profile?.name || '',
      timestamp: message.timestamp,
      type: message.type,
      text: message.text?.body || ''
    };
  } catch {
    return null;
  }
}

function parseStatusUpdates(body) {
  const updates = [];
  try {
    const entries = Array.isArray(body?.entry) ? body.entry : [];
    for (const entry of entries) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const ch of changes) {
        const statuses = Array.isArray(ch?.value?.statuses) ? ch.value.statuses : [];
        for (const st of statuses) {
          if (!st || !st.id) continue;
          const firstErr = Array.isArray(st.errors) && st.errors.length > 0 ? st.errors[0] : null;
          updates.push({
            wamid: st.id,
            status: st.status || 'sent',
            recipientId: st.recipient_id || '',
            timestamp: st.timestamp || '',
            errorCode: firstErr?.code ? String(firstErr.code) : null,
            errorMessage: firstErr?.message || firstErr?.title || null
          });
        }
      }
    }
  } catch {}
  return updates;
}

module.exports = {
  handleWebhookVerification,
  verifyMetaSignature,
  parseIncomingMessage,
  parseStatusUpdates
};
