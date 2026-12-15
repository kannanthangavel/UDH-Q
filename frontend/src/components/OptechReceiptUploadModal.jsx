import React, { useState, useRef, useEffect } from 'react';
import {
  Receipt, Upload, CheckCircle2, AlertCircle, RefreshCw,
  Download, MessageSquare, X, Calendar, AlertTriangle,
  Building2, FileText, ChevronDown, ChevronUp
} from 'lucide-react';
import { api, fetchBinaryPdfBlob, triggerBlobDownload } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { toYMDString, getTodayYMD } from '../utils/dateHelper';
import {
  normalizeIndianPhone,
  buildOfficialReceiptWhatsAppMessage,
  openWhatsAppWebChat
} from '../utils/whatsappShareHelper';

export default function OptechReceiptUploadModal({ isOpen, onClose, onReceiptCreated }) {
  const { settings } = useAuth();
  const [isDragging, setIsDragging] = useState(false);
  const [isParsing, setIsParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [warnings, setWarnings] = useState([]);
  const [parsedMeta, setParsedMeta] = useState(null);
  const [showRawText, setShowRawText] = useState(false);

  // Editable extracted fields
  const [receiptNumber, setReceiptNumber] = useState('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [billNo, setBillNo] = useState('');
  const [paymentDate, setPaymentDate] = useState(() => getTodayYMD());
  const [paymentMode, setPaymentMode] = useState('Cash');
  const [referenceNo, setReferenceNo] = useState('');
  const [previousAmount, setPreviousAmount] = useState('0');
  const [amountPaid, setAmountPaid] = useState('');
  const [balanceAmount, setBalanceAmount] = useState('0');
  const [paperFormat, setPaperFormat] = useState(settings?.default_paper_format || 'A4');
  const [notes, setNotes] = useState('');

  // Conversion execution state
  const [isProcessing, setIsProcessing] = useState(false);
  const [activeAction, setActiveAction] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [fallbackWaUrl, setFallbackWaUrl] = useState('');

  const fileInputRef = useRef(null);
  const generatedCacheRef = useRef(null);
  const lockRef = useRef(false);
  const waCloudConfiguredRef = useRef(false);

  useEffect(() => {
    if (!isOpen) return;
    api.getWhatsAppConfig()
      .then((cfg) => {
        waCloudConfiguredRef.current = Boolean(cfg?.configured && cfg?.enabled !== false);
      })
      .catch(() => {
        waCloudConfiguredRef.current = false;
      });
    if (!parsedMeta && settings?.default_paper_format) {
      setPaperFormat(settings.default_paper_format);
    }
  }, [isOpen, settings?.default_paper_format]);

  if (!isOpen) return null;

  function resetAll() {
    setIsDragging(false);
    setIsParsing(false);
    setParseError('');
    setWarnings([]);
    setParsedMeta(null);
    setShowRawText(false);
    setReceiptNumber('');
    setCustomerName('');
    setCustomerPhone('');
    setCustomerAddress('');
    setCustomerGstin('');
    setBillNo('');
    setPaymentDate(getTodayYMD());
    setPaymentMode('Cash');
    setReferenceNo('');
    setPreviousAmount('0');
    setAmountPaid('');
    setBalanceAmount('0');
    setPaperFormat(settings?.default_paper_format || 'A4');
    setNotes('');
    setIsProcessing(false);
    setActiveAction(null);
    setStatusMessage('');
    setActionSuccess('');
    setFallbackWaUrl('');
    generatedCacheRef.current = null;
    lockRef.current = false;
  }

  function handleClose() {
    resetAll();
    onClose();
  }

  async function processFile(selectedFile) {
    if (!selectedFile) return;
    const isPdf = selectedFile.type === 'application/pdf' || /\.pdf$/i.test(selectedFile.name || '');
    if (!isPdf) {
      setParseError('Please upload a valid Optech Receipt .pdf file.');
      return;
    }

    setParseError('');
    setActionSuccess('');
    setWarnings([]);
    setIsParsing(true);
    generatedCacheRef.current = null;

    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      const res = await api.uploadOptechReceiptPdf(formData);
      const rec = res?.receipt || {};

      setParsedMeta({
        filename: res.filename || selectedFile.name,
        rawExtractedText: res.rawExtractedText || ''
      });
      setWarnings(Array.isArray(res.warnings) ? res.warnings : []);
      setReceiptNumber(rec.optech_receipt_no || '');
      setCustomerName(rec.customer_name || '');
      setCustomerPhone(rec.customer_phone || '');
      setCustomerAddress(rec.customer_address || '');
      setCustomerGstin(rec.customer_gstin || '');
      setBillNo(rec.bill_no || '');
      setPaymentDate(toYMDString(rec.payment_date) || getTodayYMD());
      setPaymentMode(rec.payment_mode || 'Cash');
      setReferenceNo(rec.reference_no || '');
      setPreviousAmount(rec.previous_amount != null ? String(rec.previous_amount) : '0');
      setAmountPaid(rec.amount_paid > 0 ? String(rec.amount_paid) : '');
      setBalanceAmount(rec.balance_amount != null ? String(rec.balance_amount) : '0');
      setNotes(rec.notes || '');
    } catch (err) {
      setParseError(err.message || 'Unable to parse Optech Receipt PDF.');
    } finally {
      setIsParsing(false);
    }
  }

  async function handleConvert(action = 'download') {
    if (lockRef.current || isProcessing || activeAction) return;

    const cleanName = customerName.trim();
    if (!cleanName) {
      setParseError('Customer Name is required before converting receipt.');
      return;
    }

    const paidNum = parseFloat(amountPaid);
    if (!paidNum || paidNum <= 0) {
      setParseError('Valid Amount Paid (> 0) is required.');
      return;
    }

    const cleanPhoneDigits = normalizeIndianPhone(customerPhone);
    if (action === 'share' && cleanPhoneDigits.length !== 10) {
      setParseError('Please enter a valid 10-digit Customer WhatsApp mobile number before sharing.');
      return;
    }
    if (customerPhone.trim() && cleanPhoneDigits.length !== 10) {
      setParseError('Customer Phone must be a valid 10-digit mobile number (or leave blank when only downloading).');
      return;
    }

    let preOpenedTab = null;
    if (action === 'share' && !waCloudConfiguredRef.current && typeof window !== 'undefined') {
      try {
        preOpenedTab = window.open('', '_blank');
        if (preOpenedTab && preOpenedTab.document) {
          preOpenedTab.document.write(
            '<html><head><title>Opening WhatsApp Web...</title></head><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;color:#00545C;background:#f5f8f5;"><div><h3>Preparing Receipt &amp; Opening WhatsApp Web...</h3><p>Please wait 1–2 seconds.</p></div></body></html>'
          );
        }
      } catch {
        preOpenedTab = null;
      }
    }

    try {
      lockRef.current = true;
      setIsProcessing(true);
      setActiveAction(action);
      setParseError('');
      setActionSuccess('');
      setFallbackWaUrl('');
      setStatusMessage('Saving UD-QM Receipt...');

      const receiptPayload = {
        receipt_number: receiptNumber.trim(),
        customer_name: cleanName,
        customer_phone: cleanPhoneDigits || customerPhone.trim(),
        customer_address: customerAddress.trim(),
        customer_gstin: customerGstin.trim().toUpperCase(),
        bill_no: billNo.trim(),
        payment_date: toYMDString(paymentDate) || getTodayYMD(),
        payment_mode: paymentMode,
        reference_no: referenceNo.trim(),
        previous_amount: Math.max(0, parseFloat(previousAmount) || 0),
        amount_paid: paidNum,
        balance_amount: Math.max(0, parseFloat(balanceAmount) || 0),
        notes: notes.trim(),
        paper_format: paperFormat
      };

      const sig = JSON.stringify(receiptPayload);
      let cached = generatedCacheRef.current;

      if (!cached || cached.signature !== sig) {
        const res = await api.createReceipt(receiptPayload);
        const created = res?.receipt;
        if (!created?.id) {
          throw new Error('Failed to create UD-QM receipt record.');
        }

        if (onReceiptCreated) {
          onReceiptCreated(created);
        }

        setStatusMessage('Generating UD-QM Receipt PDF...');
        const safeCust = (created.customer_name || 'Customer').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        const safeRecNo = (created.receipt_number || 'Receipt').trim().replace(/[^A-Za-z0-9\-]+/g, '_');
        const fallbackFilename = `${safeCust}_Receipt_${safeRecNo}.pdf`;

        const { blob: pdfBlob, filename: serverFilename } = await fetchBinaryPdfBlob(
          `/receipts/${created.id}/pdf?format=${paperFormat}&download=true`
        );

        cached = {
          signature: sig,
          receipt: created,
          pdfBlob,
          targetFilename: serverFilename || fallbackFilename
        };
        generatedCacheRef.current = cached;
      }

      if (action === 'download') {
        triggerBlobDownload(cached.pdfBlob, cached.targetFilename);
        setActionSuccess(`UD-QM Receipt PDF downloaded: ${cached.targetFilename}`);
        return;
      }

      if (action === 'share') {
        if (waCloudConfiguredRef.current) {
          try {
            const sendRes = await api.sendWhatsAppPdf({
              receiptId: cached.receipt.id,
              to: `91${cleanPhoneDigits}`,
              customerName: cleanName,
              caption: `Udhayam Agencies Payment Receipt ${cached.receipt.receipt_number} (Paid: ₹${Number(cached.receipt.amount_paid || 0).toFixed(2)})`
            });
            setActionSuccess(
              `Sent Receipt PDF directly to +91 ${cleanPhoneDigits} via WhatsApp Cloud API (${sendRes.wamid || sendRes.status || 'sent'}).`
            );
            return;
          } catch (cloudErr) {
            console.warn('Cloud API receipt dispatch failed, falling back to WhatsApp Web:', cloudErr);
          }
        }

        const waMessage = buildOfficialReceiptWhatsAppMessage(cached.receipt);
        const dispatchResult = openWhatsAppWebChat({
          phone10Digits: cleanPhoneDigits,
          messageText: waMessage,
          preOpenedTab
        });

        if (dispatchResult.fallbackWaUrl) {
          setFallbackWaUrl(dispatchResult.fallbackWaUrl);
        }
        setActionSuccess(dispatchResult.notice);
      }
    } catch (err) {
      if (preOpenedTab && !preOpenedTab.closed) {
        try { preOpenedTab.close(); } catch {}
      }
      setParseError(err.message || 'Unable to convert Optech Receipt PDF.');
    } finally {
      lockRef.current = false;
      setStatusMessage('');
      setActiveAction(null);
      setIsProcessing(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-3xl max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">

        {/* Header */}
        <div className="bg-gradient-to-r from-[#00545C] to-[#0A6D77] px-6 py-4 text-white flex items-center justify-between flex-shrink-0">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-[#7DBA00] text-[#003B40] flex items-center justify-center shadow-md font-black">
              <Receipt className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-base sm:text-lg font-black tracking-tight">
                  Optech Receipt PDF Auto-Converter
                </h2>
                <span className="bg-[#7DBA00] text-[#003B40] text-[10px] font-black px-2 py-0.5 rounded-full uppercase">
                  UD-QM Style
                </span>
              </div>
              <p className="text-xs text-emerald-100">
                Upload Optech Receipt / Voucher PDF → verify details → instant UD-QM A4/A5 Payment Receipt PDF &amp; WhatsApp Share!
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={handleClose}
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
                if (e.dataTransfer?.files?.[0]) {
                  processFile(e.dataTransfer.files[0]);
                }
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
                <div className="flex flex-col items-center justify-center space-y-3">
                  <RefreshCw className="w-10 h-10 text-[#00545C] animate-spin" />
                  <div>
                    <p className="font-extrabold text-sm text-slate-800">Extracting Optech Receipt Details...</p>
                    <p className="text-xs text-slate-500 mt-1">Reading Customer, Bill Ref, Mode, Amount Paid &amp; Balance...</p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center space-y-3">
                  <div className="w-14 h-14 rounded-2xl bg-[#00545C]/10 text-[#00545C] flex items-center justify-center">
                    <Upload className="w-7 h-7" />
                  </div>
                  <div>
                    <p className="font-extrabold text-sm sm:text-base text-slate-800">
                      Click to choose or drop Optech Receipt PDF here
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      Automatically extracts customer details, receipt no, bill reference, payment mode, amount paid, and balance due into UD-QM&apos;s official receipt layout.
                    </p>
                  </div>
                </div>
              )}
            </div>
          )}

          {parsedMeta && (
            <div className="space-y-4">
              {/* Parsed File Strip */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl px-4 py-2.5 flex items-center justify-between text-xs">
                <div className="flex items-center space-x-2 min-w-0">
                  <FileText className="w-4 h-4 text-[#00545C] flex-shrink-0" />
                  <span className="font-bold text-slate-800 truncate">{parsedMeta.filename}</span>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-[#00545C] hover:underline font-bold cursor-pointer flex-shrink-0 ml-2"
                >
                  Change PDF
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={(e) => processFile(e.target.files?.[0])}
                  className="hidden"
                />
              </div>

              {warnings.length > 0 && (
                <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 flex items-start space-x-2.5 text-xs text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    {warnings.map((w, i) => <div key={i}>{w}</div>)}
                  </div>
                </div>
              )}

              {/* Customer Details */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-500 flex items-center space-x-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#00545C]" />
                  <span>Customer Details</span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Customer Name *</label>
                    <input
                      type="text"
                      value={customerName}
                      onChange={(e) => setCustomerName(e.target.value)}
                      placeholder="Customer / Firm Name"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Phone (WhatsApp)</label>
                    <input
                      type="tel"
                      value={customerPhone}
                      onChange={(e) => setCustomerPhone(e.target.value)}
                      placeholder="10-digit mobile"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Customer GSTIN</label>
                    <input
                      type="text"
                      value={customerGstin}
                      onChange={(e) => setCustomerGstin(e.target.value)}
                      placeholder="e.g. 33BLRPS4392G3ZI"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-mono uppercase text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Address / Location</label>
                    <input
                      type="text"
                      value={customerAddress}
                      onChange={(e) => setCustomerAddress(e.target.value)}
                      placeholder="City / Address"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                    />
                  </div>
                </div>
              </div>

              {/* Settlement & Amount Details */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 space-y-3 text-xs">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-500">
                  Payment &amp; Voucher Details
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Receipt / Voucher No</label>
                    <input
                      type="text"
                      value={receiptNumber}
                      onChange={(e) => setReceiptNumber(e.target.value)}
                      placeholder="Auto UDR-... if blank"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-mono font-bold text-[#00545C] focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Payment Date *</label>
                    <div className="relative">
                      <input
                        type="date"
                        value={toYMDString(paymentDate)}
                        onChange={(e) => setPaymentDate(e.target.value)}
                        onClick={(e) => { try { e.target.showPicker(); } catch {} }}
                        className="w-full px-3 py-2 pr-8 bg-white border border-slate-300 rounded-lg font-medium text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#00545C] cursor-pointer"
                      />
                      <Calendar className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    </div>
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Txn / Cheque / On Account</label>
                    <input
                      type="text"
                      value={referenceNo}
                      onChange={(e) => setReferenceNo(e.target.value)}
                      placeholder="e.g. INDIAN BANK, PERUNDURAI / UPI Ref"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                    />
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Payment Mode</label>
                  <div className="flex flex-wrap gap-1.5">
                    {['UPI', 'Cash', 'Cheque', 'Bank Transfer'].map((mode) => (
                      <button
                        key={mode}
                        type="button"
                        onClick={() => setPaymentMode(mode)}
                        className={`text-[11px] font-extrabold px-3 py-1.5 rounded-lg transition-colors cursor-pointer ${
                          paymentMode === mode
                            ? 'bg-[#00545C] text-white'
                            : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                        }`}
                      >
                        {mode}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Bill / Invoice No(s) <span className="font-normal text-slate-400">(supports 20+ comma-separated bills)</span>
                  </label>
                  <textarea
                    rows={2}
                    value={billNo}
                    onChange={(e) => setBillNo(e.target.value)}
                    placeholder="e.g. B.34864, 34869, 34962, ..."
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00545C] leading-relaxed"
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 p-3 bg-emerald-50/70 rounded-xl border border-emerald-200">
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">Previous Amt (Rs.)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={previousAmount}
                      onChange={(e) => setPreviousAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg font-bold text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#00545C]"
                    />
                  </div>
                  <div>
                    <label className="block font-extrabold text-emerald-900 mb-1">Amount Paid (Rs.) *</label>
                    <input
                      type="number"
                      step="0.01"
                      value={amountPaid}
                      onChange={(e) => setAmountPaid(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-3 py-2 bg-white border border-emerald-300 rounded-lg font-extrabold text-base text-emerald-950 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <div>
                    <label className="block font-extrabold text-amber-900 mb-1">Balance Due (Rs.)</label>
                    <input
                      type="number"
                      step="0.01"
                      value={balanceAmount}
                      onChange={(e) => setBalanceAmount(e.target.value)}
                      placeholder="0.00"
                      className="w-full px-3 py-2 bg-white border border-amber-300 rounded-lg font-extrabold text-base text-amber-950 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    />
                  </div>
                  <div>
                    <label className="block font-bold text-slate-700 mb-1">UD-QM PDF Format</label>
                    <div className="flex gap-2">
                      {['A4', 'A5'].map((fmt) => (
                        <button
                          key={fmt}
                          type="button"
                          onClick={() => setPaperFormat(fmt)}
                          className={`flex-1 py-2 rounded-lg font-extrabold text-xs border cursor-pointer ${
                            paperFormat === fmt
                              ? 'bg-[#00545C] text-white border-[#00545C]'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          {fmt}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div>
                  <label className="block font-bold text-slate-700 mb-1">Remarks / Narration</label>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="e.g. (Rs:99774 LES S/R NO:494 Rs:1381=Rs:98393) / NEFT RECEIVED"
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#00545C] leading-relaxed"
                  />
                </div>
              </div>

              {parsedMeta.rawExtractedText && (
                <div className="border border-slate-200 rounded-xl overflow-hidden text-xs">
                  <button
                    type="button"
                    onClick={() => setShowRawText((s) => !s)}
                    className="w-full px-4 py-2 bg-slate-50 flex items-center justify-between text-slate-600 font-bold hover:bg-slate-100 cursor-pointer"
                  >
                    <span>Inspect Extracted Optech PDF Text</span>
                    {showRawText ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                  </button>
                  {showRawText && (
                    <pre className="p-3 bg-slate-900 text-emerald-200 text-[11px] font-mono overflow-x-auto max-h-40 whitespace-pre-wrap">
                      {parsedMeta.rawExtractedText}
                    </pre>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Sticky Footer — Strictly 2 CTAs: Share with WhatsApp (Secondary) & Download PDF (Primary) */}
        {parsedMeta && (
          <div className="sticky bottom-0 z-10 bg-white border-t border-slate-200 px-4 sm:px-6 py-3.5 flex flex-col gap-2.5 flex-shrink-0 shadow-[0_-4px_16px_rgba(15,23,42,0.06)]">
            {(statusMessage || actionSuccess) && (
              <div className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center space-x-2 border ${
                statusMessage
                  ? 'bg-slate-50 border-slate-200 text-slate-700'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
              }`}>
                {statusMessage ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#00545C] flex-shrink-0" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                )}
                <span className="leading-relaxed">{statusMessage || actionSuccess}</span>
                {fallbackWaUrl && (
                  <a
                    href={fallbackWaUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ml-auto flex-shrink-0 underline font-extrabold text-[#00545C]"
                  >
                    Open WhatsApp Web
                  </a>
                )}
              </div>
            )}

            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="text-xs text-slate-500 hidden sm:block">
                <span className="font-semibold text-slate-700">{paymentMode}</span>
                <span className="mx-1.5">•</span>
                <span>{paperFormat} Receipt</span>
                <span className="mx-1.5">•</span>
                <span className="font-mono font-bold text-[#00545C]">
                  ₹{Number(parseFloat(amountPaid) || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                </span>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5 sm:ml-auto w-full sm:w-auto">
                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => handleConvert('share')}
                  className="inline-flex items-center justify-center space-x-2 min-h-[44px] px-5 py-2.5 rounded-xl border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-800 text-xs sm:text-sm font-bold shadow-xs cursor-pointer transition-colors disabled:opacity-50"
                  title="Save receipt and open WhatsApp Web chat"
                >
                  {activeAction === 'share' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin text-emerald-700 flex-shrink-0" />
                      <span>Opening WhatsApp...</span>
                    </>
                  ) : (
                    <>
                      <MessageSquare className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                      <span>Share with WhatsApp</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  disabled={isProcessing}
                  onClick={() => handleConvert('download')}
                  className="inline-flex items-center justify-center space-x-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-[#00545C] hover:bg-[#003B40] text-white text-xs sm:text-sm font-extrabold shadow-sm cursor-pointer transition-colors disabled:opacity-50"
                  title="Generate and download UD-QM Style Receipt PDF"
                >
                  {activeAction === 'download' ? (
                    <>
                      <RefreshCw className="w-4 h-4 animate-spin text-[#7DBA00] flex-shrink-0" />
                      <span>Generating PDF...</span>
                    </>
                  ) : (
                    <>
                      <Download className="w-4 h-4 text-[#7DBA00] flex-shrink-0" />
                      <span>Download PDF</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
