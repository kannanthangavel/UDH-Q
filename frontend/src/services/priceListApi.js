import { request, downloadStoredFileFromApi } from './apiClient';

export const priceListApi = {
  getPriceLists: () => request('/price-lists'),
  uploadPriceList: (formData) => request('/price-lists/upload', { method: 'POST', body: formData }),
  activatePriceList: (id) => request(`/price-lists/${id}/activate`, { method: 'POST' }),
  deletePriceList: (id) => request(`/price-lists/${id}`, { method: 'DELETE' }),
  getStorageStatus: () => request('/files/storage-status'),
  listCloudFiles: () => request('/files'),
  downloadStoredFile: (fileId, fallbackFilename) =>
    downloadStoredFileFromApi(`/files/${fileId}/download`, fallbackFilename || 'price-list.xlsx')
};
