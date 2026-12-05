const crypto = require('crypto');

const PBKDF2_ITERATIONS = 100000;
const LEGACY_ITERATIONS = 1000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.pbkdf2Sync(String(password), salt, PBKDF2_ITERATIONS, 64, 'sha512').toString('hex');
  return `v2$${salt}$${hash}`;
}

function verifyPassword(password, storedHash) {
  if (!storedHash || typeof storedHash !== 'string') return false;

  if (storedHash.startsWith('v2$')) {
    const [, salt, originalHash] = storedHash.split('$');
    if (!salt || !originalHash) return false;
    const hashBuf = crypto.pbkdf2Sync(String(password), salt, PBKDF2_ITERATIONS, 64, 'sha512');
    const origBuf = Buffer.from(originalHash, 'hex');
    if (hashBuf.length !== origBuf.length) return false;
    return crypto.timingSafeEqual(hashBuf, origBuf);
  }

  if (!storedHash.includes(':')) return false;
  const [salt, originalHash] = storedHash.split(':');
  if (!salt || !originalHash) return false;
  const hashBuf = crypto.pbkdf2Sync(String(password), salt, LEGACY_ITERATIONS, 64, 'sha512');
  const origBuf = Buffer.from(originalHash, 'hex');
  if (hashBuf.length !== origBuf.length) return false;
  return crypto.timingSafeEqual(hashBuf, origBuf);
}

function needsPasswordRehash(storedHash) {
  return Boolean(storedHash && !String(storedHash).startsWith('v2$'));
}

function verifyTimingSafeString(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

function computeFileHash(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

module.exports = {
  hashPassword,
  verifyPassword,
  needsPasswordRehash,
  verifyTimingSafeString,
  generateToken,
  computeFileHash
};
