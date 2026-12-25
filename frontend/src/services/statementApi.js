import { request, getAbsoluteApiUrl } from './apiClient';

export const statementApi = {
  getStatements: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return request(`/statements?${query}`);
  },
  getStatement: (id) => request(`/statements/${id}`),
  createStatement: (data) => request('/statements', { method: 'POST', body: JSON.stringify(data) }),
  uploadOptechStatementPdf: (formData) => request('/statements/upload-optech-pdf', { method: 'POST', body: formData, timeoutMs: 90000 }),
  deleteStatement: (id) => request(`/statements/${id}`, { method: 'DELETE' }),
  getStatementPdfUrl: (id, format = 'A4') => getAbsoluteApiUrl(`/statements/${id}/pdf?format=${format}`)
};
