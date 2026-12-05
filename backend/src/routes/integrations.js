const express = require('express');
const router = express.Router();
const { db } = require('../db/database');
const { requireAdmin } = require('../middleware/auth');
const {
  listIntegrationsSanitized,
  updateIntegrationConfig,
  testIntegrationConnection
} = require('../services/apiRegistryService');

router.use(requireAdmin);

// GET /api/integrations - List all configured integrations (secrets redacted)
router.get('/', (req, res) => {
  const integrations = listIntegrationsSanitized();
  res.json({ integrations });
});

// GET /api/integrations/logs - Redacted API call & webhook logs
router.get('/logs', (req, res) => {
  const { provider = 'all', status = 'all', limit = 60 } = req.query;
  let sql = 'SELECT * FROM api_logs WHERE 1=1';
  const params = [];

  if (provider && provider !== 'all') {
    sql += ' AND provider_key = ?';
    params.push(provider);
  }
  if (status === 'success') {
    sql += ' AND success = 1';
  } else if (status === 'error') {
    sql += ' AND success = 0';
  }

  const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 60));
  sql += ' ORDER BY id DESC LIMIT ?';
  params.push(limitNum);

  const logs = db.prepare(sql).all(...params);
  res.json({ logs });
});

// PUT /api/integrations/:providerKey - Update config & encrypted secrets
router.put('/:providerKey', (req, res) => {
  try {
    const { is_enabled, config, secrets } = req.body || {};
    const updated = updateIntegrationConfig(req.params.providerKey, { is_enabled, config, secrets }, req.user);
    res.json({
      success: true,
      integration: updated,
      message: `${updated.display_name} configuration saved securely.`
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST /api/integrations/:providerKey/toggle - Enable or disable integration
router.post('/:providerKey/toggle', (req, res) => {
  try {
    const { enabled } = req.body || {};
    const updated = updateIntegrationConfig(req.params.providerKey, { is_enabled: Boolean(enabled) }, req.user);
    res.json({
      success: true,
      integration: updated,
      message: `${updated.display_name} ${updated.is_enabled ? 'enabled' : 'disabled'}.`
    });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// POST /api/integrations/:providerKey/test - Real API connectivity test
router.post('/:providerKey/test', async (req, res) => {
  try {
    const testResult = await testIntegrationConnection(req.params.providerKey, req.user);
    const updated = listIntegrationsSanitized().find((i) => i.provider_key === req.params.providerKey);
    res.json({
      ...testResult,
      integration: updated
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
