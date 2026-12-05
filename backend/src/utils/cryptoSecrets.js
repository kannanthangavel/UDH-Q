const crypto = require('crypto');

let warnedFallbackKey = false;

function getMasterKey() {
  const rawSecret =
    process.env.SECRETS_ENCRYPTION_KEY ||
    process.env.SESSION_SECRET ||
    process.env.WHATSAPP_APP_SECRET;

  if (!rawSecret && !warnedFallbackKey) {
    warnedFallbackKey = true;
    console.warn('[SECURITY] SECRETS_ENCRYPTION_KEY is not set; using derived runtime fallback key. Set SECRETS_ENCRYPTION_KEY in production.');
  }

  const material = rawSecret || `ud-qm-fallback:${process.cwd()}:udhayam-agencies`;
  return crypto.createHash('sha256').update(String(material)).digest();
}

function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined) return '';
  const text = String(plaintext);
  if (!text) return '';
  if (text.startsWith('enc:v1:')) return text;

  const key = getMasterKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `enc:v1:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

function decryptSecret(payload) {
  if (payload === null || payload === undefined) return '';
  const value = String(payload);
  if (!value) return '';
  if (!value.startsWith('enc:v1:')) return value;

  const parts = value.split(':');
  if (parts.length !== 5) return '';
  try {
    const iv = Buffer.from(parts[2], 'base64');
    const authTag = Buffer.from(parts[3], 'base64');
    const ciphertext = Buffer.from(parts[4], 'base64');
    const key = getMasterKey();
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(authTag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
  } catch (err) {
    console.error('[CRYPTO] Failed to decrypt secret payload:', err.message);
    return '';
  }
}

function redactSecret(value, visibleTail = 4) {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (!str) return '';
  if (str.length <= visibleTail + 4) return '••••••••';
  return `••••${str.slice(-visibleTail)}`;
}

function redactObjectSecrets(input) {
  if (input === null || input === undefined) return input;
  if (typeof input === 'string') return input;
  if (Array.isArray(input)) return input.map(redactObjectSecrets);
  if (typeof input !== 'object') return input;

  const out = {};
  for (const [key, val] of Object.entries(input)) {
    if (/token|secret|password|api_key|apikey|authorization|credential|private_key/i.test(key)) {
      out[key] = typeof val === 'string' && val ? redactSecret(val) : (val ? '••••••••' : '');
    } else if (val && typeof val === 'object') {
      out[key] = redactObjectSecrets(val);
    } else {
      out[key] = val;
    }
  }
  return out;
}

module.exports = {
  encryptSecret,
  decryptSecret,
  redactSecret,
  redactObjectSecrets
};
