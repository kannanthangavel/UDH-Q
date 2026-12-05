const express = require('express');
const router = express.Router();
const { db, logAudit } = require('../db/database');
const { requireAuth } = require('../middleware/auth');
const { publishSyncEvent } = require('../services/syncService');

// GET /api/customers - List user-owned customers with search & quote counts
router.get('/', requireAuth, (req, res) => {
  const { search } = req.query;
  const userId = req.user.id;

  let sql = `
    SELECT c.*,
           COUNT(q.id) as total_quotations,
           MAX(q.quotation_date) as last_quotation_date
    FROM customers c
    LEFT JOIN quotations q ON c.id = q.customer_id AND q.user_id = ?
    WHERE c.user_id = ?
  `;
  const params = [userId, userId];

  if (search && search.trim()) {
    sql += ' AND (c.name LIKE ? OR c.phone LIKE ? OR c.email LIKE ?)';
    const q = `%${search.trim()}%`;
    params.push(q, q, q);
  }

  sql += ' GROUP BY c.id ORDER BY c.id DESC';

  const customers = db.prepare(sql).all(...params);
  res.json({ customers });
});

// POST /api/customers - Create new customer scoped to user
router.post('/', requireAuth, (req, res) => {
  const { name, phone, email = '', address = '', gstin = '' } = req.body;
  const userId = req.user.id;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Customer name is required' });
  }
  if (!phone || !phone.trim()) {
    return res.status(400).json({ error: 'Customer phone number is required' });
  }

  // Check duplicate phone within user's customer list
  const existing = db.prepare('SELECT id, name FROM customers WHERE phone = ? AND user_id = ?').get(phone.trim(), userId);
  if (existing) {
    return res.status(400).json({
      error: `Customer with phone ${phone} already exists (${existing.name}).`,
      existingCustomer: existing
    });
  }

  const result = db.prepare(`
    INSERT INTO customers (user_id, name, phone, email, address, gstin, version)
    VALUES (?, ?, ?, ?, ?, ?, 1)
  `).run(userId, name.trim(), phone.trim(), email.trim(), address.trim(), (gstin || '').trim());

  logAudit(
    userId,
    req.user.email,
    req.user.role,
    'CREATE_CUSTOMER',
    'CUSTOMER',
    result.lastInsertRowid,
    `Added new customer ${name} (${phone})`
  );

  const created = db.prepare('SELECT * FROM customers WHERE id = ?').get(result.lastInsertRowid);
  publishSyncEvent({
    userId,
    module: 'customers',
    action: 'created',
    entityId: created.id,
    version: created.version || 1,
    sourceDevice: req.headers['x-device-id'] || null
  });

  res.json({
    success: true,
    customer: created
  });
});

// PUT /api/customers/:id - Update user-owned customer with optimistic concurrency check
router.put('/:id', requireAuth, (req, res) => {
  const { name, phone, email = '', address = '', gstin = '', expected_version } = req.body;
  const userId = req.user.id;

  if (!name || !name.trim()) {
    return res.status(400).json({ error: 'Customer name is required' });
  }
  if (!phone || !phone.trim()) {
    return res.status(400).json({ error: 'Customer phone number is required' });
  }

  const existing = db.prepare('SELECT * FROM customers WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!existing) {
    return res.status(404).json({ error: 'Customer not found' });
  }

  if (expected_version != null && Number(expected_version) !== Number(existing.version || 1)) {
    return res.status(409).json({
      error: 'Customer details were modified on another device. Latest data loaded.',
      code: 'VERSION_CONFLICT',
      latestRecord: existing
    });
  }

  db.prepare(`
    UPDATE customers
    SET name = ?, phone = ?, email = ?, address = ?, gstin = ?,
        version = COALESCE(version, 1) + 1,
        updated_at = datetime('now')
    WHERE id = ? AND user_id = ?
  `).run(name.trim(), phone.trim(), email.trim(), address.trim(), (gstin || '').trim(), req.params.id, userId);

  const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);

  logAudit(
    userId,
    req.user.email,
    req.user.role,
    'UPDATE_CUSTOMER',
    'CUSTOMER',
    req.params.id,
    `Updated customer details for ${name}`
  );

  publishSyncEvent({
    userId,
    module: 'customers',
    action: 'updated',
    entityId: updated.id,
    version: updated.version || 1,
    sourceDevice: req.headers['x-device-id'] || null
  });

  res.json({ success: true, customer: updated, message: 'Customer updated successfully' });
});

// GET /api/customers/:id/quotations - Get quotation history for user-owned customer
router.get('/:id/quotations', requireAuth, (req, res) => {
  const userId = req.user.id;
  const customer = db.prepare('SELECT id FROM customers WHERE id = ? AND user_id = ?').get(req.params.id, userId);
  if (!customer) {
    return res.status(404).json({ error: 'Customer not found' });
  }
  const quotations = db.prepare('SELECT * FROM quotations WHERE customer_id = ? AND user_id = ? ORDER BY id DESC').all(req.params.id, userId);
  res.json({ quotations });
});

// DELETE /api/customers/reset - Clear all customers belonging to authenticated user
router.delete('/reset', requireAuth, (req, res) => {
  const { confirm } = req.body || {};
  if (confirm !== 'RESET_ALL_CUSTOMERS' && confirm !== true) {
    return res.status(400).json({ error: 'Explicit confirmation required to clear customers' });
  }
  const userId = req.user.id;
  const deletedCount = db.prepare('DELETE FROM customers WHERE user_id = ?').run(userId).changes;
  db.prepare(`
    INSERT INTO settings (key, value, updated_at)
    VALUES ('skip_auto_seed', '1', datetime('now'))
    ON CONFLICT(key) DO UPDATE SET value = '1', updated_at = datetime('now')
  `).run();
  logAudit(userId, req.user.email, req.user.role, 'RESET_CUSTOMERS', 'CUSTOMER', userId, `Cleared ${deletedCount} customer(s)`);
  publishSyncEvent({ userId, module: 'customers', action: 'reset', sourceDevice: req.headers['x-device-id'] || null });
  res.json({ success: true, deletedCount, message: `Cleared ${deletedCount} customer(s)` });
});

// DELETE /api/customers/:id - Delete user-owned customer
router.delete('/:id', requireAuth, (req, res) => {
  const userId = req.user.id;
  const customerId = req.params.id;
  const customer = db.prepare('SELECT * FROM customers WHERE id = ? AND user_id = ?').get(customerId, userId);
  if (!customer) {
    return res.status(404).json({ error: 'Customer not found' });
  }

  const quoteCount = db.prepare('SELECT COUNT(*) as count FROM quotations WHERE customer_id = ? AND user_id = ?').get(customerId, userId).count;

  db.prepare('DELETE FROM customers WHERE id = ? AND user_id = ?').run(customerId, userId);

  logAudit(
    userId,
    req.user.email,
    req.user.role,
    'DELETE_CUSTOMER',
    'CUSTOMER',
    customerId,
    `Deleted customer ${customer.name} (${customer.phone}). Had ${quoteCount} linked quotations.`
  );

  publishSyncEvent({ userId, module: 'customers', action: 'deleted', entityId: customerId, sourceDevice: req.headers['x-device-id'] || null });

  res.json({
    success: true,
    message: `Customer ${customer.name} deleted successfully`,
    linkedQuotations: quoteCount
  });
});

module.exports = router;
