import {
  request,
  getUploadUrl,
  getApiOrigin,
  setCustomApiBaseUrl,
  getApiBase,
  getApiUrl,
  getAbsoluteApiUrl,
  getQuickDownloadUrl,
  checkBackendHealth,
  API_BASE,
  getStoredToken,
  setStoredToken,
  downloadPdfFromApi,
  triggerBlobDownload,
  fetchBinaryPdfBlob,
  downloadStoredFileFromApi,
  getDeviceId
} from './apiClient';
import { authApi } from './authApi';
import { customerApi } from './customerApi';
import { productApi } from './productApi';
import { priceListApi } from './priceListApi';
import { syncApi } from './syncApi';
import { quotationApi } from './quotationApi';
import { conversionApi } from './conversionApi';
import { whatsappApi } from './whatsappApi';
import { receiptApi } from './receiptApi';
import { statementApi } from './statementApi';
import { supplierBillApi } from './supplierBillApi';
import { securityApi } from './securityApi';
import { integrationsApi } from './integrationsApi';
import { settingsApi, dashboardApi, importsApi, auditApi } from './settingsApi';

export {
  request,
  getUploadUrl,
  getApiOrigin,
  setCustomApiBaseUrl,
  getApiBase,
  getApiUrl,
  getAbsoluteApiUrl,
  getQuickDownloadUrl,
  checkBackendHealth,
  API_BASE,
  getStoredToken,
  setStoredToken,
  downloadPdfFromApi,
  triggerBlobDownload,
  fetchBinaryPdfBlob,
  downloadStoredFileFromApi,
  getDeviceId,
  authApi,
  customerApi,
  productApi,
  priceListApi,
  syncApi,
  quotationApi,
  conversionApi,
  whatsappApi,
  receiptApi,
  statementApi,
  supplierBillApi,
  securityApi,
  integrationsApi,
  settingsApi,
  dashboardApi,
  importsApi,
  auditApi
};

// Unified API client
export const api = {
  ...authApi,
  ...dashboardApi,
  ...productApi,
  ...priceListApi,
  ...syncApi,
  ...whatsappApi,
  ...importsApi,
  ...quotationApi,
  ...conversionApi,
  ...receiptApi,
  ...statementApi,
  ...supplierBillApi,
  ...customerApi,
  ...securityApi,
  ...integrationsApi,
  ...settingsApi,
  ...auditApi
};

export default api;
