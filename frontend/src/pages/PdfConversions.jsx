import React, { useState, useEffect, useCallback } from 'react';
import {
  FileOutput, Search, Download, Eye, MessageCircle, Trash2,
  RefreshCw, FileText, CheckCircle2, AlertCircle
} from 'lucide-react';
import { api, downloadPdfFromApi } from '../api/client';
import { useSync } from '../context/SyncContext';
import QuotationPdfModal from '../components/QuotationPdfModal';
import WhatsAppShareModal from '../components/WhatsAppShareModal';
import ThemedConfirmDialog from '../components/ThemedConfirmDialog';
import { formatToDMY } from '../utils/dateHelper';

export default function PdfConversions() {
  const { moduleVersions } = useSync();
  const [conversions, setConversions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [totalCount, setTotalCount] = useState(0);

  const [selectedForPdf, setSelectedForPdf] = useState(null);
  const [selectedForWa, setSelectedForWa] = useState(null);
  const [downloadingId, setDownloadingId] = useState(null);
  const [toastMsg, setToastMsg] = useState(null);
  const [confirmState, setConfirmState] = useState({ isOpen: false, target: null });

  function showToast(text, isError = false) {
    setToastMsg({ text, isError });
    setTimeout(() => setToastMsg(null), 4000);
  }

  const loadConversions = useCallback(async () => {
    try {
      setLoading(true);
      const res = await api.getConversions({ search, page, limit: 25 });
      setConversions(res.conversions || []);
      setTotalPages(res.totalPages || 1);
      setTotalCount(res.total || 0);
    } catch (err) {
      showToast('Failed to load PDF conversion history: ' + err.message, true);
    } finally {
      setLoading(false);
    }
  }, [search, page]);

  useEffect(() => {
    loadConversions();
  }, [loadConversions, moduleVersions.conversions]);

  async function handleDownloadSource(conv) {
    try {
      await api.downloadSourcePdf(conv.id, conv.source_filename || `source-${conv.quotation_number}.pdf`);
      showToast(`✓ Downloaded original file "${conv.source_filename || 'source.pdf'}"`);
    } catch (err) {
      showToast('Failed to download original file: ' + err.message, true);
    }
  }

  function toModalDoc(conv, fullItems = null) {
    return {
      ...conv,
      items: fullItems || conv.items || [],
      quotation_date: conv.optech_date || conv.created_at?.split('T')[0],
      validity_date: conv.valid_until,
      payment_terms: conv.terms_mode || 'Cash',
      grand_total: conv.total_amount,
      isConversion: true,
      whatsappOnly: true
    };
  }

  async function handleViewPdf(conv) {
    try {
      const full = await api.getConversion(conv.id);
      if (full?.conversion) {
        setSelectedForPdf(toModalDoc(full.conversion));
      }
    } catch (err) {
      showToast('Failed to open conversion preview: ' + err.message, true);
    }
  }

  async function handleDownload(conv) {
    if (downloadingId === conv.id) return;
    try {
      setDownloadingId(conv.id);
      const safeCust = (conv.customer_name || 'Customer').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
      const safeQuote = (conv.quotation_number || 'Conversion').trim().replace(/[^A-Za-z0-9\-]+/g, '_');
      const res = await downloadPdfFromApi(
        `/conversions/${conv.id}/pdf?download=true&format=${conv.paper_format || 'A4'}`,
        `${safeCust}_${safeQuote}.pdf`
      );
      showToast(`✓ Downloaded ${res.filename}`);
      loadConversions();
    } catch (err) {
      showToast('Download failed: ' + err.message, true);
    } finally {
      setDownloadingId(null);
    }
  }

  async function handleOpenWa(conv) {
    try {
      const full = await api.getConversion(conv.id);
      if (full?.conversion) {
        setSelectedForWa(toModalDoc(full.conversion));
      }
    } catch (err) {
      showToast('Failed to open WhatsApp share: ' + err.message, true);
    }
  }

  async function handleConfirmDelete() {
    const target = confirmState.target;
    setConfirmState({ isOpen: false, target: null });
    if (!target) return;
    try {
      await api.deleteConversion(target.id);
      showToast(`✓ Deleted conversion ${target.quotation_number}`);
      loadConversions();
    } catch (err) {
      showToast('Delete failed: ' + err.message, true);
    }
  }

  return (
    <div className="space-y-6">
      {/* Header Card */}
      <div className="bg-white rounded-2xl p-5 sm:p-6 shadow-sm border border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-start space-x-3">
          <div className="w-11 h-11 rounded-2xl bg-[#00545C] text-[#7DBA00] flex items-center justify-center shadow-sm flex-shrink-0">
            <FileOutput className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-xl font-black text-[#00545C]">Optech & PDF Conversion History</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              {totalCount} converted PDF document(s) • Stored independently from your Quotations Register
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadConversions}
          className="inline-flex items-center space-x-1.5 px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>Sync Across Devices</span>
        </button>
      </div>

      {/* Search Bar */}
      <div className="bg-white rounded-2xl p-4 shadow-sm border border-slate-200">
        <div className="relative max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search converted quote #, Optech #, customer name, or file..."
            className="w-full pl-9 pr-4 py-2 text-xs bg-slate-50 border border-slate-300 rounded-xl focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#00545C]"
          />
        </div>
      </div>

      {/* Conversions Table */}
      <div className="bg-white rounded-2xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-black uppercase tracking-wider text-slate-500">
                <th className="py-3.5 px-4">Quote / Ref #</th>
                <th className="py-3.5 px-4">Customer</th>
                <th className="py-3.5 px-4">Source File</th>
                <th className="py-3.5 px-4">Items / Amount</th>
                <th className="py-3.5 px-4">Status</th>
                <th className="py-3.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400 font-semibold">
                    Loading PDF conversion history...
                  </td>
                </tr>
              ) : conversions.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    <FileText className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    <p className="font-bold text-slate-600">No converted PDFs recorded yet.</p>
                    <p className="text-[11px] mt-1">Optech PDF conversions will appear here cleanly without cluttering Quotations.</p>
                  </td>
                </tr>
              ) : (
                conversions.map((conv) => (
                  <tr key={conv.id} className="hover:bg-slate-50/80 transition-colors">
                    <td className="py-3.5 px-4">
                      <span className="font-mono font-black text-[#00545C] block">{conv.quotation_number}</span>
                      <span className="text-[10px] text-slate-400">
                        {formatToDMY(conv.optech_date || conv.created_at)} • {conv.terms_mode || 'Cash'}
                      </span>
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="font-bold text-slate-900 block">{conv.customer_name || 'Walk-in Customer'}</span>
                      {conv.customer_phone && (
                        <span className="text-[10px] text-slate-500 font-mono">{conv.customer_phone}</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="text-[11px] font-semibold text-slate-700 block truncate max-w-[180px]" title={conv.source_filename}>
                        {conv.source_filename || 'Optech PDF'}
                      </span>
                      <div className="flex items-center space-x-2">
                        <span className="text-[10px] text-slate-400 uppercase">{conv.origin_screen}</span>
                        {conv.source_file_id && (
                          <button
                            type="button"
                            onClick={() => handleDownloadSource(conv)}
                            className="text-[10px] font-bold text-[#00545C] hover:underline cursor-pointer"
                            title="Download original uploaded Optech PDF"
                          >
                            Source PDF
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4">
                      <span className="font-mono font-black text-slate-900 block">
                        ₹{Number(conv.total_amount || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                      <span className="text-[10px] text-slate-500">{conv.item_count} item(s) • {conv.paper_format || 'A4'}</span>
                    </td>
                    <td className="py-3.5 px-4">
                      <div className="flex flex-wrap gap-1">
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                          {conv.download_count || 0} DL
                        </span>
                        {conv.whatsapp_sent > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-teal-50 text-teal-800 border border-teal-200">
                            WA Shared
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3.5 px-4 text-right">
                      <div className="inline-flex items-center space-x-1.5">
                        <button
                          type="button"
                          onClick={() => handleViewPdf(conv)}
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-100 cursor-pointer"
                          title="Preview PDF & Share WhatsApp"
                        >
                          <Eye className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          disabled={downloadingId === conv.id}
                          onClick={() => handleDownload(conv)}
                          className="inline-flex items-center space-x-1 px-2.5 py-1.5 rounded-lg bg-[#7DBA00] hover:bg-[#8ee000] text-[#003B40] font-black text-[11px] cursor-pointer disabled:opacity-50"
                          title="Download Converted PDF"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{downloadingId === conv.id ? '...' : 'PDF'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenWa(conv)}
                          className="p-1.5 rounded-lg border border-emerald-200 text-emerald-700 hover:bg-emerald-50 cursor-pointer"
                          title="Share to WhatsApp"
                        >
                          <MessageCircle className="w-4 h-4" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmState({ isOpen: true, target: conv })}
                          className="p-1.5 rounded-lg text-rose-500 hover:bg-rose-50 cursor-pointer"
                          title="Delete Conversion"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {totalPages > 1 && (
          <div className="p-3 border-t border-slate-100 flex items-center justify-between text-xs text-slate-500">
            <span>Page {page} of {totalPages} ({totalCount} total)</span>
            <div className="flex space-x-1">
              <button disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="px-3 py-1 rounded bg-slate-100 hover:bg-slate-200 disabled:opacity-40 cursor-pointer">Previous</button>
              <button disabled={page >= totalPages} onClick={() => setPage(p => p + 1)} className="px-3 py-1 rounded bg-slate-100 hover:bg-slate-200 disabled:opacity-40 cursor-pointer">Next</button>
            </div>
          </div>
        )}
      </div>

      {selectedForPdf && (
        <QuotationPdfModal
          quotation={selectedForPdf}
          whatsappOnly={true}
          onClose={() => setSelectedForPdf(null)}
          onShareWhatsApp={() => {
            const c = selectedForPdf;
            setSelectedForPdf(null);
            setSelectedForWa(c);
          }}
        />
      )}

      {selectedForWa && (
        <WhatsAppShareModal
          quotation={selectedForWa}
          onClose={() => setSelectedForWa(null)}
          onShared={() => {
            setSelectedForWa(null);
            loadConversions();
          }}
        />
      )}

      <ThemedConfirmDialog
        isOpen={confirmState.isOpen}
        title="Delete Conversion Record"
        message={`Remove converted PDF record "${confirmState.target?.quotation_number}" from PDF Conversion History?`}
        confirmText="Delete"
        cancelText="Cancel"
        type="danger"
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmState({ isOpen: false, target: null })}
      />

      {toastMsg && (
        <div className={`fixed bottom-6 right-6 z-50 font-bold text-xs py-3 px-5 rounded-2xl shadow-2xl flex items-center space-x-2 border ${
          toastMsg.isError ? 'bg-rose-950 text-rose-100 border-rose-700' : 'bg-[#00545C] text-[#7DBA00] border-[#7DBA00]/50'
        }`}>
          {toastMsg.isError ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
          <span>{toastMsg.text}</span>
        </div>
      )}
    </div>
  );
}
