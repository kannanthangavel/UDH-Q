import { request } from './apiClient';

export const integrationsApi = {
  getIntegrations: () => request('/integrations'),
  getIntegrationLogs: (params = {}) => {
    const query = new URLSearchParams(params).toString();
    return request(`/integrations/logs?${query}`);
  },
  updateIntegration: (providerKey, payload) =>
    request(`/integrations/${encodeURIComponent(providerKey)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  toggleIntegration: (providerKey, enabled) =>
    request(`/integrations/${encodeURIComponent(providerKey)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled })
    }),
  testIntegration: (providerKey) =>
    request(`/integrations/${encodeURIComponent(providerKey)}/test`, {
      method: 'POST'
    })
};
