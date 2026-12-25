import React, { useState, useRef, useEffect } from 'react';
import {
  X, Upload, FileSpreadsheet, Download, Share2, CheckCircle2,
  AlertCircle, RefreshCw, ExternalLink
} from 'lucide-react';
import { api, fetchBinaryPdfBlob, triggerBlobDownload } from '../api/client';
import { formatToDMY } from '../utils/dateHelper';
import {
  normalizeIndianPhone,
  buildOfficialStatementWhatsAppMessage,
  openWhatsAppWebChat
} from '../utils/whatsappShareHelper';

function fmtINR(val) {
  return '₹' + Math.abs(Number(val) || 0).toLocaleString('en-IN', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}

export default function OptechStatementUploadModal({ onClose, onStatementCreated }) {
  const fileInputRef = useRef(null);
  const lockRef = useRef(false);
  const generatedCacheRef = useRef(null);
  const waCloudConfiguredRef = useRef(false);

  const [isDragging, setIsDragging] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [sourceFilename, setSourceFilename] = useState('');
  const [parsedMeta, setParsedMeta] = useState(null);

  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [paperFormat, setPaperFormat] = useState('A4');
  const [entries, setEntries] = useState([]);

  const [isProcessing, setIsProcessing] = useState(false);
  const [activeAction, setActiveAction] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [fallbackWaUrl, setFallbackWaUrl] = useState('');

  useEffect(() => {
    api.getWhatsAppStatus?.()
      .then((res) => {
        waCloudConfiguredRef.current = Boolean(res?.configured && res?.enabled);
      })
      .catch(() => {
        waCloudConfiguredRef.current = false;
      });
  }, []);

  function resetAll() {
    setParseError('');
    setWarnings([]);
    setParsedMeta(null);
    setSourceFilename('');
    setCustomerName('');
    setCustomerPhone('');
    setCustomerAddress('');
    setCustomerGstin('');
    setEntries([]);
    setActionSuccess('');
    setFallbackWaUrl('');
    generatedCacheRef.current = null;
  }

  async function processFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.pdf') && file.type !== 'application/pdf') {
      setParseError('Please upload a valid Optech Statement / Ledger PDF file.');
      return;
    }

    try {
      setIsParsing(true);
      setParseError('');
      setActionSuccess('');
      setFallbackWaUrl('');
      generatedCacheRef.current = null;

      const formData = new FormData();
      formData.append('file', file);

      const res = await api.uploadOptechStatementPdf(formData);
      const st = res?.statement || {};

      setSourceFilename(res?.filename || file.name);
      setWarnings(Array.isArray(res?.warnings) ? res.warnings : []);
      setParsedMeta(st);
      setCustomerName(st.customer_name || '');
      setCustomerPhone(st.customer_phone || '');
      setCustomerAddress(st.customer_address || '');
      setCustomerGstin(st.customer_gstin || '');
      setEntries(Array.isArray(st.entries) ? st.entries : []);
    } catch (err) {
      setParseError(err.message || 'Unable to parse Optech Statement PDF.');
    } finally {
      setIsParsing(false);
    }
  }

  async function runAction(action) {
    if (lockRef.current || !parsedMeta) return;
    const cleanName = customerName.trim();
    if (!cleanName) {
      setParseError('Customer name is required.');
      return;
    }

    const cleanPhoneDigits = normalizeIndianPhone(customerPhone);
    if (action === 'share' && cleanPhoneDigits.length !== 10) {
      setParseError('Enter a valid 10-digit customer mobile number to share on WhatsApp.');
      return;
    }

    let preOpenedTab = null;
    if (action === 'share' && !waCloudConfiguredRef.current && typeof window !== 'undefined') {
      preOpenedTab = window.open('', '_blank');
    }

    try {
      lockRef.current = true;
      setIsProcessing(true);
      setActiveAction(action);
      setParseError('');
      setActionSuccess('');
      setFallbackWaUrl('');
      setStatusMessage('Saving UD-QM Statement...');

      const payload = {
        customer_name: cleanName,
        customer_phone: cleanPhoneDigits || customerPhone.trim(),
        customer_address: customerAddress.trim(),
        customer_gstin: customerGstin.trim().toUpperCase(),
        period_from: parsedMeta.period_from,
        period_to: parsedMeta.period_to,
        opening_balance: parsedMeta.opening_balance || 0,
        opening_balance_type: parsedMeta.opening_balance_type || 'Dr',
        total_debit: parsedMeta.total_debit || 0,
        total_credit: parsedMeta.total_credit || 0,
        closing_balance: parsedMeta.closing_balance || 0,
        closing_balance_type: parsedMeta.closing_balance_type || 'Dr',
        entries,
        paper_format: paperFormat,
        source_filename: sourceFilename
      };

      const sig = JSON.stringify({
        customer_name: payload.customer_name,
        customer_phone: payload.customer_phone,
        customer_address: payload.customer_address,
        customer_gstin: payload.customer_gstin,
        paper_format: payload.paper_format,
        entry_count: entries.length,
        source_filename: payload.source_filename
      });

      let cached = generatedCacheRef.current;
      if (!cached || cached.signature !== sig) {
        const res = await api.createStatement(payload);
        const created = res?.statement;
        if (!created?.id) {
          throw new Error('Failed to save UD-QM statement record.');
        }

        if (onStatementCreated) onStatementCreated(created);

        setStatusMessage(`Rendering UD-QM Statement PDF (${entries.length} entries)...`);
        const safeCust = (created.customer_name || 'Customer').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        const fallbackFilename = `${safeCust}_Statement_${created.statement_number}.pdf`;

        const { blob: pdfBlob, filename: serverFilename } = await fetchBinaryPdfBlob(
          `/statements/${created.id}/pdf?format=${paperFormat}&download=true`
        );

        cached = {
          signature: sig,
          statement: created,
          pdfBlob,
          targetFilename: serverFilename || fallbackFilename
        };
        generatedCacheRef.current = cached;
      }

      if (action === 'download') {
        triggerBlobDownload(cached.pdfBlob, cached.targetFilename);
        setActionSuccess(`UD-QM Statement PDF downloaded: ${cached.targetFilename}`);
        return;
      }

      if (action === 'share') {
        const waMessage = buildOfficialStatementWhatsAppMessage(cached.statement);
        const dispatchResult = openWhatsAppWebChat({
          phone10Digits: cleanPhoneDigits,
          messageText: waMessage,
          preOpenedTab
        });
        if (dispatchResult.fallbackWaUrl) {
          setFallbackWaUrl(dispatchResult.fallbackWaUrl);
        }
        setActionSuccess(`Opened WhatsApp Web chat for +91 ${cleanPhoneDigits} with statement summary and live PDF link.`);
      }
    } catch (err) {
      if (preOpenedTab && !preOpenedTab.closed) {
        try { preOpenedTab.close(); } catch {}
      }
      setParseError(err.message || 'Unable to generate UD-QM Statement PDF.');
    } finally {
      lockRef.current = false;
      setStatusMessage('');
      setActiveAction(null);
      setIsProcessing(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4 bg-slate-900/60 backdrop-blur-xs">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden">

        {/* Header */}
        <div className="bg-gradient-to-r from-[#00545C] to-[#0A6D77] px-6 py-4 text-white flex items-center justify-between flex-shrink-0">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-[#7DBA00] text-[#003B40] flex items-center justify-center shadow-md font-black">
              <FileSpreadsheet className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-base sm:text-lg font-black tracking-tight">
                  Optech Statement PDF Converter
                </h2>
                <span className="bg-[#7DBA00] text-[#003B40] text-[10px] font-black px-2 py-0.5 rounded-full uppercase">
                  Multi-Page
                </span>
              </div>
              <p className="text-xs text-emerald-100">
                Upload 1-page, 5-page, or 15-page Optech ledger statements → automatic UD-QM pagination with repeating headers &amp; Page X of Y.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-emerald-100 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          {parseError && (
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 flex items-start space-x-2.5 text-rose-800 text-xs">
              <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{parseError}</div>
              <button type="button" onClick={() => setParseError('')} className="text-rose-500 hover:text-rose-700 cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {!parsedMeta && (
            <div
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                if (e.dataTransfer?.files?.[0]) processFile(e.dataTransfer.files[0]);
              }}
              className={`border-2 border-dashed rounded-2xl p-8 sm:p-12 text-center cursor-pointer transition-all ${
                isParsing
                  ? 'border-[#00545C] bg-emerald-50/50 cursor-wait'
                  : isDragging
                    ? 'border-[#7DBA00] bg-emerald-50/70'
                    : 'border-slate-300 hover:border-[#00545C] hover:bg-slate-50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                onChange={(e) => processFile(e.target.files?.[0])}
                className="hidden"
              />
              {isParsing ? (
                <div className="flex flex-col items-center space-y-3">
                  <RefreshCw className="w-10 h-10 text-[#00545C] animate-spin" />
                  <div>
                    <p className="font-extrabold text-sm text-slate-800">Extracting Multi-Page Optech Statement...</p>
                    <p className="text-xs text-slate-500 mt-1">Reading Opening Balance, Sales, Receipts, Sales Returns &amp; Closing Balance...</p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center space-y-3">
                  <div className="w-14 h-14 rounded-2xl bg-[#00545C]/10 text-[#00545C] flex items-center justify-center">
                    <Upload className="w-7 h-7" />
                  </div>
                  <div>
                    <p className="font-extrabold text-sm sm:text-base text-slate-800">
                      Click to choose or drop Optech Statement / Ledger PDF here
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      Supports single-page and multi-page statements (5, 10, 15+ pages) with automatic running balance verification.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {parsedMeta && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 bg-emerald-50 border border-emerald-200 rounded-xl px-4 py-2.5 text-xs">
                <div className="flex items-center space-x-2 text-emerald-900 font-bold">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span>
                    Parsed <strong>{entries.length}</strong> entries from <strong>{sourceFilename}</strong> ({parsedMeta.source_page_count || 1} source page{parsedMeta.source_page_count === 1 ? '' : 's'})
                  </span>
                </div>
                <button
                  type="button"
                  onClick={resetAll}
                  className="text-[#00545C] hover:underline font-bold cursor-pointer"
                >
                  Upload Another PDF
                </button>
              </div>

              {warnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-xs text-amber-900 space-y-1">
                  {warnings.map((w, i) => (
                    <div key={i} className="flex items-start space-x-2">
                      <AlertCircle className="w-3.5 h-3.5 text-amber-600 mt-0.5 flex-shrink-0" />
                      <span>{w}</span>
                    </div>
                  ))}
                </div>
              )}

              {/* KPI Strip */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Opening Balance</div>
                  <div className="text-sm font-black text-slate-900 mt-0.5">
                    {fmtINR(parsedMeta.opening_balance)} {parsedMeta.opening_balance_type || 'Dr'}
                  </div>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Total Debit (Sales)</div>
                  <div className="text-sm font-black text-slate-900 mt-0.5">{fmtINR(parsedMeta.total_debit)}</div>
                </div>
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-emerald-700">Total Credit</div>
                  <div className="text-sm font-black text-emerald-800 mt-0.5">{fmtINR(parsedMeta.total_credit)}</div>
                </div>
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-3">
                  <div className="text-[10px] font-bold uppercase text-amber-800">Closing Balance</div>
                  <div className="text-sm font-black text-amber-900 mt-0.5">
                    {fmtINR(parsedMeta.closing_balance)} {parsedMeta.closing_balance_type || 'Dr'}
                  </div>
                </div>
              </div>

              {/* Editable Header Fields */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Customer / Ledger Name *</label>
                  <input
                    type="text"
                    value={customerName}
                    onChange={(e) => setCustomerName(e.target.value)}
                    className="w-full px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 focus:border-[#00545C] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Customer Phone (for WhatsApp)</label>
                  <input
                    type="text"
                    value={customerPhone}
                    onChange={(e) => setCustomerPhone(e.target.value)}
                    placeholder="10-digit mobile number"
                    className="w-full px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 focus:border-[#00545C] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-600 mb-1">Address</label>
                  <input
                    type="text"
                    value={customerAddress}
                    onChange={(e) => setCustomerAddress(e.target.value)}
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:border-[#00545C] focus:outline-none"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">GSTIN (Optional)</label>
                    <input
                      type="text"
                      value={customerGstin}
                      onChange={(e) => setCustomerGstin(e.target.value)}
                      className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:border-[#00545C] focus:outline-none uppercase"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">Paper Format</label>
                    <select
                      value={paperFormat}
                      onChange={(e) => setPaperFormat(e.target.value)}
                      className="w-full px-3 py-2 text-xs font-semibold rounded-lg border border-slate-300 focus:border-[#00545C] focus:outline-none bg-white"
                    >
                      <option value="A4">A4 Portrait</option>
                      <option value="A5">A5 Portrait</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Entries Preview Table */}
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex items-center justify-between text-[11px] font-bold text-slate-700">
                  <span>Ledger Entries Preview ({entries.length} rows)</span>
                  <span className="text-slate-500">
                    {formatToDMY(parsedMeta.period_from)} to {formatToDMY(parsedMeta.period_to)}
                  </span>
                </div>
                <div className="max-h-60 overflow-y-auto">
                  <table className="w-full text-[11px] border-collapse">
                    <thead className="sticky top-0 bg-[#0B4A3A] text-white">
                      <tr>
                        <th className="px-2.5 py-2 text-left">Date</th>
                        <th className="px-2.5 py-2 text-left">Particulars</th>
                        <th className="px-2.5 py-2 text-left">Vch No</th>
                        <th className="px-2.5 py-2 text-right">Debit</th>
                        <th className="px-2.5 py-2 text-right">Credit</th>
                        <th className="px-2.5 py-2 text-right">Balance</th>
                      </tr>
                    </thead>
                    <tbody>
                      {entries.map((e, idx) => (
                        <tr key={idx} className={idx % 2 === 1 ? 'bg-slate-50' : 'bg-white'}>
                          <td className="px-2.5 py-1.5 border-b border-slate-100 whitespace-nowrap">{e.date_display || formatToDMY(e.date)}</td>
                          <td className="px-2.5 py-1.5 border-b border-slate-100">
                            <span className="font-semibold text-slate-800">{e.particulars}</span>
                            {e.narration && <div className="text-[10px] text-slate-500">{e.narration}</div>}
                          </td>
                          <td className="px-2.5 py-1.5 border-b border-slate-100 whitespace-nowrap text-slate-600">{e.voucher_no || '-'}</td>
                          <td className="px-2.5 py-1.5 border-b border-slate-100 text-right tabular-nums">{e.debit > 0 ? Number(e.debit).toLocaleString('en-IN', { minimumFractionDigits: 2 }) : ''}</td>
                          <td className="px-2.5 py-1.5 border-b border-slate-100 text-right tabular-nums text-emerald-700 font-semibold">{e.credit > 0 ? Number(e.credit).toLocaleString('en-IN', { minimumFractionDigits: 2 }) : ''}</td>
                          <td className="px-2.5 py-1.5 border-b border-slate-100 text-right tabular-nums font-semibold">{Number(e.balance || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })} {e.balance_type || 'Dr'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {statusMessage && (
                <div className="flex items-center space-x-2 text-xs font-semibold text-[#00545C]">
                  <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  <span>{statusMessage}</span>
                </div>
              )}

              {actionSuccess && (
                <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-center justify-between text-xs text-emerald-900">
                  <div className="flex items-center space-x-2 font-semibold">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    <span>{actionSuccess}</span>
                  </div>
                  {fallbackWaUrl && (
                    <a
                      href={fallbackWaUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center space-x-1 font-bold text-[#00545C] underline ml-2"
                    >
                      <span>Open Chat</span>
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {/* Clean 2-CTA Footer */}
        {parsedMeta && (
          <div className="sticky bottom-0 bg-slate-50 border-t border-slate-200 px-6 py-3.5 flex items-center justify-end gap-3 flex-shrink-0">
            <button
              type="button"
              disabled={isProcessing}
              onClick={() => runAction('share')}
              className="inline-flex items-center space-x-2 px-4 py-2.5 rounded-xl border border-[#25D366] bg-white hover:bg-emerald-50 text-emerald-800 font-bold text-xs sm:text-sm transition-all cursor-pointer disabled:opacity-50"
            >
              {isProcessing && activeAction === 'share'
                ? <RefreshCw className="w-4 h-4 animate-spin" />
                : <Share2 className="w-4 h-4 text-[#25D366]" />}
              <span>Share with WhatsApp</span>
            </button>

            <button
              type="button"
              disabled={isProcessing}
              onClick={() => runAction('download')}
              className="inline-flex items-center space-x-2 px-5 py-2.5 rounded-xl bg-[#00545C] hover:bg-[#0A6D77] text-white font-black text-xs sm:text-sm shadow-md transition-all cursor-pointer disabled:opacity-50"
            >
              {isProcessing && activeAction === 'download'
                ? <RefreshCw className="w-4 h-4 animate-spin" />
                : <Download className="w-4 h-4 text-[#7DBA00]" />}
              <span>Download PDF</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
