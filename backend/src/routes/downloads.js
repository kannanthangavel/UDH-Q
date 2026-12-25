const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { generateQuotationPdf } = require('../services/pdfService');
const { generateReceiptPdf } = require('../services/receiptPdfService');
const { generateStatementPdf } = require('../services/statementPdfService');
const { getQuotationPdfFilename, getReceiptPdfFilename, getStatementPdfFilename } = require('../utils/filenameHelper');

function resolveDocumentSettings(ownerUserId) {
  const settingsRows = db.prepare('SELECT key, value FROM settings').all();
  const settings = {};
  settingsRows.forEach(r => { settings[r.key] = r.value; });
  if (ownerUserId) {
    const userRows = db.prepare('SELECT key, value FROM user_settings WHERE user_id = ?').all(ownerUserId);
    userRows.forEach(r => { settings[r.key] = r.value; });
  }
  return settings;
}

function applyPdfDownloadHeaders(res, filename, isAttachment) {
  const disposition = isAttachment ? 'attachment' : 'inline';
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${disposition}; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
}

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

    const settings = resolveDocumentSettings(quote.user_id || quote.created_by);
    const filename = getQuotationPdfFilename(quote.customer_name, quote.quotation_number);
    applyPdfDownloadHeaders(res, filename, req.query.download === 'true');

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
      validity_days: row.validity_days,
      notes: row.notes || '',
      is_tax_inclusive: row.is_tax_inclusive,
      subtotal: row.subtotal,
      gst_amount: row.gst_amount,
      grand_total: row.total_amount,
      paper_format: paperFormat,
      items: JSON.parse(row.items_json || '[]')
    };

    const settings = resolveDocumentSettings(row.user_id);
    const filename = getQuotationPdfFilename(row.customer_name, row.quotation_number);
    applyPdfDownloadHeaders(res, filename, req.query.download === 'true');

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

    const settings = resolveDocumentSettings(receipt.user_id || receipt.created_by);

    if (req.query.format) {
      receipt.paper_format = req.query.format.toUpperCase() === 'A5' ? 'A5' : 'A4';
    }

    const filename = getReceiptPdfFilename(receipt.customer_name, receipt.receipt_number);
    applyPdfDownloadHeaders(res, filename, req.query.download === 'true');

    await generateReceiptPdf(receipt, settings, res);
  } catch (err) {
    res.status(500).send(`Failed to generate receipt PDF: ${err.message}`);
  }
});

// GET /download/statement/:identifier - Quick direct link for statement PDF
router.get('/statement/:identifier', async (req, res) => {
  try {
    const ident = req.params.identifier;
    let stmt = null;

    if (/^\d+$/.test(ident)) {
      stmt = db.prepare('SELECT * FROM customer_statements WHERE id = ? OR statement_number = ?').get(parseInt(ident, 10), ident);
    }
    if (!stmt) {
      stmt = db.prepare('SELECT * FROM customer_statements WHERE statement_number = ?').get(ident);
    }
    if (!stmt) {
      return res.status(404).send('Account statement document not found');
    }

    const settings = resolveDocumentSettings(stmt.user_id || stmt.created_by);
    const statementData = {
      ...stmt,
      entries: JSON.parse(stmt.entries_json || '[]'),
      paper_format: req.query.format
        ? (req.query.format.toUpperCase() === 'A5' ? 'A5' : 'A4')
        : (stmt.paper_format === 'A5' ? 'A5' : 'A4')
    };

    const filename = getStatementPdfFilename(statementData.customer_name, statementData.statement_number);
    applyPdfDownloadHeaders(res, filename, req.query.download === 'true');

    await generateStatementPdf(statementData, settings, res);
  } catch (err) {
    if (!res.headersSent) {
      res.status(500).send(`Failed to generate statement PDF: ${err.message}`);
    }
  }
});

module.exports = router;
