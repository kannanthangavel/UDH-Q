const net = require('net');

const geoCache = new Map();

function normalizeIp(raw) {
  if (!raw) return '127.0.0.1';
  let ip = String(raw).trim();
  if (ip.includes(',')) {
    ip = ip.split(',')[0].trim();
  }
  if (ip.startsWith('::ffff:')) {
    ip = ip.slice(7);
  }
  if (ip === '::1') return '127.0.0.1';
  return ip || '127.0.0.1';
}

function isPrivateIp(ip) {
  const clean = normalizeIp(ip);
  if (clean === '127.0.0.1' || clean === 'localhost' || clean === '::1') return true;
  if (!net.isIPv4(clean)) {
    return clean.startsWith('fc') || clean.startsWith('fd') || clean.startsWith('fe80');
  }
  const parts = clean.split('.').map(Number);
  if (parts[0] === 10) return true;
  if (parts[0] === 127) return true;
  if (parts[0] === 192 && parts[1] === 168) return true;
  if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
  if (parts[0] === 169 && parts[1] === 254) return true;
  return false;
}

function getTrustedClientIp(req) {
  if (!req || !req.headers) return '127.0.0.1';
  const cfIp = req.headers['cf-connecting-ip'];
  const trueClientIp = req.headers['true-client-ip'];
  const forwardedFor = req.headers['x-forwarded-for'];
  const realIp = req.headers['x-real-ip'];
  const candidate = cfIp || trueClientIp || forwardedFor || realIp || req.ip || (req.socket && req.socket.remoteAddress) || '127.0.0.1';
  return normalizeIp(candidate);
}

function parseUserAgent(uaString) {
  const ua = String(uaString || '').trim();
  if (!ua) {
    return {
      browser: 'Unknown Browser',
      os: 'Unknown OS',
      device_type: 'Unknown',
      summary: 'Unknown Browser on Unknown OS',
      raw: ''
    };
  }

  let browser = 'Unknown Browser';
  if (/Edg\//i.test(ua)) browser = 'Microsoft Edge';
  else if (/OPR\/|Opera/i.test(ua)) browser = 'Opera';
  else if (/Chrome\//i.test(ua) && !/Chromium/i.test(ua)) browser = 'Google Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Mozilla Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome/i.test(ua)) browser = 'Safari';
  else if (/curl/i.test(ua)) browser = 'cURL CLI';
  else if (/Postman/i.test(ua)) browser = 'Postman';
  else if (/node|undici|axios/i.test(ua)) browser = 'API Client';

  let os = 'Unknown OS';
  if (/Windows NT 10\.0/i.test(ua)) os = 'Windows 10/11';
  else if (/Windows/i.test(ua)) os = 'Windows';
  else if (/Android/i.test(ua)) os = 'Android';
  else if (/iPhone|iPad|iPod/i.test(ua)) os = 'iOS';
  else if (/Mac OS X|Macintosh/i.test(ua)) os = 'macOS';
  else if (/Linux/i.test(ua)) os = 'Linux';

  let device_type = 'Desktop';
  if (/iPad|Tablet/i.test(ua)) device_type = 'Tablet';
  else if (/Mobile|iPhone|Android.*Mobile/i.test(ua)) device_type = 'Mobile';
  else if (/curl|Postman|node|undici|bot|spider/i.test(ua)) device_type = 'CLI / Automated';

  return {
    browser,
    os,
    device_type,
    summary: `${browser} on ${os}`,
    raw: ua.slice(0, 300)
  };
}

async function lookupApproxLocation(ip, headers = {}) {
  const cleanIp = normalizeIp(ip);

  // Use Cloudflare geo headers immediately when running behind Cloudflare proxy
  const cfCity = headers['cf-ipcity'];
  const cfRegion = headers['cf-region'];
  const cfCountry = headers['cf-ipcountry'];
  if (cfCity || cfCountry) {
    return [cfCity, cfRegion, cfCountry].filter(Boolean).join(', ');
  }

  if (isPrivateIp(cleanIp)) {
    return 'Local / Private Network';
  }

  const cached = geoCache.get(cleanIp);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.value;
  }

  if (process.env.DISABLE_EXTERNAL_GEOIP === 'true') {
    return 'Public IP (GeoIP Disabled)';
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1200);
    const res = await fetch(`https://ipwho.is/${encodeURIComponent(cleanIp)}?fields=success,city,region,country`, {
      signal: controller.signal
    });
    clearTimeout(timeout);
    if (res.ok) {
      const data = await res.json();
      if (data && data.success) {
        const label = [data.city, data.region, data.country].filter(Boolean).join(', ') || 'Unknown Location';
        if (geoCache.size > 500) geoCache.clear();
        geoCache.set(cleanIp, { value: label, expiresAt: Date.now() + 6 * 60 * 60 * 1000 });
        return label;
      }
    }
  } catch {
    // Graceful fallback when offline or blocked
  }

  return 'Unknown Location';
}

module.exports = {
  normalizeIp,
  isPrivateIp,
  getTrustedClientIp,
  parseUserAgent,
  lookupApproxLocation
};
