const TTL_MS = 5 * 60 * 1000;
const MAX_ENTRIES = 25;

const cache = new Map();
const inFlight = new Map();

function getCachedPdf(key) {
  const entry = cache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    cache.delete(key);
    return null;
  }
  return entry.buffer;
}

function setCachedPdf(key, buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 100) return;
  if (cache.size >= MAX_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    if (oldestKey) cache.delete(oldestKey);
  }
  cache.set(key, {
    buffer,
    expiresAt: Date.now() + TTL_MS
  });
}

async function getOrComputePdf(key, generatorFn) {
  const existing = getCachedPdf(key);
  if (existing) {
    return { buffer: existing, cacheHit: true };
  }
  if (inFlight.has(key)) {
    const buffer = await inFlight.get(key);
    return { buffer, cacheHit: true };
  }

  const promise = (async () => {
    const buf = await generatorFn();
    setCachedPdf(key, buf);
    return buf;
  })().finally(() => {
    inFlight.delete(key);
  });

  inFlight.set(key, promise);
  const buffer = await promise;
  return { buffer, cacheHit: false };
}

function invalidateCachedPdfPrefix(prefix) {
  for (const key of cache.keys()) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
}

module.exports = {
  getCachedPdf,
  setCachedPdf,
  getOrComputePdf,
  invalidateCachedPdfPrefix
};
