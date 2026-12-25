const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');

const { authMiddleware, securityHeadersMiddleware } = require('./middleware/auth');
const authRoutes = require('./routes/auth');
const securityRoutes = require('./routes/security');
const dashboardRoutes = require('./routes/dashboard');
const productRoutes = require('./routes/products');
const importRoutes = require('./routes/imports');
const quotationRoutes = require('./routes/quotations');
const conversionRoutes = require('./routes/conversions');
const priceListPdfRoutes = require('./routes/priceListPdf');
const priceListRoutes = require('./routes/priceLists');
const fileRoutes = require('./routes/files');
const syncRoutes = require('./routes/sync');
const customerRoutes = require('./routes/customers');
const settingRoutes = require('./routes/settings');
const integrationRoutes = require('./routes/integrations');
const auditRoutes = require('./routes/audit');
const whatsappRoutes = require('./routes/whatsapp');
const receiptRoutes = require('./routes/receipts');
const statementRoutes = require('./routes/statements');
const supplierBillRoutes = require('./routes/supplierBills');
const downloadRoutes = require('./routes/downloads');

const app = express();
app.set('trust proxy', 1);
app.use(securityHeadersMiddleware);

// Enable CORS
app.use(cors({
  origin: true,
  credentials: true
}));

// Body parsers (preserve rawBody on webhook route for Meta X-Hub-Signature-256 HMAC check)
app.use(express.json({
  limit: '15mb',
  verify: (req, res, buf) => {
    if (req.originalUrl && req.originalUrl.includes('/webhook')) {
      req.rawBody = buf;
    }
  }
}));
app.use(express.urlencoded({ extended: true, limit: '15mb' }));

// Static uploads directory for logos, QR codes, and rate files (active writable dir takes priority over bundled)
const { activeUploadsDir, bundledUploadsDir, ensureDir } = require('./utils/storagePaths');
ensureDir(activeUploadsDir);
app.use('/uploads', express.static(activeUploadsDir));
if (bundledUploadsDir !== activeUploadsDir && fs.existsSync(bundledUploadsDir)) {
  app.use('/uploads', express.static(bundledUploadsDir));
}

// Attach Auth Middleware
app.use(authMiddleware);

// Disable caching for all API responses so cross-device updates sync immediately
app.use('/api', (req, res, next) => {
  res.set('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.set('Pragma', 'no-cache');
  res.set('Expires', '0');
  next();
});

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/security', securityRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api/products', productRoutes);
app.use('/api/imports', importRoutes);
app.use('/api/quotations', quotationRoutes);
app.use('/api/conversions', conversionRoutes);
app.use('/api/price-list', priceListPdfRoutes);
app.use('/api/price-lists', priceListRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/sync', syncRoutes);
app.use('/api/customers', customerRoutes);
app.use('/api/settings', settingRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/audit', auditRoutes);
app.use('/api/whatsapp', whatsappRoutes);
app.use('/api/receipts', receiptRoutes);
app.use('/api/statements', statementRoutes);
app.use('/api/supplier-bills', supplierBillRoutes);
app.use('/download', downloadRoutes);

// Health check endpoints (supports both /health and /api/health for Render & uptime checks)
const healthResponse = (req, res) => {
  res.json({
    status: 'ok',
    app: 'UD-QM - Udhayam Agencies Quotation Management',
    timestamp: new Date().toISOString()
  });
};
app.get('/health', healthResponse);
app.get('/api/health', healthResponse);

// Serve frontend in production if built alongside backend
const frontendDist = path.join(__dirname, '../../frontend/dist');
if (fs.existsSync(frontendDist)) {
  app.use(express.static(frontendDist));
  app.use((req, res, next) => {
    if (req.method === 'GET' && !req.path.startsWith('/api') && !req.path.startsWith('/uploads')) {
      return res.sendFile(path.join(frontendDist, 'index.html'));
    }
    next();
  });
} else {
  app.get('/', healthResponse);
}

// 404 handler for API routes
app.use((req, res, next) => {
  if (req.path.startsWith('/api')) {
    return res.status(404).json({ error: 'API endpoint not found' });
  }
  next();
});

// Error handling middleware
app.use((err, req, res, next) => {
  console.error('[SERVER ERROR]', err);
  res.status(err.status || 500).json({
    error: err.message || 'Internal Server Error'
  });
});

module.exports = app;
