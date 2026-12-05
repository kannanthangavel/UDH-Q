import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import { api, setStoredToken, getStoredToken } from '../api/client';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState(null);
  const [authNotice, setAuthNotice] = useState('');

  const clearClientSessionData = useCallback((previousUserId = null) => {
    setStoredToken('');
    try {
      if (previousUserId) {
        localStorage.removeItem(`udqm_quotation_draft_${previousUserId}`);
      }
      localStorage.removeItem('udqm_quotation_draft');
    } catch {}
  }, []);

  const bootstrapSession = useCallback(async () => {
    try {
      setLoading(true);
      const token = getStoredToken();
      if (!token) {
        // Still try HttpOnly cookie-backed session verification
        const meRes = await api.getMe().catch(() => null);
        if (meRes?.isAuthenticated && meRes?.user) {
          setUser(meRes.user);
          const settingsRes = await api.getSettings().catch(() => null);
          if (settingsRes?.settings) setSettings(settingsRes.settings);
        } else {
          setUser(null);
        }
      } else {
        const meRes = await api.getMe().catch(() => null);
        if (meRes?.isAuthenticated && meRes?.user) {
          setUser(meRes.user);
          const settingsRes = await api.getSettings().catch(() => null);
          if (settingsRes?.settings) setSettings(settingsRes.settings);
        } else {
          clearClientSessionData();
          setUser(null);
        }
      }
    } catch (err) {
      console.warn('Session bootstrap error:', err);
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, [clearClientSessionData]);

  useEffect(() => {
    bootstrapSession();
  }, [bootstrapSession]);

  useEffect(() => {
    function handleUnauthorized(e) {
      clearClientSessionData(user?.id);
      setUser(null);
      setSettings(null);
      if (e?.detail?.code === 'SESSION_REVOKED_OR_EXPIRED') {
        setAuthNotice('Your session expired or was revoked on another device. Please sign in again.');
      }
    }
    window.addEventListener('udqm:unauthorized', handleUnauthorized);
    return () => window.removeEventListener('udqm:unauthorized', handleUnauthorized);
  }, [clearClientSessionData, user?.id]);

  async function loadSettings() {
    try {
      const settingsRes = await api.getSettings().catch(() => null);
      if (settingsRes?.settings) {
        setSettings(settingsRes.settings);
      }
    } catch (err) {
      console.warn('Settings refresh error:', err);
    }
  }

  async function login(username, password, turnstileToken = '') {
    const res = await api.login(username, password, turnstileToken);
    if (res.token) {
      setStoredToken(res.token);
      setUser(res.user);
      setAuthNotice('');
      await loadSettings();
    }
    return res;
  }

  async function logout() {
    const uid = user?.id;
    try {
      await api.logout();
    } catch {}
    clearClientSessionData(uid);
    setUser(null);
    setSettings(null);
  }

  function forceLocalLogout(reason = '') {
    const uid = user?.id;
    clearClientSessionData(uid);
    setUser(null);
    setSettings(null);
    if (reason) setAuthNotice(reason);
  }

  function updateUser(nextUser) {
    setUser((prev) => (prev ? { ...prev, ...nextUser } : nextUser));
  }

  async function changePassword(currentPassword, newPassword) {
    return api.changePassword(currentPassword, newPassword);
  }

  function updateLocalSettings(newSettings) {
    setSettings((prev) => ({ ...prev, ...newSettings }));
  }

  const value = {
    user,
    role: user?.role || 'staff',
    isAdmin: user?.role === 'admin',
    loading,
    settings,
    authNotice,
    setAuthNotice,
    login,
    logout,
    forceLocalLogout,
    updateUser,
    changePassword,
    refreshSettings: loadSettings,
    refreshSession: bootstrapSession,
    updateLocalSettings
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
