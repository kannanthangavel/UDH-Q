const express = require('express');
const router = express.Router();
const { WhatsAppService } = require('../integrations/whatsapp/whatsapp.service');
const { WhatsAppClient, normalizeWhatsAppPhone } = require('../integrations/whatsapp/whatsapp.client');
const { WhatsAppQuotationService } = require('../services/whatsappQuotationService');
const {
  handleWebhookVerification,
  verifyMetaSignature,
  parseIncomingMessage,
  parseStatusUpdates
} = require('../integrations/whatsapp/whatsapp.webhook');
const { generateQuotationPdf } = require('../services/pdfService');
const { generateReceiptPdf } = require('../services/receiptPdfService');
const { getQuotationPdfFilename, getReceiptPdfFilename } = require('../utils/filenameHelper');
const { getCachedPdf, setCachedPdf } = require('../services/pdfCacheService');
const { updateIntegrationConfig, getProviderCredentials, recordApiLog } = require('../services/apiRegistryService');
const { redactSecret } = require('../utils/cryptoSecrets');
const { requireAuth, requireAdmin } = require('../middleware/auth');
const { db, logAudit } = require('../db/database');

const waService = new WhatsAppService();
const waClient = new WhatsAppClient();
const quotationService = new WhatsAppQuotationService();

// POST /api/whatsapp/message - Official endpoint for n8n / bots (requires API key or authenticated session)
router.post('/message', requireAuth, async (req, res) => {
  try {
    const { customer, message } = req.body;
    const protocol = req.headers['x-forwarded-proto'] || req.protocol || 'http';
    const host = req.get('host') || 'localhost:5000';
    const baseUrl = `${protocol}://${host}`;

    const result = await quotationService.processIncomingMessage({
      customer: customer || {},
      message: message || {},
      baseUrl
    });

    res.json(result);
  } catch (err) {
    console.error('[WhatsApp Route] /message error:', err);
    res.status(500).json({
      success: false,
      action: 'system_error',
      message: 'Internal server error while processing quotation requirement.'
    });
  }
});

// POST /api/whatsapp/parse - Parse unstructured customer WhatsApp message
router.post('/parse', requireAuth, (req, res) => {
  const { message } = req.body;
  if (!message || typeof message !== 'string' || !message.trim()) {
    return res.status(400).json({ error: 'Please paste a customer WhatsApp message to parse.' });
  }

  try {
    const result = waService.parseMessage(message);
    res.json(result);
  } catch (err) {
    console.error('Parser error:', err);
    res.status(500).json({ error: 'Failed to parse message: ' + err.message });
  }
});

// GET /api/whatsapp/config - Masked WhatsApp integration status (NEVER returns full secrets)
router.get('/config', requireAuth, (req, res) => {
  const creds = getProviderCredentials('whatsapp_cloud');
  const origin = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
  res.json({
    configured: Boolean(creds.secrets.access_token && creds.config.phone_number_id),
    enabled: creds.enabled,
    config: {
      api_version: creds.config.api_version || 'v21.0',
      meta_app_id: creds.config.app_id || '',
      whatsapp_phone_number_id: creds.config.phone_number_id || '',
      whatsapp_business_account_id: creds.config.business_account_id || '',
      whatsapp_template_name: creds.config.template_name || 'quotation_document_alert',
      whatsapp_template_language: creds.config.template_language || 'en',
      webhook_url: `${origin}/api/whatsapp/webhook`,
      has_access_token: Boolean(creds.secrets.access_token),
      access_token_masked: redactSecret(creds.secrets.access_token, 4),
      has_app_secret: Boolean(creds.secrets.app_secret),
      app_secret_masked: redactSecret(creds.secrets.app_secret, 4),
      has_verify_token: Boolean(creds.secrets.verify_token),
      verify_token_masked: redactSecret(creds.secrets.verify_token, 4)
    }
  });
});

// POST /api/whatsapp/config - Save & encrypt WhatsApp Cloud API settings (Admin only)
router.post('/config', requireAdmin, (req, res) => {
  const body = req.body || {};
  const config = {
    api_version: body.api_version || 'v21.0',
    app_id: body.meta_app_id || body.app_id || '',
    phone_number_id: body.whatsapp_phone_number_id || body.phone_number_id || '',
    business_account_id: body.whatsapp_business_account_id || body.business_account_id || '',
    template_name: body.whatsapp_template_name || body.template_name || 'quotation_document_alert',
    template_language: body.whatsapp_template_language || body.template_language || 'en'
  };
  const secrets = {
    access_token: body.whatsapp_access_token || body.access_token || '',
    app_secret: body.whatsapp_app_secret || body.app_secret || '',
    verify_token: body.whatsapp_webhook_verify_token || body.verify_token || ''
  };

  try {
    const updated = updateIntegrationConfig(
      'whatsapp_cloud',
      { is_enabled: body.is_enabled !== undefined ? Boolean(body.is_enabled) : true, config, secrets },
      req.user
    );
    res.json({
      success: true,
      integration: updated,
      message: 'WhatsApp Cloud API configuration encrypted and saved.'
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// GET /api/whatsapp/webhook - Webhook Verification for Meta Cloud API
router.get('/webhook', handleWebhookVerification);

// POST /api/whatsapp/webhook - Incoming webhook + HMAC signature check + delivery/read status tracking
router.post('/webhook', (req, res) => {
  const sig = verifyMetaSignature(req);
  if (sig.checked && !sig.valid) {
    recordApiLog({
      providerKey: 'whatsapp_cloud',
      operation: 'WEBHOOK_REJECTED',
      httpStatus: 401,
      latencyMs: 0,
      success: false,
      errorMessage: sig.reason || 'Invalid webhook signature'
    });
    return res.status(401).json({ error: 'Invalid Meta webhook signature' });
  }

  // 1. Update WhatsApp delivery/read/failed statuses from Meta webhook events
  const statuses = parseStatusUpdates(req.body);
  if (statuses.length > 0) {
    const updateStmt = db.prepare(`
      UPDATE whatsapp_delivery_logs
      SET status = ?, error_code = COALESCE(?, error_code), error_message = COALESCE(?, error_message), updated_at = datetime('now')
      WHERE wamid = ?
    `);
    for (const st of statuses) {
      updateStmt.run(st.status, st.errorCode, st.errorMessage, st.wamid);
    }
    recordApiLog({
      providerKey: 'whatsapp_cloud',
      operation: 'WEBHOOK_STATUS_UPDATE',
      httpStatus: 200,
      latencyMs: 0,
      success: true,
      responseSummary: { updatesCount: statuses.length, statuses: statuses.map((s) => ({ wamid: s.wamid, status: s.status })) }
    });
  }

  // 2. Process incoming customer messages
  const parsed = parseIncomingMessage(req.body);
  if (parsed && parsed.text) {
    try {
      const matchResult = waService.parseMessage(parsed.text);
      recordApiLog({
        providerKey: 'whatsapp_cloud',
        operation: 'WEBHOOK_INCOMING_MESSAGE',
        httpStatus: 200,
        latencyMs: 0,
        success: true,
        requestSummary: { from: parsed.from, messageId: parsed.messageId }
      });
      return res.json({ status: 'received', statusesUpdated: statuses.length, parsed: matchResult });
    } catch (e) {
      console.warn('[WhatsApp Webhook] Auto-parsing error:', e.message);
    }
  }

  res.json({ status: 'received', statusesUpdated: statuses.length });
});

// POST /api/whatsapp/send-pdf - Upload generated PDF to Meta Media API & send document (with template fallback)
router.post('/send-pdf', requireAuth, async (req, res) => {
  const { quotationId, conversionId, receiptId, to, customerName = '', caption = '', useTemplateFallback = true } = req.body || {};
  const userId = req.user.id;

  const phoneCheck = normalizeWhatsAppPhone(to);
  if (!phoneCheck.valid) {
    return res.status(400).json({ error: phoneCheck.error });
  }

  if (!quotationId && !conversionId && !receiptId) {
    return res.status(400).json({ error: 'Either quotationId, conversionId, or receiptId is required.' });
  }

  // Duplicate dispatch prevention (same target phone + doc within 25s)
  const dup = (quotationId || conversionId)
    ? db.prepare(`
      SELECT id, wamid, status FROM whatsapp_delivery_logs
      WHERE user_id = ?
        AND recipient_phone = ?
        AND (
          (? IS NOT NULL AND quotation_id = ?) OR
          (? IS NOT NULL AND conversion_id = ?)
        )
        AND status IN ('sent', 'delivered', 'read')
        AND datetime(created_at) >= datetime('now', '-25 seconds')
      ORDER BY id DESC LIMIT 1
    `).get(userId, phoneCheck.phone, quotationId || null, quotationId || null, conversionId || null, conversionId || null)
    : null;

  if (dup) {
    return res.status(409).json({
      error: 'Duplicate send prevented: This quotation PDF was just sent to this recipient moments ago.',
      delivery: dup
    });
  }

  let quotationData = null;
  let receiptData = null;
  if (quotationId) {
    const quote = db.prepare('SELECT * FROM quotations WHERE id = ? AND user_id = ?').get(quotationId, userId);
    if (!quote) return res.status(404).json({ error: 'Quotation not found' });
    const items = db.prepare('SELECT * FROM quotation_items WHERE quotation_id = ? ORDER BY id ASC').all(quote.id);
    quotationData = { ...quote, items };
  } else if (conversionId) {
    const conv = db.prepare('SELECT * FROM pdf_conversions WHERE id = ? AND user_id = ?').get(conversionId, userId);
    if (!conv) return res.status(404).json({ error: 'Conversion record not found' });
    quotationData = {
      quotation_number: conv.quotation_number,
      customer_name: conv.customer_name,
      customer_phone: conv.customer_phone,
      customer_address: conv.customer_address,
      customer_gstin: conv.customer_gstin,
      payment_terms: conv.terms_mode || 'Cash',
      quotation_date: conv.optech_date || conv.created_at.split('T')[0],
      validity_date: conv.valid_until,
      is_tax_inclusive: conv.is_tax_inclusive,
      subtotal: conv.subtotal,
      gst_amount: conv.gst_amount,
      grand_total: conv.total_amount,
      paper_format: conv.paper_format || 'A4',
      items: JSON.parse(conv.items_json || '[]')
    };
  } else {
    receiptData = db.prepare('SELECT * FROM customer_receipts WHERE id = ? AND user_id = ?').get(receiptId, userId);
    if (!receiptData) return res.status(404).json({ error: 'Receipt not found' });
  }

  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  settingsRows.forEach((r) => { settings[r.key] = r.value; });
  const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(userId);
  userRows.forEach((r) => { settings[r.key] = r.value; });

  try {
    let pdfBuffer;
    let filename;
    let defaultCaption;
    let docSummary;

    if (receiptData) {
      pdfBuffer = await generateReceiptPdf(receiptData, settings, null);
      filename = getReceiptPdfFilename(receiptData.customer_name || customerName, receiptData.receipt_number);
      defaultCaption = caption || `Udhayam Agencies Payment Receipt ${receiptData.receipt_number} (Paid: ₹${Number(receiptData.amount_paid || 0).toFixed(2)})`;
      docSummary = { filename, receipt_number: receiptData.receipt_number, receipt_id: receiptData.id };
    } else {
      const cacheKey = quotationId
        ? `quote:${quotationId}:${quotationData.updated_at || ''}:${quotationData.paper_format || 'A4'}`
        : `conv:${conversionId}:${quotationData.updated_at || ''}:${quotationData.paper_format || 'A4'}`;
      pdfBuffer = getCachedPdf(cacheKey);
      if (!pdfBuffer) {
        pdfBuffer = await generateQuotationPdf(quotationData, settings, null);
        setCachedPdf(cacheKey, pdfBuffer);
      }
      filename = getQuotationPdfFilename(quotationData.customer_name || customerName, quotationData.quotation_number);
      defaultCaption = caption || `Udhayam Agencies Quotation ${quotationData.quotation_number} (Total: ₹${Number(quotationData.grand_total || 0).toFixed(2)})`;
      docSummary = { filename, quotation_number: quotationData.quotation_number };
    }

    let { mediaId } = await waClient.uploadMediaPdf(pdfBuffer, filename, userId);
    let sendResult = null;
    let messageType = 'document';

    try {
      sendResult = await waClient.sendDocumentByMediaId(phoneCheck.phone, mediaId, filename, defaultCaption, userId);
    } catch (docErr) {
      // Retry upload + send once if Meta reports invalid/expired media ID (code 131009 / 100)
      if (docErr.metaCode === 131009 || /media/i.test(docErr.message)) {
        const retryUpload = await waClient.uploadMediaPdf(pdfBuffer, filename, userId);
        mediaId = retryUpload.mediaId;
        sendResult = await waClient.sendDocumentByMediaId(phoneCheck.phone, mediaId, filename, defaultCaption, userId);
      } else if (
        useTemplateFallback &&
        (docErr.metaCode === 131047 || /re-engagement|24 hours|window/i.test(docErr.message))
      ) {
        const creds = waClient.resolveCredentials();
        messageType = 'template';
        sendResult = await waClient.sendTemplateMessage(
          phoneCheck.phone,
          creds.templateName,
          creds.templateLanguage,
          [
            {
              type: 'header',
              parameters: [{ type: 'document', document: { id: mediaId, filename } }]
            }
          ],
          userId
        );
      } else {
        throw docErr;
      }
    }

    const wamid = sendResult?.messages?.[0]?.id || null;
    const logInfo = db.prepare(`
      INSERT INTO whatsapp_delivery_logs (
        user_id, quotation_id, conversion_id, recipient_phone, recipient_name,
        message_type, wamid, media_id, status, payload_summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'sent', ?)
    `).run(
      userId,
      quotationId || null,
      conversionId || null,
      phoneCheck.phone,
      customerName || receiptData?.customer_name || quotationData?.customer_name || '',
      messageType,
      wamid,
      mediaId,
      JSON.stringify(docSummary)
    );

    if (quotationId) {
      db.prepare("UPDATE quotations SET status = CASE WHEN status IN ('Draft', 'Created') THEN 'Shared' ELSE status END, updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(quotationId, userId);
    }
    if (conversionId) {
      db.prepare("UPDATE pdf_conversions SET whatsapp_sent = whatsapp_sent + 1, action_taken = 'share', updated_at = datetime('now') WHERE id = ? AND user_id = ?").run(conversionId, userId);
    }

    const auditEntity = receiptData ? 'RECEIPT' : (quotationId ? 'QUOTATION' : 'PDF_CONVERSION');
    const auditId = receiptId || quotationId || conversionId;
    logAudit(userId, req.user.email, req.user.role, 'WHATSAPP_SEND_PDF', auditEntity, auditId, `Sent ${filename} via Meta Cloud API to ${phoneCheck.phone} (wamid: ${wamid || 'n/a'})`);

    res.json({
      success: true,
      deliveryId: logInfo.lastInsertRowid,
      wamid,
      mediaId,
      messageType,
      status: 'sent',
      recipient: phoneCheck.phone,
      message: `${receiptData ? 'Receipt' : 'Quotation'} PDF dispatched to +${phoneCheck.phone} via WhatsApp Cloud API`
    });
  } catch (err) {
    db.prepare(`
      INSERT INTO whatsapp_delivery_logs (
        user_id, quotation_id, conversion_id, recipient_phone, recipient_name,
        message_type, status, error_code, error_message, payload_summary
      ) VALUES (?, ?, ?, ?, ?, 'document', 'failed', ?, ?, ?)
    `).run(
      userId,
      quotationId || null,
      conversionId || null,
      phoneCheck.phone,
      customerName || quotationData.customer_name || '',
      err.metaCode ? String(err.metaCode) : null,
      err.message,
      JSON.stringify({ quotation_number: quotationData.quotation_number })
    );

    res.status(err.httpStatus && err.httpStatus >= 400 ? err.httpStatus : 500).json({
      error: err.message
    });
  }
});

// GET /api/whatsapp/deliveries - Delivery tracking history scoped to authenticated user
router.get('/deliveries', requireAuth, (req, res) => {
  const deliveries = db.prepare(`
    SELECT * FROM whatsapp_delivery_logs
    WHERE user_id = ?
    ORDER BY id DESC
    LIMIT 60
  `).all(req.user.id);
  res.json({ deliveries });
});

// POST /api/whatsapp/send - Outbound text / document dispatch (protected)
router.post('/send', requireAuth, async (req, res) => {
  const { to, message, pdfUrl, quotationNumber } = req.body;
  const phoneCheck = normalizeWhatsAppPhone(to);
  if (!phoneCheck.valid) {
    return res.status(400).json({ error: phoneCheck.error });
  }

  try {
    if (pdfUrl) {
      const sent = await waClient.sendDocument(phoneCheck.phone, pdfUrl, `${quotationNumber || 'UDQ-Quotation'}.pdf`, message || '', req.user.id);
      return res.json({ success: true, result: sent });
    }
    const sent = await waClient.sendTextMessage(phoneCheck.phone, message, req.user.id);
    res.json({ success: true, result: sent });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
