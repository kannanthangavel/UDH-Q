import { request } from './apiClient';

export const authApi = {
  getTurnstileConfig: () => request('/auth/turnstile-config', { retries: 1 }),
  login: (username, password, turnstileToken = '') =>
    request('/auth/login', {
      method: 'POST',
      retries: 1,
      body: JSON.stringify({ username, password, turnstileToken })
    }),
  getMe: () => request('/auth/me', { retries: 1 }),
  logout: () => request('/auth/logout', { method: 'POST', retries: 0 }),
  updateProfile: (profile) => request('/auth/profile', { method: 'PUT', body: JSON.stringify(profile) }),
  changePassword: (currentPassword, newPassword) =>
    request('/auth/change-password', { method: 'POST', body: JSON.stringify({ currentPassword, newPassword }) }),
  getUsers: () => request('/auth/users'),
  createUser: (payload) => request('/auth/users', { method: 'POST', body: JSON.stringify(payload) })
};
