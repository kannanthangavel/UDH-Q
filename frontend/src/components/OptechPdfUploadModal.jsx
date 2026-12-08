import React, { useState, useRef, useEffect } from 'react';
import { 
  FileText, Upload, CheckCircle2, AlertCircle, RefreshCw, 
  Download, MessageSquare, ArrowRight, X, Sparkles, Building2,
  ChevronRight, Phone, MapPin, Hash, Calendar, Layers, Check, ShieldCheck, AlertTriangle
} from 'lucide-react';
import { api, fetchBinaryPdfBlob, triggerBlobDownload } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useSync } from '../context/SyncContext';
import { calculateQuotationFinancials } from '../utils/quotationEngine';
import {
  toYMDString,
  getTodayYMD,
  addDaysYMD,
  computeValidityDays,
  syncValidityTextInTerms,
  formatToDMY
} from '../utils/dateHelper';
import {
  buildOfficialWhatsAppMessage,
  shouldPreOpenWhatsAppTab,
  dispatchPdfViaShareMode
} from '../utils/whatsappShareHelper';

const DEFAULT_OFFICIAL_TERMS =
  '1. Quotation valid for 15 days from date of issue.\n2. Goods once sold will not be taken back or exchanged.\n3. 100% payment on delivery / as per agreed terms.\n4. Subject to Perundurai jurisdiction only.';

export default function OptechPdfUploadModal({
  isOpen,
  onClose,
  onApplyToStudio,
  onQuotationCreated
}) {
  const { settings } = useAuth();
  const { triggerLocalRefresh } = useSync();
  const [file, setFile] = useState(null);
  const [isParsing, setIsParsing] = useState(false);
  const [parseError, setParseError] = useState('');
  const [parsedData, setParsedData] = useState(null);

  const defaultValidityDays = Math.max(1, parseInt(settings?.default_validity_days, 10) || 7);

  // Editable fields in preview
  const [customerName, setCustomerName] = useState('');
  const [customerGstin, setCustomerGstin] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerAddress, setCustomerAddress] = useState('');
  const [quotationNumber, setQuotationNumber] = useState('');
  const [quotationDate, setQuotationDate] = useState(() => getTodayYMD());
  const [validityDate, setValidityDate] = useState(() => addDaysYMD(getTodayYMD(), defaultValidityDays));
  const [notes, setNotes] = useState(() => syncValidityTextInTerms(settings?.default_terms || '', defaultValidityDays));
  const [dateError, setDateError] = useState('');
  const [paymentTerms, setPaymentTerms] = useState('Cash');
  const [items, setItems] = useState([]);
  const [paperFormat, setPaperFormat] = useState(settings?.default_paper_format || 'A4');
  const [isCreatingQuote, setIsCreatingQuote] = useState(false);
  const [activeAction, setActiveAction] = useState(null);
  const [shareMode, setShareMode] = useState('copy');
  const [statusMessage, setStatusMessage] = useState('');
  const [actionSuccess, setActionSuccess] = useState('');
  const [fallbackWaUrl, setFallbackWaUrl] = useState('');

  const fileInputRef = useRef(null);
  const generatedCacheRef = useRef(null);
  const conversionLockRef = useRef(false);
  const waCloudConfiguredRef = useRef(false);

  // Sync defaults from profile Settings & check Cloud API state whenever modal opens
  useEffect(() => {
    if (!isOpen) return;
    api.getWhatsAppConfig()
      .then((cfg) => {
        waCloudConfiguredRef.current = Boolean(cfg?.configured && cfg?.enabled !== false);
      })
      .catch(() => {
        waCloudConfiguredRef.current = false;
      });
    if (!parsedData) {
      const todayYmd = getTodayYMD();
      const nextValid = addDaysYMD(todayYmd, defaultValidityDays);
      setQuotationDate(todayYmd);
      setValidityDate(nextValid);
      setNotes(syncValidityTextInTerms(settings?.default_terms || '', defaultValidityDays));
      setDateError('');
      setFallbackWaUrl('');
      if (settings?.default_paper_format) {
        setPaperFormat(settings.default_paper_format);
      }
    }
  }, [isOpen, defaultValidityDays, settings?.default_terms, settings?.default_paper_format]);

  if (!isOpen) return null;

  function resetAll() {
    const todayYmd = getTodayYMD();
    setFile(null);
    setIsParsing(false);
    setParseError('');
    setDateError('');
    setParsedData(null);
    setCustomerName('');
    setCustomerGstin('');
    setCustomerPhone('');
    setCustomerAddress('');
    setQuotationNumber('');
    setQuotationDate(todayYmd);
    setValidityDate(addDaysYMD(todayYmd, defaultValidityDays));
    setNotes(syncValidityTextInTerms(settings?.default_terms || '', defaultValidityDays));
    setPaymentTerms('Cash');
    setItems([]);
    setIsCreatingQuote(false);
    setActiveAction(null);
    setStatusMessage('');
    setActionSuccess('');
    generatedCacheRef.current = null;
    conversionLockRef.current = false;
  }

  function handleSetValidityPreset(days) {
    const todayYmd = getTodayYMD();
    const quoteYmd = toYMDString(quotationDate) || todayYmd;
    const baseYmd = quoteYmd >= todayYmd ? quoteYmd : todayYmd;
    if (quoteYmd < todayYmd) {
      setQuotationDate(todayYmd);
    }
    const nextValid = addDaysYMD(baseYmd, days);
    setValidityDate(nextValid);
    setDateError('');
    setNotes((prev) => syncValidityTextInTerms(prev || settings?.default_terms || '', days));
  }

  function handleQuotationDateChange(rawVal) {
    const todayYmd = getTodayYMD();
    const prevQuoteYmd = toYMDString(quotationDate) || todayYmd;
    const currentSpanDays = computeValidityDays(prevQuoteYmd, validityDate, defaultValidityDays);
    const nextQuoteYmd = toYMDString(rawVal) || rawVal;
    setQuotationDate(nextQuoteYmd);

    if (!nextQuoteYmd || nextQuoteYmd < todayYmd) {
      setDateError(`Quotation Date cannot be earlier than today (${formatToDMY(todayYmd)}).`);
      return;
    }

    setDateError('');
    const currentValidYmd = toYMDString(validityDate);
    if (!currentValidYmd || currentValidYmd < nextQuoteYmd) {
      const nextValid = addDaysYMD(nextQuoteYmd, currentSpanDays);
      setValidityDate(nextValid);
      const nextDays = computeValidityDays(nextQuoteYmd, nextValid, defaultValidityDays);
      setNotes((prev) => syncValidityTextInTerms(prev || settings?.default_terms || '', nextDays));
    } else {
      const nextDays = computeValidityDays(nextQuoteYmd, currentValidYmd, defaultValidityDays);
      setNotes((prev) => syncValidityTextInTerms(prev || settings?.default_terms || '', nextDays));
    }
  }

  function handleValidityDateChange(rawVal) {
    const todayYmd = getTodayYMD();
    const quoteYmd = toYMDString(quotationDate) || todayYmd;
    const minAllowed = quoteYmd > todayYmd ? quoteYmd : todayYmd;
    const nextValidYmd = toYMDString(rawVal) || rawVal;
    setValidityDate(nextValidYmd);

    if (!nextValidYmd || nextValidYmd < minAllowed) {
      setDateError(`Valid Until Date cannot be earlier than ${formatToDMY(minAllowed)}.`);
      return;
    }

    setDateError('');
    const nextDays = computeValidityDays(quoteYmd, nextValidYmd, defaultValidityDays);
    setNotes((prev) => syncValidityTextInTerms(prev || settings?.default_terms || '', nextDays));
  }

  function handleFileSelected(e) {
    const selected = e.target.files?.[0];
    if (!selected) return;

    if (!selected.name.toLowerCase().endsWith('.pdf')) {
      setParseError('Please select a valid PDF quotation document.');
      return;
    }

    setFile(selected);
    setParseError('');
    handleParsePdf(selected);
  }

  async function handleParsePdf(fileToUpload) {
    try {
      setIsParsing(true);
      setParseError('');

      const formData = new FormData();
      formData.append('file', fileToUpload);

      const res = await api.uploadOptechPdf(formData);

      if (res && res.success) {
        setParsedData(res);
        setCustomerName(res.customer?.name || '');
        setCustomerGstin(res.customer?.gstin || '');
        setCustomerPhone(res.customer?.phone || '');
        setCustomerAddress(res.customer?.address || '');
        setQuotationNumber(res.quotationNumber || res.referenceNo || res.estimateNumber || '');
        setPaymentTerms(res.paymentTerms || 'Cash');
        const todayYmd = getTodayYMD();
        const parsedIssueYmd = toYMDString(res.quotationDate);
        // Never allow converted quote dates to remain stuck in a past month/day before today
        const effectiveIssueYmd = (parsedIssueYmd && parsedIssueYmd >= todayYmd) ? parsedIssueYmd : todayYmd;
        const effectiveValidYmd = addDaysYMD(effectiveIssueYmd, defaultValidityDays);
        setQuotationDate(effectiveIssueYmd);
        setValidityDate(effectiveValidYmd);
        setNotes(syncValidityTextInTerms(settings?.default_terms || '', defaultValidityDays));
        setDateError('');
        setItems(res.items || []);
      } else {
        setParseError(res.error || 'Could not parse quotation items from this PDF.');
      }
    } catch (err) {
      console.error('[Optech PDF Parse Error]:', err);
      setParseError(err.message || 'Error uploading and analyzing Optech PDF.');
    } finally {
      setIsParsing(false);
    }
  }

  function handleSwitchPack(itemIndex, sisterProduct) {
    setItems(prev => {
      const updated = [...prev];
      const target = updated[itemIndex];
      if (!target) return prev;

      target.product_id = sisterProduct.id;
      target.item_name = sisterProduct.item_name;
      target.sale_rate = sisterProduct.sale_rate;
      target.line_total = Math.round(target.quantity * sisterProduct.sale_rate * 100) / 100;
      target.unit = sisterProduct.main_unit || target.unit;
      return updated;
    });
  }

  function handleRemoveItem(idx) {
    setItems(prev => prev.filter((_, i) => i !== idx));
  }

  function handleUpdateItem(idx, field, value) {
    setItems(prev => {
      const next = [...prev];
      const it = { ...next[idx] };
      if (field === 'quantity') {
        it.quantity = Math.max(0.01, parseFloat(value) || 0);
      } else if (field === 'sale_rate') {
        it.sale_rate = Math.max(0, parseFloat(value) || 0);
      } else if (field === 'tax_percent') {
        it.tax_percent = parseFloat(value) || 0;
      }
      it.line_total = Math.round(it.quantity * it.sale_rate * 100) / 100;
      next[idx] = it;
      return next;
    });
  }

  // Canonical Calculation Engine for Optech Quotation Review
  const liveFinancials = calculateQuotationFinancials({
    items: items,
    is_tax_inclusive: false, // Optech uses Tax Exclusive breakdown
    delivery_charges: 0,
    customer_gstin: customerGstin
  });

  const taxableSubtotal = liveFinancials.taxableValue;
  const cgstAmount = liveFinancials.totalCgst;
  const sgstAmount = liveFinancials.totalSgst;
  const totalTaxAmount = liveFinancials.totalTaxAmount;
  const roundOff = liveFinancials.roundedOff;
  const grandTotal = liveFinancials.grandTotal;
  const totalQty = items.reduce((acc, it) => acc + (parseFloat(it.quantity) || 0), 0);
  const taxSlabs = liveFinancials.taxSlabs || [];

  const extractedTotal = parsedData?.totals?.grandTotal != null ? Number(parsedData.totals.grandTotal) : null;
  const hasDiscrepancy = extractedTotal != null && Math.abs(extractedTotal - grandTotal) > 1.0;

  function normalizePhone10(rawPhone) {
    let digits = String(rawPhone || '').replace(/\D/g, '');
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    return digits;
  }

  async function handleConvert(action = 'download') {
    if (conversionLockRef.current || isCreatingQuote || activeAction) return;

    const cleanName = customerName.trim();
    if (!cleanName) {
      setParseError('Customer / Firm Name is required before converting.');
      return;
    }
    if (!Array.isArray(items) || items.length === 0) {
      setParseError('At least one product line item is required.');
      return;
    }
    const invalidItem = items.find((it) => !(parseFloat(it.quantity) > 0) || parseFloat(it.sale_rate) < 0);
    if (invalidItem) {
      setParseError(`Invalid quantity or rate for "${invalidItem.item_name || 'item'}".`);
      return;
    }

    const cleanPhoneDigits = normalizePhone10(customerPhone);
    if (action === 'share' && (shareMode === 'link' || waCloudConfiguredRef.current) && cleanPhoneDigits.length !== 10) {
      setParseError('Please enter a valid 10-digit Customer Phone / WhatsApp number before sharing.');
      return;
    }
    if (customerPhone.trim() && cleanPhoneDigits.length !== 10) {
      setParseError('Customer Phone number must be a valid 10-digit mobile number (or leave blank when only downloading).');
      return;
    }

    const todayYmd = getTodayYMD();
    const issueDate = toYMDString(quotationDate) || todayYmd;
    const validUntilYmd = toYMDString(validityDate);
    if (issueDate < todayYmd) {
      const msg = `Quotation Date cannot be earlier than today (${formatToDMY(todayYmd)}).`;
      setDateError(msg);
      setParseError(msg);
      return;
    }
    if (!validUntilYmd || validUntilYmd < todayYmd || validUntilYmd < issueDate) {
      const minRef = issueDate > todayYmd ? issueDate : todayYmd;
      const msg = `Valid Until Date cannot be earlier than ${formatToDMY(minRef)}.`;
      setDateError(msg);
      setParseError(msg);
      return;
    }

    const resolvedSourceFilename = String(file?.name || parsedData?.filename || '').trim();
    const resolvedValidityDays = computeValidityDays(issueDate, validUntilYmd, defaultValidityDays);
    const syncedNotes = syncValidityTextInTerms(notes || settings?.default_terms || '', resolvedValidityDays);

    // Pre-open WhatsApp Web tab synchronously only in Share Link mode so popup blocker permits redirect
    let preOpenedWaTab = null;
    if (action === 'share' && shouldPreOpenWhatsAppTab(waCloudConfiguredRef.current, shareMode)) {
      try {
        preOpenedWaTab = window.open('', '_blank');
        if (preOpenedWaTab && preOpenedWaTab.document) {
          preOpenedWaTab.document.write(
            '<html><head><title>Opening WhatsApp Web...</title></head><body style="font-family:sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;color:#00545C;background:#f5f8f5;"><div><h3>Preparing PDF Quotation & Opening WhatsApp Web...</h3><p>Please wait 1–2 seconds.</p></div></body></html>'
          );
        }
      } catch {
        preOpenedWaTab = null;
      }
    }

    try {
      conversionLockRef.current = true;
      setIsCreatingQuote(true);
      setActiveAction(action);
      setParseError('');
      setDateError('');
      setActionSuccess('');
      setFallbackWaUrl('');
      setStatusMessage('Validating quote data...');

      const quotePayload = {
        quotation_number: quotationNumber.trim(),
        customer_name: cleanName,
        customer_phone: customerPhone.trim(),
        customer_address: customerAddress.trim(),
        customer_gstin: customerGstin.trim(),
        reference_no: parsedData?.referenceNo || parsedData?.estimateNumber || '',
        payment_terms: (paymentTerms || '').trim() || 'Cash',
        validity_date: validUntilYmd,
        quotation_date: issueDate,
        rounded_off: roundOff,
        paper_format: paperFormat,
        subtotal: Math.round(taxableSubtotal * 100) / 100,
        gst_rate: 18,
        gst_amount: Math.round(totalTaxAmount * 100) / 100,
        grand_total: Math.round(grandTotal * 100) / 100,
        is_tax_inclusive: false,
        notes: syncedNotes,
        items: items.map(it => ({
          product_id: it.product_id || null,
          item_name: it.item_name,
          details: it.details || '',
          hsn_sac: it.hsn_sac || '3209',
          unit: it.unit || 'Nos',
          quantity: it.quantity,
          sale_rate: it.sale_rate,
          tax_percent: it.tax_percent || 18,
          line_total: it.line_total
        }))
      };

      const payloadSignature = JSON.stringify({
        ...quotePayload,
        source_filename: resolvedSourceFilename,
        validity_days: resolvedValidityDays
      });

      let cached = generatedCacheRef.current;
      if (!cached || cached.signature !== payloadSignature) {
        setStatusMessage('Saving conversion & preparing PDF data...');
        const convPayload = {
          ...quotePayload,
          source_type: 'optech_pdf',
          source_filename: resolvedSourceFilename,
          source_file_id: parsedData?.source_file_id || null,
          optech_quote_no: parsedData?.referenceNo || quotationNumber.trim(),
          optech_date: issueDate,
          validity_days: resolvedValidityDays,
          action_taken: action,
          origin_screen: 'optech_modal'
        };

        const res = await api.createConversion(convPayload);
        if (!res || !res.conversion) {
          throw new Error(res?.error || 'Failed to save conversion record.');
        }
        triggerLocalRefresh(['conversions']);

        const conversionDoc = {
          ...res.conversion,
          quotation_date: res.conversion.optech_date || issueDate,
          validity_date: res.conversion.valid_until || validityDate,
          payment_terms: res.conversion.terms_mode || quotePayload.payment_terms,
          grand_total: res.conversion.total_amount ?? quotePayload.grand_total,
          isConversion: true,
          whatsappOnly: true
        };

        setStatusMessage('Generating PDF...');
        const safeCust = (conversionDoc.customer_name || 'Customer').trim().replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
        const safeQuoteNo = (conversionDoc.quotation_number || 'Quote').trim().replace(/[^A-Za-z0-9\-]+/g, '_');
        const fallbackFilename = `${safeCust}_${safeQuoteNo}.pdf`;

        const { blob: pdfBlob, filename: serverFilename } = await fetchBinaryPdfBlob(
          `/conversions/${conversionDoc.id}/pdf?format=${paperFormat}&download=true`
        );

        cached = {
          signature: payloadSignature,
          conversionDoc,
          pdfBlob,
          targetFilename: serverFilename || fallbackFilename
        };
        generatedCacheRef.current = cached;
      }

      if (action === 'download') {
        setStatusMessage('Preparing download...');
        triggerBlobDownload(cached.pdfBlob, cached.targetFilename);
        setActionSuccess(`PDF generated and download started: ${cached.targetFilename}`);
        return;
      }

      if (action === 'share') {
        setStatusMessage(
          shareMode === 'copy'
            ? 'Preparing PDF copy & text for WhatsApp...'
            : 'Preparing PDF & opening WhatsApp Web...'
        );
        if (waCloudConfiguredRef.current && shareMode === 'copy') {
          try {
            const sendRes = await api.sendWhatsAppPdf({
              conversionId: cached.conversionDoc.id,
              to: `91${cleanPhoneDigits}`,
              customerName: cleanName,
              caption: `Udhayam Agencies Quotation ${cached.conversionDoc.quotation_number} (Total: ₹${Number(cached.conversionDoc.grand_total || 0).toFixed(2)})`
            });
            setActionSuccess(
              `Sent PDF directly to +91 ${cleanPhoneDigits} via WhatsApp Cloud API (${sendRes.wamid || sendRes.status || 'sent'}).`
            );
            return;
          } catch (cloudErr) {
            console.warn('Cloud API dispatch failed, falling back:', cloudErr);
          }
        }

        const waMessage = buildOfficialWhatsAppMessage(cached.conversionDoc, { isConversionDoc: true });
        const dispatchResult = await dispatchPdfViaShareMode({
          mode: shareMode,
          pdfBlob: cached.pdfBlob,
          filename: cached.targetFilename,
          phone10Digits: cleanPhoneDigits,
          messageText: waMessage,
          title: `Quotation ${cached.conversionDoc.quotation_number}`,
          preOpenedTab: preOpenedWaTab
        });

        if (dispatchResult.outcome === 'shared_copy' || dispatchResult.outcome === 'shared_link') {
          api.markConversionShared(cached.conversionDoc.id).catch(() => {});
        }
        if (dispatchResult.fallbackWaUrl) {
          setFallbackWaUrl(dispatchResult.fallbackWaUrl);
        }
        setActionSuccess(dispatchResult.notice);
      }
    } catch (err) {
      if (preOpenedWaTab && !preOpenedWaTab.closed) {
        try { preOpenedWaTab.close(); } catch {}
      }
      setParseError(err.message || 'Unable to complete Optech PDF conversion.');
    } finally {
      conversionLockRef.current = false;
      setStatusMessage('');
      setActiveAction(null);
      setIsCreatingQuote(false);
    }
  }

  function handleLoadIntoStudio() {
    const todayYmd = getTodayYMD();
    const issueDate = toYMDString(quotationDate) || todayYmd;
    const validUntilYmd = toYMDString(validityDate) || addDaysYMD(issueDate, defaultValidityDays);
    const resolvedDays = computeValidityDays(issueDate, validUntilYmd, defaultValidityDays);
    if (onApplyToStudio) {
      onApplyToStudio({
        customer: {
          name: customerName,
          phone: customerPhone,
          address: customerAddress,
          gstin: customerGstin
        },
        quotation_number: quotationNumber,
        reference_no: parsedData?.referenceNo || quotationNumber || '',
        payment_terms: paymentTerms || 'Cash',
        quotation_date: issueDate,
        validity_date: validUntilYmd,
        notes: syncValidityTextInTerms(notes || settings?.default_terms || '', resolvedDays),
        is_tax_inclusive: false,
        subtotal: taxableSubtotal,
        gst_amount: totalTaxAmount,
        grand_total: grandTotal,
        items: items.map(it => ({
          productId: it.product_id,
          itemName: it.item_name,
          details: it.details || (parsedData?.referenceNo ? `Optech #${parsedData.referenceNo}` : ''),
          hsnSac: it.hsn_sac || '3209',
          unit: it.unit || 'Nos',
          quantity: it.quantity,
          saleRate: it.sale_rate,
          taxPercent: it.tax_percent || 18,
          lineTotal: it.line_total,
          availableSizes: it.availableSizes || []
        }))
      });
    }
    onClose();
    resetAll();
  }

  const todayYmd = getTodayYMD();
  const quoteYmd = toYMDString(quotationDate) || todayYmd;
  const minValidDate = quoteYmd > todayYmd ? quoteYmd : todayYmd;
  const effectiveValidityDays = computeValidityDays(quoteYmd, validityDate, defaultValidityDays);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-slate-900/60 backdrop-blur-xs overflow-y-auto">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[92vh] flex flex-col overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        
        {/* Header */}
        <div className="bg-gradient-to-r from-[#00545C] to-[#0A6D77] px-6 py-4 text-white flex items-center justify-between flex-shrink-0">
          <div className="flex items-center space-x-3">
            <div className="w-10 h-10 rounded-xl bg-[#7DBA00] text-[#003B40] flex items-center justify-center shadow-md font-black">
              <FileText className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-base sm:text-lg font-black tracking-tight">
                  Optech Software PDF Auto-Converter
                </h2>
                <span className="bg-[#7DBA00] text-[#003B40] text-[10px] font-black px-2 py-0.5 rounded-full uppercase">
                  1-Click Convert
                </span>
              </div>
              <p className="text-xs text-emerald-100">
                Upload Optech quote PDF → preserves exact Customer, GSTIN, Quantities & Rates → instant UD-QM A4/A5 PDF & WhatsApp Share!
              </p>
            </div>
          </div>

          <button
            onClick={() => { onClose(); resetAll(); }}
            className="p-1.5 rounded-lg text-emerald-100 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 pb-8 space-y-5">
          
          {/* Error Banner */}
          {parseError && (
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 flex items-start space-x-3 text-rose-800 text-xs">
              <AlertCircle className="w-4 h-4 text-rose-600 flex-shrink-0 mt-0.5" />
              <div className="flex-1 font-medium">{parseError}</div>
              <button onClick={() => setParseError('')} className="text-rose-500 hover:text-rose-700">
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* Upload Area */}
          {!parsedData && (
            <div 
              onClick={() => fileInputRef.current?.click()}
              className={`border-2 border-dashed rounded-2xl p-8 sm:p-12 text-center cursor-pointer transition-all ${
                isParsing 
                  ? 'border-[#00545C] bg-emerald-50/50 cursor-wait' 
                  : 'border-slate-300 hover:border-[#00545C] hover:bg-slate-50'
              }`}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".pdf,application/pdf"
                onChange={handleFileSelected}
                className="hidden"
              />

              {isParsing ? (
                <div className="flex flex-col items-center justify-center space-y-3">
                  <RefreshCw className="w-10 h-10 text-[#00545C] animate-spin" />
                  <div>
                    <p className="font-extrabold text-sm text-slate-800">
                      Ingesting Optech Quotation PDF...
                    </p>
                    <p className="text-xs text-slate-500 mt-1">
                      Extracting Customer, GSTIN, Products, Rates & Tax Breakdown...
                    </p>
                  </div>
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center space-y-3">
                  <div className="w-14 h-14 rounded-2xl bg-[#00545C]/10 text-[#00545C] flex items-center justify-center">
                    <Upload className="w-7 h-7" />
                  </div>
                  <div>
                    <p className="font-extrabold text-sm sm:text-base text-slate-800">
                      Click to choose or drop Optech Quote PDF here
                    </p>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      Supports all Optech Retail & Wholesale paint estimate exports. Extracts customer details, products, packs, and rates automatically.
                    </p>
                  </div>
                  <span className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg bg-slate-100 text-slate-700 text-xs font-bold border border-slate-200">
                    <FileText className="w-3.5 h-3.5 text-[#00545C]" />
                    <span>Select Optech Estimate PDF</span>
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Parsed Quotation Preview */}
          {parsedData && (
            <div className="space-y-4 animate-in fade-in duration-150">
              
              {/* File Info Bar */}
              <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center space-x-2">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                  <span className="font-bold text-emerald-950">
                    Parsed: <span className="font-mono">{file?.name || parsedData.filename}</span>
                  </span>
                  {parsedData.referenceNo && (
                    <span className="bg-emerald-200 text-emerald-900 px-2 py-0.5 rounded font-mono font-bold text-[10px]">
                      Optech #{parsedData.referenceNo}
                    </span>
                  )}
                  {parsedData.quotationDate && (
                    <span className="text-emerald-700">
                      • {parsedData.quotationDate}
                    </span>
                  )}
                  {parsedData.paymentTerms && (
                    <span className="text-emerald-700">
                      • Terms: {parsedData.paymentTerms}
                    </span>
                  )}
                </div>

                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="text-xs font-bold text-[#00545C] hover:underline cursor-pointer"
                >
                  Change PDF File
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  onChange={handleFileSelected}
                  className="hidden"
                />
              </div>

              {/* Conversion Review Checklist */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="bg-white border border-slate-200 rounded-xl p-2.5 flex items-center space-x-2 shadow-2xs">
                  {customerName ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  ) : (
                    <AlertTriangle className="w-4 h-4 text-amber-500 flex-shrink-0" />
                  )}
                  <div className="min-w-0">
                    <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Customer</span>
                    <span className="font-bold text-slate-900 truncate block text-xs" title={customerName}>
                      {customerName || 'Required'}
                    </span>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-2.5 flex items-center space-x-2 shadow-2xs">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  <div className="min-w-0">
                    <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Quote No</span>
                    <span className="font-bold text-slate-900 truncate block text-xs font-mono">
                      {quotationNumber || 'UDQ-Auto'}
                    </span>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-2.5 flex items-center space-x-2 shadow-2xs">
                  {customerGstin ? (
                    <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  ) : (
                    <span className="w-4 h-4 rounded-full bg-slate-100 text-slate-400 font-bold text-[10px] flex items-center justify-center flex-shrink-0">i</span>
                  )}
                  <div className="min-w-0">
                    <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">GSTIN</span>
                    <span className="font-bold text-slate-900 truncate block text-xs font-mono">
                      {customerGstin || 'Unregistered'}
                    </span>
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-2.5 flex items-center space-x-2 shadow-2xs">
                  <CheckCircle2 className="w-4 h-4 text-emerald-600 flex-shrink-0" />
                  <div className="min-w-0">
                    <span className="text-[10px] text-slate-400 font-bold uppercase tracking-wider block">Items & Slabs</span>
                    <span className="font-bold text-slate-900 truncate block text-xs">
                      {items.length} Items ({taxSlabs.map(s => `${s.rate}%`).join(', ') || '18%'})
                    </span>
                  </div>
                </div>
              </div>

              {/* Discrepancy Warning Alert */}
              {hasDiscrepancy && (
                <div className="bg-amber-50 border border-amber-300 rounded-xl p-3 flex items-start space-x-2.5 text-xs text-amber-900 shadow-2xs">
                  <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0 mt-0.5" />
                  <div>
                    <span className="font-bold block">Imported total differs from calculated total:</span>
                    <span>
                      The extracted Optech footer total is <strong>₹{extractedTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>, whereas the recalculated sum is <strong>₹{grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</strong>. Please review line item quantities, rates, and tax percentages below.
                    </span>
                  </div>
                </div>
              )}

              {/* Customer Details Form */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-3 flex items-center space-x-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#00545C]" />
                  <span>Customer Details (from Optech PDF)</span>
                </h4>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Customer / Firm Name *
                    </label>
                    <input
                      type="text"
                      value={customerName}
                      onChange={e => setCustomerName(e.target.value)}
                      placeholder="e.g. Milky Mist Diary Food Pvt Ltd"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] font-bold text-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Customer GSTIN
                    </label>
                    <input
                      type="text"
                      value={customerGstin}
                      onChange={e => setCustomerGstin(e.target.value)}
                      placeholder="e.g. 33AAJCM3448G1ZI"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] font-mono font-bold text-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Phone Number (Optional)
                    </label>
                    <input
                      type="tel"
                      value={customerPhone}
                      onChange={e => setCustomerPhone(e.target.value)}
                      placeholder="Mobile for WhatsApp share"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] font-mono text-slate-900"
                    />
                  </div>

                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Address / Location
                    </label>
                    <input
                      type="text"
                      value={customerAddress}
                      onChange={e => setCustomerAddress(e.target.value)}
                      placeholder="e.g. Pattakaran Palayam, Perundurai"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] text-slate-900"
                    />
                  </div>
                </div>
              </div>

              {/* Quotation Parameters & CASH / Credit Operations */}
              <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-500 mb-3 flex items-center justify-between">
                  <div className="flex items-center space-x-1.5">
                    <Calendar className="w-3.5 h-3.5 text-[#00545C]" />
                    <span>Quotation Number, Validity & Payment Terms</span>
                  </div>
                  <span className="text-[10px] bg-emerald-100 text-emerald-800 font-bold px-2 py-0.5 rounded-full">
                    Optech Linked
                  </span>
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                  {/* Quote Number (SAM Quote Number from Optech) */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-bold text-slate-700">
                        Quotation / Estimate # *
                      </label>
                      {parsedData?.referenceNo && (
                        <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded">
                          Optech: {parsedData.referenceNo}
                        </span>
                      )}
                    </div>
                    <input
                      type="text"
                      value={quotationNumber}
                      onChange={e => setQuotationNumber(e.target.value)}
                      placeholder="e.g. 1182"
                      className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] font-mono font-bold text-[#00545C]"
                    />
                    <span className="text-[10px] text-slate-500 mt-1 block">
                      Matches Optech quote number automatically.
                    </span>
                  </div>

                  {/* Quotation Issue Date */}
                  <div>
                    <label className="text-[11px] font-bold text-slate-700 block mb-1">
                      Quotation Date (Issue Date)
                    </label>
                    <div className="relative">
                      <input
                        type="date"
                        min={todayYmd}
                        value={toYMDString(quotationDate)}
                        onChange={e => handleQuotationDateChange(e.target.value)}
                        className="w-full px-3 py-2 pr-9 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] font-mono font-medium text-slate-900 cursor-pointer"
                      />
                      <button
                        type="button"
                        onClick={(e) => {
                          const input = e.currentTarget.previousElementSibling;
                          if (input && input.showPicker) {
                            try { input.showPicker(); } catch (err) { input.focus(); }
                          } else if (input) {
                            input.focus();
                          }
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#00545C] cursor-pointer p-0.5"
                        title="Open calendar"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>

                  {/* Manual Validity Date Operation */}
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="text-[11px] font-bold text-slate-700">
                        Valid Until Date
                      </label>
                      <div className="flex items-center space-x-1">
                        <button
                          type="button"
                          onClick={() => handleSetValidityPreset(7)}
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded border cursor-pointer ${
                            effectiveValidityDays === 7 ? 'bg-[#00545C] text-white border-[#00545C]' : 'bg-white hover:bg-slate-200 text-slate-600 border-slate-200'
                          }`}
                        >
                          +7D
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSetValidityPreset(15)}
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded border cursor-pointer ${
                            effectiveValidityDays === 15 ? 'bg-[#00545C] text-white border-[#00545C]' : 'bg-white hover:bg-slate-200 text-slate-600 border-slate-200'
                          }`}
                        >
                          +15D
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSetValidityPreset(30)}
                          className={`text-[10px] font-bold px-1.5 py-0.5 rounded border cursor-pointer ${
                            effectiveValidityDays === 30 ? 'bg-[#00545C] text-white border-[#00545C]' : 'bg-white hover:bg-slate-200 text-slate-600 border-slate-200'
                          }`}
                        >
                          +30D
                        </button>
                      </div>
                    </div>
                    <div className="relative">
                      <input
                        type="date"
                        min={minValidDate}
                        value={toYMDString(validityDate)}
                        onChange={e => handleValidityDateChange(e.target.value)}
                        className={`w-full px-3 py-2 pr-9 text-xs bg-white border rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] font-mono font-medium text-slate-900 cursor-pointer ${
                          dateError ? 'border-rose-500 ring-1 ring-rose-500' : 'border-slate-300'
                        }`}
                      />
                      <button
                        type="button"
                        onClick={(e) => {
                          const input = e.currentTarget.previousElementSibling;
                          if (input && input.showPicker) {
                            try { input.showPicker(); } catch (err) { input.focus(); }
                          } else if (input) {
                            input.focus();
                          }
                        }}
                        className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-[#00545C] cursor-pointer p-0.5"
                        title="Open calendar"
                      >
                        <Calendar className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    {dateError ? (
                      <span className="text-[10px] text-rose-600 font-bold mt-1 block">
                        {dateError}
                      </span>
                    ) : (
                      <span className="text-[10px] text-[#00545C] font-semibold mt-1 block">
                        Valid for {effectiveValidityDays} {effectiveValidityDays === 1 ? 'day' : 'days'} (Terms &amp; PDF synced automatically)
                      </span>
                    )}
                  </div>

                  {/* CASH / Credit Operations */}
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Payment Terms (Cash / Credit)
                    </label>
                    <div className="flex flex-wrap gap-1 mb-1.5">
                      <button
                        type="button"
                        onClick={() => setPaymentTerms('Cash')}
                        className={`text-[10px] font-extrabold px-2 py-1 rounded-md transition-colors cursor-pointer ${
                          (paymentTerms || '').toLowerCase() === 'cash'
                            ? 'bg-emerald-600 text-white shadow-xs'
                            : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        💵 Cash
                      </button>
                      <button
                        type="button"
                        onClick={() => setPaymentTerms('Credit')}
                        className={`text-[10px] font-extrabold px-2 py-1 rounded-md transition-colors cursor-pointer ${
                          (paymentTerms || '').toLowerCase() === 'credit'
                            ? 'bg-amber-600 text-white shadow-xs'
                            : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        💳 Credit
                      </button>
                      <button
                        type="button"
                        onClick={() => setPaymentTerms('Credit (15 Days)')}
                        className={`text-[10px] font-bold px-2 py-1 rounded-md transition-colors cursor-pointer ${
                          (paymentTerms || '').includes('15')
                            ? 'bg-amber-600 text-white shadow-xs'
                            : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        15 Days
                      </button>
                      <button
                        type="button"
                        onClick={() => setPaymentTerms('Credit (30 Days)')}
                        className={`text-[10px] font-bold px-2 py-1 rounded-md transition-colors cursor-pointer ${
                          (paymentTerms || '').includes('30')
                            ? 'bg-amber-600 text-white shadow-xs'
                            : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        30 Days
                      </button>
                    </div>
                    <input
                      type="text"
                      value={paymentTerms || ''}
                      onChange={e => setPaymentTerms(e.target.value)}
                      placeholder="e.g. Cash / Credit (15 Days)"
                      className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] text-slate-900"
                    />
                  </div>
                </div>

                {/* Live Synced PDF Terms & Conditions */}
                <div className="pt-2 border-t border-amber-200/70">
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-bold text-slate-700">
                      PDF Terms &amp; Conditions
                    </label>
                    <span className="text-[10px] font-bold text-[#00545C]">
                      Validity auto-synced: {effectiveValidityDays} {effectiveValidityDays === 1 ? 'day' : 'days'}
                    </span>
                  </div>
                  <textarea
                    rows={3}
                    value={notes}
                    onChange={e => setNotes(e.target.value)}
                    className="w-full px-3 py-2 text-[11px] font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#00545C] text-slate-800"
                  />
                </div>
              </div>

              {/* Line Items Table (Optech Layout Design) */}
              <div className="border border-slate-200 rounded-xl overflow-hidden shadow-2xs">
                <div className="bg-slate-100 px-4 py-2.5 flex items-center justify-between border-b border-slate-200">
                  <div className="flex items-center space-x-2">
                    <span className="text-xs font-black text-slate-800">
                      Line Items ({items.length}) • Total Qty: {totalQty}
                    </span>
                    <span className="bg-[#7DBA00] text-[#003B40] text-[10px] font-black px-2 py-0.5 rounded-full">
                      Exact Rates & Quantities
                    </span>
                  </div>
                  
                  {/* Paper Format Selector */}
                  <div className="flex items-center space-x-1 text-xs">
                    <span className="text-slate-500 font-medium">Format:</span>
                    <button
                      type="button"
                      onClick={() => setPaperFormat('A4')}
                      className={`px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer ${
                        paperFormat === 'A4' ? 'bg-[#00545C] text-white' : 'bg-white text-slate-700 border border-slate-200'
                      }`}
                    >
                      A4 Full
                    </button>
                    <button
                      type="button"
                      onClick={() => setPaperFormat('A5')}
                      className={`px-2 py-0.5 rounded text-[11px] font-bold cursor-pointer ${
                        paperFormat === 'A5' ? 'bg-[#00545C] text-white' : 'bg-white text-slate-700 border border-slate-200'
                      }`}
                    >
                      A5 Half
                    </button>
                  </div>
                </div>

                <div className="overflow-x-auto max-h-72 overflow-y-auto">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-[#00545C] text-white font-bold text-[11px] sticky top-0 z-10">
                      <tr>
                        <th className="py-2 px-3 w-8 text-center">S.No</th>
                        <th className="py-2 px-3">Description of Goods</th>
                        <th className="py-2 px-3 w-24 text-center">HSN/SAC</th>
                        <th className="py-2 px-3 w-20 text-center">Qty</th>
                        <th className="py-2 px-3 w-24 text-right">Rate (₹)</th>
                        <th className="py-2 px-3 w-16 text-center">Tax %</th>
                        <th className="py-2 px-3 w-28 text-right">Amount (₹)</th>
                        <th className="py-2 px-2 w-8"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {items.map((it, idx) => (
                        <tr key={it.id || idx} className="hover:bg-slate-50/80">
                          <td className="py-2.5 px-3 font-mono text-slate-400 text-center">
                            {idx + 1}
                          </td>
                          <td className="py-2.5 px-3">
                            <div className="font-extrabold text-slate-900">
                              {it.item_name}
                            </div>
                            {/* Sister sizes pill selector */}
                            {it.availableSizes && it.availableSizes.length > 1 && (
                              <div className="flex flex-wrap items-center gap-1 mt-1">
                                <span className="text-[10px] font-bold text-slate-400">Packs:</span>
                                {it.availableSizes.map(sz => (
                                  <button
                                    key={sz.id}
                                    type="button"
                                    onClick={() => handleSwitchPack(idx, sz)}
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-bold cursor-pointer transition-colors ${
                                      sz.id === it.product_id
                                        ? 'bg-[#00545C] text-white'
                                        : 'bg-slate-200 hover:bg-slate-300 text-slate-700'
                                    }`}
                                  >
                                    {sz.pack_size || sz.item_name.match(/(\d+(?:\.\d+)?\s*(?:LT|L|ML|KG|GM|NOS))\b/i)?.[1] || 'Size'} (₹{sz.sale_rate})
                                  </button>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-center font-mono text-slate-600">
                            {it.hsn_sac || '-'}
                          </td>
                          <td className="py-2 px-2 text-center">
                            <div className="flex items-center justify-center space-x-1">
                              <input
                                type="number"
                                min="0.01"
                                step="any"
                                value={it.quantity}
                                onChange={(e) => handleUpdateItem(idx, 'quantity', e.target.value)}
                                className="w-16 text-center font-mono font-bold text-xs py-1 px-1 border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#00545C]"
                              />
                              <span className="text-[10px] text-slate-500 font-normal">{it.unit || 'Nos'}</span>
                            </div>
                          </td>
                          <td className="py-2 px-2 text-right">
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={it.sale_rate}
                              onChange={(e) => handleUpdateItem(idx, 'sale_rate', e.target.value)}
                              className="w-20 text-right font-mono font-bold text-xs py-1 px-1 border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#00545C]"
                            />
                          </td>
                          <td className="py-2 px-2 text-center">
                            <select
                              value={it.tax_percent != null ? it.tax_percent : 18}
                              onChange={(e) => handleUpdateItem(idx, 'tax_percent', e.target.value)}
                              className="text-xs font-mono font-bold py-1 px-1 border border-slate-300 rounded bg-white text-slate-900 focus:outline-none focus:ring-1 focus:ring-[#00545C]"
                            >
                              <option value="18">18%</option>
                              <option value="5">5%</option>
                              <option value="12">12%</option>
                              <option value="28">28%</option>
                              <option value="0">0%</option>
                            </select>
                          </td>
                          <td className="py-2.5 px-3 text-right font-mono font-extrabold text-[#00545C]">
                            ₹{Number(it.line_total || 0).toLocaleString('en-IN', { minimumFractionDigits: 2 })}
                          </td>
                          <td className="py-2.5 px-2 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveItem(idx)}
                              className="text-slate-400 hover:text-rose-600 cursor-pointer"
                              title="Remove item"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Tax Breakdown & Net Amount Footer */}
                <div className="bg-slate-50 border-t border-slate-200 p-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                    <div className="space-y-1 text-slate-600">
                      <div className="font-bold text-slate-800">GST Breakdown (Optech Standard):</div>
                      <div className="flex justify-between max-w-xs">
                        <span>Taxable Value (Subtotal):</span>
                        <span className="font-mono font-bold">₹{taxableSubtotal.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                      </div>
                      {taxSlabs.length > 1 ? (
                        taxSlabs.map((s, sIdx) => (
                          <div key={sIdx} className="flex justify-between max-w-xs text-[11px] text-slate-600 pl-2 border-l-2 border-slate-300">
                            <span>Slab {s.rate}% (Taxable ₹{s.taxableValue.toFixed(2)}):</span>
                            <span className="font-mono font-semibold">+ ₹{s.totalTaxAmount.toFixed(2)}</span>
                          </div>
                        ))
                      ) : (
                        <>
                          <div className="flex justify-between max-w-xs">
                            <span>CGST ({taxSlabs[0]?.cgstPercent ? taxSlabs[0].cgstPercent.toFixed(2) : '9.00'}%):</span>
                            <span className="font-mono">+ ₹{cgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                          </div>
                          <div className="flex justify-between max-w-xs">
                            <span>SGST ({taxSlabs[0]?.sgstPercent ? taxSlabs[0].sgstPercent.toFixed(2) : '9.00'}%):</span>
                            <span className="font-mono">+ ₹{sgstAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                          </div>
                        </>
                      )}
                      <div className="flex justify-between max-w-xs pt-1 border-t border-slate-200">
                        <span>Total Tax Amount:</span>
                        <span className="font-mono font-bold text-slate-800">₹{totalTaxAmount.toLocaleString('en-IN', { minimumFractionDigits: 2 })}</span>
                      </div>
                      {roundOff !== 0 && (
                        <div className="flex justify-between max-w-xs">
                          <span>Rounded Off:</span>
                          <span className="font-mono">{roundOff > 0 ? `+ ₹${roundOff}` : `- ₹${Math.abs(roundOff)}`}</span>
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col justify-end items-end space-y-1">
                      <div className="text-right">
                        <span className="text-xs font-bold text-slate-500 uppercase tracking-wider block">Net Amount (Incl. GST)</span>
                        <span className="text-2xl font-black text-[#00545C] font-mono">
                          ₹{grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                        </span>
                      </div>
                      {parsedData?.totals?.amountInWords && (
                        <div className="text-[11px] text-slate-500 italic max-w-sm text-right">
                          {parsedData.totals.amountInWords}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>

            </div>
          )}

        </div>

        {/* Sticky Bottom CTA Area — Strictly Two Enterprise Actions */}
        {parsedData && (
          <div className="sticky bottom-0 z-10 bg-white border-t border-slate-200 px-4 sm:px-6 py-3.5 flex flex-col gap-2.5 flex-shrink-0 shadow-[0_-4px_16px_rgba(15,23,42,0.06)]">
            {(statusMessage || actionSuccess || parseError) && (
              <div
                className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center space-x-2 border ${
                  parseError
                    ? 'bg-rose-50 border-rose-200 text-rose-800'
                    : statusMessage
                      ? 'bg-slate-50 border-slate-200 text-slate-700'
                      : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                }`}
              >
                {parseError ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 flex-shrink-0" />
                ) : statusMessage ? (
                  <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#00545C] flex-shrink-0" />
                ) : (
                  <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 flex-shrink-0" />
                )}
                <span className="leading-relaxed">{parseError || statusMessage || actionSuccess}</span>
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
              <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                <div className="hidden md:flex items-center">
                  <span className="font-semibold text-slate-700">{items.length} items</span>
                  <span className="mx-1.5">•</span>
                  <span>{paperFormat} PDF</span>
                  <span className="mx-1.5">•</span>
                  <span className="font-mono font-bold text-[#00545C]">
                    ₹{grandTotal.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                </div>

                <div className="inline-flex items-center bg-slate-100 p-0.5 rounded-lg border border-slate-200" role="group" aria-label="WhatsApp Share Method">
                  <button
                    type="button"
                    onClick={() => setShareMode('copy')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                      shareMode === 'copy'
                        ? 'bg-[#00545C] text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                    title="Attach actual PDF file + text content (via Cloud API or OS Share Sheet)"
                  >
                    Send a Copy (Attach PDF)
                  </button>
                  <button
                    type="button"
                    onClick={() => setShareMode('link')}
                    className={`px-2.5 py-1 rounded-md text-[11px] font-bold transition-colors cursor-pointer ${
                      shareMode === 'link'
                        ? 'bg-[#00545C] text-white shadow-2xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                    title="Open WhatsApp Web chat with message + live clickable PDF link"
                  >
                    Share Link
                  </button>
                </div>
              </div>

              <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center gap-2.5 sm:ml-auto w-full sm:w-auto">
                <button
                  type="button"
                  disabled={isCreatingQuote}
                  onClick={() => handleConvert('share')}
                  className="inline-flex items-center justify-center space-x-2 min-h-[44px] px-5 py-2.5 rounded-xl border border-emerald-600 bg-white hover:bg-emerald-50 text-emerald-800 text-xs sm:text-sm font-bold shadow-xs cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  title="Download PDF and open customer chat in WhatsApp Web"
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
                  disabled={isCreatingQuote}
                  onClick={() => handleConvert('download')}
                  className="inline-flex items-center justify-center space-x-2 min-h-[44px] px-6 py-2.5 rounded-xl bg-[#00545C] hover:bg-[#003B40] text-white text-xs sm:text-sm font-extrabold shadow-sm cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  title="Generate and download official quotation PDF"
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
