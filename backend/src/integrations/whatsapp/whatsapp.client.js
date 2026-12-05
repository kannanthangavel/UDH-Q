const { GRAPH_API_VERSION } = require('./whatsapp.constants');
const { getProviderCredentials, recordApiLog } = require('../../services/apiRegistryService');

function normalizeWhatsAppPhone(rawPhone) {
  const digits = String(rawPhone || '').replace(/\D/g, '');
  if (!digits) return { valid: false, error: 'Recipient phone number is empty.' };

  let normalized = digits;
  if (digits.length === 10) {
    normalized = `91${digits}`;
  } else if (digits.length === 11 && digits.startsWith('0')) {
    normalized = `91${digits.slice(1)}`;
  }

  if (normalized.length < 10 || normalized.length > 15) {
    return { valid: false, error: 'Invalid phone number length for WhatsApp E.164 format.' };
  }
  return { valid: true, phone: normalized };
}

class WhatsAppClient {
  constructor(config = {}) {
    this.overrideConfig = config || {};
  }

  resolveCredentials() {
    const reg = getProviderCredentials('whatsapp_cloud');
    return {
      enabled: reg.enabled,
      apiVersion: this.overrideConfig.apiVersion || reg.config.api_version || GRAPH_API_VERSION,
      phoneNumberId: this.overrideConfig.phoneNumberId || reg.config.phone_number_id || process.env.WHATSAPP_PHONE_NUMBER_ID || process.env.META_PHONE_NUMBER_ID || '',
      businessAccountId: this.overrideConfig.businessAccountId || reg.config.business_account_id || process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '',
      accessToken: this.overrideConfig.accessToken || reg.secrets.access_token || process.env.WHATSAPP_ACCESS_TOKEN || process.env.META_ACCESS_TOKEN || '',
      appSecret: this.overrideConfig.appSecret || reg.secrets.app_secret || process.env.WHATSAPP_APP_SECRET || '',
      verifyToken: this.overrideConfig.verifyToken || reg.secrets.verify_token || process.env.WHATSAPP_WEBHOOK_VERIFY_TOKEN || process.env.META_VERIFY_TOKEN || '',
      templateName: this.overrideConfig.templateName || reg.config.template_name || process.env.WHATSAPP_TEMPLATE_NAME || 'quotation_document_alert',
      templateLanguage: this.overrideConfig.templateLanguage || reg.config.template_language || process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en'
    };
  }

  getGraphBase(apiVersion) {
    return `https://graph.facebook.com/${apiVersion || GRAPH_API_VERSION}`;
  }

  async uploadMediaPdf(pdfBuffer, filename = 'Quotation.pdf', triggeredBy = null) {
    const creds = this.resolveCredentials();
    if (!creds.phoneNumberId || !creds.accessToken) {
      throw new Error('WhatsApp Cloud API credentials are not configured (missing Phone Number ID or Access Token).');
    }
    if (!Buffer.isBuffer(pdfBuffer) || pdfBuffer.length === 0) {
      throw new Error('Cannot upload an empty PDF buffer to WhatsApp Media API.');
    }

    const start = Date.now();
    const url = `${this.getGraphBase(creds.apiVersion)}/${creds.phoneNumberId}/media`;
    const formData = new FormData();
    formData.append('messaging_product', 'whatsapp');
    formData.append('type', 'application/pdf');
    formData.append('file', new Blob([pdfBuffer], { type: 'application/pdf' }), filename);

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${creds.accessToken}`
      },
      body: formData
    });

    const latencyMs = Date.now() - start;
    const data = await res.json().catch(() => ({}));

    recordApiLog({
      providerKey: 'whatsapp_cloud',
      operation: 'MEDIA_UPLOAD_PDF',
      httpStatus: res.status,
      latencyMs,
      success: res.ok && Boolean(data.id),
      errorMessage: res.ok ? '' : (data?.error?.message || `HTTP ${res.status}`),
      requestSummary: { filename, sizeBytes: pdfBuffer.length, phoneNumberId: creds.phoneNumberId },
      responseSummary: data,
      triggeredBy
    });

    if (!res.ok || !data.id) {
      throw new Error(data?.error?.message || `WhatsApp Media Upload failed (${res.status})`);
    }

    return { mediaId: data.id, latencyMs };
  }

  async sendDocumentByMediaId(to, mediaId, filename, caption = '', triggeredBy = null) {
    const creds = this.resolveCredentials();
    if (!creds.phoneNumberId || !creds.accessToken) {
      throw new Error('WhatsApp Cloud API credentials are not configured.');
    }

    const phoneCheck = normalizeWhatsAppPhone(to);
    if (!phoneCheck.valid) throw new Error(phoneCheck.error);

    const start = Date.now();
    const url = `${this.getGraphBase(creds.apiVersion)}/${creds.phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phoneCheck.phone,
      type: 'document',
      document: {
        id: mediaId,
        filename: filename || 'Quotation.pdf',
        caption: caption || ''
      }
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.accessToken}`
      },
      body: JSON.stringify(payload)
    });

    const latencyMs = Date.now() - start;
    const data = await res.json().catch(() => ({}));

    recordApiLog({
      providerKey: 'whatsapp_cloud',
      operation: 'SEND_DOCUMENT_MEDIA',
      httpStatus: res.status,
      latencyMs,
      success: res.ok,
      errorMessage: res.ok ? '' : (data?.error?.message || `HTTP ${res.status}`),
      requestSummary: { to: phoneCheck.phone, mediaId, filename },
      responseSummary: data,
      triggeredBy
    });

    if (!res.ok) {
      const err = new Error(data?.error?.message || `WhatsApp API document error (${res.status})`);
      err.metaCode = data?.error?.code;
      err.httpStatus = res.status;
      throw err;
    }

    return data;
  }

  async sendTemplateMessage(to, templateName, languageCode = 'en', components = [], triggeredBy = null) {
    const creds = this.resolveCredentials();
    if (!creds.phoneNumberId || !creds.accessToken) {
      throw new Error('WhatsApp Cloud API credentials are not configured.');
    }

    const phoneCheck = normalizeWhatsAppPhone(to);
    if (!phoneCheck.valid) throw new Error(phoneCheck.error);

    const start = Date.now();
    const url = `${this.getGraphBase(creds.apiVersion)}/${creds.phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phoneCheck.phone,
      type: 'template',
      template: {
        name: templateName || creds.templateName || 'quotation_document_alert',
        language: { code: languageCode || creds.templateLanguage || 'en' },
        ...(Array.isArray(components) && components.length > 0 ? { components } : {})
      }
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.accessToken}`
      },
      body: JSON.stringify(payload)
    });

    const latencyMs = Date.now() - start;
    const data = await res.json().catch(() => ({}));

    recordApiLog({
      providerKey: 'whatsapp_cloud',
      operation: 'SEND_TEMPLATE',
      httpStatus: res.status,
      latencyMs,
      success: res.ok,
      errorMessage: res.ok ? '' : (data?.error?.message || `HTTP ${res.status}`),
      requestSummary: { to: phoneCheck.phone, template: payload.template.name },
      responseSummary: data,
      triggeredBy
    });

    if (!res.ok) {
      const err = new Error(data?.error?.message || `WhatsApp Template API error (${res.status})`);
      err.metaCode = data?.error?.code;
      err.httpStatus = res.status;
      throw err;
    }

    return data;
  }

  async sendTextMessage(to, text, triggeredBy = null) {
    const creds = this.resolveCredentials();
    if (!creds.phoneNumberId || !creds.accessToken) {
      throw new Error('Meta WhatsApp credentials not configured.');
    }

    const phoneCheck = normalizeWhatsAppPhone(to);
    if (!phoneCheck.valid) throw new Error(phoneCheck.error);

    const start = Date.now();
    const url = `${this.getGraphBase(creds.apiVersion)}/${creds.phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phoneCheck.phone,
      type: 'text',
      text: { body: text }
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.accessToken}`
      },
      body: JSON.stringify(payload)
    });

    const latencyMs = Date.now() - start;
    const data = await res.json().catch(() => ({}));

    recordApiLog({
      providerKey: 'whatsapp_cloud',
      operation: 'SEND_TEXT',
      httpStatus: res.status,
      latencyMs,
      success: res.ok,
      errorMessage: res.ok ? '' : (data?.error?.message || `HTTP ${res.status}`),
      requestSummary: { to: phoneCheck.phone },
      responseSummary: data,
      triggeredBy
    });

    if (!res.ok) {
      throw new Error(data?.error?.message || `WhatsApp API error (${res.status})`);
    }

    return data;
  }

  async sendDocument(to, documentUrl, filename, caption = '', triggeredBy = null) {
    const creds = this.resolveCredentials();
    if (!creds.phoneNumberId || !creds.accessToken) {
      throw new Error('Meta WhatsApp credentials not configured.');
    }

    const phoneCheck = normalizeWhatsAppPhone(to);
    if (!phoneCheck.valid) throw new Error(phoneCheck.error);

    const start = Date.now();
    const url = `${this.getGraphBase(creds.apiVersion)}/${creds.phoneNumberId}/messages`;
    const payload = {
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: phoneCheck.phone,
      type: 'document',
      document: {
        link: documentUrl,
        filename: filename || 'Quotation.pdf',
        caption
      }
    };

    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${creds.accessToken}`
      },
      body: JSON.stringify(payload)
    });

    const latencyMs = Date.now() - start;
    const data = await res.json().catch(() => ({}));

    recordApiLog({
      providerKey: 'whatsapp_cloud',
      operation: 'SEND_DOCUMENT_LINK',
      httpStatus: res.status,
      latencyMs,
      success: res.ok,
      errorMessage: res.ok ? '' : (data?.error?.message || `HTTP ${res.status}`),
      requestSummary: { to: phoneCheck.phone, filename },
      responseSummary: data,
      triggeredBy
    });

    if (!res.ok) {
      throw new Error(data?.error?.message || `WhatsApp API document error (${res.status})`);
    }

    return data;
  }
}

module.exports = {
  WhatsAppClient,
  normalizeWhatsAppPhone
};
