import { request } from './apiClient';

export const conversionApi = {
  getConversions: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return request(`/conversions?${query}`);
  },
  getConversion: (id) => request(`/conversions/${id}`),
  createConversion: (data) => request('/conversions', { method: 'POST', body: JSON.stringify(data) }),
  deleteConversion: (id) => request(`/conversions/${id}`, { method: 'DELETE' }),
  markConversionShared: (id) => request(`/conversions/${id}/mark-shared`, { method: 'POST' })
};
