import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { useAuth } from './AuthContext';
import { api, getApiUrl, getDeviceId } from '../api/client';

const SyncContext = createContext(null);

const INITIAL_VERSIONS = {
  price_list: 0,
  products: 0,
  quotations: 0,
  conversions: 0,
  customers: 0,
  settings: 0,
  profile: 0,
  draft: 0,
  receipts: 0,
  supplier_bills: 0
};

export function SyncProvider({ children }) {
  const { user, refreshSettings, refreshSession } = useAuth();
  const [syncStatus, setSyncStatus] = useState('synced'); // 'synced' | 'syncing' | 'error' | 'offline'
  const [syncError, setSyncError] = useState('');
  const [lastSyncedAt, setLastSyncedAt] = useState(null);
  const [storageInfo, setStorageInfo] = useState(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [moduleVersions, setModuleVersions] = useState(INITIAL_VERSIONS);
  const lastSeqRef = useRef(0);
  const refreshTimersRef = useRef(null);

  const bumpModules = useCallback((modules = []) => {
    if (!modules.length) return;
    setModuleVersions((prev) => {
      const next = { ...prev };
      for (const mod of modules) {
        if (mod && Object.prototype.hasOwnProperty.call(next, mod)) {
          next[mod] = (next[mod] || 0) + 1;
        }
      }
      return next;
    });
  }, []);

  const handleIncomingSyncEvent = useCallback((evt) => {
    if (!evt || !evt.module) return;
    if (evt.seq && evt.seq > lastSeqRef.current) {
      lastSeqRef.current = evt.seq;
    }
    setLastSyncedAt(evt.timestamp || new Date().toISOString());
    setSyncStatus('synced');
    setSyncError('');

    const myDevice = getDeviceId();
    const isRemote = !evt.sourceDevice || evt.sourceDevice !== myDevice;

    bumpModules([evt.module]);

    if (isRemote && evt.module === 'settings') {
      refreshSettings?.();
    }
    if (isRemote && evt.module === 'profile') {
      refreshSession?.();
    }
  }, [bumpModules, refreshSession, refreshSettings]);

  const syncNow = useCallback(async ({ silent = false } = {}) => {
    if (!user?.id) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      setSyncStatus('offline');
      return;
    }
    if (!silent) {
      setSyncStatus('syncing');
    }
    try {
      const res = await api.getSyncState(lastSeqRef.current);
      if (res.storage) setStorageInfo(res.storage);
      if (res.latestSeq && res.latestSeq > lastSeqRef.current) {
        lastSeqRef.current = res.latestSeq;
      }
      if (Array.isArray(res.events) && res.events.length > 0) {
        const myDevice = getDeviceId();
        const uniqueRemoteModules = [];
        let needsSettingsRefresh = false;
        let needsProfileRefresh = false;

        for (const ev of res.events) {
          if (ev.seq > lastSeqRef.current) lastSeqRef.current = ev.seq;
          const isRemote = !ev.sourceDevice || ev.sourceDevice !== myDevice;
          if (isRemote && ev.module && !uniqueRemoteModules.includes(ev.module)) {
            uniqueRemoteModules.push(ev.module);
          }
          if (isRemote && ev.module === 'settings') needsSettingsRefresh = true;
          if (isRemote && ev.module === 'profile') needsProfileRefresh = true;
        }

        if (uniqueRemoteModules.length > 0) {
          bumpModules(uniqueRemoteModules);
        }
        if (needsSettingsRefresh) refreshSettings?.();
        if (needsProfileRefresh) refreshSession?.();
      }
      setLastSyncedAt(res.serverTime || new Date().toISOString());
      setSyncStatus('synced');
      setSyncError('');
    } catch (err) {
      setSyncStatus('error');
      setSyncError(err.message || 'Sync check failed');
    }
  }, [user?.id, bumpModules, refreshSettings, refreshSession]);

  // Reset sync state when user changes / logs out
  useEffect(() => {
    lastSeqRef.current = 0;
    setModuleVersions(INITIAL_VERSIONS);
    setStorageInfo(null);
    setSseConnected(false);
    if (!user?.id) {
      setSyncStatus('synced');
      setLastSyncedAt(null);
      setSyncError('');
    }
  }, [user?.id]);

  // Real-time SSE connection + fallback polling + focus/online triggers
  useEffect(() => {
    if (!user?.id) return undefined;

    let es = null;
    let pollTimer = null;
    let closed = false;

    // Initial sync state snapshot
    syncNow({ silent: true });

    try {
      const streamUrl = getApiUrl(`/sync/stream?deviceId=${encodeURIComponent(getDeviceId())}`);
      if (typeof EventSource !== 'undefined') {
        es = new EventSource(streamUrl, { withCredentials: true });
        es.addEventListener('connected', (e) => {
          if (closed) return;
          setSseConnected(true);
          setSyncStatus('synced');
          try {
            const data = JSON.parse(e.data || '{}');
            if (data.latestSeq && data.latestSeq > lastSeqRef.current) {
              lastSeqRef.current = data.latestSeq;
            }
            if (data.storage) setStorageInfo(data.storage);
            setLastSyncedAt(data.serverTime || new Date().toISOString());
          } catch {}
        });
        es.addEventListener('sync', (e) => {
          if (closed) return;
          try {
            const payload = JSON.parse(e.data || '{}');
            handleIncomingSyncEvent(payload);
          } catch {}
        });
        es.onerror = () => {
          if (closed) return;
          setSseConnected(false);
        };
      }
    } catch {
      setSseConnected(false);
    }

    const pollMs = sseConnected ? 15000 : 5000;
    pollTimer = setInterval(() => {
      syncNow({ silent: true });
    }, pollMs);
    refreshTimersRef.current = pollTimer;

    const onFocusOrVisible = () => {
      if (document.visibilityState === 'visible') {
        syncNow({ silent: true });
      }
    };
    const onOnline = () => syncNow({ silent: false });
    const onOffline = () => setSyncStatus('offline');

    window.addEventListener('focus', onFocusOrVisible);
    document.addEventListener('visibilitychange', onFocusOrVisible);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);

    return () => {
      closed = true;
      if (es) {
        try { es.close(); } catch {}
      }
      if (pollTimer) clearInterval(pollTimer);
      window.removeEventListener('focus', onFocusOrVisible);
      document.removeEventListener('visibilitychange', onFocusOrVisible);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [user?.id, sseConnected, handleIncomingSyncEvent, syncNow]);

  const triggerLocalRefresh = useCallback((modules = []) => {
    setLastSyncedAt(new Date().toISOString());
    setSyncStatus('synced');
    bumpModules(modules);
  }, [bumpModules]);

  const value = {
    syncStatus,
    setSyncStatus,
    syncError,
    lastSyncedAt,
    storageInfo,
    sseConnected,
    moduleVersions,
    syncNow,
    triggerLocalRefresh
  };

  return <SyncContext.Provider value={value}>{children}</SyncContext.Provider>;
}

export function useSync() {
  const ctx = useContext(SyncContext);
  if (!ctx) {
    return {
      syncStatus: 'synced',
      setSyncStatus: () => {},
      syncError: '',
      lastSyncedAt: null,
      storageInfo: null,
      sseConnected: false,
      moduleVersions: INITIAL_VERSIONS,
      syncNow: async () => {},
      triggerLocalRefresh: () => {}
    };
  }
  return ctx;
}
