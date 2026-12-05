import React, { useState, useEffect, useCallback } from 'react';
import {
  KeyRound, CheckCircle2, AlertCircle, RefreshCw, Power, Save,
  Zap, ShieldCheck, Activity, MessageCircle, Globe, Lock
} from 'lucide-react';
import { api } from '../api/client';

export default function ApiManagement() {
  const [integrations, setIntegrations] = useState([]);
  const [logs, setLogs] = useState([]);
  const [deliveries, setDeliveries] = useState([]);
  const [loading, setLoading] = useState(true);
  const [drafts, setDrafts] = useState({});
  const [savingKey, setSavingKey] = useState('');
  const [testingKey, setTestingKey] = useState('');
  const [testResults, setTestResults] = useState({});
  const [notice, setNotice] = useState(null);
  const [activeTab, setActiveTab] = useState('providers');

  const loadAll = useCallback(async () => {
    try {
      setLoading(true);
      const [intRes, logRes, delRes] = await Promise.all([
        api.getIntegrations(),
        api.getIntegrationLogs({ limit: 50 }),
        api.getWhatsAppDeliveries().catch(() => ({ deliveries: [] }))
      ]);
      const list = intRes.integrations || [];
      setIntegrations(list);
      setLogs(logRes.logs || []);
      setDeliveries(delRes.deliveries || []);

      const nextDrafts = {};
      for (const item of list) {
        nextDrafts[item.provider_key] = {
          config: { ...(item.config || {}) },
          secrets: {}
        };
      }
      setDrafts(nextDrafts);
    } catch (err) {
      setNotice({ type: 'error', text: err.message || 'Failed to load API integrations' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function updateDraftField(providerKey, group, field, value) {
    setDrafts((prev) => ({
      ...prev,
      [providerKey]: {
        config: { ...(prev[providerKey]?.config || {}), ...(group === 'config' ? { [field]: value } : {}) },
        secrets: { ...(prev[providerKey]?.secrets || {}), ...(group === 'secrets' ? { [field]: value } : {}) }
      }
    }));
  }

  async function handleSave(providerKey) {
    setSavingKey(providerKey);
    setNotice(null);
    try {
      const payload = drafts[providerKey] || { config: {}, secrets: {} };
      const res = await api.updateIntegration(providerKey, payload);
      setNotice({ type: 'success', text: res.message || `${providerKey} saved securely.` });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    } finally {
      setSavingKey('');
    }
  }

  async function handleToggle(item) {
    try {
      const res = await api.toggleIntegration(item.provider_key, !item.is_enabled);
      setNotice({ type: 'success', text: res.message });
      await loadAll();
    } catch (err) {
      setNotice({ type: 'error', text: err.message });
    }
  }

  async function handleTest(providerKey) {
    setTestingKey(providerKey);
    try {
      const res = await api.testIntegration(providerKey);
      setTestResults((prev) => ({ ...prev, [providerKey]: res }));
      await loadAll();
    } catch (err) {
      setTestResults((prev) => ({ ...prev, [providerKey]: { success: false, message: err.message } }));
    } finally {
      setTestingKey('');
    }
  }

  const secretFieldsByProvider = {
    whatsapp_cloud: [
      { key: 'access_token', label: 'Permanent System User Access Token (WHATSAPP_ACCESS_TOKEN)' },
      { key: 'app_secret', label: 'Meta App Secret (WHATSAPP_APP_SECRET)' },
      { key: 'verify_token', label: 'Webhook Verify Token (WHATSAPP_WEBHOOK_VERIFY_TOKEN)' }
    ],
    cloudflare_turnstile: [
      { key: 'secret_key', label: 'Cloudflare Turnstile Secret Key (TURNSTILE_SECRET_KEY)' }
    ],
    smtp_email: [
      { key: 'api_key', label: 'Email Webhook Bearer Key (Optional)' }
    ],
    n8n_webhook: [
      { key: 'bearer_token', label: 'n8n Webhook Auth Token (Optional)' }
    ]
  };

  const configFieldsByProvider = {
    whatsapp_cloud: [
      { key: 'app_id', label: 'Meta App ID (META_APP_ID)' },
      { key: 'phone_number_id', label: 'WhatsApp Phone Number ID' },
      { key: 'business_account_id', label: 'WhatsApp Business Account ID (WABA)' },
      { key: 'template_name', label: 'Fallback Template Name' },
      { key: 'template_language', label: 'Template Language Code' }
    ],
    cloudflare_turnstile: [
      { key: 'site_key', label: 'Cloudflare Turnstile Site Key (TURNSTILE_SITE_KEY)' }
    ],
    smtp_email: [
      { key: 'webhook_url', label: 'Security Alert Email Webhook URL' },
      { key: 'from_email', label: 'Alert Sender Email' }
    ],
    n8n_webhook: [
      { key: 'webhook_url', label: 'n8n Webhook Trigger URL' }
    ]
  };

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 shadow-sm border border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start space-x-3">
          <div className="w-11 h-11 rounded-2xl bg-[#00545C] text-[#7DBA00] flex items-center justify-center shadow-sm flex-shrink-0">
            <KeyRound className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-xl font-black text-[#00545C]">Central API & Integrations Management</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              AES-256-GCM encrypted credential storage • WhatsApp Business Cloud API • Cloudflare Turnstile • Redacted Logs
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadAll}
          className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Refresh Health</span>
        </button>
      </div>

      {notice && (
        <div className={`p-3.5 rounded-xl border text-xs font-bold flex items-center space-x-2 ${
          notice.type === 'error' ? 'bg-rose-50 border-rose-200 text-rose-800' : 'bg-emerald-50 border-emerald-200 text-emerald-800'
        }`}>
          {notice.type === 'error' ? <AlertCircle className="w-4 h-4 text-rose-600" /> : <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
          <span>{notice.text}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="bg-white rounded-2xl p-1.5 border border-slate-200 inline-flex flex-wrap gap-1 text-xs font-bold">
        <button
          type="button"
          onClick={() => setActiveTab('providers')}
          className={`px-4 py-2 rounded-xl cursor-pointer ${activeTab === 'providers' ? 'bg-[#004D40] text-white' : 'text-slate-600 hover:bg-slate-100'}`}
        >
          Integrations ({integrations.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('deliveries')}
          className={`px-4 py-2 rounded-xl cursor-pointer ${activeTab === 'deliveries' ? 'bg-[#004D40] text-white' : 'text-slate-600 hover:bg-slate-100'}`}
        >
          WhatsApp Deliveries ({deliveries.length})
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('logs')}
          className={`px-4 py-2 rounded-xl cursor-pointer ${activeTab === 'logs' ? 'bg-[#004D40] text-white' : 'text-slate-600 hover:bg-slate-100'}`}
        >
          API Execution Logs ({logs.length})
        </button>
      </div>

      {activeTab === 'providers' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {integrations.map((item) => {
            const draft = drafts[item.provider_key] || { config: {}, secrets: {} };
            const cfgFields = configFieldsByProvider[item.provider_key] || [];
            const secFields = secretFieldsByProvider[item.provider_key] || [];
            const testInfo = testResults[item.provider_key];

            return (
              <div key={item.provider_key} className="bg-white rounded-2xl border border-slate-200 shadow-sm p-5 space-y-4">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center space-x-2">
                      <h3 className="text-sm font-black text-slate-900">{item.display_name}</h3>
                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                        item.status === 'connected'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : item.status === 'error'
                            ? 'bg-rose-50 text-rose-700 border border-rose-200'
                            : 'bg-slate-100 text-slate-600 border border-slate-200'
                      }`}>
                        {item.status}
                      </span>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Category: {item.category} {item.last_latency_ms != null ? `• Last Latency: ${item.last_latency_ms}ms` : ''}
                    </p>
                  </div>

                  <button
                    type="button"
                    onClick={() => handleToggle(item)}
                    className={`inline-flex items-center space-x-1 px-3 py-1.5 rounded-xl text-[11px] font-bold border cursor-pointer ${
                      item.is_enabled
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                        : 'bg-slate-100 border-slate-300 text-slate-600'
                    }`}
                  >
                    <Power className="w-3.5 h-3.5" />
                    <span>{item.is_enabled ? 'Enabled' : 'Disabled'}</span>
                  </button>
                </div>

                {/* Config fields */}
                <div className="space-y-3 text-xs">
                  {cfgFields.map((f) => (
                    <div key={f.key}>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">{f.label}</label>
                      <input
                        type="text"
                        value={draft.config?.[f.key] ?? ''}
                        onChange={(e) => updateDraftField(item.provider_key, 'config', f.key, e.target.value)}
                        className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                      />
                    </div>
                  ))}

                  {secFields.map((f) => {
                    const hint = item.secretHints?.[f.key];
                    return (
                      <div key={f.key}>
                        <div className="flex items-center justify-between mb-1">
                          <label className="text-[11px] font-bold text-slate-600 flex items-center space-x-1">
                            <Lock className="w-3 h-3 text-slate-400" />
                            <span>{f.label}</span>
                          </label>
                          {hint?.configured && (
                            <span className="text-[10px] font-mono font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                              Stored: {hint.masked}
                            </span>
                          )}
                        </div>
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={draft.secrets?.[f.key] ?? ''}
                          onChange={(e) => updateDraftField(item.provider_key, 'secrets', f.key, e.target.value)}
                          placeholder={hint?.configured ? 'Leave blank to keep encrypted secret' : 'Enter secret key/token'}
                          className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl font-mono text-xs focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                        />
                      </div>
                    );
                  })}
                </div>

                {item.provider_key === 'whatsapp_cloud' && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded-xl text-[11px] text-slate-600">
                    <span className="font-bold text-slate-800 block">Webhook Callback URL:</span>
                    <code className="font-mono text-[#00545C] break-all">
                      {typeof window !== 'undefined' ? `${window.location.origin}/api/whatsapp/webhook` : '/api/whatsapp/webhook'}
                    </code>
                  </div>
                )}

                {testInfo && (
                  <div className={`p-3 rounded-xl border text-[11px] font-semibold ${
                    testInfo.success ? 'bg-emerald-50 border-emerald-200 text-emerald-800' : 'bg-rose-50 border-rose-200 text-rose-800'
                  }`}>
                    {testInfo.message} ({testInfo.latencyMs}ms)
                  </div>
                )}

                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    disabled={testingKey === item.provider_key}
                    onClick={() => handleTest(item.provider_key)}
                    className="inline-flex items-center space-x-1.5 px-3.5 py-2 rounded-xl border border-[#00545C] text-[#00545C] hover:bg-emerald-50 text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>{testingKey === item.provider_key ? 'Testing...' : 'Test Connection'}</span>
                  </button>

                  <button
                    type="button"
                    disabled={savingKey === item.provider_key}
                    onClick={() => handleSave(item.provider_key)}
                    className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl bg-[#004D40] hover:bg-[#00332C] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                  >
                    <Save className="w-3.5 h-3.5 text-[#7DBA00]" />
                    <span>{savingKey === item.provider_key ? 'Encrypting...' : 'Save Configuration'}</span>
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {activeTab === 'deliveries' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase text-slate-500">
                <th className="py-3 px-4">Timestamp</th>
                <th className="py-3 px-4">Recipient</th>
                <th className="py-3 px-4">Type</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Meta Message ID / Error</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {deliveries.length === 0 ? (
                <tr><td colSpan={5} className="py-10 text-center text-slate-400">No WhatsApp Cloud API deliveries recorded yet.</td></tr>
              ) : deliveries.map((d) => (
                <tr key={d.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">{d.created_at}</td>
                  <td className="py-2.5 px-4">
                    <span className="font-bold text-slate-900 block">{d.recipient_name || 'Customer'}</span>
                    <span className="font-mono text-[10px] text-slate-500">+{d.recipient_phone}</span>
                  </td>
                  <td className="py-2.5 px-4 uppercase font-bold text-[10px] text-slate-600">{d.message_type}</td>
                  <td className="py-2.5 px-4">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-black uppercase ${
                      d.status === 'read' || d.status === 'delivered'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : d.status === 'failed'
                          ? 'bg-rose-50 text-rose-700 border border-rose-200'
                          : 'bg-sky-50 text-sky-700 border border-sky-200'
                    }`}>
                      {d.status}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 font-mono text-[10px] text-slate-600">
                    {d.error_message || d.wamid || '-'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'logs' && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-sm overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase text-slate-500">
                <th className="py-3 px-4">Time</th>
                <th className="py-3 px-4">Provider</th>
                <th className="py-3 px-4">Operation</th>
                <th className="py-3 px-4">HTTP / Latency</th>
                <th className="py-3 px-4">Result</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {logs.length === 0 ? (
                <tr><td colSpan={5} className="py-10 text-center text-slate-400">No API execution logs recorded yet.</td></tr>
              ) : logs.map((log) => (
                <tr key={log.id} className="hover:bg-slate-50">
                  <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">{log.created_at}</td>
                  <td className="py-2.5 px-4 font-mono font-bold text-[#00545C]">{log.provider_key}</td>
                  <td className="py-2.5 px-4 font-semibold">{log.operation}</td>
                  <td className="py-2.5 px-4 font-mono text-[11px]">{log.http_status || '-'} ({log.latency_ms ?? '-'}ms)</td>
                  <td className="py-2.5 px-4">
                    <span className={`px-2 py-0.5 rounded-full text-[10px] font-black ${
                      log.success ? 'bg-emerald-50 text-emerald-700' : 'bg-rose-50 text-rose-700'
                    }`}>
                      {log.success ? 'OK' : (log.error_message || 'ERROR')}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
