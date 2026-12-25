const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const { hashPassword } = require('../utils/security');

const storageDirEnv = process.env.STORAGE_DIR;
const isVercel = process.env.VERCEL === '1' || process.env.VERCEL === true || Boolean(process.env.VERCEL);
const dbDir = storageDirEnv || (isVercel ? '/tmp/storage' : path.join(__dirname, '../../storage'));
if (!fs.existsSync(dbDir)) {
  fs.mkdirSync(dbDir, { recursive: true });
}

const bundledDb = path.join(__dirname, '../../storage/ud_qm.sqlite');
const dbPath = process.env.DATABASE_PATH || (storageDirEnv ? path.join(storageDirEnv, 'ud_qm.sqlite') : (isVercel ? path.join(dbDir, 'ud_qm.sqlite') : bundledDb));

// In cloud environments where destination db is outside source repository (e.g. /tmp on Vercel or mounted disk on Render)
if (dbPath !== bundledDb && !fs.existsSync(dbPath) && fs.existsSync(bundledDb)) {
  try {
    fs.copyFileSync(bundledDb, dbPath);
    console.log(`[DB] Successfully seeded initial SQLite database to: ${dbPath}`);
  } catch (err) {
    console.warn('[DB] Failed copying bundled sqlite to destination:', err);
  }
}

const db = new Database(dbPath);

// Enable WAL mode and foreign keys for high performance and integrity
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

function initDb() {
  db.exec(`
    -- Users Table
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      email TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'staff' CHECK (role IN ('admin', 'staff')),
      avatar_url TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- User Sessions Table
    CREATE TABLE IF NOT EXISTS user_sessions (
      token TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Settings Table
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Customers Table
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT,
      address TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Products Table
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      s_no INTEGER,
      item_name TEXT NOT NULL,
      details TEXT DEFAULT '',
      sale_rate REAL NOT NULL,
      dpl REAL DEFAULT 0,
      purc_rate REAL DEFAULT 0,
      hsn_sac TEXT DEFAULT '',
      main_unit TEXT DEFAULT 'Nos',
      cost REAL DEFAULT 0,
      section TEXT NOT NULL CHECK (section IN ('PAINTS', 'ACCESS')),
      source_filename TEXT,
      import_timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      is_active INTEGER DEFAULT 1
    );

    -- Quotations Table
    CREATE TABLE IF NOT EXISTS quotations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quotation_number TEXT UNIQUE NOT NULL,
      customer_id INTEGER REFERENCES customers(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      customer_email TEXT,
      customer_address TEXT,
      created_by TEXT NOT NULL DEFAULT 'Admin',
      quotation_date TEXT NOT NULL,
      validity_date TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Created' CHECK (status IN ('Draft', 'Created', 'Shared', 'Accepted', 'Rejected', 'Expired')),
      subtotal REAL NOT NULL DEFAULT 0,
      discount_percent REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      gst_rate REAL NOT NULL DEFAULT 18,
      gst_amount REAL NOT NULL DEFAULT 0,
      delivery_charges REAL NOT NULL DEFAULT 0,
      grand_total REAL NOT NULL DEFAULT 0,
      paper_format TEXT NOT NULL DEFAULT 'A4' CHECK (paper_format IN ('A4', 'A5')),
      notes TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Quotation Items Table
    CREATE TABLE IF NOT EXISTS quotation_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      quotation_id INTEGER NOT NULL REFERENCES quotations(id) ON DELETE CASCADE,
      product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
      item_name TEXT NOT NULL,
      details TEXT DEFAULT '',
      hsn_sac TEXT DEFAULT '',
      unit TEXT DEFAULT 'Nos',
      quantity REAL NOT NULL DEFAULT 1,
      sale_rate REAL NOT NULL,
      line_total REAL NOT NULL,
      is_price_overridden INTEGER DEFAULT 0,
      original_sale_rate REAL
    );

    -- Import History Table
    CREATE TABLE IF NOT EXISTS import_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      file_hash TEXT,
      imported_by TEXT NOT NULL DEFAULT 'Admin',
      import_timestamp TEXT NOT NULL DEFAULT (datetime('now')),
      rows_processed INTEGER NOT NULL DEFAULT 0,
      rows_imported INTEGER NOT NULL DEFAULT 0,
      rows_skipped INTEGER NOT NULL DEFAULT 0,
      section_summary TEXT
    );

    -- Audit Logs Table
    CREATE TABLE IF NOT EXISTS audit_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      user_email TEXT,
      user_role TEXT,
      action TEXT NOT NULL,
      entity TEXT NOT NULL,
      entity_id TEXT,
      details TEXT,
      timestamp TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Quotation Sequence Table for Atomic Numbering
    CREATE TABLE IF NOT EXISTS quotation_sequences (
      year INTEGER PRIMARY KEY,
      current_sequence INTEGER NOT NULL DEFAULT 0
    );

    -- Performance Indices
    CREATE INDEX IF NOT EXISTS idx_products_search ON products(item_name, hsn_sac);
    CREATE INDEX IF NOT EXISTS idx_products_section ON products(section);
    CREATE INDEX IF NOT EXISTS idx_quotations_customer ON quotations(customer_id);
    CREATE INDEX IF NOT EXISTS idx_quotations_status ON quotations(status);
    CREATE INDEX IF NOT EXISTS idx_quotations_created ON quotations(created_at);
    CREATE INDEX IF NOT EXISTS idx_quotation_items_quote ON quotation_items(quotation_id);
    CREATE INDEX IF NOT EXISTS idx_audit_timestamp ON audit_logs(timestamp);

    -- Product Aliases & Intelligent Keyword Learning
    CREATE TABLE IF NOT EXISTS product_aliases (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      alias TEXT NOT NULL,
      normalized_alias TEXT NOT NULL,
      confidence_boost REAL DEFAULT 100,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_product_aliases_norm ON product_aliases(normalized_alias);

    -- Search Feedback & Training System Table
    CREATE TABLE IF NOT EXISTS search_feedback (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      raw_query TEXT NOT NULL,
      normalized_query TEXT NOT NULL,
      selected_product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_action TEXT NOT NULL DEFAULT 'selected',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_search_feedback_norm ON search_feedback(normalized_query);

    -- WhatsApp Inbound Messages & Idempotency Logs
    CREATE TABLE IF NOT EXISTS whatsapp_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      message_id TEXT UNIQUE NOT NULL,
      from_phone TEXT NOT NULL,
      customer_name TEXT,
      message_type TEXT NOT NULL DEFAULT 'text',
      raw_text TEXT,
      normalized_text TEXT,
      status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED', 'PROCESSING', 'COMPLETED', 'FAILED', 'DUPLICATE')),
      action TEXT,
      quotation_id INTEGER REFERENCES quotations(id) ON DELETE SET NULL,
      quotation_number TEXT,
      error_message TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_wa_messages_id ON whatsapp_messages(message_id);
    CREATE INDEX IF NOT EXISTS idx_wa_messages_phone ON whatsapp_messages(from_phone);

    -- WhatsApp Multi-Step Conversation State
    CREATE TABLE IF NOT EXISTS whatsapp_conversations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_phone TEXT UNIQUE NOT NULL,
      customer_name TEXT,
      state TEXT NOT NULL DEFAULT 'IDLE' CHECK (state IN ('IDLE', 'WAITING_CLARIFICATION')),
      pending_context TEXT,
      last_message_id TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_wa_conv_phone ON whatsapp_conversations(customer_phone);

    -- Customer Receipts Table (Credit bill settlement / Cash receipts)
    CREATE TABLE IF NOT EXISTS customer_receipts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      receipt_number TEXT UNIQUE NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT,
      customer_address TEXT,
      bill_no TEXT,
      payment_date TEXT NOT NULL DEFAULT (date('now')),
      payment_mode TEXT NOT NULL DEFAULT 'Cash',
      reference_no TEXT,
      amount_paid REAL NOT NULL DEFAULT 0,
      balance_amount REAL NOT NULL DEFAULT 0,
      notes TEXT,
      paper_format TEXT NOT NULL DEFAULT 'A4',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customer_receipts_customer ON customer_receipts(customer_name);
    CREATE INDEX IF NOT EXISTS idx_customer_receipts_date ON customer_receipts(payment_date);

    -- Receipt Sequence Table for Atomic Numbering
    CREATE TABLE IF NOT EXISTS receipt_sequences (
      year INTEGER PRIMARY KEY,
      current_sequence INTEGER NOT NULL DEFAULT 0
    );

    -- Customer Account Statements (Multi-page Optech Ledger Conversions)
    CREATE TABLE IF NOT EXISTS customer_statements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      statement_number TEXT UNIQUE NOT NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT DEFAULT '',
      customer_address TEXT DEFAULT '',
      customer_gstin TEXT DEFAULT '',
      period_from TEXT DEFAULT '',
      period_to TEXT DEFAULT '',
      opening_balance REAL NOT NULL DEFAULT 0,
      opening_balance_type TEXT NOT NULL DEFAULT 'Dr',
      total_debit REAL NOT NULL DEFAULT 0,
      total_credit REAL NOT NULL DEFAULT 0,
      closing_balance REAL NOT NULL DEFAULT 0,
      closing_balance_type TEXT NOT NULL DEFAULT 'Dr',
      entry_count INTEGER NOT NULL DEFAULT 0,
      entries_json TEXT NOT NULL DEFAULT '[]',
      paper_format TEXT NOT NULL DEFAULT 'A4',
      source_filename TEXT DEFAULT '',
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_customer_statements_customer ON customer_statements(customer_name);

    -- Statement Sequence Table for Atomic Numbering
    CREATE TABLE IF NOT EXISTS statement_sequences (
      year INTEGER PRIMARY KEY,
      current_sequence INTEGER NOT NULL DEFAULT 0
    );

    -- Supplier Bills & Due Date Alerts Table
    CREATE TABLE IF NOT EXISTS supplier_bills (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      supplier_name TEXT NOT NULL,
      bill_number TEXT NOT NULL,
      bill_date TEXT NOT NULL DEFAULT (date('now')),
      due_date TEXT NOT NULL,
      bill_amount REAL NOT NULL DEFAULT 0,
      paid_amount REAL NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'Pending',
      notes TEXT,
      alert_sent_at TEXT,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_supplier_bills_due ON supplier_bills(due_date);
    CREATE INDEX IF NOT EXISTS idx_supplier_bills_supplier ON supplier_bills(supplier_name);

    -- Separate PDF Conversion History (Optech & Smart Parser conversions must NOT pollute Quote History)
    CREATE TABLE IF NOT EXISTS pdf_conversions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      source_type TEXT NOT NULL DEFAULT 'optech_pdf',
      source_filename TEXT,
      source_hash TEXT,
      optech_quote_no TEXT,
      optech_date TEXT,
      quotation_number TEXT,
      customer_name TEXT,
      customer_phone TEXT,
      customer_address TEXT,
      customer_gstin TEXT,
      terms_mode TEXT DEFAULT 'Cash',
      validity_days INTEGER DEFAULT 7,
      valid_until TEXT,
      items_json TEXT NOT NULL,
      item_count INTEGER NOT NULL DEFAULT 0,
      subtotal REAL DEFAULT 0,
      gst_amount REAL DEFAULT 0,
      total_amount REAL DEFAULT 0,
      is_tax_inclusive INTEGER DEFAULT 1,
      action_taken TEXT DEFAULT 'convert',
      origin_screen TEXT DEFAULT 'optech_modal',
      paper_format TEXT DEFAULT 'A4',
      download_count INTEGER DEFAULT 0,
      whatsapp_sent INTEGER DEFAULT 0,
      last_downloaded_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_pdf_conversions_user_created ON pdf_conversions(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_pdf_conversions_hash ON pdf_conversions(source_hash);

    -- Security Guard: Login History
    CREATE TABLE IF NOT EXISTS login_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      email_attempted TEXT,
      status TEXT NOT NULL DEFAULT 'success',
      failure_reason TEXT,
      session_token TEXT,
      ip_address TEXT,
      approx_location TEXT,
      browser TEXT,
      os TEXT,
      device_type TEXT,
      user_agent TEXT,
      is_suspicious INTEGER DEFAULT 0,
      suspicious_reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_login_history_user_created ON login_history(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_login_history_ip ON login_history(ip_address);

    -- Security Guard: Suspicious Login & Security Alerts
    CREATE TABLE IF NOT EXISTS security_alerts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
      alert_type TEXT NOT NULL,
      severity TEXT NOT NULL DEFAULT 'warning',
      title TEXT NOT NULL,
      message TEXT NOT NULL,
      metadata_json TEXT,
      email_status TEXT DEFAULT 'not_configured',
      is_read INTEGER DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_security_alerts_user_read ON security_alerts(user_id, is_read, created_at DESC);

    -- Security Guard: Failed Login Rate Limiting & Lockout
    CREATE TABLE IF NOT EXISTS failed_login_attempts (
      attempt_key TEXT PRIMARY KEY,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      first_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_attempt_at TEXT NOT NULL DEFAULT (datetime('now')),
      locked_until TEXT
    );

    -- Central API Management: Integrations Registry (Secrets encrypted via AES-256-GCM)
    CREATE TABLE IF NOT EXISTS api_integrations (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_key TEXT UNIQUE NOT NULL,
      display_name TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'messaging',
      is_enabled INTEGER NOT NULL DEFAULT 0,
      config_json TEXT NOT NULL DEFAULT '{}',
      secrets_enc TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'unconfigured',
      last_checked_at TEXT,
      last_latency_ms INTEGER,
      last_error TEXT,
      updated_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Central API Management: Redacted API Execution & Webhook Logs
    CREATE TABLE IF NOT EXISTS api_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      provider_key TEXT NOT NULL,
      operation TEXT NOT NULL,
      http_status INTEGER,
      latency_ms INTEGER,
      success INTEGER NOT NULL DEFAULT 1,
      error_message TEXT,
      request_summary TEXT,
      response_summary TEXT,
      triggered_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_api_logs_provider_created ON api_logs(provider_key, created_at DESC);

    -- WhatsApp Cloud API Delivery & Webhook Status Tracking
    CREATE TABLE IF NOT EXISTS whatsapp_delivery_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      quotation_id INTEGER REFERENCES quotations(id) ON DELETE SET NULL,
      conversion_id INTEGER REFERENCES pdf_conversions(id) ON DELETE SET NULL,
      recipient_phone TEXT NOT NULL,
      recipient_name TEXT,
      message_type TEXT NOT NULL DEFAULT 'document',
      wamid TEXT UNIQUE,
      media_id TEXT,
      status TEXT NOT NULL DEFAULT 'queued',
      error_code TEXT,
      error_message TEXT,
      payload_summary TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_wa_delivery_user ON whatsapp_delivery_logs(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_wa_delivery_wamid ON whatsapp_delivery_logs(wamid);

    -- Centralized Cloud File Objects (Original Price Lists, Optech PDFs, Branding Assets)
    CREATE TABLE IF NOT EXISTS file_objects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      storage_key TEXT UNIQUE NOT NULL,
      storage_provider TEXT NOT NULL DEFAULT 'database_blob',
      mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
      file_size INTEGER NOT NULL DEFAULT 0,
      file_hash TEXT NOT NULL,
      version INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'stored',
      content_blob BLOB,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_file_objects_user_cat ON file_objects(user_id, category, created_at DESC);

    -- Versioned User Price Lists (Each upload creates a new preserved version; 1 active per user)
    CREATE TABLE IF NOT EXISTS price_lists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      original_filename TEXT NOT NULL,
      file_id INTEGER REFERENCES file_objects(id) ON DELETE SET NULL,
      file_hash TEXT,
      version INTEGER NOT NULL DEFAULT 1,
      is_active INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'active',
      item_count INTEGER NOT NULL DEFAULT 0,
      paints_count INTEGER NOT NULL DEFAULT 0,
      access_count INTEGER NOT NULL DEFAULT 0,
      section_summary TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_price_lists_user_active ON price_lists(user_id, is_active, version DESC);

    -- Persistent Import Previews (Survives server restarts / multi-worker routing)
    CREATE TABLE IF NOT EXISTS import_previews (
      preview_id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      filename TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      file_buffer BLOB NOT NULL,
      parsed_json TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Per-User Synced Preferences & Application Settings
    CREATE TABLE IF NOT EXISTS user_settings (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      key TEXT NOT NULL,
      value TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (user_id, key)
    );

    -- Per-User Cloud Quotation Drafts (Replaces browser-local localStorage draft lock-in)
    CREATE TABLE IF NOT EXISTS quotation_drafts (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      draft_json TEXT NOT NULL DEFAULT '{}',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    -- Cross-Device Real-Time Sync Event Log
    CREATE TABLE IF NOT EXISTS sync_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      module TEXT NOT NULL,
      action TEXT NOT NULL DEFAULT 'updated',
      entity_id TEXT,
      version INTEGER,
      source_device TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_sync_events_user_id ON sync_events(user_id, id DESC);
  `);

  function addColumnIfMissing(table, col, colDef) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(col)) {
      try {
        db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${colDef}`);
      } catch (err) {
        if (!String(err.message || '').includes('duplicate column name')) {
          throw err;
        }
      }
    }
  }

  // Legacy safe ALTERs
  addColumnIfMissing('quotation_items', 'details', "TEXT DEFAULT ''");
  addColumnIfMissing('quotations', 'customer_gstin', 'TEXT');
  addColumnIfMissing('quotations', 'reference_no', 'TEXT');
  addColumnIfMissing('quotations', 'payment_terms', 'TEXT');
  addColumnIfMissing('quotations', 'rounded_off', 'REAL DEFAULT 0');
  addColumnIfMissing('quotations', 'is_tax_inclusive', 'INTEGER DEFAULT 1');
  addColumnIfMissing('quotation_items', 'tax_percent', 'REAL DEFAULT 18');
  addColumnIfMissing('customers', 'gstin', 'TEXT');

  // Profile, Ownership & Optimistic Concurrency Version Columns
  addColumnIfMissing('users', 'phone', 'TEXT');
  addColumnIfMissing('users', 'division', "TEXT DEFAULT 'Paint Division'");
  addColumnIfMissing('users', 'designation', "TEXT DEFAULT 'Administrator'");
  addColumnIfMissing('users', 'version', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('quotations', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumnIfMissing('quotations', 'version', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('customers', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumnIfMissing('customers', 'version', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('whatsapp_messages', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumnIfMissing('products', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE CASCADE');
  addColumnIfMissing('products', 'price_list_id', 'INTEGER REFERENCES price_lists(id) ON DELETE CASCADE');
  addColumnIfMissing('products', 'version', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('products', 'updated_at', 'TEXT');
  addColumnIfMissing('import_history', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumnIfMissing('import_history', 'price_list_id', 'INTEGER REFERENCES price_lists(id) ON DELETE SET NULL');
  addColumnIfMissing('import_history', 'file_id', 'INTEGER REFERENCES file_objects(id) ON DELETE SET NULL');
  addColumnIfMissing('import_history', 'file_size', 'INTEGER');
  addColumnIfMissing('import_history', 'mime_type', 'TEXT');
  addColumnIfMissing('import_history', 'version', 'INTEGER DEFAULT 1');
  addColumnIfMissing('import_history', 'status', "TEXT DEFAULT 'completed'");
  addColumnIfMissing('pdf_conversions', 'source_file_id', 'INTEGER REFERENCES file_objects(id) ON DELETE SET NULL');
  addColumnIfMissing('pdf_conversions', 'version', 'INTEGER NOT NULL DEFAULT 1');
  addColumnIfMissing('pdf_conversions', 'notes', 'TEXT');
  addColumnIfMissing('customer_receipts', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');
  addColumnIfMissing('customer_receipts', 'customer_gstin', "TEXT DEFAULT ''");
  addColumnIfMissing('customer_receipts', 'previous_amount', 'REAL DEFAULT 0');
  addColumnIfMissing('supplier_bills', 'user_id', 'INTEGER REFERENCES users(id) ON DELETE SET NULL');

  // Session Metadata & Revocation Columns
  addColumnIfMissing('user_sessions', 'ip_address', 'TEXT');
  addColumnIfMissing('user_sessions', 'approx_location', 'TEXT');
  addColumnIfMissing('user_sessions', 'browser', 'TEXT');
  addColumnIfMissing('user_sessions', 'os', 'TEXT');
  addColumnIfMissing('user_sessions', 'device_type', 'TEXT');
  addColumnIfMissing('user_sessions', 'user_agent', 'TEXT');
  addColumnIfMissing('user_sessions', 'last_active_at', 'TEXT');
  addColumnIfMissing('user_sessions', 'revoked_at', 'TEXT');
  addColumnIfMissing('user_sessions', 'revoked_reason', 'TEXT');

  // Performance Indexes
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_products_item_name ON products(item_name);
    CREATE INDEX IF NOT EXISTS idx_products_user_list ON products(user_id, price_list_id, is_active, section);
    CREATE INDEX IF NOT EXISTS idx_quotations_user_created ON quotations(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_quotations_status ON quotations(status);
    CREATE INDEX IF NOT EXISTS idx_quotation_items_quote_id ON quotation_items(quotation_id);
    CREATE INDEX IF NOT EXISTS idx_customers_user_name ON customers(user_id, name);
    CREATE INDEX IF NOT EXISTS idx_user_sessions_user_id ON user_sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_user_ts ON audit_logs(user_id, timestamp DESC);
  `);

  try { db.exec("UPDATE settings SET value = 'IDIB000P155' WHERE key = 'bank_ifsc' AND value = 'IDIB000P034'"); } catch (e) {}

  seedInitialData();

  // Backfill legacy ownerless records safely to matching user or primary admin
  try {
    const primaryAdmin = db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1").get();
    if (primaryAdmin) {
      db.prepare(`
        UPDATE quotations
        SET user_id = COALESCE((SELECT id FROM users WHERE LOWER(name) = LOWER(quotations.created_by) LIMIT 1), ?)
        WHERE user_id IS NULL
      `).run(primaryAdmin.id);
      db.prepare('UPDATE customers SET user_id = ? WHERE user_id IS NULL').run(primaryAdmin.id);
      db.prepare('UPDATE customer_receipts SET user_id = COALESCE(created_by, ?) WHERE user_id IS NULL').run(primaryAdmin.id);
      db.prepare('UPDATE supplier_bills SET user_id = COALESCE(created_by, ?) WHERE user_id IS NULL').run(primaryAdmin.id);
      db.prepare("UPDATE products SET updated_at = COALESCE(updated_at, datetime('now')) WHERE updated_at IS NULL").run();

      const ownerlessProductCount = db.prepare('SELECT COUNT(*) as c FROM products WHERE user_id IS NULL AND is_active = 1').get().c;
      if (ownerlessProductCount > 0) {
        let activeList = db.prepare("SELECT id FROM price_lists WHERE user_id = ? AND is_active = 1 AND status != 'deleted' ORDER BY id DESC LIMIT 1").get(primaryAdmin.id);
        if (!activeList) {
          const paintsC = db.prepare("SELECT COUNT(*) as c FROM products WHERE user_id IS NULL AND is_active = 1 AND section = 'PAINTS'").get().c;
          const accessC = db.prepare("SELECT COUNT(*) as c FROM products WHERE user_id IS NULL AND is_active = 1 AND section = 'ACCESS'").get().c;
          const plRes = db.prepare(`
            INSERT INTO price_lists (user_id, name, original_filename, version, is_active, status, item_count, paints_count, access_count)
            VALUES (?, 'Legacy Price List', 'legacy_catalog.xlsx', 1, 1, 'active', ?, ?, ?)
          `).run(primaryAdmin.id, ownerlessProductCount, paintsC, accessC);
          activeList = { id: plRes.lastInsertRowid };
        }
        db.prepare('UPDATE products SET user_id = ?, price_list_id = COALESCE(price_list_id, ?) WHERE user_id IS NULL')
          .run(primaryAdmin.id, activeList.id);
      }
    }
  } catch (e) {
    console.warn('[DB] Owner backfill warning:', e.message);
  }
}

function seedInitialData() {
  // 1. Seed initial Master Admin ONLY when no users exist (NEVER overwrite user profile edits on boot!)
  const userCount = db.prepare('SELECT COUNT(*) as count FROM users').get().count;
  if (userCount === 0) {
    const insertUser = db.prepare(`
      INSERT INTO users (name, email, password_hash, role, division, designation)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    insertUser.run('Sash', 'sash@udhayam.com', hashPassword('UDH@22499'), 'admin', 'Paint Division', 'Proprietor / Admin');
  }

  // Seed default Central API Integration registry rows if absent
  const defaultIntegrations = [
    {
      provider_key: 'whatsapp_cloud',
      display_name: 'Meta WhatsApp Business Cloud API',
      category: 'messaging',
      config_json: JSON.stringify({
        api_version: 'v21.0',
        app_id: process.env.META_APP_ID || '',
        phone_number_id: process.env.WHATSAPP_PHONE_NUMBER_ID || '',
        business_account_id: process.env.WHATSAPP_BUSINESS_ACCOUNT_ID || '',
        template_name: process.env.WHATSAPP_TEMPLATE_NAME || 'quotation_document_alert',
        template_language: process.env.WHATSAPP_TEMPLATE_LANGUAGE || 'en'
      })
    },
    {
      provider_key: 'cloudflare_turnstile',
      display_name: 'Cloudflare Turnstile Bot Protection',
      category: 'security',
      config_json: JSON.stringify({
        site_key: process.env.TURNSTILE_SITE_KEY || ''
      })
    },
    {
      provider_key: 'smtp_email',
      display_name: 'Security Email Alerts (SMTP / Webhook)',
      category: 'notifications',
      config_json: JSON.stringify({
        webhook_url: process.env.SECURITY_ALERT_WEBHOOK_URL || '',
        from_email: process.env.ALERT_FROM_EMAIL || ''
      })
    },
    {
      provider_key: 'n8n_webhook',
      display_name: 'n8n Automation Webhook',
      category: 'automation',
      config_json: JSON.stringify({
        webhook_url: process.env.N8N_WEBHOOK_URL || ''
      })
    }
  ];
  const insertIntegration = db.prepare(`
    INSERT OR IGNORE INTO api_integrations (provider_key, display_name, category, is_enabled, config_json, status)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  for (const item of defaultIntegrations) {
    const hasEnvConfig = item.provider_key === 'whatsapp_cloud'
      ? Boolean(process.env.WHATSAPP_ACCESS_TOKEN && process.env.WHATSAPP_PHONE_NUMBER_ID)
      : item.provider_key === 'cloudflare_turnstile'
        ? Boolean(process.env.TURNSTILE_SITE_KEY && process.env.TURNSTILE_SECRET_KEY)
        : false;
    insertIntegration.run(
      item.provider_key,
      item.display_name,
      item.category,
      hasEnvConfig ? 1 : 0,
      item.config_json,
      hasEnvConfig ? 'connected' : 'unconfigured'
    );
  }

  // 2. Seed Settings
  const defaultSettings = [
    ['company_name', 'UDHAYAM AGENCIES'],
    ['company_division', 'Paint Division Quotation Management'],
    ['company_tagline', 'Authorised Dealer in All Reputed Brands of Paints & Accessories'],
    ['company_address', '41/10, KMR Complex, Old Bus Stand Road, Perundurai, Erode - 638052'],
    ['company_phone', '+91 97156 22499'],
    ['company_phone_secondary', '+91 88700 22499'],
    ['company_email', 'udhayamagencies2013@gmail.com'],
    ['company_gstin', '33AADFU6496M1ZJ'],
    ['company_logo', 'udhayam_logo.png'],
    ['payment_qr_code', 'default_upi_qr.png'],
    ['bank_name', 'Indian Bank'],
    ['bank_branch', 'Perundurai Branch'],
    ['bank_account_name', 'Udhayam Agencies'],
    ['bank_account_no', '6659330152'],
    ['bank_ifsc', 'IDIB000P155'],
    ['gpay_number', '+91 97156 22499 (MS Udhayam Agencies)'],
    ['default_paper_format', 'A4'],
    ['default_validity_days', '7'],
    ['default_gst_rate', '18'],
    ['default_delivery_terms', 'Ex-Shop / Standard Local Delivery'],
    ['default_payment_terms', 'Immediate / Payment Against Delivery'],
    ['default_terms', '1. Quotation is valid for 7 days from the date of issue.\n2. Goods once sold/dispatched will not be taken back.\n3. Delivery subject to physical stock availability.\n4. GST and Transport charges applicable as mentioned.']
  ];

  const getSetting = db.prepare('SELECT value FROM settings WHERE key = ?');
  const insertSetting = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)');

  for (const [key, value] of defaultSettings) {
    const existing = getSetting.get(key);
    if (!existing) {
      insertSetting.run(key, value);
    }
  }

  const skipAutoSeedRow = db.prepare("SELECT value FROM settings WHERE key = 'skip_auto_seed'").get();
  const skipAutoSeed = skipAutoSeedRow?.value === '1';

  // 3. Seed Customers (only on pristine non-cleared setup)
  if (!skipAutoSeed) {
    const customerCount = db.prepare('SELECT COUNT(*) as count FROM customers').get().count;
    if (customerCount === 0) {
      const insertCustomer = db.prepare(`
        INSERT INTO customers (name, phone, email, address)
        VALUES (?, ?, ?, ?)
      `);
      insertCustomer.run('Karthik Builders', '+91 98427 11223', 'karthik.builders@gmail.com', 'Site 44, Perundurai SIPCOT Road, Erode');
      insertCustomer.run('Murali Decorators & Painters', '+91 94432 55667', 'murali.paints@yahoo.com', '12 Nehru Street, Perundurai');
      insertCustomer.run('Sri Ramakrishna Engineering Works', '+91 97880 33445', 'sre.works@gmail.com', 'Kavundapadi Road, Erode');
    }

    // 4. Seed Products if empty from official rates file
    const productCount = db.prepare('SELECT COUNT(*) as count FROM products').get().count;
    if (productCount === 0) {
      seedProductsFromOfficialFile();
    }
  }
}

function seedProductsFromOfficialFile() {
  const rateFilePath = path.join(__dirname, '../../storage/uploads/rates/4. RATES [04.11.2026].xlsx');
  if (!fs.existsSync(rateFilePath)) {
    console.log('[DB] No seed rate sheet found at', rateFilePath);
    return;
  }

  try {
    const xlsx = require('xlsx');
    const wb = xlsx.readFile(rateFilePath);
    const insertProduct = db.prepare(`
      INSERT INTO products (s_no, item_name, details, sale_rate, dpl, purc_rate, hsn_sac, main_unit, cost, section, source_filename, import_timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
    `);

    let totalImported = 0;
    const summary = {};

    const transaction = db.transaction(() => {
      for (const sheetName of wb.SheetNames) {
        let section = null;
        if (sheetName.toUpperCase().includes('PAINT')) section = 'PAINTS';
        else if (sheetName.toUpperCase().includes('ACCESS')) section = 'ACCESS';
        if (!section) continue;

        const rows = xlsx.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1 });
        let headerRowIdx = -1;
        for (let i = 0; i < Math.min(15, rows.length); i++) {
          const row = rows[i] || [];
          const str = row.map(c => String(c || '').trim().toLowerCase()).join(' | ');
          if (str.includes('item name') && (str.includes('sale rate') || str.includes('sales rate'))) {
            headerRowIdx = i;
            break;
          }
        }

        if (headerRowIdx === -1) continue;

        let sheetCount = 0;
        for (let r = headerRowIdx + 1; r < rows.length; r++) {
          const row = rows[r];
          if (!row || !row.length) continue;
          const itemName = String(row[1] || '').trim();
          if (!itemName) continue;

          const sNo = parseInt(row[0], 10) || (sheetCount + 1);
          const saleRate = parseFloat(row[2]) || 0;
          const dpl = parseFloat(row[3]) || 0;
          const purcRate = parseFloat(row[4]) || 0;
          const hsnSac = String(row[5] || '').trim();
          const mainUnit = String(row[6] || 'Nos').trim();
          const cost = parseFloat(row[7]) || 0;

          insertProduct.run(
            sNo,
            itemName,
            '', // details (only if present in source data)
            saleRate,
            dpl,
            purcRate,
            hsnSac,
            mainUnit,
            cost,
            section,
            '4. RATES [04.11.2026].xlsx'
          );
          sheetCount++;
        }
        summary[section] = sheetCount;
        totalImported += sheetCount;
      }

      // Record in import_history
      db.prepare(`
        INSERT INTO import_history (filename, file_hash, imported_by, rows_processed, rows_imported, rows_skipped, section_summary)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        '4. RATES [04.11.2026].xlsx',
        'initial_seed',
        'System Seed',
        totalImported,
        totalImported,
        0,
        JSON.stringify(summary)
      );

      // Record in audit_logs
      db.prepare(`
        INSERT INTO audit_logs (user_id, user_email, user_role, action, entity, entity_id, details)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `).run(
        1,
        'admin@udhayam.com',
        'admin',
        'SEED_PRODUCTS',
        'IMPORT',
        '1',
        `Auto-seeded ${totalImported} products from official rate sheet`
      );
    });

    transaction();
    console.log(`[DB] Successfully seeded ${totalImported} products:`, summary);
  } catch (err) {
    console.error('[DB] Error auto-seeding products:', err);
  }
}

// Atomic quotation number generator: UDQ-YYYY-000001
function getNextQuotationNumber() {
  const currentYear = new Date().getFullYear();
  const getSeq = db.prepare('SELECT current_sequence FROM quotation_sequences WHERE year = ?');
  const updateSeq = db.prepare(`
    INSERT INTO quotation_sequences (year, current_sequence)
    VALUES (?, 1)
    ON CONFLICT(year) DO UPDATE SET current_sequence = current_sequence + 1
    RETURNING current_sequence
  `);

  const result = updateSeq.get(currentYear);
  const sequenceNum = String(result.current_sequence).padStart(6, '0');
  return `UDQ-${currentYear}-${sequenceNum}`;
}

// Atomic customer receipt number generator: UDR-YYYY-000001
function getNextReceiptNumber() {
  const currentYear = new Date().getFullYear();
  const updateSeq = db.prepare(`
    INSERT INTO receipt_sequences (year, current_sequence)
    VALUES (?, 1)
    ON CONFLICT(year) DO UPDATE SET current_sequence = current_sequence + 1
    RETURNING current_sequence
  `);

  const result = updateSeq.get(currentYear);
  const sequenceNum = String(result.current_sequence).padStart(6, '0');
  return `UDR-${currentYear}-${sequenceNum}`;
}

// Atomic customer statement number generator: UDS-YYYY-000001
function getNextStatementNumber() {
  const currentYear = new Date().getFullYear();
  const updateSeq = db.prepare(`
    INSERT INTO statement_sequences (year, current_sequence)
    VALUES (?, 1)
    ON CONFLICT(year) DO UPDATE SET current_sequence = current_sequence + 1
    RETURNING current_sequence
  `);

  const result = updateSeq.get(currentYear);
  const sequenceNum = String(result.current_sequence).padStart(6, '0');
  return `UDS-${currentYear}-${sequenceNum}`;
}

// Log audit action helper
function logAudit(userId, userEmail, userRole, action, entity, entityId, details) {
  try {
    db.prepare(`
      INSERT INTO audit_logs (user_id, user_email, user_role, action, entity, entity_id, details)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(userId, userEmail, userRole, action, entity, String(entityId || ''), typeof details === 'object' ? JSON.stringify(details) : String(details || ''));
  } catch (err) {
    console.error('[AUDIT ERROR]', err);
  }
}

initDb();

module.exports = {
  db,
  getNextQuotationNumber,
  getNextReceiptNumber,
  getNextStatementNumber,
  logAudit
};
