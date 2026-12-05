import { request } from './apiClient';

export const whatsappApi = {
  parseWhatsAppMessage: (message) => request('/whatsapp/parse', { method: 'POST', body: JSON.stringify({ message }) }),
  getWhatsAppConfig: () => request('/whatsapp/config'),
  saveWhatsAppConfig: (config) => request('/whatsapp/config', { method: 'POST', body: JSON.stringify(config) }),
  sendWhatsAppPdf: (payload) => request('/whatsapp/send-pdf', { method: 'POST', body: JSON.stringify(payload), retries: 1, timeoutMs: 60000 }),
  getWhatsAppDeliveries: () => request('/whatsapp/deliveries')
};
