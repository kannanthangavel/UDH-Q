const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { generateQuotationPdf } = require('../services/pdfService');
const { generateReceiptPdf } = require('../services/receiptPdfService');
const { getQuotationPdfFilename, getReceiptPdfFilename } = require('../utils/filenameHelper');

// GET /download/quote/:identifier - Quick direct link for quotation PDF
router.get('/quote/:identifier', async (req, res) => {
  try {
    const ident = req.params.identifier;
    let quote = null;

    if (/^\d+$/.test(ident)) {
      quote = db.prepare('SELECT * FROM quotations WHERE id = ? OR quotation_number = ?').get(parseInt(ident, 10), ident);
    }
    if (!quote) {
      quote = db.prepare('SELECT * FROM quotations WHERE quotation_number = ?').get(ident);
    }

    if (!quote) {
      return res.status(404).send('Quotation document not found');
    }

    const items = db.prepare('SELECT * FROM quotation_items WHERE quotation_id = ? ORDER BY id ASC').all(quote.id);
    const quotationData = { ...quote, items };

    if (req.query.format) {
      quotationData.paper_format = req.query.format.toUpperCase() === 'A5' ? 'A5' : 'A4';
    }

    const settingsRows = db.prepare('SELECT key, value FROM settings').all();
    const settings = {};
    settingsRows.forEach(r => settings[r.key] = r.value);

    const filename = getQuotationPdfFilename(quote.customer_name, quote.quotation_number);
    const disposition = req.query.download === 'true' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await generateQuotationPdf(quotationData, settings, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).send(`Failed to generate quotation PDF: ${err.message}`);
    }
  }
});

// GET /download/conversion/:identifier - Direct customer link for converted Optech PDF
router.get('/conversion/:identifier', async (req, res) => {
  try {
    const ident = req.params.identifier;
    let row = null;
    if (/^\d+$/.test(ident)) {
      row = db.prepare('SELECT * FROM pdf_conversions WHERE id = ? OR quotation_number = ?').get(parseInt(ident, 10), ident);
    }
    if (!row) {
      row = db.prepare('SELECT * FROM pdf_conversions WHERE quotation_number = ? ORDER BY id DESC LIMIT 1').get(ident);
    }
    if (!row) {
      return res.status(404).send('Converted PDF document not found');
    }

    const paperFormat = req.query.format
      ? (req.query.format.toUpperCase() === 'A5' ? 'A5' : 'A4')
      : (row.paper_format === 'A5' ? 'A5' : 'A4');

    const quotationData = {
      quotation_number: row.quotation_number,
      customer_name: row.customer_name,
      customer_phone: row.customer_phone,
      customer_address: row.customer_address,
      customer_gstin: row.customer_gstin,
      payment_terms: row.terms_mode || 'Cash',
      quotation_date: row.optech_date || row.created_at.split('T')[0],
      validity_date: row.valid_until,
      is_tax_inclusive: row.is_tax_inclusive,
      subtotal: row.subtotal,
      gst_amount: row.gst_amount,
      grand_total: row.total_amount,
      paper_format: paperFormat,
      items: JSON.parse(row.items_json || '[]')
    };

    const settingsRows = db.prepare('SELECT key, value FROM settings').all();
    const settings = {};
    settingsRows.forEach(r => settings[r.key] = r.value);

    const filename = getQuotationPdfFilename(row.customer_name, row.quotation_number);
    const disposition = req.query.download === 'true' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await generateQuotationPdf(quotationData, settings, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).send(`Failed to generate converted PDF: ${err.message}`);
    }
  }
});

// GET /download/receipt/:identifier - Quick direct link for receipt PDF
router.get('/receipt/:identifier', async (req, res) => {
  try {
    const ident = req.params.identifier;
    let receipt = null;

    if (/^\d+$/.test(ident)) {
      receipt = db.prepare('SELECT * FROM customer_receipts WHERE id = ? OR receipt_number = ?').get(parseInt(ident, 10), ident);
    }
    if (!receipt) {
      receipt = db.prepare('SELECT * FROM customer_receipts WHERE receipt_number = ?').get(ident);
    }

    if (!receipt) {
      return res.status(404).send('Payment receipt document not found');
    }

    const settingsRows = db.prepare('SELECT key, value FROM settings').all();
    const settings = {};
    settingsRows.forEach(r => settings[r.key] = r.value);

    if (req.query.format) {
      receipt.paper_format = req.query.format.toUpperCase() === 'A5' ? 'A5' : 'A4';
    }

    const filename = getReceiptPdfFilename(receipt.customer_name, receipt.receipt_number);
    const disposition = req.query.download === 'true' ? 'attachment' : 'inline';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    await generateReceiptPdf(receipt, settings, res);
  } catch (err) {
    res.status(500).send(`Failed to generate receipt PDF: ${err.message}`);
  }
});

module.exports = router;
