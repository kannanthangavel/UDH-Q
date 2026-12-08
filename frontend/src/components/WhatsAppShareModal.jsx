import React, { useState, useEffect, useRef } from 'react';
import {
  MessageCircle, Copy, Check, X, AlertCircle,
  FileText, Download, CheckCircle2, Loader2
} from 'lucide-react';
import { api, getQuickDownloadUrl, downloadPdfFromApi, fetchBinaryPdfBlob, triggerBlobDownload } from '../api/client';
import {
  normalizeIndianPhone,
  buildOfficialWhatsAppMessage,
  shouldPreOpenWhatsAppTab,
  dispatchPdfViaShareMode
} from '../utils/whatsappShareHelper';

export { normalizeIndianPhone };

export default function WhatsAppShareModal({ quotation, onClose, onShared }) {
  if (!quotation) return null;

  const isConversionDoc = Boolean(
    quotation?.isConversion || quotation?.source_type === 'optech_pdf' || quotation?.whatsappOnly
  );
  const pdfFormat = quotation.paper_format || 'A4';
  const pdfApiPath = isConversionDoc
    ? `/conversions/${quotation.id}/pdf?format=${pdfFormat}&download=true`
    : `/quotations/${quotation.id}/pdf?format=${pdfFormat}&download=true`;

  const [phone, setPhone] = useState(() => normalizeIndianPhone(quotation.customer_phone));
  const [shareMode, setShareMode] = useState('copy');
  const [langTab, setLangTab] = useState('english');
  const [copied, setCopied] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const [isSharingWhatsApp, setIsSharingWhatsApp] = useState(false);
  const [shareSuccessNotice, setShareSuccessNotice] = useState('');
  const [errorMessage, setErrorMessage] = useState('');
  const [fallbackWaUrl, setFallbackWaUrl] = useState('');
  const waCloudConfiguredRef = useRef(false);
  const preloadedPdfRef = useRef(null);

  const [message, setMessage] = useState(() =>
    buildOfficialWhatsAppMessage(quotation, { isConversionDoc, lang: 'english' })
  );

  useEffect(() => {
    api.getWhatsAppConfig()
      .then((cfg) => {
        waCloudConfiguredRef.current = Boolean(cfg?.configured && cfg?.enabled !== false);
      })
      .catch(() => {
        waCloudConfiguredRef.current = false;
      });
  }, []);

  useEffect(() => {
    if (quotation?.customer_phone) {
      setPhone(normalizeIndianPhone(quotation.customer_phone));
    }
    setMessage(buildOfficialWhatsAppMessage(quotation, { isConversionDoc, lang: langTab }));
  }, [quotation?.customer_phone, quotation?.id]);

  // Pre-warm PDF blob on modal open so "Send a Copy" triggers OS Share Sheet within synchronous user gesture
  useEffect(() => {
    let active = true;
    preloadedPdfRef.current = quotation?.preloadedPdfBlob?.size > 100
      ? { blob: quotation.preloadedPdfBlob, filename: targetPdfFilename }
      : null;

    if (!preloadedPdfRef.current && quotation?.id) {
      fetchBinaryPdfBlob(pdfApiPath)
        .then(({ blob, filename }) => {
          if (active && blob?.size > 100) {
            preloadedPdfRef.current = { blob, filename: filename || targetPdfFilename };
          }
        })
        .catch(() => {});
    }
    return () => { active = false; };
  }, [quotation?.id, pdfApiPath]);

  const cleanDigits = normalizeIndianPhone(phone);
  const isValidPhone = cleanDigits.length === 10;

  const cleanCustomerName = (quotation.customer_name || 'Customer').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  const cleanQuoteNum = (quotation.quotation_number || 'Quote').trim().replace(/[^A-Za-z0-9\-]+/g, '_');
  const targetPdfFilename = quotation.preloadedPdfFilename || `${cleanCustomerName}_${cleanQuoteNum}.pdf`;
  const pdfDownloadUrl = getQuickDownloadUrl(isConversionDoc ? 'conversion' : 'quote', quotation.id || quotation.quotation_number);

  function handleTabChange(tabKey) {
    setLangTab(tabKey);
    setMessage(buildOfficialWhatsAppMessage(quotation, { isConversionDoc, lang: tabKey }));
  }

  function handleCopyMessage() {
    navigator.clipboard.writeText(message);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  async function resolveVerifiedPdf() {
    if (preloadedPdfRef.current?.blob?.size > 100) {
      return preloadedPdfRef.current;
    }
    if (quotation?.preloadedPdfBlob && quotation.preloadedPdfBlob.size > 100) {
      return { blob: quotation.preloadedPdfBlob, filename: targetPdfFilename };
    }
    const { blob, filename } = await fetchBinaryPdfBlob(pdfApiPath);
    const resolved = { blob, filename: filename || targetPdfFilename };
    preloadedPdfRef.current = resolved;
    return resolved;
  }

  async function handleShareWithWhatsApp() {
    if (isSharingWhatsApp) return;
    setErrorMessage('');
    setShareSuccessNotice('');
    setFallbackWaUrl('');

    if (shareMode === 'link' && !isValidPhone) {
      setErrorMessage('Please enter a valid 10-digit Indian mobile number (e.g. 9842711223).');
      return;
    }
    if (waCloudConfiguredRef.current && !isValidPhone) {
      setErrorMessage('Please enter a valid 10-digit Indian mobile number for Cloud API delivery.');
      return;
    }

    // Open WhatsApp Web tab synchronously only in Share Link mode so popup blocker permits it
    let preOpenedTab = null;
    if (shouldPreOpenWhatsAppTab(waCloudConfiguredRef.current, shareMode)) {
      try {
        preOpenedTab = window.open('', '_blank');
        if (preOpenedTab && preOpenedTab.document) {
          preOpenedTab.document.write(
            '<html><head><title>Opening WhatsApp Web...</title></head><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;color:#00545C;background:#f5f8f5;"><div><h3>Preparing Quotation PDF &amp; Opening WhatsApp Web...</h3><p>Please wait 1–2 seconds.</p></div></body></html>'
          );
        }
      } catch {
        preOpenedTab = null;
      }
    }

    setIsSharingWhatsApp(true);
    try {
      if (waCloudConfiguredRef.current && shareMode === 'copy') {
        try {
          const res = await api.sendWhatsAppPdf({
            ...(isConversionDoc ? { conversionId: quotation.id } : { quotationId: quotation.id }),
            to: `91${cleanDigits}`,
            customerName: quotation.customer_name || '',
            caption: message
          });
          setShareSuccessNotice(res.message || `Sent PDF via WhatsApp Cloud API to +91 ${cleanDigits}.`);
          if (onShared) onShared();
          return;
        } catch (cloudErr) {
          console.warn('Cloud API fallback:', cloudErr);
        }
      }

      const { blob, filename } = await resolveVerifiedPdf();

      const finalText = (message || '').includes(pdfDownloadUrl)
        ? message
        : `${message}\n\n📄 Download PDF:\n${pdfDownloadUrl}`;

      const dispatchResult = await dispatchPdfViaShareMode({
        mode: shareMode,
        pdfBlob: blob,
        filename,
        phone10Digits: cleanDigits,
        messageText: finalText,
        title: `Quotation ${quotation.quotation_number || ''}`,
        preOpenedTab
      });

      if (dispatchResult.fallbackWaUrl) {
        setFallbackWaUrl(dispatchResult.fallbackWaUrl);
      }

      if (dispatchResult.outcome === 'shared_copy' || dispatchResult.outcome === 'shared_link') {
        const shareTask = isConversionDoc
          ? api.markConversionShared(quotation.id)
          : api.auditShare(quotation.id, 'whatsapp', cleanDigits ? `+91${cleanDigits}` : 'share_sheet');
        shareTask.catch(() => {});
        if (onShared) onShared();
      }

      setShareSuccessNotice(dispatchResult.notice);
    } catch (err) {
      if (preOpenedTab && !preOpenedTab.closed) {
        try { preOpenedTab.close(); } catch {}
      }
      setErrorMessage(err.message || 'Unable to prepare quotation PDF for WhatsApp.');
    } finally {
      setIsSharingWhatsApp(false);
    }
  }

  async function handleDownloadPdfOnly() {
    if (isDownloadingPdf) return;
    try {
      setIsDownloadingPdf(true);
      setErrorMessage('');
      if (quotation?.preloadedPdfBlob && quotation.preloadedPdfBlob.size > 100) {
        triggerBlobDownload(quotation.preloadedPdfBlob, targetPdfFilename);
      } else {
        await downloadPdfFromApi(pdfApiPath, targetPdfFilename);
      }
      setShareSuccessNotice(`Downloaded ${targetPdfFilename}`);
    } catch (err) {
      setErrorMessage('Error downloading PDF: ' + err.message);
    } finally {
      setIsDownloadingPdf(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 overflow-y-auto bg-black/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4">
      <div className="bg-white rounded-2xl max-w-xl w-full shadow-2xl border border-slate-200 overflow-hidden animate-in fade-in zoom-in-95 flex flex-col max-h-[92vh]">

        {/* Header */}
        <div className="bg-[#00545C] text-white px-6 py-4 flex items-center justify-between">
          <div className="flex items-center space-x-2.5">
            <div className="w-9 h-9 rounded-full bg-emerald-500/20 flex items-center justify-center text-emerald-300">
              <MessageCircle className="w-5 h-5 text-[#25D366]" />
            </div>
            <div>
              <h3 className="font-extrabold text-base leading-tight">Quotation Document &amp; WhatsApp</h3>
              <p className="text-xs text-emerald-200 font-mono">
                {quotation.quotation_number} • {quotation.customer_name}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer"
            title="Close"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-6 space-y-4 overflow-y-auto flex-1">

          {errorMessage && (
            <div className="bg-rose-50 border border-rose-300 text-rose-900 px-4 py-3 rounded-xl flex items-center space-x-2 text-xs font-bold">
              <AlertCircle className="w-5 h-5 text-rose-600 flex-shrink-0" />
              <span>{errorMessage}</span>
            </div>
          )}

          {shareSuccessNotice && (
            <div className="bg-emerald-50 border border-emerald-300 text-emerald-900 px-4 py-3 rounded-xl flex items-center justify-between gap-2 text-xs font-bold">
              <div className="flex items-center space-x-2">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                <span>{shareSuccessNotice}</span>
              </div>
              {fallbackWaUrl && (
                <a
                  href={fallbackWaUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="underline font-extrabold text-[#00545C] flex-shrink-0"
                >
                  Open Chat
                </a>
              )}
            </div>
          )}

          {/* Share Option Selector (Adobe-style: Send a Copy vs Share Link) */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
              Share Method
            </label>
            <div className="grid grid-cols-2 gap-2 bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => setShareMode('copy')}
                className={`py-2 px-3 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                  shareMode === 'copy'
                    ? 'bg-[#00545C] text-white shadow-sm'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Send a Copy (Attach PDF + Text)
              </button>
              <button
                type="button"
                onClick={() => setShareMode('link')}
                className={`py-2 px-3 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                  shareMode === 'link'
                    ? 'bg-[#00545C] text-white shadow-sm'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Share Link (WhatsApp Web)
              </button>
            </div>
          </div>

          {/* Recipient Phone */}
          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                Customer WhatsApp Mobile Number
              </label>
              <span className="text-[11px] font-mono text-slate-500">
                {isValidPhone ? `+91 ${cleanDigits}` : '10-Digit Mobile'}
              </span>
            </div>
            <div className="flex rounded-xl shadow-xs border border-slate-300 overflow-hidden focus-within:ring-2 focus-within:ring-[#00545C]">
              <span className="inline-flex items-center px-3.5 bg-slate-100 text-slate-700 text-xs font-bold border-r border-slate-300">
                +91
              </span>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. 9842711223"
                className="w-full px-3 py-2 text-sm font-semibold text-slate-900 focus:outline-none"
              />
            </div>
          </div>

          {/* Language Tabs Selector */}
          <div>
            <label className="block text-xs font-bold uppercase tracking-wider text-slate-700 mb-2">
              Message Language
            </label>
            <div className="grid grid-cols-3 gap-2 bg-slate-100 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => handleTabChange('english')}
                className={`py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                  langTab === 'english'
                    ? 'bg-[#00545C] text-white shadow-sm'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Official Standard
              </button>
              <button
                type="button"
                onClick={() => handleTabChange('tamil')}
                className={`py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                  langTab === 'tamil'
                    ? 'bg-[#00545C] text-white shadow-sm'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                தமிழ் (Tamil)
              </button>
              <button
                type="button"
                onClick={() => handleTabChange('tanglish')}
                className={`py-2 text-xs font-bold rounded-lg transition-all cursor-pointer ${
                  langTab === 'tanglish'
                    ? 'bg-[#00545C] text-white shadow-sm'
                    : 'text-slate-700 hover:text-slate-900 hover:bg-slate-200/60'
                }`}
              >
                Tanglish
              </button>
            </div>
          </div>

          {/* Message Preview Box */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                WhatsApp Message Content (Includes PDF Link)
              </label>
              <button
                type="button"
                onClick={handleCopyMessage}
                className="flex items-center space-x-1 text-xs text-emerald-700 hover:text-emerald-800 font-bold bg-emerald-50 px-2.5 py-1 rounded-lg border border-emerald-200 transition-colors cursor-pointer"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copied ? 'Copied!' : 'Copy'}</span>
              </button>
            </div>
            <textarea
              rows={8}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full text-xs font-mono p-3 bg-slate-50 border border-slate-300 rounded-xl text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#00545C] leading-relaxed"
            />
          </div>

          <div className="bg-slate-50 px-3.5 py-2.5 rounded-xl border border-slate-200 flex items-center space-x-2 text-[11px] text-slate-600">
            <FileText className="w-4 h-4 text-[#00545C] flex-shrink-0" />
            <span>
              {shareMode === 'copy' ? (
                <>
                  <strong>Send a Copy</strong> attaches <strong className="font-mono">{targetPdfFilename}</strong> + your message directly via WhatsApp Cloud API or your device Share Sheet — without separate downloads.
                </>
              ) : (
                <>
                  <strong>Share Link</strong> opens WhatsApp Web chat for <strong className="font-mono">{isValidPhone ? `+91 ${cleanDigits}` : 'the entered number'}</strong> with your message and live clickable PDF link.
                </>
              )}
            </span>
          </div>

        </div>

        {/* Footer — Strictly 2 CTAs: Share with WhatsApp (Secondary) & Download PDF (Primary) */}
        <div className="bg-slate-50 px-6 py-4 border-t border-slate-200 flex flex-col-reverse sm:flex-row sm:items-center sm:justify-end gap-2.5">
          <button
            type="button"
            disabled={isSharingWhatsApp}
            onClick={handleShareWithWhatsApp}
            className="inline-flex items-center justify-center space-x-2 min-h-[44px] px-5 py-2.5 rounded-xl border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-800 font-bold text-xs sm:text-sm shadow-xs transition-all cursor-pointer disabled:opacity-50"
          >
            {isSharingWhatsApp ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-emerald-700" />
                <span>Opening WhatsApp Web...</span>
              </>
            ) : (
              <>
                <MessageCircle className="w-4 h-4 text-[#25D366]" />
                <span>Share with WhatsApp</span>
              </>
            )}
          </button>

          <button
            type="button"
            disabled={isDownloadingPdf}
            onClick={handleDownloadPdfOnly}
            className="inline-flex items-center justify-center space-x-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-[#00545C] hover:bg-[#003B40] text-white font-extrabold text-xs sm:text-sm shadow-sm transition-all cursor-pointer disabled:opacity-50"
          >
            {isDownloadingPdf ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin text-[#7DBA00]" />
                <span>Downloading PDF...</span>
              </>
            ) : (
              <>
                <Download className="w-4 h-4 text-[#7DBA00]" />
                <span>Download PDF</span>
              </>
            )}
          </button>
        </div>

      </div>
    </div>
  );
}
