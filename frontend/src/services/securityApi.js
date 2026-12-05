import { request } from './apiClient';

export const securityApi = {
  getSecurityOverview: () => request('/security/overview'),
  getSecuritySessions: () => request('/security/sessions'),
  logoutCurrentDevice: () => request('/security/sessions/logout-current', { method: 'POST' }),
  logoutOtherDevices: () => request('/security/sessions/logout-others', { method: 'POST' }),
  revokeSession: (tokenId) => request(`/security/sessions/${encodeURIComponent(tokenId)}/revoke`, { method: 'POST' }),
  markSecurityAlertRead: (id) => request(`/security/alerts/${id}/read`, { method: 'POST' }),
  markAllSecurityAlertsRead: () => request('/security/alerts/read-all', { method: 'POST' })
};
