import React, { useState, useEffect, useCallback } from 'react';
import {
  Shield, Monitor, Smartphone, Tablet, LogOut, AlertTriangle,
  CheckCircle2, Globe, Clock, RefreshCw, Activity, Bell, Check
} from 'lucide-react';
import { api } from '../api/client';
import { useAuth } from '../context/AuthContext';

export default function SecurityCenter() {
  const { user, logout, forceLocalLogout } = useAuth();
  const [data, setData] = useState({ sessions: [], loginHistory: [], alerts: [], unreadAlerts: 0, activityLogs: [] });
  const [loading, setLoading] = useState(true);
  const [activeSubTab, setActiveSubTab] = useState('sessions');
  const [busyAction, setBusyAction] = useState('');
  const [notice, setNotice] = useState(null);

  const loadOverview = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getSecurityOverview();
      setData({
        sessions: res.sessions || [],
        loginHistory: res.loginHistory || [],
        alerts: res.alerts || [],
        unreadAlerts: res.unreadAlerts || 0,
        activityLogs: res.activityLogs || []
      });
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Failed to load security telemetry' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  async function handleLogoutThisDevice() {
    if (busyAction) return;
    setBusyAction('current');
    try {
      await api.logoutCurrentDevice();
      forceLocalLogout('You signed out of this device.');
    } catch {
      await logout();
    } finally {
      setBusyAction('');
    }
  }

  async function handleLogoutOtherDevices() {
    if (busyAction) return;
    setBusyAction('others');
    try {
      const res = await api.logoutOtherDevices();
      setNotice({ type: 'success', text: res.message || 'All other device sessions have been revoked immediately.' });
      await loadOverview();
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    } finally {
      setBusyAction('');
    }
  }

  async function handleRevokeSession(tokenId, isCurrent) {
    if (busyAction) return;
    setBusyAction(tokenId);
    try {
      const res = await api.revokeSession(tokenId);
      if (isCurrent || res.revokedCurrent) {
        forceLocalLogout('Current session revoked.');
        return;
      }
      setNotice({ type: 'success', text: 'Session revoked immediately.' });
      await loadOverview();
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    } finally {
      setBusyAction('');
    }
  }

  async function handleMarkAlertRead(id) {
    try {
      await api.markSecurityAlertRead(id);
      await loadOverview();
    } catch {}
  }

  async function handleMarkAllRead() {
    try {
      await api.markAllSecurityAlertsRead();
      await loadOverview();
    } catch {}
  }

  function DeviceIcon({ type }) {
    if (type === 'Mobile') return <Smartphone className="w-4 h-4 text-[#00545C]" />;
    if (type === 'Tablet') return <Tablet className="w-4 h-4 text-[#00545C]" />;
    return <Monitor className="w-4 h-4 text-[#00545C]" />;
  }

  return (
    <div className="space-y-6">
      {/* Top Guard Banner */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 shadow-sm border border-slate-200 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
        <div className="flex items-start space-x-3">
          <div className="w-11 h-11 rounded-2xl bg-[#00545C] text-[#7DBA00] flex items-center justify-center shadow-sm flex-shrink-0">
            <Shield className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center space-x-2">
              <h2 className="text-xl font-black text-[#00545C]">Security Guard & Session Control</h2>
              {data.unreadAlerts > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black border border-amber-300">
                  {data.unreadAlerts} Alert{data.unreadAlerts > 1 ? 's' : ''}
                </span>
              )}
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Account: <strong>{user?.name}</strong> ({user?.email}) • Immediate token revocation & login anomaly detection
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={loadOverview}
            className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            disabled={busyAction === 'others'}
            onClick={handleLogoutOtherDevices}
            className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 text-xs font-extrabold cursor-pointer disabled:opacity-50"
          >
            <LogOut className="w-3.5 h-3.5 text-amber-700" />
            <span>{busyAction === 'others' ? 'Revoking...' : 'Logout All Other Devices'}</span>
          </button>

          <button
            type="button"
            disabled={busyAction === 'current'}
            onClick={handleLogoutThisDevice}
            className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold cursor-pointer disabled:opacity-50"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Logout This Device</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className={`p-3.5 rounded-xl border text-xs font-bold flex items-center space-x-2 ${
          notice.type === 'error' ? 'bg-rose-50 border-rose-200 text-rose-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'
        }`}>
          {notice.type === 'error' ? <AlertTriangle className="w-4 h-4 text-rose-600" /> : <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Unread Suspicious Login Alerts */}
      {data.alerts.length > 0 && (
        <div className="bg-white rounded-2xl border border-amber-200 shadow-sm p-5 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center space-x-2 text-xs font-black uppercase tracking-wider text-amber-800">
              <Bell className="w-4 h-4 text-amber-600" />
              <span>Security Alerts ({data.unreadAlerts} Unread)</span>
            </div>
            {data.unreadAlerts > 0 && (
              <button
                type="button"
                onClick={handleMarkAllRead}
                className="text-[11px] font-bold text-[#00545C] hover:underline cursor-pointer"
              >
                Mark all read
              </button>
            )}
          </div>
          <div className="space-y-2 max-h-56 overflow-y-auto">
            {data.alerts.slice(0, 6).map((alert) => (
              <div
                key={alert.id}
                className={`p-3 rounded-xl border text-xs flex items-start justify-between gap-3 ${
                  alert.is_read
                    ? 'bg-slate-50 border-slate-200 text-slate-600'
                    : alert.severity === 'critical'
                      ? 'bg-rose-50 border-rose-200 text-rose-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div>
                  <div className="font-black flex items-center space-x-2">
                    <span>{alert.title}</span>
                    {!alert.is_read && <span className="px-1.5 py-0.2 bg-amber-600 text-white rounded text-[9px] uppercase">New</span>}
                  </div>
                  <p className="text-[11px] mt-0.5 leading-relaxed">{alert.message}</p>
                  <span className="text-[10px] opacity-75 block mt-1">{alert.created_at} • Email Alert: {alert.email_status}</span>
                </div>
                {!alert.is_read && (
                  <button
                    type="button"
                    onClick={() => handleMarkAlertRead(alert.id)}
                    className="p-1.5 rounded-lg bg-white border border-slate-200 hover:bg-slate-100 text-slate-700 cursor-pointer flex-shrink-0"
                    title="Acknowledge Alert"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Sub Tabs */}
      <div className="bg-white rounded-2xl p-1.5 border border-slate-200 inline-flex flex-wrap gap-1 text-xs font-bold">
        {[
          { id: 'sessions', label: `Active Sessions (${data.sessions.length})` },
          { id: 'history', label: `Login History (${data.loginHistory.length})` },
          { id: 'logs', label: `Security Activity Logs (${data.activityLogs.length})` }
        ].map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setActiveSubTab(t.id)}
            className={`px-4 py-2 rounded-xl cursor-pointer transition-colors ${
              activeSubTab === t.id ? 'bg-[#004D40] text-white' : 'text-slate-600 hover:bg-slate-100'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* Active Sessions */}
      {activeSubTab === 'sessions' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm divide-y divide-slate-100">
          {data.sessions.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">No active sessions found.</div>
          ) : (
            data.sessions.map((sess) => (
              <div key={sess.token_id} className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-start space-x-3">
                  <div className="w-9 h-9 rounded-xl bg-slate-100 flex items-center justify-center flex-shrink-0">
                    <DeviceIcon type={sess.device_type} />
                  </div>
                  <div className="text-xs">
                    <div className="flex items-center space-x-2 flex-wrap">
                      <span className="font-black text-slate-900">{sess.browser} on {sess.os}</span>
                      {sess.is_current && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black">
                          Current Device
                        </span>
                      )}
                      <span className="text-[10px] font-mono text-slate-400">ID: {sess.session_id}</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500 mt-1">
                      <span className="inline-flex items-center space-x-1">
                        <Globe className="w-3 h-3" />
                        <span>{sess.ip_address} • {sess.approx_location}</span>
                      </span>
                      <span className="inline-flex items-center space-x-1">
                        <Clock className="w-3 h-3" />
                        <span>Last Active: {sess.last_active_at}</span>
                      </span>
                    </div>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={busyAction === sess.token_id}
                  onClick={() => handleRevokeSession(sess.token_id, sess.is_current)}
                  className="px-3.5 py-1.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold cursor-pointer self-start sm:self-center disabled:opacity-50"
                >
                  {sess.is_current ? 'Sign Out' : 'Revoke Access'}
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* Login History */}
      {activeSubTab === 'history' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase text-slate-500">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">IP & Location</th>
                <th className="py-3 px-4">Browser / Device</th>
                <th className="py-3 px-4">Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.loginHistory.map((row) => (
                <tr key={row.id} className="hover:bg-slate-50">
                  <td className="py-3 px-4 font-mono text-[11px] text-slate-700">{row.created_at}</td>
                  <td className="py-3 px-4">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                      row.status === 'success'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : row.status === 'blocked'
                          ? 'bg-rose-100 text-rose-800 border border-rose-300'
                          : 'bg-amber-50 text-amber-800 border border-amber-200'
                    }`}>
                      {row.status}
                    </span>
                    {Boolean(row.is_suspicious) && (
                      <span className="ml-1.5 px-1.5 py-0.5 rounded bg-rose-600 text-white text-[9px] font-black">SUSPICIOUS</span>
                    )}
                  </td>
                  <td className="py-3 px-4">
                    <span className="font-mono font-bold text-slate-800 block">{row.ip_address}</span>
                    <span className="text-[10px] text-slate-500">{row.approx_location}</span>
                  </td>
                  <td className="py-3 px-4 text-slate-700">
                    <span className="font-semibold block">{row.browser} • {row.os}</span>
                    <span className="text-[10px] text-slate-400">{row.device_type}</span>
                  </td>
                  <td className="py-3 px-4 text-[11px] text-slate-500">
                    {row.suspicious_reason || row.failure_reason || (row.session_id ? `Session ${row.session_id}` : 'Normal')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Security Activity Logs */}
      {activeSubTab === 'logs' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase text-slate-500">
                <th className="py-3 px-4">Time</th>
                <th className="py-3 px-4">Action</th>
                <th className="py-3 px-4">Entity</th>
                <th className="py-3 px-4">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {data.activityLogs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500 whitespace-nowrap">{log.created_at}</td>
                  <td className="py-2.5 px-4">
                    <span className="inline-flex items-center space-x-1 font-bold text-[#00545C]">
                      <Activity className="w-3 h-3" />
                      <span>{log.action}</span>
                    </span>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-600">{log.entity}</td>
                  <td className="py-2.5 px-4 text-slate-700">{log.details}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
